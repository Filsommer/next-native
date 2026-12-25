// The islands host, engine-neutral (nn_js.h), and libnnjs.so's JNI surface for dev.nextnative.js.NNJSEngine. The
// twin of ios/Runtime/JS/NNJSEngine.swift + the bridge half of NNIslandsRuntime/NNWebHost: the same globals with the
// same functions (SPEC §4.4), so the iOS islands bundle runs unchanged.
//
//   __nnHost.setTimer(id, ms) / clearTimer(id)    Kotlin posts __nnFireTimer(id) on nn-core (NNJSEngine.onSetTimer)
//   __nnHost.now()                                monotonic ms, here
//   __nnHost.log(level, message)                  Kotlin (logcat, dev overlay)
//   __nnHost.loadScript(path)                     a split bundle's chunk from the APK's assets, bytecode when the
//                                                 build compiled it (<path>.hbc), evaluated in place; for a
//                                                 deployment adopted over the air (SPEC §15) Kotlin resolves the path
//                                                 first (NNJSEngine.onResolveScript): the APK's copy of the same blob,
//                                                 or a verified downloaded blob (source) read from its file
//   __nnHost.callModule / callModuleSync          native modules (Kotlin)
//   __nn.commit(ops, rootId)                      the op stream, as UTF-8 bytes to Kotlin
//   __nn.navigate/openURL/back/refresh/forward/reset/prefetch/webReply/islandError/islandHeld/boundariesBetween/remountSegment    Kotlin (NNJSEngine.onNN)
//   __nn.formOp/callServer                        forms and Server Actions (Kotlin, forms/NNFormsBridge)
//   __nnWeb.utf8Encode/utf8Decode/randomBytes/randomUUID/zlib             here (bytes, no JVM)
//   __nnWeb.<everything else>                     Kotlin (NNJSEngine.onWeb), values and bytes converted
//
// libnnjs.so is separate from libnn.so so the launch path never loads an engine: nn-core loads it when the first
// screen with islands is on screen. Everything runs on nn-core.
#include <android/asset_manager.h>
#include <android/asset_manager_jni.h>
#include <android/log.h>
#include <jni.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <zlib.h>

#include "nn_js.h"

#define TAG "next-native-js"
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, TAG, __VA_ARGS__)

static JavaVM* g_vm;
static jmethodID m_setTimer, m_clearTimer, m_log, m_commit, m_nn, m_web, m_callModule, m_callModuleSync, m_rejection;
static jmethodID m_inspectorMessage, m_inspectorWake, m_resolveScript;
static jclass c_double, c_boolean, c_string, c_bytes, c_number, c_jsError, c_object;
static jmethodID m_doubleOf, m_booleanOf, m_numberValue, m_booleanValue, m_throwableMessage;
static jfieldID f_jsErrorCode;

typedef struct {
  nn_js* js;
  JNIEnv* env; // nn-core's
  jobject self; // global ref: the Kotlin NNJSEngine
  AAssetManager* assets;
  char prefix[128]; // asset directory of the bundle ("nn")
  int resolve; // loadScript asks Kotlin where a chunk is (a deployment adopted over the air)
  long long upcallNs; // time spent in Kotlin upcalls (the bench subtracts it from engine time)
  long long commitNs;
  long commits, commitBytes, loads;
  double loadMs;
  struct zs* zlib; // Compression streams (fn_zlib), freed with the runtime
} host;

static long long now_ns(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (long long)ts.tv_sec * 1000000000LL + ts.tv_nsec;
}

// ---- strings: UTF-8 (engines) <-> UTF-16 (Java); JNI's "modified UTF-8" cannot carry 4-byte sequences -----------

static jstring new_jstring(JNIEnv* env, const char* s, size_t n) {
  jchar stackbuf[256];
  jchar* out = n <= 256 ? stackbuf : malloc(n * sizeof(jchar));
  if (!out) return NULL;
  size_t o = 0;
  const unsigned char* p = (const unsigned char*)s;
  for (size_t i = 0; i < n;) {
    unsigned c = p[i];
    if (c < 0x80) { out[o++] = (jchar)c; i++; continue; }
    unsigned cp = 0xFFFD;
    size_t adv = 1;
    int need = (c >= 0xC2 && c < 0xE0) ? 1 : (c >= 0xE0 && c < 0xF0) ? 2 : (c >= 0xF0 && c < 0xF5) ? 3 : 0;
    if (need && i + (size_t)need < n) {
      unsigned v = c & (0x3Fu >> need);
      int ok = 1;
      for (int k = 1; k <= need; k++) {
        if ((p[i + k] & 0xC0) != 0x80) { ok = 0; break; }
        v = (v << 6) | (p[i + k] & 0x3F);
      }
      // CESU-8 surrogates (lone ones are written this way) pass through as single UTF-16 units
      if (ok && !(need == 2 && v < 0x800) && !(need == 3 && (v < 0x10000 || v > 0x10FFFF))) { cp = v; adv = (size_t)need + 1; }
    }
    i += adv;
    if (cp >= 0x10000) {
      cp -= 0x10000;
      out[o++] = (jchar)(0xD800 + (cp >> 10));
      out[o++] = (jchar)(0xDC00 + (cp & 0x3FF));
    } else out[o++] = (jchar)cp;
  }
  jstring r = (*env)->NewString(env, out, (jsize)o);
  if (out != stackbuf) free(out);
  return r;
}

/** A Java string as UTF-8 (malloc'ed; lone surrogates become U+FFFD). */
static char* utf8_of(JNIEnv* env, jstring str, size_t* len) {
  jsize n = (*env)->GetStringLength(env, str);
  char* out = malloc((size_t)n * 3 + 1); // (before the critical section: no allocation inside it)
  const jchar* u = out ? (*env)->GetStringCritical(env, str, NULL) : NULL;
  size_t o = 0;
  if (out && u) {
    for (jsize i = 0; i < n; i++) {
      unsigned c = u[i];
      if (c >= 0xD800 && c < 0xDC00 && i + 1 < n && u[i + 1] >= 0xDC00 && u[i + 1] < 0xE000) {
        unsigned cp = 0x10000 + ((c - 0xD800) << 10) + (u[i + 1] - 0xDC00);
        i++;
        out[o++] = (char)(0xF0 | (cp >> 18));
        out[o++] = (char)(0x80 | ((cp >> 12) & 0x3F));
        out[o++] = (char)(0x80 | ((cp >> 6) & 0x3F));
        out[o++] = (char)(0x80 | (cp & 0x3F));
        continue;
      }
      if (c >= 0xD800 && c < 0xE000) c = 0xFFFD;
      if (c < 0x80) out[o++] = (char)c;
      else if (c < 0x800) { out[o++] = (char)(0xC0 | (c >> 6)); out[o++] = (char)(0x80 | (c & 0x3F)); }
      else { out[o++] = (char)(0xE0 | (c >> 12)); out[o++] = (char)(0x80 | ((c >> 6) & 0x3F)); out[o++] = (char)(0x80 | (c & 0x3F)); }
    }
  }
  if (u) (*env)->ReleaseStringCritical(env, str, u);
  if (out) out[o] = 0;
  *len = o;
  return out;
}

