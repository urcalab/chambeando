# Hola Chamba para iOS y Android

La app de Hola Chamba, en Flutter: una sola base de código para iOS y Android. Existe para bajar lo que cobra Meta por
WhatsApp: desde el 1 de octubre de 2026 cobra cada respuesta del agente, y en la app los avisos llegan por push, que es
gratis. WhatsApp queda como puerta de entrada.

Tiene tres pestañas:

- **Avisos**: lo que Chamba encontró para la persona, con el link al portal y "me sirve" / "no me sirve" (con el
  motivo). Lee `GET /app/avisos`.
- **Chamba**: el chat con el agente, con el [SDK de Flutter de Vatio](https://vatio.ai/docs/sdk/flutter). El token del
  chat (`/app/yo`) lleva el número de la persona en `phone_number`, así que las herramientas del agente
  (`guardar_preferencias`, `buscar_avisos`…) funcionan igual que en WhatsApp.
- **Tu búsqueda**: el perfil en palabras simples, pausar los avisos, cerrar sesión y borrar los datos.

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

Ids: `com.holachamba.app` en las dos plataformas.

## Lo que falta para publicarla

1. **Cuentas de las tiendas**: Apple Developer (US$99 al año) y Google Play Console (US$25 una vez). Mejor como
   organización (Urcalab, con número D-U-N-S): una cuenta personal nueva de Google Play tiene que pasar 14 días de
   prueba cerrada con 12 personas antes de publicar.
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
