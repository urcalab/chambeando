import 'package:flutter/material.dart';

import '../api.dart';
import '../estado.dart';
import '../tema.dart';
import 'texto.dart';

/// Los avisos que Chamba encontró para la persona, los más nuevos primero. Desde aquí los abre y dice si le sirven.
class Avisos extends StatefulWidget {
  const Avisos({super.key});

  @override
  State<Avisos> createState() => _AvisosState();
}

class _AvisosState extends State<Avisos> {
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
      final r = await EstadoScope.of(context).api.get('/app/avisos');
      if (!mounted) return;
      setState(() {
        _avisos = (r['avisos'] as List).cast<Map<String, dynamic>>();
        _error = null;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    }
  }

  Future<void> _opinar(Map<String, dynamic> aviso, {required bool util, bool? postulo, String? motivo}) async {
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
      setState(() => aviso
        ..clear()
        ..addAll(antes));
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.message)));
    }
  }

  Future<void> _noMeSirve(Map<String, dynamic> aviso) async {
    final motivo = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => const _PorQueNo(),
    );
    if (motivo != null) await _opinar(aviso, util: false, motivo: motivo.isEmpty ? null : motivo);
  }

  @override
  Widget build(BuildContext context) {
    final estado = EstadoScope.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('Tus avisos')),
      body: RefreshIndicator(
        color: Marca.tinta,
        onRefresh: _cargar,
        child: _cuerpo(estado),
      ),
    );
  }

  Widget _cuerpo(Estado estado) {
    final avisos = _avisos;
    if (avisos == null && _error == null) return const Center(child: CircularProgressIndicator(color: Marca.tinta));
    if (avisos == null || avisos.isEmpty) {
      final sinPerfil = estado.perfil == null;
      return ListView(
        padding: const EdgeInsets.all(24),
        children: [
          const SizedBox(height: 40),
          Text(
            _error ?? (sinPerfil ? 'Cuéntale a Chamba qué buscas' : 'Todavía no hay avisos para ti'),
            style: titular(24),
          ),
          const SizedBox(height: 10),
          Text(
            _error != null
                ? 'Desliza hacia abajo para intentarlo de nuevo.'
                : sinPerfil
                    ? 'Con lo que le cuentes (qué estudias o quieres hacer, qué tipo de trabajo y dónde), revisa cada hora los portales y te avisa cuando aparece algo para ti.'
                    : 'Chamba revisa los portales cada hora. Cuando aparezca uno que te sirva, te llega una notificación.',
            style: const TextStyle(color: Marca.apagado, height: 1.4),
          ),
          const SizedBox(height: 20),
          if (sinPerfil && _error == null)
            FilledButton(onPressed: () => estado.ir(Pestana.chamba), child: const Text('Hablar con Chamba')),
        ],
      );
    }
    return ListView.separated(
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 24),
      itemCount: avisos.length,
      separatorBuilder: (_, _) => const SizedBox(height: 12),
      itemBuilder: (_, i) => _Tarjeta(
        aviso: avisos[i],
        meSirve: () => _opinar(avisos[i], util: true),
        noMeSirve: () => _noMeSirve(avisos[i]),
        postule: () => _opinar(avisos[i], util: true, postulo: true),
      ),
    );
  }
}

