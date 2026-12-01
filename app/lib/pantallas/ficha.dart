import 'package:flutter/material.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:share_plus/share_plus.dart';

import '../estado.dart';
import '../push.dart';
import '../tema.dart';
import 'avisos.dart';
import 'chat.dart';
import 'perfil.dart';
import 'texto.dart';

/// Abre el historial de avisos encima del chat: desde el maletín o al tocar una notificación.
void abrirHistorial(NavigatorState navegador) =>
    navegador.push(MaterialPageRoute<void>(builder: (_) => const HistorialPagina()));

/// Abre la ficha de Chamba, como la info de un contacto en WhatsApp: se toca el encabezado del chat.
void abrirFicha(NavigatorState navegador) =>
    navegador.push(MaterialPageRoute<void>(builder: (_) => const FichaPagina()));

/// Lo que se manda al compartir Chamba. Por ahora la landing; cuando la app esté en las tiendas, la landing lleva a
/// bajarla.
const _invitacion =
    'Te recomiendo Chamba, un agente de IA que busca trabajo por ti: le cuentas qué buscas y te avisa cuando aparece '
    'algo. Es gratis. https://holachamba.com';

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
          const Center(child: AvatarChamba(radio: 44)),
          const SizedBox(height: 12),
          Center(child: Text('Chamba', style: titular(28))),
          const SizedBox(height: 4),
          const Center(
            child: Text('Un agente de IA que busca trabajo por ti', style: TextStyle(color: Marca.apagado)),
          ),
          const SizedBox(height: 16),
          Center(
            child: OutlinedButton.icon(
              style: OutlinedButton.styleFrom(minimumSize: const Size(0, 44), padding: const EdgeInsets.symmetric(horizontal: 18)),
              onPressed: () => SharePlus.instance.share(ShareParams(text: _invitacion, subject: 'Chamba busca trabajo por ti')),
              icon: const Icon(Icons.ios_share, size: 20),
              label: const Text('Compartir Chamba'),
            ),
          ),
          const SizedBox(height: 24),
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

/// Un grupo de opciones en una tarjeta, como en los ajustes de WhatsApp.
class _Grupo extends StatelessWidget {
  const _Grupo(this.hijos);
  final List<Widget> hijos;

  @override
  Widget build(BuildContext context) => Card(clipBehavior: Clip.antiAlias, child: Column(children: hijos));
}
