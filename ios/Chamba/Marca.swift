import SwiftUI

/// Los colores de holachamba.com, con su versión oscura. La marca entra por color: el amarillo destaca, y la tinta es
/// el acento (AccentColor, que en modo oscuro es el amarillo).
extension Color {
    static let papel = Color(0xF2F5F1, oscuro: 0x0F1513)
    static let superficie = Color(0xFFFFFF, oscuro: 0x1C2522)
    static let destacado = Color(0xFFD94A, oscuro: 0xFFD94A)
    /// La tinta sobre el amarillo, que no cambia con el modo oscuro.
    static let sobreDestacado = Color(0x12241F, oscuro: 0x12241F)
    /// El texto sobre el acento: blanco sobre la tinta, tinta sobre el amarillo.
    static let sobreAcento = Color(0xFFFFFF, oscuro: 0x12241F)
    static let burbujaYo = Color(0xD6F3C4, oscuro: 0x24452F)
    static let fondoChat = Color(0xE6EBE3, oscuro: 0x0B100E)
    static let enlace = Color(0x1B5E9E, oscuro: 0x7DB8F0)

    init(_ claro: UInt32, oscuro: UInt32) {
        func color(_ hex: UInt32) -> UIColor {
            UIColor(red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
        }
        self.init(uiColor: UIColor { $0.userInterfaceStyle == .dark ? color(oscuro) : color(claro) })
    }
}

extension View {
    /// El botón principal: relleno con el acento y el texto que se lee encima en los dos modos.
    func botonPrincipal() -> some View {
        buttonStyle(.borderedProminent).foregroundStyle(Color.sobreAcento)
    }
}

/// El logo de la página: HolaChamba.com en el amarillo, con el .com más liviano.
struct Logo: View {
    var body: some View {
        (Text("HolaChamba").fontWeight(.heavy) + Text(".com").fontWeight(.medium))
            .font(.title2)
            .foregroundStyle(Color.sobreDestacado)
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .background(Color.destacado, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            .accessibilityLabel("Hola Chamba")
    }
}

/// El círculo amarillo con la C de Chamba.
struct Avatar: View {
    var tamaño: CGFloat

    var body: some View {
        Text("C")
            .font(.system(size: tamaño * 0.52, weight: .heavy))
            .foregroundStyle(Color.sobreDestacado)
            .frame(width: tamaño, height: tamaño)
            .background(Color.destacado, in: Circle())
            .accessibilityHidden(true)
    }
}
