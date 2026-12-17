import Security
import SwiftUI
import Vatio

/// Adónde se puede ir desde el chat.
enum Ruta: Hashable {
    case ficha, historial, busqueda
    case aviso(Aviso)
    case avisoDeLink(String)
}

/// La sesión, lo que la app sabe de la persona (GET /app/yo) y su chat con Chamba.
@MainActor
final class Estado: ObservableObject {
    @Published private(set) var sesion = Llavero.leer()
    @Published private(set) var yo: Yo?
    /// Por qué no se pudo leer a la persona (sin internet, por ejemplo): el chat lo muestra con un Reintentar.
    @Published private(set) var falla: String?
    @Published private(set) var chat: VatioChat?
    /// El chat ya cargó la conversación guardada: lo que llegue después son respuestas nuevas de Chamba.
    @Published private(set) var chatCargado = false
    @Published private(set) var entrando = false
    @Published var errorEntrada: String?
    @Published var ruta: [Ruta] = []
    var pushRegistrado = false
    private var refresco: Task<Void, Never>?

    /// La clave pública del workspace de Chamba en Vatio: va dentro de la app (vatio.ai/docs/sdk/ios).
    private let vatio = Vatio(workspace: "chambeando", token: "vatpub_389ab4917959cc03483fdce5f26d6b4912c0cf4a1c1470aa")

    var api: Api { Api(sesion: sesion) }

    /// Vuelve a leer a la persona; también trae un token del chat nuevo. Si ya hay una lectura en curso, espera esa.
    func refrescar() async {
        if let refresco { return await refresco.value }
        guard let sesion else { return }
        let tarea = Task {
            do {
                let yo: Yo = try await api.get("/app/yo")
                guard sesion == self.sesion else { return }
                self.yo = yo
                falla = nil
                abrirChat()
                // Las notificaciones se piden cuando ya hay una búsqueda: antes no hay nada que avisar.
                if yo.perfil != nil { await registrarPush() }
            } catch let error as ApiError {
                guard sesion == self.sesion else { return }
                if error.status == 401 { olvidar() } else { falla = error.mensaje }
            } catch {}
        }
        refresco = tarea
        await tarea.value
        refresco = nil
    }

    /// Alguien nuevo empieza a hablar con Chamba sin escribir nada: una sesión sin número, con el país que dice su
    /// teléfono (si no es uno de Latinoamérica, Chamba le pregunta dónde busca).
    func empezar() async {
        await entrar("/app/empezar", ["pais": Locale.current.region?.identifier ?? ""])
    }

    /// Entra con el token del link que Chamba manda por WhatsApp, con la búsqueda que ya tenía. Si había otra sesión, la
    /// reemplaza; si era una sin número, el backend la borra.
    func canjear(_ token: String) async {
        await entrar("/app/canjear", ["token": token])
    }

    private func entrar(_ ruta: String, _ cuerpo: [String: Any]) async {
        guard !entrando else { return }
        entrando = true
        defer { entrando = false }
        do {
            struct Entrada: Decodable { let sesion: String }
            let datos = try await Api(sesion: sesion).enviar("POST", ruta, cuerpo)
            let sesion = try Api.decodificar(Entrada.self, datos).sesion
            let yo = try Api.decodificar(Yo.self, datos)
            olvidar()
            Llavero.guardar(sesion)
            self.sesion = sesion
            self.yo = yo
            abrirChat()
            if yo.perfil != nil { await registrarPush() }
        } catch let error as ApiError where error.status == 410 && yo?.telefono != nil {
            await refrescar()
        } catch {
            errorEntrada = error.localizedDescription
        }
    }

    func pausar(_ pausar: Bool) async throws {
        try await api.post("/app/pausa", ["pausar": pausar])
        await refrescar()
    }

    func salir() async {
        _ = try? await api.post("/app/salir")
        olvidar()
    }

    func borrar() async throws {
        try await api.post("/app/borrar")
        olvidar()
    }

    private func olvidar() {
        Llavero.guardar(nil)
        chat?.close()
        chat = nil
        yo = nil
        sesion = nil
        ruta = []
        pushRegistrado = false
    }

