#!/bin/bash
# Host test for the JNI argument adapter. Keep the actual function under test,
# mock only the VM and JS calls, and check both the stack and heap paths.
set -eu
js="$(cd "$(dirname "$0")/../runtime/js" && pwd)"
dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT
jdk="${JAVA_HOME:-$(/usr/libexec/java_home)}"
case "$(uname)" in Darwin) platform=darwin ;; *) platform=linux ;; esac
cat > "$dir/probe.c" <<'C'
#include <jni.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include "nn_js.h"
typedef struct { JNIEnv *env; nn_js *js; } host;
static host fixture;
static host *H(jlong h) { return &fixture; }
static int count, got;
static jsize len(JNIEnv *env, jarray a) { return count; }
static jobject get(JNIEnv *env, jobjectArray a, jsize i) { return (jobject)(intptr_t)(i + 1); }
static void drop(JNIEnv *env, jobject x) {}
static const char *name(JNIEnv *env, jstring x, jboolean *p) { return "echo"; }
static void release(JNIEnv *env, jstring x, const char *s) {}
static jboolean failed(JNIEnv *env) { return JNI_FALSE; }
static void from_java(JNIEnv *env, jobject x, nn_js_value *v) { *v = (nn_js_value){ .number = (intptr_t)x }; }
static jobject to_java(JNIEnv *env, nn_js_value v) { return NULL; }
static void throw_js(JNIEnv *env, const char *s) { abort(); }
void nn_js_value_free(nn_js_value *v) {}
int nn_js_call_global(nn_js *js, const char *fn, const nn_js_value *args, int argc, nn_js_value *out, char **error) {
  got = argc;
  for (int i = 0; i < argc; ++i) if (args[i].number != i + 1) abort();
  return 0;
}
C
sed -n '/^JNIEXPORT jobject JNICALL Java_dev_nextnative_js_NNJSEngine_nativeCall(/,/^}/p' "$js/nn_js_host.c" >> "$dir/probe.c"
cat >> "$dir/probe.c" <<'C'
int main(void) {
  struct JNINativeInterface_ vm = { .GetArrayLength = len, .GetObjectArrayElement = get,
    .DeleteLocalRef = drop, .GetStringUTFChars = name, .ReleaseStringUTFChars = release, .ExceptionCheck = failed };
  JNIEnv env = &vm;
  for (count = 0; count <= 32; ++count) {
    Java_dev_nextnative_js_NNJSEngine_nativeCall(&env, NULL, 0, NULL, (jobjectArray)&count);
    if (got != count) { fprintf(stderr, "sent %d arguments, received %d\n", count, got); return 1; }
  }
  puts("JNI passed 0 through 32 arguments in order");
}
C
cc -std=c11 -I"$js" -I"$jdk/include" -I"$jdk/include/$platform" "$dir/probe.c" -o "$dir/probe"
"$dir/probe"
