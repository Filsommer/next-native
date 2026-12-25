#!/bin/bash
# The SVG engine in a booted iOS simulator: draws ios/Tests/SVG/cases/*.svg into PNGs (main.swift, built like
# ../DOM/run.sh) and, with --chrome, compares them with headless Chrome's (chrome.mjs, compare.py).
# Usage: ios/Tests/SVG/run.sh [--chrome] [simulator udid]   (NN_SVG_TEST_OUT: output directory)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
ios="$here/../.."
yoga="$ios/Vendor/yoga"
chrome=0
if [ "${1:-}" = "--chrome" ]; then chrome=1; shift; fi
out="${NN_SVG_TEST_OUT:-${TMPDIR:-/tmp}/next-native-svg-tests}"
udid="${1:-$(xcrun simctl list devices booted | grep -Eo '[0-9A-F-]{36}' | head -1)}"
[ -n "$udid" ] || { echo "no booted simulator (boot one, or pass its udid)" >&2; exit 2; }
target=arm64-apple-ios17.0-simulator
sdk="$(xcrun --sdk iphonesimulator --show-sdk-path)"
mkdir -p "$out/native"

yhash=$( (cd "$yoga" && find yoga -type f | sort | xargs shasum) | shasum | cut -c1-16)
ylib="$out/yoga-$yhash.a"
if [ ! -f "$ylib" ]; then
  rm -rf "$out/yoga-obj" && mkdir -p "$out/yoga-obj"
  export yoga out target sdk
  (cd "$yoga" && find yoga -name '*.cpp') | xargs -P "$(sysctl -n hw.ncpu)" -n 1 sh -c \
    'xcrun --sdk iphonesimulator clang++ -target $target -isysroot "$sdk" -std=c++20 -O2 -fno-rtti -fexceptions -fvisibility=hidden -DNDEBUG -I"$yoga" -c "$yoga/$0" -o "$out/yoga-obj/$(echo "$0" | tr / _).o"'
  xcrun libtool -static -o "$ylib.tmp" "$out/yoga-obj"/*.o 2>/dev/null && mv "$ylib.tmp" "$ylib"
fi
sources=()
while IFS= read -r f; do sources+=("$f"); done < <(find "$ios/Runtime" -name '*.swift' ! -path '*/App/main.swift' | sort)
printf '%s\n' 'let nnGeneratedModules: [NNModule.Type] = []' 'let nnGeneratedOverrides: [String: NNOverrideFactory] = [:]' > "$out/NNGenerated.swift"
xcrun --sdk iphonesimulator swiftc -target $target -sdk "$sdk" -swift-version 5 -module-name NNSVGTests -O \
  -j"$(sysctl -n hw.ncpu)" -I "$yoga" -Xcc "-I$yoga" "$ylib" -lc++ \
  "${sources[@]}" "$out/NNGenerated.swift" "$here/main.swift" -o "$out/svg-tests" 2>&1 | grep -E "error" || true
xcrun simctl spawn "$udid" "$out/svg-tests" "$here/cases" "$out/native" 2
if [ "$chrome" = 1 ]; then
  node "$here/chrome.mjs" "$here/cases" "$out/chrome" 2
  python3 "$here/compare.py" "$out/native" "$out/chrome" "$out/diff"
fi
