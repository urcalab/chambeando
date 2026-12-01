import 'dart:async';
import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:path_provider/path_provider.dart';
import 'package:record/record.dart';
import 'package:vatio/vatio.dart';

import '../tema.dart';

/// El composer, como el de WhatsApp:
/// - el + manda fotos, una foto con la cámara o un documento (el CV en PDF, por ejemplo);
/// - a la derecha, el micrófono: se mantiene presionado para grabar una nota de voz y se desliza a la izquierda para
///   cancelar. Con algo escrito o adjunto, en su lugar va el botón de enviar.
/// Vatio lee lo que llega: las fotos y los PDF los ve el agente, y la nota de voz le llega transcrita.
class Redactor extends StatefulWidget {
  const Redactor({super.key, required this.chat});
  final VatioChat chat;

  @override
  State<Redactor> createState() => _RedactorState();
}

/// Un archivo listo para mandar. `foto` es la ruta para mostrarlo, si es una imagen.
typedef _Pendiente = ({VatioUpload upload, String nombre, String? foto});

class _RedactorState extends State<Redactor> {
  final _texto = TextEditingController();
  final _adjuntos = <_Pendiente>[];
  final _grabadora = AudioRecorder();
  bool _grabando = false;
  bool _cancelar = false;
  DateTime _inicio = DateTime.now();
  Duration _duracion = Duration.zero;
  Timer? _reloj;
  bool _enviando = false;

  /// Lo que acepta Vatio por mensaje (vatio.ai/docs/sdk/flutter): hasta 4 archivos de hasta 8 MB.
  static const _maxAdjuntos = 4;
  static const _maxBytes = 8 * 1024 * 1024;
  static const _maxGrabacion = Duration(minutes: 5);

  bool get _listo => _texto.text.trim().isNotEmpty || _adjuntos.isNotEmpty;

  @override
  void initState() {
    super.initState();
    _texto.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _reloj?.cancel();
    _grabadora.dispose();
    _texto.dispose();
    super.dispose();
  }

