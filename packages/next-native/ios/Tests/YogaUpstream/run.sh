#!/bin/bash
# Yoga's own test suite (v3.2.1: tests/generated/* from gentest's Chrome-laid-out HTML fixtures + the hand-written
# tests) against the vendored Yoga (ios/Vendor/yoga, the sources both runtimes compile) and against upstream 3.2.1's
# own sources (the baseline), on the Mac with host clang..
#
#   run.sh            build both arms (objects cached by content), run them, compare with expected.txt: exit 1 when a
#                     test fails on the vendored Yoga and is not listed, when a listed test passes again (drop its
#                     line), or when a test fails on upstream's sources (the toolchain changed something)
#   run.sh list       every test whose result differs between upstream and the vendored Yoga, one line each
#   run.sh ours       only the vendored arm (no compare): gtest's own output (pass gtest flags after it)
#
# The tests run with the configs they create (YGConfigNew: Yoga's defaults, point scale factor 1). The runtimes'
# config (NNYoga.config / nn_yoga.cpp init: useWebDefaults + the screen's point scale factor, no errata, no
# experimental feature) changes only default style values and rounding: gentest writes every style that differs from
# Yoga's defaults, so the web defaults would only undo what the generated code assumes (report §3).
# Downloads (pinned by sha256, MIT / BSD licences; untrusted data: extracted only, no build tool run inside):
# github.com/facebook/yoga v3.2.1, github.com/google/googletest v1.15.2, into NN_YOGA_TESTS_CACHE
# (~/.cache/next-native/yoga-upstream-tests); objects in NN_YOGA_TEST_OBJ ($TMPDIR/nn-yoga-tests-obj, named by content:
# shared by every tree, so only what a tree changed compiles), binaries and results in NN_YOGA_TEST_OUT
# ($TMPDIR/nn-yoga-tests; one per tree when trees run at once).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
vendored="${NN_YOGA_VENDORED:-$here/../../Vendor/yoga}" # NN_YOGA_VENDORED: another copy (an older revision)
cache="${NN_YOGA_TESTS_CACHE:-$HOME/.cache/next-native/yoga-upstream-tests}"
out="${NN_YOGA_TEST_OUT:-${TMPDIR:-/tmp}/nn-yoga-tests}"
obj="${NN_YOGA_TEST_OBJ:-${TMPDIR:-/tmp}/nn-yoga-tests-obj}"
jobs="$(sysctl -n hw.ncpu 2>/dev/null || echo 8)"
mkdir -p "$cache/dl" "$out" "$obj"

fetch() { # url file sha256 -> extracted under $cache/src
  local url="$1" file="$cache/dl/$2" sum="$3"
  if [ ! -f "$file" ] || [ "$(shasum -a 256 "$file" | cut -d' ' -f1)" != "$sum" ]; then
    curl -sSfL --retry 2 -o "$file.part" "$url" || { echo "yoga-upstream: cannot download $url" >&2; exit 2; }
    [ "$(shasum -a 256 "$file.part" | cut -d' ' -f1)" = "$sum" ] || { echo "yoga-upstream: $2: sha256 mismatch" >&2; rm -f "$file.part"; exit 2; }
    mv "$file.part" "$file"
    rm -rf "$cache/src/${2%.tar.gz}"
  fi
  [ -d "$cache/src/${2%.tar.gz}" ] || { mkdir -p "$cache/src" && tar -xzf "$file" -C "$cache/src"; }
}
fetch https://github.com/facebook/yoga/archive/refs/tags/v3.2.1.tar.gz yoga-3.2.1.tar.gz \
  86b399ac31fd820d8ffa823c3fae31bb690b6fc45301b2a8a966c09b5a088b55
fetch https://github.com/google/googletest/archive/refs/tags/v1.15.2.tar.gz googletest-1.15.2.tar.gz \
  7b42b4d6ed48810c5362c265a17faebe90dc2373c885e5216439d37927f02926
upstream="$cache/src/yoga-3.2.1"
gtest="$cache/src/googletest-1.15.2/googletest"

