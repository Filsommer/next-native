#!/bin/bash
# Builds the Swift golden-dump writer (main.swift + Runtime/{Model,Flight,Style}, -O, macOS) and runs it; the arguments
# pass through (see main.swift). Called by android/tests/golden.sh, which compares its output with the Kotlin port's.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
bin="${TMPDIR:-/tmp}/next-native-golden-dump"
xcrun swiftc -O -swift-version 5 -o "$bin" "$here/main.swift" "$here/../../Runtime/Model/NNNode.swift" "$here"/../../Runtime/Flight/*.swift \
  "$here"/../../Runtime/Style/*.swift
"$bin" "$@"