  void _aviso(String texto) {
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(texto)));
  }

  Future<void> _agregar(String ruta, String nombre, {bool foto = false}) async {
    if (_adjuntos.length >= _maxAdjuntos) return _aviso('Puedes mandar hasta 4 archivos por mensaje.');
    if (await File(ruta).length() > _maxBytes) return _aviso('$nombre pesa más de 8 MB.');
    final upload = await VatioUpload.fromPath(ruta);
    if (mounted) setState(() => _adjuntos.add((upload: upload, nombre: nombre, foto: foto ? ruta : null)));
  }

  Future<void> _mas() async {
    final opcion = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.photo_library_outlined),
              title: const Text('Fotos'),
              onTap: () => Navigator.pop(context, 'fotos'),
            ),
            ListTile(
              leading: const Icon(Icons.photo_camera_outlined),
              title: const Text('Cámara'),
              onTap: () => Navigator.pop(context, 'camara'),
            ),
            ListTile(
              leading: const Icon(Icons.description_outlined),
              title: const Text('Documento'),
              subtitle: const Text('Tu CV en PDF, por ejemplo'),
              onTap: () => Navigator.pop(context, 'documento'),
            ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
    try {
      switch (opcion) {
        case 'fotos':
          final fotos = await ImagePicker().pickMultiImage(imageQuality: 85, maxWidth: 2000);
          for (final f in fotos.take(_maxAdjuntos - _adjuntos.length)) {
            await _agregar(f.path, f.name, foto: true);
          }
        case 'camara':
          final f = await ImagePicker().pickImage(source: ImageSource.camera, imageQuality: 85, maxWidth: 2000);
          if (f != null) await _agregar(f.path, f.name, foto: true);
        case 'documento':
          final archivos = await FilePicker.pickFiles(type: FileType.custom, allowedExtensions: ['pdf', 'jpg', 'jpeg', 'png', 'txt']);
          for (final a in archivos.take(_maxAdjuntos - _adjuntos.length)) {
            final ruta = a.path;
            final nombre = a.name.toLowerCase();
            if (ruta != null) await _agregar(ruta, a.name, foto: nombre.endsWith('.jpg') || nombre.endsWith('.jpeg') || nombre.endsWith('.png'));
          }
      }
    } catch (_) {
      _aviso('No pudimos abrir tus archivos. Revisa los permisos de Chamba en Ajustes.');
    }
  }

  Future<void> _enviar() async {
    if (!_listo || _enviando) return;
    final texto = _texto.text.trim();
    final adjuntos = List.of(_adjuntos);
    setState(() {
      _enviando = true;
      _adjuntos.clear();
    });
    _texto.clear();
    try {
      await widget.chat.send(texto, attachments: [for (final a in adjuntos) a.upload]);
    } on VatioException catch (e) {
      _texto.text = texto;
      if (mounted) setState(() => _adjuntos.addAll(adjuntos));
      _aviso(e.code == 'network_error'
          ? 'No pudimos mandar tu mensaje. Revisa tu internet.'
          : 'No pudimos mandar tu mensaje. Inténtalo de nuevo.');
    } finally {
      if (mounted) setState(() => _enviando = false);
    }
  }

  Future<void> _empezarGrabacion() async {
    try {
      if (!await _grabadora.hasPermission()) {
        return _aviso('Para mandar notas de voz, dale permiso al micrófono a Chamba en Ajustes.');
      }
      final carpeta = await getTemporaryDirectory();
      final ruta = '${carpeta.path}/nota-${DateTime.now().millisecondsSinceEpoch}.m4a';
      await _grabadora.start(const RecordConfig(encoder: AudioEncoder.aacLc, bitRate: 64000, numChannels: 1), path: ruta);
      HapticFeedback.mediumImpact();
      _inicio = DateTime.now();
      setState(() {
        _grabando = true;
        _cancelar = false;
        _duracion = Duration.zero;
      });
      _reloj = Timer.periodic(const Duration(milliseconds: 250), (_) {
        if (!mounted) return;
        setState(() => _duracion = DateTime.now().difference(_inicio));
        if (_duracion >= _maxGrabacion) _terminarGrabacion();
      });
    } catch (_) {
      _aviso('No pudimos grabar. Inténtalo de nuevo.');
    }
  }

  Future<void> _terminarGrabacion() async {
    if (!_grabando) return;
    _reloj?.cancel();
    // Un toque corto no es una nota de voz.
    final corta = DateTime.now().difference(_inicio) < const Duration(milliseconds: 800);
    final cancelar = _cancelar || corta;
    setState(() => _grabando = false);
    if (cancelar) {
      await _grabadora.cancel();
      if (corta && !_cancelar) _aviso('Mantén presionado el micrófono para grabar.');
      return;
    }
    final ruta = await _grabadora.stop();
    if (ruta == null) return;
    try {
      await widget.chat.send('', attachments: [await VatioUpload.fromPath(ruta, contentType: 'audio/mp4')]);
    } on VatioException {
      _aviso('No pudimos mandar tu nota de voz. Inténtalo de nuevo.');
    }
  }

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      top: false,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (_adjuntos.isNotEmpty) _pendientes(),
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 6, 8, 8),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                // La parte izquierda cambia mientras se graba; el micrófono queda en su lugar para no cortar el gesto.
                Expanded(child: _grabando ? _grabacion() : _escritura()),
                const SizedBox(width: 6),
                if (_listo && !_grabando)
                  IconButton.filled(
                    key: const ValueKey('enviar'),
                    style: IconButton.styleFrom(
                      backgroundColor: Marca.tinta,
                      foregroundColor: Colors.white,
                      minimumSize: const Size(48, 48),
                    ),
                    tooltip: 'Enviar',
                    onPressed: _enviando ? null : _enviar,
                    icon: const Icon(Icons.send_rounded),
                  )
                else
                  _microfono(),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _escritura() => Row(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          IconButton(
            tooltip: 'Adjuntar',
            onPressed: _adjuntos.length >= _maxAdjuntos ? null : _mas,
            icon: const Icon(Icons.add, size: 30, color: Marca.tinta),
          ),
          Expanded(
            child: TextField(
              controller: _texto,
              minLines: 1,
              maxLines: 5,
              textCapitalization: TextCapitalization.sentences,
              decoration: InputDecoration(
                hintText: 'Mensaje',
                contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                border: OutlineInputBorder(borderRadius: BorderRadius.circular(24), borderSide: BorderSide.none),
                enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(24), borderSide: BorderSide.none),
                focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(24), borderSide: BorderSide.none),
              ),
            ),
          ),
        ],
      );

  Widget _grabacion() {
    final m = _duracion.inMinutes;
    final s = (_duracion.inSeconds % 60).toString().padLeft(2, '0');
    return Container(
      height: 48,
      padding: const EdgeInsets.symmetric(horizontal: 16),
      decoration: BoxDecoration(color: Marca.superficie, borderRadius: BorderRadius.circular(24)),
      child: Row(
        children: [
          Icon(_cancelar ? Icons.delete_outline : Icons.fiber_manual_record, color: Marca.peligro, size: 20),
          const SizedBox(width: 8),
          Text('$m:$s', style: const TextStyle(fontWeight: FontWeight.w600, fontFeatures: [FontFeature.tabularFigures()])),
          const Spacer(),
          Text(
            _cancelar ? 'Suelta para cancelar' : '‹ Desliza para cancelar',
            style: TextStyle(color: _cancelar ? Marca.peligro : Marca.apagado),
          ),
        ],
      ),
    );
  }

  /// La grabación tarda un momento en arrancar: soltar el dedo antes espera a que arranque y recién ahí la termina.
  Future<void>? _arrancando;

  Future<void> _soltar() async {
    await _arrancando;
    await _terminarGrabacion();
  }

  Widget _microfono() => GestureDetector(
        key: const ValueKey('microfono'),
        // Grabando, un toque también termina y envía.
        onTap: () => _grabando ? _terminarGrabacion() : _aviso('Mantén presionado el micrófono para grabar una nota de voz.'),
        onLongPressStart: (_) => _arrancando = _empezarGrabacion(),
        onLongPressMoveUpdate: (d) {
          final cancelar = d.offsetFromOrigin.dx < -90;
          if (cancelar != _cancelar) setState(() => _cancelar = cancelar);
        },
        onLongPressEnd: (_) => _soltar(),
        onLongPressCancel: () => _soltar(),
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 150),
          width: _grabando ? 60 : 48,
          height: _grabando ? 60 : 48,
          decoration: BoxDecoration(color: _grabando ? Marca.peligro : Marca.tinta, shape: BoxShape.circle),
          child: const Icon(Icons.mic, color: Colors.white),
        ),
      );

  Widget _pendientes() => SizedBox(
        height: 84,
        child: ListView(
          scrollDirection: Axis.horizontal,
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 0),
          children: [
            for (final (i, a) in _adjuntos.indexed)
              Padding(
                padding: const EdgeInsets.only(right: 8),
                child: Stack(
                  clipBehavior: Clip.none,
                  children: [
                    ClipRRect(
                      borderRadius: BorderRadius.circular(12),
                      child: a.foto != null
                          ? Image.file(File(a.foto!), width: 70, height: 70, fit: BoxFit.cover)
                          : Container(
                              width: 130,
                              height: 70,
                              color: Marca.superficie,
                              padding: const EdgeInsets.all(8),
                              child: Row(
                                children: [
                                  const Icon(Icons.description_outlined, color: Marca.apagado),
                                  const SizedBox(width: 6),
                                  Expanded(
                                    child: Text(a.nombre, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12)),
                                  ),
                                ],
                              ),
                            ),
                    ),
                    Positioned(
                      top: -6,
                      right: -6,
                      child: GestureDetector(
                        onTap: () => setState(() => _adjuntos.removeAt(i)),
                        child: const CircleAvatar(radius: 11, backgroundColor: Marca.tinta, child: Icon(Icons.close, size: 14, color: Colors.white)),
                      ),
                    ),
                  ],
                ),
              ),
          ],
        ),
      );
}
