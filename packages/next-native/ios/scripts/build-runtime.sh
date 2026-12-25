#!/bin/bash
# Builds the next-native runtime as a module of its own, NNRuntime: ios/Runtime/**/*.swift (but App/main.swift) and
# ios/Link/NNAppLink.swift in one swiftc, and Yoga's C++, archived in a static NNRuntime.framework with the binary
# .swiftmodule. The app links the archive with -force_load: every runtime object goes into its link, as when the runtime
# was compiled into the app, and is dead-stripped the same way (an archive member nothing names, a file of protocol
# conformances only, would otherwise be left out). Not prelinked into one object: `ld -r` keeps only a debug map to the
# builder's object files, and the app's dSYM would lose the runtime's debug info (device builds, -g). build-direct.sh links it into the app's module
# (the app's own Swift, NNGenerated.swift, the framework modules it calls); the prebuilt runtime (make-prebuilt.sh) is
# this script's output for the simulator.
#
# The flags are build-direct.sh's for the runtime (release: -O -wmo, Yoga -O2 / nn_grid -Os; debug: -Onone -g). A release
# compiles from a fixed-length path, /private/tmp/nn-runtime-<key>-<checkout> (a link to this ios/ folder, fixedRoot below): swiftc keeps
# #filePath as given (-file-prefix-map maps debug info, not #filePath), and -O code holds each trap site's path length
# as an immediate, so a checkout 4 characters longer made other instructions. From the fixed path a prebuilt framework
# and a local build of the same sources and Xcode are the same objects but __swift_modhash, wherever the package is
#; -file-prefix-map still maps the path out of debug info.
#
# Env: NN_PLATFORM sim|device, NN_CONFIG debug|release, NN_MIN_IOS (17.0: the runtime's deployment target; an app with
#      a higher one links it as it links any library), NN_NO_CAMERA=1, NN_TEST_HOOKS=1, NN_DIAGNOSTICS=1 (as
#      build-direct.sh), NN_CACHE_DIR (as build-direct.sh), NN_RUNTIME_OUT (a folder to write NNRuntime.framework into,
#      instead of the cache: make-prebuilt.sh), NN_TEST_HOLD_FILE (as build-direct.sh: a fresh runtime is published once
#      this file exists).
# Last stdout line: NN_RUNTIME_RESULT {"framework": "...", "key": "...", "cached": bool, "ms": N}
set -euo pipefail

IOS="$(realpath "$(dirname "$0")/..")"
YOGA="$IOS/Vendor/yoga"
PLATFORM="${NN_PLATFORM:-sim}"
CONFIG="${NN_CONFIG:-debug}"
MIN_IOS="${NN_MIN_IOS:-17.0}"
case "$MIN_IOS" in ''|*[!0-9.]*) echo "NN_MIN_IOS: digits and periods only" >&2; exit 2 ;; esac
CACHE="${NN_CACHE_DIR:-${NN_HOME:-$HOME/.next-native}/cache/ios}"
NCPU="$(sysctl -n hw.ncpu)"

case "$PLATFORM" in
  sim) SDKNAME=iphonesimulator; TARGET="arm64-apple-ios$MIN_IOS-simulator"; TRIPLE=arm64-apple-ios-simulator ;;
  device) SDKNAME=iphoneos; TARGET="arm64-apple-ios$MIN_IOS"; TRIPLE=arm64-apple-ios ;;
  *) echo "NN_PLATFORM must be sim or device" >&2; exit 2 ;;
esac
# the runtime's half of build-direct.sh's OPT (its linker flags belong to the app's link)
case "$CONFIG" in
  debug) OPT=(-Onone -g -DDEBUG "-j$NCPU") ;;
  release) OPT=(-O -wmo); [ "${NN_NO_CAMERA:-}" = 1 ] && OPT+=(-DNN_NO_CAMERA) ;;
  *) echo "NN_CONFIG must be debug or release" >&2; exit 2 ;;
esac
[ "${NN_TEST_HOOKS:-}" = 1 ] && OPT+=(-DNN_TEST_HOOKS)
if [ "$CONFIG" = release ] && [ "${NN_DIAGNOSTICS:-}" != 1 ] && [ "${NN_TEST_HOOKS:-}" != 1 ]; then OPT+=(-DNN_STRIP_DIAGNOSTICS); fi

