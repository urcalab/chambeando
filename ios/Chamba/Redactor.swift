import AVFoundation
import ImageIO
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers
import Vatio

/// El composer, como el de WhatsApp:
/// - el + manda fotos, una foto con la cámara o un documento (el CV en PDF, por ejemplo);
/// - a la derecha, el micrófono: se mantiene presionado para grabar una nota de voz y se desliza a la izquierda para
///   cancelar. Con algo escrito o adjunto, en su lugar va el botón de enviar.
/// Vatio lee lo que llega: las fotos y los PDF los ve el agente, y la nota de voz le llega transcrita.
struct Redactor: View {
    @ObservedObject var chat: VatioChat
    @EnvironmentObject private var estado: Estado
    @StateObject private var grabadora = Grabadora()
    @State private var texto = ""
    @State private var adjuntos: [Pendiente] = []
    @State private var enviando = false
    @State private var problema: String?
    @State private var fotos: [PhotosPickerItem] = []
    @State private var eligiendoFotos = false
    @State private var eligiendoDocumento = false
    @State private var usandoCamara = false
    @GestureState private var presionando = false
    @State private var cancelar = false
    /// Abrir otra pantalla esconde el teclado, y al volver al chat sigue abajo: si no, iOS lo vuelve a subir.
    @FocusState private var escribiendo: Bool

    /// Lo que acepta Vatio por mensaje: hasta 4 archivos de hasta 8 MB.
    private static let maxAdjuntos = 4

    private var listo: Bool { !texto.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !adjuntos.isEmpty }

    var body: some View {
        VStack(spacing: 0) {
            if !adjuntos.isEmpty { pendientes }
            HStack(alignment: .bottom, spacing: 8) {
                // La parte izquierda cambia mientras se graba; el micrófono queda en su lugar para no cortar el gesto.
                if let inicio = grabadora.inicio { grabacion(desde: inicio) } else { mas; campo }
                if listo && grabadora.inicio == nil { enviar } else { microfono }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
        }
        .background(.bar)
        .photosPicker(
            isPresented: $eligiendoFotos, selection: $fotos,
            maxSelectionCount: max(1, Self.maxAdjuntos - adjuntos.count), matching: .images
        )
        .onChange(of: fotos) { elegidas in
            guard !elegidas.isEmpty else { return }
            fotos = []
            Task {
                for foto in elegidas {
                    guard let datos = try? await foto.loadTransferable(type: Data.self) else { continue }
                    agregar(datos, nombre: "foto.jpg", tipo: .image)
                }
            }
        }
        .fileImporter(isPresented: $eligiendoDocumento, allowedContentTypes: [.pdf, .image, .plainText], allowsMultipleSelection: true) {
            guard case .success(let archivos) = $0 else { return }
            for archivo in archivos { agregar(archivo) }
        }
        .fullScreenCover(isPresented: $usandoCamara) {
            Camara { foto in foto.jpegData(compressionQuality: 0.9).map { agregar($0, nombre: "foto.jpg", tipo: .image) } }
                .ignoresSafeArea()
        }
        .onChange(of: presionando) { presionando in
            if presionando { empezarGrabacion() } else { terminarGrabacion() }
        }
        .alert(problema ?? "", isPresented: Binding(get: { problema != nil }, set: { if !$0 { problema = nil } })) {
            Button("OK", role: .cancel) {}
        }
    }

    private var mas: some View {
        Menu {
            Button { eligiendoFotos = true } label: { Label("Fotos", systemImage: "photo.on.rectangle") }
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Button { usandoCamara = true } label: { Label("Cámara", systemImage: "camera") }
            }
            Button { eligiendoDocumento = true } label: { Label("Documento", systemImage: "doc") }
        } label: {
            Image(systemName: "plus")
                .font(.title2.weight(.medium))
                .frame(width: 34, height: 40)
        }
        .disabled(adjuntos.count >= Self.maxAdjuntos)
        .accessibilityLabel("Adjuntar")
    }

