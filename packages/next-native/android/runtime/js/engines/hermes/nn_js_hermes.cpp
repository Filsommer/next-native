// nn_js.h on Hermes through JSI: the prebuilt libhermesvm.so of com.facebook.hermes:hermes-android (Maven Central),
// with libjsi.so built from the same Hermes release tag's API/jsi and libfbjni.so (com.facebook.fbjni:fbjni) for its
// Intl. Bytecode is hermesc's output (npm hermes-compiler of the same version); evaluateJavaScript tells it apart from
// source by its magic number and runs it in place (the buffer stays alive with the code).
//
// Nothing may unwind through nn_js_host.c (plain C): host functions are called from a C++ lambda that turns a
// requested throw, or an error of nn_js_return_eval, into a jsi::JSError after the C function returned.
#include "nn_js.h"

#include <fbjni/fbjni.h>
#include <hermes/hermes.h>
#if NN_HERMES_INSPECTOR
#include <hermes/cdp/CDPAgent.h>
#include <hermes/cdp/CDPDebugAPI.h>
#endif
#include <jsi/instrumentation.h>
#include <jsi/jsi.h>

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <exception>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#ifndef NN_HERMES_VERSION
#define NN_HERMES_VERSION "?"
#endif

using namespace facebook;

namespace {

struct Entry {
  nn_js_host_fn fn;
  void* data;
  int magic;
};

/** Code that must stay alive while Hermes runs it (bytecode runs in place). */
class KeptBuffer : public jsi::Buffer {
 public:
  KeptBuffer(const uint8_t* p, size_t n, void* keep, void (*keepFree)(void*)) : p_(p), n_(n), keep_(keep), free_(keepFree) {}
  ~KeptBuffer() override {
    if (free_) free_(keep_);
  }
  size_t size() const override { return n_; }
  const uint8_t* data() const override { return p_; }

 private:
  const uint8_t* p_;
  size_t n_;
  void* keep_;
  void (*free_)(void*);
};

class Bytes : public jsi::MutableBuffer {
 public:
  Bytes(const uint8_t* p, size_t n) : v_(p, p + n) {}
  size_t size() const override { return v_.size(); }
  uint8_t* data() override { return v_.data(); }

 private:
  std::vector<uint8_t> v_;
};

char* dupString(const std::string& s) {
  char* out = static_cast<char*>(malloc(s.size() + 1));
  if (!out) return nullptr;
  memcpy(out, s.data(), s.size());
  out[s.size()] = 0;
  return out;
}

}  // namespace

#if NN_HERMES_INSPECTOR
/** The CDP agent of a debugger-enabled Hermes (the debugOptimized AAR), its runtime task queue and the host's
 *  transport callbacks. */
struct Inspector {
  std::unique_ptr<facebook::hermes::cdp::CDPDebugAPI> api;
  std::unique_ptr<facebook::hermes::cdp::CDPAgent> agent;
  std::mutex mutex;
  std::deque<facebook::hermes::debugger::RuntimeTask> tasks;
  void (*send)(void*, const char*, size_t) = nullptr;
  void (*wake)(void*) = nullptr;
  void* host = nullptr;
};
#endif

struct nn_js {
  std::unique_ptr<facebook::hermes::HermesRuntime> rt;
  std::vector<Entry> fns;
  nn_js_config cfg{};
  std::optional<jsi::Function> uint8Array;
  std::optional<jsi::Function> errorCtor;
  bool reporting = false; // in __nnUncaught: what it throws is only logged
#if NN_HERMES_INSPECTOR
  std::unique_ptr<Inspector> inspector;
#endif
};

/** What no JS caught, to window's listeners first (web/window.js `__nnUncaught`; iOS: JS/Web/NNUncaught.swift): kind
 *  "error" (an exception out of nn_js_call_global), "rejection" / "handled" (the rejection tracker). True when a
 *  listener canceled it: the caller then does not log it. */
static bool uncaught(nn_js* js, const jsi::Value& error, const char* kind) {
  jsi::Runtime& rt = *js->rt;
  if (js->reporting) return false;
  js->reporting = true;
  bool canceled = false;
  try {
    jsi::Value fn = rt.global().getProperty(rt, "__nnUncaught");
    if (fn.isObject() && fn.getObject(rt).isFunction(rt)) {
      jsi::Value r = fn.getObject(rt).getFunction(rt).call(rt, jsi::Value(rt, error), jsi::String::createFromAscii(rt, kind));
      canceled = r.isBool() && r.getBool();
    }
  } catch (const std::exception&) {
  }
  js->reporting = false;
  return canceled;
}

