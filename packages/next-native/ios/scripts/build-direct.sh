#!/bin/bash
# Builds the next-native iOS shell without Xcode projects (SPEC §4.7):
#   the runtime, module NNRuntime (NN_RUNTIME_FRAMEWORK: the prebuilt one; else build-runtime.sh from source, cached by
#   hash) + ONE swiftc over $NN_EXTRA_SWIFT (the app's module: NNGenerated.swift, its native code, the framework modules
#   it calls; binary cached by hash) -> hand-assembled .app -> ad-hoc signed (sim) / unsigned (device).
#
# Env: NN_PLATFORM sim|device, NN_CONFIG debug|release, NN_OUT_APP /abs/Name.app, NN_BUNDLE_DIR (copied to <app>/nn,
#      may be empty), NN_EXTRA_SWIFT (newline-separated abs paths), NN_BUNDLE_ID, NN_APP_NAME, NN_MIN_IOS (17.0), NN_VERSION (1.0), NN_BUILD (1),
#      NN_CACHE_DIR (default $NN_HOME/cache/ios, NN_HOME ~/.next-native: shared by every checkout and app; the CLI keeps it
#      under a size cap by last use, src/cli/util/cache.ts), NN_NATIVE_HASH (Info.plist NNNativeHash; defaults to the
#      Swift input hash), NN_ORIENTATIONS (UISupportedInterfaceOrientations names, space-separated; the CLI maps the
#      Web App Manifest; default portrait), NN_LAUNCH_SCREEN (Info.plist XML for UILaunchScreen and NNSplash; default an
#      empty UILaunchScreen), NN_RESOURCES_DIR (copied into the app: the splash's Assets.car and files, src/cli/splash.ts),
#      NN_TEAM_ID (ios.teamId: a simulator build with associated domains links <team>.<bundle id> as its application id),
#      NN_EXTRA_LINK (newline-separated extra swiftc arguments: the splash's Lottie, build-lottie.sh), NN_ENTITLEMENTS (an
#      entitlements plist: packages with native code, src/cli/native-packages.ts), NN_EMBED_FRAMEWORKS (newline-separated
#      .framework folders copied into <app>/Frameworks and signed: packages' dynamic frameworks, ios/package-binaries.ts;
#      their -F / -framework flags come in NN_EXTRA_LINK), NN_TEST_HOOKS=1 (test builds' traces in a release binary),
#      NN_DIAGNOSTICS=1 (a release binary that keeps the bench / trace probes: bench builds), NN_PRIVACY_MANIFEST (the
#      app's PrivacyInfo.xcprivacy, copied to the bundle's root: src/cli/ios/store.ts),
#      NN_NO_CAMERA=1 (release: no camera API references, src/cli/permissions.ts usesCamera),
#      NN_PLUGINS (newline-separated .appex folders, built and signed: the app's extension targets, src/cli/ios/extension-targets.ts;
#      copied into <app>/PlugIns before the app is signed),
#      NN_RUNTIME_FRAMEWORK (a NNRuntime.framework for this platform and these flags: the CLI's prebuilt runtime,
#      src/cli/ios/runtime.ts; without it build-runtime.sh builds one from source into the cache),
#      NN_TEST_HOLD_FILE (build-runtime.sh publishes a fresh runtime once this file exists: test-cache-race.sh holds a
#      build there; a path only, nothing from the environment is run).
# Last stdout line: NN_BUILD_RESULT {"app": "...", "ms": N, "cached": {"runtime": bool, "swift": bool}, "runtime": "prebuilt"|"source", "steps": {...}}
set -euo pipefail

