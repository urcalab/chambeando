import 'package:flutter/widgets.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'api.dart';

/// La sesión y lo que la app sabe de la persona (GET /app/yo): su perfil y el token del chat de Chamba.
class Estado extends ChangeNotifier {
  final api = Api();
  final _guardado = const FlutterSecureStorage();

  bool cargando = true;
  Map<String, dynamic>? yo;

  /// Sube cada vez que hay que volver a leer los avisos (al deslizar hacia abajo en el historial).
  int avisosVersion = 0;

  bool get conSesion => api.sesion != null && yo != null;
  Map<String, dynamic>? get perfil => yo?['perfil'] as Map<String, dynamic>?;

  /// Los avisos que Chamba encontró y la persona todavía no ve en el historial: los marca el ícono del menú.
  int get avisosNuevos => (yo?['avisos_nuevos'] as int?) ?? 0;
  String? get tokenChat =>
      (yo?['chat'] as Map<String, dynamic>?)?['token'] as String?;

  Future<void> iniciar() async {
    try {
      api.sesion = await _guardado.read(key: 'sesion');
    } catch (_) {}
    if (api.sesion != null) await refrescar();
    cargando = false;
    notifyListeners();
  }

  /// Vuelve a leer a la persona; también renueva el token del chat, que dura 12 horas.
  Future<void> refrescar() async {
    if (api.sesion == null) return;
    try {
      yo = await api.get('/app/yo');
    } on ApiError catch (e) {
      if (e.status == 401) return _olvidar();
    }
    notifyListeners();
  }

  Future<void> pedirCodigo(String telefono) =>
      api.post('/app/entrar', {'telefono': telefono});

  Future<void> verificar(String telefono, String codigo) async {
    final r = await api.post('/app/verificar', {
      'telefono': telefono,
      'codigo': codigo,
    });
    api.sesion = r['sesion'] as String;
    try {
      await _guardado.write(key: 'sesion', value: api.sesion);
    } catch (_) {}
    yo = r;
    notifyListeners();
  }

  Future<bool> pausar(bool pausar) async {
    final r = await api.post('/app/pausa', {'pausar': pausar});
    await refrescar();
    return r['activo'] as bool;
  }

  /// Vuelve a leer la persona y sus avisos (deslizar hacia abajo en el historial).
  Future<void> recargar() async {
    avisosVersion++;
    await refrescar();
  }

  Future<void> salir() async {
    try {
      await api.post('/app/salir');
    } catch (_) {}
    await _olvidar();
  }

  Future<void> borrar() async {
    await api.post('/app/borrar');
    await _olvidar();
  }

  Future<void> _olvidar() async {
    api.sesion = null;
    yo = null;
    try {
      await _guardado.delete(key: 'sesion');
    } catch (_) {}
    notifyListeners();
  }
}

/// Deja el estado al alcance de cualquier pantalla: `EstadoScope.of(context)`.
class EstadoScope extends InheritedNotifier<Estado> {
  const EstadoScope({super.key, required Estado estado, required super.child})
    : super(notifier: estado);

  static Estado of(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<EstadoScope>()!.notifier!;
}
