# Reel de lanzamiento

El overlay del reel de lanzamiento de Hola Chamba (noviembre de 2026): una página de 1080x1920 con los subtítulos y
la demo de WhatsApp, que va encima del video de Iván caminando. `reel.html` explica en su comentario cómo está armada.
La conversación de la demo es real y está anonimizada.

Abrir `reel.html` en el navegador lo reproduce en loop (espacio pausa, G muestra las zonas seguras).

## Sacar el video

Necesita ffmpeg y el Chromium de Playwright (`npx playwright install chromium`).

```sh
cd brand/reel
npm install --no-save playwright-core
node render.mjs reel.html /tmp/cuadros 30            # un PNG con alfa por cuadro
./compose.sh video.mp4 /tmp/cuadros out/holachamba-reel.mp4        # el overlay encima del video, con su audio
```

- `node render.mjs reel.html /tmp/prueba 30 2.5 12` saca solo esos instantes, para revisar, y `testcomp.sh` los pone
  sobre el cuadro del video en ese instante.
- `compose-panel.sh` arma la versión con panel claro, en la que el video sube.
- `encode.sh` exporta solo el overlay: ProRes y HEVC con alfa, pantalla verde y una vista previa sobre el fondo que
  saca `backdrop.mjs`.
- `transcribe.py` (faster-whisper) da los tiempos de cada palabra, de los que salen los subtítulos.

Los videos van en `out/`, que git ignora: pesan cientos de MB.