IOS="$(realpath "$(dirname "$0")/..")"
YOGA="$IOS/Vendor/yoga"
PLATFORM="${NN_PLATFORM:-sim}"
CONFIG="${NN_CONFIG:-debug}"
OUT_APP="${NN_OUT_APP:?NN_OUT_APP is required}"
BUNDLE_DIR="${NN_BUNDLE_DIR:-}"
BUNDLE_ID="${NN_BUNDLE_ID:-dev.nextnative.app}"
APP_NAME="${NN_APP_NAME:-Next Native}"
MIN_IOS="${NN_MIN_IOS:-17.0}"
# NN_VERSION / NN_BUILD: CFBundleShortVersionString / CFBundleVersion (next-native.config.json `version`, `build`)
APP_VERSION="${NN_VERSION:-1.0}"
APP_BUILD="${NN_BUILD:-1}"
case "$APP_VERSION$APP_BUILD" in *[!0-9.]*) echo "NN_VERSION / NN_BUILD: digits and periods only" >&2; exit 2 ;; esac
# values that reach command lines, PlistBuddy commands and the plist unescaped: their own alphabets only (the app's name
# goes in through plutil, as a string)
case "$MIN_IOS" in ''|*[!0-9.]*) echo "NN_MIN_IOS: digits and periods only" >&2; exit 2 ;; esac
case "$BUNDLE_ID" in ''|*[!A-Za-z0-9.-]*) echo "NN_BUNDLE_ID $BUNDLE_ID: letters, digits, hyphens and periods only" >&2; exit 2 ;; esac
case "${NN_TEAM_ID:-}" in *[!A-Za-z0-9]*) echo "NN_TEAM_ID: letters and digits only" >&2; exit 2 ;; esac
CACHE="${NN_CACHE_DIR:-${NN_HOME:-$HOME/.next-native}/cache/ios}"
EXEC="$(basename "$OUT_APP" .app)"
case "$EXEC" in ''|[0-9]*|*[!A-Za-z0-9_]*) echo "NN_OUT_APP: the app's name ($EXEC) must be a Swift module name (letters, digits, _)" >&2; exit 2 ;; esac
NCPU="$(sysctl -n hw.ncpu)"

case "$PLATFORM" in
  sim) SDKNAME=iphonesimulator; TARGET="arm64-apple-ios$MIN_IOS-simulator"; PLIST_PLATFORM=iPhoneSimulator ;;
  device) SDKNAME=iphoneos; TARGET="arm64-apple-ios$MIN_IOS"; PLIST_PLATFORM=iPhoneOS ;;
  *) echo "NN_PLATFORM must be sim or device" >&2; exit 2 ;;
esac
case "$CONFIG" in
  debug) OPT=(-Onone -g -DDEBUG "-j$NCPU") ;;
  # whole-module, LLVM codegen on this Mac's logical cores (hw.ncpu: what Xcode's Release passes, `-num-threads 18` on an
  # 18-core Mac, so the shipped device binary and this one are compiled alike), no exports trie, like Xcode Release
  release) OPT=(-O -wmo -num-threads "$NCPU" -Xlinker -dead_strip -Xlinker -no_exported_symbols)
    [ "${NN_NO_CAMERA:-}" = 1 ] && OPT+=(-DNN_NO_CAMERA) ;; # an app that cannot open the camera (src/cli/permissions.ts usesCamera)
  *) echo "NN_CONFIG must be debug or release" >&2; exit 2 ;;
esac
# NN_TEST_HOOKS=1: a release binary with the test builds' traces (Render/NNKeyboardTrace: per-frame keyboard log), as
# Android's build-direct.mjs NN_TEST_HOOKS=1; never an app's build (the flag is in the binary's cache key)
[ "${NN_TEST_HOOKS:-}" = 1 ] && OPT+=(-DNN_TEST_HOOKS)
# Bench / trace probes (release-diagnostics-size): a release binary leaves them out (NN_STRIP_DIAGNOSTICS: stubs at the call
# sites) unless NN_DIAGNOSTICS=1 (bench builds; the CLI sets it for an app with a `bench` config) or NN_TEST_HOOKS=1
if [ "$CONFIG" = release ] && [ "${NN_DIAGNOSTICS:-}" != 1 ] && [ "${NN_TEST_HOOKS:-}" != 1 ]; then OPT+=(-DNN_STRIP_DIAGNOSTICS); fi

now() { perl -MTime::HiRes=time -e 'printf "%d", time * 1000'; }
T0=$(now); LAST=$T0; STEPS=""
lap() { local t; t=$(now); STEPS="$STEPS\"$1\": $((t - LAST)), "; LAST=$t; }

