import SwiftUI

/// La bienvenida, sin sesión. Quien es nuevo toca Empezar y habla con Chamba de inmediato, sin escribir nada. Quien ya le
/// habla por WhatsApp toca el link que Chamba le mandó (abre la app y entra con su búsqueda) o lo pega aquí: la página
/// del link lo copia antes de llevarlo al App Store, y el botón de pegar del sistema no pide permiso.
struct Bienvenida: View {
    @EnvironmentObject private var estado: Estado

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Logo()
                Text("Chamba busca trabajo por ti")
                    .font(.largeTitle.bold())
                    .padding(.top, 12)
                Text("Le cuentas qué buscas y te avisa cuando aparece un aviso que te sirve, de los portales de empleo más grandes de tu país. Es gratis.")
                    .font(.title3)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 24)
            .padding(.top, 48)
        }
        .safeAreaInset(edge: .bottom) { entrar }
        .background(Color.papel.ignoresSafeArea())
    }

    private var entrar: some View {
        VStack(spacing: 14) {
            if estado.entrando {
                ProgressView("Entrando…").frame(minHeight: 50)
            } else {
                Button { Task { await estado.empezar() } } label: {
                    Text("Empezar")
                        .font(.headline)
                        .frame(maxWidth: .infinity, minHeight: 34)
                }
                .botonPrincipal()
                .controlSize(.large)
            }
            Text("¿Ya hablas con Chamba por WhatsApp? Toca el link que te mandó, o pégalo aquí, y entras con tu búsqueda.")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            PasteButton(payloadType: String.self) { textos in
                Task { @MainActor in pegar(textos.first ?? "") }
            }
            .buttonBorderShape(.capsule)
            .labelStyle(.titleAndIcon)
            .disabled(estado.entrando)
            Text("Al empezar aceptas los [términos y la política de privacidad](https://holachamba.com/terminos). Guardamos lo que le cuentas a Chamba sobre el trabajo que buscas, y tu número si entras con tu link de WhatsApp.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.top, 8)
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 8)
        .background(Color.papel)
    }

    private func pegar(_ texto: String) {
        guard let token = tokenDeEntrada(texto) else {
            estado.errorEntrada = "Lo que copiaste no es un link de Chamba. Copia el link que te mandó por WhatsApp y vuelve a pegarlo."
            return
        }
        Task { await estado.canjear(token) }
    }
}
