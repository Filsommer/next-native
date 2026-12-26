#!/bin/bash
# JVM harness for the Kotlin core (dev.nextnative.{model,flight,style} and §5 A.1),
# Gradle-free (kotlinc + java), over the same inputs as the Swift harnesses:
#   1. Flight: every capture of the capture sets (lib.sh NN_CAPTURE_SETS) plus ios/Tests/Flight/fixtures against make-reference.ts, whole and
#      fed in 1-, 7- and 64-byte chunks, plus the port-specific checks of ios/Tests/Flight/main.swift;
#   2. Style: the Chrome conformance fixtures, hover/inline/table/virtual-row checks, the /styles-lab fixtures and the
#      `--native-*` decisions (ios/Tests/Style);
#   3. the islands' op-stream reader against the generic JSON parse (OpReaderTests.kt), modal routes (InterceptsTests.kt), route presentations (RoutePresentationTests.kt),
#      CSS transitions and keyframe animations as nn-core samples them (AnimationTests.kt),
#      the route table, error pages in the shared layouts and the prefetch protocol (RoutesTests.kt), OTA by deployment's
#      policy and store over the vectors ios/Tests/OTA runs (OTATests.kt) and its prepare on a full disk (OTADiskTests.kt),
#      the runtime's cookies (CookiesTests.kt), next/image and <img srcset> sources, innerHTML (ImageSourceTests.kt),
#      no idle timeout on the requests a page waits on (IdleTimeoutTests.kt, a 61 s loopback pause in the background);
#      the dev client's bundle download in a heap smaller than the file (DevDownloadTests.kt);
#   4. with --golden: the Swift and Kotlin golden dumps, byte for byte (golden.sh).
# Usage: android/tests/run.sh [--bench] [--golden]     (NN_ANDROID_TEST_OUT: output dir; NN_MEMORY_MIN_FREE: memory guard)
# Needs: JDK 17+, kotlinc (Android Studio's bundled one is found), node ≥ 22 (make-reference.ts); --golden also swiftc.
set -euo pipefail
source "$(cd "$(dirname "$0")" && pwd)/lib.sh"

bench=()
golden=0
for a in "$@"; do
  case "$a" in
    --bench) bench=(--bench) ;;
    --golden) golden=1 ;;
    *) echo "usage: $0 [--bench] [--golden]" >&2; exit 2 ;;
  esac
done

nn_lockstep_check
nn_compile
status=0
# no idle timeout (model/NNIdleTimeout.kt): a loopback body quiet for 61 s, in the background while the rest runs
java -cp "$NN_CP" IdleTimeoutTestsKt > "$out/idle-timeout.log" 2>&1 &
idle_pid=$!
for entry in "${NN_CAPTURE_SETS[@]}"; do
  name="${entry%%:*}"
  captures="${entry#*:}"
  set_out="$out/flight-$name"
  echo "== Flight ${captures#"$repo/"}"
  nn_reference "$captures" "$set_out"
  java -Xss8m -cp "$NN_CP" FlightTests "$captures" "$set_out" "$pkg/ios/Tests/Flight/fixtures" ${bench[@]+"${bench[@]}"} || status=1
