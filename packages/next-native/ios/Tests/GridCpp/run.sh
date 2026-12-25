#!/bin/bash
# Host checks of the C++ grid module (ios/Vendor/yoga/yoga/nngrid) on the Mac, built with ASan + UBSan:
#   run.sh                 differential test against Taffy (build-oracle.sh) over NN_GRID_CASES (2000) random cases,
#                          then 60 s of the invariant fuzzer
#   run.sh edge            only the hand-made edge inputs (harness edge)
#   run.sh fuzz <seconds>  only the fuzzer (NN_GRID_SEED: its seed)
#   run.sh bench           the harness's synthetic grid, optimized build without sanitizers
#   run.sh cache [seconds] the measurement cache (nn_grid_cache.cpp, Yoga linked in) and compute-once (nn_grid_once.cpp):
#                          the differential test with the cache on (each case's second, cached layout against Taffy),
#                          with compute-once alone and with the cache (sized, then laid out within a pass), then the
#                          fuzzer with the cache checks (cached = uncached, a change with a dirty node is not served
#                          stale) and the compute-once checks (every way of answering within a pass = uncached, the
#                          next pass starts fresh), then again with the
#                          scratch arena (NN_GRID_ARENA: rewound memory poisoned under ASan); `all` runs it too
# NN_GRID_TEST_OUT: output directory.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
yoga="$here/../../Vendor/yoga"
out="${NN_GRID_TEST_OUT:-${TMPDIR:-/tmp}/next-native-grid-tests}"
mkdir -p "$out"
san=(-fsanitize=address,undefined -fno-sanitize-recover=undefined -fno-omit-frame-pointer -g -O1)
build() { clang++ -std=c++20 -Wall -Wextra -Werror -I"$yoga" "$@" "$yoga/yoga/nngrid/nn_grid.cpp" "$here/harness.cpp" -o "$out/$1"; }
# Yoga + the cache, sanitized, as a static library (rebuilt when a Yoga source is newer)
yoga_san() {
  local lib="$out/yoga-san.a" src
  if [ -f "$lib" ] && [ -z "$(find "$yoga/yoga" -name '*.cpp' -newer "$lib" | head -1)" ]; then echo "$lib"; return; fi
  rm -rf "$out/yoga-obj" && mkdir -p "$out/yoga-obj"
  (cd "$yoga" && find yoga -name '*.cpp' ! -name nn_grid.cpp) | {
    while read -r src; do
      clang++ -std=c++20 -I"$yoga" "${san[@]}" -DNDEBUG -c "$yoga/$src" -o "$out/yoga-obj/$(echo "$src" | tr / _).o" >&2 &
    done
    wait
  }
  libtool -static -o "$lib" "$out"/yoga-obj/*.o
  echo "$lib"
}
cache_check() { # seconds of fuzz
  local lib; lib="$(yoga_san)"
  clang++ -std=c++20 -Wall -Wextra -Werror -DNN_GRID_CACHE_TEST -I"$yoga" "${san[@]}" "$yoga/yoga/nngrid/nn_grid.cpp" "$here/harness.cpp" "$lib" -o "$out/harness-cache"
  clang++ -std=c++20 -DNN_GRID_CACHE_TEST -DNN_GRID_TAFFY_EXACT -I"$yoga" "${san[@]}" "$yoga/yoga/nngrid/nn_grid.cpp" "$here/harness.cpp" "$lib" -o "$out/harness-cache-exact"
  local oracle; oracle="$("$here/build-oracle.sh")"
  [ -f "$out/cases.txt" ] || "$out/harness-cache" gen "${NN_GRID_SEED:-1}" "${NN_GRID_CASES:-2000}" > "$out/cases.txt"
  "$out/harness-cache-exact" run-cached < "$out/cases.txt" > "$out/cpp-cached.txt"
  [ -f "$out/taffy.txt" ] && [ "$out/taffy.txt" -nt "$out/cases.txt" ] || "$oracle" < "$out/cases.txt" > "$out/taffy.txt"
  NN_GRID_ARENA=1 "$out/harness-cache-exact" run-once < "$out/cases.txt" > "$out/cpp-once.txt"
  NN_GRID_ARENA=1 "$out/harness-cache-exact" run-once-cached < "$out/cases.txt" > "$out/cpp-once-cached.txt"
  local status=0
  echo "cache on, each case's second (cached) layout vs Taffy:"
  python3 -I "$here/compare.py" "$out/cases.txt" "$out/cpp-cached.txt" "$out/taffy.txt" || status=1
  echo "compute-once (packing memo + arena, cache off), each case sized then laid out within a pass vs Taffy:"
  python3 -I "$here/compare.py" "$out/cases.txt" "$out/cpp-once.txt" "$out/taffy.txt" || status=1
  echo "compute-once + cache, the same vs Taffy:"
  python3 -I "$here/compare.py" "$out/cases.txt" "$out/cpp-once-cached.txt" "$out/taffy.txt" || status=1
  "$out/harness-cache" fuzz "$1" "${NN_GRID_SEED:-1}" || status=1
  echo "the same with the scratch arena (rewound memory poisoned):"
  NN_GRID_ARENA=1 "$out/harness-cache" fuzz "$1" "${NN_GRID_SEED:-1}" || status=1
  return $status
}
case "${1:-all}" in
  bench)
    clang++ -std=c++20 -O2 -DNDEBUG -I"$yoga" "$yoga/yoga/nngrid/nn_grid.cpp" "$here/harness.cpp" -o "$out/harness-opt"
    for n in 3 50 200 500; do "$out/harness-opt" bench $n 200; NN_GRID_ARENA=1 "$out/harness-opt" bench $n 200; done ;;
  libfuzzer)
    # coverage-guided: libFuzzer built from libfuzzer-sys's copy of LLVM's sources (Apple's toolchain ships no runtime;
    # `cargo fetch` of a crate depending on libfuzzer-sys 0.4 puts them in ~/.cargo/registry); NN_LIBFUZZER_SRC overrides
    lf="${NN_LIBFUZZER_SRC:-$(ls -d "$HOME"/.cargo/registry/src/*/libfuzzer-sys-0.4.*/libfuzzer 2>/dev/null | tail -1)}"
    [ -d "$lf" ] || { echo "no libFuzzer sources (see run.sh)" >&2; exit 2; }
    if [ ! -f "$out/libFuzzer.a" ]; then
      mkdir -p "$out/lf" && for f in "$lf"/*.cpp; do clang++ -std=c++17 -O2 -fno-omit-frame-pointer -c "$f" -o "$out/lf/$(basename "$f" .cpp).o"; done
      libtool -static -o "$out/libFuzzer.a" "$out"/lf/*.o 2>/dev/null
    fi
    clang++ -std=c++20 -DNN_GRID_FUZZ_TARGET -I"$yoga" "${san[@]}" -fsanitize-coverage=inline-8bit-counters,pc-table,trace-cmp \
      "$yoga/yoga/nngrid/nn_grid.cpp" "$here/harness.cpp" "$out/libFuzzer.a" -o "$out/grid-libfuzzer"
    mkdir -p "$out/corpus"
    "$out/grid-libfuzzer" -max_total_time="${2:-60}" -max_len=4096 -print_final_stats=1 -artifact_prefix="$out/" "$out/corpus" ;;
  edge)
    clang++ -std=c++20 -Wall -Wextra -Werror -I"$yoga" "${san[@]}" "$yoga/yoga/nngrid/nn_grid.cpp" "$here/harness.cpp" -o "$out/harness-san"
    "$out/harness-san" edge ;;
  cache)
    cache_check "${2:-60}" ;;
  fuzz)
    clang++ -std=c++20 -Wall -Wextra -Werror -I"$yoga" "${san[@]}" "$yoga/yoga/nngrid/nn_grid.cpp" "$here/harness.cpp" -o "$out/harness-san"
    "$out/harness-san" fuzz "${2:-60}" "${NN_GRID_SEED:-1}" ;;
  all)
    clang++ -std=c++20 -Wall -Wextra -Werror -I"$yoga" "${san[@]}" "$yoga/yoga/nngrid/nn_grid.cpp" "$here/harness.cpp" -o "$out/harness-san"
    oracle="$("$here/build-oracle.sh")"
    # the differential test builds the port with Taffy's exact behaviour (NN_GRID_TAFFY_EXACT: no 1px floor in auto-repeat)
    clang++ -std=c++20 -DNN_GRID_TAFFY_EXACT -I"$yoga" "${san[@]}" "$yoga/yoga/nngrid/nn_grid.cpp" "$here/harness.cpp" -o "$out/harness-exact"
    "$out/harness-san" gen "${NN_GRID_SEED:-1}" "${NN_GRID_CASES:-2000}" > "$out/cases.txt"
    "$out/harness-exact" run < "$out/cases.txt" > "$out/cpp.txt"
    "$oracle" < "$out/cases.txt" > "$out/taffy.txt"
    status=0
    python3 -I "$here/compare.py" "$out/cases.txt" "$out/cpp.txt" "$out/taffy.txt" || status=1
    echo "with the scratch arena:"
    NN_GRID_ARENA=1 "$out/harness-exact" run < "$out/cases.txt" > "$out/cpp-arena.txt"
    python3 -I "$here/compare.py" "$out/cases.txt" "$out/cpp-arena.txt" "$out/taffy.txt" || status=1
    "$out/harness-san" edge || status=1
    NN_GRID_ARENA=1 "$out/harness-san" edge || status=1
    "$out/harness-san" fuzz 60 "${NN_GRID_SEED:-1}" || status=1
    NN_GRID_ARENA=1 "$out/harness-san" fuzz 60 "${NN_GRID_SEED:-1}" || status=1
    cache_check 60 || status=1
    exit $status ;;
esac
