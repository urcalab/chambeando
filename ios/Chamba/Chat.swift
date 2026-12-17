import SwiftUI
import Vatio

/// La conversación con Chamba, como un chat de WhatsApp: tocar el encabezado abre la ficha de Chamba, y el maletín, el
/// historial de avisos. Lo que la persona le cuenta queda como su perfil (guardar_preferencias), igual que por
/// WhatsApp: el token del chat lleva su número.
struct Chat: View {
    @EnvironmentObject private var estado: Estado

    var body: some View {
        Group {
            if let chat = estado.chat {
                Conversacion(chat: chat)
            } else if let falla = estado.falla {
                VStack(spacing: 14) {
                    Text(falla).multilineTextAlignment(.center).foregroundStyle(.secondary)
                    Button("Reintentar") { Task { await estado.refrescar() } }
                }
                .padding(32)
            } else if estado.yo == nil {
                ProgressView()
            } else {
                Text("El chat no está disponible en este momento.").foregroundStyle(.secondary).padding(32)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.fondoChat.ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            // A la izquierda como en WhatsApp. En iOS 26 va en una cápsula de vidrio, como el maletín: sin ella
            // (sharedBackgroundVisibility(.hidden)) queda un rectángulo detrás del botón de volver de las otras páginas.
            ToolbarItem(placement: .navigationBarLeading) { encabezado }
            ToolbarItem(placement: .navigationBarTrailing) {
                Maletin(nuevos: estado.yo?.avisosNuevos ?? 0) { estado.ruta.append(.historial) }
            }
        }
    }

    private var encabezado: some View {
        Button { estado.ruta.append(.ficha) } label: {
            if let chat = estado.chat { Encabezado(chat: chat) } else { Encabezado.contenido(escribiendo: false) }
        }
        .buttonStyle(.plain)
        .accessibilityHint("Abre la ficha de Chamba y tu búsqueda")
    }
}

/// Avatar, nombre y, debajo, "escribiendo…" mientras Chamba responde.
private struct Encabezado: View {
    @ObservedObject var chat: VatioChat

    var body: some View { Self.contenido(escribiendo: chat.isTyping) }

    static func contenido(escribiendo: Bool) -> some View {
        HStack(spacing: 10) {
            Avatar(tamaño: 36)
            VStack(alignment: .leading, spacing: 1) {
                Text("Chamba").font(.headline)
                Text(escribiendo ? "escribiendo…" : "toca aquí para ver tu búsqueda")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        // Aire a la derecha, para que el texto no toque el borde de la cápsula.
        .padding(.trailing, 10)
        // La barra achica lo que va a los lados: el encabezado ocupa lo que necesita.
        .fixedSize()
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .contentShape(Rectangle())
    }
}

/// El maletín del historial, con el número de avisos nuevos.
private struct Maletin: View {
    let nuevos: Int
    let abrir: () -> Void

    var body: some View {
        if #available(iOS 26, *) {
            // Desde iOS 26 la barra dibuja el número sobre el botón, fuera de la cápsula de vidrio, y el maletín
            // queda centrado en ella.
            Button("Historial de avisos", systemImage: "briefcase", action: abrir).badge(nuevos)
        } else {
            anterior
        }
    }

    /// Antes de iOS 26: el número va dentro del marco del botón, porque la barra recorta lo que se sale. Sin avisos
    /// nuevos, el maletín va solo, sin el espacio para el número.
    private var anterior: some View {
        Button(action: abrir) {
            ZStack(alignment: .topTrailing) {
                Image(systemName: "briefcase").padding(.top, nuevos > 0 ? 7 : 0).padding(.trailing, nuevos > 0 ? 9 : 0)
                if nuevos > 0 {
                    Text("\(nuevos)")
                        .font(.caption2.bold())
                        .monospacedDigit()
                        .foregroundStyle(Color.sobreDestacado)
                        .padding(.horizontal, 5)
                        .frame(minWidth: 18, minHeight: 18)
                        .background(Color.destacado, in: Capsule())
                }
            }
        }
        .accessibilityLabel(nuevos > 0 ? "Historial de avisos, \(nuevos) nuevos" : "Historial de avisos")
    }
}

private struct Conversacion: View {
    @ObservedObject var chat: VatioChat
    @EnvironmentObject private var estado: Estado
    @StateObject private var ritmo = Ritmo()
    @State private var problema: String?

