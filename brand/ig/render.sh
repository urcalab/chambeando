#!/bin/sh
# Saca los PNG de un carrusel (1080x1350), uno por lámina: ./render.sh como-funciona deja como-funciona/01.png, 02.png…
# Necesita Google Chrome.
set -e
cd "$(dirname "$0")"
nombre="${1:-como-funciona}"
chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
total=$(grep -c '<section class="slide' "$nombre.html")
mkdir -p "$nombre"
for i in $(seq 1 "$total"); do
  "$chrome" --headless=new --hide-scrollbars --user-data-dir="$(mktemp -d)" --window-size=1080,1350 \
    --virtual-time-budget=8000 --screenshot="$PWD/$nombre/$(printf %02d "$i").png" "file://$PWD/$nombre.html#$i" 2>/dev/null
done
echo "$total láminas en $nombre/"
