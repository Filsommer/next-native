#!/bin/bash
# @next-native/core/secure-store on iOS between apps that share a Keychain access group:
# modules/secure-store/ios/SecureStoreModule.swift as it ships, built into two simulator command-line tools with
# their own bundle ids (Info.plist section) and one shared keychain-access-groups entry (as an app's package.json
# "next-native".ios.entitlements or a native package declares it; new items go to that group). Each "install" is a
# fresh home folder (the module's install marker lives in Application Support). Fails when one app reads, overwrites
# or clears the other's values, or when an app's reinstall leaves its own.
# Usage: ios/Tests/SecureStore/run.sh <booted simulator udid>   (NN_SECURE_STORE_SOURCE: another module source)
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
sim="${1:?usage: run.sh <booted simulator udid>}"
src="${NN_SECURE_STORE_SOURCE:-$here/../../../modules/secure-store/ios/SecureStoreModule.swift}"
out="$(mktemp -d "${TMPDIR:-/tmp}/nn-secure-store-tests.XXXXXX")"
trap 'rm -rf "$out"' EXIT
sdk="$(xcrun --sdk iphonesimulator --show-sdk-path)"
group=dev.nextnative.sstest.shared
for app in a b; do
  id=dev.nextnative.sstest.$app
  printf '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>%s</string></dict></plist>\n' $id > "$out/info-$app.plist"
  printf '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>application-identifier</key><string>%s</string><key>keychain-access-groups</key><array><string>%s</string></array></dict></plist>\n' $id $group > "$out/ent-$app.plist"
  xcrun --sdk iphonesimulator swiftc -target arm64-apple-ios17.0-simulator -sdk "$sdk" -O -module-name ss "$here/main.swift" "$here/stubs.swift" "$src" \
    -o "$out/ss-$app" -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$out/info-$app.plist" \
    -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __entitlements -Xlinker "$out/ent-$app.plist" || exit 1
  codesign -s - --force "$out/ss-$app" 2>/dev/null || exit 1
done
fails=0; n=0
# ss <app> <install> <args>: the app's tool with that install's home folder
ss() { local app=$1 home="$out/home-$1-$2"; shift 2; mkdir -p "$home"
  SIMCTL_CHILD_HOME="$home" SIMCTL_CHILD_CFFIXED_USER_HOME="$home" xcrun simctl spawn "$sim" "$out/ss-$app" "$@" 2>&1; }
expect() { n=$((n + 1)); local want=$1 what=$2; shift 2; local got; got="$(ss "$@" | tail -1)"
  if [ "$got" = "$want" ]; then echo "ok   $what: $got"; else echo "FAIL $what: got '$got', want '$want'"; fails=$((fails + 1)); fi; }
ss a 0 wipe >/dev/null; ss b 0 wipe >/dev/null
expect "getItem other: null" "b installed (first call clears b's leftovers)" b 1 getItem other
expect "setItem token: null" "a installed, stores its token" a 1 setItem token secret-A
expect "getItem token: null" "b does not read a's token" b 1 getItem token
expect "setItem token: null" "b stores its own token under the same key" b 1 setItem token secret-B
expect "getItem token: secret-A" "a still reads its own token" a 1 getItem token
expect "getItem other: null" "b reinstalled (its first call clears b's leftovers)" b 2 getItem other
expect "getItem token: secret-A" "a's token survives b's reinstall" a 1 getItem token
expect "getItem token: null" "b's own token went with its reinstall" b 2 getItem token
ss b 2 setItem token secret-B2 >/dev/null
expect "getItem token: null" "a reinstalled: its own token is gone" a 2 getItem token
expect "getItem token: secret-B2" "b's token survives a's reinstall" b 2 getItem token
echo "items in the shared group:"; ss a 2 items | sed 's/^/  /'
ss a 2 wipe >/dev/null; ss b 2 wipe >/dev/null
echo "secure-store: $((n - fails))/$n passed"
[ "$fails" = 0 ]
