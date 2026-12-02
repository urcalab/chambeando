import Foundation
import Vatio

/// El ritmo de una conversación por WhatsApp con un amigo. Chamba no se pone a escribir apenas le llega un mensaje:
/// primero lo lee. Y una respuesta de varios párrafos le llega a la persona de a una burbuja, con "escribiendo…" entre
/// una y otra, el rato que toma escribir cada una.
///
/// Vatio entrega la respuesta entera de una vez (y por WhatsApp sale como un solo mensaje, que es lo que se paga): el
/// ritmo lo pone la app. Lo que ya estaba en la conversación se ve de una vez.
@MainActor
final class Ritmo: ObservableObject {
    /// Cuántas burbujas se ven de las respuestas que están llegando. Las que no están aquí se ven enteras.
    @Published private(set) var visibles: [Int: Int] = [:]
    /// Chamba escribe la burbuja que sigue.
    @Published private(set) var escribiendo = false
    /// Chamba lee el mensaje que le llegó: todavía no escribe, aunque Vatio ya esté preparando la respuesta.
    @Published private(set) var leyendo = false

    private struct Respuesta {
        let id: Int
        let partes: [String]
        /// Mientras Vatio la preparaba se vio "escribiendo…": la primera burbuja aparece apenas llega.
        let escrita: Bool
    }

    private var vistos = Set<Int>()
    private var cola: [Respuesta] = []
    private var tarea: Task<Void, Never>?
    private var lectura: Task<Void, Never>?

    /// Los párrafos de un mensaje, una burbuja cada uno. Los de la persona van enteros. Con adjuntos, el contenido puede
    /// ser solo un rótulo ("Image", "Audio"): queda vacío y se dibuja el adjunto. Los links que vienen como botones van
    /// aparte, al pie.
    static func partes(_ mensaje: VatioMessage) -> [String] {
        let texto = mensaje.isMediaLabel ? "" : mensaje.buttons.isEmpty ? mensaje.content : mensaje.textWithoutButtons
        if mensaje.isFromVisitor { return [texto] }
        let partes = texto.split(separator: #/\n\s*\n/#)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        return partes.isEmpty ? [texto] : partes
    }

    /// Cuántas burbujas mostrar de un mensaje; nil, todas.
    func visibles(_ mensaje: VatioMessage) -> Int? {
        if let n = visibles[mensaje.id] { return n }
        // Una respuesta que recién llega y todavía no pasa por `observar`: espera su turno.
        return !mensaje.isFromVisitor && !vistos.contains(mensaje.id) && Self.enVivo(mensaje) ? 0 : nil
    }

    /// Mira los mensajes de la conversación cada vez que cambian.
    func observar(_ mensajes: [VatioMessage]) {
        var llegaron = false
        for mensaje in mensajes where !vistos.contains(mensaje.id) {
            vistos.insert(mensaje.id)
            if mensaje.isFromVisitor {
                // Lo que acaba de mandar (al confirmarse cambia de id y ya no está pendiente).
                if mensaje.isPending { leer() }
            } else if Self.enVivo(mensaje) {
                cola.append(Respuesta(id: mensaje.id, partes: Self.partes(mensaje), escrita: !leyendo))
                visibles[mensaje.id] = 0
                llegaron = true
            }
        }
        if llegaron { seguir() }
    }

    /// Llegó un mensaje de la persona. Lo que faltaba de la respuesta anterior aparece de una vez (si no, quedaría
    /// encima de lo que acaba de escribir) y Chamba lo lee antes de ponerse a escribir.
    private func leer() {
        tarea?.cancel()
        tarea = nil
        cola = []
        visibles = [:]
        escribiendo = false
        lectura?.cancel()
        leyendo = true
        lectura = Task { [weak self] in
            try? await Task.sleep(nanoseconds: Self.ns(Double.random(in: 0.9...1.5)))
            guard let self, !Task.isCancelled else { return }
            self.leyendo = false
            self.seguir()
        }
    }

    private func seguir() {
        guard tarea == nil, !leyendo, !cola.isEmpty else { return }
        tarea = Task { [weak self] in await self?.mostrar() }
    }

    /// Muestra las respuestas en cola, burbuja por burbuja.
    private func mostrar() async {
        var anterior = false
        while let respuesta = cola.first {
            for (i, parte) in respuesta.partes.enumerated() {
                if i > 0 || anterior || !respuesta.escrita {
                    escribiendo = true
                    try? await Task.sleep(nanoseconds: Self.ns(Self.tecleo(parte)))
                    guard !Task.isCancelled else { return }
                    escribiendo = false
                }
                visibles[respuesta.id] = i + 1
                anterior = true
                if i < respuesta.partes.count - 1 {
                    // Un respiro entre que llega una burbuja y empieza a escribir la siguiente.
                    try? await Task.sleep(nanoseconds: Self.ns(0.4))
                    guard !Task.isCancelled else { return }
                }
            }
            cola.removeFirst()
            visibles[respuesta.id] = nil
        }
        tarea = nil
    }

    /// Lo que tarda en escribir una burbuja: más si es larga, sin pasar de un par de segundos.
    private static func tecleo(_ parte: String) -> Double {
        min(2.2, max(0.8, Double(parte.count) * 0.025)) * Double.random(in: 0.85...1.15)
    }

    /// Un mensaje de los últimos dos minutos, que se está viendo llegar. Lo anterior se muestra de una vez.
    private static func enVivo(_ mensaje: VatioMessage) -> Bool {
        guard let creado = mensaje.createdAt else { return false }
        return abs(creado.timeIntervalSinceNow) < 120
    }

    private static func ns(_ segundos: Double) -> UInt64 { UInt64(segundos * 1_000_000_000) }
}
