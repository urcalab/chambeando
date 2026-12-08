import StoreKit
import SwiftUI

/// El historial de avisos: lo que Chamba encontró para la persona, los más nuevos primero. Desde aquí los abre y dice si
/// le sirven. Se abre con el maletín del chat o al tocar la notificación de avisos nuevos; abrirlo los marca vistos.
struct Historial: View {
    @EnvironmentObject private var estado: Estado
    @State private var avisos: [Aviso] = []
    @State private var cargado = false
    @State private var falla: String?
    @State private var porQueNo: Aviso?
    @State private var problema: String?
    @Environment(\.requestReview) private var pedirResena
    /// Cuándo se le pidió la reseña por última vez (segundos desde 1970), para no volver a pedirla antes de 120 días.
    @AppStorage("resenaPedidaEn") private var resenaPedidaEn: Double = 0

    private var nuevos: Int { avisos.filter { $0.nuevo == true }.count }

    var body: some View {
        List {
            ForEach(avisos) { aviso in
                Section {
                    Tarjeta(
                        aviso: aviso,
                        meSirve: { Task { await opinar(aviso, util: true) } },
                        noMeSirve: { porQueNo = aviso },
                        postule: { Task { await opinar(aviso, util: true, postulo: true) } }
                    )
                } header: {
                    if aviso.id == avisos.first?.id && nuevos > 0 {
                        Text(nuevos == 1 ? "Tienes 1 aviso nuevo." : "Tienes \(nuevos) avisos nuevos.")
                    }
                }
            }
            if cargado && avisos.isEmpty || falla != nil {
                Text(falla ?? (estado.yo?.perfil == nil
                    ? "Cuando le cuentes a Chamba qué buscas, aquí van a quedar los avisos que te encuentre."
                    : "Todavía no hay avisos para ti. Chamba revisa los portales cada hora y te avisa apenas aparezca uno."))
                    .foregroundStyle(.secondary)
                    .listRowBackground(Color.clear)
            }
        }
        .overlay { if !cargado && falla == nil { ProgressView() } }
        .navigationTitle("Historial de avisos")
        .refreshable {
            await cargar()
            await estado.refrescar()
        }
        .task { if !cargado { await cargar() } }
        .sheet(item: $porQueNo) { aviso in
            PorQueNo { motivo in Task { await opinar(aviso, util: false, motivo: motivo) } }
        }
        .alert(problema ?? "", isPresented: Binding(get: { problema != nil }, set: { if !$0 { problema = nil } })) {
            Button("OK", role: .cancel) {}
        }
    }

    private func cargar() async {
        struct Respuesta: Decodable { let avisos: [Aviso] }
        do {
            let respuesta: Respuesta = try await estado.api.get("/app/avisos")
            avisos = respuesta.avisos
            falla = nil
            cargado = true
            // Alguien a quien un aviso ya le sirvió (también si se lo dijo a Chamba en el chat) es quien puede reseñar.
            if avisos.contains(where: { $0.util == true }) { await pedirResenaSiToca() }
            // Los nuevos ya se vieron: el maletín deja de marcarlos.
            if (estado.yo?.avisosNuevos ?? 0) > 0 { await estado.refrescar() }
        } catch {
            if !cargado { falla = error.localizedDescription }
        }
    }

    /// Se ve al tiro; si el backend no lo guarda, vuelve como estaba.
    private func opinar(_ aviso: Aviso, util: Bool, postulo: Bool? = nil, motivo: String? = nil) async {
        guard let i = avisos.firstIndex(where: { $0.id == aviso.id }) else { return }
        let antes = avisos[i]
        avisos[i].util = util
        if let postulo { avisos[i].postulo = postulo }
        var cuerpo: [String: Any] = ["aviso_id": aviso.id, "util": util]
        if let postulo { cuerpo["postulo"] = postulo }
        if let motivo, !motivo.isEmpty { cuerpo["motivo"] = motivo }
        do {
            try await estado.api.post("/app/opinion", cuerpo)
            if util { await pedirResenaSiToca() }
        } catch {
            if let j = avisos.firstIndex(where: { $0.id == aviso.id }) { avisos[j] = antes }
            problema = error.localizedDescription
        }
    }

    /// Pide la reseña de App Store cuando un aviso le sirvió, como mucho una vez cada 120 días: iOS decide si la muestra
    /// (tres veces al año como máximo) y la app no sabe qué contestó. Espera un poco para no taparle lo que acaba de tocar.
    private func pedirResenaSiToca() async {
        let ahora = Date().timeIntervalSince1970
        guard ahora - resenaPedidaEn > 120 * 24 * 3600 else { return }
        resenaPedidaEn = ahora
        try? await Task.sleep(for: .seconds(1.5))
        pedirResena()
    }
}