// ---- values <-> Java objects -------------------------------------------------------------------------------------

static jobject to_java(JNIEnv* env, nn_js_value v) {
  jobject out = NULL;
  switch (v.type) {
    case NN_JS_BOOL: out = (*env)->CallStaticObjectMethod(env, c_boolean, m_booleanOf, v.number != 0 ? JNI_TRUE : JNI_FALSE); break;
    case NN_JS_NUMBER: out = (*env)->CallStaticObjectMethod(env, c_double, m_doubleOf, v.number); break;
    case NN_JS_STRING: out = new_jstring(env, v.data, v.len); break;
    case NN_JS_BYTES: {
      if (v.len > (size_t)INT32_MAX) return NULL;
      jbyteArray a = (*env)->NewByteArray(env, (jsize)v.len);
      if (a && !(*env)->ExceptionCheck(env)) (*env)->SetByteArrayRegion(env, a, 0, (jsize)v.len, (const jbyte*)v.data);
      out = a;
      break;
    }
    default: return NULL;
  }
  if ((*env)->ExceptionCheck(env)) { (*env)->ExceptionClear(env); return NULL; }
  return out;
}

static int from_java(JNIEnv* env, jobject o, nn_js_value* v) { // v->data malloc'ed for strings and bytes
  memset(v, 0, sizeof *v);
  if (!o) { v->type = NN_JS_NULL; return 0; }
  if ((*env)->IsInstanceOf(env, o, c_string)) {
    v->type = NN_JS_STRING;
    v->data = utf8_of(env, (jstring)o, &v->len);
  } else if ((*env)->IsInstanceOf(env, o, c_boolean)) {
    v->type = NN_JS_BOOL;
    v->number = (*env)->CallBooleanMethod(env, o, m_booleanValue) ? 1 : 0;
  } else if ((*env)->IsInstanceOf(env, o, c_number)) {
    v->type = NN_JS_NUMBER;
    v->number = (*env)->CallDoubleMethod(env, o, m_numberValue);
  } else if ((*env)->IsInstanceOf(env, o, c_bytes)) {
    jsize n = (*env)->GetArrayLength(env, (jarray)o);
    v->type = NN_JS_BYTES;
    v->data = malloc(n ? (size_t)n : 1);
    v->len = v->data ? (size_t)n : 0; // (out of memory: no bytes, not n bytes at NULL)
    if (v->data) (*env)->GetByteArrayRegion(env, (jbyteArray)o, 0, n, (jbyte*)v->data);
  } else {
    v->type = NN_JS_UNDEFINED; // Kotlin Unit: no value
  }
  if ((*env)->ExceptionCheck(env)) {
    (*env)->ExceptionClear(env);
    free(v->data);
    memset(v, 0, sizeof *v);
    v->type = NN_JS_UNDEFINED;
    return -1;
  }
  return 0;
}

static void return_java(nn_js_call* call, JNIEnv* env, jobject o) {
  nn_js_value v;
  from_java(env, o, &v);
  switch (v.type) {
    case NN_JS_NULL: nn_js_return_null(call); break;
    case NN_JS_BOOL: nn_js_return_bool(call, v.number != 0); break;
    case NN_JS_NUMBER: nn_js_return_number(call, v.number); break;
    case NN_JS_STRING: nn_js_return_string(call, v.data ? v.data : "", v.len); break;
    case NN_JS_BYTES: nn_js_return_bytes(call, (const uint8_t*)v.data, v.len); break;
    default: break;
  }
  free(v.data);
}

static jobjectArray java_args(JNIEnv* env, nn_js_call* call, int from) {
  int n = nn_js_argc(call) - from;
  if (n < 0) n = 0;
  jobjectArray a = (*env)->NewObjectArray(env, n, c_object, NULL);
  for (int i = 0; i < n; i++) {
    jobject o = to_java(env, nn_js_arg(call, from + i));
    (*env)->SetObjectArrayElement(env, a, i, o);
    if (o) (*env)->DeleteLocalRef(env, o);
  }
  return a;
}

/** A Kotlin exception from an upcall becomes a JS error (`code` from NNJSError). True if there was one. */
static int rethrow(nn_js_call* call, JNIEnv* env) {
  jthrowable t = (*env)->ExceptionOccurred(env);
  if (!t) return 0;
  (*env)->ExceptionClear(env);
  char* message = NULL;
  char* code = NULL;
  size_t n;
  jstring m = (jstring)(*env)->CallObjectMethod(env, t, m_throwableMessage);
  if ((*env)->ExceptionCheck(env)) (*env)->ExceptionClear(env);
  if (m) message = utf8_of(env, m, &n);
  if ((*env)->IsInstanceOf(env, t, c_jsError)) {
    jstring c = (jstring)(*env)->GetObjectField(env, t, f_jsErrorCode);
    if (c) code = utf8_of(env, c, &n);
  }
  if (call) nn_js_throw(call, message ? message : "native error", code);
  else LOGE("%s", message ? message : "native error");
  free(message);
  free(code);
  return 1;
}

static host* host_of(nn_js_call* call, void* data) { (void)call; return (host*)data; }

// ---- __nnHost ----------------------------------------------------------------------------------------------------

static void fn_setTimer(nn_js_call* call, void* data, int magic) {
  host* h = host_of(call, data);
  long long t0 = now_ns();
  nn_js_value id = nn_js_arg(call, 0), ms = nn_js_arg(call, 1);
  if (magic == 0) (*h->env)->CallVoidMethod(h->env, h->self, m_setTimer, (jint)id.number, ms.type == NN_JS_NUMBER ? ms.number : 0.0);
  else (*h->env)->CallVoidMethod(h->env, h->self, m_clearTimer, (jint)id.number);
  rethrow(call, h->env);
  h->upcallNs += now_ns() - t0;
}

