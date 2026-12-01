// Lo reemplaza `flutterfire configure --project=<proyecto de Hola Chamba>` con los datos del proyecto de Firebase.
// Mientras tanto la app funciona sin notificaciones push (push.dart).
import 'package:firebase_core/firebase_core.dart';

class DefaultFirebaseOptions {
  static FirebaseOptions get currentPlatform => throw UnsupportedError(
    'Firebase todavía no está configurado: corre flutterfire configure.',
  );
}