done
echo "== Style ${pkg#"$repo/"}/ios/Tests/Style/fixtures"
# The Chrome fixtures are the compiler's conformance files (src/compiler/test-fixtures/styles/conformance); the iOS copy
# adds the style tables and the /styles-lab fixtures. They must not drift apart.
for f in "$pkg"/src/compiler/test-fixtures/styles/conformance/*.json; do
  cmp -s "$f" "$pkg/ios/Tests/Style/fixtures/$(basename "$f")" || { echo "FAIL: $(basename "$f") differs from the compiler's conformance copy"; status=1; }
done
java -Xss8m -cp "$NN_CP" StyleTests "$pkg/ios/Tests/Style/fixtures" || status=1
java -cp "$NN_CP" InkBandTestsKt || status=1
echo "== Op stream reader (js/NNOpReader.kt; NN_OP_COMMITS: a directory of commits from op-reference.mjs)"
java -cp "$NN_CP" OpReaderTestsKt ${NN_OP_COMMITS:+"$NN_OP_COMMITS"/*.json} || status=1
echo "== Modal routes (nav/NNIntercepts.kt) over ios/Tests/Routing/routing.json"
java -cp "$NN_CP" InterceptsTestsKt "$pkg/ios/Tests/Routing/routing.json" || status=1
echo "== Route presentation styles (nav/NNRoutePresentation.kt) over ios/Tests/Routing/route-presentations.json"
java -cp "$NN_CP" RoutePresentationTestsKt "$pkg/ios/Tests/Routing/route-presentations.json" || status=1
echo "== Date and time input values (forms/NNDateValue.kt), the vectors of ios/Tests/DOM's native-inputs block"
java -cp "$NN_CP" DateValueTestsKt || status=1
echo "== Scroll into view and scroll snap positions (dom/NNScrollMath.kt), the vectors of ios/Tests/DOM's scroll-containers block"
java -cp "$NN_CP" ScrollMathTestsKt || status=1
echo "== Layout animations (dom/NNLayoutMath.kt), the vectors of ios/Tests/DOM's motion layout block"
java -cp "$NN_CP" LayoutMathTestsKt || status=1
echo "== Drag (dom/NNDragMath.kt), Motion 12.42.2's values, the vectors of ios/Tests/DOM's motion drag block"
java -cp "$NN_CP" DragMathTestsKt || status=1
echo "== aspect-ratio auto <ratio> (dom/NNAutoRatio.kt), the value logic of ios/Tests/DOM's css-decisions-build aspect-ratio block"
java -cp "$NN_CP" AutoRatioTestsKt || status=1
echo "== Animations and transitions (dom/NNAnimations.kt)"
java -cp "$NN_CP" AnimationTestsKt "$pkg/ios/Tests/Style/fixtures" || status=1
echo "== touch-action values at run time (style/NNTouchPans.kt: invalid = no declaration), the vectors of ios/Tests/DOM's touch-action fix block"
java -cp "$NN_CP" TouchPansTestsKt || status=1
echo "== window.navigation's navigate guard (app/NNNavigateGuard.kt): Chrome's 13 cases of juno-gap-intercept-back/chrome.json, as web.js replays them on the Swift twin"
java -cp "$NN_CP" NavigateGuardTestsKt || status=1
echo "== Carousel clock (model/NNFrameSteps.kt: Embla's 1/60 s steps at 60/90/120/144 Hz), the vectors of ios/Tests/DOM's frame-steps block"
java -cp "$NN_CP" FrameStepsTestsKt || status=1
echo "== Carousel release rule (model/NNCarouselSnaps.kt: Embla's allowedForce), the vectors of ios/Tests/DOM's carousel-snaps block"
java -cp "$NN_CP" CarouselSnapsTestsKt || status=1
echo "== Route table, prefetch protocol, client cache and back/forward cache (nav/NNRoutes.kt, nav/NNPrefetchProtocol.kt, nav/NNClientCache.kt, nav/NNBackForwardCache.kt) over ios/Tests/Routing/routing.json"
# NEXT-16.4-ONLY: captures/next-16.4's about.rsc here: a 16.5 one
java -cp "$NN_CP" RoutesTestsKt "$pkg/ios/Tests/Routing/routing.json" "$pkg/ios/Tests/Flight/captures/next-16.4/build/about.rsc" || status=1
echo "== Universal links (nav/NNLinkRules.kt) over ios/Tests/Routing/universal-links.json"
java -cp "$NN_CP" LinkRulesTestsKt "$pkg/ios/Tests/Routing/universal-links.json" || status=1
echo "== Go's showcase source links (dev/NNGoSource.kt) over ios/Tests/Routing/go-showcase-sources.json"
java -cp "$NN_CP" GoSourceTestsKt "$pkg/ios/Tests/Routing/go-showcase-sources.json" || status=1
java -cp "$NN_CP" DevWaitTestsKt || status=1
echo "== Streamed navigations (nav/NNStreamSnapshots.kt: which snapshots of a streaming answer replace what a page shows) over tests/stream"
java -cp "$NN_CP" StreamSnapshotsTestsKt "$here/stream" || status=1
echo "== OTA by deployment (ota/NNDeploymentStore.kt) over src/compiler/test-fixtures/ota/vectors.json"
java -Xss8m -cp "$NN_CP" OTATestsKt "$pkg/src/compiler/test-fixtures/ota/vectors.json" || status=1
echo "== OTA on a full disk (ota/NNDeploymentStore.kt's prepare; ulimit -f 128: a write past 128 KB fails part way, as ENOSPC)"
( ulimit -f 128; java -cp "$NN_CP" OTADiskTestsKt ) || status=1
echo "== theme-color (style/NNThemeColor.kt: the status bar's strip per color scheme, Chrome for Android's icon contrast)"
java -cp "$NN_CP" ThemeColorTestsKt || status=1
echo "== Cookies (model/NNCookies.kt: the Cookie header as browsers send it, document.cookie, kept across launches)"
java -cp "$NN_CP" CookiesTestsKt || status=1
echo "== The app's URLs (model/NNOrigin.kt: links on the app's origin by scheme + host + port, file: fetches inside the cache directory only)"
java -cp "$NN_CP" OriginTestsKt || status=1
echo "== The error page's server hints (model/NNServerHints.kt: another build on the server, the local network, cleartext), the texts of ios/Tests/OTA"
java -cp "$NN_CP" ServerHintsTestsKt || status=1
echo "== Accept-Language (model/NNAcceptLanguage.kt: Chrome's header from the device's languages)"
java -cp "$NN_CP" AcceptLanguageTestsKt || status=1
echo "== Recording bit rate (model/NNAudioBitRate.kt: audioBitsPerSecond clamped to 32,000-256,000 as iOS NNRecorder.settings)"
java -cp "$NN_CP" AudioBitRateTestsKt || status=1
echo "== Media decoder cap (model/NNMediaCap.kt: the farthest player from the viewport goes, a load takes none nearer than its box)"
java -cp "$NN_CP" MediaCapTestsKt || status=1
echo "== Test tone (model/NNTestTone.kt: debuggable builds' NNTestAudio spec), the vectors of ios/Tests/DOM's juno-waveform-test-tone block"
java -cp "$NN_CP" TestToneTestsKt || status=1
echo "== IndexedDB statements (js/NNIdbStatements.kt: only backend.js' statements reach SQLite) over src/compiler/test-fixtures/idb-statements.json"
java -cp "$NN_CP" IdbStatementsTestsKt "$pkg/src/compiler/test-fixtures/idb-statements.json" || status=1
echo "== WebSocket client (js/NNWebSocket.kt: RFC 6455 frames, close codes, strict UTF-8, the handshake; a loopback connection)"
java -cp "$NN_CP" WebSocketTestsKt || status=1
echo "== navigator.share's files (model/NNShareFiles.kt: staged names, Chrome's intent type) over src/compiler/test-fixtures/share-files.json"
java -cp "$NN_CP" ShareFilesTestsKt "$pkg/src/compiler/test-fixtures/share-files.json" || status=1
echo "== Images and innerHTML (model/NNImageSource.kt: next/image's srcset as Next writes it, <img srcset> as Chrome picks; model/NNHTMLFragment.kt) over src/compiler/test-fixtures/{image-source,html-fragment}.json"
java -cp "$NN_CP" ImageSourceTestsKt "$pkg/src/compiler/test-fixtures/image-source.json" "$pkg/src/compiler/test-fixtures/html-fragment.json" || status=1
echo "== asChild over server children (model/NNSlotProps.kt) over src/compiler/test-fixtures/slot-props.json"
java -cp "$NN_CP" SlotPropsTestsKt "$pkg/src/compiler/test-fixtures/slot-props.json" || status=1
echo "== Dev inspector: server components' source (dev/NNDebugChannel.kt, dev/NNInspectorSource.kt) over next dev captures in tests/inspector-source"
java -cp "$NN_CP" InspectorSourceTestsKt "$here/inspector-source" || status=1
echo "== Dev inspector panel text (dev/NNInspectorText.kt: records → styled runs) over tests/inspector-text"
java -cp "$NN_CP" InspectorTextTestsKt "$here/inspector-text" || status=1
echo "== App modules and overrides (modules/NNModule.kt, modules/NNViewComponent.kt) over NNGenerated.kt of android/tests/app-native"
appnative="$out/app-native"
rm -rf "$appnative"; mkdir -p "$appnative"
# NNGenerated.kt as the CLI writes it, without the framework's Camera (it needs the whole runtime)
node --no-warnings --experimental-strip-types --input-type=module -e '
  const c = await import(process.argv[1]); const fs = await import("node:fs");
  const d = await c.discoverNativeAndroid(process.argv[2]);
  const own = (f) => f.startsWith(process.argv[2]);
  d.modules = d.modules.filter((m) => own(m.file)); d.kotlinFiles = d.kotlinFiles.filter(own);
  fs.writeFileSync(process.argv[3] + "/NNGenerated.kt", c.generateAndroidRegistration(d));
  fs.writeFileSync(process.argv[3] + "/sources.txt", d.kotlinFiles.join("\n"));
' "$pkg/src/compiler/index.ts" "$here/app-native" "$appnative" || status=1
android_jar="$(ls "${ANDROID_HOME:-$HOME/Library/Android/sdk}"/platforms/android-*/android.jar | sort -V | tail -1)"
kt="$(nn_find_kotlinc)"; kt_lib="$(cd "$(dirname "$kt")/../lib" && pwd)"
nn_memory_guard
# shellcheck disable=SC2046
"$kt" -J-Xmx1g -jvm-target 17 -nowarn -cp "$android_jar" -d "$appnative/t.jar" "$appnative/NNGenerated.kt" $(cat "$appnative/sources.txt") \
  "$here/app-native/AppNativeTests.kt" "$pkg/android/runtime/kotlin/dev/nextnative/modules/NNModule.kt" \
  "$pkg/android/runtime/kotlin/dev/nextnative/modules/NNViewComponent.kt" "$pkg/android/runtime/kotlin/dev/nextnative/js/NNJSONWriter.kt" \
  $(find "$pkg/android/runtime/kotlin/dev/nextnative/model" "$pkg/android/runtime/kotlin/dev/nextnative/flight" -name '*.kt' | LC_ALL=C sort) 2>&1 | grep -E '^(error|.*: error)' && status=1
java -cp "$appnative/t.jar:$kt_lib/kotlin-stdlib.jar:$android_jar" AppNativeTestsKt || status=1
echo "== Dev bundle download (dev/NNDevDownload.kt: a 160 MB body into a file under a 64 MB heap; the base's readBytes runs out)"
java -Xmx64m -cp "$NN_CP" DevDownloadTestsKt || status=1
echo "== Idle timeouts (model/NNIdleTimeout.kt: a body quiet for 61 s and headers 61 s late arrive; a dropped body fails at once)"
wait "$idle_pid" || status=1
cat "$out/idle-timeout.log"
if [ "$golden" = 1 ]; then
  echo "== Golden dumps (Swift vs Kotlin)"
  "$here/golden.sh" || status=1
fi
exit "$status"
