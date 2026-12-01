#!/bin/zsh
# compose.sh <video SDR> <cuadros del overlay> <salida.mp4> [crf]: el overlay (demo y subtítulos) encima del video, con su audio
set -e
V=$1; F=$2; O=$3; CRF=${4:-16}
ffmpeg -loglevel error -y -i $V -framerate 30 -i $F/f%05d.png \
  -filter_complex "[0:v]scale=in_color_matrix=bt709:in_range=tv,format=rgb24[vid];[vid][1]overlay=format=rgb:shortest=1,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[v]" \
  -map "[v]" -map 0:a -c:v libx264 -crf $CRF -preset slow -profile:v high -r 30 -colorspace bt709 -color_primaries bt709 -color_trc bt709 -c:a copy -movflags +faststart $O
ls -la $O
