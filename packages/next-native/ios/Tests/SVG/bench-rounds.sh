#!/bin/bash
# Alternating rounds of bench-icons.swift: this checkout's runtime and another commit's (`--at <rev>`, default a572c24,
# before the svg engine), built once each by bench-icons.sh, then spawned in turn on one simulator.
# Usage: ios/Tests/SVG/bench-rounds.sh [--at <rev>] [rounds] [simulator udid]   (NN_SVG_TEST_OUT: output directory)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
rev=a572c24
if [ "${1:-}" = "--at" ]; then rev="$2"; shift 2; fi
rounds="${1:-5}"
udid="${2:-$(xcrun simctl list devices booted | grep -Eo '[0-9A-F-]{36}' | head -1)}"
out="${NN_SVG_TEST_OUT:-${TMPDIR:-/tmp}/next-native-svg-tests}"
"$here/bench-icons.sh" --at "$rev" "$udid" > /dev/null
"$here/bench-icons.sh" "$udid" > /dev/null
for r in $(seq 1 "$rounds"); do
  for tag in "$rev" current; do
    echo "== round $r: $tag"
    xcrun simctl spawn "$udid" "$out/bench-icons-$tag"
  done
done