struct nn_js_call {
  nn_js* js;
  jsi::Runtime& rt;
  const jsi::Value* args;
  size_t count;
  std::deque<std::string> strings; // UTF-8 copies of string arguments (stable addresses)
  std::optional<jsi::Value> ret;
  std::exception_ptr error; // nn_js_return_eval threw
  bool throws = false;
  std::string throwMessage, throwCode;
};

extern "C" {

const char* nn_js_engine_name(void) { return "hermes " NN_HERMES_VERSION; }
const char* nn_js_bytecode_suffix(void) { return ".hbc"; }

int nn_js_engine_on_load(void* javaVm) {
  // Hermes's Intl calls com.facebook.hermes.intl.* through fbjni, which needs the VM
  facebook::jni::initialize(static_cast<JavaVM*>(javaVm), [] {});
  return 0;
}

static char* describe(const std::exception& e) {
  // Hermes's stack starts with "Name: message" already; the message alone lacks the error's name
  if (auto* js = dynamic_cast<const jsi::JSError*>(&e)) return dupString(js->getStack().empty() ? js->getMessage() : js->getStack());
  return dupString(e.what());
}

nn_js* nn_js_create(const nn_js_config* config) {
  auto* js = new nn_js();
  if (config) js->cfg = *config;
  auto builder = ::hermes::vm::RuntimeConfig::Builder()
                     .withMicrotaskQueue(true)
                     .withES6Proxy(true)
                     .withES6BlockScoping(true)
                     .withEnableAsyncGenerators(true)
                     .withIntl(js->cfg.intl != 0)
                     .withEnableJIT(js->cfg.jit != 0);
  try {
    js->rt = facebook::hermes::makeHermesRuntime(builder.build());
    jsi::Runtime& rt = *js->rt;
    js->uint8Array = rt.global().getPropertyAsFunction(rt, "Uint8Array");
    js->errorCtor = rt.global().getPropertyAsFunction(rt, "Error");
    if (js->cfg.on_unhandled_rejection) {
      // Hermes's Promise reports unhandled rejections only to this tracker (React Native installs the same one)
      auto hook = jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "onUnhandled"), 2,
          [js](jsi::Runtime& r, const jsi::Value&, const jsi::Value* a, size_t n) {
            if (n > 1 && uncaught(js, a[1], "rejection")) return jsi::Value();
            std::string text = "?";
            if (n > 1) {
              const jsi::Value& e = a[1];
              if (e.isObject()) {
                jsi::Value stack = e.getObject(r).getProperty(r, "stack");
                text = e.toString(r).utf8(r) + (stack.isString() ? "\n" + stack.getString(r).utf8(r) : "");
              } else {
                text = e.toString(r).utf8(r);
              }
            }
            js->cfg.on_unhandled_rejection(js->cfg.host, text.c_str());
            return jsi::Value();
          });
      jsi::Value internal = rt.global().getProperty(rt, "HermesInternal");
      if (internal.isObject()) {
        jsi::Value enable = internal.getObject(rt).getProperty(rt, "enablePromiseRejectionTracker");
        if (enable.isObject() && enable.getObject(rt).isFunction(rt)) {
          jsi::Object options(rt);
          options.setProperty(rt, "allRejections", true);
          options.setProperty(rt, "onUnhandled", hook);
          // a reported one handled later: window's "rejectionhandled"
          options.setProperty(rt, "onHandled", jsi::Function::createFromHostFunction(
              rt, jsi::PropNameID::forAscii(rt, "onHandled"), 2,
              [js](jsi::Runtime&, const jsi::Value&, const jsi::Value* a, size_t n) {
                if (n > 1) uncaught(js, a[1], "handled");
                return jsi::Value();
              }));
          enable.getObject(rt).getFunction(rt).call(rt, options);
        }
      }
    }
  } catch (const std::exception& e) {
    fprintf(stderr, "nn_js_hermes: %s\n", e.what());
    delete js;
    return nullptr;
  }
  return js;
}

void nn_js_destroy(nn_js* js) {
  if (!js) return;
  nn_js_inspector_stop(js);
  js->uint8Array.reset();
  js->errorCtor.reset();
  js->rt.reset();
  delete js;
}