SDK="$(xcrun --sdk $SDKNAME --show-sdk-path)"
mkdir -p "$CACHE"
# The cache is shared by every checkout and app on the machine, and builds may run at once: an entry appears whole (a
# finished temp file) and is never replaced once there. ld fails a link whose input's mtime changes during it ("input file
# ... was modified during the build"): two cold builds both made Yoga, and the second's `mv` over the entry broke the
# link of the first (juno-gap-tooling). publish: a hard link fails when the entry exists; the temp file goes either way.
publish() { ln "$1" "$2" 2>/dev/null || true; rm -f "$1"; }
put() { local tmp; tmp="$(mktemp "$1.XXXXXX")"; printf '%s\n' "$2" > "$tmp"; chmod 644 "$tmp"
  # (an entry with other bytes, a damaged one, is replaced: the same content is never rewritten)
  if [ -f "$1" ] && [ "$(cat "$1")" != "$2" ]; then mv -f "$tmp" "$1"; else publish "$tmp" "$1"; fi; }
# A cache entry exists; mark it used (its mtime is its last use for the CLI's size cap). Only an entry unused for an hour
# is touched: another build may be linking this very Yoga lib, and ld fails a link whose input's mtime changes during it
# ("input file ... was modified during the build").
hit() { [ -f "$1" ] || return 1; [ -z "$(find "$1" -mmin +60 2>/dev/null)" ] || touch "$1" 2>/dev/null || true; }

# ---- 1. The runtime: module NNRuntime, a static framework (prebuilt, else build-runtime.sh: cached by hash) ---------
if [ -n "${NN_RUNTIME_FRAMEWORK:-}" ]; then
  RT_FW="$NN_RUNTIME_FRAMEWORK"; RT_FROM=prebuilt; RT_CACHED=true
  [ -f "$RT_FW/NNRuntime" ] || { echo "NN_RUNTIME_FRAMEWORK: no $RT_FW/NNRuntime" >&2; exit 2; }
else
  RT_LINE="$(NN_PLATFORM="$PLATFORM" NN_CONFIG="$CONFIG" NN_CACHE_DIR="$CACHE" NN_RUNTIME_OUT= bash "$IOS/scripts/build-runtime.sh" | tail -1)"
  RT_FW="$(printf '%s' "$RT_LINE" | perl -MJSON::PP -ne 's/^NN_RUNTIME_RESULT //; print JSON::PP->new->decode($_)->{framework}')"
  RT_CACHED="$(printf '%s' "$RT_LINE" | perl -MJSON::PP -ne 's/^NN_RUNTIME_RESULT //; print JSON::PP->new->decode($_)->{cached} ? "true" : "false"')"
  RT_FROM=source
fi
RT_KEY="$(/usr/libexec/PlistBuddy -c 'Print :NNRuntimeKey' "$RT_FW/Info.plist")"
lap runtime

# ---- 2. Swift: one swiftc over the runtime + extra sources, binary keyed by inputs ------------------------
SOURCES=()
HAS_GENERATED=false
while IFS= read -r f; do
  [ -z "$f" ] && continue
  SOURCES+=("$f")
  [ "$(basename "$f")" = NNGenerated.swift ] && HAS_GENERATED=true
done <<< "${NN_EXTRA_SWIFT:-}"
if [ "$HAS_GENERATED" = false ]; then
  GEN="$CACHE/NNGenerated.app.swift"
  DEFAULT_GEN='// Generated by build-direct.sh: this app has no native modules or overrides (src/compiler/native.ts).
@_silgen_name("nn_app_modules") public func nnAppModules() -> [NNModule.Type] { [] }
@_silgen_name("nn_app_overrides") public func nnAppOverrides() -> [String: NNOverrideFactory] { [:] }
@_silgen_name("nn_app_tab_bar") public func nnAppTabBar() -> NNTabBarCustomizing.Type? { nil }

@main enum NNGeneratedMain {
    static func main() { nnRunApp() }
}'
  hit "$GEN" && [ "$(cat "$GEN")" = "$DEFAULT_GEN" ] || put "$GEN" "$DEFAULT_GEN"
  SOURCES+=("$GEN")
fi