    private static let saludo = "¡Hola! Soy Chamba, busco trabajo por ti. Cuéntame qué estudias o qué te gustaría hacer, si es tu primer trabajo, qué tipo de trabajo buscas y dónde, y te aviso cuando aparezca algo que te sirva. Si tienes tu CV, mándamelo con el +."
    private static let sugerencias = [
        "Busco mi primer trabajo", "Busco una práctica", "Busco algo part-time mientras estudio", "¿Cómo funciona?",
    ]
    private static let saludoDeVuelta = "¡Hola de nuevo! Tu búsqueda sigue guardada, así que no tienes que contarme nada otra vez. Tus avisos están en el maletín, arriba a la derecha, y te escribo aquí apenas aparezca algo nuevo."
    private static let sugerenciasDeVuelta = ["¿Hay avisos nuevos?", "Quiero cambiar mi búsqueda"]
    private static let fondo = "fondo"

    /// Las respuestas de Chamba. Cuando llega una, el perfil o los avisos pueden haber cambiado y se vuelven a leer.
    private var respuestas: Int { chat.messages.filter { !$0.isFromVisitor && !$0.isPending }.count }

    var body: some View {
        ScrollViewReader { lista in
            ScrollView {
                LazyVStack(spacing: 6) {
                    if chat.messages.isEmpty && estado.chatCargado { bienvenida }
                    ForEach(chat.messages) { mensaje in
                        let hasta = ritmo.visibles(mensaje)
                        if hasta != 0 { Mensaje(mensaje: mensaje, hasta: hasta) }
                    }
                    if escribiendo { Escribiendo() }
                    Color.clear.frame(height: 1).id(Self.fondo)
                }
                .padding(.horizontal, 10)
                .padding(.top, 10)
            }
            .anclaAbajo()
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: chat.messages.last?.id) { [ultimo = chat.messages.last?.id] _ in
                // La conversación guardada aparece de una vez; lo nuevo baja con animación.
                if ultimo == nil { lista.scrollTo(Self.fondo, anchor: .bottom) } else { bajar(lista) }
            }
            .onChange(of: escribiendo) { _ in bajar(lista) }
            .onChange(of: ritmo.visibles) { _ in bajar(lista) }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in bajar(lista) }
        }
        .environment(\.openURL, OpenURLAction { url in
            if let token = tokenDeAviso(url) {
                estado.ruta.append(.avisoDeLink(token))
                return .handled
            }
            Resena.alAbrir(url)
            return .systemAction
        })
        .safeAreaInset(edge: .bottom) { Redactor(chat: chat) }
        .onReceive(chat.$messages) { ritmo.observar($0) }
        .onChange(of: respuestas) { [respuestas] nuevas in
            // Mientras carga la conversación guardada no son respuestas nuevas.
            guard estado.chatCargado, nuevas > respuestas else { return }
            Task {
                await estado.refrescar()
                // Ya habló con Chamba: es el momento de pedir las notificaciones.
                await estado.registrarPush()
            }
        }
        .onChange(of: chat.lastError) { error in
            if error?.code == "subscription_rejected" { Task { await estado.renovarChat() } }
        }
        .alert(problema ?? "", isPresented: Binding(get: { problema != nil }, set: { if !$0 { problema = nil } })) {
            Button("OK", role: .cancel) {}
        }
    }

    /// "escribiendo…": mientras Vatio prepara la respuesta, una vez que Chamba leyó el mensaje, y entre una burbuja y la
    /// siguiente.
    private var escribiendo: Bool { chat.isTyping && !ritmo.leyendo || ritmo.escribiendo }

