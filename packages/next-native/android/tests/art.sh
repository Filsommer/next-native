#!/bin/bash
# The core's harness on ART: the same Flight and Style checks as run.sh and the same golden dumps, run with dalvikvm on
# an adb device or emulator (no APK, no install). The dumps must equal golden/goldens.sha256, i.e. the host's and
# Swift's bytes. For the emulator now and the USB phone later. And the cookie vectors
# (CookiesTests.kt), whose java.* is ART's libcore here.
# Usage: android/tests/art.sh [-s <serial>] [--bench]
#   ANDROID_HOME   SDK (default ~/Library/Android/sdk): adb, the newest build-tools' d8, the newest platform's android.jar
#   NN_DEVICE_LOCK a lock directory taken (mkdir, polled every 0.2 s) only while the device is used, with an owner file
#                  (NN_DEVICE_LOCK_OWNER: its text)
set -euo pipefail
source "$(cd "$(dirname "$0")" && pwd)/lib.sh"

serial=()
bench=""
while [ $# -gt 0 ]; do
  case "$1" in
    -s) serial=(-s "$2"); shift 2 ;;
    --bench) bench=--bench; shift ;;
    *) echo "usage: $0 [-s <serial>] [--bench]" >&2; exit 2 ;;
  esac
done
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
adb=("$sdk/platform-tools/adb" ${serial[@]+"${serial[@]}"})
bt="$(ls -d "$sdk"/build-tools/* | sort -V | tail -1)"
android_jar="$(ls "$sdk"/platforms/android-*/android.jar | sort -V | tail -1)"
dev=/data/local/tmp/nn-core-tests

nn_compile
for entry in "${NN_CAPTURE_SETS[@]}"; do
  [ -f "$out/flight-${entry%%:*}/cases.json" ] || nn_reference "${entry#*:}" "$out/flight-${entry%%:*}" >/dev/null
done

# One dex: core + harness + kotlin-stdlib.
stage="$out/art"
rm -rf "$stage"
mkdir -p "$stage/dex" "$stage/out"
nn_memory_guard
IFS=: read -r -a classpath <<< "$NN_CP"
"$bt/d8" --release --min-api 29 --lib "$android_jar" --output "$stage/dex" "${classpath[@]}" 2>&1 | grep -v '^Warning' || true
mv "$stage/dex/classes.dex" "$stage/nn.dex"
rmdir "$stage/dex"

# Inputs in repo layout, the make-reference outputs with device paths.
mkdir -p "$stage/repo/docs/research/spikes/flight" "$stage/repo/packages/next-native/ios/Tests/Flight/captures" "$stage/repo/packages/next-native/ios/Tests/Style"
cp -R "$repo/docs/research/spikes/flight/captures" "$stage/repo/docs/research/spikes/flight/"
# NEXT-16.4-ONLY: the next-16.4* sets, here and in the three lists below
cp -R "$pkg/ios/Tests/Flight/captures/next-16.4" "$pkg/ios/Tests/Flight/captures/next-16.4-cache" "$pkg/ios/Tests/Flight/captures/next-16.4.3" \
  "$pkg/ios/Tests/Flight/captures/next-16.4.3-cache" "$pkg/ios/Tests/Flight/captures/next-16.5" "$pkg/ios/Tests/Flight/captures/next-16.5-cache" \
  "$stage/repo/packages/next-native/ios/Tests/Flight/captures/"
cp -R "$pkg/ios/Tests/Flight/fixtures" "$stage/repo/packages/next-native/ios/Tests/Flight/"
cp -R "$pkg/ios/Tests/Style/fixtures" "$stage/repo/packages/next-native/ios/Tests/Style/"
for entry in "${NN_CAPTURE_SETS[@]}"; do
  name="${entry%%:*}"
  mkdir -p "$stage/out/flight-$name"
  cp -R "$out/flight-$name/ref" "$out/flight-$name/module-map.json" "$stage/out/flight-$name/"
  sed "s#$repo#$dev/repo#g" "$out/flight-$name/cases.json" > "$stage/out/flight-$name/cases.json"
