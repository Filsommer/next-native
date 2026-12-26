#!/bin/bash
# Route table matching on macOS (NNRouteTable, Foundation only) against ios/Tests/Routing/routing.json, and the
# route segments a navigation swaps (NNSegments: divergence, router state trees, boundaries in payload trees), and Next's
# client cache rules (NNClientCache) and its back/forward cache of pages (NNBackForwardCache), and Go's showcase
# source links (Dev/NNGoSource).
# Usage: ios/Tests/Routing/run.sh            (NN_ROUTING_TEST_OUT overrides the output directory)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="${NN_ROUTING_TEST_OUT:-${TMPDIR:-/tmp}/next-native-routing-tests}"
mkdir -p "$out"
swiftc -D DEBUG -O -o "$out/routing-tests" "$here/main.swift" "$here/../../Runtime/Navigation/NNRouteTable.swift" \
  "$here/../../Runtime/Navigation/NNSegments.swift" "$here/../../Runtime/Navigation/NNTabMatch.swift" "$here/../../Runtime/Navigation/NNLinkRules.swift" "$here/../../Runtime/Navigation/NNRoutePresentation.swift" "$here/../../Runtime/Navigation/NNClientCache.swift" "$here/../../Runtime/Navigation/NNBackForwardCache.swift" "$here/../../Runtime/Model/NNNode.swift" "$here"/../../Runtime/Flight/*.swift \
  "$here/../../Runtime/App/NNLaunchCache.swift" "$here/../../Runtime/JS/Web/NNScriptCookies.swift" "$here/../../Runtime/App/NNPayloadFile.swift" "$here/../../Runtime/Dev/NNGoSource.swift" "$here/../../Runtime/Dev/NNDevWait.swift"
"$out/routing-tests" "$here/routing.json" "$here/tab-match.json" "$here/route-presentations.json" "$here/universal-links.json" "$here/go-showcase-sources.json"