# The bundle id, linked in as a section, makes the executable's LC_UUID unique per app: the linker derives the UUID
# from the output's contents, and apps built from the same sources would share one. Local network privacy keys its
# decisions on that UUID, and apps that share one "may behave weirdly" (Apple TN3179): on a phone a second app was
# refused the local network without a prompt.
APP_ID_FILE="$CACHE/app-identity-$BUNDLE_ID"
hit "$APP_ID_FILE" || put "$APP_ID_FILE" "$BUNDLE_ID"
EXTRA_LINK=()
while IFS= read -r f; do [ -n "$f" ] && EXTRA_LINK+=("$f"); done <<< "${NN_EXTRA_LINK:-}"
# NN_ENTITLEMENTS: the packages' entitlements (src/cli/native-packages.ts). The simulator reads an app's entitlements
# from its __TEXT,__entitlements section, as Xcode links them for simulator builds; the ad-hoc signature must NOT carry
# them (the host's AMFI refuses to spawn an ad-hoc binary with a restricted one such as aps-environment: POSIX 163).
# Device builds get them from the Xcode project (CODE_SIGN_ENTITLEMENTS).
ENT_FILE=""
if [ -n "${NN_ENTITLEMENTS:-}" ]; then
  ENT_FILE="$CACHE/entitlements-$(shasum < "$NN_ENTITLEMENTS" | cut -c1-16).plist"
  hit "$ENT_FILE" || put "$ENT_FILE" "$(cat "$NN_ENTITLEMENTS")"
fi
# Simulator builds always link an application-identifier (= the bundle id), as Xcode's do: the simulator's Keychain
# (SecItem*, @next-native/core/secure-store) refuses an app without one (errSecMissingEntitlement, -34018).
if [ "$PLATFORM" = sim ]; then
  ENT_TMP="$(mktemp "$CACHE/entitlements.XXXXXX")"
  if [ -n "$ENT_FILE" ]; then cp "$ENT_FILE" "$ENT_TMP"
  else printf '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict/>\n</plist>\n' > "$ENT_TMP"; fi
  # With associated domains (passkeys' webcredentials:, an https sign-in callback) and a team (NN_TEAM_ID: ios.teamId) the
  # id is <team>.<bundle id>, as Xcode's: swcd matches it against apple-app-site-association's "<team>.<bundle id>"
  # entries ("Application with identifier <bundle id> is not associated with domain …" without the team: passkeys.md)
  APP_IDENT="$BUNDLE_ID"
  if [ -n "${NN_TEAM_ID:-}" ] && grep -q "com.apple.developer.associated-domains" "$ENT_TMP"; then
    APP_IDENT="$NN_TEAM_ID.$BUNDLE_ID"
    /usr/libexec/PlistBuddy -c "Add :com.apple.developer.team-identifier string $NN_TEAM_ID" "$ENT_TMP" >/dev/null 2>&1 || true
  fi
  /usr/libexec/PlistBuddy -c "Add :application-identifier string $APP_IDENT" "$ENT_TMP" >/dev/null 2>&1 || true
  SIM_ENT="$CACHE/sim-entitlements-$(shasum < "$ENT_TMP" | cut -c1-16).plist"
  if hit "$SIM_ENT"; then rm -f "$ENT_TMP"; else chmod 644 "$ENT_TMP"; publish "$ENT_TMP" "$SIM_ENT"; fi
  EXTRA_LINK+=(-Xlinker -sectcreate -Xlinker __TEXT -Xlinker __entitlements -Xlinker "$SIM_ENT")
fi
case "$EXEC" in NNRuntime|yoga) echo "NN_OUT_APP: the app's name ($EXEC) is the runtime's module name" >&2; exit 2 ;; esac
# The app's module imports NNRuntime without an `import` line (its files were written for one module with the runtime)
SWIFTFLAGS=(-target "$TARGET" -sdk "$SDK" -swift-version 5 -module-name "$EXEC" -parse-as-library "${OPT[@]}"
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __nn_app -Xlinker "$APP_ID_FILE"
  -F "$(dirname "$RT_FW")" -Xfrontend -import-module -Xfrontend NNRuntime
  -I "$YOGA"          # clang finds $YOGA/yoga/module.modulemap for `import yoga` (NNRuntime's module imports it)
  -Xcc "-I$YOGA"      # Yoga headers include <yoga/...>
  -Xlinker -rpath -Xlinker @executable_path/Frameworks
  -Xlinker -force_load -Xlinker "$RT_FW/NNRuntime" # every runtime object, as when it was compiled into the app (build-runtime.sh)
  -lc++ ${EXTRA_LINK[@]+"${EXTRA_LINK[@]}"})