static void fn_now(nn_js_call* call, void* data, int magic) {
  (void)data; (void)magic;
  nn_js_return_number(call, now_ns() / 1e6);
}

static void fn_log(nn_js_call* call, void* data, int magic) {
  (void)magic;
  host* h = host_of(call, data);
  long long t0 = now_ns();
  nn_js_value level = nn_js_arg(call, 0), msg = nn_js_arg(call, 1);
  jstring s = msg.type == NN_JS_STRING ? new_jstring(h->env, msg.data, msg.len) : (*h->env)->NewStringUTF(h->env, "");
  (*h->env)->CallVoidMethod(h->env, h->self, m_log, (jint)level.number, s);
  (*h->env)->DeleteLocalRef(h->env, s);
  rethrow(call, h->env);
  h->upcallNs += now_ns() - t0;
}

/** The asset `prefix/path`, preferring the engine's bytecode (`x.js` -> `x.hbc`). NULL if neither exists. */
static AAsset* open_script(host* h, const char* path, size_t n) {
  char full[1024];
  const char* suffix = nn_js_bytecode_suffix();
  if (suffix && n > 3 && strcmp(path + n - 3, ".js") == 0) {
    snprintf(full, sizeof full, "%s/%.*s%s", h->prefix, (int)(n - 3), path, suffix);
    AAsset* a = AAssetManager_open(h->assets, full, AASSET_MODE_BUFFER);
    if (a) return a;
  }
  snprintf(full, sizeof full, "%s/%.*s", h->prefix, (int)n, path);
  return AAssetManager_open(h->assets, full, AASSET_MODE_BUFFER);
}

static void close_asset(void* a) { AAsset_close((AAsset*)a); }

/** A whole file, NUL-terminated; NULL if it cannot be read. */
static uint8_t* read_file(const char* path, size_t* n) {
  FILE* f = fopen(path, "rb");
  if (!f) return NULL;
  uint8_t* buf = NULL;
  if (fseek(f, 0, SEEK_END) == 0) {
    long len = ftell(f);
    if (len >= 0 && fseek(f, 0, SEEK_SET) == 0 && (buf = malloc((size_t)len + 1))) {
      if (fread(buf, 1, (size_t)len, f) == (size_t)len) { buf[len] = 0; *n = (size_t)len; }
      else { free(buf); buf = NULL; }
    }
  }
  fclose(f);
  return buf;
}

static void fn_loadScript(nn_js_call* call, void* data, int magic) {
  (void)magic;
  host* h = host_of(call, data);
  nn_js_value p = nn_js_arg(call, 0);
  if (p.type != NN_JS_STRING) { nn_js_throw(call, "next-native: loadScript needs a path", NULL); return; }
  char url[600];
  snprintf(url, sizeof url, "next-native://%.*s", (int)p.len, p.data);
  if (h->resolve) {
    // a deployment adopted over the air: "asset:<path>" (the APK's copy of the same blob) or "file:<path>" (a verified
    // downloaded blob); NULL: the deployment has no such chunk, or it is damaged (deleted)
    long long t0 = now_ns();
    JNIEnv* env = h->env;
    jstring jp = new_jstring(env, p.data, p.len);
    jstring r = (jstring)(*env)->CallObjectMethod(env, h->self, m_resolveScript, jp);
    (*env)->DeleteLocalRef(env, jp);
    h->upcallNs += now_ns() - t0;
    if (rethrow(call, env)) return;
    size_t whereLen = 0;
    char* where = r ? utf8_of(env, r, &whereLen) : NULL;
    if (r) (*env)->DeleteLocalRef(env, r);
    if (where && strncmp(where, "file:", 5) == 0) {
      size_t n = 0;
      uint8_t* code = read_file(where + 5, &n);
      free(where);
      if (!code) {
        char m[700];
        snprintf(m, sizeof m, "next-native: cannot read the islands chunk %.*s", (int)p.len, p.data);
        nn_js_throw(call, m, NULL);
        return;
      }
      long long t1 = now_ns();
      nn_js_return_eval(call, code, n, url, code, free);
      h->loads++;
      h->loadMs += (now_ns() - t1) / 1e6;
      return;
    }
    if (where && strncmp(where, "asset:", 6) == 0) {
      AAsset* a = open_script(h, where + 6, whereLen - 6);
      free(where);
      const void* buf = a ? AAsset_getBuffer(a) : NULL;
      if (!buf) {
        if (a) AAsset_close(a);
        char m[700];
        snprintf(m, sizeof m, "next-native: cannot read the islands chunk %.*s", (int)p.len, p.data);
        nn_js_throw(call, m, NULL);
        return;
      }
      long long t1 = now_ns();
      nn_js_return_eval(call, buf, (size_t)AAsset_getLength(a), url, a, close_asset);
      h->loads++;
      h->loadMs += (now_ns() - t1) / 1e6;
      return;
    }
    free(where);
    char m[700];
    snprintf(m, sizeof m, "next-native: the deployment has no islands chunk %.*s (or it is damaged)", (int)p.len, p.data);
    nn_js_throw(call, m, NULL);
    return;
  }
  AAsset* a = open_script(h, p.data, p.len);
  const void* buf = a ? AAsset_getBuffer(a) : NULL;
  if (!buf) {
    if (a) AAsset_close(a);
    char m[600];
    snprintf(m, sizeof m, "next-native: cannot read the islands chunk %.*s", (int)p.len, p.data);
    nn_js_throw(call, m, NULL);
    return;
  }
  long long t0 = now_ns();
  nn_js_return_eval(call, buf, (size_t)AAsset_getLength(a), url, a, close_asset);
  h->loads++;
  h->loadMs += (now_ns() - t0) / 1e6;
}

static void fn_callModule(nn_js_call* call, void* data, int magic) {
  host* h = host_of(call, data);
  JNIEnv* env = h->env;
  long long t0 = now_ns();
  jobjectArray args = java_args(env, call, 0);
  if (magic == 0) {
    (*env)->CallVoidMethod(env, h->self, m_callModule, args);
  } else {
    jobject r = (*env)->CallObjectMethod(env, h->self, m_callModuleSync, args);
    if (!rethrow(call, env)) return_java(call, env, r);
    if (r) (*env)->DeleteLocalRef(env, r);
  }
  rethrow(call, env);
  (*env)->DeleteLocalRef(env, args);
  h->upcallNs += now_ns() - t0;
}

// ---- __nn --------------------------------------------------------------------------------------------------------

