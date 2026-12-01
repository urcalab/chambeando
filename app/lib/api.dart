import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

/// El backend (src/app.ts). Para probar contra uno local: --dart-define=API_URL=http://localhost:8787
const apiUrl = String.fromEnvironment(
  'API_URL',
  defaultValue: 'https://chambeando.urcalab.com',
);

/// Un error que se le puede mostrar a la persona tal cual: el backend escribe sus mensajes para ella.
class ApiError implements Exception {
  ApiError(this.status, this.message);
  final int status;
  final String message;

  @override
  String toString() => message;
}

class Api {
  /// El token de la sesión de este dispositivo; null antes de entrar.
  String? sesion;
  final _http = http.Client();

  Future<Map<String, dynamic>> get(String path) => _send('GET', path);

  Future<Map<String, dynamic>> post(
    String path, [
    Map<String, dynamic>? body,
  ]) => _send('POST', path, body ?? const {});

  Future<Map<String, dynamic>> _send(
    String method,
    String path, [
    Map<String, dynamic>? body,
  ]) async {
    final request = http.Request(method, Uri.parse('$apiUrl$path'))
      ..headers['content-type'] = 'application/json';
    if (sesion != null) request.headers['authorization'] = 'Bearer $sesion';
    if (body != null) request.body = jsonEncode(body);
    final http.Response response;
    try {
      response = await http.Response.fromStream(
        await _http.send(request).timeout(const Duration(seconds: 40)),
      );
    } catch (_) {
      throw ApiError(
        0,
        'No pudimos conectarnos. Revisa tu internet e inténtalo de nuevo.',
      );
    }
    Map<String, dynamic> json = const {};
    try {
      if (response.bodyBytes.isNotEmpty) {
        json =
            jsonDecode(utf8.decode(response.bodyBytes)) as Map<String, dynamic>;
      }
    } catch (_) {}
    if (response.statusCode >= 400) {
      throw ApiError(
        response.statusCode,
        json['error'] is String
            ? json['error'] as String
            : 'Algo falló. Inténtalo de nuevo en un rato.',
      );
    }
    return json;
  }
}
