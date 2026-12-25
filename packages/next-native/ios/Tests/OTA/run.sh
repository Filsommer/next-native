#!/bin/bash
# OTA by deployment on macOS (SPEC §15): NNDeploymentPolicy against the shared vectors
# (src/compiler/test-fixtures/ota/vectors.json and updates-vectors.json, Kotlin's twin when Android adopts deployments), manifest validation, and
# the store's blob lookup and eviction (App/NNDeploymentStore.swift and App/NNManifest.swift, Foundation only), and its
# prepare on a full disk (disk/main.swift, the twin of android/tests/kotlin/OTADiskTests.kt), and the error page's
# server hints (Model/NNServerHints.swift; twin android/tests/kotlin/ServerHintsTests.kt).
# Usage: ios/Tests/OTA/run.sh            (NN_OTA_TEST_OUT overrides the output directory)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
rt="$here/../../Runtime"
out="${NN_OTA_TEST_OUT:-${TMPDIR:-/tmp}/next-native-ota-tests}"
mkdir -p "$out"
sources=("$rt/App/NNDeploymentStore.swift" "$rt/App/NNManifest.swift" "$rt/Navigation/NNRouteTable.swift" \
  "$rt/Navigation/NNSegments.swift" "$rt/Navigation/NNTabMatch.swift" "$rt/Navigation/NNRoutePresentation.swift" "$rt/Model/NNNode.swift" "$rt/Model/NNImageSource.swift" "$rt"/Flight/*.swift "$rt/App/NNPayloadFile.swift" "$rt/Model/NNServerHints.swift")
swiftc -O -o "$out/ota-tests" "$here/main.swift" "${sources[@]}"
"$out/ota-tests" "$here/../../../src/compiler/test-fixtures/ota/vectors.json" "$here/../../../src/compiler/test-fixtures/ota/updates-vectors.json"
# the store's prepare on a full disk (disk/main.swift): a write past 128 KB fails part way, as ENOSPC does
swiftc -O -o "$out/ota-disk-tests" "$here/disk/main.swift" "${sources[@]}"
( ulimit -f 128; "$out/ota-disk-tests" )