static void fn_commit(nn_js_call* call, void* data, int magic) {
  (void)magic;
  host* h = host_of(call, data);
  JNIEnv* env = h->env;
  long long t0 = now_ns();
  nn_js_value ops = nn_js_arg(call, 0), root = nn_js_arg(call, 1);
  if (ops.type != NN_JS_STRING) return;
  jbyteArray bytes = (*env)->NewByteArray(env, (jsize)ops.len);
  if (!bytes) { rethrow(call, env); return; }
  (*env)->SetByteArrayRegion(env, bytes, 0, (jsize)ops.len, (const jbyte*)ops.data);
  (*env)->CallVoidMethod(env, h->self, m_commit, bytes, (jint)(root.type == NN_JS_NUMBER ? root.number : 0));
  (*env)->DeleteLocalRef(env, bytes);
  rethrow(call, env);
  long long dt = now_ns() - t0;
  h->upcallNs += dt;
  h->commitNs += dt;
  h->commits++;
  h->commitBytes += (long)ops.len;
}

static const char* const NN_NAMES[] = {"navigate", "openURL", "back", "refresh", "forward", "reset", "prefetch", "webReply", "formOp", "islandError",
                                       "callServer", "missingModule", // missingModule: dev (NNDevHooks.missingModule; islands.js load)
                                       "islandHeld", // islandHeld: islands.js renderIsland (NNNavigator.holdsChanged)
                                       "remountSegment", // islands.js redirected (NNIslands.remountSegment)
                                       "boundariesBetween"}; // islands.js boundaryFor (NNScreen.boundariesBetween)

static const char* const WEB_NAMES[] = {"digest", "storageLoad", "storageEntries", "storageSet", "storageClear", "fetch", "fetchRead", "fetchAbort",
                                        "pageFetch", "pageRequest", // the runtime's own requests through a page's fetch (js/NNPageFetch.kt)
                                        "bodyMarkup", // a script's <body> markup over the screen (web/NNBodyMarkup.kt)
                                        "ready", "origin", "navigatorInfo", "env", "historyLength", "observe", "unobserve", "requestFrame",
                                        "navigate", "back", "reload", "clipboardWrite", "clipboardRead", "share", "intl",
                                        "setRootTheme", "cookies", "setCookie", "imageSize", "readFile", "blobURL", "revokeBlobURL",
                                        "sameDocument", "traverse", "haptic", "dialog",
                                        "idbExec",
                                        "geo", // navigator.geolocation (js/NNGeolocation.kt)
                                        "opfs", // navigator.storage.getDirectory() (js/NNFileSystem.kt)
                                        "motion", // devicemotion / deviceorientation (js/NNMotion.kt)
                                        "contacts", // navigator.contacts (js/NNContactPicker.kt)
                                        "barcode", // BarcodeDetector (js/NNBarcode.kt)
                                        "webauthn", // navigator.credentials: passkeys (js/NNWebAuthn.kt)
                                        "mic", // getUserMedia({audio}) + MediaRecorder (js/NNRecorder.kt)
                                        "audio", // Web Audio's analysers: the microphone's samples (js/NNRecorder.kt NNAudioCapture)
                                        "wakeLock", // navigator.wakeLock (app/NNWakeLock.kt)
                                        "motionAbsolute", // its presence: window has ondeviceorientationabsolute (iOS: not)
                                        "orientationLock", // screen.orientation.lock / unlock (app/NNOrientation.kt)
                                        "wsOpen", "wsSend", "wsClose", // WebSocket (js/NNWebSocket.kt)
                                        "windowEvent", // the app's window events for the web island pages (src/runtime/window-events.js)
                                        "navigateListen", "navigateDone"}; // window.navigation's navigate listeners (src/runtime/web/navigation.js)

static void upcall(nn_js_call* call, host* h, jmethodID m, const char* name) {
  JNIEnv* env = h->env;
  long long t0 = now_ns();
  jstring n = (*env)->NewStringUTF(env, name);
  jobjectArray args = java_args(env, call, 0);
  jobject r = (*env)->CallObjectMethod(env, h->self, m, n, args);
  if (!rethrow(call, env)) return_java(call, env, r);
  if (r) (*env)->DeleteLocalRef(env, r);
  (*env)->DeleteLocalRef(env, args);
  (*env)->DeleteLocalRef(env, n);
  h->upcallNs += now_ns() - t0;
}

static void fn_nn(nn_js_call* call, void* data, int magic) { upcall(call, host_of(call, data), m_nn, NN_NAMES[magic]); }
static void fn_web(nn_js_call* call, void* data, int magic) { upcall(call, host_of(call, data), m_web, WEB_NAMES[magic]); }

// ---- __nnWeb natives that need no JVM ----------------------------------------------------------------------------

static void fn_utf8Encode(nn_js_call* call, void* data, int magic) {
  (void)data; (void)magic;
  nn_js_value s = nn_js_arg(call, 0);
  if (s.type == NN_JS_STRING) nn_js_return_bytes(call, (const uint8_t*)s.data, s.len);
  else nn_js_return_bytes(call, (const uint8_t*)"", 0);
}

/** TextDecoder: invalid sequences become U+FFFD (per maximal subpart); `fatal` returns null instead. */
static void fn_utf8Decode(nn_js_call* call, void* data, int magic) {
  (void)data; (void)magic;
  nn_js_value b = nn_js_arg(call, 0), fatal = nn_js_arg(call, 1), ignoreBOM = nn_js_arg(call, 2);
  if (b.type != NN_JS_BYTES) { nn_js_return_string(call, "", 0); return; }
  const unsigned char* p = (const unsigned char*)b.data;
  size_t n = b.len, i = 0;
  if (!(ignoreBOM.type == NN_JS_BOOL && ignoreBOM.number) && n >= 3 && p[0] == 0xEF && p[1] == 0xBB && p[2] == 0xBF) i = 3;
  char* out = malloc(n * 3 + 1);
  size_t o = 0;
  if (!out) return;
  while (i < n) {
    unsigned c = p[i];
    if (c < 0x80) { out[o++] = (char)c; i++; continue; }
    int need = c >= 0xC2 && c < 0xE0 ? 1 : c >= 0xE0 && c < 0xF0 ? 2 : c >= 0xF0 && c < 0xF5 ? 3 : 0;
    size_t k = 1;
    unsigned lo = 0x80, hi = 0xBF;
    if (c == 0xE0) lo = 0xA0;
    else if (c == 0xED) hi = 0x9F;
    else if (c == 0xF0) lo = 0x90;
    else if (c == 0xF4) hi = 0x8F;
    int ok = need > 0;
    for (; ok && k <= (size_t)need; k++) {
      if (i + k >= n) { ok = 0; break; }
      unsigned d = p[i + k];
      if (k == 1 ? (d < lo || d > hi) : (d & 0xC0) != 0x80) { ok = 0; break; }
    }
    if (ok) {
      memcpy(out + o, p + i, (size_t)need + 1);
      o += (size_t)need + 1;
      i += (size_t)need + 1;
    } else {
      if (fatal.type == NN_JS_BOOL && fatal.number) { free(out); nn_js_return_null(call); return; }
      out[o++] = (char)0xEF; out[o++] = (char)0xBF; out[o++] = (char)0xBD;
      i += need > 0 ? k : 1; // past the maximal subpart
    }
  }
  nn_js_return_string(call, out, o);
  free(out);
}