    /// Abre el chat con el token de /app/yo. Cada lectura trae un token nuevo, pero el chat se recrea solo cuando el que
    /// tiene está por vencer (duran 30 días) o Vatio lo rechazó: uno nuevo de la misma persona sigue la misma
    /// conversación (vatio.ai/docs/authentication/sessions). Abre siempre la conversación más nueva: Vatio empieza otra
    /// cuando Chamba escribe después de 8 horas sin mensajes.
    private func abrirChat(forzar: Bool = false) {
        guard let token = yo?.chat?.token else { return }
        if let chat, !forzar, vence(chat.visitorToken) > Date().addingTimeInterval(3600) {
            Task { await alcanzarUltima(chat, token) }
            return
        }
        chat?.close()
        // `.paced`: Chamba espera a que la persona deje de escribir antes de contestar, y si escribe de nuevo mientras
        // contesta, rehace la respuesta leyendo todo. Con `.stream` contestaba cada mensaje por separado y las
        // respuestas se cruzaban. Las respuestas siguen saliendo enteras (`split_replies: false` en Vatio).
        let nuevo = VatioChat(vatio, visitorToken: token, replyStyle: .paced)
        chat = nuevo
        chatCargado = false
        Task {
            if let ultima = try? await vatio.conversations(visitorToken: token).first {
                do { try await nuevo.open(ultima) } catch { await nuevo.resume() }
            } else {
                await nuevo.resume()
            }
            if chat === nuevo { chatCargado = true }
        }
    }

    private func alcanzarUltima(_ actual: VatioChat, _ token: String) async {
        guard chatCargado, let ultima = try? await vatio.conversations(visitorToken: token).first,
              ultima.id != actual.conversationID, chat === actual else { return }
        chatCargado = false
        try? await actual.open(ultima)
        if chat === actual { chatCargado = true }
    }

    /// Vatio ya no acepta el token del chat (venció): se pide otro y se vuelve a abrir.
    func renovarChat() async {
        await refrescar()
        abrirChat(forzar: true)
    }
}

/// Cuándo vence un JWT (su `exp`). Se lee sin verificar: solo sirve para saber cuándo pedir otro.
private func vence(_ jwt: String?) -> Date {
    let partes = jwt?.split(separator: ".") ?? []
    guard partes.count > 1 else { return .distantPast }
    var base64 = partes[1].replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    base64 += String(repeating: "=", count: (4 - base64.count % 4) % 4)
    guard let datos = Data(base64Encoded: base64),
          let exp = ((try? JSONSerialization.jsonObject(with: datos)) as? [String: Any])?["exp"] as? Double
    else { return .distantPast }
    return Date(timeIntervalSince1970: exp)
}

/// El token de un link para entrar (https://holachamba.com/a/<token>), o el token solo, pegado a mano.
func tokenDeEntrada(_ texto: String) -> String? {
    let limpio = texto.trimmingCharacters(in: .whitespacesAndNewlines)
    if let rango = limpio.range(of: "/a/") {
        let token = limpio[rango.upperBound...].prefix { !"/?#".contains($0) }
        return token.isEmpty ? nil : String(token)
    }
    let valido = !limpio.isEmpty && !limpio.contains { $0.isWhitespace || "/:.".contains($0) }
    return valido ? limpio : nil
}

/// La sesión vive en el Keychain.
enum Llavero {
    private static func consulta(_ servicio: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: servicio, kSecAttrAccount as String: "sesion"]
    }

    static func leer() -> String? {
        // La app de Flutter (build 2) la guardaba con flutter_secure_storage: quien actualiza sigue adentro.
        for servicio in ["com.holachamba.app", "flutter_secure_storage_service"] {
            var consulta = consulta(servicio)
            consulta[kSecReturnData as String] = true
            var resultado: AnyObject?
            if SecItemCopyMatching(consulta as CFDictionary, &resultado) == errSecSuccess,
               let datos = resultado as? Data, let sesion = String(data: datos, encoding: .utf8) {
                return sesion
            }
        }
        return nil
    }

    static func guardar(_ sesion: String?) {
        SecItemDelete(consulta("com.holachamba.app") as CFDictionary)
        SecItemDelete(consulta("flutter_secure_storage_service") as CFDictionary)
        guard let sesion else { return }
        var consulta = consulta("com.holachamba.app")
        consulta[kSecValueData as String] = Data(sesion.utf8)
        consulta[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(consulta as CFDictionary, nil)
    }
}
