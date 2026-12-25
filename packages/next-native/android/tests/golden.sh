#!/bin/bash
# Golden dumps: the Swift core (ios/Tests/Golden) and the Kotlin core (GoldenDump.kt)
# each write canonical JSON of every route payload of the shared Flight captures and of every computed style of the
# shared style fixtures; the two must be byte-identical, and both must match golden/goldens.sha256, so a change to either
# port that changes a golden fails here until both ports agree and the manifest is updated in the same commit.
# Usage: android/tests/golden.sh [--update]   (--update rewrites goldens.sha256, only when Swift == Kotlin)
# Without swiftc (Linux CI), only the Kotlin dumps are checked against the manifest.
set -euo pipefail
source "$(cd "$(dirname "$0")" && pwd)/lib.sh"

update=0
[ "${1:-}" = "--update" ] && update=1

nn_compile
gold="$out/golden"
rm -rf "$gold"
mkdir -p "$gold/swift" "$gold/kotlin"
sets=()
for entry in "${NN_CAPTURE_SETS[@]}"; do
  name="${entry%%:*}"
  captures="${entry#*:}"
  ref="$out/flight-$name"
  [ -f "$ref/module-map.json" ] || nn_reference "$captures" "$ref" >/dev/null
  sets+=("$name" "$captures" "$ref")
done
# NEXT-16.4-ONLY: flight-next-16.4 here: the 16.5 set's
common=("$pkg/ios/Tests/Style/fixtures" "$pkg/ios/Tests/Flight/fixtures" "$out/flight-next-16.4" "${sets[@]}")

t0=$SECONDS
java -Xss8m -cp "$NN_CP" GoldenDump "$gold/kotlin" "${common[@]}"
echo "kotlin dumps: $((SECONDS - t0)) s"
status=0
files=(flight.jsonl styles.jsonl)
if command -v xcrun >/dev/null 2>&1 && xcrun -f swiftc >/dev/null 2>&1; then
  nn_memory_guard
  t0=$SECONDS
  TMPDIR="$out/" "$pkg/ios/Tests/Golden/run.sh" "$gold/swift" "${common[@]}"
  echo "swift dumps (incl. build): $((SECONDS - t0)) s"
  for f in "${files[@]}"; do
    if cmp -s "$gold/swift/$f" "$gold/kotlin/$f"; then
      echo "identical: $f ($(wc -l < "$gold/kotlin/$f" | tr -d ' ') records, $(wc -c < "$gold/kotlin/$f" | tr -d ' ') bytes)"
    else
      status=1
      echo "DIFFERENT: $f (swift vs kotlin, first differing records):"
      diff "$gold/swift/$f" "$gold/kotlin/$f" | head -c 3000 || true
      echo
    fi
  done
else
  echo "swiftc not found: Kotlin dumps checked against the manifest only"
  [ "$update" = 1 ] && { echo "--update needs the Swift dumps" >&2; exit 2; }
fi

manifest="$here/golden/goldens.sha256"
(cd "$gold/kotlin" && shasum -a 256 "${files[@]}") > "$gold/goldens.sha256"
# The Swift sources the Kotlin port is synced to: the dumps only cover what the fixtures exercise, so any change to
# ios/Runtime/{Model,Flight,Style} must be ported (or marked as an Android TODO) and recorded here with --update.
sources="$here/golden/swift-sources.sha256"
# the C locale before the globs expand: their order is the manifest's (en_US collation sorts NNCounterStyle before NNCSSText)
(export LC_ALL=C; cd "$pkg/ios/Runtime" && shasum -a 256 Model/*.swift Flight/*.swift Style/*.swift) > "$gold/swift-sources.sha256"
if [ "$update" = 1 ]; then
  if [ "$status" = 0 ]; then
    cp "$gold/goldens.sha256" "$manifest"
    cp "$gold/swift-sources.sha256" "$sources"
    echo "updated ${manifest#"$repo/"} and ${sources#"$repo/"}"
  else
    echo "not updating the manifests: the Swift and Kotlin dumps differ" >&2
  fi
else
  if [ ! -f "$manifest" ]; then
    echo "no manifest yet: run with --update" >&2
    status=1
  elif cmp -s "$gold/goldens.sha256" "$manifest"; then
    echo "goldens match ${manifest#"$repo/"}"
  else
    status=1
    echo "GOLDENS CHANGED vs ${manifest#"$repo/"} (dumps in $gold):"
    diff "$manifest" "$gold/goldens.sha256" || true
  fi
  if [ -f "$sources" ] && cmp -s "$gold/swift-sources.sha256" "$sources"; then
    echo "Swift core unchanged since the last sync (${sources#"$repo/"})"
  else
    status=1
    echo "SWIFT CORE CHANGED since the Kotlin port was last synced: port these files to android/runtime (or mark an Android TODO), then golden.sh --update:"
    diff "$sources" "$gold/swift-sources.sha256" 2>/dev/null | grep '^>' | awk '{print "  " $3}' || true
  fi
fi
exit "$status"
