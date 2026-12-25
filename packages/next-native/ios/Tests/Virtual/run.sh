#!/bin/bash
# Compiles the Foundation-only part of the virtual lists (NNHeightIndex) with this harness for macOS and runs it.
set -euo pipefail
HERE="$(realpath "$(dirname "$0")")"
OUT="${TMPDIR:-/tmp}/nn-virtual-tests"
xcrun swiftc -O -swift-version 5 "$HERE/../../Runtime/DOM/Virtual/NNHeightIndex.swift" "$HERE/main.swift" -o "$OUT"
"$OUT"