# Yoga's project defaults (cmake/project-defaults.cmake, release) and build-direct.mjs's -O2 / nngrid -Os; no -Werror
flags=(-std=c++20 -O2 -fno-rtti -fexceptions -fno-omit-frame-pointer -DNDEBUG -w)
# compile <list> <include dir> <sources…>: one object per source, named by the hash of the source, the arm's headers
# and the flags (a header change rebuilds the arm; an unchanged arm costs only the hashing); object paths -> <list>
compile() {
  local list="$out/$1.objects" inc="$2"; shift 2
  local hdr; hdr="$(find "$inc/yoga" "$gtest/include" -name '*.h' -print0 2>/dev/null | sort -z | xargs -0 cat | shasum | cut -c1-12)"
  local todo="$list.todo"; : > "$list"; : > "$todo"
  local src key o size
  for src in "$@"; do
    size=-O2; [[ "$src" == */nngrid/* ]] && size=-Os # never empty: xargs drops empty words
    key="$( { cat "$src"; echo "$hdr ${flags[*]} $size $inc"; } | shasum | cut -c1-16)"
    o="$obj/$(basename "$src" .cpp | tr -c 'A-Za-z0-9_\n' _)-$key.o"
    echo "$o" >> "$list"
    [ -f "$o" ] || printf '%s\t%s\t%s\n' "$src" "$o" "$size" >> "$todo"
  done
  [ -s "$todo" ] || return 0
  echo "yoga-upstream: $(basename "$list" .objects): compiling $(wc -l < "$todo" | tr -d ' ') of $# sources" >&2
  # parallel; a failed compile leaves no object and the link names it
  # shellcheck disable=SC2016
  tr '\t' '\n' < "$todo" | NN_FLAGS="${flags[*]}" NN_INC="$inc" NN_GTEST="$gtest/include" \
    xargs -n 3 -P "$jobs" sh -c 'clang++ $NN_FLAGS $3 -I"$NN_INC" -I"$NN_GTEST" -c "$1" -o "$2.$$" && mv "$2.$$" "$2"' sh >&2 || true
}
objects() { local o; while IFS= read -r o; do printf '%s\n' "$o"; done < "$out/$1.objects"; }
# The generated tests Yoga disables (gentest's data-disabled: Yoga's result is not Chrome's): copies without their
# GTEST_SKIP(), run as a second binary per arm (text edits only; nothing of the download is executed)
mkdir -p "$out/enabled"
disabled=()
for f in "$upstream"/tests/generated/*.cpp; do
  grep -q 'GTEST_SKIP();' "$f" || continue
  sed '/^  GTEST_SKIP();$/d' "$f" > "$out/enabled/$(basename "$f").tmp"
  cmp -s "$out/enabled/$(basename "$f").tmp" "$out/enabled/$(basename "$f")" && rm "$out/enabled/$(basename "$f").tmp" ||
    mv "$out/enabled/$(basename "$f").tmp" "$out/enabled/$(basename "$f")"
  while IFS= read -r t; do disabled+=("YogaTest.$t"); done < <(grep -B3 'GTEST_SKIP();' "$f" | sed -n 's/^TEST(YogaTest, \(.*\)) {$/\1/p')
done
mkdir -p "$out/util" && cp -p "$upstream/tests/util/TestUtil.h" "$out/util/"
filter="$(IFS=:; echo "${disabled[*]}")"
build() { # arm yoga-root [test flags…] -> $out/yogatests-<arm>, $out/yogatests-<arm>-disabled
  local arm="$1" root="$2" srcs=() f; shift 2
  local base=("${flags[@]}")
  while IFS= read -r f; do srcs+=("$f"); done < <(find "$root/yoga" -name '*.cpp' | sort)
  compile "$arm-yoga" "$root" "${srcs[@]}"
  srcs=(); while IFS= read -r f; do srcs+=("$f"); done < <(find "$upstream/tests" -name '*.cpp' | sort)
  flags+=("$@") # the tests' own flags (scale: the config shim), not Yoga's
  compile "$arm-tests" "$root" "${srcs[@]}"
  compile "$arm-enabled" "$root" "$out"/enabled/*.cpp "$upstream/tests/util/TestUtil.cpp"
  flags=("${base[@]}")
  local yoga=() tests=() enabled=()
  while IFS= read -r f; do yoga+=("$f"); done < <(objects "$arm-yoga")
  while IFS= read -r f; do tests+=("$f"); done < <(objects "$arm-tests")
  while IFS= read -r f; do enabled+=("$f"); done < <(objects "$arm-enabled")
  clang++ "${yoga[@]}" "${tests[@]}" "$obj/gtest-1.15.2.a" -o "$out/yogatests-$arm"
  clang++ "${yoga[@]}" "${enabled[@]}" "$obj/gtest-1.15.2.a" -o "$out/yogatests-$arm-disabled"
}
# gtest (gtest-all + gtest_main) once
if [ ! -f "$obj/gtest-1.15.2.a" ]; then
  clang++ -std=c++20 -O2 -w -I"$gtest/include" -I"$gtest" -c "$gtest/src/gtest-all.cc" -o "$out/gtest-all.o"
  clang++ -std=c++20 -O2 -w -I"$gtest/include" -I"$gtest" -c "$gtest/src/gtest_main.cc" -o "$out/gtest_main.o"
  libtool -static -o "$out/gtest.a" "$out/gtest-all.o" "$out/gtest_main.o" 2>/dev/null && mv "$out/gtest.a" "$obj/gtest-1.15.2.a"
fi

mode="${1:-check}"
if [ "$mode" = ours ]; then shift; build ours "$vendored"; exec "$out/yogatests-ours" "$@"; fi
if [ "$mode" = scale ]; then
  # the suite's configs at the runtimes' point scale factor: lists the tests whose result (pass / fail and the failing
  # values) differs between the arms; the expectations are Chrome's at 1x, so many fail on both
  shim=(-include "$here/scale-shim.h" "-DNN_YOGA_TEST_SCALE=${2:-3}")
  build upstream-scale "$upstream" "${shim[@]}"; build ours-scale "$vendored" "${shim[@]}"
  for arm in upstream-scale ours-scale; do
    rm -f "$out/$arm.json"
    "$out/yogatests-$arm" --gtest_output="json:$out/$arm.json" > "$out/$arm.log" 2>&1 || true
  done
  exec python3 -I "$here/compare.py" scale "$out" "$here/expected.txt"
fi
build upstream "$upstream"
build ours "$vendored"
for arm in upstream ours; do
  rm -f "$out/$arm.json" "$out/$arm-disabled.json"
  "$out/yogatests-$arm" --gtest_output="json:$out/$arm.json" > "$out/$arm.log" 2>&1 || true
  "$out/yogatests-$arm-disabled" --gtest_filter="$filter" --gtest_output="json:$out/$arm-disabled.json" > "$out/$arm-disabled.log" 2>&1 || true
done
python3 -I "$here/compare.py" "$mode" "$out" "$here/expected.txt"
