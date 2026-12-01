# Hola Chamba para iOS y Android

La app de Hola Chamba, en Flutter: una sola base de código para iOS y Android. Existe para bajar lo que cobra Meta por
WhatsApp: desde el 1 de octubre de 2026 cobra cada respuesta del agente, y en la app los avisos llegan por push, que es
gratis. WhatsApp queda como puerta de entrada.

La app es el chat con Chamba, con el [SDK de Flutter de Vatio](https://vatio.ai/docs/sdk/flutter). El token del chat
(`/app/yo`) lleva el número de la persona en `phone_number`, así que las herramientas del agente
(`guardar_preferencias`, `buscar_avisos`…) funcionan igual que en WhatsApp. Como en WhatsApp:

- **Tocar el encabezado** abre la ficha de Chamba (`lib/pantallas/ficha.dart`): compartir Chamba (la landing), tu búsqueda,
  el estado de las notificaciones con un botón para activarlas, pausar la búsqueda, cómo funciona, términos, cerrar
  sesión y borrar los datos.
- **El maletín** de arriba a la derecha abre el historial de avisos, con el número de avisos nuevos. Tocar la
  notificación de avisos nuevos también lo abre. El historial lee `GET /app/avisos` y deja marcar "me sirve" / "no me
  sirve" (con el motivo) y "ya postulé".
- **El composer** (`lib/pantallas/redactor.dart`): el + manda fotos, una foto con la cámara o un documento (el CV en
  PDF); el micrófono se mantiene presionado para grabar una nota de voz y se desliza a la izquierda para cancelar.
  Vatio le pasa al agente las fotos y los PDF, y la nota de voz transcrita.

En el teléfono se llama **Chamba**; el logo dentro de la app es HolaChamba.com (`brand/app-icon.html` para el ícono).

Para entrar, la persona escribe su número y recibe un código de 6 dígitos por WhatsApp (plantilla de autenticación
`codigo_ingreso`). La API está en `src/app.ts` del backend.

## Correrla

```bash
cd app
flutter run --dart-define=API_URL=http://localhost:8787   # contra un backend local; sin API_URL, producción
```

- iOS necesita Xcode como herramienta activa: `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`.
  No hace falta CocoaPods: los plugins entran por Swift Package Manager (`pubspec.yaml`).
- En el emulador de Android, `localhost` del Mac es `10.0.2.2`.

Ids: `com.holachamba.app` en las dos plataformas, firmada con las cuentas de Urcalab: en Apple, el equipo Wolf
Technology Spa (`37AKWW8NZ2`); en Google Play, la llave de subida que comparten las apps de Urcalab
(`sh app/tool/firma-android.sh` la trae de 1Password antes de `flutter build appbundle`).

## Lo que falta para publicarla

1. **Las fichas en las tiendas**, en las cuentas de Urcalab: la API de Apple no crea apps, así que la de App Store
   Connect se crea a mano (Apps → + Nueva app, iOS, bundle id `com.holachamba.app`, que ya está registrado con push).
   La de Google Play también (Crear app), y la primera versión se sube a mano en Pruebas internas.
2. **Firebase, para las notificaciones**: crear el proyecto, correr `flutterfire configure` en `app/` (reemplaza
   `lib/firebase_options.dart` y agrega los archivos de cada plataforma), subir la llave de APNs de Apple a Firebase y
   activar Push Notifications y Background Modes → Remote notifications en Xcode. La cuenta de servicio de Firebase
   (JSON en una línea) va al campo `FCM_SERVICE_ACCOUNT` del item de Chambeando en 1Password.
3. **Cuenta de revisión**: un número de mentira y un código fijo en `APP_DEMO_PHONE` y `APP_DEMO_CODE` (1Password), para
   las notas de revisión de Apple y Google. A ese número nunca se le escribe por WhatsApp.
4. **Ícono y fichas de las tiendas**: el ícono, capturas, descripción y la política de privacidad
   (holachamba.com/terminos).
5. **Al publicar**: apagar los avisos por WhatsApp (`WHATSAPP_ALERTS=false` en `config/deploy.yml`), que Chamba invite a
   bajar la app a quien escribe por WhatsApp, y poner los links de las tiendas en la landing. Chamba no sabe por qué
   canal habla (en la app dice "por WhatsApp"): `ver_perfil` y `guardar_preferencias` tienen que decirle por dónde le
   llegan los avisos a esa persona (la app si tiene una sesión con push, WhatsApp si no), y las instrucciones usarlo.
