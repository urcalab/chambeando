import 'package:flutter/material.dart';

import '../api.dart';
import '../estado.dart';
import '../tema.dart';
import 'texto.dart';

/// La página del historial de avisos, que se abre desde el menú o al tocar la notificación de avisos nuevos.
class HistorialPagina extends StatelessWidget {
  const HistorialPagina({super.key});

  @override
  Widget build(BuildContext context) {
    final estado = EstadoScope.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('Historial de avisos')),
      body: RefreshIndicator(
        color: Marca.tinta,
        onRefresh: estado.recargar,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 32),
          children: const [HistorialAvisos()],
        ),
      ),
    );
  }
}

/// El historial de avisos: lo que Chamba encontró para la persona, los más nuevos primero. Desde aquí los abre y dice
/// si le sirven. Va dentro de una lista, así que no se desplaza solo.
class HistorialAvisos extends StatefulWidget {
  const HistorialAvisos({super.key});

  @override
  State<HistorialAvisos> createState() => _HistorialAvisosState();
}

class _HistorialAvisosState extends State<HistorialAvisos> {
  List<Map<String, dynamic>>? _avisos;
  String? _error;
  int _version = -1;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final estado = EstadoScope.of(context);
    if (estado.avisosVersion != _version) {
      _version = estado.avisosVersion;
      _cargar();
    }
  }

  Future<void> _cargar() async {
    try {
      final estado = EstadoScope.of(context);
      final r = await estado.api.get('/app/avisos');
      if (!mounted) return;
      setState(() {
        _avisos = (r['avisos'] as List).cast<Map<String, dynamic>>();
        _error = null;
      });
      // Los nuevos ya se vieron: el menú deja de marcarlos.
      if (estado.avisosNuevos > 0) estado.refrescar();
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    }
  }

  Future<void> _opinar(
    Map<String, dynamic> aviso, {
    required bool util,
    bool? postulo,
    String? motivo,
  }) async {
    final antes = Map<String, dynamic>.of(aviso);
    setState(() {
      aviso['util'] = util;
      if (postulo != null) aviso['postulo'] = postulo;
    });
    try {
      await EstadoScope.of(context).api.post('/app/opinion', {
        'aviso_id': aviso['id'],
        'util': util,
        'postulo': ?postulo,
        'motivo': ?motivo,
      });
    } on ApiError catch (e) {
      if (!mounted) return;
      setState(
        () => aviso
          ..clear()
          ..addAll(antes),
      );
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(e.message)));
    }
  }

  Future<void> _noMeSirve(Map<String, dynamic> aviso) async {
    final motivo = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => const _PorQueNo(),
    );
    if (motivo != null) {
      await _opinar(aviso, util: false, motivo: motivo.isEmpty ? null : motivo);
    }
  }

  @override
  Widget build(BuildContext context) {
    final estado = EstadoScope.of(context);
    final avisos = _avisos;
    final nuevos = avisos?.where((a) => a['nuevo'] == true).length ?? 0;
    final vacio = Padding(
      padding: const EdgeInsets.fromLTRB(4, 4, 4, 0),
      child: Text(
        _error ??
            (estado.perfil == null
                ? 'Cuando le cuentes a Chamba qué buscas, aquí van a quedar los avisos que te encuentre.'
                : 'Todavía no hay avisos para ti. Chamba revisa los portales cada hora y te avisa apenas aparezca uno.'),
        style: const TextStyle(color: Marca.apagado, height: 1.4),
      ),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (nuevos > 0)
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 4, 4, 12),
            child: Text(
              nuevos == 1 ? 'Tienes 1 aviso nuevo.' : 'Tienes $nuevos avisos nuevos.',
              style: const TextStyle(color: Marca.apagado),
            ),
          ),
        if (avisos == null && _error == null)
          const Padding(
            padding: EdgeInsets.all(24),
            child: Center(child: CircularProgressIndicator(color: Marca.tinta)),
          )
        else if (avisos == null || avisos.isEmpty)
          vacio
        else
          for (final aviso in avisos)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: _Tarjeta(
                aviso: aviso,
                meSirve: () => _opinar(aviso, util: true),
                noMeSirve: () => _noMeSirve(aviso),
                postule: () => _opinar(aviso, util: true, postulo: true),
              ),
            ),
      ],
    );
  }
}

class _Tarjeta extends StatelessWidget {
  const _Tarjeta({
    required this.aviso,
    required this.meSirve,
    required this.noMeSirve,
    required this.postule,
  });
  final Map<String, dynamic> aviso;
  final VoidCallback meSirve;
  final VoidCallback noMeSirve;
  final VoidCallback postule;

