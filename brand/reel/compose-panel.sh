#!/bin/zsh
# compose-panel.sh <video SDR> <cuadros del overlay> <salida.mp4>: la versión con panel claro (out/v2-panel)
# El video sube 425 px con la misma curva que SPLIT en reel.html; encima va el overlay (panel, demo y subtítulos).
set -e
V=$1; F=$2; O=$3
SHIFT="-425*(st(0,clip((t-2.0)/0.55,0,1));ld(0)*ld(0)*(3-2*ld(0)))"
ffmpeg -loglevel error -y -f lavfi -i "color=c=0xf2f5f1:s=1080x1920:r=30" -i $V -framerate 30 -i $F/f%05d.png \
  -filter_complex "[0]format=rgb24[bg];[1:v]scale=in_color_matrix=bt709:in_range=tv,format=rgb24[vid];[bg][vid]overlay=x=0:y='$SHIFT':eval=frame:format=rgb:shortest=1[b];[b][2]overlay=format=rgb:shortest=1,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[v]" \
  -map "[v]" -map 1:a -c:v libx264 -crf 22 -preset slow -profile:v high -r 30 -colorspace bt709 -color_primaries bt709 -color_trc bt709 -c:a copy -movflags +faststart $O
ls -la $O
