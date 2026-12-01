import 'package:flutter/material.dart';
import 'package:vatio/vatio.dart';

import '../estado.dart';
import '../tema.dart';
import 'ficha.dart';
import 'redactor.dart';
import 'texto.dart';

/// La clave pública del workspace de Chamba en Vatio. Va dentro de la app (vatio.ai/docs/sdk/flutter).
const _clavePublica = 'vatpub_389ab4917959cc03483fdce5f26d6b4912c0cf4a1c1470aa';
final _vatio = Vatio(workspace: 'chambeando', token: _clavePublica);

/// La conversación con Chamba, el agente de Vatio. Lo que le cuenta queda como su perfil (guardar_preferencias),
/// igual que por WhatsApp: el token del chat lleva su número. Como en WhatsApp, tocar el encabezado abre la ficha de
/// Chamba, y el maletín de arriba a la derecha, el historial de avisos.
class Chat extends StatefulWidget {
  const Chat({super.key});

  @override
  State<Chat> createState() => _ChatState();
}

class _ChatState extends State<Chat> {
  VatioChat? _chat;
  String? _token;
  int _vistos = 0;

  static const _sugerencias = [
    'Busco mi primer trabajo',
    'Busco una práctica',
    'Busco algo part-time mientras estudio',
    '¿Cómo funciona?',
  ];

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final token = EstadoScope.of(context).tokenChat;
    // Un token nuevo de la misma persona sigue la misma conversación (vatio.ai/docs/authentication/sessions).
    if (token != null && token != _token) {
      _chat?.removeListener(_cambio);
      _chat?.dispose();
      _token = token;
      _chat = VatioChat(_vatio, visitorToken: token)..addListener(_cambio);
      _chat!.resume();
    }
  }

  @override
  void dispose() {
    _chat?.removeListener(_cambio);
    _chat?.dispose();
    super.dispose();
  }

  /// Cuando Chamba responde, el perfil o los avisos pueden haber cambiado: se vuelven a leer.
  void _cambio() {
    final respuestas = _chat!.messages.where((m) => !m.isFromVisitor && !m.isPending).length;
    if (respuestas > _vistos && _vistos > 0) EstadoScope.of(context).refrescar();
    _vistos = respuestas;
  }

  Future<void> _enviarSugerencia(String texto) async {
    try {
      await _chat?.send(texto);
    } on VatioException {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('No pudimos mandar tu mensaje. Inténtalo de nuevo.')),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final chat = _chat;
    final nuevos = EstadoScope.of(context).avisosNuevos;
    return Scaffold(
      backgroundColor: Marca.fondoChat,
      appBar: AppBar(
        backgroundColor: Marca.papel,
        titleSpacing: 8,
        title: InkWell(
          borderRadius: BorderRadius.circular(12),
          onTap: () => abrirFicha(Navigator.of(context)),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 4, horizontal: 4),
            child: Row(
              children: [
                const AvatarChamba(radio: 18),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('Chamba', style: titular(20)),
                      if (chat != null)
                        ListenableBuilder(
                          listenable: chat,
                          builder: (_, _) => Text(
                            chat.isTyping ? 'escribiendo…' : 'toca aquí para ver tu búsqueda',
                            style: Theme.of(context).textTheme.bodySmall?.copyWith(color: Marca.apagado),
                          ),
                        ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
        actions: [
          IconButton(
            tooltip: nuevos > 0 ? 'Historial de avisos: $nuevos nuevos' : 'Historial de avisos',
            onPressed: () => abrirHistorial(Navigator.of(context)),
            icon: Badge(
              isLabelVisible: nuevos > 0,
              label: Text('$nuevos'),
              backgroundColor: Marca.destacado,
              textColor: Marca.tinta,
              child: const Icon(Icons.work_outline),
            ),
          ),
          const SizedBox(width: 6),
        ],
      ),
      body: chat == null
          ? const Center(child: Text('El chat no está disponible en este momento.'))
          : Column(
              children: [
                Expanded(
                  child: ListenableBuilder(
                    listenable: chat,
                    builder: (context, _) {
                      final mensajes = chat.messages;
                      if (mensajes.isEmpty) return _bienvenida(context);
                      final escribiendo = chat.isTyping ? 1 : 0;
                      return ListView.builder(
                        reverse: true,
                        padding: const EdgeInsets.fromLTRB(12, 12, 12, 8),
                        itemCount: mensajes.length + escribiendo,
                        itemBuilder: (_, i) {
                          if (escribiendo == 1 && i == 0) return const _Escribiendo();
                          return _Burbuja(mensajes[mensajes.length - 1 - (i - escribiendo)]);
                        },
                      );
                    },
                  ),
                ),
                Redactor(chat: chat),
              ],
            ),
    );
  }

  Widget _bienvenida(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.all(20),
      children: [
        const SizedBox(height: 12),
        const _Burbuja.texto(
          '¡Hola! Soy Chamba y busco trabajo por ti. Cuéntame qué estudias o qué te gustaría hacer, si es tu primer trabajo, '
          'qué tipo de trabajo buscas y dónde, y te aviso cuando aparezca algo que te sirva. Si tienes tu CV, mándamelo con el +.',
        ),
        const SizedBox(height: 16),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [for (final s in _sugerencias) ActionChip(label: Text(s), onPressed: () => _enviarSugerencia(s))],
        ),
      ],
    );
  }
}

