import 'package:flutter/material.dart';

import '../estado.dart';
import '../push.dart';
import '../tema.dart';
import 'avisos.dart';
import 'texto.dart';

/// Mi perfil: lo que Chamba tiene guardado en palabras simples, el historial de avisos y la cuenta (pausar, salir, borrar).
class Perfil extends StatelessWidget {
  const Perfil({super.key});

  static const _tipos = {
    'practica': 'Práctica',
    'part_time': 'Part-time',
    'full_time': 'Jornada completa',
  };
  static const _modalidades = {
    'presencial': 'Presencial',
    'hibrido': 'Híbrido',
    'remoto': 'Remoto',
  };

  @override
  Widget build(BuildContext context) {
    final estado = EstadoScope.of(context);
    final p = estado.perfil;
    final activos = estado.yo?['avisos_activos'] as bool?;
    String lista(Object? v, [Map<String, String>? nombres]) =>
        (v as List?)?.map((x) => nombres?[x] ?? '$x').join(', ') ?? '';
    final filas = p == null
        ? <(String, String)>[]
        : [
            ('Qué buscas', p['resumen'] as String? ?? ''),
            ('Estudios', p['estudios'] as String? ?? ''),
            (
              'Primera chamba',
              switch (p['primer_trabajo']) {
                true => 'Sí',
                false => 'No, ya he trabajado',
                _ => '',
              },
            ),
            ('Tipo de trabajo', lista(p['tipos'], _tipos)),
            ('Cargos', lista(p['cargos'])),
            (
              'Dónde',
              [
                lista(p['regiones']),
                lista(p['comunas']),
              ].where((s) => s.isNotEmpty).join(' · '),
            ),
            ('Modalidad', lista(p['modalidades'], _modalidades)),
            (
              'Sueldo mínimo',
              p['sueldo_minimo'] == null ? '' : '\$${p['sueldo_minimo']}',
            ),
            ('No quieres', lista(p['excluir'])),
          ].where((f) => f.$2.isNotEmpty).toList();

    return Scaffold(
      appBar: AppBar(title: const Text('Mi perfil')),
      body: RefreshIndicator(
        color: Marca.tinta,
        onRefresh: estado.recargar,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 32),
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(4, 0, 4, 10),
              child: Text('Tu búsqueda', style: titular(20)),
            ),
            if (p == null)
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(18),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Todavía no le cuentas a Chamba qué buscas',
                        style: titular(20),
                      ),
                      const SizedBox(height: 12),
                      FilledButton(
                        onPressed: () => estado.ir(Pestana.chamba),
                        child: const Text('Hablar con Chamba'),
                      ),
                    ],
                  ),
                ),
              )
            else
              Card(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(18, 16, 18, 8),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      for (final (titulo, valor) in filas) ...[
                        Text(
                          titulo,
                          style: Theme.of(context).textTheme.labelMedium
                              ?.copyWith(color: Marca.apagado),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          valor,
                          style: Theme.of(context).textTheme.bodyLarge,
                        ),
                        const SizedBox(height: 12),
                      ],
                      OutlinedButton.icon(
                        onPressed: () => estado.ir(Pestana.chamba),
                        icon: const Icon(Icons.edit_outlined, size: 18),
                        label: const Text('Cambiar con Chamba'),
                      ),
                      const SizedBox(height: 8),
                    ],
                  ),
                ),
              ),
            const SizedBox(height: 20),
            const HistorialAvisos(),
            const SizedBox(height: 8),
            Card(
              child: Column(
                children: [
                  if (activos != null)
                    SwitchListTile(
                      title: const Text('Avisos nuevos'),
                      subtitle: Text(
                        activos
                            ? 'Chamba te avisa cuando aparece algo para ti'
                            : 'En pausa: Chamba no te está avisando',
                      ),
                      value: activos,
                      activeTrackColor: Marca.tinta,
                      onChanged: (v) => _pausar(context, estado, !v),
                    ),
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
                ],
              ),
            ),
            const SizedBox(height: 16),
            Card(
              child: Column(
                children: [
                  ListTile(
                    leading: const Icon(Icons.logout),
                    title: const Text('Cerrar sesión'),
                    subtitle: Text('${estado.yo?['telefono'] ?? ''}'),
                    onTap: () async {
                      await Push.olvidar();
                      await estado.salir();
                    },
                  ),
                  ListTile(
                    leading: const Icon(
                      Icons.delete_outline,
                      color: Marca.peligro,
                    ),
                    title: const Text(
                      'Borrar mis datos',
                      style: TextStyle(color: Marca.peligro),
                    ),
                    onTap: () => _borrar(context, estado),
                  ),
                ],
              ),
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
      if (context.mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text('$e')));
      }
    }
  }

  Future<void> _borrar(BuildContext context, Estado estado) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('¿Borrar tus datos?'),
        content: const Text(
          'Se borra tu perfil y los avisos que te mandamos, y se cierra tu sesión. No se puede deshacer.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Cancelar'),
          ),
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
      if (context.mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text('$e')));
      }
    }
  }
}