STRIP="-S -T -x"
# Keyed by content, not location: file names and contents in order, and the flags with this checkout's and the
# cache's paths taken out, so another checkout or worktree of the same app reuses the binary (no compile).
SHASH=$( { shasum "${SOURCES[@]}" | sed -E 's|^([0-9a-f]+)  .*/|\1 |'
  flags="${SWIFTFLAGS[*]}"; flags="${flags//"$YOGA"/<yoga>}"; flags="${flags//"$(dirname "$RT_FW")"/<runtime>}"; echo "${flags//"$CACHE"/<cache>} $STRIP${NN_KEEP_SYMBOLS:+ keep} runtime $RT_KEY"
  xcrun swiftc --version 2>&1 | head -1; } | shasum | cut -c1-16)
BIN="$CACHE/bin-$EXEC-$PLATFORM-$CONFIG-$SHASH"
SWIFT_CACHED=true
if ! hit "$BIN"; then
  SWIFT_CACHED=false
  STAGE="$(mktemp -d "$CACHE/swift.XXXXXX")"   # -g writes the dSYM next to -o: keep it out of the .app
  (cd "$STAGE" && xcrun --sdk $SDKNAME swiftc "${SWIFTFLAGS[@]}" "${SOURCES[@]}" -o "$STAGE/$EXEC")
  # -T: the Swift symbols too, as Xcode's device builds do (−70 KB of Halo's executable)
  [ "$CONFIG" = release ] && [ -z "${NN_KEEP_SYMBOLS:-}" ] && xcrun strip $STRIP "$STAGE/$EXEC" # (NN_KEEP_SYMBOLS=1: profiling)
  publish "$STAGE/$EXEC" "$BIN"
  rm -rf "$STAGE"
fi
lap swift

# ---- 3. Assemble the .app ----------------------------------------------------------------------------------
mkdir -p "$OUT_APP"
cp -f "$BIN" "$OUT_APP/$EXEC"
# Values are XML-escaped for the plist, then escaped for the sed replacement.
esc() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/[\\|&]/\\&/g'; }
# NN_ORIENTATIONS: UIInterfaceOrientation names (letters only), from the app's Web App Manifest; portrait by default
ORIENTATIONS=""
for o in ${NN_ORIENTATIONS:-UIInterfaceOrientationPortrait}; do
  case "$o" in *[!A-Za-z]*) echo "bad orientation: $o" >&2; exit 1;; esac
  ORIENTATIONS="$ORIENTATIONS<string>$o</string>"
