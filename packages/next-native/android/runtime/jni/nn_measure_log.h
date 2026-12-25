#pragma once

// The same JNI adapters run in the Android shell and the desktop JVM fixtures.
#ifdef __ANDROID__
#include <android/log.h>
#define NN_MEASURE_ERROR(...) __android_log_print(ANDROID_LOG_ERROR, "next-native", __VA_ARGS__)
#else
#include <cstdio>
#define NN_MEASURE_ERROR(...) std::fprintf(stderr, __VA_ARGS__)
#endif
