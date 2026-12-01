import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:path_provider/path_provider.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:share_plus/share_plus.dart';

import '../estado.dart';
import '../push.dart';
import '../tema.dart';
import 'avisos.dart';
import 'perfil.dart';
import 'texto.dart';

/// Abre el historial de avisos encima del chat: desde el maletín o al tocar una notificación.
void abrirHistorial(NavigatorState navegador) =>
    navegador.push(MaterialPageRoute<void>(builder: (_) => const HistorialPagina()));

/// Abre la ficha de Chamba, como la info de un contacto en WhatsApp: se toca el encabezado del chat.
void abrirFicha(NavigatorState navegador) =>
    navegador.push(MaterialPageRoute<void>(builder: (_) => const FichaPagina()));

/// Comparte Chamba. El link es la landing con el ref de la persona (`holachamba.com/i/<ref>`, que la landing lleva a la
/// portada con UTM): así Umami cuenta las visitas que trae cada una. Cuando la app esté en las tiendas, la landing lleva
/// a bajarla. Cada vez queda anotado en el backend si la mandó y por qué app.
Future<void> compartirChamba(Estado estado) async {
  final ref = estado.yo?['ref'] as String?;
  final link = ref == null ? 'https://holachamba.com' : 'https://holachamba.com/i/$ref';
  final texto =
      'Te recomiendo Chamba, un agente de IA que busca trabajo por ti: le cuentas qué buscas y te avisa cuando aparece '
      'algo. Es gratis. $link';
  // La tarjeta de Chamba (brand/compartir.html) va con el texto: el teléfono la muestra al compartir, y a quien la
  // recibe le llega como imagen con el texto y el link.
  final archivos = <XFile>[];
  try {
    final bytes = await rootBundle.load('assets/compartir.png');
    final archivo = File('${(await getTemporaryDirectory()).path}/Chamba.png');
    await archivo.writeAsBytes(bytes.buffer.asUint8List());
    archivos.add(XFile(archivo.path, mimeType: 'image/png'));
  } catch (_) {}
  final r = await SharePlus.instance.share(
    ShareParams(text: texto, subject: 'Chamba busca trabajo por ti', files: archivos.isEmpty ? null : archivos),
  );
  final resultado = switch (r.status) {
    ShareResultStatus.success => 'enviada',
    ShareResultStatus.dismissed => 'cancelada',
    ShareResultStatus.unavailable => 'no_disponible',
  };
  try {
    await estado.api.post('/app/compartir', {'resultado': resultado, if (r.raw.isNotEmpty) 'app': r.raw});
  } catch (_) {}
}

/// La ficha de Chamba: compartirla, la búsqueda guardada, las notificaciones, pausar la búsqueda, cómo funciona y la
/// cuenta (salir y borrar los datos). El historial de avisos está en el maletín del chat.
class FichaPagina extends StatelessWidget {
  const FichaPagina({super.key});

  @override
  Widget build(BuildContext context) {
    final estado = EstadoScope.of(context);
    final activos = estado.yo?['avisos_activos'] as bool?;
    void ir(Widget pagina) => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => pagina));

    return Scaffold(
      appBar: AppBar(),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 32),
        children: [
          _Banner(onCompartir: () => compartirChamba(estado)),
          const SizedBox(height: 20),
          _Grupo([
            ListTile(
              leading: const Icon(Icons.manage_search),
              title: const Text('Tu búsqueda'),
              subtitle: estado.perfil == null ? const Text('Cuéntale a Chamba qué buscas') : null,
              trailing: const Icon(Icons.chevron_right, color: Marca.apagado),
              onTap: () => ir(const BusquedaPagina()),
            ),
            const _Notificaciones(),
            if (activos != null)
              SwitchListTile(
                secondary: const Icon(Icons.travel_explore),
                title: const Text('Búsqueda activa'),
                subtitle: Text(activos ? 'Chamba sigue buscando avisos para ti' : 'En pausa: Chamba no está buscando'),
                value: activos,
                activeTrackColor: Marca.tinta,
                onChanged: (v) => _pausar(context, estado, !v),
              ),
          ]),
          const SizedBox(height: 16),
          _Grupo([
            ListTile(
              leading: const Icon(Icons.help_outline),
              title: const Text('Cómo funciona'),
              onTap: () => abrir('https://holachamba.com/como-funciona'),
            ),
            ListTile(
              leading: const Icon(Icons.description_outlined),
              title: const Text('Términos y privacidad'),
              onTap: () => abrir('https://holachamba.com/terminos'),
            ),
          ]),
          const SizedBox(height: 16),
          _Grupo([
            ListTile(
              leading: const Icon(Icons.logout),
              title: const Text('Cerrar sesión'),
              subtitle: Text('${estado.yo?['telefono'] ?? ''}'),
              onTap: () async {
                Navigator.of(context).popUntil((r) => r.isFirst);
                await Push.olvidar();
                await estado.salir();
              },
            ),
            ListTile(
              leading: const Icon(Icons.delete_outline, color: Marca.peligro),
              title: const Text('Borrar mis datos', style: TextStyle(color: Marca.peligro)),
              onTap: () => _borrar(context, estado),
            ),
          ]),
        ],
      ),
    );
  }

  Future<void> _pausar(BuildContext context, Estado estado, bool pausar) async {
    try {
      await estado.pausar(pausar);
    } catch (e) {
      if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
    }
  }

  Future<void> _borrar(BuildContext context, Estado estado) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('¿Borrar tus datos?'),
        content: const Text('Se borra tu perfil y los avisos que te mandamos, y se cierra tu sesión. No se puede deshacer.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancelar')),
          TextButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Borrar', style: TextStyle(color: Marca.peligro)),
          ),
        ],
      ),
    );
    if (ok != true || !context.mounted) return;
    try {
      Navigator.of(context).popUntil((r) => r.isFirst);
      await Push.olvidar();
      await estado.borrar();
    } catch (e) {
      if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
    }
  }
}