now() { perl -MTime::HiRes=time -e 'printf "%d", time * 1000'; }
T0=$(now)
SDK="$(xcrun --sdk $SDKNAME --show-sdk-path)"
mkdir -p "$CACHE"

SOURCES=()
while IFS= read -r f; do SOURCES+=("$f"); done < <(find "$IOS/Runtime" -name '*.swift' ! -path "$IOS/Runtime/App/main.swift" | sort)
SOURCES+=("$IOS/Link/NNAppLink.swift")
# the package's path, out of #file strings and debug info: /next-native/ios in every build
MAP=(-file-prefix-map "$IOS=/next-native/ios")
CXXFLAGS="-std=c++20 -O2 -fno-rtti -fexceptions -fvisibility=hidden -fno-omit-frame-pointer -DNDEBUG"
# Keep the path a single argument in the xargs workers, even for debug sources staged under a spaced TMPDIR.
CXXMAP="-ffile-prefix-map=$IOS=/next-native/ios"
NNGRID_FLAGS="-Os" # as build-direct.sh
SWIFTFLAGS=(-target "$TARGET" -sdk "$SDK" -swift-version 5 -module-name NNRuntime -parse-as-library "${OPT[@]}" "${MAP[@]}"
  -I "$YOGA" -Xcc "-I$YOGA")
# Keyed by content (file names relative to the package, contents, flags without this checkout's path, the compilers)
KEY=$( { echo "layout 2: an archive of the objects"; (cd "$IOS" && shasum Link/NNAppLink.swift $(cd "$IOS" && find Runtime -name '*.swift' ! -path Runtime/App/main.swift | sort) && find Vendor/yoga/yoga -type f | sort | xargs shasum)
  flags="${SWIFTFLAGS[*]} $CXXFLAGS $CXXMAP $NNGRID_FLAGS"; echo "${flags//"$IOS"/<ios>}"
  xcrun swiftc --version 2>&1 | head -1; xcrun clang --version | head -1; } | shasum | cut -c1-16)

if [ -n "${NN_RUNTIME_OUT:-}" ]; then DEST="$NN_RUNTIME_OUT"; else DEST="$CACHE/runtime-$PLATFORM-$CONFIG-$KEY"; fi
# fixedRoot <dir> <key>: /private/tmp/nn-runtime-<key>-<checkout>, a link to <dir> that this user owns; "" when that is not
# possible (another user's entry: /private/tmp is sticky, nobody else can then replace ours). <checkout>: 8 hex of <dir>,
# so two checkouts building at once each read their own (one shared link was re-pointed under a running build), and
# every name has the same length (as runtime.ts fixedRuntimeRoot)
fixedRoot() {
  local link; link="/private/tmp/nn-runtime-$2-$(printf %s "$1" | shasum -a 256 | cut -c1-8)"
  local tmp="$link.$$"
  rm -f "$tmp"; ln -s "$1" "$tmp" 2>/dev/null && perl -e 'rename($ARGV[0], $ARGV[1]) or exit 1' "$tmp" "$link" 2>/dev/null || rm -f "$tmp"
  if [ -L "$link" ] && [ "$(stat -f %u "$link")" = "$(id -u)" ] && [ "$(readlink "$link")" = "$1" ]; then echo "$link"; fi
}
FW="$DEST/NNRuntime.framework"
if [ -z "${NN_RUNTIME_OUT:-}" ] && [ -f "$FW/NNRuntime" ]; then
  [ -z "$(find "$DEST" -maxdepth 0 -mmin +60 2>/dev/null)" ] || touch "$DEST" 2>/dev/null || true # last use (cache cap)
  echo "NN_RUNTIME_RESULT {\"framework\": \"$FW\", \"key\": \"$KEY\", \"cached\": true, \"ms\": $(( $(now) - T0 ))}"
  exit 0
fi

# build-direct.sh captures stdout for NN_RUNTIME_RESULT. Tell the CLI about a miss before compiling.
if [ "${NN_BUILD_PROGRESS:-}" = 1 ]; then echo NN_RUNTIME_COMPILE >&2; fi

