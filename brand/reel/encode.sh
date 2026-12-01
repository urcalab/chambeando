#!/bin/zsh
# encode.sh <frames dir> <backdrop.png> <out dir>
set -e
F=$1; BG=$2; O=$3
mkdir -p $O
# 1. ProRes 4444 con alfa: Premiere, Final Cut, DaVinci, CapCut desktop
ffmpeg -loglevel error -y -framerate 30 -i $F/f%05d.png -c:v prores_ks -profile:v 4444 -pix_fmt yuva444p10le -alpha_bits 16 -vendor apl0 $O/chamba-overlay-alfa.mov
# 2. HEVC con alfa: liviano, para iPhone, CapCut, iMovie y Final Cut
ffmpeg -loglevel error -y -framerate 30 -i $F/f%05d.png -c:v hevc_videotoolbox -alpha_quality 0.9 -b:v 12M -tag:v hvc1 -pix_fmt bgra $O/chamba-overlay-alfa-hevc.mov
# 3. Pantalla verde: cualquier editor con chroma key
ffmpeg -loglevel error -y -f lavfi -i color=c=0x00ff00:s=1080x1920:r=30 -framerate 30 -i $F/f%05d.png -filter_complex "[0][1]overlay=format=auto:shortest=1" -c:v libx264 -crf 14 -preset slow -pix_fmt yuv420p -movflags +faststart $O/chamba-overlay-verde.mp4
# 4. Vista previa sobre el fondo de prueba
ffmpeg -loglevel error -y -loop 1 -framerate 30 -i $BG -framerate 30 -i $F/f%05d.png -filter_complex "[0][1]overlay=format=auto:shortest=1" -c:v libx264 -crf 20 -preset slow -pix_fmt yuv420p -movflags +faststart $O/chamba-overlay-preview.mp4
ls -la $O
