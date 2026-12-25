// The engine-neutral contract between the islands host (nn_js_host.c) and a JavaScript engine
//. One implementation (the QuickJS-ng
// one, engines/quickjs, was removed by lean-audit 2026-11-15; git history has it):
//   engines/hermes/nn_js_hermes.cpp   Hermes through JSI (prebuilt libhermesvm.so from Maven Central)
// NN_JS_ENGINE=none ships no libnnjs.so at all (shells without JavaScript).
//
// What the islands runtime needs from an engine (the twin of ios/Runtime/JS/NNJSEngine.swift on JavaScriptCore):
//   * evaluate a script from source or from the engine's own bytecode (compiled on the host at build time), and from
//     inside a host function (`__nnHost.loadScript`, a split bundle's chunk) with its completion value returned to JS;
//   * host functions on global objects (`__nnHost`, `__nn`, `__nnWeb`) taking and returning undefined, null, booleans,
//     numbers, strings and bytes (typed arrays: TextEncoder, crypto), and throwing errors with a `code`;
//   * calls of global functions by name (`__nnMountIsland`, `__nnDispatch`, `__nnFireTimer`…) with the same values;
//   * the microtask queue drained after every native → JS entry (JavaScriptCore does it when its outermost call
//     returns; Hermes leaves it to the embedder);
//   * errors as "Name: message" plus the stack, garbage collection on demand, heap statistics.
// Everything runs on one thread (nn-core, 16 MB stack), so nothing here locks.
#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct nn_js nn_js;           // one engine: runtime + context
typedef struct nn_js_call nn_js_call; // one host-function invocation

typedef enum {
  NN_JS_UNDEFINED = 0,
  NN_JS_NULL = 1,
  NN_JS_BOOL = 2,
  NN_JS_NUMBER = 3,
  NN_JS_STRING = 4, // UTF-8, `len` bytes (also NUL-terminated)
  NN_JS_BYTES = 5,  // the bytes of a typed array or ArrayBuffer (args: writable in place)
  NN_JS_OTHER = 6,  // objects and functions: not converted
} nn_js_type;

/** A value crossing the bridge. Args stay valid until the host function returns; results own their `data`
 *  (nn_js_value_free). */
typedef struct {
  nn_js_type type;
  double number; // NUMBER; BOOL: 0 or 1
  char* data;    // STRING, BYTES
  size_t len;
} nn_js_value;

/** A host function: read the arguments with nn_js_argc / nn_js_arg, answer with at most one nn_js_return_* (none:
 *  undefined) or nn_js_throw. `data` and `magic` are what nn_js_define was given. */
typedef void (*nn_js_host_fn)(nn_js_call* call, void* data, int magic);

typedef struct {
  /** Hermes: Intl through its Java classes (com.facebook.hermes.intl via fbjni). */
  int intl;
  /** Hermes: its arm64 JIT (RuntimeConfig EnableJIT, an experiment; off by default as in React Native). */
  int jit;
  /** Called for a promise rejected with no handler (after the microtask queue drained). May be NULL. */
  void (*on_unhandled_rejection)(void* host, const char* error);
  void* host;
} nn_js_config;

/** Android: called from libnnjs.so's JNI_OnLoad (Hermes initializes fbjni there for its Intl). 0 on success. */
int nn_js_engine_on_load(void* java_vm);

/** "hermes 260318099.0.4". */
const char* nn_js_engine_name(void);
/** File suffix of the engine's bytecode (".hbc"); NULL if it has none. */
const char* nn_js_bytecode_suffix(void);

/** NULL if the engine could not start (or is "none"). */
nn_js* nn_js_create(const nn_js_config* config);
void nn_js_destroy(nn_js* js);

/** Installs `fn` as `globalThis[object][name]` (the object is created when missing; NULL `object`: a global). */
int nn_js_define(nn_js* js, const char* object, const char* name, int arity, nn_js_host_fn fn, void* data, int magic);

/** Evaluates a script, source (UTF-8) or the engine's bytecode (told apart by its header), then drains the microtask
 *  queue. `keep` is released (keep_free, may be NULL) once the engine no longer needs `code`: Hermes runs bytecode in
 *  place, so a mapped asset stays mapped while its functions live. `out` (may be NULL) gets the completion value.
 *  0, or -1 with `*error` = "Name: message\nstack" (malloc'ed). */
int nn_js_eval(nn_js* js, const uint8_t* code, size_t len, const char* url, void* keep, void (*keep_free)(void*),
               nn_js_value* out, char** error);

/** Calls `globalThis[fn](...args)`, then drains the microtask queue. 0, -1 with `*error`, -2 when `fn` is not a
 *  function, or -3 with `*error` when it threw and a window listener canceled the error (web/window.js
 *  `__nnUncaught`: not to be logged). */
int nn_js_call_global(nn_js* js, const char* fn, const nn_js_value* args, int argc, nn_js_value* out, char** error);

/** Runs queued jobs (promise reactions) until none is left; the number that ran. */
int nn_js_drain(nn_js* js);

/** A full garbage collection. */
void nn_js_gc(nn_js* js);
/** Heap numbers as a JSON object (malloc'ed): engine-specific keys plus "heapBytes" (bytes the engine allocated). */
char* nn_js_stats(nn_js* js);

void nn_js_value_free(nn_js_value* v);

// ---- debugger (optional) -----------------------------------------------------------------------------------------
// A Chrome DevTools Protocol agent where the engine has one (Hermes built with its debugger: the debugOptimized AAR).
// `send` gets every outbound CDP message (any thread); `wake` asks the host to call nn_js_inspector_run on the engine's
// thread soon (tasks that need the runtime while it is not paused). Returns -1 when the engine has no debugger.
int nn_js_inspector_start(nn_js* js, void (*send)(void* host, const char* json, size_t len), void (*wake)(void* host), void* host);
/** One inbound CDP message (any thread). */
void nn_js_inspector_command(nn_js* js, const char* json, size_t len);
/** Runs the queued runtime tasks (the engine's thread). */
void nn_js_inspector_run(nn_js* js);
void nn_js_inspector_stop(nn_js* js);

// ---- inside a host function -------------------------------------------------------------------------------------

nn_js* nn_js_of(nn_js_call* call);
int nn_js_argc(nn_js_call* call);
/** Argument `i` (UNDEFINED past the end). STRING data is valid until the host function returns. */
nn_js_value nn_js_arg(nn_js_call* call, int i);
void nn_js_return_number(nn_js_call* call, double n);
void nn_js_return_bool(nn_js_call* call, int b);
void nn_js_return_null(nn_js_call* call);
void nn_js_return_string(nn_js_call* call, const char* utf8, size_t len);
/** A new Uint8Array holding a copy of the bytes. */
void nn_js_return_bytes(nn_js_call* call, const uint8_t* bytes, size_t len);
/** Evaluates `code` (source or bytecode, as nn_js_eval) and returns its completion value to the caller; an error it
 *  throws is thrown to the caller. `keep` is released (keep_free) once the engine no longer needs `code` (Hermes runs
 *  bytecode in place); may be NULL. */
void nn_js_return_eval(nn_js_call* call, const uint8_t* code, size_t len, const char* url, void* keep, void (*keep_free)(void*));
/** Throws `new Error(message)` (with `error.code = code` when `code` is not NULL) when the host function returns. */
void nn_js_throw(nn_js_call* call, const char* message, const char* code);

#ifdef __cplusplus
}
#endif
