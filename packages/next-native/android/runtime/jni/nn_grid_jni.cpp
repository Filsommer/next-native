// The JNI of nn_grid (ios/Vendor/yoga/yoga/nngrid: the C++ grid module shared with iOS), for dom/NNGridCpp.kt: one
// call per grid computation (the container and its items packed in float arrays, nn_grid.h), and one upcall per batch
// of item measurements to NNGridCpp.measure, which measures through the items' Yoga roots. The twin of the Swift
// binding (ios/Runtime/DOM/NNGridCpp.swift). nn-core only: the upcalls come back on the calling thread.
#include <jni.h>
#include "nn_measure_log.h"
#include <yoga/nngrid/nn_grid.h>

#include <vector>

namespace {

jclass gGrid = nullptr;       // dev/nextnative/dom/NNGridCpp (global ref)
jmethodID gMeasure = nullptr; // static void measure(int context, int count, float[] requests, float[] results)

// Both looked up once, by the first computation (a function-local static: a thread that comes meanwhile waits for it,
// never sees gGrid without gMeasure). Null when the lookup failed (its NoSuchMethodError is the first caller's).
jmethodID lookUp(JNIEnv* env, jclass cls) {
  static const jmethodID m = [env, cls] {
    gGrid = static_cast<jclass>(env->NewGlobalRef(cls));
    gMeasure = gGrid != nullptr ? env->GetStaticMethodID(gGrid, "measure", "(II[F[F)V") : nullptr;
    return gMeasure;
  }();
  return m;
}

struct Context {
  JNIEnv* env;
  jint id;
};

void measure(void* context, int32_t count, const float* requests, float* results) {
  auto* c = static_cast<Context*>(context);
  JNIEnv* env = c->env;
  // (a batch of the items' measurements, sized by nn_grid in int as well)
  jfloatArray rq = env->NewFloatArray(count * NN_GRID_REQUEST_FLOATS);
  jfloatArray rs = rq != nullptr ? env->NewFloatArray(count * NN_GRID_RESULT_FLOATS) : nullptr;
  if (rq == nullptr || rs == nullptr) {
    if (env->ExceptionCheck()) env->ExceptionClear();
    NN_MEASURE_ERROR("grid measurement allocation failed for %d items\n", count);
    if (rq != nullptr) env->DeleteLocalRef(rq);
    return; // the results stay NaN: nn_grid measures zero
  }
  env->SetFloatArrayRegion(rq, 0, count * NN_GRID_REQUEST_FLOATS, requests);
  env->CallStaticVoidMethod(gGrid, gMeasure, c->id, count, rq, rs);
  if (env->ExceptionCheck()) {
    env->ExceptionClear();
    NN_MEASURE_ERROR("grid measurement failed for %d items, using zero size\n", count);
  }
  else env->GetFloatArrayRegion(rs, 0, count * NN_GRID_RESULT_FLOATS, results);
  env->DeleteLocalRef(rq);
  env->DeleteLocalRef(rs);
}

} // namespace

