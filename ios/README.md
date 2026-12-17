# Chamba para iOS

La app nativa de Hola Chamba en SwiftUI (iOS 16+). Reemplaza a la de Flutter (`app/`) con la misma identidad:
`com.holachamba.app`, "Chamba", equipo Wolf Technology Spa (`37AKWW8NZ2`). La única dependencia es el
[SDK de Vatio para iOS](https://github.com/vatio-ai/ios) (0.5.0, por Swift Package Manager).

Quien es nuevo toca Empezar y habla con Chamba sin escribir nada: `POST /app/empezar` le da una clave propia, sin
número, con el país del teléfono (`Locale.current.region`). Quien ya habla con Chamba por WhatsApp entra con su
búsqueda tocando el link que le manda (`https://holachamba.com/a/<token>`), que abre la app como Universal Link y se
canjea en `POST /app/canjear`; si todavía no tenía la app, la baja y vuelve a tocar el link. La bienvenida no lo
menciona: solo tiene Empezar. Cerrar sesión solo aparece con número: sin él, salir es borrar. Las notificaciones llegan por APNs directo, sin Firebase: el token va a `POST /app/push` como `ios`
(Release) o `ios-sandbox` (Debug).

| Archivo | Qué es |
|---|---|
| `ChambaApp.swift` | La app: bienvenida o chat según la sesión, el Universal Link y la navegación |
| `Estado.swift` | La sesión (Keychain), `/app/yo`, el chat de Vatio y cuándo se renueva su token |
| `Api.swift` | El cliente del backend y lo que devuelve |
| `Push.swift` | APNs: el permiso, el token y qué abre una notificación: el chat cuando Chamba escribió (no suena si ya lo estás mirando), o el historial |
| `Bienvenida.swift`, `Chat.swift`, `Redactor.swift` | Entrar, la conversación y el composer (fotos, cámara, documentos, notas de voz) |
| `Ritmo.swift` | El ritmo de WhatsApp: Chamba lee antes de escribir y cada párrafo de una respuesta llega en su burbuja, de a una |
| `Historial.swift`, `Ficha.swift`, `Busqueda.swift` | Los avisos, la ficha de Chamba y tu búsqueda |
| `Marca.swift`, `Texto.swift` | Los colores de la marca y el texto de Chamba (negritas y links) |
| `Resena.swift` | La reseña del App Store (`requestReview`): tras un 👍 en el historial o al volver a la app entre 30 segundos y 2 horas después de abrir un aviso (los links `holachamba.com/r/…` del historial y del chat), a lo más una vez cada 120 días. iOS decide si la muestra; en TestFlight nunca aparece |

## Compilar y correr

```bash
cd ios
xcodegen generate            # crea Chamba.xcodeproj desde project.yml (brew install xcodegen)
open Chamba.xcodeproj        # ⌘R en un simulador
```

Debug habla con un backend local (`http://localhost:8788`, `npm start` en la raíz); Release, con
`https://chambeando.urcalab.com`. Lo decide el build setting `API_URL`. En Debug se puede apuntar a otro sin recompilar:

```bash
xcrun simctl launch booted com.holachamba.app -ChambaAPI https://chambeando.urcalab.com
```

## Subir a TestFlight

La firma es automática. Sin sesión de Xcode, con la llave de la API de App Store Connect:

```bash
xcodebuild -project Chamba.xcodeproj -scheme Chamba -configuration Release -destination generic/platform=iOS \
  -archivePath build/Chamba.xcarchive archive -allowProvisioningUpdates \
  -authenticationKeyPath AuthKey_XXXX.p8 -authenticationKeyID XXXX -authenticationKeyIssuerID <issuer>
xcodebuild -exportArchive -archivePath build/Chamba.xcarchive -exportPath build -exportOptionsPlist ExportOptions.plist \
  -allowProvisioningUpdates -authenticationKeyPath ... -authenticationKeyID ... -authenticationKeyIssuerID ...
```

`ExportOptions.plist` deja el `.ipa` en `build/` para subirlo con Transporter; con `destination` = `upload` lo sube
directo. Exportar firma con el certificado de distribución que Apple guarda en la nube: la llave de la API necesita el
rol Admin (o Xcode, con una cuenta Admin). Cada subida necesita un `CURRENT_PROJECT_VERSION` nuevo en `project.yml`.

## Lo que necesita afuera de la app

- **El Universal Link**: `https://holachamba.com/.well-known/apple-app-site-association` (JSON, sin extensión) con
  `{"applinks": {"details": [{"appIDs": ["37AKWW8NZ2.com.holachamba.app"], "components": [{"/": "/a/*"}]}]}}`.
- **Vatio**: la llave publicable del workspace `chambeando` tiene que permitir el origen `ios-app://com.holachamba.app`.
