import 'package:flutter/material.dart';

import '../estado.dart';
import '../push.dart';
import '../tema.dart';
import 'avisos.dart';
import 'chat.dart';
import 'perfil.dart';
import 'texto.dart';

/// Abre el historial de avisos encima del chat: desde el maletín, la ficha o al tocar una notificación.
void abrirHistorial(NavigatorState navegador) =>
    navegador.push(MaterialPageRoute<void>(builder: (_) => const HistorialPagina()));

/// Abre la ficha de Chamba, como la info de un contacto en WhatsApp: se toca el encabezado del chat.
void abrirFicha(NavigatorState navegador) =>
    navegador.push(MaterialPageRoute<void>(builder: (_) => const FichaPagina()));

/// La ficha de Chamba: el historial de avisos, la búsqueda guardada, pausar los avisos, cómo funciona y la cuenta
/// (salir y borrar los datos).
class FichaPagina extends StatelessWidget {
  const FichaPagina({super.key});

  @override
  Widget build(BuildContext context) {
    final estado = EstadoScope.of(context);
    final activos = estado.yo?['avisos_activos'] as bool?;
    final nuevos = estado.avisosNuevos;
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
          const Center(child: Text('Busca trabajo por ti', style: TextStyle(color: Marca.apagado))),
          const SizedBox(height: 6),
          const Center(child: Logo(size: 14)),
          const SizedBox(height: 24),
          _Grupo([
            ListTile(
              leading: const Icon(Icons.work_outline),
              title: const Text('Historial de avisos'),
              trailing: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (nuevos > 0) _Insignia(nuevos == 1 ? '1 nuevo' : '$nuevos nuevos'),
                  const Icon(Icons.chevron_right, color: Marca.apagado),
                ],
              ),
              onTap: () => ir(const HistorialPagina()),
            ),
            ListTile(
              leading: const Icon(Icons.manage_search),
              title: const Text('Tu búsqueda'),
              subtitle: estado.perfil == null ? const Text('Cuéntale a Chamba qué buscas') : null,
              trailing: const Icon(Icons.chevron_right, color: Marca.apagado),
              onTap: () => ir(const BusquedaPagina()),
            ),
            if (activos != null)
              SwitchListTile(
                secondary: const Icon(Icons.notifications_none),
                title: const Text('Avisos nuevos'),
                subtitle: Text(activos ? 'Chamba te avisa cuando aparece algo' : 'En pausa'),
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

/// Un grupo de opciones en una tarjeta, como en los ajustes de WhatsApp.
class _Grupo extends StatelessWidget {
  const _Grupo(this.hijos);
  final List<Widget> hijos;

  @override
  Widget build(BuildContext context) => Card(clipBehavior: Clip.antiAlias, child: Column(children: hijos));
}

class _Insignia extends StatelessWidget {
  const _Insignia(this.texto);
  final String texto;

  @override
  Widget build(BuildContext context) => Container(
        margin: const EdgeInsets.only(right: 4),
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
        decoration: BoxDecoration(color: Marca.destacado, borderRadius: BorderRadius.circular(10)),
        child: Text(texto, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 12)),
      );
}
