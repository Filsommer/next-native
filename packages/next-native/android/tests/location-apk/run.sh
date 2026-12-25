#!/bin/bash
# bash android/tests/location-apk/run.sh -s <locked emulator serial>. Temporarily replaces the
# emulator's location providers. The app removes them before finishing and the shell on interruption.
set -euo pipefail
cd "$(dirname "$0")"
[[ ${1:-} = -s && ${2:-} =~ ^emulator-[0-9]+$ ]] || { echo "expected -s <locked emulator serial>" >&2; exit 2; }
sdk=${ANDROID_HOME:-$HOME/Library/Android/sdk}
adb=("$sdk/platform-tools/adb" -s "$2")
id=dev.nextnative.kit.phonecheckfixes
out=$(mktemp -d)
cleanup() {
  if [ "${installed:-}" = yes ]; then
    "${adb[@]}" shell am force-stop "$id"
    if [ "${done:-}" != yes ]; then
      for p in gps network fused; do "${adb[@]}" shell cmd location providers remove-test-provider "$p" || true; done
    fi
    "${adb[@]}" uninstall "$id"
  fi
  rm -rf "$out"
}
trap cleanup EXIT
jars=$(bash ../yoga-fixtures/run.sh --jar | tail -1)
bt=$(ls -d "$sdk"/build-tools/* | sort -V | tail -1)
platform=$(ls "$sdk"/platforms/android-*/android.jar | sort -V | tail -1)
mkdir -p "$out/classes" "$out/dex"
javac -cp "$platform:$jars" -d "$out/classes" Check.java
"$bt/aapt2" link -I "$platform" --manifest AndroidManifest.xml -o "$out/base.apk"
"$bt/d8" --min-api 29 --lib "$platform" --output "$out/dex" "${jars%%:*}" "${jars#*:}" "$out"/classes/dev/nextnative/kit/phonecheckfixes/*.class
OUT_DIR="$out" node --input-type=module <<'JS'
import {findToolchain} from '../../scripts/toolchain.mjs';
import {assembleApk} from '../../scripts/build-direct.mjs';
const dir = process.env.OUT_DIR;
await assembleApk(findToolchain(), {base: dir+'/base.apk', stageDir: dir+'/dex', out: dir+'/test.apk', minSdk: 29, v4: false, release: false});
JS

test -z "$("${adb[@]}" shell pm path "$id")"
"${adb[@]}" install -t "$out/test.apk"
installed=yes
"${adb[@]}" shell appops set "$id" android:mock_location allow
"${adb[@]}" shell am start -W -n "$id/.Check" >/dev/null
pid=$("${adb[@]}" shell pidof "$id")
"${adb[@]}" shell input keyevent HOME
sleep 1
for p in ACCESS_COARSE_LOCATION ACCESS_FINE_LOCATION; do "${adb[@]}" shell pm grant "$id" "android.permission.$p"; done
"${adb[@]}" shell am start -W -n "$id/.Check" >/dev/null
test "$pid" = "$("${adb[@]}" shell pidof "$id")"
for i in {1..45}; do
  log=$("${adb[@]}" logcat --pid="$pid" -d -v raw -s NNLocationCheck:I | tr -d '\r')
  if grep -q '^done$' <<<"$log"; then done=yes; break; fi
  sleep 1
done
echo "$log"
test "${done:-}" = yes
grep -q '^resume denied$' <<<"$log"
grep -q '^resume granted$' <<<"$log"
grep -q '^fix 1 ' <<<"$log"
grep -q '^fix 2 ' <<<"$log"
