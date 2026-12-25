// Phase A pipeline stub (A3): proves libnn.so end to end (NDK 27 clang, ThinLTO, 16 KB pages, Yoga 3.2.1 from
// ios/Vendor/yoga, JNI) until A2's runtime/jni/nn_yoga.cpp exists. Lays out a padded row of three flex-grow children.
#include <jni.h>
#include <yoga/Yoga.h>

#include <cstdio>
#include <string>

extern "C" JNIEXPORT jstring JNICALL Java_dev_nextnative_runtime_NNStubNative_yogaProbe(JNIEnv* env, jclass, jfloat width) {
  YGConfigRef config = YGConfigNew();
  YGNodeRef root = YGNodeNewWithConfig(config);
  YGNodeStyleSetFlexDirection(root, YGFlexDirectionRow);
  YGNodeStyleSetWidth(root, width);
  YGNodeStyleSetHeight(root, 48);
  YGNodeStyleSetPadding(root, YGEdgeAll, 8);
  YGNodeStyleSetGap(root, YGGutterColumn, 8);
  for (int i = 0; i < 3; i++) {
    YGNodeRef child = YGNodeNewWithConfig(config);
    YGNodeStyleSetFlexGrow(child, static_cast<float>(i + 1));
    YGNodeInsertChild(root, child, static_cast<size_t>(i));
  }
  YGNodeCalculateLayout(root, YGUndefined, YGUndefined, YGDirectionLTR);
  std::string out = "row " + std::to_string(static_cast<int>(YGNodeLayoutGetWidth(root))) + "x" +
                    std::to_string(static_cast<int>(YGNodeLayoutGetHeight(root))) + ":";
  for (size_t i = 0; i < YGNodeGetChildCount(root); i++) {
    YGNodeRef c = YGNodeGetChild(root, i);
    char buf[64];
    snprintf(buf, sizeof buf, " [%.0f,%.0f %.0fx%.0f]", YGNodeLayoutGetLeft(c), YGNodeLayoutGetTop(c), YGNodeLayoutGetWidth(c),
             YGNodeLayoutGetHeight(c));
    out += buf;
  }
  YGNodeFreeRecursive(root);
  YGConfigFree(config);
  return env->NewStringUTF(out.c_str());
}