extern "C" {

// `items`/`nodes` null: the compute-once pass's packed items (nn_grid_compute_pass returns 1 when it has none); `grid`
// 0: no pass memo (nn_grid_compute_cached).
JNIEXPORT jint JNICALL Java_dev_nextnative_dom_NNGridCpp_compute(JNIEnv* env, jclass cls, jfloatArray container, jfloatArray items,
                                                                 jint count, jlongArray nodes, jint mode, jint id, jfloatArray out, jlong grid) {
  if (lookUp(env, cls) == nullptr) return -10;
  if (container == nullptr || out == nullptr) return -11;
  const jsize cl = env->GetArrayLength(container), il = items ? env->GetArrayLength(items) : 0, ol = env->GetArrayLength(out);
  // (the products in 64 bits: in jint a count past INT32_MAX / 52 wrapped negative and passed: antigravity-security H10)
  if (count < 0 || (items && il < int64_t{count} * NN_GRID_ITEM_FLOATS) || ol < NN_GRID_OUT_HEADER + int64_t{NN_GRID_OUT_ITEM} * count ||
      (nodes && env->GetArrayLength(nodes) < count) || (items == nullptr) != (nodes == nullptr))
    return -11;
  std::vector<float> c(cl), it(il), o(ol);
  env->GetFloatArrayRegion(container, 0, cl, c.data());
  std::vector<void*> keys; // the items' Yoga roots: the measurement cache's keys (nn_grid_cache.cpp)
  if (items) {
    env->GetFloatArrayRegion(items, 0, il, it.data());
    std::vector<jlong> n(count);
    env->GetLongArrayRegion(nodes, 0, count, n.data());
    keys.resize(count);
    for (jint i = 0; i < count; i++) keys[i] = reinterpret_cast<void*>(n[i]);
  }
  Context context{env, id};
  const int32_t r = nn_grid_compute_pass(reinterpret_cast<const void*>(grid), c.data(), cl, items ? it.data() : nullptr, count,
                                         items ? keys.data() : nullptr, mode, measure, &context, o.data());
  if (r == 0) env->SetFloatArrayRegion(out, 0, ol, o.data());
  return r;
}

// The last laid-out grid's lines (nn_grid_last_lines): the float count; written when `out` holds them.
JNIEXPORT jint JNICALL Java_dev_nextnative_dom_NNGridCpp_lastLines(JNIEnv* env, jclass, jfloatArray out) {
  const int32_t n = nn_grid_last_lines(nullptr, 0);
  if (out != nullptr && n > 0 && env->GetArrayLength(out) >= n) {
    std::vector<float> v(n);
    nn_grid_last_lines(v.data(), n);
    env->SetFloatArrayRegion(out, 0, n, v.data());
  }
  return n;
}

JNIEXPORT void JNICALL Java_dev_nextnative_dom_NNGridCpp_setOnceMode(JNIEnv*, jclass, jint mode) { nn_grid_once_set_mode(mode); }
JNIEXPORT void JNICALL Java_dev_nextnative_dom_NNGridCpp_passBegin(JNIEnv*, jclass) { nn_grid_pass_begin(); }
JNIEXPORT void JNICALL Java_dev_nextnative_dom_NNGridCpp_passEnd(JNIEnv*, jclass) { nn_grid_pass_end(); }

JNIEXPORT void JNICALL Java_dev_nextnative_dom_NNGridCpp_onceStats(JNIEnv* env, jclass, jlongArray out) {
  if (out == nullptr || env->GetArrayLength(out) < 5) return;
  int64_t s[5];
  nn_grid_once_stats(s);
  jlong v[5];
  for (int i = 0; i < 5; i++) v[i] = s[i];
  env->SetLongArrayRegion(out, 0, 5, v);
}

JNIEXPORT void JNICALL Java_dev_nextnative_dom_NNGridCpp_onceStatsReset(JNIEnv*, jclass) { nn_grid_once_stats_reset(); }

JNIEXPORT void JNICALL Java_dev_nextnative_dom_NNGridCpp_stats(JNIEnv* env, jclass, jlongArray out) {
  if (out == nullptr || env->GetArrayLength(out) < 3) return;
  int64_t s[3];
  nn_grid_stats(s);
  const jlong v[3] = {s[0], s[1], s[2]};
  env->SetLongArrayRegion(out, 0, 3, v);
}

JNIEXPORT void JNICALL Java_dev_nextnative_dom_NNGridCpp_resetStats(JNIEnv*, jclass) { nn_grid_stats_reset(); }

JNIEXPORT void JNICALL Java_dev_nextnative_dom_NNGridCpp_setCacheMode(JNIEnv*, jclass, jint mode) { nn_grid_cache_set_mode(mode); }

JNIEXPORT void JNICALL Java_dev_nextnative_dom_NNGridCpp_clearCacheNative(JNIEnv*, jclass) { nn_grid_cache_clear(); }

JNIEXPORT void JNICALL Java_dev_nextnative_dom_NNGridCpp_cacheStats(JNIEnv* env, jclass, jlongArray out) {
  if (out == nullptr || env->GetArrayLength(out) < 7) return;
  int64_t s[7];
  nn_grid_cache_stats(s);
  jlong v[7];
  for (int i = 0; i < 7; i++) v[i] = s[i];
  env->SetLongArrayRegion(out, 0, 7, v);
}

JNIEXPORT void JNICALL Java_dev_nextnative_dom_NNGridCpp_cacheStatsReset(JNIEnv*, jclass) { nn_grid_cache_stats_reset(); }

} // extern "C"