    private func bajar(_ lista: ScrollViewProxy) {
        withAnimation(.easeOut(duration: 0.2)) { lista.scrollTo(Self.fondo, anchor: .bottom) }
    }

    /// Sin mensajes, el saludo de Chamba y unas sugerencias para partir.
    private var bienvenida: some View {
        let deVuelta = estado.yo?.perfil != nil
        return VStack(alignment: .trailing, spacing: 8) {
            Burbuja(texto: deVuelta ? Self.saludoDeVuelta : Self.saludo)
            if deVuelta { opcion("Ver mis avisos") { estado.ruta.append(.historial) } }
            ForEach(deVuelta ? Self.sugerenciasDeVuelta : Self.sugerencias, id: \.self) { sugerencia in
                opcion(sugerencia) {
                    Task {
                        do { try await chat.send(sugerencia) } catch { problema = estado.problemaAlEnviar(error) }
                    }
                }
            }
        }
        .padding(.top, 8)
    }

    private func opcion(_ texto: String, _ accion: @escaping () -> Void) -> some View {
        Button(action: accion) {
            Text(texto)
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .background(Color.superficie, in: Capsule())
                .overlay(Capsule().strokeBorder(Color.accentColor.opacity(0.25)))
        }
        .buttonStyle(.plain)
    }
}

extension Estado {
    /// Qué decirle a la persona si un mensaje no salió. Si Vatio ya no acepta el token del chat, se pide otro.
    func problemaAlEnviar(_ error: Error) -> String {
        let error = error as? VatioError
        if error?.status == 401 || error?.code == "subscription_rejected" { Task { await renovarChat() } }
        return error?.code == "network_error"
            ? "No pudimos mandar tu mensaje. Revisa tu internet."
            : "No pudimos mandar tu mensaje. Inténtalo de nuevo."
    }
}

private extension View {
    /// En iOS 17 el chat parte abajo, en lo último que se dijo, y se queda ahí cuando aparece el teclado.
    @ViewBuilder func anclaAbajo() -> some View {
        if #available(iOS 17, *) { defaultScrollAnchor(.bottom) } else { self }
    }
}

/// Un mensaje de la conversación. Las respuestas de Chamba se ven como varias burbujas seguidas, una por párrafo, como
/// cuando alguien escribe varios mensajes en WhatsApp, y van apareciendo de a una (Ritmo): en la app no cuesta, y por
/// WhatsApp siguen saliendo como uno solo (lo que se paga es cada mensaje que sale por WhatsApp). Una nota de voz pasa a
/// tener su transcripción, que se muestra debajo.
private struct Mensaje: View {
    let mensaje: VatioMessage
    /// Las burbujas que ya llegaron; nil, todas.
    var hasta: Int?

    var body: some View {
        let partes = Ritmo.partes(mensaje)
        VStack(spacing: 3) {
            ForEach(0..<min(hasta ?? partes.count, partes.count), id: \.self) { i in
                if let aviso = aviso(partes, i) {
                    TarjetaAviso(aviso: aviso)
                } else {
                    Burbuja(mensaje: mensaje, texto: partes[i], primera: i == 0, ultima: i == partes.count - 1)
                }
            }
        }
    }

    private func aviso(_ partes: [String], _ i: Int) -> AvisoEnChat? {
        guard !mensaje.isFromVisitor, i > 0 || mensaje.attachments.isEmpty, i < partes.count - 1 || mensaje.buttons.isEmpty else {
            return nil
        }
        return AvisoEnChat(partes[i])
    }
}

/// Una burbuja: las propias a la derecha en verde, las de Chamba a la izquierda en blanco. Si un mensaje se ve en varias,
/// los adjuntos van en la primera y los botones de links en la última.
private struct Burbuja: View {
    let mio: Bool
    let texto: String
    var mensaje: VatioMessage?
    var primera = true
    var ultima = true

    init(texto: String) {
        mio = false
        self.texto = texto
    }

