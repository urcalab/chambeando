import 'package:flutter/material.dart';

import '../estado.dart';
import '../push.dart';
import '../tema.dart';
import 'avisos.dart';
import 'perfil.dart';
import 'texto.dart';

/// Abre el historial de avisos encima del chat (desde el menú o al tocar una notificación).
void abrirHistorial(NavigatorState navegador) =>
    navegador.push(MaterialPageRoute<void>(builder: (_) => const HistorialPagina()));

/// El menú lateral, que se abre desde la derecha con el ícono de arriba del chat: el historial de avisos, la búsqueda
/// guardada, pausar los avisos, cómo funciona, y la cuenta (salir y borrar los datos).
class MenuLateral extends StatelessWidget {
  const MenuLateral({super.key});

  @override
  Widget build(BuildContext context) {
    final estado = EstadoScope.of(context);
    final activos = estado.yo?['avisos_activos'] as bool?;
    final nuevos = estado.avisosNuevos;
    void ir(Widget pagina) {
      final navegador = Navigator.of(context);
      navegador.pop(); // cierra el menú
      navegador.push(MaterialPageRoute<void>(builder: (_) => pagina));
    }

    return Drawer(
      backgroundColor: Marca.papel,
      child: SafeArea(
        child: ListView(
          padding: const EdgeInsets.symmetric(vertical: 8),
          children: [
            const Padding(
              padding: EdgeInsets.fromLTRB(20, 12, 20, 20),
              child: Align(alignment: Alignment.centerLeft, child: Logo(size: 22)),
            ),
            ListTile(
              leading: const Icon(Icons.history),
              title: const Text('Historial de avisos'),
              trailing: nuevos > 0 ? _Insignia(nuevos == 1 ? '1 nuevo' : '$nuevos nuevos') : null,
              onTap: () => ir(const HistorialPagina()),
            ),
            ListTile(
              leading: const Icon(Icons.manage_search),
              title: const Text('Tu búsqueda'),
              subtitle: estado.perfil == null ? const Text('Cuéntale a Chamba qué buscas') : null,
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
            const Divider(indent: 20, endIndent: 20),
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
            const Divider(indent: 20, endIndent: 20),
            ListTile(
              leading: const Icon(Icons.logout),
              title: const Text('Cerrar sesión'),
              subtitle: Text('${estado.yo?['telefono'] ?? ''}'),
              onTap: () async {
                Navigator.of(context).pop();
                await Push.olvidar();
                await estado.salir();
              },
            ),
            ListTile(
              leading: const Icon(Icons.delete_outline, color: Marca.peligro),
              title: const Text('Borrar mis datos', style: TextStyle(color: Marca.peligro)),
              onTap: () => _borrar(context, estado),
            ),
          ],
        ),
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
    if (ok != true) return;
    try {
      await Push.olvidar();
      await estado.borrar();
    } catch (e) {
      if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
    }
  }
}

class _Insignia extends StatelessWidget {
  const _Insignia(this.texto);
  final String texto;

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
        decoration: BoxDecoration(color: Marca.destacado, borderRadius: BorderRadius.circular(10)),
        child: Text(texto, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 12)),
      );
}