static void fn_randomBytes(nn_js_call* call, void* data, int magic) {
  (void)data; (void)magic;
  nn_js_value b = nn_js_arg(call, 0);
  if (b.type == NN_JS_BYTES && b.len) arc4random_buf(b.data, b.len);
}

static void fn_randomUUID(nn_js_call* call, void* data, int magic) {
  (void)data; (void)magic;
  unsigned char r[16];
  arc4random_buf(r, sizeof r);
  r[6] = (r[6] & 0x0F) | 0x40;
  r[8] = (r[8] & 0x3F) | 0x80;
  char s[37];
  snprintf(s, sizeof s, "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x", r[0], r[1], r[2], r[3], r[4], r[5], r[6],
           r[7], r[8], r[9], r[10], r[11], r[12], r[13], r[14], r[15]);
  nn_js_return_string(call, s, 36);
}

// Compression / DecompressionStream (web/compression.js), the twin of NNWebHost.swift's NNZlibStreams (the same zlib):
// zlib(id, kind, bytes, end) -> the output bytes, or an error message (the output made before it then comes from
// zlib(id, "", null, true), which also frees a stream). kind: "compress <format>" / "decompress <format>".
typedef struct zs {
  struct zs* next;
  int id, compress, ended;
  z_stream z;
  uint8_t* out; // output not yet returned (an error's)
  size_t len, cap;
} zs;

// A decompression call's output at most (one written chunk's): a gzip bomb fails with "Out of memory." instead of growing
// the process past its memory limit; compression output is bounded by its input (iOS twin: NNWebZlib.maxOutputBytes).
#define NN_ZLIB_MAX_OUT ((size_t)64 * 1024 * 1024)

static int zs_put(zs* s, const uint8_t* b, size_t n) {
  if (!s->compress && (n > NN_ZLIB_MAX_OUT || s->len > NN_ZLIB_MAX_OUT - n)) return 0;
  size_t need = s->len + n;
  if (need < n) return 0; // (size_t overflow)
  if (need > s->cap) {
    size_t cap = s->cap ? s->cap : 16384;
    while (cap < need) cap = cap > SIZE_MAX / 2 ? need : cap * 2; // (doubling past SIZE_MAX wrapped to 0: no end)
    uint8_t* out = realloc(s->out, cap);
    if (!out) return 0;
    s->out = out;
    s->cap = cap;
  }
  memcpy(s->out + s->len, b, n);
  s->len = need;
  return 1;
}

static void zs_free(host* h, zs* s) {
  for (zs** p = &h->zlib; *p; p = &(*p)->next)
    if (*p == s) { *p = s->next; break; }
  if (s->compress) deflateEnd(&s->z); else inflateEnd(&s->z);
  free(s->out);
  free(s);
}

/** Runs zlib over `in` (Z_FINISH when `end`), the output appended to s->out; NULL, or the error (a TypeError's message). */
static const char* zs_run(zs* s, const uint8_t* in, size_t n, int end) {
  uint8_t buf[16384];
  s->z.next_in = (Bytef*)in;
  s->z.avail_in = (uInt)n;
  for (;;) {
    if (!s->compress && s->ended) return s->z.avail_in ? "Junk found after end of compressed data." : NULL;
    s->z.next_out = buf;
    s->z.avail_out = sizeof buf;
    int r = s->compress ? deflate(&s->z, end ? Z_FINISH : Z_NO_FLUSH) : inflate(&s->z, Z_NO_FLUSH);
    if (!zs_put(s, buf, sizeof buf - s->z.avail_out)) return "Out of memory.";
    if (r == Z_STREAM_END) { s->ended = 1; if (s->compress) return NULL; continue; }
    if (r != Z_OK && r != Z_BUF_ERROR) return "The compressed data was not valid.";
    if (s->z.avail_out) return !s->compress && end ? "Compressed input was truncated." : NULL; // all input taken
  }
}

static void fn_zlib(nn_js_call* call, void* data, int magic) {
  (void)magic;
  host* h = data;
  nn_js_value id = nn_js_arg(call, 0), kind = nn_js_arg(call, 1), bytes = nn_js_arg(call, 2), end = nn_js_arg(call, 3);
  int n = id.type == NN_JS_NUMBER ? (int)id.number : 0;
  zs* s = h->zlib;
  while (s && s->id != n) s = s->next;
  if (!s && kind.type == NN_JS_STRING && kind.len) {
    const char* k = kind.data;
    int compress = kind.len > 9 && !strncmp(k, "compress ", 9);
    const char* format = k + (compress ? 9 : kind.len > 11 && !strncmp(k, "decompress ", 11) ? 11 : kind.len);
    size_t flen = kind.len - (size_t)(format - k);
    int bits = flen == 4 && !strncmp(format, "gzip", 4) ? 31 : flen == 7 && !strncmp(format, "deflate", 7) ? 15
             : flen == 11 && !strncmp(format, "deflate-raw", 11) ? -15 : 0;
    s = bits ? calloc(1, sizeof *s) : NULL;
    if (!s) { nn_js_return_string(call, "Unsupported compression format.", 31); return; }
    s->id = n;
    s->compress = compress;
    int r = compress ? deflateInit2(&s->z, Z_DEFAULT_COMPRESSION, Z_DEFLATED, bits, 8, Z_DEFAULT_STRATEGY) : inflateInit2(&s->z, bits);
    if (r != Z_OK) { free(s); nn_js_return_string(call, "Out of memory.", 14); return; }
    s->next = h->zlib;
    h->zlib = s;
  }
  if (!s) { nn_js_return_bytes(call, (const uint8_t*)"", 0); return; }
  if (!(kind.type == NN_JS_STRING && kind.len)) { // free; the output an error left
    nn_js_return_bytes(call, s->out ? s->out : (const uint8_t*)"", s->len);
    zs_free(h, s);
    return;
  }
  s->len = 0;
  const char* error = zs_run(s, bytes.type == NN_JS_BYTES ? (const uint8_t*)bytes.data : (const uint8_t*)"", bytes.type == NN_JS_BYTES ? bytes.len : 0,
                             end.type == NN_JS_BOOL && end.number != 0);
  if (error) { nn_js_return_string(call, error, strlen(error)); return; } // (freed by the call that takes the output)
  nn_js_return_bytes(call, s->out ? s->out : (const uint8_t*)"", s->len);
  s->len = 0;
  if (end.type == NN_JS_BOOL && end.number != 0) zs_free(h, s);
}

