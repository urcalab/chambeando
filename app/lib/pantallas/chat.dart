import 'package:flutter/material.dart';
import 'package:vatio/vatio.dart';

import '../estado.dart';
import '../tema.dart';
import 'menu.dart';
import 'texto.dart';

/// La clave pública del workspace de Chamba en Vatio. Va dentro de la app (vatio.ai/docs/sdk/flutter).
const _clavePublica = 'vatpub_389ab4917959cc03483fdce5f26d6b4912c0cf4a1c1470aa';
final _vatio = Vatio(workspace: 'chambeando', token: _clavePublica);

/// La conversación con Chamba, el agente de Vatio. Lo que le cuenta queda como su perfil (guardar_preferencias),
/// igual que por WhatsApp: el token del chat lleva su número.
class Chat extends StatefulWidget {
  const Chat({super.key});

  @override
  State<Chat> createState() => _ChatState();
}

class _ChatState extends State<Chat> {
  VatioChat? _chat;
  String? _token;
  final _texto = TextEditingController();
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
    _texto.dispose();
    super.dispose();
  }

  /// Cuando Chamba responde, el perfil o los avisos pueden haber cambiado: se vuelven a leer.
  void _cambio() {
    final respuestas = _chat!.messages
        .where((m) => !m.isFromVisitor && !m.isPending)
        .length;
    if (respuestas > _vistos && _vistos > 0) {
      EstadoScope.of(context).refrescar();
    }
    _vistos = respuestas;
  }

  Future<void> _enviar([String? texto]) async {
    final chat = _chat;
    final t = (texto ?? _texto.text).trim();
    if (chat == null || t.isEmpty) return;
    if (texto == null) _texto.clear();
    try {
      await chat.send(t);
    } on VatioException catch (e) {
      if (texto == null) _texto.text = t;
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              e.code == 'network_error'
                  ? 'No pudimos mandar tu mensaje. Revisa tu internet.'
                  : 'No pudimos mandar tu mensaje. Inténtalo de nuevo.',
            ),
          ),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final chat = _chat;
    return Scaffold(
      backgroundColor: Marca.fondoChat,
      appBar: AppBar(
        backgroundColor: Marca.papel,
        title: Row(
          children: [
            const CircleAvatar(
              radius: 17,
              backgroundColor: Marca.destacado,
              child: Text(
                'C',
                style: TextStyle(
                  fontWeight: FontWeight.w800,
                  color: Marca.tinta,
                ),
              ),
            ),
            const SizedBox(width: 10),
            Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Chamba', style: titular(20)),
                if (chat != null)
                  ListenableBuilder(
                    listenable: chat,
                    builder: (_, _) => Text(
                      chat.isTyping ? 'escribiendo…' : 'busca chamba por ti',
                      style: Theme.of(context).textTheme.bodySmall
                          ?.copyWith(color: Marca.apagado),
                    ),
                  ),
              ],
            ),
          ],
        ),
        // El menú se abre desde la derecha. El punto amarillo marca avisos nuevos en el historial.
        actions: [
          Builder(
            builder: (context) => IconButton(
              tooltip: 'Menú',
              onPressed: () => Scaffold.of(context).openEndDrawer(),
              icon: Badge(
                isLabelVisible: EstadoScope.of(context).avisosNuevos > 0,
                backgroundColor: Marca.destacado,
                smallSize: 10,
                child: const Icon(Icons.menu),
              ),
            ),
          ),
          const SizedBox(width: 4),
        ],
      ),
      endDrawer: const MenuLateral(),
      body: chat == null
          ? const Center(
              child: Text('El chat no está disponible en este momento.'),
            )
          : ListenableBuilder(
              listenable: chat,
              builder: (context, _) {
                final mensajes = chat.messages;
                return Column(
                  children: [
                    Expanded(
                      child: mensajes.isEmpty
                          ? _bienvenida(context)
                          : ListView.builder(
                              reverse: true,
                              padding: const EdgeInsets.fromLTRB(12, 12, 12, 8),
                              itemCount:
                                  mensajes.length + (chat.isTyping ? 1 : 0),
                              itemBuilder: (_, i) {
                                if (chat.isTyping && i == 0) {
                                  return const _Escribiendo();
                                }
                                return _Burbuja(
                                  mensajes[mensajes.length -
                                      1 -
                                      (i - (chat.isTyping ? 1 : 0))],
                                );
                              },
                            ),
                    ),
                    _redactor(),
                  ],
                );
              },
            ),
    );
  }

  Widget _bienvenida(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.all(20),
      children: [
        const SizedBox(height: 12),
        _Burbuja.texto(
          '¡Hola! Soy Chamba y busco trabajo por ti. Cuéntame qué estudias o qué te gustaría hacer, si es tu primer trabajo, '
          'qué tipo de trabajo buscas y dónde, y te aviso cuando aparezca algo que te sirva.',
        ),
        const SizedBox(height: 16),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final s in _sugerencias)
              ActionChip(label: Text(s), onPressed: () => _enviar(s)),
          ],
        ),
      ],
    );
  }

  Widget _redactor() {
    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(10, 6, 10, 8),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            Expanded(
              child: TextField(
                controller: _texto,
                minLines: 1,
                maxLines: 5,
                textCapitalization: TextCapitalization.sentences,
                decoration: InputDecoration(
                  hintText: 'Escríbele a Chamba',
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(24),
                    borderSide: BorderSide.none,
                  ),
                  enabledBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(24),
                    borderSide: BorderSide.none,
                  ),
                  focusedBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(24),
                    borderSide: BorderSide.none,
                  ),
                ),
              ),
            ),
            const SizedBox(width: 8),
            IconButton.filled(
              style: IconButton.styleFrom(
                backgroundColor: Marca.tinta,
                foregroundColor: Colors.white,
                minimumSize: const Size(48, 48),
              ),
              tooltip: 'Enviar',
              onPressed: () => _enviar(),
              icon: const Icon(Icons.send_rounded),
            ),
          ],
        ),
      ),
    );
  }
}

class _Burbuja extends StatelessWidget {
  const _Burbuja(VatioMessage m) : _texto = null, mensaje = m;
  const _Burbuja.texto(String texto) : _texto = texto, mensaje = null;

  final VatioMessage? mensaje;
  final String? _texto;

  @override
  Widget build(BuildContext context) {
    final m = mensaje;
    final mio = m?.isFromVisitor ?? false;
    final texto = _texto ?? (m!.isMediaLabel ? 'Archivo' : m.content);
    return Align(
      alignment: mio ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 3),
        constraints: BoxConstraints(
          maxWidth: MediaQuery.of(context).size.width * 0.82,
        ),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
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
          child: SelectableText.rich(
            textoChamba(
              texto,
              Theme.of(context).textTheme.bodyLarge!.copyWith(height: 1.38),
            ),
          ),
        ),
      ),
    );
  }
}

class _Escribiendo extends StatelessWidget {
  const _Escribiendo();

  @override
  Widget build(BuildContext context) => Align(
    alignment: Alignment.centerLeft,
    child: Container(
      margin: const EdgeInsets.symmetric(vertical: 3),
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
      decoration: BoxDecoration(
        color: Marca.superficie,
        borderRadius: BorderRadius.circular(16),
      ),
      child: const Text(
        '· · ·',
        style: TextStyle(
          fontWeight: FontWeight.w800,
          color: Marca.apagado,
          letterSpacing: 2,
        ),
      ),
    ),
  );
}
