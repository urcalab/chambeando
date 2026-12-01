#!/bin/zsh
# testcomp.sh <video SDR> <dir con t*.png> <salida>: compone cada cuadro de prueba sobre el cuadro del video en ese instante
set -e
V=$1; D=$2; O=$3; mkdir -p $O
for f in $D/t*.png; do
  t=${${f:t:r}#t}
  ffmpeg -loglevel error -y -ss $t -i $V -i $f -filter_complex "[0:v]scale=in_color_matrix=bt709:in_range=tv,format=rgb24[vid];[vid][1]overlay=format=rgb,scale=360:-1" -frames:v 1 $O/c$t.png
done