done
cat > "$stage/run.sh" <<EOF
#!/system/bin/sh
D=$dev
R=\$D/repo/packages/next-native
export ANDROID_DATA=\$D/data
mkdir -p \$D/data/dalvik-cache
VM="dalvikvm -Xmx512m -Xss8m -cp \$D/nn.dex"
echo "device: \$(getprop ro.product.model), API \$(getprop ro.build.version.sdk), \$(getprop ro.product.cpu.abi)"
for s in next-16.3:\$D/repo/docs/research/spikes/flight/captures next-16.4:\$R/ios/Tests/Flight/captures/next-16.4 next-16.4-cache:\$R/ios/Tests/Flight/captures/next-16.4-cache \\
  next-16.4.3:\$R/ios/Tests/Flight/captures/next-16.4.3 next-16.4.3-cache:\$R/ios/Tests/Flight/captures/next-16.4.3-cache \\
  next-16.5:\$R/ios/Tests/Flight/captures/next-16.5 next-16.5-cache:\$R/ios/Tests/Flight/captures/next-16.5-cache; do
  name=\${s%%:*}
  echo "== Flight \$name"
  \$VM FlightTests \${s#*:} \$D/out/flight-\$name \$R/ios/Tests/Flight/fixtures $bench || echo "FAILED: Flight \$name"
done
echo "== Style"
\$VM StyleTests \$R/ios/Tests/Style/fixtures || echo "FAILED: Style"
echo "== Cookies"
mkdir -p \$D/tmp
\$VM -Djava.io.tmpdir=\$D/tmp CookiesTestsKt || echo "FAILED: Cookies"
\$VM GoldenDump \$D/golden \$R/ios/Tests/Style/fixtures \$R/ios/Tests/Flight/fixtures \$D/out/flight-next-16.4 \\
  next-16.3 \$D/repo/docs/research/spikes/flight/captures \$D/out/flight-next-16.3 \\
  next-16.4 \$R/ios/Tests/Flight/captures/next-16.4 \$D/out/flight-next-16.4 \\
  next-16.4-cache \$R/ios/Tests/Flight/captures/next-16.4-cache \$D/out/flight-next-16.4-cache \\
  next-16.4.3 \$R/ios/Tests/Flight/captures/next-16.4.3 \$D/out/flight-next-16.4.3 \\
  next-16.4.3-cache \$R/ios/Tests/Flight/captures/next-16.4.3-cache \$D/out/flight-next-16.4.3-cache \\
  next-16.5 \$R/ios/Tests/Flight/captures/next-16.5 \$D/out/flight-next-16.5 \\
  next-16.5-cache \$R/ios/Tests/Flight/captures/next-16.5-cache \$D/out/flight-next-16.5-cache || echo "FAILED: GoldenDump"
EOF

if [ -n "${NN_DEVICE_LOCK:-}" ]; then
  until mkdir "$NN_DEVICE_LOCK" 2>/dev/null; do sleep 0.2; done
  echo "${NN_DEVICE_LOCK_OWNER:-android/tests/art.sh} pid $$ $(date)" > "$NN_DEVICE_LOCK/owner"
  trap 'rm -rf "$NN_DEVICE_LOCK"' EXIT
fi
"${adb[@]}" shell rm -rf "$dev"
"${adb[@]}" push "$stage" "$dev" > /dev/null
"${adb[@]}" shell sh "$dev/run.sh" | tee "$stage/device.log"
rm -rf "$stage/golden"
"${adb[@]}" pull "$dev/golden" "$stage/golden" > /dev/null
"${adb[@]}" shell rm -rf "$dev"
if [ -n "${NN_DEVICE_LOCK:-}" ]; then rm -rf "$NN_DEVICE_LOCK"; trap - EXIT; fi

status=0
grep -q '^FAILED' "$stage/device.log" && status=1
(cd "$stage/golden" && shasum -a 256 flight.jsonl styles.jsonl) > "$stage/goldens.sha256"
if cmp -s "$stage/goldens.sha256" "$here/golden/goldens.sha256"; then
  echo "ART golden dumps match ${here#"$repo/"}/golden/goldens.sha256"
else
  status=1
  echo "ART GOLDEN DUMPS DIFFER from the manifest (dumps in $stage/golden)"
  diff "$here/golden/goldens.sha256" "$stage/goldens.sha256" || true
fi
exit "$status"