/// Si el teléfono deja que Chamba mande notificaciones, y un botón para activarlas si no: sin ellas no le llegan los
/// avisos nuevos. Se vuelve a mirar al volver de los ajustes del teléfono.
class _Notificaciones extends StatefulWidget {
  const _Notificaciones();

  @override
  State<_Notificaciones> createState() => _NotificacionesState();
}

class _NotificacionesState extends State<_Notificaciones> with WidgetsBindingObserver {
  PermissionStatus? _estado;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _leer();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _leer();
  }

  Future<void> _leer() async {
    final estado = await Permission.notification.status;
    if (mounted) setState(() => _estado = estado);
  }

  /// Si nunca se pidió, el teléfono pregunta; si ya dijo que no, solo se pueden prender en los ajustes del teléfono.
  Future<void> _activar() async {
    final estado = await Permission.notification.request();
    if (!estado.isGranted && !estado.isProvisional) await openAppSettings();
    await _leer();
  }

  @override
  Widget build(BuildContext context) {
    final estado = _estado;
    final activas = estado != null && (estado.isGranted || estado.isProvisional);
    return ListTile(
      leading: Icon(
        activas ? Icons.notifications_active_outlined : Icons.notifications_off_outlined,
        color: activas || estado == null ? null : Marca.peligro,
      ),
      title: const Text('Notificaciones'),
      subtitle: Text(
        estado == null
            ? ' '
            : activas
                ? 'Activadas: te llegan los avisos nuevos'
                : 'Desactivadas: actívalas para que te lleguen los avisos nuevos',
      ),
      trailing: activas || estado == null
          ? null
          : FilledButton(
              style: FilledButton.styleFrom(minimumSize: const Size(0, 36), padding: const EdgeInsets.symmetric(horizontal: 14)),
              onPressed: _activar,
              child: const Text('Activar'),
            ),
    );
  }
}

/// El banner de la ficha: Chamba en grande sobre el amarillo de la marca, y la invitación a compartirla.
class _Banner extends StatelessWidget {
  const _Banner({required this.onCompartir});
  final VoidCallback onCompartir;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.fromLTRB(20, 28, 20, 20),
      decoration: BoxDecoration(color: Marca.destacado, borderRadius: BorderRadius.circular(28)),
      child: Column(
        children: [
          CircleAvatar(
            radius: 42,
            backgroundColor: Marca.tinta,
            child: Text('C', style: titular(44, weight: FontWeight.w800, color: Marca.destacado)),
          ),
          const SizedBox(height: 14),
          Text('Chamba', style: titular(34, weight: FontWeight.w800)),
          const SizedBox(height: 6),
          Text(
            'Un agente de IA que busca trabajo por ti',
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.titleMedium?.copyWith(color: Marca.tinta, fontWeight: FontWeight.w500),
          ),
          const SizedBox(height: 22),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(18),
            decoration: BoxDecoration(color: Marca.superficie, borderRadius: BorderRadius.circular(20)),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('¿Conoces a alguien que busca trabajo?', style: titular(19)),
                const SizedBox(height: 6),
                const Text(
                  'Compártele Chamba: es gratis y le avisa apenas aparece un aviso que le sirve.',
                  style: TextStyle(color: Marca.apagado, height: 1.4),
                ),
                const SizedBox(height: 14),
                FilledButton.icon(
                  onPressed: onCompartir,
                  icon: const Icon(Icons.ios_share, size: 20),
                  label: const Text('Compartir Chamba'),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// Un grupo de opciones en una tarjeta, como en los ajustes de WhatsApp.
class _Grupo extends StatelessWidget {
  const _Grupo(this.hijos);
  final List<Widget> hijos;

  @override
  Widget build(BuildContext context) => Card(clipBehavior: Clip.antiAlias, child: Column(children: hijos));
}