// ---- values ------------------------------------------------------------------------------------------------------

static void toValue(jsi::Runtime& rt, const jsi::Value& v, nn_js_value* out) {
  memset(out, 0, sizeof *out);
  if (v.isUndefined()) out->type = NN_JS_UNDEFINED;
  else if (v.isNull()) out->type = NN_JS_NULL;
  else if (v.isBool()) { out->type = NN_JS_BOOL; out->number = v.getBool() ? 1 : 0; }
  else if (v.isNumber()) { out->type = NN_JS_NUMBER; out->number = v.getNumber(); }
  else if (v.isString()) {
    std::string s = v.getString(rt).utf8(rt);
    out->type = NN_JS_STRING;
    out->data = dupString(s);
    out->len = s.size();
  } else out->type = NN_JS_OTHER;
}

static jsi::Value fromValue(nn_js* js, const nn_js_value& v) {
  jsi::Runtime& rt = *js->rt;
  switch (v.type) {
    case NN_JS_NULL: return jsi::Value::null();
    case NN_JS_BOOL: return jsi::Value(v.number != 0);
    case NN_JS_NUMBER: return jsi::Value(v.number);
    case NN_JS_STRING: return jsi::String::createFromUtf8(rt, reinterpret_cast<const uint8_t*>(v.data ? v.data : ""), v.len);
    case NN_JS_BYTES: {
      jsi::ArrayBuffer ab(rt, std::make_shared<Bytes>(reinterpret_cast<const uint8_t*>(v.data), v.len));
      return js->uint8Array->callAsConstructor(rt, ab);
    }
    default: return jsi::Value();
  }
}

void nn_js_value_free(nn_js_value* v) {
  if (!v) return;
  free(v->data);
  v->data = nullptr;
  v->len = 0;
}

// ---- host functions ----------------------------------------------------------------------------------------------

int nn_js_define(nn_js* js, const char* object, const char* name, int arity, nn_js_host_fn fn, void* data, int magic) {
  jsi::Runtime& rt = *js->rt;
  size_t index = js->fns.size();
  js->fns.push_back({fn, data, magic});
  try {
    auto f = jsi::Function::createFromHostFunction(
        rt, jsi::PropNameID::forUtf8(rt, name), static_cast<unsigned>(arity),
        [js, index](jsi::Runtime& r, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
          nn_js_call call{js, r, args, count};
          const Entry& e = js->fns[index];
          e.fn(&call, e.data, e.magic);
          if (call.error) std::rethrow_exception(call.error);
          if (call.throws) {
            jsi::Object err = js->errorCtor->callAsConstructor(r, call.throwMessage).getObject(r);
            if (!call.throwCode.empty()) err.setProperty(r, "code", call.throwCode);
            throw jsi::JSError(r, jsi::Value(r, err));
          }
          return call.ret ? std::move(*call.ret) : jsi::Value();
        });
    jsi::Object global = rt.global();
    if (object) {
      jsi::Value o = global.getProperty(rt, object);
      if (!o.isObject()) {
        global.setProperty(rt, object, jsi::Object(rt));
        o = global.getProperty(rt, object);
      }
      o.getObject(rt).setProperty(rt, name, f);
    } else {
      global.setProperty(rt, name, f);
    }
  } catch (const std::exception& e) {
    fprintf(stderr, "nn_js_define %s: %s\n", name, e.what());
    return -1;
  }
  return 0;
}

nn_js* nn_js_of(nn_js_call* call) { return call->js; }
int nn_js_argc(nn_js_call* call) { return static_cast<int>(call->count); }

