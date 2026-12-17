import SwiftUI

func tokenDeAviso(_ url: URL) -> String? {
    guard Resena.esAviso(url) else { return nil }
    let token = url.path.dropFirst("/r/".count)
    return token.isEmpty || token.contains("/") ? nil : String(token)
}

struct AvisoEnChat {
    let titulo: String
    let datos: [String]
    let link: URL
    let token: String

    init?(_ parte: String) {
        let links = parte.matches(of: /https?:\/\/holachamba\.com\/r\/[A-Za-z0-9]+/)
        guard links.count == 1, let texto = links.first.map({ String($0.output) }),
              let link = URL(string: texto), let token = tokenDeAviso(link) else { return nil }
        let lineas = parte.split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty && !$0.contains(texto) }
        guard let titulo = lineas.first else { return nil }
        self.titulo = titulo
        datos = Array(lineas.dropFirst())
        self.link = link
        self.token = token
    }
}

struct TarjetaAviso: View {
    let aviso: AvisoEnChat
    @EnvironmentObject private var estado: Estado

    var body: some View {
        let forma = RoundedRectangle(cornerRadius: 18, style: .continuous)
        HStack {
            VStack(alignment: .leading, spacing: 0) {
                Button(action: abrir) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(textoChamba(aviso.titulo)).font(.headline)
                        ForEach(Array(aviso.datos.enumerated()), id: \.offset) { _, dato in
                            Text(textoChamba(dato))
                                .font(.subheadline)
                                .foregroundStyle(dato.hasPrefix("Sueldo") ? Color.primary : Color.secondary)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 14)
                    .padding(.top, 12)
                    .padding(.bottom, 10)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint("Abre el aviso completo")
                HStack(spacing: 12) {
                    Button(action: postular) {
                        Text("Postular").font(.subheadline.weight(.semibold)).foregroundStyle(Color.sobreDestacado)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(Color.destacado)
                    Spacer()
                    Button(action: abrir) {
                        HStack(spacing: 4) {
                            Text("Ver aviso")
                            Image(systemName: "chevron.right").font(.caption.weight(.semibold))
                        }
                        .font(.subheadline.weight(.semibold))
                    }
                    .tint(.enlace)
                }
                .padding(.horizontal, 14)
                .padding(.bottom, 12)
            }
            .background(Color.superficie, in: forma)
            .contentShape(.contextMenuPreview, forma)
            .contextMenu {
                Button { UIPasteboard.general.string = aviso.link.absoluteString } label: {
                    Label("Copiar link", systemImage: "link")
                }
            }
            Spacer(minLength: 48)
        }
    }

    private func abrir() { estado.ruta.append(.avisoDeLink(aviso.token)) }

    private func postular() {
        Resena.alAbrir(aviso.link)
        UIApplication.shared.open(aviso.link)
    }
}

struct AvisoDeLink: View {
    let token: String
    @EnvironmentObject private var estado: Estado
    @Environment(\.openURL) private var abrir
    @State private var aviso: Aviso?
    @State private var falla: String?

    var body: some View {
        Group {
            if let aviso {
                AvisoDetalle(aviso: aviso)
            } else if let falla {
                VStack(spacing: 14) {
                    Text(falla).multilineTextAlignment(.center).foregroundStyle(.secondary)
                    Button("Abrir en el portal") { URL(string: "https://holachamba.com/r/\(token)").map { abrir($0) } }
                }
                .padding(32)
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .navigationBarTitleDisplayMode(.inline)
        .task { if aviso == nil { await cargar() } }
    }

    private func cargar() async {
        do {
            aviso = try await estado.api.get("/app/avisos/\(token)")
            if (estado.yo?.avisosNuevos ?? 0) > 0 { await estado.refrescar() }
        } catch {
            falla = error.localizedDescription
        }
    }
}