    private var campo: some View {
        TextField("Mensaje", text: $texto, axis: .vertical)
            .focused($escribiendo)
            .onChange(of: estado.ruta.isEmpty) { enElChat in if !enElChat { escribiendo = false } }
            .lineLimit(1...5)
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
            .frame(minHeight: 40)
            .background(Color.superficie, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Color.primary.opacity(0.12)))
    }

    private var enviar: some View {
        Button {
            Task { await mandar() }
        } label: {
            Image(systemName: "arrow.up")
                .font(.body.weight(.bold))
                .foregroundStyle(Color.sobreAcento)
                .frame(width: 40, height: 40)
                .background(Color.accentColor, in: Circle())
        }
        .disabled(enviando)
        .accessibilityLabel("Enviar")
    }

    private var microfono: some View {
        let grabando = grabadora.inicio != nil
        return Image(systemName: "mic.fill")
            .font(.body.weight(.semibold))
            .foregroundStyle(grabando ? Color.white : Color.sobreAcento)
            .frame(width: 40, height: 40)
            .background(grabando ? Color.red : Color.accentColor, in: Circle())
            .scaleEffect(grabando ? 1.2 : 1)
            .animation(.spring(response: 0.25), value: grabando)
            .gesture(
                DragGesture(minimumDistance: 0)
                    .updating($presionando) { _, presionando, _ in presionando = true }
                    .onChanged { cancelar = $0.translation.width < -90 }
            )
            .accessibilityElement()
            .accessibilityLabel("Nota de voz")
            .accessibilityHint("Mantén presionado para grabar y suelta para mandarla")
            .accessibilityAddTraits(.isButton)
    }

    private func grabacion(desde inicio: Date) -> some View {
        HStack(spacing: 8) {
            Image(systemName: cancelar ? "trash" : "circle.fill")
                .font(cancelar ? .body : .caption)
                .foregroundStyle(.red)
            TimelineView(.periodic(from: inicio, by: 0.5)) { momento in
                Text(Duration.seconds(momento.date.timeIntervalSince(inicio)).formatted(.time(pattern: .minuteSecond(padMinuteToLength: 1))))
                    .monospacedDigit()
            }
            Spacer(minLength: 8)
            Text(cancelar ? "Suelta para cancelar" : "‹ Desliza para cancelar")
                .font(.subheadline)
                .foregroundStyle(cancelar ? Color.red : Color.secondary)
                .lineLimit(1)
        }
        .padding(.horizontal, 14)
        .frame(height: 40)
        .background(Color.superficie, in: Capsule())
    }

    private var pendientes: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 10) {
                ForEach(adjuntos) { adjunto in
                    Group {
                        if let miniatura = adjunto.miniatura {
                            Image(uiImage: miniatura).resizable().scaledToFill().frame(width: 64, height: 64)
                        } else {
                            Label(adjunto.nombre, systemImage: "doc")
                                .font(.caption)
                                .lineLimit(2)
                                .padding(8)
                                .frame(width: 140, height: 64, alignment: .leading)
                                .background(Color.superficie)
                        }
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(alignment: .topTrailing) {
                        Button { adjuntos.removeAll { $0.id == adjunto.id } } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.title3)
                                .symbolRenderingMode(.palette)
                                .foregroundStyle(Color.white, Color.black.opacity(0.6))
                        }
                        .offset(x: 6, y: -6)
                        .accessibilityLabel("Quitar \(adjunto.nombre)")
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.top, 14)
        }
    }

    private func mandar() async {
        guard listo, !enviando else { return }
        let texto = self.texto.trimmingCharacters(in: .whitespacesAndNewlines)
        let adjuntos = self.adjuntos
        self.texto = ""
        self.adjuntos = []
        enviando = true
        defer { enviando = false }
        do {
            try await chat.send(texto, attachments: adjuntos.map(\.upload))
        } catch {
            // Lo que no salió vuelve al composer.
            self.texto = texto
            self.adjuntos = adjuntos
            problema = estado.problemaAlEnviar(error)
        }
    }

    /// Un documento elegido en Archivos.
    private func agregar(_ archivo: URL) {
        let acceso = archivo.startAccessingSecurityScopedResource()
        defer { if acceso { archivo.stopAccessingSecurityScopedResource() } }
        let tipo = UTType(filenameExtension: archivo.pathExtension)
        let tamaño = (try? archivo.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
        guard tipo?.conforms(to: .image) == true || tamaño <= VatioUpload.maxBytes else {
            problema = "\(archivo.lastPathComponent) pesa más de 8 MB."
            return
        }
        guard let datos = try? Data(contentsOf: archivo) else {
            problema = "No pudimos abrir \(archivo.lastPathComponent)."
            return
        }
        agregar(datos, nombre: archivo.lastPathComponent, tipo: tipo)
    }

    private func agregar(_ datos: Data, nombre: String, tipo: UTType?) {
        guard adjuntos.count < Self.maxAdjuntos else {
            problema = "Puedes mandar hasta 4 archivos por mensaje."
            return
        }
        // Las fotos van como JPEG de hasta 2000 px por lado: se ven bien y pesan mucho menos que el original.
        if tipo?.conforms(to: .image) == true, let foto = reducida(datos), let jpeg = foto.jpegData(compressionQuality: 0.85) {
            let nombre = (nombre as NSString).deletingPathExtension + ".jpg"
            let upload = VatioUpload(data: jpeg, filename: nombre, contentType: "image/jpeg")
            adjuntos.append(Pendiente(upload: upload, nombre: nombre, miniatura: foto.preparingThumbnail(of: CGSize(width: 128, height: 128))))
            return
        }
        guard datos.count <= VatioUpload.maxBytes else {
            problema = "\(nombre) pesa más de 8 MB."
            return
        }
        let upload = VatioUpload(data: datos, filename: nombre, contentType: tipo?.preferredMIMEType ?? "application/octet-stream")
        adjuntos.append(Pendiente(upload: upload, nombre: nombre, miniatura: nil))
    }

    private func empezarGrabacion() {
        cancelar = false
        let sesion = AVAudioSession.sharedInstance()
        switch sesion.recordPermission {
        case .undetermined:
            // El teléfono pregunta; con el permiso, la próxima vez que lo mantenga presionado graba.
            sesion.requestRecordPermission { _ in }
        case .denied:
            problema = "Para mandar notas de voz, dale permiso al micrófono a Chamba en Ajustes."
        default:
            if grabadora.empezar() {
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            } else {
                problema = "No pudimos grabar. Inténtalo de nuevo."
            }
        }
    }

    private func terminarGrabacion() {
        guard let inicio = grabadora.inicio else { return }
        // Un toque corto no es una nota de voz.
        let corta = Date().timeIntervalSince(inicio) < 0.8
        let nota = grabadora.terminar(descartar: cancelar || corta)
        if corta && !cancelar { problema = "Mantén presionado el micrófono para grabar una nota de voz." }
        guard let nota else { return }
        Task {
            do { try await chat.send(attachments: [nota]) } catch { problema = estado.problemaAlEnviar(error) }
        }
    }
}

