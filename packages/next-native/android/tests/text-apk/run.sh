#!/bin/bash
# Android text checks that need real fonts (ART: app_process and the host JVM have no system font map on the Android 37
# image): text-apk/*.kt built into a minimal APK of this tree's runtime (apk.mjs), installed on the device given, started,
# the lines read from logcat (tag NNTextChecks), uninstalled. Exit 1 on a failure.
# Usage: android/tests/text-apk/run.sh -s <serial>   (a pool emulator under its lock:)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
[ "${1:-}" = -s ] && [ -n "${2:-}" ] || { echo "usage: $0 -s <serial>" >&2; exit 2; }
adb=("${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb" -s "$2")
out="${NN_TEXT_APK_OUT:-${TMPDIR:-/tmp}/nn-text-apk}"; mkdir -p "$out/cache"
id=dev.nextnative.kit.textchecks
node "$here/apk.mjs" "$here/../.." "$out/text-checks.apk" "$out/cache" > "$out/build.log" 2>&1 || { tail -30 "$out/build.log" >&2; exit 1; }
"${adb[@]}" install -r -t "$out/text-checks.apk" > /dev/null
trap '"${adb[@]}" uninstall "$id" > /dev/null 2>&1 || true' EXIT
"${adb[@]}" logcat -c
"${adb[@]}" shell am start -W -n "$id/dev.nextnative.tests.text.TextChecksActivity" > /dev/null
res=""
for _ in $(seq 1 120); do
  res=$("${adb[@]}" logcat -d -v raw -s NNTextChecks:I | tr -d '\r' | grep -v '^-----' || true)
  echo "$res" | grep -qE '^(done|error)' && break; sleep 1
done
echo "$res"
echo "$res" | grep -q '^done 0$'