static void on_rejection(void* data, const char* error) {
  host* h = data;
  JNIEnv* env = h->env;
  jstring s = new_jstring(env, error, strlen(error));
  (*env)->CallVoidMethod(env, h->self, m_rejection, s);
  (*env)->DeleteLocalRef(env, s);
  rethrow(NULL, env);
}

// ---- JNI ---------------------------------------------------------------------------------------------------------

static jclass global_class(JNIEnv* env, const char* name) {
  jclass c = (*env)->FindClass(env, name);
  return c ? (jclass)(*env)->NewGlobalRef(env, c) : NULL;
}

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void* reserved) {
  (void)reserved;
  g_vm = vm;
  JNIEnv* env;
  if ((*vm)->GetEnv(vm, (void**)&env, JNI_VERSION_1_6) != JNI_OK) return JNI_ERR;
  jclass e = (*env)->FindClass(env, "dev/nextnative/js/NNJSEngine");
  if (!e) return JNI_ERR;
  m_setTimer = (*env)->GetMethodID(env, e, "onSetTimer", "(ID)V");
  m_clearTimer = (*env)->GetMethodID(env, e, "onClearTimer", "(I)V");
  m_log = (*env)->GetMethodID(env, e, "onLog", "(ILjava/lang/String;)V");
  m_commit = (*env)->GetMethodID(env, e, "onCommit", "([BI)V");
  m_nn = (*env)->GetMethodID(env, e, "onNN", "(Ljava/lang/String;[Ljava/lang/Object;)Ljava/lang/Object;");
  m_web = (*env)->GetMethodID(env, e, "onWeb", "(Ljava/lang/String;[Ljava/lang/Object;)Ljava/lang/Object;");
  m_callModule = (*env)->GetMethodID(env, e, "onCallModule", "([Ljava/lang/Object;)V");
  m_callModuleSync = (*env)->GetMethodID(env, e, "onCallModuleSync", "([Ljava/lang/Object;)Ljava/lang/Object;");
  m_rejection = (*env)->GetMethodID(env, e, "onUnhandledRejection", "(Ljava/lang/String;)V");
  m_inspectorMessage = (*env)->GetMethodID(env, e, "onInspectorMessage", "(Ljava/lang/String;)V");
  m_inspectorWake = (*env)->GetMethodID(env, e, "onInspectorWake", "()V");
  m_resolveScript = (*env)->GetMethodID(env, e, "onResolveScript", "(Ljava/lang/String;)Ljava/lang/String;");
  c_double = global_class(env, "java/lang/Double");
  c_boolean = global_class(env, "java/lang/Boolean");
  c_string = global_class(env, "java/lang/String");
  c_bytes = global_class(env, "[B");
  c_number = global_class(env, "java/lang/Number");
  c_jsError = global_class(env, "dev/nextnative/js/NNJSError");
  c_object = global_class(env, "java/lang/Object"); // (java_args: a FindClass per upcall leaked a local ref each)
  m_doubleOf = (*env)->GetStaticMethodID(env, c_double, "valueOf", "(D)Ljava/lang/Double;");
  m_booleanOf = (*env)->GetStaticMethodID(env, c_boolean, "valueOf", "(Z)Ljava/lang/Boolean;");
  m_numberValue = (*env)->GetMethodID(env, c_number, "doubleValue", "()D");
  m_booleanValue = (*env)->GetMethodID(env, c_boolean, "booleanValue", "()Z");
  jclass t = (*env)->FindClass(env, "java/lang/Throwable");
  m_throwableMessage = (*env)->GetMethodID(env, t, "getMessage", "()Ljava/lang/String;");
  f_jsErrorCode = (*env)->GetFieldID(env, c_jsError, "code", "Ljava/lang/String;");
  if ((*env)->ExceptionCheck(env) || !m_rejection || !f_jsErrorCode || !m_resolveScript) return JNI_ERR;
  if (nn_js_engine_on_load(vm) != 0) return JNI_ERR;
  return JNI_VERSION_1_6;
}

#define H(handle) ((host*)(intptr_t)(handle))

static void define(host* h, const char* object, const char* name, int arity, nn_js_host_fn fn, int magic) {
  nn_js_define(h->js, object, name, arity, fn, h, magic);
}

JNIEXPORT jstring JNICALL Java_dev_nextnative_js_NNJSEngine_nativeEngineName(JNIEnv* env, jclass c) {
  (void)c;
  return (*env)->NewStringUTF(env, nn_js_engine_name());
}

