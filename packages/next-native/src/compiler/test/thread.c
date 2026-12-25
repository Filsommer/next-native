// thread.c: a Node addon whose instructions() returns the instructions the calling (JS main) thread has retired, for
// test/work.ts (libsystem_kernel's thread_selfcounts, type 1: instructions and cycles's counter).
#include <node_api.h>
#include <stdint.h>
#include <stddef.h>

extern int thread_selfcounts(int type, void *buf, size_t nbytes);

static napi_value instructions(napi_env env, napi_callback_info info) {
  uint64_t counts[2] = {0, 0};
  napi_value out;
  if (thread_selfcounts(1, counts, sizeof counts) != 0) { napi_get_undefined(env, &out); return out; }
  napi_create_double(env, (double)counts[0], &out);
  return out;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "instructions", NAPI_AUTO_LENGTH, instructions, NULL, &fn);
  napi_set_named_property(env, exports, "instructions", fn);
  return exports;
}
