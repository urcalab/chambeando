import 'dart:async';
import 'dart:io';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';

import 'api.dart';
import 'firebase_options.dart';

/// Las notificaciones push de avisos nuevos, por Firebase Cloud Messaging. Si Firebase no está configurado
/// (firebase_options.dart), la app funciona igual, sin notificaciones.
class Push {
  static bool _listo = false;
  static bool _registrado = false;
  static StreamSubscription<String>? _renovado;

  static Future<void> iniciar() async {
    try {
      await Firebase.initializeApp(
        options: DefaultFirebaseOptions.currentPlatform,
      );
      _listo = true;
    } catch (_) {
      _listo = false;
    }
  }

  /// Pide permiso, le pasa el token al backend y abre los avisos al tocar una notificación. Una vez por sesión.
  static Future<void> registrar(Api api, void Function() abrirAvisos) async {
    if (!_listo || _registrado) return;
    _registrado = true;
    try {
      final mensajeria = FirebaseMessaging.instance;
      final permiso = await mensajeria.requestPermission();
      if (permiso.authorizationStatus == AuthorizationStatus.denied) return;
      final plataforma = Platform.isIOS ? 'ios' : 'android';
      Future<void> guardar(String token) => api
          .post('/app/push', {'token': token, 'plataforma': plataforma})
          .then((_) {}, onError: (_) {});
      // El token llega por onRegistered, y de nuevo cada vez que Firebase lo cambia.
      _renovado = mensajeria.onRegistered.listen(guardar);
      await mensajeria.register();
      FirebaseMessaging.onMessageOpenedApp.listen((_) => abrirAvisos());
      if (await mensajeria.getInitialMessage() != null) abrirAvisos();
    } catch (_) {
      // Sin APNs (el simulador de iOS) o sin Google Play: la app sigue sin notificaciones.
    }
  }

  /// Al cerrar la sesión, el próximo que entre registra el dispositivo de nuevo.
  static Future<void> olvidar() async {
    _registrado = false;
    await _renovado?.cancel();
    _renovado = null;
  }
}
