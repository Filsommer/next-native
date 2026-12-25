#!/bin/bash
# The shared build cache under two cold builds at once (juno-gap-tooling): build A links the runtime's archive
# (build-runtime.sh's NNRuntime.framework; Yoga's archive before ios-prebuilt-runtime) while build B, which also compiled
# the runtime (both missed the cache), publishes its own. B is held before its publish (NN_TEST_HOLD_FILE)
# until A's ld has the archive open; A's ld is stopped while B publishes and continued after, so the race is the same
# every run. ld checks its inputs' mtimes at the end ("input file ... was modified during the build"): a publish that
# replaces the entry fails A; one that keeps it (build-runtime.sh: a rename of the whole folder, refused when it exists)
# does not.
#
# Usage: test-cache-race.sh [build-direct.sh to test, default this folder's]. Exit 0: A linked and the entry is A's.
# Takes a cold debug Swift compile (minutes): run it from a copy of ios/ (cp -c -R) when the sources may change meanwhile.
# Needs nothing booted; writes only under a temp folder it deletes.
set -euo pipefail
SCRIPT="${1:-$(dirname "$0")/build-direct.sh}"
W="$(mktemp -d "${NN_RACE_TMP:-${TMPDIR:-/tmp}}/nn-cache-race.XXXXXX")"
trap 'kill $A $B 2>/dev/null || true; rm -rf "$W"' EXIT
CACHE="$W/cache"; GO="$W/go"
export NN_PLATFORM=sim NN_CONFIG=debug NN_CACHE_DIR="$CACHE"
NN_OUT_APP="$W/a/A.app" bash "$SCRIPT" > "$W/a.log" 2>&1 & A=$!
NN_OUT_APP="$W/b/B.app" NN_TEST_HOLD_FILE="$GO" bash "$SCRIPT" > "$W/b.log" 2>&1 & B=$!

# A's ld (A published the runtime first: B waits), stopped as soon as it appears and let run in 10 ms steps (NN_RACE_LD_STEPS):
# it reads its inputs first and checks their mtimes at the end, a fraction of a second later on an idle Mac. (It maps its
# inputs and closes the files, so lsof does not show them.)
# (the link writes into this run's cache, $CACHE/swift.*: only A links, B waits before its Swift step; ps -ww: the
# arguments are long)
A_LDS() { for pid in $(pgrep -x ld || true); do ps -ww -o args= -p "$pid" 2>/dev/null | grep -qF -- "-o $CACHE/swift." && echo "$pid"; done; return 0; }
LD=""
for _ in $(seq 1 12000); do
  kill -0 $A 2>/dev/null || break
  LD="$(A_LDS | head -1)"
  [ -n "$LD" ] && break
  sleep 0.02
done
[ -n "$LD" ] || { echo "FAIL: build A never linked (a.log below)"; tail -20 "$W/a.log"; exit 2; }
kill -STOP "$LD" 2>/dev/null || true
for _ in $(seq 1 "${NN_RACE_LD_STEPS:-2}"); do
  kill -CONT "$LD" 2>/dev/null || break; sleep 0.01; kill -STOP "$LD" 2>/dev/null || break; sleep 0.05
done
kill -STOP "$LD" 2>/dev/null || { kill -CONT "$LD" 2>/dev/null || true; echo "INCONCLUSIVE: A's ld ended before B's publish (lower NN_RACE_LD_STEPS)"; exit 3; }
YLIB="$(ls "$CACHE"/runtime-*/NNRuntime.framework/NNRuntime)"
BEFORE="$(stat -f '%i %m' "$YLIB")"
touch "$GO"
# B published (its object folder is gone) or failed
for _ in $(seq 1 1200); do ls -d "$CACHE"/runtime.* >/dev/null 2>&1 || break; sleep 0.05; done
AFTER="$(stat -f '%i %m' "$YLIB")"
kill -CONT "$LD"
wait $A && STATUS=0 || STATUS=$?
kill $B 2>/dev/null || true
echo "runtime entry (inode mtime): before B's publish $BEFORE, after $AFTER"
if [ "$STATUS" != 0 ]; then
  echo "FAIL: build A exited $STATUS:"; grep -E -m3 "modified during the build|^(ld: )?error:" "$W/a.log" || tail -5 "$W/a.log"
  exit 1
fi
[ "$BEFORE" = "$AFTER" ] || { echo "FAIL: build A linked, but B replaced the cache entry"; exit 1; }
echo "PASS: A linked; B kept A's entry"
