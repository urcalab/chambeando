import Foundation

private let partes = try! NSRegularExpression(pattern: #"(https?://[^\s)]+)|(\*\*?)([^*\n]+)\2"#)

/// Texto como lo escribe Chamba: *negrita* al estilo WhatsApp (o **negrita** de Markdown, que a veces usa) y links que
/// se abren al tocarlos. Lo demás va tal cual: el contenido no es de confianza y no se interpreta como Markdown.
func textoChamba(_ texto: String) -> AttributedString {
    var salida = AttributedString()
    var desde = texto.startIndex
    for parte in partes.matches(in: texto, range: NSRange(texto.startIndex..., in: texto)) {
        guard let rango = Range(parte.range, in: texto) else { continue }
        salida += AttributedString(texto[desde..<rango.lowerBound])
        if let link = Range(parte.range(at: 1), in: texto).map({ String(texto[$0]) }) {
            // El punto o la coma que cierran la frase no son parte del link.
            let limpio = link.replacingOccurrences(of: #"[.,;:]+$"#, with: "", options: .regularExpression)
            var enlace = AttributedString(limpio)
            enlace.link = URL(string: limpio)
            enlace.underlineStyle = .single
            salida += enlace + AttributedString(link.dropFirst(limpio.count))
        } else if let negrita = Range(parte.range(at: 3), in: texto) {
            var fuerte = AttributedString(texto[negrita])
            fuerte.inlinePresentationIntent = .stronglyEmphasized
            salida += fuerte
        }
        desde = rango.upperBound
    }
    return salida + AttributedString(texto[desde...])
}
