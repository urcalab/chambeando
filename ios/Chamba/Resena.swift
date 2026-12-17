import StoreKit
import SwiftUI

enum Resena {
    private static let pedidaEn = "resenaPedidaEn"
    private static let postuloEn = "resenaPostuloEn"

    static func esAviso(_ url: URL) -> Bool {
        url.host == "holachamba.com" && url.path.hasPrefix("/r/")
    }

    static func alAbrir(_ url: URL) {
        if esAviso(url) { UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: postuloEn) }
    }

    static func volvioDePostular() -> Bool {
        let desde = UserDefaults.standard.double(forKey: postuloEn)
        guard desde > 0 else { return false }
        UserDefaults.standard.removeObject(forKey: postuloEn)
        let fuera = Date().timeIntervalSince1970 - desde
        return fuera >= 30 && fuera <= 2 * 3600
    }

    @MainActor static func pedirSiToca(_ pedir: RequestReviewAction) async {
        let ahora = Date().timeIntervalSince1970
        guard ahora - UserDefaults.standard.double(forKey: pedidaEn) > 120 * 24 * 3600 else { return }
        UserDefaults.standard.set(ahora, forKey: pedidaEn)
        try? await Task.sleep(for: .seconds(1.5))
        pedir()
    }
}
