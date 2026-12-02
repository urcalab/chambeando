import LinkPresentation
import SwiftUI
import UserNotifications

/// La ficha de Chamba, como la de un contacto: compartirla, la búsqueda guardada, las notificaciones, pausar la
/// búsqueda, cómo funciona y la cuenta (salir y borrar los datos). Se abre tocando el encabezado del chat.
struct Ficha: View {
    @EnvironmentObject private var estado: Estado
    @Environment(\.openURL) private var abrir
    /// Lo que la persona eligió en el switch, mientras el backend lo guarda.
    @State private var activa: Bool?
    @State private var saliendo = false
    @State private var borrando = false
    @State private var problema: String?

    var body: some View {
        List {
            Section {
                VStack(spacing: 6) {
                    Avatar(tamaño: 88)
                    Text("Chamba").font(.largeTitle.bold()).padding(.top, 8)
                    Text("Un agente de IA que busca trabajo por ti")
                        .font(.headline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                    compartir.padding(.top, 14)
                    Text("¿Conoces a alguien que busca trabajo? Es gratis.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.top, 4)
                }
                .frame(maxWidth: .infinity)
                .listRowBackground(Color.clear)
            }
            Section {
                NavigationLink(value: Ruta.busqueda) {
                    fila("Tu búsqueda", estado.yo?.perfil == nil ? "Cuéntale a Chamba qué buscas" : nil, icono: "magnifyingglass")
                }
                FilaNotificaciones()
                if let activos = activa ?? estado.yo?.avisosActivos {
                    Toggle(isOn: Binding(get: { activos }, set: { nuevo in Task { await pausar(!nuevo) } })) {
                        fila(
                            "Búsqueda activa",
                            activos ? "Chamba sigue buscando avisos para ti" : "En pausa: Chamba no está buscando",
                            icono: "binoculars"
                        )
                    }
                }
            }
            Section {
                Button { abrir(URL(string: "https://holachamba.com/como-funciona")!) } label: {
                    fila("Cómo funciona", icono: "questionmark.circle")
                }
                Button { abrir(URL(string: "https://holachamba.com/terminos")!) } label: {
                    fila("Términos y privacidad", icono: "doc.text")
                }
            }
            Section {
                // Sin número no hay cómo volver a entrar: solo queda borrar los datos.
                if let telefono = estado.yo?.telefono {
                    Button { saliendo = true } label: {
                        fila("Cerrar sesión", telefono, icono: "rectangle.portrait.and.arrow.right")
                    }
                }
                Button(role: .destructive) { borrando = true } label: {
                    Label("Borrar mis datos", systemImage: "trash")
                }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("¿Cerrar sesión?", isPresented: $saliendo, titleVisibility: .visible) {
            Button("Cerrar sesión", role: .destructive) { Task { await estado.salir() } }
        } message: {
            Text("Para volver a entrar, pídele un link a Chamba por WhatsApp.")
        }
        .alert("¿Borrar tus datos?", isPresented: $borrando) {
            Button("Cancelar", role: .cancel) {}
            Button("Borrar", role: .destructive) { Task { await borrar() } }
        } message: {
            Text("Se borra tu perfil y los avisos que te mandamos, y se cierra tu sesión. No se puede deshacer.")
        }
        .alert(problema ?? "", isPresented: Binding(get: { problema != nil }, set: { if !$0 { problema = nil } })) {
            Button("OK", role: .cancel) {}
        }
    }

    /// Compartir Chamba, bajo el nombre como las acciones de un contacto, en el amarillo de la C. Con un estilo con borde,
    /// en la fila de la lista solo responde el botón, no el resto del encabezado.
    private var compartir: some View {
        Button { compartirChamba(estado) } label: {
            Label("Compartir Chamba", systemImage: "square.and.arrow.up")
                .font(.headline)
                .padding(.horizontal, 10)
                .frame(minHeight: 34)
        }
        .buttonStyle(.borderedProminent)
        .buttonBorderShape(.capsule)
        .tint(Color.destacado)
        .foregroundStyle(Color.sobreDestacado)
        .controlSize(.large)
    }

    private func fila(_ titulo: String, _ detalle: String? = nil, icono: String) -> some View {
        Label {
            VStack(alignment: .leading, spacing: 2) {
                Text(titulo).foregroundStyle(Color.primary)
                if let detalle { Text(detalle).font(.footnote).foregroundStyle(Color.secondary) }
            }
        } icon: {
            Image(systemName: icono)
        }
    }

    private func pausar(_ pausar: Bool) async {
        activa = !pausar
        do { try await estado.pausar(pausar) } catch { problema = error.localizedDescription }
        activa = nil
    }

    private func borrar() async {
        do { try await estado.borrar() } catch { problema = error.localizedDescription }
    }
}

/// Si el teléfono deja que Chamba mande notificaciones, y un botón para activarlas si no: sin ellas no le llegan los
/// avisos nuevos. Se vuelve a mirar al volver de Ajustes.
private struct FilaNotificaciones: View {
    @EnvironmentObject private var estado: Estado
    @Environment(\.scenePhase) private var fase
    @State private var permiso: UNAuthorizationStatus?

    private var activas: Bool { [.authorized, .provisional, .ephemeral].contains(permiso) }

    var body: some View {
        HStack {
            Label {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Notificaciones")
                    if permiso != nil {
                        Text(activas ? "Activadas: te llegan los avisos nuevos" : "Desactivadas: actívalas para que te lleguen los avisos nuevos")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
            } icon: {
                Image(systemName: activas || permiso == nil ? "bell.badge" : "bell.slash")
                    .foregroundStyle(activas || permiso == nil ? Color.accentColor : Color.red)
            }
            if permiso != nil && !activas {
                Spacer()
                Button {
                    Task {
                        await estado.activarNotificaciones()
                        await leer()
                    }
                } label: {
                    Text("Activar").fontWeight(.semibold)
                }
                .botonPrincipal()
                .controlSize(.small)
            }
        }
        .task { await leer() }
        .onChange(of: fase) { if $0 == .active { Task { await leer() } } }
    }

    private func leer() async {
        permiso = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }
}

/// Comparte Chamba con la hoja de compartir del sistema. El link es la landing con el ref de la persona
/// (holachamba.com/i/<ref>), para contar las visitas que trae cada una. La tarjeta de Chamba (brand/compartir.html) va
/// con el texto, y queda anotado en el backend si la mandó y por qué app.
@MainActor
private func compartirChamba(_ estado: Estado) {
    let api = estado.api
    let link = estado.yo?.ref.map { "https://holachamba.com/i/\($0)" } ?? "https://holachamba.com"
    let texto = "Te recomiendo Chamba, un agente de IA que busca trabajo por ti: le cuentas qué buscas y te avisa cuando aparece algo. Es gratis. \(link)"
    let tarjeta = Bundle.main.url(forResource: "Chamba", withExtension: "png")
    let hoja = UIActivityViewController(
        activityItems: [TextoParaCompartir(texto: texto, tarjeta: tarjeta)] + (tarjeta.map { [$0] } ?? []),
        applicationActivities: nil
    )
    func anotar(_ cuerpo: [String: String]) { Task { _ = try? await api.post("/app/compartir", cuerpo) } }
    hoja.completionWithItemsHandler = { app, enviada, _, _ in
        var cuerpo = ["resultado": enviada ? "enviada" : "cancelada"]
        if enviada, let app { cuerpo["app"] = app.rawValue }
        anotar(cuerpo)
    }
    let ventana = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
    guard var arriba = ventana?.rootViewController else { return anotar(["resultado": "no_disponible"]) }
    while let encima = arriba.presentedViewController { arriba = encima }
    arriba.present(hoja, animated: true)
}

/// El texto que se comparte, con el asunto para el correo y la vista previa de la hoja: el título y la tarjeta.
private final class TextoParaCompartir: NSObject, UIActivityItemSource {
    let texto: String
    let tarjeta: URL?

    init(texto: String, tarjeta: URL?) {
        self.texto = texto
        self.tarjeta = tarjeta
    }

    func activityViewControllerPlaceholderItem(_ hoja: UIActivityViewController) -> Any { texto }

    func activityViewController(_ hoja: UIActivityViewController, itemForActivityType tipo: UIActivity.ActivityType?) -> Any? { texto }

    func activityViewController(_ hoja: UIActivityViewController, subjectForActivityType tipo: UIActivity.ActivityType?) -> String {
        "Chamba busca trabajo por ti"
    }

    func activityViewControllerLinkMetadata(_ hoja: UIActivityViewController) -> LPLinkMetadata? {
        let vista = LPLinkMetadata()
        vista.title = "Chamba busca trabajo por ti"
        if let tarjeta { vista.imageProvider = NSItemProvider(contentsOf: tarjeta) }
        return vista
    }
}
