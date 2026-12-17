import StoreKit
import SwiftUI

/// Hola Chamba: el chat con Chamba (el agente de Vatio), el historial de avisos y la ficha. Se entra solo con el link
/// que Chamba manda por WhatsApp (holachamba.com/a/<token>), que abre la app como Universal Link.
@main
struct ChambaApp: App {
    @UIApplicationDelegateAdaptor private var delegado: AppDelegate

    var body: some Scene {
        WindowGroup {
            Raiz().environmentObject(delegado.estado)
        }
    }
}

/// Sin sesión, la bienvenida. Con sesión, el chat, y encima lo que se abre desde él.
struct Raiz: View {
    @EnvironmentObject private var estado: Estado
    @Environment(\.scenePhase) private var fase
    @Environment(\.requestReview) private var pedirResena

    var body: some View {
        Group {
            if estado.sesion == nil {
                Bienvenida()
            } else {
                NavigationStack(path: $estado.ruta) {
                    Chat().navigationDestination(for: Ruta.self) { ruta in
                        switch ruta {
                        case .ficha: Ficha()
                        case .historial: Historial()
                        case .busqueda: Busqueda()
                        case .aviso(let aviso): AvisoDetalle(aviso: aviso)
                        case .avisoDeLink(let token): AvisoDeLink(token: token)
                        }
                    }
                }
            }
        }
        // El link de WhatsApp llega aquí, con o sin sesión.
        .onOpenURL { url in
            guard let token = tokenDeEntrada(url.absoluteString) else { return }
            Task { await estado.canjear(token) }
        }
        .environment(\.openURL, OpenURLAction { url in
            Resena.alAbrir(url)
            return .systemAction
        })
        .task {
            if Resena.volvioDePostular() { Task { await Resena.pedirSiToca(pedirResena) } }
            await estado.refrescar()
        }
        // Al volver a la app se renueva el token del chat y se vuelven a contar los avisos nuevos.
        .onChange(of: fase) { fase in
            guard fase == .active else { return }
            if Resena.volvioDePostular() { Task { await Resena.pedirSiToca(pedirResena) } }
            Task { await estado.refrescar() }
        }
        .alert(
            "No pudimos entrar",
            isPresented: Binding(get: { estado.errorEntrada != nil }, set: { if !$0 { estado.errorEntrada = nil } })
        ) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(estado.errorEntrada ?? "")
        }
    }
}
