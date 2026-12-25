#!/bin/bash
# @next-native/core/auth getAppleCredentialState on iOS: modules/apple-sign-in/ios/
# AppleSignInModule.swift as it ships, built into a simulator command-line tool. Fails when Apple's NotFound (state 2
# with an AuthorizationError) rejects instead of resolving 'notFound', or when the live call does not resolve.
# Usage: ios/Tests/AppleSignIn/run.sh <booted simulator udid>   (NN_APPLE_SIGN_IN_SOURCE: another module source)
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
sim="${1:?usage: run.sh <booted simulator udid>}"
src="${NN_APPLE_SIGN_IN_SOURCE:-$here/../../../modules/apple-sign-in/ios/AppleSignInModule.swift}"
out="$(mktemp -d "${TMPDIR:-/tmp}/nn-apple-sign-in-tests.XXXXXX")"
trap 'rm -rf "$out"' EXIT
sdk="$(xcrun --sdk iphonesimulator --show-sdk-path)"
printf '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>dev.nextnative.asitest</string><key>NNSignIn</key><dict><key>apple</key><true/></dict></dict></plist>\n' > "$out/info.plist"
xcrun --sdk iphonesimulator swiftc -target arm64-apple-ios17.0-simulator -sdk "$sdk" -O -module-name asi "$here/main.swift" "$here/stubs.swift" "$src" \
  -o "$out/asi" -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$out/info.plist" || exit 1
codesign -s - --force "$out/asi" 2>/dev/null || exit 1
perl -e 'alarm 90; exec @ARGV' xcrun simctl spawn "$sim" "$out/asi"