if [ "$CONFIG" = release ]; then
  ROOT="$(fixedRoot "$IOS" "$KEY")"
  [ -n "$ROOT" ] || { echo "build-runtime.sh: /private/tmp/nn-runtime-$KEY-… is not this user's link: compiling from $IOS (the objects then hold its path length)" >&2; ROOT=$IOS; }
  # the same files, by the fixed path
  YOGA="$ROOT/Vendor/yoga"; SOURCES=("${SOURCES[@]/#"$IOS"/$ROOT}")
  CXXMAP="${CXXMAP//"$IOS"/$ROOT}"; SWIFTFLAGS=("${SWIFTFLAGS[@]//"$IOS"/$ROOT}")
fi
STAGE="$(mktemp -d "$CACHE/runtime.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/yoga" "$STAGE/out/NNRuntime.framework/Modules/NNRuntime.swiftmodule"
export YOGA SDKNAME TARGET SDK CXXFLAGS CXXMAP NNGRID_FLAGS STAGE
(cd "$YOGA" && find yoga -name '*.cpp') | xargs -P "$NCPU" -n 1 sh -c \
  'case "$0" in yoga/nngrid/*) f=$NNGRID_FLAGS;; *) f=;; esac; xcrun --sdk $SDKNAME clang++ -target $TARGET -isysroot "$SDK" $CXXFLAGS "$CXXMAP" $f -I"$YOGA" -c "$YOGA/$0" -o "$STAGE/yoga/$(echo "$0" | tr / _).o"'
T1=$(now)
MOD="$STAGE/out/NNRuntime.framework/Modules/NNRuntime.swiftmodule/$TRIPLE"
(cd "$STAGE" && xcrun --sdk $SDKNAME swiftc "${SWIFTFLAGS[@]}" -emit-library -static -o "$STAGE/swift.a" \
  -emit-module -emit-module-path "$MOD.swiftmodule" "${SOURCES[@]}")
rm -f "$MOD.abi.json" "$MOD.swiftsourceinfo"
T2=$(now)
# the Swift objects and Yoga's in one archive, members in a fixed order (-D: no timestamps, uid / gid 0)
xcrun libtool -static -D -o "$STAGE/out/NNRuntime.framework/NNRuntime" "$STAGE/swift.a" "$STAGE"/yoga/*.o 2>/dev/null
case "$PLATFORM" in sim) PLAT=iPhoneSimulator ;; device) PLAT=iPhoneOS ;; esac
if [ -n "${NN_TEST_HOLD_FILE:-}" ]; then while [ ! -e "$NN_TEST_HOLD_FILE" ]; do sleep 0.05; done; fi # (test-cache-race.sh)
cat > "$STAGE/out/NNRuntime.framework/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleExecutable</key><string>NNRuntime</string>
	<key>CFBundleIdentifier</key><string>dev.nextnative.NNRuntime</string>
	<key>CFBundleName</key><string>NNRuntime</string>
	<key>CFBundlePackageType</key><string>FMWK</string>
	<key>CFBundleSupportedPlatforms</key><array><string>$PLAT</string></array>
	<key>MinimumOSVersion</key><string>$MIN_IOS</string>
	<key>NNRuntimeKey</key><string>$KEY</string>
</dict>
</plist>
PLIST
if [ -n "${NN_RUNTIME_OUT:-}" ]; then mkdir -p "$DEST"; rm -rf "$FW"; mv "$STAGE/out/NNRuntime.framework" "$FW"
# an entry appears whole (one rename of the folder); when another build published it first (rename fails: not empty),
# that one is the same bytes
else perl -e 'rename($ARGV[0], $ARGV[1])' "$STAGE/out" "$DEST" || true; fi
echo "NN_RUNTIME_RESULT {\"framework\": \"$FW\", \"key\": \"$KEY\", \"cached\": false, \"ms\": $(( $(now) - T0 )), \"steps\": {\"yoga\": $((T1 - T0)), \"swift\": $((T2 - T1)), \"archive\": $(( $(now) - T2 ))}}"
