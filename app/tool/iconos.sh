#!/bin/sh
# Copia brand/app-icon.png (1024x1024) a cada ícono de la app, en el tamaño que ya tiene cada archivo.
# Uso, desde la raíz del repositorio: sh app/tool/iconos.sh
set -e
fuente=brand/app-icon.png
for png in app/ios/Runner/Assets.xcassets/AppIcon.appiconset/*.png app/android/app/src/main/res/mipmap-*/ic_launcher.png; do
  lado=$(sips -g pixelWidth "$png" | awk '/pixelWidth/ { print $2 }')
  sips -s format png -z "$lado" "$lado" "$fuente" --out "$png" > /dev/null
done
echo "Íconos actualizados desde $fuente"