/// Un aviso: qué es y dónde, para abrirlo y decir si sirve.
private struct Tarjeta: View {
    let aviso: Aviso
    let meSirve: () -> Void
    let noMeSirve: () -> Void
    let postule: () -> Void
    @Environment(\.openURL) private var abrir

    private static let modalidades = ["hibrido": "Híbrido", "remoto": "Remoto"]

    var body: some View {
        NavigationLink(value: Ruta.aviso(aviso)) {
            VStack(alignment: .leading, spacing: 4) {
                if aviso.nuevo == true {
                    Text("Nuevo")
                        .font(.caption.bold())
                        .foregroundStyle(Color.sobreDestacado)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 2)
                        .background(Color.destacado, in: Capsule())
                        .padding(.bottom, 2)
                }
                Text(aviso.cargo).font(.headline)
                let lugar = [aviso.empresa, aviso.lugar, aviso.modalidad.flatMap { Self.modalidades[$0] }]
                    .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                if !lugar.isEmpty { Text(lugar).font(.subheadline).foregroundStyle(.secondary) }
                if let sueldo = aviso.sueldo { Text(sueldo).font(.subheadline) }
                Text((["Publicado", aviso.publicadoHace] + [aviso.portal.map { "en \($0)" }]).compactMap { $0 }.joined(separator: " "))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            .padding(.vertical, 4)
        }
        HStack(spacing: 18) {
            Button { URL(string: aviso.url).map { abrir($0) } } label: {
                Text("Ver y postular").font(.subheadline.weight(.semibold)).foregroundStyle(Color.sobreDestacado)
            }
            .buttonStyle(.borderedProminent)
            .tint(Color.destacado)
            Spacer()
            Button(action: meSirve) {
                Image(systemName: aviso.util == true ? "hand.thumbsup.fill" : "hand.thumbsup")
            }
            .foregroundStyle(aviso.util == true ? Color.accentColor : Color.secondary)
            .accessibilityLabel("Me sirve")
            .accessibilityAddTraits(aviso.util == true ? .isSelected : [])
            Button(action: noMeSirve) {
                Image(systemName: aviso.util == false ? "hand.thumbsdown.fill" : "hand.thumbsdown")
            }
            .foregroundStyle(aviso.util == false ? Color.accentColor : Color.secondary)
            .accessibilityLabel("No me sirve")
            .accessibilityAddTraits(aviso.util == false ? .isSelected : [])
        }
        .buttonStyle(.borderless)
        .font(.title3)
        if aviso.util == true {
            if aviso.postulo == true {
                Text("Postulaste. ¡Éxito!").font(.subheadline).foregroundStyle(.secondary)
            } else {
                Button(action: postule) { Label("Ya postulé", systemImage: "checkmark.circle") }
            }
        }
    }
}

/// El aviso completo, con el botón para postular en el portal.
struct AvisoDetalle: View {
    let aviso: Aviso
    @Environment(\.openURL) private var abrir

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                Text(aviso.cargo).font(.title2.bold())
                Text([aviso.empresa, aviso.lugar].compactMap { $0 }.joined(separator: " · ")).foregroundStyle(.secondary)
                if let sueldo = aviso.sueldo { Text(sueldo) }
                Text(textoChamba(aviso.descripcion ?? aviso.extracto ?? ""))
                    .tint(.enlace)
                    .textSelection(.enabled)
                    .padding(.top, 8)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(20)
        }
        .safeAreaInset(edge: .bottom) {
            Button { URL(string: aviso.url).map { abrir($0) } } label: {
                Text("Postular en \(aviso.portal ?? "el portal")").font(.headline).frame(maxWidth: .infinity, minHeight: 34)
            }
            .botonPrincipal()
            .controlSize(.large)
            .padding(.horizontal, 20)
            .padding(.vertical, 10)
            .background(.bar)
        }
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Por qué no le sirve: un motivo rápido o con sus palabras. Chamba lo usa para afinar la búsqueda.
private struct PorQueNo: View {
    let alElegir: (String) -> Void
    @Environment(\.dismiss) private var cerrar
    @State private var otro = ""

    private static let motivos = [
        "Piden experiencia que no tengo", "Queda lejos", "No es lo que estudié", "El sueldo es bajo", "El horario no me sirve",
    ]

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(Self.motivos, id: \.self) { motivo in
                        Button(motivo) { elegir(motivo) }.foregroundStyle(.primary)
                    }
                } header: {
                    Text("Con esto Chamba afina lo que te manda.")
                }
                Section {
                    TextField("Otro motivo", text: $otro, axis: .vertical)
                        .lineLimit(1...4)
                        .onSubmit { elegir(otro) }
                }
            }
            .navigationTitle("¿Por qué no te sirve?")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { cerrar() } }
                ToolbarItem(placement: .confirmationAction) { Button("Listo") { elegir(otro) } }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func elegir(_ motivo: String) {
        alElegir(String(motivo.trimmingCharacters(in: .whitespacesAndNewlines).prefix(300)))
        cerrar()
    }
}