    init(mensaje: VatioMessage, texto: String, primera: Bool, ultima: Bool) {
        self.mensaje = mensaje
        mio = mensaje.isFromVisitor
        self.texto = texto
        self.primera = primera
        self.ultima = ultima
    }

    private var adjuntos: [VatioAttachment] { primera ? mensaje?.attachments ?? [] : [] }

    private var botones: [(titulo: String, url: URL)] {
        guard ultima else { return [] }
        return (mensaje?.buttons ?? []).compactMap { boton in boton.url.map { (boton.title, $0) } }
    }

    var body: some View {
        let forma = RoundedRectangle(cornerRadius: 18, style: .continuous)
        HStack {
            if mio { Spacer(minLength: 48) }
            VStack(alignment: .leading, spacing: 0) {
                ForEach(adjuntos) { Adjunto(adjunto: $0) }
                if !texto.isEmpty {
                    Text(textoChamba(texto))
                        .tint(.enlace)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                } else if adjuntos.isEmpty {
                    Text("Archivo").foregroundStyle(.secondary).padding(.horizontal, 12).padding(.vertical, 8)
                }
                ForEach(botones, id: \.url) { boton in
                    Divider()
                    Link(destination: boton.url) {
                        Label(boton.titulo, systemImage: "arrow.up.right")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity, minHeight: 40)
                    }
                    .tint(.enlace)
                }
            }
            .background(mio ? Color.burbujaYo : Color.superficie, in: forma)
            .contentShape(.contextMenuPreview, forma)
            .contextMenu {
                if !texto.isEmpty {
                    Button { UIPasteboard.general.string = texto } label: { Label("Copiar", systemImage: "doc.on.doc") }
                }
            }
            .opacity(mensaje?.isPending == true ? 0.6 : 1)
            if !mio { Spacer(minLength: 48) }
        }
    }
}

/// Una foto, una nota de voz o un documento dentro de una burbuja. Mientras se manda todavía no tiene URL.
private struct Adjunto: View {
    let adjunto: VatioAttachment
    @Environment(\.openURL) private var abrir

    var body: some View {
        switch adjunto.kind {
        case .image:
            if let url = adjunto.url {
                AsyncImage(url: url) { fase in
                    if let imagen = fase.image {
                        imagen.resizable().scaledToFit()
                    } else {
                        Color.secondary.opacity(0.12)
                            .frame(width: 240, height: 180)
                            .overlay { if fase.error == nil { ProgressView() } else { Image(systemName: "photo") } }
                    }
                }
                .frame(maxWidth: 240, maxHeight: 320)
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .padding(4)
                .onTapGesture { abrir(url) }
                .accessibilityLabel("Foto")
                .accessibilityAddTraits(.isButton)
            } else {
                fila("photo", "Foto")
            }
        case .audio: fila("mic.fill", "Nota de voz")
        case .video: fila("video.fill", "Video")
        case .file:
            if let url = adjunto.url {
                Button { abrir(url) } label: { fila("doc.fill", adjunto.filename) }.buttonStyle(.plain)
            } else {
                fila("doc.fill", adjunto.filename)
            }
        }
    }

    private func fila(_ icono: String, _ texto: String) -> some View {
        Label(texto, systemImage: icono)
            .font(.subheadline.weight(.semibold))
            .lineLimit(1)
            .padding(.horizontal, 12)
            .padding(.top, 10)
            .padding(.bottom, 4)
    }
}

/// Los tres puntos mientras Chamba escribe.
private struct Escribiendo: View {
    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.4)) { momento in
            let paso = Int(momento.date.timeIntervalSinceReferenceDate / 0.4) % 3
            HStack(spacing: 5) {
                ForEach(0..<3) { punto in
                    Circle().frame(width: 7, height: 7).opacity(punto == paso ? 0.9 : 0.3)
                }
            }
            .foregroundStyle(.secondary)
            .padding(.horizontal, 14)
            .padding(.vertical, 14)
            .background(Color.superficie, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityLabel("Chamba está escribiendo")
    }
}