JNIEXPORT jlong JNICALL Java_dev_nextnative_js_NNJSEngine_nativeCreate(JNIEnv* env, jobject self, jobject assets, jstring prefix,
                                                                     jboolean intl, jboolean jit) {
  host* h = calloc(1, sizeof *h);
  if (!h) return 0;
  h->env = env;
  h->self = (*env)->NewGlobalRef(env, self);
  h->assets = AAssetManager_fromJava(env, assets);
  const char* p = (*env)->GetStringUTFChars(env, prefix, NULL);
  snprintf(h->prefix, sizeof h->prefix, "%s", p);
  (*env)->ReleaseStringUTFChars(env, prefix, p);
  nn_js_config cfg = {.intl = intl, .jit = jit, .on_unhandled_rejection = on_rejection, .host = h};
  h->js = nn_js_create(&cfg);
  if (!h->js) {
    (*env)->DeleteGlobalRef(env, h->self);
    free(h);
    return 0;
  }
  define(h, "__nnHost", "setTimer", 2, fn_setTimer, 0);
  define(h, "__nnHost", "clearTimer", 1, fn_setTimer, 1);
  define(h, "__nnHost", "now", 0, fn_now, 0);
  define(h, "__nnHost", "log", 2, fn_log, 0);
  define(h, "__nnHost", "loadScript", 1, fn_loadScript, 0);
  define(h, "__nnHost", "callModule", 4, fn_callModule, 0);
  define(h, "__nnHost", "callModuleSync", 3, fn_callModule, 1);
  define(h, "__nn", "commit", 2, fn_commit, 0);
  for (int i = 0; i < (int)(sizeof NN_NAMES / sizeof *NN_NAMES); i++) define(h, "__nn", NN_NAMES[i], 2, fn_nn, i);
  define(h, "__nnWeb", "utf8Encode", 1, fn_utf8Encode, 0);
  define(h, "__nnWeb", "utf8Decode", 3, fn_utf8Decode, 0);
  define(h, "__nnWeb", "randomBytes", 1, fn_randomBytes, 0);
  define(h, "__nnWeb", "randomUUID", 0, fn_randomUUID, 0);
  define(h, "__nnWeb", "zlib", 4, fn_zlib, 0);
  for (int i = 0; i < (int)(sizeof WEB_NAMES / sizeof *WEB_NAMES); i++) define(h, "__nnWeb", WEB_NAMES[i], 2, fn_web, i);
  return (jlong)(intptr_t)h;
}

JNIEXPORT void JNICALL Java_dev_nextnative_js_NNJSEngine_nativeDestroy(JNIEnv* env, jobject self, jlong handle) {
  (void)self;
  host* h = H(handle);
  if (!h) return;
  nn_js_destroy(h->js);
  while (h->zlib) zs_free(h, h->zlib);
  (*env)->DeleteGlobalRef(env, h->self);
  free(h);
}

static void throw_js(JNIEnv* env, const char* message) {
  jclass c = (*env)->FindClass(env, "dev/nextnative/js/NNJSException");
  if (c) (*env)->ThrowNew(env, c, message ? message : "JavaScript error");
}

/** The pinned compiler produced these with libnnjs. No per-launch source
 * conversion or asset lookup. A source build returns null for Kotlin's eval. */
JNIEXPORT jstring JNICALL Java_dev_nextnative_js_NNJSEngine_nativeBoot(JNIEnv* env, jobject self, jlong handle, jboolean intl) {
  (void)self;
#ifdef NN_BOOT_BYTECODE
  extern const uint8_t NNPolyfills[], NNIntl[];
  extern const size_t NNPolyfillsSize, NNIntlSize;
  host* h = H(handle);
  h->env = env;
  nn_js_value out = {0};
  char* error = NULL;
  int status = nn_js_eval(h->js, intl ? NNIntl : NNPolyfills, intl ? NNIntlSize : NNPolyfillsSize,
                          intl ? "next-native://NNIntl.js" : "next-native://NNPolyfills.js", NULL, NULL, &out, &error);
  jstring result = NULL;
  if (status != 0) throw_js(env, error);
  else if (out.type == NN_JS_STRING) result = new_jstring(env, out.data, out.len);
  else throw_js(env, "next-native: unexpected boot script result");
  free(error);
  nn_js_value_free(&out);
  return result;
#else
  return NULL;
#endif
}

/** Evaluates `prefix/path`, the engine's bytecode (`x.js` -> `x.hbc`) when the build compiled it. */
JNIEXPORT void JNICALL Java_dev_nextnative_js_NNJSEngine_nativeEvalAsset(JNIEnv* env, jobject self, jlong handle, jstring jpath) {
  (void)self;
  host* h = H(handle);
  h->env = env;
  size_t n;
  char* path = utf8_of(env, jpath, &n);
  AAsset* a = open_script(h, path, n);
  const void* buf = a ? AAsset_getBuffer(a) : NULL;
  if (!buf) {
    if (a) AAsset_close(a);
    char m[600];
    snprintf(m, sizeof m, "next-native: cannot read %s/%s", h->prefix, path);
    free(path);
    throw_js(env, m);
    return;
  }
  char url[600];
  snprintf(url, sizeof url, "next-native://%s", path);
  free(path);
  char* error = NULL;
  if (nn_js_eval(h->js, buf, (size_t)AAsset_getLength(a), url, a, close_asset, NULL, &error) != 0) {
    throw_js(env, error);
    free(error);
  }
}

/** Evaluates the file at `jpath` (a verified downloaded blob: source) as `url`. */
JNIEXPORT void JNICALL Java_dev_nextnative_js_NNJSEngine_nativeEvalFile(JNIEnv* env, jobject self, jlong handle, jstring jpath, jstring jurl) {
  (void)self;
  host* h = H(handle);
  h->env = env;
  size_t pn, un, n = 0;
  char* path = utf8_of(env, jpath, &pn);
  char* url = utf8_of(env, jurl, &un);
  uint8_t* code = read_file(path, &n);
  if (!code) {
    char m[700];
    snprintf(m, sizeof m, "next-native: cannot read %s", path);
    free(path);
    free(url);
    throw_js(env, m);
    return;
  }
  free(path);
  char* error = NULL;
  int r = nn_js_eval(h->js, code, n, url, code, free, NULL, &error);
  free(url);
  if (r != 0) {
    throw_js(env, error);
    free(error);
  }
}

/** loadScript asks Kotlin where each chunk is (NNJSEngine.onResolveScript): a deployment adopted over the air. */
JNIEXPORT void JNICALL Java_dev_nextnative_js_NNJSEngine_nativeSetResolver(JNIEnv* env, jobject self, jlong handle, jboolean on) {
  (void)env;
  (void)self;
  H(handle)->resolve = on ? 1 : 0;
}

JNIEXPORT void JNICALL Java_dev_nextnative_js_NNJSEngine_nativeEvalSource(JNIEnv* env, jobject self, jlong handle, jstring source, jstring jurl) {
  (void)self;
  host* h = H(handle);
  h->env = env;
  size_t n, un;
  char* code = utf8_of(env, source, &n);
  char* url = utf8_of(env, jurl, &un);
  char* error = NULL;
  int r = nn_js_eval(h->js, (const uint8_t*)code, n, url, code, free, NULL, &error);
  free(url);
  if (r != 0) {
    throw_js(env, error);
    free(error);
  }
}

/** globalThis[fn](...args) with Double/Integer/Long/Boolean/String/ByteArray/null arguments; the result as a Double,
 *  Boolean, String or null. A JS error throws NNJSException. */
