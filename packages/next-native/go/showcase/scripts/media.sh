#!/bin/bash
# media.sh: the Reels clips (public/reels, gitignored): 20 vertical h264 clips made by ffmpeg from its own test sources,
# no downloads (next-native's packages/next-native/go/showcase/scripts/gen.sh; needs ffmpeg and Python's PIL for the labels).
D=$(cd "$(dirname "$0")/.." && pwd); O=$D/public/reels
[ -f "$O/r20.jpg" ] && { echo "public/reels is there"; exit 0; }
mkdir -p "$O" && bash "$D/scripts/gen.sh" "$O"