class _Tarjeta extends StatelessWidget {
  const _Tarjeta({required this.aviso, required this.meSirve, required this.noMeSirve, required this.postule});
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
    final lugar = [aviso['empresa'], aviso['lugar'], _modalidad[aviso['modalidad']]].whereType<String>().where((s) => s.isNotEmpty).join(' · ');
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
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                  decoration: BoxDecoration(color: Marca.destacado, borderRadius: BorderRadius.circular(6)),
                  child: Text('Nuevo', style: t.labelSmall?.copyWith(fontWeight: FontWeight.w700)),
                ),
              Text(aviso['cargo'] as String, style: t.titleMedium?.copyWith(fontWeight: FontWeight.w700, height: 1.25)),
              if (lugar.isNotEmpty) ...[const SizedBox(height: 4), Text(lugar, style: t.bodyMedium?.copyWith(color: Marca.apagado))],
              if (aviso['sueldo'] != null) ...[const SizedBox(height: 4), Text(aviso['sueldo'] as String, style: t.bodyMedium)],
              const SizedBox(height: 4),
              Text(publicado, style: t.bodySmall?.copyWith(color: Marca.apagado)),
              const SizedBox(height: 8),
              Row(
                children: [
                  FilledButton.tonal(
                    style: FilledButton.styleFrom(backgroundColor: Marca.destacado, foregroundColor: Marca.tinta, minimumSize: const Size(0, 40)),
                    onPressed: () => abrir(aviso['url'] as String),
                    child: const Text('Ver y postular'),
                  ),
                  const Spacer(),
                  _Opinion(icono: Icons.thumb_up_alt_outlined, lleno: Icons.thumb_up_alt, activo: util == true, ayuda: 'Me sirve', onTap: meSirve),
                  _Opinion(icono: Icons.thumb_down_alt_outlined, lleno: Icons.thumb_down_alt, activo: util == false, ayuda: 'No me sirve', onTap: noMeSirve),
                ],
              ),
              if (util == true)
                Padding(
                  padding: const EdgeInsets.only(top: 2),
                  child: postulo
                      ? Text('Postulaste. ¡Éxito!', style: t.bodySmall?.copyWith(color: Marca.apagado))
                      : TextButton.icon(
                          style: TextButton.styleFrom(padding: EdgeInsets.zero, foregroundColor: Marca.tinta),
                          onPressed: postule,
                          icon: const Icon(Icons.check_circle_outline, size: 18),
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
            Text([aviso['empresa'], aviso['lugar']].whereType<String>().join(' · '), style: const TextStyle(color: Marca.apagado)),
            const SizedBox(height: 16),
            Text.rich(textoChamba((aviso['descripcion'] ?? aviso['extracto'] ?? '') as String, Theme.of(context).textTheme.bodyMedium!.copyWith(height: 1.45))),
            const SizedBox(height: 20),
            FilledButton(onPressed: () => abrir(aviso['url'] as String), child: Text('Postular en ${aviso['portal'] ?? 'el portal'}')),
          ],
        ),
      ),
    );
  }
}

class _Opinion extends StatelessWidget {
  const _Opinion({required this.icono, required this.lleno, required this.activo, required this.ayuda, required this.onTap});
  final IconData icono;
  final IconData lleno;
  final bool activo;
  final String ayuda;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) =>
      IconButton(tooltip: ayuda, onPressed: onTap, icon: Icon(activo ? lleno : icono, color: activo ? Marca.tinta : Marca.apagado));
}

/// Por qué no le sirve: un motivo rápido o con sus palabras. Chamba lo usa para afinar la búsqueda.
class _PorQueNo extends StatefulWidget {
  const _PorQueNo();

  @override
  State<_PorQueNo> createState() => _PorQueNoState();
}

class _PorQueNoState extends State<_PorQueNo> {
  final _otro = TextEditingController();
  static const _motivos = ['Piden experiencia que no tengo', 'Queda lejos', 'No es lo que estudié', 'El sueldo es bajo', 'El horario no me sirve'];

  @override
  void dispose() {
    _otro.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 0, 20, 20 + MediaQuery.of(context).viewInsets.bottom),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('¿Por qué no te sirve?', style: titular(22)),
          const SizedBox(height: 6),
          const Text('Con esto Chamba afina lo que te manda.', style: TextStyle(color: Marca.apagado)),
          const SizedBox(height: 14),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [for (final m in _motivos) ActionChip(label: Text(m), onPressed: () => Navigator.pop(context, m))],
          ),
          const SizedBox(height: 14),
          TextField(
            controller: _otro,
            maxLength: 300,
            textCapitalization: TextCapitalization.sentences,
            decoration: const InputDecoration(hintText: 'Otro motivo', counterText: ''),
            onSubmitted: (v) => Navigator.pop(context, v.trim()),
          ),
          const SizedBox(height: 12),
          FilledButton(onPressed: () => Navigator.pop(context, _otro.text.trim()), child: const Text('Listo')),
        ],
      ),
    );
  }
}
