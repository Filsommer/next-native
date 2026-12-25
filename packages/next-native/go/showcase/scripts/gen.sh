#!/bin/bash
# gen.sh [out dir]: 20 vertical 1080x1920 h264 clips (6-10 s) from ffmpeg's own sources, no downloads.
D=$(cd "$(dirname "$0")" && pwd); O=${1:-$HOME/.cache/next-native/long-lists/app/public/reels}; cd "$O" || exit 1
F=/System/Library/Fonts/Supplemental/Arial\ Bold.ttf; [ -f "$F" ] || F=/System/Library/Fonts/Helvetica.ttc
S=1080x1920
LB=$(mktemp -d); python3 "$D/labels/labels.py" $LB || exit 1 # PIL (user site-packages)
src=(
 "testsrc2=s=$S:r=30"
 "mandelbrot=s=540x960:r=30,scale=$S"
 "life=s=270x480:r=15:mold=10:ratio=0.3:life_color=#ff2d55:death_color=#1a0010,scale=$S:flags=neighbor,fps=30"
 "gradients=s=$S:r=30:c0=#ff512f:c1=#dd2476:c2=#1fa2ff:speed=0.02"
 "cellauto=s=270x480:r=30:rule=110,scale=$S:flags=neighbor,negate,colorchannelmixer=.3:.4:.3:0:0:.9:.1:0:.2:.3:1"
 "smptehdbars=s=$S:r=30"
 "gradients=s=$S:r=30:c0=#00c9ff:c1=#92fe9d:speed=0.03:type=radial"
 "rgbtestsrc=s=$S:r=30,hue=H=2*PI*t/6"
 "mandelbrot=s=540x960:r=30:start_scale=1.5:end_scale=0.01:end_pts=300,scale=$S,hue=h=200"
 "gradients=s=$S:r=30:c0=#f7971e:c1=#ffd200:c2=#ff3d00:speed=0.04:type=circular"
 "life=s=180x320:r=10:mold=5:life_color=#00ffcc:death_color=#001a33,scale=$S:flags=neighbor,fps=30"
 "testsrc=s=$S:r=30,hue=s=0.5"
 "gradients=s=$S:r=30:c0=#8e2de2:c1=#4a00e0:c2=#f000ff:speed=0.02:type=spiral"
 "pal100bars=s=$S:r=30,hue=H=PI*t/4"
 "gradients=s=$S:r=30:c0=#11998e:c1=#38ef7d:speed=0.05"
 "mandelbrot=s=540x960:r=30:inner=period,scale=$S,hue=h=90"
 "cellauto=s=360x640:r=30:rule=30,scale=$S:flags=neighbor,colorchannelmixer=1:0:0:0:.2:.5:0:0:.6:.1:.9"
 "gradients=s=$S:r=30:c0=#fc466b:c1=#3f5efb:speed=0.03:type=radial"
 "yuvtestsrc=s=$S:r=30,hue=H=2*PI*t/8"
 "gradients=s=$S:r=30:c0=#000000:c1=#e74c3c:c2=#f1c40f:speed=0.06:type=circular"
)
for i in $(seq 0 19); do
  n=$((i+1)); d=$((6 + i % 5)); out=$(printf "r%02d.mp4" $n)
  hue=$((i*18))
  # a bouncing ball and the clip's number + a running clock, so motion is visible on every clip
  vf="${src[$i]},format=yuv420p,drawbox=x='540+380*sin(2*PI*t/$d*2)-60':y='960+700*cos(2*PI*t/$d)-60':w=120:h=120:color=white@0.85:t=fill"
  ffmpeg -hide_banner -loglevel error -y -f lavfi -i "$vf" -i $LB/$(printf "l%02d.png" $n) -filter_complex "[0][1]overlay" -t $d -c:v libx264 -profile:v high -preset medium -b:v 1800k -maxrate 2500k -bufsize 4000k -g 30 -movflags +faststart -an $out || echo "FAIL $n"
  ffmpeg -hide_banner -loglevel error -y -ss 0 -i $out -frames:v 1 -vf scale=540:960 -q:v 6 $(printf "r%02d.jpg" $n)
done
ls -la $O | head -50; du -sh $O
