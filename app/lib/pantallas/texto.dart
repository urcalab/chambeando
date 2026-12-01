import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

final _partes = RegExp(r'(https?://[^\s)]+)|(\*\*?)([^*\n]+)\2');

/// Texto como lo escribe Chamba: *negrita* al estilo WhatsApp (o **negrita** de Markdown, que a veces usa) y links que se
/// abren al tocarlos.
TextSpan textoChamba(String texto, TextStyle base, {Color? colorLink}) {
  final hijos = <InlineSpan>[];
  var desde = 0;
  for (final m in _partes.allMatches(texto)) {
    if (m.start > desde) {
      hijos.add(TextSpan(text: texto.substring(desde, m.start)));
    }
    final link = m.group(1);
    if (link != null) {
      final limpio = link.replaceFirst(RegExp(r'[.,;:]+$'), '');
      hijos.add(
        TextSpan(
          text: limpio,
          style: TextStyle(
            color: colorLink ?? const Color(0xFF1B5E9E),
            decoration: TextDecoration.underline,
          ),
          recognizer: TapGestureRecognizer()..onTap = () => abrir(limpio),
        ),
      );
      if (limpio.length < link.length) {
        hijos.add(TextSpan(text: link.substring(limpio.length)));
      }
    } else {
      hijos.add(
        TextSpan(
          text: m.group(3),
          style: const TextStyle(fontWeight: FontWeight.w700),
        ),
      );
    }
    desde = m.end;
  }
  if (desde < texto.length) hijos.add(TextSpan(text: texto.substring(desde)));
  return TextSpan(style: base, children: hijos);
}

/// Abre un link en el navegador: los avisos se postulan en el portal.
Future<void> abrir(String url) =>
    launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
