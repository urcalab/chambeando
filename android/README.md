# Chamba para Android

La app nativa de Hola Chamba en Android: Kotlin, Jetpack Compose y Material 3, con la letra del sistema. Reemplaza a
la de Flutter (`app/`) con la misma identidad: `com.holachamba.app`, "Chamba", versión 1.1 (versionCode 5).

Dependencias, nada más: el [SDK de Vatio para Android](https://github.com/vatio-ai/android) (JitPack), Compose
(material3, activity-compose, lifecycle-runtime-compose), `firebase-messaging` (sin el plugin de google-services),
`installreferrer` y `review` (la reseña de Google Play). Las fotos se leen con `BitmapFactory`, la API con OkHttp
(viene con Vatio) y los íconos son Material Symbols copiados como vectores en `res/drawable`.

## Pantallas (`app/src/main/kotlin/com/holachamba/app/`)

- `Bienvenida.kt`: sin sesión. "Empezar" abre el chat con Chamba sin escribir nada (`POST /app/empezar`: una clave
  propia, sin número, con el país de la SIM o del teléfono). Quien ya habla con Chamba por WhatsApp no pasa por aquí:
  toca el link que le manda y entra con su búsqueda. Sin número no hay cerrar sesión: salir es borrar.
- `MainActivity.kt`: abre el link `https://holachamba.com/a/<token>` (App Link) y las notificaciones; el
  chat queda abajo y la ficha, el historial y tu búsqueda se abren encima.
- `Chat.kt` y `Redactor.kt`: la conversación con Chamba (Vatio). El + manda fotos (selector de fotos de Android, sin
  permisos), una foto con la cámara o un documento; el micrófono se mantiene presionado para grabar una nota de voz
  (.m4a) y se desliza a la izquierda para cancelar.
- `Ritmo.kt`: el ritmo de WhatsApp. Chamba lee antes de escribir y cada párrafo de una respuesta llega en su burbuja,
  de a una, con "escribiendo…" entre ellas. Vatio entrega la respuesta entera; por WhatsApp sale como un solo mensaje.
- `Historial.kt`: los avisos, con "Ver y postular", me sirve / no me sirve (con el motivo) y "Ya postulé".
- `Ficha.kt`: compartir Chamba (hoja de compartir de Android, con la tarjeta), tu búsqueda, notificaciones, pausar la
  búsqueda, cómo funciona, términos, cerrar sesión y borrar los datos.
- `Busqueda.kt`: lo que Chamba tiene guardado de la búsqueda.
- `Resena.kt`: la reseña de Google Play (In-App Review). Se pide tras un 👍 en el historial o al volver a la app entre
  30 segundos y 2 horas después de abrir un aviso (los links `holachamba.com/r/…` del historial y del chat), a lo más
  una vez cada 120 días. Play decide si la muestra, y solo la muestra en apps instaladas desde Play (Pruebas internas
  sirve; un APK de debug no).
- `Estado.kt`, `Api.kt`, `Push.kt`: la sesión (preferencias privadas), el backend (`src/app.ts`), el chat y las
  notificaciones. Al primer arranque sin sesión se lee el install referrer y, si trae un token, se canjea.

## Compilar

Necesita el JDK 21 (el de Android Studio sirve) y el SDK de Android con la plataforma 37.

```bash
cd android
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
./gradlew installDebug                 # en el emulador, contra el backend local (http://10.0.2.2:8788)
./gradlew installDebug -PapiUrl=https://chambeando.urcalab.com   # debug contra producción
./gradlew bundleRelease                # app/build/outputs/bundle/release/app-release.aab, para Google Play
./gradlew assembleRelease              # app/build/outputs/apk/release/app-release.apk
```

Release apunta a `https://chambeando.urcalab.com`, con R8 y recursos reducidos. En debug solo se permite http hacia
`10.0.2.2` (el Mac visto desde el emulador).

## Firmar y subir

La firma sale de `android/key.properties` (fuera de git; ver `key.properties.example`), que apunta a la llave de subida
de Urcalab en `android/urcalab-upload.jks`, también fuera de git. Si no están, `sh android/firma.sh` (desde la raíz del
repositorio) los trae de 1Password. Sin `key.properties`, release se firma con la llave de debug (sirve para probar, no
para Play).

El `.aab` se sube a Google Play Console (Hola Chamba → Pruebas internas o Producción → Crear versión). Cada subida
necesita un `versionCode` mayor en `app/build.gradle.kts`.

## Lo que necesita fuera de la app

- **Firebase**: la app está registrada en el proyecto `urcafit` de Urcalab. `android/firebase.properties` (fuera de
  git; ver `firebase.properties.example`) trae `applicationId`, `apiKey`, `projectId` y `gcmSenderId`, que el build
  pasa a `BuildConfig`. Sin él no hay push y el resto funciona. El backend manda con `channel_id: "avisos"`. Los
  avisos nuevos llegan como un mensaje de Chamba en el chat de la app (nunca por WhatsApp) y la notificación trae
  `data.pantalla = "avisos"`, que abre el historial: Vatio deja el mensaje en una conversación nueva si no escribiste
  en las últimas 8 horas, y la app abre la más nueva al arrancar y cada vez que vuelves a ella (`Estado.actualizarChat`).
  `"chat"` abre el chat y no se muestra si ya lo estás
  mirando. La app manda su token a
  `/app/push` solo con las notificaciones activadas.
- **App Links**: `https://holachamba.com/.well-known/assetlinks.json` con `com.holachamba.app` y las huellas SHA-256 de
  la llave de firma de Google Play (Play Console → Integridad de la app → Firma de apps) y de la llave de subida
  (`94:AE:90:58:57:3E:C2:A5:A9:EA:E0:DB:7E:72:4D:E9:58:80:ED:E6:86:0E:50:71:06:7A:AD:B6:02:6F:0C:B7`), para que
  Android abra los links `/a/` en la app sin preguntar.
- **Vatio**: la llave publicable del workspace tiene que permitir el origen `android-app://com.holachamba.app`.