  static const _modalidad = {'hibrido': 'Híbrido', 'remoto': 'Remoto'};

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final util = aviso['util'] as bool?;
    final postulo = aviso['postulo'] == true;
    final lugar = [
      aviso['empresa'],
      aviso['lugar'],
      _modalidad[aviso['modalidad']],
    ].whereType<String>().where((s) => s.isNotEmpty).join(' · ');
    final publicado = [
      'Publicado',
      if (aviso['publicado_hace'] != null) aviso['publicado_hace'],
      if (aviso['portal'] != null) 'en ${aviso['portal']}',
    ].join(' ');
    return Card(
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: () => _detalle(context),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 14, 16, 10),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (aviso['nuevo'] == true)
                Container(
                  margin: const EdgeInsets.only(bottom: 8),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 8,
                    vertical: 2,
                  ),
                  decoration: BoxDecoration(
                    color: Marca.destacado,
                    borderRadius: BorderRadius.circular(6),
                  ),
                  child: Text(
                    'Nuevo',
                    style: t.labelSmall?.copyWith(fontWeight: FontWeight.w700),
                  ),
                ),
              Text(
                aviso['cargo'] as String,
                style: t.titleMedium?.copyWith(
                  fontWeight: FontWeight.w700,
                  height: 1.25,
                ),
              ),
              if (lugar.isNotEmpty) ...[
                const SizedBox(height: 4),
                Text(
                  lugar,
                  style: t.bodyMedium?.copyWith(color: Marca.apagado),
                ),
              ],
              if (aviso['sueldo'] != null) ...[
                const SizedBox(height: 4),
                Text(aviso['sueldo'] as String, style: t.bodyMedium),
              ],
              const SizedBox(height: 4),
              Text(
                publicado,
                style: t.bodySmall?.copyWith(color: Marca.apagado),
              ),
              const SizedBox(height: 8),
              Row(
                children: [
                  FilledButton.tonal(
                    style: FilledButton.styleFrom(
                      backgroundColor: Marca.destacado,
                      foregroundColor: Marca.tinta,
                      minimumSize: const Size(0, 40),
                    ),
                    onPressed: () => abrir(aviso['url'] as String),
                    child: const Text('Ver y postular'),
                  ),
                  const Spacer(),
                  _Opinion(
                    icono: Icons.thumb_up_alt_outlined,
                    lleno: Icons.thumb_up_alt,
                    activo: util == true,
                    ayuda: 'Me sirve',
                    onTap: meSirve,
                  ),
                  _Opinion(
                    icono: Icons.thumb_down_alt_outlined,
                    lleno: Icons.thumb_down_alt,
                    activo: util == false,
                    ayuda: 'No me sirve',
                    onTap: noMeSirve,
                  ),
                ],
              ),
              if (util == true)
                Padding(
                  padding: const EdgeInsets.only(top: 2),
                  child: postulo
                      ? Text(
                          'Postulaste. ¡Éxito!',
                          style: t.bodySmall?.copyWith(color: Marca.apagado),
                        )
                      : TextButton.icon(
                          style: TextButton.styleFrom(
                            padding: EdgeInsets.zero,
                            foregroundColor: Marca.tinta,
                          ),
                          onPressed: postule,
                          icon: const Icon(
                            Icons.check_circle_outline,
                            size: 18,
                          ),
                          label: const Text('Ya postulé'),
                        ),
                ),
            ],
          ),
        ),
      ),
    );
  }

  void _detalle(BuildContext context) {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.7,
        maxChildSize: 0.95,
        builder: (context, scroll) => ListView(
          controller: scroll,
          padding: const EdgeInsets.fromLTRB(20, 0, 20, 32),
          children: [
            Text(aviso['cargo'] as String, style: titular(22)),
            const SizedBox(height: 8),
            Text(
              [
                aviso['empresa'],
                aviso['lugar'],
              ].whereType<String>().join(' · '),
              style: const TextStyle(color: Marca.apagado),
            ),
            const SizedBox(height: 16),
            Text.rich(
              textoChamba(
                (aviso['descripcion'] ?? aviso['extracto'] ?? '') as String,
                Theme.of(context).textTheme.bodyMedium!.copyWith(height: 1.45),
              ),
            ),
            const SizedBox(height: 20),
            FilledButton(
              onPressed: () => abrir(aviso['url'] as String),
              child: Text('Postular en ${aviso['portal'] ?? 'el portal'}'),
            ),
          ],
        ),
      ),
    );
  }
}

class _Opinion extends StatelessWidget {
  const _Opinion({
    required this.icono,
    required this.lleno,
    required this.activo,
    required this.ayuda,
    required this.onTap,
  });
  final IconData icono;
  final IconData lleno;
  final bool activo;
  final String ayuda;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => IconButton(
    tooltip: ayuda,
    onPressed: onTap,
    icon: Icon(
      activo ? lleno : icono,
      color: activo ? Marca.tinta : Marca.apagado,
    ),
  );
}

/// Por qué no le sirve: un motivo rápido o con sus palabras. Chamba lo usa para afinar la búsqueda.
class _PorQueNo extends StatefulWidget {
  const _PorQueNo();

  @override
  State<_PorQueNo> createState() => _PorQueNoState();
}

class _PorQueNoState extends State<_PorQueNo> {
  final _otro = TextEditingController();
  static const _motivos = [
    'Piden experiencia que no tengo',
    'Queda lejos',
    'No es lo que estudié',
    'El sueldo es bajo',
    'El horario no me sirve',
  ];

  @override
  void dispose() {
    _otro.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.fromLTRB(
        20,
        0,
        20,
        20 + MediaQuery.of(context).viewInsets.bottom,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('¿Por qué no te sirve?', style: titular(22)),
          const SizedBox(height: 6),
          const Text(
            'Con esto Chamba afina lo que te manda.',
            style: TextStyle(color: Marca.apagado),
          ),
          const SizedBox(height: 14),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final m in _motivos)
                ActionChip(
                  label: Text(m),
                  onPressed: () => Navigator.pop(context, m),
                ),
            ],
          ),
          const SizedBox(height: 14),
          TextField(
            controller: _otro,
            maxLength: 300,
            textCapitalization: TextCapitalization.sentences,
            decoration: const InputDecoration(
              hintText: 'Otro motivo',
              counterText: '',
            ),
            onSubmitted: (v) => Navigator.pop(context, v.trim()),
          ),
          const SizedBox(height: 12),
          FilledButton(
            onPressed: () => Navigator.pop(context, _otro.text.trim()),
            child: const Text('Listo'),
          ),
        ],
      ),
    );
  }
}
