#!/bin/bash
# Flight parser conformance on macOS: expected outputs from docs/research/flight-parser-reference.ts (Node), the Swift
# parser built with -O, every capture of each capture set plus fixtures/ compared exactly; NNPayloadFile (bundled
# compressed payloads) is checked too, and NNPropsJSON (Runtime/JS, compiled in) against JSONSerialization for the props of
# every user client component. Capture sets:
#   docs/research/spikes/flight/captures   Next 16.3.8 (seed-data payloads)
#   captures/next-16.4                     Next 16.4.0 (transport-tree payloads, outlined I-row strings)
#   captures/next-16.4-cache               Next 16.4.0 with cacheComponents + partialPrefetching: static shells, marker
#                                          bytes, route-tree / segment / runtime prefetches (capture-cache-components.mjs)
#   captures/next-16.4.3                   Next 16.4.3: capture-app/ (the 16.4 set's page kinds) by capture-basic.mjs
#   captures/next-16.4.3-cache             Next 16.4.3: the demo by capture-cache-components.mjs
#   captures/next-16.5, next-16.5-cache    Next 16.5.0: the same two: stage-length
#                                          arrays in `a`, renumbered route tree hints, no `_full` segment without CC
# Usage: ios/Tests/Flight/run.sh [--bench]      (NN_FLIGHT_TEST_OUT overrides the output directory)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../../../.." && pwd)"
out="${NN_FLIGHT_TEST_OUT:-${TMPDIR:-/tmp}/next-native-flight-tests}"
mkdir -p "$out"

swiftc -O -o "$out/flight-tests" "$here/main.swift" "$here/../../Runtime/Model/NNNode.swift" "$here"/../../Runtime/Flight/*.swift \
  "$here/../../Runtime/App/NNPayloadFile.swift" "$here/../../Runtime/JS/NNPropsJSON.swift" "$here/../../Runtime/Model/NNImageSource.swift" "$here/../../Runtime/Model/NNHTMLFragment.swift" \
  "$here/../../Runtime/JS/Web/NNShareFiles.swift" "$here/../../Runtime/Forms/NNServerReference.swift"
# A compressed payload as the compiler bundles it (smaller blocks, so reads span several).
compression_tool -encode -A lzfse -b 4k -i "$here/fixtures/list.rsc" -o "$out/list.rscz"
# The same in zlib blocks (compiler bundle.ts zlibBlocks: Android's .rscz, both platforms' web/islands.pack).
node --no-warnings --experimental-strip-types --input-type=module -e "import fs from 'node:fs'; import { zlibBlocks } from '$here/../../../src/compiler/bundle.ts';
fs.writeFileSync('$out/list-zlib.rscz', zlibBlocks(fs.readFileSync('$here/fixtures/list.rsc'), 4096));"
# NEXT-16.4-ONLY: the captures/next-16.4* sets here and their folders (main.swift's `["next-16.4", "next-16.4.3"]` check moves to next-16.5)
for captures in "$root/docs/research/spikes/flight/captures" "$here/captures/next-16.4" "$here/captures/next-16.4-cache" \
  "$here/captures/next-16.4.3" "$here/captures/next-16.4.3-cache" "$here/captures/next-16.5" "$here/captures/next-16.5-cache"; do
  set_out="$out/$(basename "$(dirname "$captures")")-$(basename "$captures")"
  rm -rf "$set_out"
  mkdir -p "$set_out"
  echo "== ${captures#"$root/"}"
  node --no-warnings --experimental-strip-types "$here/make-reference.ts" "$captures" "$here/fixtures" "$set_out"
  "$out/flight-tests" "$captures" "$set_out" "$@"
done
