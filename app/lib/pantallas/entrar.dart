import 'dart:async';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

import '../estado.dart';
import '../tema.dart';

/// Los países donde está Hola Chamba, con su código.
const paises = [
  (nombre: 'Chile', codigo: '+56', bandera: '🇨🇱', ejemplo: '9 1234 5678'),
  (nombre: 'México', codigo: '+52', bandera: '🇲🇽', ejemplo: '55 1234 5678'),
  (nombre: 'Perú', codigo: '+51', bandera: '🇵🇪', ejemplo: '912 345 678'),
  (nombre: 'Colombia', codigo: '+57', bandera: '🇨🇴', ejemplo: '301 234 5678'),
];

/// Entrar con el número: el código llega por WhatsApp.
class Entrar extends StatefulWidget {
  const Entrar({super.key});

  @override
  State<Entrar> createState() => _EntrarState();
}

class _EntrarState extends State<Entrar> {
  var _pais = paises.first;
  final _numero = TextEditingController();
  final _codigo = TextEditingController();
  String? _telefono; // con el código ya pedido
  String? _error;
  bool _ocupado = false;
  int _espera = 0;
  Timer? _reloj;

  @override
  void dispose() {
    _reloj?.cancel();
    _numero.dispose();
    _codigo.dispose();
    super.dispose();
  }

  String get _completo =>
      '${_pais.codigo}${_numero.text.replaceAll(RegExp(r'\D'), '')}';

  Future<void> _pedir() async {
    final telefono = _telefono ?? _completo;
    if (telefono.replaceAll(RegExp(r'\D'), '').length < 10) {
      setState(() => _error = 'Escribe tu número de celular completo.');
      return;
    }
    await _hacer(() async {
      await EstadoScope.of(context).pedirCodigo(telefono);
      _telefono = telefono;
      _codigo.clear();
      _esperar();
    });
  }

  Future<void> _verificar() async {
    if (_codigo.text.replaceAll(RegExp(r'\D'), '').length < 6) return;
    await _hacer(
      () => EstadoScope.of(context).verificar(_telefono!, _codigo.text),
    );
  }

  Future<void> _hacer(Future<void> Function() accion) async {
    setState(() {
      _ocupado = true;
      _error = null;
    });
    try {
      await accion();
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _ocupado = false);
    }
  }

  void _esperar() {
    _reloj?.cancel();
    setState(() => _espera = 60);
    _reloj = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted || _espera <= 1) {
        t.cancel();
        if (mounted) setState(() => _espera = 0);
        return;
      }
      setState(() => _espera--);
    });
  }

  @override
  Widget build(BuildContext context) {
    final conCodigo = _telefono != null;
    return Scaffold(
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(24, 48, 24, 24),
          children: [
            const Align(alignment: Alignment.centerLeft, child: Logo()),
            const SizedBox(height: 28),
            Text(
              conCodigo ? 'Revisa tu WhatsApp' : 'Chamba busca trabajo por ti',
              style: titular(30),
            ),
            const SizedBox(height: 10),
            Text(
              conCodigo
                  ? 'Te mandamos un código de 6 dígitos por WhatsApp al $_telefono.'
                  : 'Le cuentas qué buscas y te avisa cuando aparece un aviso que te sirve, de los portales de empleo más grandes de tu país. Es gratis.',
              style: Theme.of(context).textTheme.bodyLarge
                  ?.copyWith(color: Marca.apagado, height: 1.4),
            ),
            const SizedBox(height: 28),
            if (!conCodigo) ..._numeroCampos() else ..._codigoCampos(),
            if (_error != null) ...[
              const SizedBox(height: 14),
              Text(_error!, style: const TextStyle(color: Marca.peligro)),
            ],
            const SizedBox(height: 32),
            if (!conCodigo) _terminos(context),
          ],
        ),
      ),
    );
  }

  List<Widget> _numeroCampos() => [
    Text('Tu número de celular', style: Theme.of(context).textTheme.titleSmall),
    const SizedBox(height: 8),
    Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        DropdownMenu(
          initialSelection: _pais,
          width: 132,
          dropdownMenuEntries: [
            for (final p in paises)
              DropdownMenuEntry(
                value: p,
                label: '${p.bandera} ${p.codigo}',
                labelWidget: Text('${p.bandera} ${p.nombre} ${p.codigo}'),
              ),
          ],
          onSelected: (p) => setState(() => _pais = p ?? _pais),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: TextField(
            controller: _numero,
            keyboardType: TextInputType.phone,
            autofillHints: const [AutofillHints.telephoneNumberNational],
            inputFormatters: [
              FilteringTextInputFormatter.allow(RegExp(r'[\d ]')),
            ],
            decoration: InputDecoration(hintText: _pais.ejemplo),
            onSubmitted: (_) => _pedir(),
          ),
        ),
      ],
    ),
    const SizedBox(height: 20),
    FilledButton(
      onPressed: _ocupado ? null : _pedir,
      child: _ocupado
          ? const _Cargando()
          : const Text('Recibir código por WhatsApp'),
    ),
  ];

  List<Widget> _codigoCampos() => [
    TextField(
      controller: _codigo,
      autofocus: true,
      keyboardType: TextInputType.number,
      autofillHints: const [AutofillHints.oneTimeCode],
      inputFormatters: [
        FilteringTextInputFormatter.digitsOnly,
        LengthLimitingTextInputFormatter(6),
      ],
      textAlign: TextAlign.center,
      style: titular(30, weight: FontWeight.w600).copyWith(letterSpacing: 10),
      decoration: const InputDecoration(hintText: '······'),
      onChanged: (v) {
        if (v.length == 6) _verificar();
      },
    ),
    const SizedBox(height: 20),
    FilledButton(
      onPressed: _ocupado ? null : _verificar,
      child: _ocupado ? const _Cargando() : const Text('Entrar'),
    ),
    const SizedBox(height: 8),
    Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        TextButton(
          onPressed: _ocupado
              ? null
              : () => setState(() {
                  _telefono = null;
                  _error = null;
                }),
          child: const Text('Cambiar número'),
        ),
        TextButton(
          onPressed: _ocupado || _espera > 0 ? null : _pedir,
          child: Text(
            _espera > 0 ? 'Reenviar en $_espera s' : 'Reenviar código',
          ),
        ),
      ],
    ),
  ];

  Widget _terminos(BuildContext context) {
    final estilo = Theme.of(context).textTheme.bodySmall
        ?.copyWith(color: Marca.apagado);
    return Text.rich(
      TextSpan(
        style: estilo,
        children: [
          const TextSpan(text: 'Al entrar aceptas los '),
          TextSpan(
            text: 'términos y la política de privacidad',
            style: const TextStyle(decoration: TextDecoration.underline),
            recognizer: TapGestureRecognizer()
              ..onTap = () =>
                  launchUrl(Uri.parse('https://holachamba.com/terminos')),
          ),
          const TextSpan(
            text: '. Solo guardamos tu número y lo que le cuentas a Chamba sobre el trabajo que buscas.',
          ),
        ],
      ),
    );
  }
}

class _Cargando extends StatelessWidget {
  const _Cargando();

  @override
  Widget build(BuildContext context) => const SizedBox(
    width: 22,
    height: 22,
    child: CircularProgressIndicator(strokeWidth: 2.5, color: Colors.white),
  );
}