/// Un archivo listo para mandar, con su miniatura si es una foto.
private struct Pendiente: Identifiable {
    let id = UUID()
    let upload: VatioUpload
    let nombre: String
    let miniatura: UIImage?
}

/// Una foto de hasta 2000 px por lado, derecha. ImageIO la reduce sin abrir el original entero en memoria.
private func reducida(_ datos: Data) -> UIImage? {
    let opciones = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: 2000,
    ] as CFDictionary
    guard let fuente = CGImageSourceCreateWithData(datos as CFData, nil),
          let imagen = CGImageSourceCreateThumbnailAtIndex(fuente, 0, opciones) else { return nil }
    return UIImage(cgImage: imagen)
}

/// Graba la nota de voz en AAC (.m4a), que Vatio transcribe.
@MainActor
final class Grabadora: ObservableObject {
    @Published private(set) var inicio: Date?
    private var grabador: AVAudioRecorder?

    func empezar() -> Bool {
        let archivo = FileManager.default.temporaryDirectory.appendingPathComponent("nota-\(UUID().uuidString).m4a")
        let ajustes: [String: Any] = [
            AVFormatIDKey: Int(kAudioFormatMPEG4AAC), AVSampleRateKey: 44_100, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 64_000,
        ]
        do {
            try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
            try AVAudioSession.sharedInstance().setActive(true)
            let grabador = try AVAudioRecorder(url: archivo, settings: ajustes)
            // Hasta 5 minutos: después se detiene sola, y al soltar se manda lo grabado.
            guard grabador.record(forDuration: 300) else { return false }
            self.grabador = grabador
            inicio = Date()
            return true
        } catch {
            return false
        }
    }

    /// Termina la grabación y devuelve la nota, salvo que haya que descartarla.
    func terminar(descartar: Bool) -> VatioUpload? {
        guard let grabador else { return nil }
        grabador.stop()
        self.grabador = nil
        inicio = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        defer { try? FileManager.default.removeItem(at: grabador.url) }
        guard !descartar, let datos = try? Data(contentsOf: grabador.url) else { return nil }
        return VatioUpload(data: datos, filename: "nota.m4a", contentType: "audio/mp4")
    }
}

/// La cámara del sistema, para sacarle una foto al CV.
private struct Camara: UIViewControllerRepresentable {
    let alSacar: (UIImage) -> Void
    @Environment(\.dismiss) private var cerrar

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let camara = UIImagePickerController()
        camara.sourceType = .camera
        camara.delegate = context.coordinator
        return camara
    }

    func updateUIViewController(_ camara: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinador { Coordinador(self) }

    final class Coordinador: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let camara: Camara
        init(_ camara: Camara) { self.camara = camara }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let foto = info[.originalImage] as? UIImage { camara.alSacar(foto) }
            camara.cerrar()
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { camara.cerrar() }
    }
}