nn_js_value nn_js_arg(nn_js_call* call, int i) {
  nn_js_value v{};
  if (i < 0 || static_cast<size_t>(i) >= call->count) return v;
  jsi::Runtime& rt = call->rt;
  const jsi::Value& a = call->args[i];
  try {
    if (a.isString()) {
      call->strings.push_back(a.getString(rt).utf8(rt));
      const std::string& s = call->strings.back();
      v.type = NN_JS_STRING;
      v.data = const_cast<char*>(s.c_str());
      v.len = s.size();
      return v;
    }
    if (a.isObject()) {
      jsi::Object o = a.getObject(rt);
      if (o.isArrayBuffer(rt)) {
        jsi::ArrayBuffer ab = o.getArrayBuffer(rt);
        v.type = NN_JS_BYTES;
        v.data = reinterpret_cast<char*>(ab.data(rt));
        v.len = ab.size(rt);
        return v;
      }
      jsi::Value buffer = o.getProperty(rt, "buffer"); // a typed array or DataView
      if (buffer.isObject() && buffer.getObject(rt).isArrayBuffer(rt)) {
        // Verify ArrayBuffer.isView(o) so a plain JS object `{ buffer, byteOffset, byteLength }` cannot forge OOB pointers,
        // and validate byteOffset / byteLength against the backing ArrayBuffer's size.
        jsi::Function isView = rt.global().getPropertyAsObject(rt, "ArrayBuffer").getPropertyAsFunction(rt, "isView");
        if (isView.call(rt, a).getBool()) {
          jsi::ArrayBuffer ab = buffer.getObject(rt).getArrayBuffer(rt);
          jsi::Value bo = o.getProperty(rt, "byteOffset");
          jsi::Value bl = o.getProperty(rt, "byteLength");
          if (bo.isNumber() && bl.isNumber()) {
            double offD = bo.getNumber(), lenD = bl.getNumber();
            size_t abSize = ab.size(rt);
            if (offD >= 0 && lenD >= 0 && offD <= static_cast<double>(abSize)) {
              size_t offset = static_cast<size_t>(offD);
              if (lenD <= static_cast<double>(abSize - offset)) {
                size_t length = static_cast<size_t>(lenD);
                v.type = NN_JS_BYTES;
                v.data = reinterpret_cast<char*>(ab.data(rt)) + offset;
                v.len = length;
                return v;
              }
            }
          }
        }
      }
      v.type = NN_JS_OTHER;
      return v;
    }
  } catch (const std::exception&) {
    return nn_js_value{};
  }
  toValue(rt, a, &v);
  return v;
}

void nn_js_return_number(nn_js_call* call, double n) { call->ret = jsi::Value(n); }
void nn_js_return_bool(nn_js_call* call, int b) { call->ret = jsi::Value(b != 0); }
void nn_js_return_null(nn_js_call* call) { call->ret = jsi::Value::null(); }

void nn_js_return_string(nn_js_call* call, const char* s, size_t n) {
  call->ret = jsi::String::createFromUtf8(call->rt, reinterpret_cast<const uint8_t*>(s), n);
}

void nn_js_return_bytes(nn_js_call* call, const uint8_t* b, size_t n) {
  nn_js_value v{NN_JS_BYTES, 0, reinterpret_cast<char*>(const_cast<uint8_t*>(b)), n};
  try {
    call->ret = fromValue(call->js, v);
  } catch (...) {
    call->error = std::current_exception();
  }
}

void nn_js_return_eval(nn_js_call* call, const uint8_t* code, size_t len, const char* url, void* keep, void (*keepFree)(void*)) {
  try {
    call->ret = call->rt.evaluateJavaScript(std::make_shared<KeptBuffer>(code, len, keep, keepFree), url);
  } catch (...) {
    call->error = std::current_exception();
  }
}

void nn_js_throw(nn_js_call* call, const char* message, const char* code) {
  call->throws = true;
  call->throwMessage = message ? message : "error";
  call->throwCode = code ? code : "";
}

// ---- running JS --------------------------------------------------------------------------------------------------

int nn_js_drain(nn_js* js) {
  try {
    js->rt->drainMicrotasks();
  } catch (const std::exception& e) {
    if (js->cfg.on_unhandled_rejection) {
      char* d = describe(e);
      js->cfg.on_unhandled_rejection(js->cfg.host, d ? d : "?");
      free(d);
    }
  }
  return 0;
}

int nn_js_eval(nn_js* js, const uint8_t* code, size_t len, const char* url, void* keep, void (*keepFree)(void*),
               nn_js_value* out, char** error) {
  int status = 0;
  try {
    jsi::Value v = js->rt->evaluateJavaScript(std::make_shared<KeptBuffer>(code, len, keep, keepFree), url);
    if (out) toValue(*js->rt, v, out);
  } catch (const std::exception& e) {
    if (error) *error = describe(e);
    status = -1;
  }
  nn_js_drain(js);
  return status;
}

