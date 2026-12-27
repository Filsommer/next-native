#!/bin/bash
# Checks on real framework Views (views/*.kt), on an adb device or emulator with app_process: no APK, no install. The jar
# is yoga-fixtures' (the whole runtime + the host checks + views/, cached by the sources' hash).
# Usage: android/tests/views.sh -s <serial>     (ANDROID_HOME: the SDK; NN_YOGA_FIXTURES_OUT: the jar's folder;
#        NN_VIEWS="MediaTexture …": only those checks)
# Real EditText in app_process needs a test font map and a restricted context. On an API 37 emulator, run
# NN_VIEWS="ImplicitSubmission VirtualFormFocus ControlFocusLifetime ControlledComposition" bash android/tests/views.sh -s <serial>
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
[ "${1:-}" = -s ] && [ -n "${2:-}" ] || { echo "usage: $0 -s <serial>" >&2; exit 2; }
serial="$2"
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
adb=("$sdk/platform-tools/adb" -s "$serial")
jars="$(bash "$here/yoga-fixtures/run.sh" --jar | tail -1)" # jar:kotlin-stdlib
bt="$(ls -d "$sdk"/build-tools/* | sort -V | tail -1)"
android_jar="$(ls "$sdk"/platforms/android-*/android.jar | sort -V | tail -1)"
stage="$(mktemp -d "${TMPDIR:-/tmp}/nn-views.XXXXXX")"
dev="/data/local/tmp/nn-views-$$"
trap 'rm -rf "$stage"; "${adb[@]}" shell rm -rf "$dev" >/dev/null 2>&1 || true' EXIT
"$bt/d8" --min-api 29 --lib "$android_jar" --output "$stage/views.zip" "${jars%%:*}" "${jars#*:}" 2>&1 | grep -i '^error' || true
# libnn for the device (ViewTransitionAnimations lays real documents out)
case "$("${adb[@]}" shell getprop ro.product.cpu.abi | tr -d '\r')" in x86_64) target=x86_64-linux-android29 ;; *) target=aarch64-linux-android29 ;; esac
lib="$(bash "$here/yoga-fixtures/hostlib.sh" "${NN_YOGA_FIXTURES_OUT:-${TMPDIR:-/tmp}/nn-yoga-fixtures}/hostlib" "$target")"
"${adb[@]}" shell mkdir -p "$dev" && "${adb[@]}" push "$stage/views.zip" "$dev/views.zip" >/dev/null && "${adb[@]}" push "$lib" "$dev/libnn.so" >/dev/null
status=0
# These tests use the API 37 shell context for EditText and ListView (ControlTestContext.kt).
feedback=""
if [ -z "${NN_VIEWS:-}" ] && [ "$("${adb[@]}" shell getprop ro.build.version.sdk | tr -d '\r')" = 37 ]; then
  feedback="AccessibilityFeedback AccessibilityActivation ToggleLabels EditBeforeSubmit DevNavigationWait LaunchRecreation"
fi
for t in ${NN_VIEWS:-IntlCompatibility ControlledAnchor SystemBars SheetBarTouches SheetDismissal PageBandsRecord ViewTransitionAnimations BackgroundPosition ScrollSnapStops WebIslandTouches WebScrollParent ScrollEdge VirtualServerTabs DialogFocusReturn ScrollFlingShift SVGBBox SVGShapeMotion MediaTexture OverrideLayout DragRehost SegmentSlideHold ImageDecodeSize BlendGroup DevFPS ShadowFastPath LiveDrawing RecurringText $feedback}; do
  # (adb shell passes the exit code on)
  "${adb[@]}" shell "CLASSPATH=$dev/views.zip app_process -Djava.library.path=$dev /system/bin ${t}Kt" || status=1
done
exit $status
