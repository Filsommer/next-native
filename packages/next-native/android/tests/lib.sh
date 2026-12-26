# Shared by android/tests/run.sh and golden.sh (sourced, not run): toolchain discovery, the memory guard, the lockstep
# import check and the cached kotlinc build of the core + harness. Gradle-free.

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
pkg="$(cd "$here/../.." && pwd)" # packages/next-native
repo="$(cd "$pkg/../.." && pwd)"
out="${NN_ANDROID_TEST_OUT:-${TMPDIR:-/tmp}/next-native-android-tests}"
mkdir -p "$out"

# kotlinc: $KOTLINC, a kotlinc on PATH, or Android Studio's bundled compiler (2.2.20 when this was written).
nn_find_kotlinc() {
  if [ -n "${KOTLINC:-}" ]; then echo "$KOTLINC"; return; fi
  if command -v kotlinc >/dev/null 2>&1; then command -v kotlinc; return; fi
  local studio="/Applications/Android Studio.app/Contents/plugins/Kotlin/kotlinc/bin/kotlinc"
  if [ -x "$studio" ]; then echo "$studio"; return; fi
  echo "kotlinc not found: set KOTLINC (Android Studio's plugins/Kotlin/kotlinc/bin/kotlinc works)" >&2
  return 1
}

# Waits while the system's free memory is below NN_MEMORY_MIN_FREE percent (macOS memory_pressure; 0 = never waits).
nn_memory_guard() {
  local min="${NN_MEMORY_MIN_FREE:-0}" free
  command -v memory_pressure >/dev/null 2>&1 || return 0
  while :; do
    free="$(memory_pressure | tail -1 | grep -oE '[0-9]+' | tail -1)"
    [ "${free:-100}" -ge "$min" ] && return 0
    echo "memory guard: ${free}% free < ${min}%, waiting 2 min" >&2
    sleep 120
  done
}

# Lockstep rule (§1.5): dev.nextnative.{model,flight,style} import only the Kotlin stdlib, java.* and each other, so
# they run on the host JVM exactly as on Android.
nn_lockstep_check() {
  local bad
  bad="$(grep -rhE '^import ' "$pkg/android/runtime/kotlin/dev/nextnative/model" "$pkg/android/runtime/kotlin/dev/nextnative/flight" \
    "$pkg/android/runtime/kotlin/dev/nextnative/style" | grep -vE '^import (java\.|kotlin\.|dev\.nextnative\.(model|flight|style)\.)' || true)"
  if [ -n "$bad" ]; then
    echo "lockstep rule violated: the core may import only kotlin.*, java.* and dev.nextnative.{model,flight,style}:" >&2
    echo "$bad" >&2
    return 1
  fi
  # the OTA store and policy (SPEC §15) run in this harness too: no android.* there either
  bad="$(grep -rhE '^import ' "$pkg/android/runtime/kotlin/dev/nextnative/ota" | grep -vE '^import (java\.|kotlin\.|dev\.nextnative\.(model|flight|style|nav|ota)\.)' || true)"
  if [ -n "$bad" ]; then
    echo "lockstep rule violated: ota/ may import only kotlin.*, java.* and dev.nextnative.{model,flight,style,nav,ota}:" >&2
    echo "$bad" >&2
    return 1
  fi
}

