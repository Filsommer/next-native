#!/bin/bash
# Compiles the pure style runtime (ios/Runtime/Style, plus the inline popup placement, and Flight's JSON reader, which
# reads the style table) with this harness for macOS and runs the conformance checks.
# Usage: run.sh [nn-bundle-dir]   (with a bundle dir, also loads its WOFF2 fonts through CoreText)
set -euo pipefail
HERE="$(realpath "$(dirname "$0")")"
OUT="${TMPDIR:-/tmp}/nn-style-tests"
xcrun swiftc -O -swift-version 5 "$HERE/../../Runtime/Style/"*.swift "$HERE/../../Runtime/Presentation/NNAnchoredPlacement.swift" \
  "$HERE/../../Runtime/Flight/"*.swift "$HERE/../../Runtime/Model/NNNode.swift" "$HERE/"*.swift -o "$OUT"
"$OUT" "$HERE/fixtures" "$@"
