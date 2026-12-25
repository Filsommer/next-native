#!/bin/bash
# Builds ios/Tests/YogaFixtures/main.swift with the whole runtime (Runtime + Vendor/yoga) as a Mac Catalyst binary (no
# simulator: memory dom-tests-on-catalyst; the probe of) and
# runs it: run.sh <out dir> <spec.json> <dump.txt>. The binary is cached in <out dir> by its sources' hash (Yoga's
# objects by Yoga's sources), so an unchanged runtime costs only the hashing.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
ios="$(cd "$here/../.." && pwd)"
out="$1"; spec="$2"; dump="$3"
export DEVELOPER_DIR="${DEVELOPER_DIR:-$(xcode-select -p)}"
target=arm64-apple-ios17.0-macabi
sdk="$(xcrun --sdk macosx --show-sdk-path)"
yoga="$ios/Vendor/yoga"
mkdir -p "$out"
hashof() { find "$@" -type f \( -name '*.swift' -o -name '*.cpp' -o -name '*.h' -o -name '*.modulemap' \) -print0 | LC_ALL=C sort -z | xargs -0 shasum | shasum | cut -c1-12; }
ykey="$(hashof "$yoga")"
ylib="$out/yoga-$ykey.a"
if [ ! -f "$ylib" ]; then
  rm -rf "$out/yoga-obj"; mkdir -p "$out/yoga-obj"
  export yoga out target sdk
  (cd "$yoga" && find yoga -name '*.cpp') | xargs -P "${NN_JOBS:-8}" -n 1 sh -c \
    'xcrun --sdk macosx clang++ -target $target -isysroot "$sdk" -std=c++20 -O2 -fno-rtti -fexceptions -fvisibility=hidden -DNDEBUG -I"$yoga" -c "$yoga/$0" -o "$out/yoga-obj/$(echo "$0" | tr / _).o"'
  xcrun libtool -static -o "$ylib.tmp" "$out/yoga-obj"/*.o 2>/dev/null && mv "$ylib.tmp" "$ylib"
  rm -rf "$out/yoga-obj"
fi
key="$( (echo "$ykey $DEVELOPER_DIR"; hashof "$ios/Runtime" "$here") | shasum | cut -c1-12)"
bin="$out/yoga-fixtures-$key"
if [ ! -x "$bin" ]; then
  t0=$SECONDS
  rm -rf "$out/rt"; rsync -a "$ios/Runtime/" "$out/rt/"
  # what Mac Catalyst lacks (catalyst-spec.sh's edits): a tab bar trait, UIUpdateLink
  sed -i '' '/traits.verticalBarEdge/d' "$out/rt/Navigation/NNTabBarHost.swift"
  sed -i '' 's/UIUpdateLink/NNStubLink/g; s/UIUpdateInfo/NNStubInfo/g' "$out/rt/Dev/NNFrameProbe.swift" "$out/rt/Dev/NNHighlight.swift"
  cat > "$out/stub.swift" <<'S'
import UIKit
final class NNStubLink: NSObject {
  enum Phase { case beforeCATransactionCommit, afterCATransactionCommit }
  init(view: UIView) {}
  init(windowScene: UIWindowScene) {}
  func addAction(to: Phase, target: Any, selector: Selector) {}
  var isEnabled = false
  var preferredFrameRateRange = CAFrameRateRange.default
  var requiresContinuousUpdates = false
}
final class NNStubInfo: NSObject { var completionDeadlineTime = 0.0; var modelTime = 0.0 }
let nnGeneratedModules: [NNModule.Type] = []
let nnGeneratedOverrides: [String: NNOverrideFactory] = [:]
S
  sources=()
  while IFS= read -r f; do sources+=("$f"); done < <(find "$out/rt" -name '*.swift' ! -path '*/App/main.swift' | LC_ALL=C sort)
  if ! xcrun --sdk macosx swiftc -target $target -sdk "$sdk" -swift-version 5 -module-name NNYogaFixtures -Onone -j"${NN_JOBS:-8}" \
    -I "$yoga" -Xcc "-I$yoga" "$ylib" -lc++ -suppress-warnings \
    -Fsystem "$sdk/System/iOSSupport/System/Library/Frameworks" -I "$sdk/System/iOSSupport/usr/include" -L "$sdk/System/iOSSupport/usr/lib" \
    "$out/stub.swift" "${sources[@]}" "$here/main.swift" -o "$bin.tmp" > "$out/build.log" 2>&1; then
    echo "yoga-fixtures: the Catalyst build failed ($out/build.log):" >&2; grep -E 'error' "$out/build.log" | head -20 >&2; exit 1
  fi
  mv "$bin.tmp" "$bin"; rm -rf "$out/rt"
  find "$out" -maxdepth 1 -name 'yoga-fixtures-*' ! -name "$(basename "$bin")" -delete
  echo "swift (Catalyst) build: $((SECONDS - t0)) s"
fi
"$bin" "$spec" "$dump"
