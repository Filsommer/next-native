#!/bin/bash
# hostlib.sh <out dir> [<android target>]: the Android runtime's libnn (runtime/jni + ios/Vendor/yoga, build-direct.mjs's C/C++ flags) for the
# host JVM (macOS dylib / Linux .so), cached by its inputs' hash. Prints the library's path.
# With a target (aarch64-linux-android29; views.sh): for a device, with the newest NDK's clang.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
pkg="$(cd "$here/../../.." && pwd)"
out="$1"
yoga="$pkg/ios/Vendor/yoga"; jni="$pkg/android/runtime/jni"
jh="${JAVA_HOME:-$(/usr/libexec/java_home 2>/dev/null || dirname "$(dirname "$(readlink -f "$(command -v java)")")")}"
case "$(uname)" in Darwin) ext=dylib; os=darwin; cxx=(xcrun clang++) ;; *) ext=so; os=linux; cxx=(clang++) ;; esac
jinc=(-I"$jh/include" -I"$jh/include/$os"); ld=()
if [ -n "${2:-}" ]; then
  ndk="$(ls -d "${ANDROID_HOME:-$HOME/Library/Android/sdk}"/ndk/* | sort -V | tail -1)"
  ext=so os="$2" cxx=("$(ls "$ndk"/toolchains/llvm/prebuilt/*/bin/clang++)" "--target=$2") jinc=() ld=(-static-libstdc++ -llog -landroid -lz -lm)
fi
srcs=("$jni"/*.cpp)
while IFS= read -r f; do srcs+=("$f"); done < <(find "$yoga/yoga" -name '*.cpp' | LC_ALL=C sort)
key="$( (echo "$os ${cxx[*]}"; shasum "${srcs[@]}"; find "$yoga/yoga" "$jni" -name '*.h' | LC_ALL=C sort | while IFS= read -r f; do shasum "$f"; done) | shasum | cut -c1-12)"
lib="$out/libnn-$key.$ext"
if [ ! -f "$lib" ]; then
  obj="$out/obj-$key"; mkdir -p "$obj"
  # Keep compiler arguments separate, including the JDK under Android Studio.app.
  printf '%s\0' "${srcs[@]}" | xargs -0 -P "${NN_JOBS:-8}" -n 1 bash -c '
    obj=$1; shift; s=${!#}
    case "$s" in */nngrid/*) o=-Os ;; *) o=-O2 ;; esac
    exec "$@" "$o" -o "$obj/$(echo "$s" | shasum | cut -c1-10)-$(basename "$s").o"
  ' _ "$obj" "${cxx[@]}" -std=c++20 -fno-rtti -fexceptions -fPIC -fvisibility=hidden -DNDEBUG -I"$yoga" -I"$jni" ${jinc[@]+"${jinc[@]}"} -c
  "${cxx[@]}" -shared -o "$lib.tmp" "$obj"/*.o ${ld[@]+"${ld[@]}"}
  mv "$lib.tmp" "$lib"; rm -rf "$obj"
fi
echo "$lib"
