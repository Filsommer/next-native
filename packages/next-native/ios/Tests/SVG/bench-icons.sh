#!/bin/bash
# bench-icons.swift against a runtime: this checkout's, or another commit's (`--at <rev>`, extracted with git archive).
# Usage: ios/Tests/SVG/bench-icons.sh [--at <rev>] [simulator udid]   (NN_SVG_TEST_OUT: output directory; NN_BENCH: another
# benchmark file with top-level code, e.g.)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
ios="$(cd "$here/../.." && pwd)"
out="${NN_SVG_TEST_OUT:-${TMPDIR:-/tmp}/next-native-svg-tests}"
runtime="$ios/Runtime"
tag=current
if [ "${1:-}" = "--at" ]; then
  tag="$2"; shift 2
  rm -rf "$out/at-$tag" && mkdir -p "$out/at-$tag"
  (cd "$ios" && git archive "$tag" -- Runtime | tar -x -C "$out/at-$tag")
  runtime="$out/at-$tag/Runtime"
fi
udid="${1:-$(xcrun simctl list devices booted | grep -Eo '[0-9A-F-]{36}' | head -1)}"
yoga="$ios/Vendor/yoga"
target=arm64-apple-ios17.0-simulator
sdk="$(xcrun --sdk iphonesimulator --show-sdk-path)"
mkdir -p "$out"
yhash=$( (cd "$yoga" && find yoga -type f | sort | xargs shasum) | shasum | cut -c1-16)
ylib="$out/yoga-$yhash.a"
[ -f "$ylib" ] || { echo "build the Yoga library first: run.sh" >&2; exit 2; }
sources=()
while IFS= read -r f; do sources+=("$f"); done < <(find "$runtime" -name '*.swift' ! -path '*/App/main.swift' | sort)
mkdir -p "$out/bench" && cp "${NN_BENCH:-$here/bench-icons.swift}" "$out/bench/main.swift" # top-level code: main.swift
printf '%s\n' 'let nnGeneratedModules: [NNModule.Type] = []' 'let nnGeneratedOverrides: [String: NNOverrideFactory] = [:]' > "$out/NNGenerated.swift"
xcrun --sdk iphonesimulator swiftc -target $target -sdk "$sdk" -swift-version 5 -module-name NNBench -O \
  -j"$(sysctl -n hw.ncpu)" -I "$yoga" -Xcc "-I$yoga" "$ylib" -lc++ \
  "${sources[@]}" "$out/NNGenerated.swift" "$out/bench/main.swift" -o "$out/bench-icons-$tag" 2>&1 | grep -E "error" || true
echo "runtime: $tag"
xcrun simctl spawn "$udid" "$out/bench-icons-$tag"
