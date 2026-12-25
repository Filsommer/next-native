#!/bin/bash
# The Kotlin SVG engine on an adb device or emulator, the twin of ios/Tests/SVG/run.sh: the runtime and
# android/tests/svg/SvgTests.kt are compiled against android.jar and dexed (no APK), run with app_process (android.graphics
# without an app), and draw ios/Tests/SVG/cases/*.svg into PNGs; with --chrome they are compared with headless Chrome's
# pictures (ios/Tests/SVG/chrome.mjs and compare.py, shared with iOS). With a libnn.so (`--lib`, default: the newest one
# in ~/.next-native/cache/android built with this runtime's measure upcall), also the svg layout checks (Yoga).
# Usage: android/tests/svg.sh [--chrome | --checks | --text-font] [--lib <libnn.so>] [-s <serial>]
# --checks skips file renders. --text-font compares 13-text alone with the emulator's Roboto in Chrome.
#   NN_SVG_TEST_OUT  output directory      NN_DEVICE_LOCK  a lock directory taken (mkdir) only while the device is used
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
pkg="$(cd "$here/../.." && pwd)"
chrome=0
checks=""
serial=()
lib=""
while [ $# -gt 0 ]; do
  case "$1" in
    --chrome|--checks|--text-font)
      if [ "$chrome" = 1 ] || [ -n "$checks" ]; then echo "select one SVG test mode" >&2; exit 2; fi
      if [ "$1" = --chrome ]; then chrome=1; else checks="$1"; fi
      shift ;;
    -s) serial=(-s "$2"); shift 2 ;;
    --lib) lib="$2"; shift 2 ;;
    *) echo "usage: $0 [--chrome | --checks | --text-font] [--lib <libnn.so>] [-s <serial>]" >&2; exit 2 ;;
  esac
done
out="${NN_SVG_TEST_OUT:-${TMPDIR:-/tmp}/next-native-svg-tests}/android"
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
adb=("$sdk/platform-tools/adb" ${serial[@]+"${serial[@]}"})
bt="$(ls -d "$sdk"/build-tools/* | sort -V | tail -1)"
android_jar="$(ls "$sdk"/platforms/android-*/android.jar | sort -V | tail -1)"
kotlinc="${KOTLINC:-$(command -v kotlinc || echo "/Applications/Android Studio.app/Contents/plugins/Kotlin/kotlinc/bin/kotlinc")}"
stdlib="$(cd "$(dirname "$kotlinc")/../lib" && pwd)/kotlin-stdlib.jar"
mkdir -p "$out"

# runtime + harness → one dex, cached by the sources' hash
sources="$(find "$pkg/android/runtime/kotlin" "$here/svg" -name '*.kt' | LC_ALL=C sort)"
hash="$( (for f in $sources; do shasum "$f"; done) | shasum | cut -c1-12)"
dex="$out/svg-$hash.dex"
if [ ! -f "$dex" ]; then
  echo "kotlinc: $(echo "$sources" | wc -l | tr -d ' ') files"
  rm -rf "$out/build" && mkdir -p "$out/build"
  # shellcheck disable=SC2086
  "$kotlinc" -J-Xmx2g $sources -cp "$android_jar:$stdlib" -d "$out/build/svg.jar" -jvm-target 11 -no-reflect -no-jdk -nowarn 2>&1 | grep -E 'error' && exit 1
  "$bt/d8" --release --min-api 29 --lib "$android_jar" --output "$out/build" "$out/build/svg.jar" "$stdlib" 2>&1 | grep -v '^Warning' || true
  mv "$out/build/classes.dex" "$dex"
fi

if [ -z "$lib" ]; then
  for f in $(ls -t "${NN_HOME:-$HOME/.next-native}"/cache/android/libnn-*-arm64-v8a.so 2>/dev/null); do
    if strings "$f" | grep '(IFZF)J' >/dev/null; then lib="$f"; break; fi
  done
fi
cxx="$(ls "$sdk"/ndk/*/toolchains/llvm/prebuilt/*/sysroot/usr/lib/aarch64-linux-android/libc++_shared.so 2>/dev/null | sort -V | tail -1)"
dev=/data/local/tmp/nn-svg-tests
lock="${NN_DEVICE_LOCK:-}"
if [ -n "$lock" ]; then
  until mkdir "$lock" 2>/dev/null; do sleep 0.2; done
  echo "svg.sh $$" > "$lock/owner"
  trap 'rm -rf "$lock"' EXIT
fi
"${adb[@]}" shell "rm -rf $dev && mkdir -p $dev/cases $dev/out $dev/lib"
"${adb[@]}" push -q "$dex" "$dev/svg.dex"
"${adb[@]}" push -q "$pkg/ios/Tests/SVG/cases/." "$dev/cases/"
layout=""
if [ -n "$lib" ] && [ -n "$cxx" ]; then
  "${adb[@]}" push -q "$lib" "$dev/lib/libnn.so"
  "${adb[@]}" push -q "$cxx" "$dev/lib/libc++_shared.so"
  layout=--layout
else
  echo "no libnn.so: the layout checks are skipped (build the app once, or pass --lib)"
fi
status=0
"${adb[@]}" shell "LD_LIBRARY_PATH=$dev/lib CLASSPATH=$dev/svg.dex app_process -Djava.library.path=$dev/lib /system/bin dev.nextnative.tests.SvgTestsKt $dev/cases $dev/out 2 $layout $checks" || status=1
if [ "$checks" = --text-font ]; then
  # Keep the control separate from the unmodified --chrome fixtures and captures.
  out="$out/text-font"
  mkdir -p "$out/cases"
  "${adb[@]}" pull -q /system/fonts/Roboto-Regular.ttf "$out/Roboto-Regular.ttf" || status=1
fi
rm -rf "$out/native" && mkdir -p "$out/native"
"${adb[@]}" pull -q "$dev/out/." "$out/native/"
"${adb[@]}" shell "rm -rf $dev"
if [ -n "$lock" ]; then rm -rf "$lock"; trap - EXIT; fi
if [ "$checks" = --text-font ]; then
  [ "$status" = 0 ] || exit "$status"
  ref="$pkg/ios/Tests/SVG"
  python3 - "$ref/cases/13-text.svg" "$out" <<'PY'
import base64, pathlib, sys
source, out = map(pathlib.Path, sys.argv[1:])
font = base64.b64encode((out / 'Roboto-Regular.ttf').read_bytes()).decode()
face = '<style>@font-face{font-family:Probe; font-weight:100 900;src:url(data:font/ttf;base64,' + font + ')}</style>'
svg = source.read_text()
assert 'font-family="Helvetica"' in svg
svg = svg.replace('font-family="Helvetica"', 'font-family="Probe"')
(out / 'cases/13-text.svg').write_text(svg.replace('>', '>' + face, 1))
PY
  node "$ref/chrome.mjs" "$out/cases" "$out/chrome" 2 "${NN_SVG_CHROME_PORT:-4061}"
  python3 "$ref/compare.py" "$out/native" "$out/chrome" "$out/diff" || status=1
elif [ "$chrome" = 1 ]; then
  [ -d "$out/../chrome" ] || node "$pkg/ios/Tests/SVG/chrome.mjs" "$pkg/ios/Tests/SVG/cases" "$out/../chrome" 2
  python3 "$pkg/ios/Tests/SVG/compare.py" "$out/native" "$out/../chrome" "$out/diff" || status=1
fi
exit "$status"