/// El círculo amarillo con la C de Chamba.
class AvatarChamba extends StatelessWidget {
  const AvatarChamba({super.key, this.radio = 17});
  final double radio;

  @override
  Widget build(BuildContext context) => CircleAvatar(
        radius: radio,
        backgroundColor: Marca.destacado,
        child: Text('C', style: titular(radio, weight: FontWeight.w800)),
      );
}

class _Burbuja extends StatelessWidget {
  const _Burbuja(VatioMessage m)
      : _texto = null,
        mensaje = m;
  const _Burbuja.texto(String texto)
      : _texto = texto,
        mensaje = null;

  final VatioMessage? mensaje;
  final String? _texto;

  @override
  Widget build(BuildContext context) {
    final m = mensaje;
    final mio = m?.isFromVisitor ?? false;
    final adjuntos = m?.attachments ?? const <VatioAttachment>[];
    // Con adjuntos, el contenido puede ser solo un rótulo ("Image", "Audio"): se dibuja el adjunto en su lugar. Una
    // nota de voz pasa a tener su transcripción, que se muestra debajo.
    final texto = _texto ?? (m!.isMediaLabel ? '' : m.content);
    final estilo = Theme.of(context).textTheme.bodyLarge!.copyWith(height: 1.38);
    return Align(
      alignment: mio ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 3),
        constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.82),
        padding: EdgeInsets.all(adjuntos.any((a) => a.kind == VatioAttachmentKind.image) ? 5 : 0),
        decoration: BoxDecoration(
          color: mio ? Marca.burbujaYo : Marca.superficie,
          borderRadius: BorderRadius.only(
            topLeft: const Radius.circular(16),
            topRight: const Radius.circular(16),
            bottomLeft: Radius.circular(mio ? 16 : 4),
            bottomRight: Radius.circular(mio ? 4 : 16),
          ),
        ),
        child: Opacity(
          opacity: m?.isPending == true ? 0.6 : 1,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              for (final a in adjuntos) _Adjunto(a),
              if (texto.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                  child: SelectableText.rich(textoChamba(texto, estilo)),
                )
              else if (adjuntos.isEmpty && m != null)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                  child: Text('Archivo', style: estilo.copyWith(color: Marca.apagado)),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Una foto, una nota de voz o un documento dentro de una burbuja.
class _Adjunto extends StatelessWidget {
  const _Adjunto(this.adjunto);
  final VatioAttachment adjunto;

  @override
  Widget build(BuildContext context) {
    final url = adjunto.url;
    if (adjunto.kind == VatioAttachmentKind.image && url != null) {
      return GestureDetector(
        onTap: () => abrir(url.toString()),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(12),
          child: Image.network(
            url.toString(),
            width: 240,
            fit: BoxFit.cover,
            errorBuilder: (_, _, _) => const _Fila(icono: Icons.image_outlined, texto: 'Foto'),
          ),
        ),
      );
    }
    final (icono, texto) = switch (adjunto.kind) {
      VatioAttachmentKind.audio => (Icons.mic, 'Nota de voz'),
      VatioAttachmentKind.image => (Icons.image_outlined, 'Foto'),
      VatioAttachmentKind.video => (Icons.videocam_outlined, 'Video'),
      VatioAttachmentKind.file => (Icons.description_outlined, adjunto.filename),
    };
    return InkWell(
      onTap: url == null || adjunto.kind == VatioAttachmentKind.audio ? null : () => abrir(url.toString()),
      child: _Fila(icono: icono, texto: texto),
    );
  }
}

class _Fila extends StatelessWidget {
  const _Fila({required this.icono, required this.texto});
  final IconData icono;
  final String texto;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(14, 10, 14, 2),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icono, size: 20, color: Marca.apagado),
            const SizedBox(width: 8),
            Flexible(
              child: Text(texto, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w600)),
            ),
          ],
        ),
      );
}

class _Escribiendo extends StatelessWidget {
  const _Escribiendo();

  @override
  Widget build(BuildContext context) => Align(
        alignment: Alignment.centerLeft,
        child: Container(
          margin: const EdgeInsets.symmetric(vertical: 3),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          decoration: BoxDecoration(color: Marca.superficie, borderRadius: BorderRadius.circular(16)),
          child: const Text('· · ·', style: TextStyle(fontWeight: FontWeight.w800, color: Marca.apagado, letterSpacing: 2)),
        ),
      );
}