# Compiles the core and the harness into one jar (one Kotlin module, so the harness sees `internal`), cached by the
# sources' hash. Sets NN_CP (jar + kotlin-stdlib) for `java -cp`.
nn_compile() {
  local kotlinc lib sources hash jar
  kotlinc="$(nn_find_kotlinc)"
  lib="$(cd "$(dirname "$kotlinc")/../lib" && pwd)"
  sources="$(find "$pkg/android/runtime/kotlin/dev/nextnative/model" "$pkg/android/runtime/kotlin/dev/nextnative/flight" \
    "$pkg/android/runtime/kotlin/dev/nextnative/style" "$here/kotlin" "$pkg/android/runtime/kotlin/dev/nextnative/js/NNOpReader.kt" "$pkg/android/runtime/kotlin/dev/nextnative/js/NNWebSocket.kt" "$pkg/android/runtime/kotlin/dev/nextnative/js/NNIdbStatements.kt" "$pkg/android/runtime/kotlin/dev/nextnative/js/NNJSONWriter.kt" \
    "$pkg/android/runtime/kotlin/dev/nextnative/dev/NNDebugChannel.kt" "$pkg/android/runtime/kotlin/dev/nextnative/dev/NNDevDownload.kt" "$pkg/android/runtime/kotlin/dev/nextnative/dev/NNInspectorSource.kt" "$pkg/android/runtime/kotlin/dev/nextnative/dev/NNInspectorText.kt" "$pkg/android/runtime/kotlin/dev/nextnative/dev/NNGoSource.kt" "$pkg/android/runtime/kotlin/dev/nextnative/dev/NNDevWait.kt" \
    "$pkg/android/runtime/kotlin/dev/nextnative/nav/NNIntercepts.kt" "$pkg/android/runtime/kotlin/dev/nextnative/nav/NNRoutes.kt" "$pkg/android/runtime/kotlin/dev/nextnative/nav/NNRoutePresentation.kt" "$pkg/android/runtime/kotlin/dev/nextnative/nav/NNTabMatch.kt" "$pkg/android/runtime/kotlin/dev/nextnative/nav/NNLinkRules.kt" \
    "$pkg/android/runtime/kotlin/dev/nextnative/nav/NNPrefetchProtocol.kt" "$pkg/android/runtime/kotlin/dev/nextnative/nav/NNClientCache.kt" "$pkg/android/runtime/kotlin/dev/nextnative/nav/NNBackForwardCache.kt" "$pkg/android/runtime/kotlin/dev/nextnative/nav/NNStreamSnapshots.kt" "$pkg/android/runtime/kotlin/dev/nextnative/dom/NNAnimations.kt" "$pkg/android/runtime/kotlin/dev/nextnative/dom/NNFilterList.kt" "$pkg/android/runtime/kotlin/dev/nextnative/dom/NNSVGAnimation.kt" "$pkg/android/runtime/kotlin/dev/nextnative/text/NNBreakAll.kt" "$pkg/android/runtime/kotlin/dev/nextnative/text/NNQuotes.kt" "$pkg/android/runtime/kotlin/dev/nextnative/text/NNDashes.kt" "$pkg/android/runtime/kotlin/dev/nextnative/text/NNInkBand.kt" "$pkg/android/runtime/kotlin/dev/nextnative/forms/NNDateValue.kt" "$pkg/android/runtime/kotlin/dev/nextnative/forms/NNTextValue.kt" "$pkg/android/runtime/kotlin/dev/nextnative/render/NNWebVTT.kt" "$pkg/android/runtime/kotlin/dev/nextnative/dom/NNScrollMath.kt" "$pkg/android/runtime/kotlin/dev/nextnative/dom/NNLayoutMath.kt" "$pkg/android/runtime/kotlin/dev/nextnative/dom/NNDragMath.kt" "$pkg/android/runtime/kotlin/dev/nextnative/dom/NNAutoRatio.kt" \
    "$pkg/android/runtime/kotlin/dev/nextnative/forms/NNServerReference.kt" \
    "$pkg/android/runtime/kotlin/dev/nextnative/ota" "$pkg/android/runtime/kotlin/dev/nextnative/app/NNNavigateGuard.kt" "$pkg/android/runtime/kotlin/dev/nextnative/app/NNLaunchCache.kt" \
    -name '*.kt' | LC_ALL=C sort)"
  hash="$( (echo "$kotlinc"; for f in $sources; do shasum "$f"; done) | shasum | cut -c1-12)"
  jar="$out/nn-core-tests-$hash.jar"
  if [ ! -f "$jar" ]; then
    nn_memory_guard
    echo "kotlinc: $(echo "$sources" | wc -l | tr -d ' ') files → $(basename "$jar")"
    local t0=$SECONDS
    # shellcheck disable=SC2086
    "$kotlinc" -J-Xmx1g -jvm-target 17 -nowarn -d "$jar.tmp.jar" $sources
    mv "$jar.tmp.jar" "$jar"
    echo "kotlinc: $((SECONDS - t0)) s"
  fi
  NN_CP="$jar:$lib/kotlin-stdlib.jar"
}

# The Flight capture sets the Swift harness runs (ios/Tests/Flight/run.sh): name and directory.
NN_CAPTURE_SETS=(
  "next-16.3:$repo/docs/research/spikes/flight/captures"
  # NEXT-16.4-ONLY: the four next-16.4* sets
  "next-16.4:$pkg/ios/Tests/Flight/captures/next-16.4"
  "next-16.4-cache:$pkg/ios/Tests/Flight/captures/next-16.4-cache"
  "next-16.4.3:$pkg/ios/Tests/Flight/captures/next-16.4.3"
  "next-16.4.3-cache:$pkg/ios/Tests/Flight/captures/next-16.4.3-cache"
  "next-16.5:$pkg/ios/Tests/Flight/captures/next-16.5"
  "next-16.5-cache:$pkg/ios/Tests/Flight/captures/next-16.5-cache"
)

# make-reference.ts output (cases.json, module-map.json, ref/) for one capture set, regenerated each run like the
# Swift harness does.
nn_reference() {
  local captures="$1" dest="$2"
  rm -rf "$dest"
  mkdir -p "$dest"
  node --no-warnings --experimental-strip-types "$pkg/ios/Tests/Flight/make-reference.ts" "$captures" "$pkg/ios/Tests/Flight/fixtures" "$dest"
}