JNIEXPORT jobject JNICALL Java_dev_nextnative_js_NNJSEngine_nativeCall(JNIEnv* env, jobject self, jlong handle, jstring jfn, jobjectArray jargs) {
  (void)self;
  host* h = H(handle);
  h->env = env;
  nn_js_value local[8];
  int argc = jargs ? (*env)->GetArrayLength(env, jargs) : 0;
  nn_js_value* args = argc <= 8 ? local : calloc((size_t)argc, sizeof(*args));
  if (!args) {
    throw_js(env, "next-native: could not allocate JavaScript call arguments");
    return NULL;
  }
  for (int i = 0; i < argc; i++) {
    jobject o = (*env)->GetObjectArrayElement(env, jargs, i);
    from_java(env, o, &args[i]);
    if (o) (*env)->DeleteLocalRef(env, o);
  }
  const char* fn = (*env)->GetStringUTFChars(env, jfn, NULL);
  nn_js_value out = {0};
  char* error = NULL;
  int r = nn_js_call_global(h->js, fn, args, argc, &out, &error);
  (*env)->ReleaseStringUTFChars(env, jfn, fn);
  for (int i = 0; i < argc; i++) free(args[i].data);
  if (args != local) free(args);
  jobject result = NULL;
  if (r == -1) {
    throw_js(env, error);
  } else if (r == 0 && !(*env)->ExceptionCheck(env)) {
    result = to_java(env, out);
  }
  free(error);
  nn_js_value_free(&out);
  return result;
}

/** __nnFireTimer(id): the hot path of React's scheduler (setImmediate), without boxing. Errors go to the log. */
JNIEXPORT void JNICALL Java_dev_nextnative_js_NNJSEngine_nativeFireTimer(JNIEnv* env, jobject self, jlong handle, jint id) {
  (void)self;
  host* h = H(handle);
  h->env = env;
  nn_js_value arg = {.type = NN_JS_NUMBER, .number = id};
  char* error = NULL;
  if (nn_js_call_global(h->js, "__nnFireTimer", &arg, 1, NULL, &error) == -1) {
    jstring s = new_jstring(env, error, strlen(error));
    (*env)->CallVoidMethod(env, h->self, m_log, (jint)3, s);
    (*env)->DeleteLocalRef(env, s);
    rethrow(NULL, env);
  }
  free(error);
}

JNIEXPORT void JNICALL Java_dev_nextnative_js_NNJSEngine_nativeGc(JNIEnv* env, jobject self, jlong handle) {
  (void)env; (void)self;
  nn_js_gc(H(handle)->js);
}

/** The engine's heap numbers plus the host's (upcall time, commits, chunk loads) as one JSON object. */
JNIEXPORT jstring JNICALL Java_dev_nextnative_js_NNJSEngine_nativeStats(JNIEnv* env, jobject self, jlong handle) {
  (void)self;
  host* h = H(handle);
  char* s = nn_js_stats(h->js);
  char buf[1024];
  size_t n = s ? strlen(s) : 0;
  snprintf(buf, sizeof buf, "{\"engine\":\"%s\",\"upcallMs\":%.3f,\"commitMs\":%.3f,\"commits\":%ld,\"commitBytes\":%ld,\"loads\":%ld,\"loadMs\":%.3f%s%.*s",
           nn_js_engine_name(), h->upcallNs / 1e6, h->commitNs / 1e6, h->commits, h->commitBytes, h->loads, h->loadMs, n > 2 ? "," : "}",
           n > 2 ? (int)(n - 1) : 0, n > 2 ? s + 1 : "");
  free(s);
  return (*env)->NewStringUTF(env, buf);
}

JNIEXPORT jlong JNICALL Java_dev_nextnative_js_NNJSEngine_nativeUpcallNanos(JNIEnv* env, jobject self, jlong handle) {
  (void)env; (void)self;
  return H(handle)->upcallNs;
}

// ---- debugger (Hermes debug builds): CDP messages to and from the Kotlin transport (NNInspector) -----------------

/** This thread's JNIEnv (the agent may call back from any thread). Sets *attached=1 when AttachCurrentThread was called. */
static JNIEnv* current_env(int* attached) {
  *attached = 0;
  JNIEnv* env = NULL;
  if ((*g_vm)->GetEnv(g_vm, (void**)&env, JNI_VERSION_1_6) == JNI_OK) return env;
  if ((*g_vm)->AttachCurrentThread(g_vm, &env, NULL) == JNI_OK) { *attached = 1; return env; }
  return NULL;
}

static void inspector_send(void* data, const char* json, size_t len) {
  host* h = data;
  int attached = 0;
  JNIEnv* env = current_env(&attached);
  if (!env) return;
  jstring s = new_jstring(env, json, len);
  if (s) {
    (*env)->CallVoidMethod(env, h->self, m_inspectorMessage, s);
    (*env)->DeleteLocalRef(env, s);
  }
  if ((*env)->ExceptionCheck(env)) (*env)->ExceptionClear(env);
  if (attached) (*g_vm)->DetachCurrentThread(g_vm);
}

static void inspector_wake(void* data) {
  host* h = data;
  int attached = 0;
  JNIEnv* env = current_env(&attached);
  if (!env) return;
  (*env)->CallVoidMethod(env, h->self, m_inspectorWake);
  if ((*env)->ExceptionCheck(env)) (*env)->ExceptionClear(env);
  if (attached) (*g_vm)->DetachCurrentThread(g_vm);
}

JNIEXPORT jboolean JNICALL Java_dev_nextnative_js_NNJSEngine_nativeInspectorStart(JNIEnv* env, jobject self, jlong handle) {
  (void)env; (void)self;
  host* h = H(handle);
  return nn_js_inspector_start(h->js, inspector_send, inspector_wake, h) == 0 ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL Java_dev_nextnative_js_NNJSEngine_nativeInspectorCommand(JNIEnv* env, jobject self, jlong handle, jstring json) {
  (void)self;
  size_t n;
  char* s = utf8_of(env, json, &n);
  if (s) nn_js_inspector_command(H(handle)->js, s, n);
  free(s);
}

JNIEXPORT void JNICALL Java_dev_nextnative_js_NNJSEngine_nativeInspectorRun(JNIEnv* env, jobject self, jlong handle) {
  (void)self;
  host* h = H(handle);
  h->env = env;
  nn_js_inspector_run(h->js);
}

JNIEXPORT void JNICALL Java_dev_nextnative_js_NNJSEngine_nativeInspectorStop(JNIEnv* env, jobject self, jlong handle) {
  (void)env; (void)self;
  nn_js_inspector_stop(H(handle)->js);
}