done
LAUNCH_SCREEN="$(printf '%s' "${NN_LAUNCH_SCREEN:-<key>UILaunchScreen</key><dict/>}" | sed -e 's/[\\|&]/\\&/g')"
# NN_PERMISSIONS: Info.plist usage texts from next-native.config.json `permissions` (src/cli/permissions.ts), XML already
PERMISSIONS="$(printf '%s' "${NN_PERMISSIONS:-}" | sed -e 's/[\\|&]/\\&/g')"
# NN_LOCAL_NETWORKING true|false: Info.plist NSAllowsLocalNetworking (the CLI's native-inputs.ts localNetworking: false for
# a release app of an https server); true when unset (harness builds talk to local plain-HTTP servers)
LOCAL_NETWORKING="${NN_LOCAL_NETWORKING:-true}"
# NN_URL_SCHEMES: more URL schemes of the app after nn-<bundle id>, <string> elements (native-packages.ts iosUrlSchemes)
URL_SCHEMES="$(printf '%s' "${NN_URL_SCHEMES:-}" | sed -e 's/[\\|&]/\\&/g')"
case "$LOCAL_NETWORKING" in true|false) ;; *) echo "NN_LOCAL_NETWORKING must be true or false" >&2; exit 2 ;; esac
sed -e "s|__LAUNCH_SCREEN__|$LAUNCH_SCREEN|" -e "s|__LOCAL_NETWORKING__|$LOCAL_NETWORKING|" -e "s|__PERMISSIONS__|$PERMISSIONS|" -e "s|<string>nn-__BUNDLE_ID__</string>|&$URL_SCHEMES|" -e "s|__EXEC__|$(esc "$EXEC")|g" -e "s|__BUNDLE_ID__|$(esc "$BUNDLE_ID")|g" -e "s|__APP_NAME__||g" \
    -e "s|__ORIENTATIONS__|$ORIENTATIONS|g" \
    -e "s|__PLATFORM__|$PLIST_PLATFORM|g" -e "s|__MIN_IOS__|$(esc "$MIN_IOS")|g" -e "s|__VERSION__|$APP_VERSION|g" -e "s|__BUILD__|$APP_BUILD|g" \
    -e "s|__NATIVE_HASH__|$(esc "${NN_NATIVE_HASH:-$SHASH}")|g" "$IOS/Templates/Info.plist.in" > "$OUT_APP/Info.plist"
plutil -replace CFBundleDisplayName -string "$APP_NAME" "$OUT_APP/Info.plist"
plutil -convert binary1 "$OUT_APP/Info.plist"
printf 'APPL????' > "$OUT_APP/PkgInfo"
rm -f "$OUT_APP/Assets.car" "$OUT_APP"/nn-splash.*
[ -n "${NN_RESOURCES_DIR:-}" ] && rsync -a "$NN_RESOURCES_DIR/" "$OUT_APP/"
# NN_PRIVACY_MANIFEST: the app's PrivacyInfo.xcprivacy (src/cli/ios/store.ts: the runtime's required-reason APIs + the
# app's ios.privacy), at the bundle's root as Xcode puts it
rm -f "$OUT_APP/PrivacyInfo.xcprivacy"
[ -n "${NN_PRIVACY_MANIFEST:-}" ] && cp "$NN_PRIVACY_MANIFEST" "$OUT_APP/PrivacyInfo.xcprivacy"
if [ -n "$BUNDLE_DIR" ]; then
  mkdir -p "$OUT_APP/nn"
  rsync -a --delete "$BUNDLE_DIR/" "$OUT_APP/nn/"
else
  rm -rf "$OUT_APP/nn"
fi
# packages' dynamic frameworks (none: no Frameworks/ folder, as before)
rm -rf "$OUT_APP/Frameworks"
while IFS= read -r f; do
  [ -z "$f" ] && continue
  mkdir -p "$OUT_APP/Frameworks"
  rsync -a "$f" "$OUT_APP/Frameworks/"
done <<< "${NN_EMBED_FRAMEWORKS:-}"
# extension targets (none: no PlugIns/ folder, as before)
rm -rf "$OUT_APP/PlugIns"
while IFS= read -r f; do
  [ -z "$f" ] && continue
  mkdir -p "$OUT_APP/PlugIns"
  rsync -a "$f" "$OUT_APP/PlugIns/"
done <<< "${NN_PLUGINS:-}"
lap assemble

# ---- 4. Sign: ad-hoc on the simulator; device builds stay unsigned (the CLI signs via xcodebuild) ----------
if [ "$PLATFORM" = sim ]; then
  if [ -d "$OUT_APP/Frameworks" ]; then
    for f in "$OUT_APP"/Frameworks/*.framework; do codesign -s - --force --timestamp=none "$f" 2>/dev/null; done
  fi
  codesign -s - --force --timestamp=none "$OUT_APP" 2>/dev/null
  lap sign
fi

echo "NN_BUILD_RESULT {\"app\": $(perl -MJSON::PP -e 'print JSON::PP->new->allow_nonref->ascii->encode($ARGV[0])' "$OUT_APP"), \"ms\": $(( $(now) - T0 )), \"cached\": {\"runtime\": $RT_CACHED, \"swift\": $SWIFT_CACHED}, \"runtime\": \"$RT_FROM\", \"steps\": {${STEPS%, }}}"
