import SwiftUI
import UserNotifications

/// Las notificaciones llegan por APNs directo, sin Firebase: el backend le manda al token de este teléfono. `pantalla`
/// dice qué abrir al tocarla: "chat" cuando Chamba escribió en la conversación (los avisos nuevos llegan así, como un
/// mensaje suyo), y el historial en cualquier otro caso.
@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    let estado = Estado()

    func application(
        _ application: UIApplication, didFinishLaunchingWithOptions _: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        Task { await estado.guardarTokenPush(token) }
    }

    // Sin APNs (sin internet, o un simulador que no lo tiene): la app sigue sin notificaciones.
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {}

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let pantalla = response.notification.request.content.userInfo["pantalla"] as? String
        if pantalla == "chat" { await estado.abrirChat() } else { await estado.abrirHistorial() }
    }

    // Con la app abierta también se muestra, y el maletín se pone al día. Lo que Chamba escribió no se avisa si la
    // persona está mirando el chat: lo ve llegar ahí, como en WhatsApp.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        let pantalla = notification.request.content.userInfo["pantalla"] as? String
        await estado.refrescar()
        if pantalla == "chat", await estado.enChat { return [] }
        return [.banner, .list, .sound]
    }
}

extension Estado {
    /// Pide permiso para las notificaciones (si nunca se pidió) y registra el teléfono en APNs; el token llega al
    /// AppDelegate. Una vez por sesión, porque el backend lo asocia a la sesión.
    func registrarPush() async {
        guard !pushRegistrado else { return }
        pushRegistrado = true
        let centro = UNUserNotificationCenter.current()
        if await centro.notificationSettings().authorizationStatus == .notDetermined {
            _ = try? await centro.requestAuthorization(options: [.alert, .sound])
        }
        switch await centro.notificationSettings().authorizationStatus {
        case .authorized, .provisional, .ephemeral: UIApplication.shared.registerForRemoteNotifications()
        default: break
        }
    }

    /// Desde la ficha: si nunca se pidió, el teléfono pregunta; si ya dijo que no, solo se prenden en Ajustes.
    func activarNotificaciones() async {
        if await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .notDetermined {
            pushRegistrado = false
            await registrarPush()
        } else if let ajustes = URL(string: UIApplication.openNotificationSettingsURLString) {
            await UIApplication.shared.open(ajustes)
        }
    }

    func guardarTokenPush(_ token: Data) async {
        // Un build de Xcode recibe tokens del APNs de desarrollo; TestFlight y el App Store, del de producción.
        #if DEBUG
        let plataforma = "ios-sandbox"
        #else
        let plataforma = "ios"
        #endif
        let hex = token.map { String(format: "%02x", $0) }.joined()
        _ = try? await api.post("/app/push", ["token": hex, "plataforma": plataforma])
    }

    func abrirHistorial() {
        if sesion != nil { ruta = [.historial] }
    }

    /// Vuelve al chat, cerrando lo que esté abierto encima.
    func abrirChat() {
        ruta = []
    }

    /// La persona está mirando el chat.
    var enChat: Bool { sesion != nil && ruta.isEmpty }
}
