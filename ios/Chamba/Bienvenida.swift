import SwiftUI

/// La bienvenida, sin sesión. Para entrar se le escribe a Chamba por WhatsApp y Chamba contesta con un link que abre la
/// app. "Tengo un link" sirve para quien instaló la app después de recibirlo, y para la revisión de las tiendas.
struct Bienvenida: View {
    @EnvironmentObject private var estado: Estado
    @Environment(\.openURL) private var abrir
    @State private var pegando = false
    @State private var link = ""

    private static let whatsapp = URL(string: "https://wa.me/56945765514?text=Hola%20Chamba%2C%20quiero%20entrar%20a%20la%20app")!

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
        .alert("Pega tu link", isPresented: $pegando) {
            TextField("holachamba.com/a/…", text: $link)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Cancelar", role: .cancel) {}
            Button("Entrar") { canjear() }
        } message: {
            Text("El link para entrar que te mandó Chamba por WhatsApp.")
        }
    }

    private var entrar: some View {
        VStack(spacing: 14) {
            if estado.entrando {
                ProgressView("Entrando…").frame(minHeight: 50)
            } else {
                Button { abrir(Self.whatsapp) } label: {
                    Label("Entrar con WhatsApp", systemImage: "message.fill")
                        .font(.headline)
                        .frame(maxWidth: .infinity, minHeight: 34)
                }
                .botonPrincipal()
                .controlSize(.large)
            }
            Text("Chamba te manda un link por WhatsApp. Tócalo y entras.")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            Button("Tengo un link") {
                link = ""
                pegando = true
            }
            .font(.subheadline.weight(.semibold))
            .disabled(estado.entrando)
            Text("Al entrar aceptas los [términos y la política de privacidad](https://holachamba.com/terminos). Solo guardamos tu número y lo que le cuentas a Chamba sobre el trabajo que buscas.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.top, 8)
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 8)
        .background(Color.papel)
    }

    private func canjear() {
        guard let token = tokenDeEntrada(link) else {
            estado.errorEntrada = "Ese no parece un link de Chamba. Pégalo tal como te llegó por WhatsApp."
            return
        }
        Task { await estado.canjear(token) }
    }
}
