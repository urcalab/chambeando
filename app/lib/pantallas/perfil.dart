import 'package:flutter/material.dart';

import '../estado.dart';
import '../tema.dart';

/// Tu búsqueda: lo que Chamba tiene guardado, en palabras simples. Se cambia hablando con Chamba.
class BusquedaPagina extends StatelessWidget {
  const BusquedaPagina({super.key});

  static const _tipos = {'practica': 'Práctica', 'part_time': 'Part-time', 'full_time': 'Jornada completa'};
  static const _modalidades = {'presencial': 'Presencial', 'hibrido': 'Híbrido', 'remoto': 'Remoto'};

  @override
  Widget build(BuildContext context) {
    final estado = EstadoScope.of(context);
    final p = estado.perfil;
    String lista(Object? v, [Map<String, String>? nombres]) =>
        (v as List?)?.map((x) => nombres?[x] ?? '$x').join(', ') ?? '';
    final filas = p == null
        ? <(String, String)>[]
        : [
            ('Qué buscas', p['resumen'] as String? ?? ''),
            ('Estudios', p['estudios'] as String? ?? ''),
            ('Primer trabajo', switch (p['primer_trabajo']) { true => 'Sí', false => 'No, ya he trabajado', _ => '' }),
            ('Tipo de trabajo', lista(p['tipos'], _tipos)),
            ('Cargos', lista(p['cargos'])),
            ('Dónde', [lista(p['regiones']), lista(p['comunas'])].where((s) => s.isNotEmpty).join(' · ')),
            ('Modalidad', lista(p['modalidades'], _modalidades)),
            ('Sueldo mínimo', p['sueldo_minimo'] == null ? '' : '\$${p['sueldo_minimo']}'),
            ('No quieres', lista(p['excluir'])),
          ].where((f) => f.$2.isNotEmpty).toList();

    return Scaffold(
      appBar: AppBar(title: const Text('Tu búsqueda')),
      body: RefreshIndicator(
        color: Marca.tinta,
        onRefresh: estado.refrescar,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 32),
          children: [
            Card(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(18, 16, 18, 12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    if (p == null) ...[
                      Text('Todavía no le cuentas a Chamba qué buscas', style: titular(20)),
                      const SizedBox(height: 8),
                      const Text(
                        'Con lo que le cuentes (qué estudias o quieres hacer, qué tipo de trabajo y dónde), revisa cada hora los portales y te avisa cuando aparece algo para ti.',
                        style: TextStyle(color: Marca.apagado, height: 1.4),
                      ),
                      const SizedBox(height: 14),
                    ] else
                      for (final (titulo, valor) in filas) ...[
                        Text(titulo, style: Theme.of(context).textTheme.labelMedium?.copyWith(color: Marca.apagado)),
                        const SizedBox(height: 2),
                        Text(valor, style: Theme.of(context).textTheme.bodyLarge),
                        const SizedBox(height: 12),
                      ],
                    // Se cambia hablando con Chamba: vuelve al chat.
                    OutlinedButton.icon(
                      onPressed: () => Navigator.of(context).popUntil((r) => r.isFirst),
                      icon: const Icon(Icons.chat_bubble_outline, size: 18),
                      label: Text(p == null ? 'Hablar con Chamba' : 'Cambiarla con Chamba'),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
