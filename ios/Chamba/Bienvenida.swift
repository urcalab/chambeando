import SwiftUI

/// La bienvenida, sin sesión. Quien es nuevo toca Empezar y habla con Chamba de inmediato, sin escribir nada. Quien ya le
/// habla por WhatsApp no pasa por aquí: toca el link que Chamba le mandó, que abre la app y entra con su búsqueda.
struct Bienvenida: View {
    @EnvironmentObject private var estado: Estado

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Avatar(tamaño: 72)
                Text("El agente Chamba busca trabajo por ti")
                    .font(.largeTitle.bold())
                    .padding(.top, 12)
                Text("Le cuentas qué buscas y te avisa cuando aparece un aviso que te sirve, de los portales de empleo más grandes de Chile. Es gratis.")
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
                    Text("Aceptar y empezar")
                        .font(.headline)
                        .frame(maxWidth: .infinity, minHeight: 34)
                }
                .botonPrincipal()
                .controlSize(.large)
            }
            Text("Chamba es un agente de IA: lo que le escribes o le mandas (tu CV, fotos, notas de voz) lo procesan servicios de IA de terceros para responderte y elegir avisos. Al empezar aceptas eso y los [términos y la política de privacidad](https://holachamba.com/terminos).")
                .font(.caption)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 8)
        .background(Color.papel)
    }
}
