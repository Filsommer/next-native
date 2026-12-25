#!/bin/bash
# lottie-ios as a static library for a splash Lottie animation (src/cli/ios/lottie.ts; only apps whose
# next-native.config.json splash.animation is a Lottie JSON link it): the pinned release's sources (one Swift module, its
# dependencies embedded) compiled once per platform with one swiftc -wmo into $NN_CACHE_DIR/lottie-<version>-<platform>-<key>/
# (libLottie.a + Lottie.swiftmodule), shared by every app and checkout on the machine.
#
# Usage: build-lottie.sh sim|device [min iOS, default 17.0]. Last stdout line: the directory.
set -euo pipefail
PLATFORM="${1:?sim or device}"
MIN_IOS="${2:-17.0}"
VERSION=4.6.1
URL="https://codeload.github.com/airbnb/lottie-ios/tar.gz/refs/tags/$VERSION"
SHA256=0fed91aab41885e6546dd3379b8ccb28953067fb383997129ee360f8e808f957
CACHE="${NN_CACHE_DIR:-${NN_HOME:-$HOME/.next-native}/cache/ios}"
case "$PLATFORM" in
  sim) SDKNAME=iphonesimulator; TARGET="arm64-apple-ios$MIN_IOS-simulator" ;;
  device) SDKNAME=iphoneos; TARGET="arm64-apple-ios$MIN_IOS" ;;
  *) echo "sim or device" >&2; exit 2 ;;
esac
SDK="$(xcrun --sdk $SDKNAME --show-sdk-path)"
KEY=$( { echo "$VERSION $TARGET $SDK"; xcrun swiftc --version 2>&1 | head -1; } | shasum | cut -c1-12)
OUT="$CACHE/lottie-$VERSION-$PLATFORM-$KEY"
if [ -f "$OUT/libLottie.a" ] && [ -d "$OUT/Lottie.swiftmodule" ]; then echo "$OUT"; exit 0; fi

mkdir -p "$CACHE"
SRC="$CACHE/lottie-ios-$VERSION-src"
if [ ! -d "$SRC/Sources" ]; then
  TGZ="$(mktemp "$CACHE/lottie.XXXXXX")"
  curl -fsSL --retry 3 -o "$TGZ" "$URL"
  echo "$SHA256  $TGZ" | shasum -a 256 -c - >/dev/null || { rm -f "$TGZ"; echo "lottie-ios $VERSION: checksum mismatch" >&2; exit 1; }
  TMP="$(mktemp -d "$CACHE/lottie-src.XXXXXX")"
  tar xzf "$TGZ" -C "$TMP" --strip-components 1 "lottie-ios-$VERSION/Sources"
  rm -f "$TGZ"
  # (another build may have unpacked it meanwhile, and compile from it: kept, never replaced, as below)
  if [ -d "$SRC/Sources" ]; then rm -rf "$TMP"; else rm -rf "$SRC"; mv "$TMP" "$SRC"; fi
fi
STAGE="$(mktemp -d "$CACHE/lottie-build.XXXXXX")"
SOURCES=()
while IFS= read -r f; do SOURCES+=("$f"); done < <(find "$SRC/Sources" -name '*.swift' | sort)
xcrun --sdk $SDKNAME swiftc -target "$TARGET" -sdk "$SDK" -swift-version 5 -module-name Lottie -parse-as-library \
  -O -wmo -whole-module-optimization -num-threads "$(sysctl -n hw.ncpu)" -suppress-warnings \
  -emit-library -static -o "$STAGE/libLottie.a" -emit-module -emit-module-path "$STAGE/Lottie.swiftmodule/arm64-apple-ios$([ "$PLATFORM" = sim ] && echo -simulator).swiftmodule" \
  "${SOURCES[@]}"
# A complete entry another build published meanwhile stays: ld may be linking its libLottie.a, and fails a link whose
# input changed during it (build-direct.sh publish)
if [ -f "$OUT/libLottie.a" ] && [ -d "$OUT/Lottie.swiftmodule" ]; then rm -rf "$STAGE"; else rm -rf "$OUT"; mv "$STAGE" "$OUT"; fi
echo "$OUT"
