import Foundation

/// Un error que se le puede mostrar a la persona tal cual: el backend escribe sus mensajes para ella.
struct ApiError: LocalizedError {
    let status: Int
    let mensaje: String
    var errorDescription: String? { mensaje }
}

/// El backend (src/app.ts): JSON, con la sesión como Bearer. Un error trae `{"error": "..."}`.
struct Api {
    var sesion: String?

    /// Sale del build setting API_URL (ChambaAPI en Info.plist): en Debug un backend local, en Release producción.
    static let base: URL = {
        #if DEBUG
        // Para probar contra otro backend sin recompilar: xcrun simctl launch booted com.holachamba.app -ChambaAPI <url>
        if let otra = UserDefaults.standard.string(forKey: "ChambaAPI").flatMap(URL.init(string:)) { return otra }
        #endif
        let url = (Bundle.main.object(forInfoDictionaryKey: "ChambaAPI") as? String).flatMap(URL.init(string:))
        return url ?? URL(string: "https://chambeando.urcalab.com")!
    }()

    func get<T: Decodable>(_ ruta: String) async throws -> T {
        try Api.decodificar(T.self, await enviar("GET", ruta))
    }

    @discardableResult
    func post(_ ruta: String, _ cuerpo: [String: Any] = [:]) async throws -> Data {
        try await enviar("POST", ruta, cuerpo)
    }

    func enviar(_ metodo: String, _ ruta: String, _ cuerpo: [String: Any]? = nil) async throws -> Data {
        var pedido = URLRequest(url: URL(string: ruta, relativeTo: Api.base)!, timeoutInterval: 40)
        pedido.httpMethod = metodo
        pedido.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let sesion { pedido.setValue("Bearer \(sesion)", forHTTPHeaderField: "Authorization") }
        if let cuerpo { pedido.httpBody = try JSONSerialization.data(withJSONObject: cuerpo) }
        let datos: Data
        let respuesta: URLResponse
        do {
            (datos, respuesta) = try await URLSession.shared.data(for: pedido)
        } catch {
            throw ApiError(status: 0, mensaje: "No pudimos conectarnos. Revisa tu internet e inténtalo de nuevo.")
        }
        let status = (respuesta as? HTTPURLResponse)?.statusCode ?? 0
        guard status < 400 else {
            let json = (try? JSONSerialization.jsonObject(with: datos)) as? [String: Any]
            throw ApiError(status: status, mensaje: json?["error"] as? String ?? "Algo falló. Inténtalo de nuevo en un rato.")
        }
        return datos
    }

    static func decodificar<T: Decodable>(_ tipo: T.Type, _ datos: Data) throws -> T {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        do {
            return try decoder.decode(tipo, from: datos)
        } catch {
            throw ApiError(status: -1, mensaje: "Algo falló. Inténtalo de nuevo en un rato.")
        }
    }
}

/// La persona, como la devuelve GET /app/yo: su perfil (nil si todavía no le contó a Chamba qué busca) y el token del chat.
struct Yo: Decodable {
    struct Chat: Decodable { let token: String }

    /// nil para quien empezó en la app sin número.
    let telefono: String?
    let perfil: Perfil?
    let avisosActivos: Bool?
    /// Los avisos que Chamba encontró y la persona todavía no ve en el historial: los marca el maletín.
    let avisosNuevos: Int?
    /// Va en el link que comparte, para contar las visitas que trae. No revela su número.
    let ref: String?
    let chat: Chat?
}

/// Lo que Chamba tiene guardado de la búsqueda (preferencesOf en src/tools.ts).
struct Perfil: Decodable {
    let resumen, estudios: String?
    let primerTrabajo: Bool?
    let tipos, cargos, regiones, comunas, modalidades, excluir: [String]?
    let sueldoMinimo: Double?
}

/// Un aviso del historial (GET /app/avisos).
struct Aviso: Decodable, Identifiable, Hashable {
    let id: String
    let cargo: String
    let empresa, lugar, modalidad, sueldo, publicadoHace, portal, extracto, descripcion: String?
    let url: String
    let nuevo: Bool?
    var util: Bool?
    var postulo: Bool?
}
