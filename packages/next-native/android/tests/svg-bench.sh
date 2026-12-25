#!/bin/bash
# android/tests/svg/IconBench.kt against a runtime, on an adb device or emulator with app_process (the twin of
# ios/Tests/SVG/bench-icons.sh): this checkout's runtime, or another commit's (`--at <rev>`, extracted with git archive).
# `--lib`: the libnn.so (Yoga + the measure upcall) built from the same commit, e.g. one in ~/.next-native/cache/android
# (`strings` shows its measure signature: (IFZ)J before the svg engine, (IFZF)J after); libc++_shared.so comes from the NDK.
# Usage: android/tests/svg-bench.sh --lib <libnn.so> [--at <rev>] [-s <serial>]   (NN_SVG_TEST_OUT: output directory)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
pkg="$(cd "$here/../.." && pwd)"
rev=""; lib=""; serial=()
while [ $# -gt 0 ]; do
  case "$1" in
    --at) rev="$2"; shift 2 ;;
    --lib) lib="$2"; shift 2 ;;
    -s) serial=(-s "$2"); shift 2 ;;
    *) echo "usage: $0 --lib <libnn.so> [--at <rev>] [-s <serial>]" >&2; exit 2 ;;
  esac
done
[ -f "$lib" ] || { echo "--lib <libnn.so> needed" >&2; exit 2; }
out="${NN_SVG_TEST_OUT:-${TMPDIR:-/tmp}/next-native-svg-tests}/android-bench"
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
adb=("$sdk/platform-tools/adb" ${serial[@]+"${serial[@]}"})
bt="$(ls -d "$sdk"/build-tools/* | sort -V | tail -1)"
android_jar="$(ls "$sdk"/platforms/android-*/android.jar | sort -V | tail -1)"
cxx="$(ls "$sdk"/ndk/*/toolchains/llvm/prebuilt/*/sysroot/usr/lib/aarch64-linux-android/libc++_shared.so | sort -V | tail -1)"
kotlinc="${KOTLINC:-$(command -v kotlinc || echo "/Applications/Android Studio.app/Contents/plugins/Kotlin/kotlinc/bin/kotlinc")}"
stdlib="$(cd "$(dirname "$kotlinc")/../lib" && pwd)/kotlin-stdlib.jar"
runtime="$pkg/android/runtime/kotlin"
tag=current
mkdir -p "$out"
if [ -n "$rev" ]; then
  tag="$rev"
  rm -rf "$out/at-$tag" && mkdir -p "$out/at-$tag"
  (cd "$pkg" && git archive "$rev" -- android/runtime/kotlin | tar -x -C "$out/at-$tag")
  runtime="$out/at-$tag/android/runtime/kotlin"
fi
dex="$out/bench-$tag.dex"
rm -rf "$out/build-$tag" && mkdir -p "$out/build-$tag"
# shellcheck disable=SC2046
"$kotlinc" -J-Xmx2g $(find "$runtime" -name '*.kt') "$here/svg/IconBench.kt" -cp "$android_jar:$stdlib" -d "$out/build-$tag/bench.jar" \
  -jvm-target 11 -no-reflect -no-jdk -nowarn 2>&1 | grep -E 'error' && exit 1
"$bt/d8" --release --min-api 29 --lib "$android_jar" --output "$out/build-$tag" "$out/build-$tag/bench.jar" "$stdlib" 2>&1 | grep -v '^Warning' || true
mv "$out/build-$tag/classes.dex" "$dex"
dev=/data/local/tmp/nn-svg-bench
"${adb[@]}" shell "rm -rf $dev && mkdir -p $dev/lib"
"${adb[@]}" push -q "$dex" "$dev/bench.dex"
"${adb[@]}" push -q "$lib" "$dev/lib/libnn.so"
"${adb[@]}" push -q "$cxx" "$dev/lib/libc++_shared.so"
echo "runtime: $tag"
"${adb[@]}" shell "LD_LIBRARY_PATH=$dev/lib CLASSPATH=$dev/bench.dex app_process -Djava.library.path=$dev/lib /system/bin dev.nextnative.tests.bench.IconBenchKt"
"${adb[@]}" shell "rm -rf $dev"
