#!/bin/sh
# Trae de 1Password (vault Urcalab, "Android Keystore - urcalab") la llave de subida que comparten las apps de Urcalab
# en Google Play, y escribe android/key.properties y android/urcalab-upload.jks, los dos fuera de git
# (android/.gitignore). Uso, desde la raíz del repositorio: sh android/firma.sh
set -e
item="Android Keystore - urcalab"
dir=android
campo() { op item get "$item" --vault Urcalab --fields "label=$1" --reveal; }
op read --force "op://Urcalab/$item/urcalab-upload.jks" --out-file "$dir/urcalab-upload.jks" > /dev/null
umask 077
cat > "$dir/key.properties" <<EOP
storeFile=urcalab-upload.jks
storePassword=$(campo storePassword)
keyAlias=$(campo keyAlias)
keyPassword=$(campo keyPassword)
EOP
chmod 600 "$dir/key.properties" "$dir/urcalab-upload.jks"
echo "Llave de subida lista en $dir (fuera de git)"