int nn_js_call_global(nn_js* js, const char* name, const nn_js_value* args, int argc, nn_js_value* out, char** error) {
  jsi::Runtime& rt = *js->rt;
  int status = 0;
  try {
    jsi::Value fv = rt.global().getProperty(rt, name);
    if (!fv.isObject() || !fv.getObject(rt).isFunction(rt)) return -2;
    jsi::Function fn = fv.getObject(rt).getFunction(rt);
    std::vector<jsi::Value> argv;
    argv.reserve(argc);
    for (int i = 0; i < argc; i++) argv.push_back(fromValue(js, args[i]));
    jsi::Value r = fn.call(rt, static_cast<const jsi::Value*>(argv.data()), argv.size());
    if (out) toValue(rt, r, out);
  } catch (jsi::JSError& e) {
    if (error) *error = describe(e);
    status = uncaught(js, e.value(), "error") ? -3 : -1;
  } catch (const std::exception& e) {
    if (error) *error = describe(e);
    status = -1;
  }
  nn_js_drain(js);
  return status;
}

void nn_js_gc(nn_js* js) { js->rt->instrumentation().collectGarbage("nn"); }

char* nn_js_stats(nn_js* js) {
  auto info = js->rt->instrumentation().getHeapInfo(false);
  auto get = [&](const char* k) -> long long { auto it = info.find(k); return it == info.end() ? 0 : static_cast<long long>(it->second); };
  char* b = static_cast<char*>(malloc(320));
  if (!b) return nullptr;
  snprintf(b, 320, "{\"heapBytes\":%lld,\"allocatedBytes\":%lld,\"heapSize\":%lld,\"externalBytes\":%lld,\"mallocSizeEstimate\":%lld,\"numCollections\":%lld}",
           get("hermes_allocatedBytes") + get("hermes_externalBytes"), get("hermes_allocatedBytes"), get("hermes_heapSize"),
           get("hermes_externalBytes"), get("hermes_mallocSizeEstimate"), get("hermes_numCollections"));
  return b;
}

// ---- debugger -----------------------------------------------------------------------------------------------------

#if NN_HERMES_INSPECTOR
int nn_js_inspector_start(nn_js* js, void (*send)(void*, const char*, size_t), void (*wake)(void*), void* host) {
  if (js->inspector) return 0;
  auto in = std::make_unique<Inspector>();
  in->send = send;
  in->wake = wake;
  in->host = host;
  Inspector* raw = in.get();
  try {
    in->api = facebook::hermes::cdp::CDPDebugAPI::create(*js->rt);
    in->agent = facebook::hermes::cdp::CDPAgent::create(
        1, *in->api,
        [raw](facebook::hermes::debugger::RuntimeTask task) { // any thread: queue it for the runtime's thread
          {
            std::lock_guard<std::mutex> lock(raw->mutex);
            raw->tasks.push_back(std::move(task));
          }
          raw->wake(raw->host);
        },
        [raw](const std::string& message) { raw->send(raw->host, message.data(), message.size()); });
  } catch (const std::exception& e) {
    fprintf(stderr, "nn_js_inspector_start: %s\n", e.what());
    return -1;
  }
  js->inspector = std::move(in);
  return 0;
}

void nn_js_inspector_command(nn_js* js, const char* json, size_t len) {
  if (js->inspector) js->inspector->agent->handleCommand(std::string(json, len));
}

void nn_js_inspector_run(nn_js* js) {
  if (!js->inspector) return;
  for (;;) {
    facebook::hermes::debugger::RuntimeTask task;
    {
      std::lock_guard<std::mutex> lock(js->inspector->mutex);
      if (js->inspector->tasks.empty()) break;
      task = std::move(js->inspector->tasks.front());
      js->inspector->tasks.pop_front();
    }
    try {
      task(*js->rt);
    } catch (const std::exception& e) {
      fprintf(stderr, "inspector task: %s\n", e.what());
    }
  }
}

void nn_js_inspector_stop(nn_js* js) {
  if (!js->inspector) return;
  js->inspector->agent.reset();
  js->inspector->api.reset();
  js->inspector.reset();
}
#else
int nn_js_inspector_start(nn_js*, void (*)(void*, const char*, size_t), void (*)(void*), void*) { return -1; }
void nn_js_inspector_command(nn_js*, const char*, size_t) {}
void nn_js_inspector_run(nn_js*) {}
void nn_js_inspector_stop(nn_js*) {}
#endif

}  // extern "C"
