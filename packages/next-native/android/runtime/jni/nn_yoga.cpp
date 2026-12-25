// Yoga 3.2.1 (the vendored C sources of ios/Vendor/yoga, compiled into libnn.so by build-direct.mjs) through a thin,
// batched JNI: one call applies a node's whole packed style, one call reads a node's
// layout, and measure callbacks go up to the Kotlin box once per measurement. The twin of ios/Runtime/DOM/NNYoga.swift
// (`NNYoga.apply` packs on the Kotlin side, dev.nextnative.layout.NNYoga) and of its `nnMeasureBox` callback, whose
// max-width cap, pixel-grid rounding and per-kind clamping are done here so a measurement costs one JNI upcall.
//
// Threading: every function runs on nn-core, the thread that owns the document (the measure upcall comes back on it).
#include <jni.h>
#include "nn_measure_log.h"
#include <yoga/Yoga.h>
#include <yoga/nngrid/nn_grid.h>
#include <yoga/nninline/nn_inline.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <initializer_list>

namespace {

JavaVM* gVm = nullptr;
jclass gNative = nullptr;     // dev/nextnative/layout/NNYogaNative (global ref)
jmethodID gMeasure = nullptr; // static long measure(int id, float maxWidth, boolean exact, float height)
jmethodID gBaseline = nullptr; // static float baseline(int id, float width, float height, float insetX, float insetTop, float insetBottom)
YGConfigRef gConfig = nullptr;
float gScale = 1;

// Box kinds as NNBox.Kind ordinals (dev.nextnative.dom.NNBox.Kind): the measure callback clamps per kind.
constexpr int kKindGrid = 1;
constexpr int kKindText = 2;
constexpr int kKindImage = 3;
constexpr int kKindHosted = 4; // inline <svg> (form controls are CONTROL)
constexpr int kKindVirtual = 5;
constexpr int kKindTable = 6;
constexpr int kKindWeb = 9; // a web island (NNWebIsland)

// The JNIEnv of this thread; null when the VM does not know it (a native thread never attached: no upcall then).
inline JNIEnv* currentEnv() {
  JNIEnv* env = nullptr;
  return gVm != nullptr && gVm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) == JNI_OK ? env : nullptr;
}

// A malformed argument from Kotlin (a null or short array, a negative count): an IllegalArgumentException for the
// caller instead of a native crash (or Yoga handed the stack's leftovers). False when the arguments are fine.
inline bool badArgument(JNIEnv* env, bool bad, const char* what) {
  if (!bad) return false;
  if (!env->ExceptionCheck()) {
    if (jclass c = env->FindClass("java/lang/IllegalArgumentException")) env->ThrowNew(c, what);
  }
  return true;
}

// Node context: (id << 4) | kind. Ids are the Kotlin box registry's slots (NNYogaNative.boxes), never 0.
inline intptr_t context(int id, int kind) { return (static_cast<intptr_t>(id) << 4) | (kind & 15); }

YGSize measure(YGNodeConstRef node, float width, YGMeasureMode widthMode, float height, YGMeasureMode heightMode) {
  const auto ctx = reinterpret_cast<intptr_t>(YGNodeGetContext(node));
  const int id = static_cast<int>(ctx >> 4), kind = static_cast<int>(ctx & 15);
  // Yoga measures at the width before min-/max-width clamp it, then keeps the measured height with the clamped width
  // (and reuses it for a layout at that width): the content is measured at the width it is laid out at. Max-width: a
  // `w-full max-w-sm` leaf (a grid) would be measured wider (fewer lines). Min-width: a flex item's min-content
  // (`min-width: auto`, "Friday" = 47 dp) measured in a 0 dp pass would keep one letter per line (Rallly's events).
  const YGValue cap = YGNodeStyleGetMaxWidth(node), floor = YGNodeStyleGetMinWidth(node);
  if ((cap.unit == YGUnitPoint || floor.unit == YGUnitPoint) && !std::isnan(width) && widthMode != YGMeasureModeUndefined) {
    float inset = 0;
    if (YGNodeStyleGetBoxSizing(node) == YGBoxSizingBorderBox) {
      for (YGEdge e : {YGEdgeLeft, YGEdgeRight}) {
        const YGValue p = YGNodeStyleGetPadding(node, e);
        const float b = YGNodeStyleGetBorder(node, e);
        inset += (p.unit == YGUnitPoint ? p.value : 0) + (std::isnan(b) ? 0 : b);
      }
    }
    if (cap.unit == YGUnitPoint) width = std::fmin(width, std::fmax(0.f, cap.value - inset));
    if (floor.unit == YGUnitPoint) width = std::fmax(width, floor.value - inset); // min-width wins, as in CSS
  }
  const bool undefinedWidth = widthMode == YGMeasureModeUndefined || std::isnan(width);
  JNIEnv* env = currentEnv();
  if (env == nullptr) return YGSize{0, 0}; // (a layout on a thread the VM does not know: no upcall)
  // the definite height (an inline svg's width follows from it), -1 otherwise
  const float definiteHeight = heightMode == YGMeasureModeExactly && !std::isnan(height) ? height : -1.f;
  const jlong packed = env->CallStaticLongMethod(gNative, gMeasure, id, undefinedWidth ? -1.f : width,
                                                 widthMode == YGMeasureModeExactly ? JNI_TRUE : JNI_FALSE, definiteHeight);
  if (env->ExceptionCheck()) {
    env->ExceptionClear();
    NN_MEASURE_ERROR("Yoga measurement failed for node %d, using zero size\n", static_cast<int>(id));
    return YGSize{0, 0};
  }
  float w, h;
  const auto hi = static_cast<uint32_t>(static_cast<uint64_t>(packed) >> 32), lo = static_cast<uint32_t>(packed);
  std::memcpy(&w, &hi, 4);
  std::memcpy(&h, &lo, 4);
  // up to the pixel grid (not whole dp). A text's height is its line boxes' (CSS line heights, exact): kept to the
  // browser's layout unit (1/64 px) instead, or each text box would grow by up to a device pixel at a fractional
  // density (the Pixel 9 Pro Fold's 2.4375, most Android phones'), and a page of rows by several CSS px; its view still
  // covers whole pixels (Yoga rounds a text node's frame up).
  w = std::ceil(w * gScale - 0.01f) / gScale;
  // Keep the grid's fractional height for the pass that sizes its columns (NNBox.applyLayout).
  if (kind == kKindText) h = std::ceil(h * gScale * 64 - 0.01f) / (gScale * 64);
  else if (kind != kKindGrid) h = std::ceil(h * gScale - 0.01f) / gScale;
  // A table is at least as wide as its columns' minimum: it overflows a narrower container, as in CSS.
  if (widthMode == YGMeasureModeExactly) w = width;
  // So is an inline svg (a replaced element: 300 dp wide without a size, in a narrower box).
  // So is a text with a word too long for its lines (overflow-wrap: normal) or a line that does not wrap (nowrap, pre;
  // not one an ellipsis ends): fit-content's min-content floor (NL-4; Chrome).
  // So is a picture (its natural width, CSS 2.1 §10.3.2; NNBox.measureContent applies its own max-width).
  else if (widthMode == YGMeasureModeAtMost && kind != kKindTable && kind != kKindHosted && kind != kKindImage
           && !(kind == kKindText && w > width + 0.5f)) w = std::fmin(w, width);
  // A virtual list stands in for its rows, which overflow a shorter container as block content does; so does text.
  if (heightMode == YGMeasureModeExactly) h = height;
  // A replaced element (a picture, an inline svg) keeps its height too: it overflows its container. (Yoga measures a
  // column flex item's basis at most the container's height: a 1x1 picture stretched to 100 dp wide is 100 dp tall in
  // a `height: 0` column, as in Chrome; WPT flex-minimum-height-flex-items-022.) So does a web island: its box stands in
  // for the component's root, an auto-height block whose content overflows a shorter parent (whole-page-island-blank).
  else if (heightMode == YGMeasureModeAtMost && kind != kKindVirtual && kind != kKindText && kind != kKindImage && kind != kKindHosted
           && kind != kKindWeb)
    h = std::fmin(h, height);
  return YGSize{w, h};
}

float childBaseline(YGNodeConstRef node);

// Flex `align-items: baseline` of text boxes and inline-blocks alone on their lines (NNBox.baseline): from the border
// box's top; NaN from Kotlin falls back to Yoga's own (the first in-flow child's, else the bottom edge), as iOS's
// nnBaselineBox.
float baseline(YGNodeConstRef node, float width, float height) {
  // Yoga aborts on a NaN baseline (a node measured without a width yet: the bottom edge, or 0)
  if (!std::isfinite(width) || !std::isfinite(height)) return std::isfinite(height) ? height : 0;
  const auto ctx = reinterpret_cast<intptr_t>(YGNodeGetContext(node));
  const int id = static_cast<int>(ctx >> 4);
  JNIEnv* env = currentEnv();
  if (env == nullptr) return height; // (as Yoga's default: the bottom edge)
  const float insetX = YGNodeLayoutGetPadding(node, YGEdgeLeft) + YGNodeLayoutGetBorder(node, YGEdgeLeft) +
                       YGNodeLayoutGetPadding(node, YGEdgeRight) + YGNodeLayoutGetBorder(node, YGEdgeRight);
  const float insetTop = YGNodeLayoutGetPadding(node, YGEdgeTop) + YGNodeLayoutGetBorder(node, YGEdgeTop);
  const float insetBottom = YGNodeLayoutGetPadding(node, YGEdgeBottom) + YGNodeLayoutGetBorder(node, YGEdgeBottom);
  float b = env->CallStaticFloatMethod(gNative, gBaseline, id, width, height, insetX, insetTop, insetBottom);
  if (env->ExceptionCheck()) {
    env->ExceptionClear();
    NN_MEASURE_ERROR("Yoga baseline failed for node %d, using its child baseline\n", static_cast<int>(id));
    b = NAN;
  }
  if (std::isnan(b)) { const float c = childBaseline(node); return std::isfinite(c) ? c : height; }
  return std::isfinite(b) ? b : height;
}

// Yoga's baseline of a node without a callback: its first in-flow child's, from the child's top (NaN without one).
float childBaseline(YGNodeConstRef node) {
  const size_t count = YGNodeGetChildCount(node);
  for (size_t i = 0; i < count; i++) {
    YGNodeRef c = YGNodeGetChild(const_cast<YGNodeRef>(node), i);
    if (YGNodeStyleGetPositionType(c) == YGPositionTypeAbsolute) continue;
    float own;
    if (YGNodeHasBaselineFunc(c)) own = baseline(c, YGNodeLayoutGetWidth(c), YGNodeLayoutGetHeight(c));
    else { own = childBaseline(c); if (std::isnan(own)) own = YGNodeLayoutGetHeight(c); }
    // in block flow (a column from the start) a first child with a callback (a text, an inline-block alone on its line)
    // is at its margin edge after the node's top padding and border, not its last layout's top: Yoga asks for baselines
    // in measure passes, which do not place grandchildren (iOS's nnFirstChildTop)
    const YGValue m = YGNodeStyleGetMargin(c, YGEdgeTop);
    if (YGNodeHasBaselineFunc(c) && m.unit == YGUnitPoint && YGNodeStyleGetFlexDirection(node) == YGFlexDirectionColumn &&
        YGNodeStyleGetJustifyContent(node) == YGJustifyFlexStart)
      return own + YGNodeLayoutGetPadding(node, YGEdgeTop) + YGNodeLayoutGetBorder(node, YGEdgeTop) + m.value;
    return own + YGNodeLayoutGetTop(c);
  }
  return NAN;
}

// Packed style slots (dev.nextnative.layout.NNYoga.S_*). Units: 0 auto/undefined, 1 point, 2 percent.
enum : int {
  S_DISPLAY, S_FLEX_DIRECTION, S_WRAP, S_JUSTIFY, S_ALIGN_ITEMS, S_ALIGN_CONTENT, S_ALIGN_SELF,
  S_GROW, S_SHRINK, S_BASIS, S_BASIS_UNIT, S_ROW_GAP, S_COLUMN_GAP,
  S_WIDTH, S_WIDTH_UNIT, S_HEIGHT, S_HEIGHT_UNIT, S_MIN_WIDTH, S_MIN_WIDTH_UNIT, S_MIN_HEIGHT, S_MIN_HEIGHT_UNIT,
  S_MAX_WIDTH, S_MAX_WIDTH_UNIT, S_MAX_HEIGHT, S_MAX_HEIGHT_UNIT, S_ASPECT, S_BOX_SIZING,
  S_MARGIN = 27,   // 4 × (value, unit): left, top, right, bottom
  S_PADDING = 35,  // 4 × (value, unit)
  S_BORDER = 43,   // 4 values
  S_POSITION = 47, // 4 × (value, unit)
  S_POSITION_TYPE = 55, S_OVERFLOW = 56, S_DIRECTION = 57,
  S_ROW_GAP_UNIT = 58, S_COLUMN_GAP_UNIT = 59, // 1 point, 2 percent
  S_WIDTH_OFFSET = 60, // px added to a percentage width (`calc(% + px)`, YGNodeSetPercentWidthOffset)
  S_SAFE_ALIGN = 61, // the `safe` alignments' mask (YGNodeSetSafeAlignment)
  S_COUNT = 62,
};

constexpr YGEdge kEdges[4] = {YGEdgeLeft, YGEdgeTop, YGEdgeRight, YGEdgeBottom};

template <typename P, typename Pc, typename A>
inline void length(const float* s, int at, P points, Pc percent, A autoOrUnset) {
  switch (static_cast<int>(s[at + 1])) {
    case 1: points(s[at]); break;
    case 2: percent(s[at]); break;
    default: autoOrUnset(); break;
  }
}

} // namespace

extern "C" {

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void*) {
  gVm = vm;
  JNIEnv* env = nullptr;
  if (vm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) != JNI_OK) return JNI_ERR;
  jclass local = env->FindClass("dev/nextnative/layout/NNYogaNative");
  if (local == nullptr) return JNI_ERR;
  gNative = static_cast<jclass>(env->NewGlobalRef(local));
  gMeasure = env->GetStaticMethodID(gNative, "measure", "(IFZF)J");
  gBaseline = env->GetStaticMethodID(gNative, "baseline", "(IFFFFF)F");
  return gMeasure == nullptr || gBaseline == nullptr ? JNI_ERR : JNI_VERSION_1_6;
}

JNIEXPORT void JNICALL Java_dev_nextnative_layout_NNYogaNative_init(JNIEnv*, jclass, jfloat scale) {
  if (gConfig != nullptr) { // the display's density changed while the app runs (NNYogaNative.setScale)
    gScale = scale > 0 ? scale : 1;
    YGConfigSetPointScaleFactor(gConfig, gScale);
    return;
  }
  gScale = scale > 0 ? scale : 1;
  gConfig = YGConfigNew();
  YGConfigSetUseWebDefaults(gConfig, true); // CSS defaults: row, shrink 1, align-content stretch
  YGConfigSetPointScaleFactor(gConfig, gScale); // pixel-grid rounding like the browser
}

/// flags: 1 measured leaf, 2 text node, 4 anonymous (a plain column block that shrinks).
JNIEXPORT jlong JNICALL Java_dev_nextnative_layout_NNYogaNative_create(JNIEnv*, jclass, jint id, jint kind, jint flags) {
  YGNodeRef n = YGNodeNewWithConfig(gConfig);
  YGNodeSetContext(n, reinterpret_cast<void*>(context(id, kind)));
  if (flags & 1) {
    YGNodeSetMeasureFunc(n, measure);
    if (flags & 2) YGNodeSetNodeType(n, YGNodeTypeText);
    // an image, a hosted view, a control, a web island: no shrink-to-fit when absolute (Yoga AbsoluteLayout; iOS NNBox)
    if (kind == 3 || kind == 4 || kind == 8 || kind == 9) YGNodeSetReplaced(n, true);
    // a picture or an inline svg: a row's flex base size measures it in the line's width (iOS NNBox)
    if (kind == 3 || kind == 4) YGNodeSetMeasuresInLine(n, true);
  }
  if (flags & 4) {
    YGNodeStyleSetFlexDirection(n, YGFlexDirectionColumn);
    YGNodeStyleSetFlexShrink(n, 1);
  }
  return reinterpret_cast<jlong>(n);
}

JNIEXPORT void JNICALL Java_dev_nextnative_layout_NNYogaNative_setBaseline(JNIEnv*, jclass, jlong node, jint id, jint kind, jboolean on) {
  YGNodeRef n = reinterpret_cast<YGNodeRef>(node);
  if (on) YGNodeSetContext(n, reinterpret_cast<void*>(context(id, kind)));
  YGNodeSetBaselineFunc(n, on ? baseline : nullptr);
}

JNIEXPORT void JNICALL Java_dev_nextnative_layout_NNYogaNative_free(JNIEnv*, jclass, jlong node) {
  nn_grid_cache_forget(reinterpret_cast<void*>(node)); // the C++ grid's measurements of it (none unless that engine is on)
  YGNodeFree(reinterpret_cast<YGNodeRef>(node)); // also detaches it from its owner and its children
}

JNIEXPORT void JNICALL Java_dev_nextnative_layout_NNYogaNative_apply(JNIEnv* env, jclass, jlong node, jfloatArray packed) {
  YGNodeRef n = reinterpret_cast<YGNodeRef>(node);
  if (badArgument(env, packed == nullptr || env->GetArrayLength(packed) < S_COUNT, "NNYogaNative.apply: a packed style of S_COUNT floats")) return;
  float s[S_COUNT];
  env->GetFloatArrayRegion(packed, 0, S_COUNT, s);
  YGNodeStyleSetDisplay(n, s[S_DISPLAY] == 1 ? YGDisplayNone : YGDisplayFlex);
  YGNodeStyleSetFlexDirection(n, static_cast<YGFlexDirection>(static_cast<int>(s[S_FLEX_DIRECTION])));
  YGNodeStyleSetFlexWrap(n, static_cast<YGWrap>(static_cast<int>(s[S_WRAP])));
  YGNodeStyleSetJustifyContent(n, static_cast<YGJustify>(static_cast<int>(s[S_JUSTIFY])));
  YGNodeStyleSetAlignItems(n, static_cast<YGAlign>(static_cast<int>(s[S_ALIGN_ITEMS])));
  YGNodeStyleSetAlignContent(n, static_cast<YGAlign>(static_cast<int>(s[S_ALIGN_CONTENT])));
  YGNodeStyleSetAlignSelf(n, static_cast<YGAlign>(static_cast<int>(s[S_ALIGN_SELF])));
  YGNodeStyleSetFlexGrow(n, s[S_GROW]);
  YGNodeStyleSetFlexShrink(n, s[S_SHRINK]);
  switch (static_cast<int>(s[S_BASIS_UNIT])) {
    case 1: YGNodeStyleSetFlexBasis(n, s[S_BASIS]); break;
    case 2: YGNodeStyleSetFlexBasisPercent(n, s[S_BASIS]); break;
    default: YGNodeStyleSetFlexBasisAuto(n); break;
  }
  if (s[S_ROW_GAP_UNIT] == 2) YGNodeStyleSetGapPercent(n, YGGutterRow, s[S_ROW_GAP]); else YGNodeStyleSetGap(n, YGGutterRow, s[S_ROW_GAP]);
  if (s[S_COLUMN_GAP_UNIT] == 2) YGNodeStyleSetGapPercent(n, YGGutterColumn, s[S_COLUMN_GAP]); else YGNodeStyleSetGap(n, YGGutterColumn, s[S_COLUMN_GAP]);
  length(s, S_WIDTH, [&](float v) { YGNodeStyleSetWidth(n, v); }, [&](float v) { YGNodeStyleSetWidthPercent(n, v); },
         [&] { YGNodeStyleSetWidthAuto(n); });
  length(s, S_HEIGHT, [&](float v) { YGNodeStyleSetHeight(n, v); }, [&](float v) { YGNodeStyleSetHeightPercent(n, v); },
         [&] { YGNodeStyleSetHeightAuto(n); });
  length(s, S_MIN_WIDTH, [&](float v) { YGNodeStyleSetMinWidth(n, v); }, [&](float v) { YGNodeStyleSetMinWidthPercent(n, v); },
         [&] { YGNodeStyleSetMinWidth(n, YGUndefined); });
  length(s, S_MIN_HEIGHT, [&](float v) { YGNodeStyleSetMinHeight(n, v); }, [&](float v) { YGNodeStyleSetMinHeightPercent(n, v); },
         [&] { YGNodeStyleSetMinHeight(n, YGUndefined); });
  length(s, S_MAX_WIDTH, [&](float v) { YGNodeStyleSetMaxWidth(n, v); }, [&](float v) { YGNodeStyleSetMaxWidthPercent(n, v); },
         [&] { YGNodeStyleSetMaxWidth(n, YGUndefined); });
  length(s, S_MAX_HEIGHT, [&](float v) { YGNodeStyleSetMaxHeight(n, v); }, [&](float v) { YGNodeStyleSetMaxHeightPercent(n, v); },
         [&] { YGNodeStyleSetMaxHeight(n, YGUndefined); });
  YGNodeStyleSetAspectRatio(n, s[S_ASPECT]);
  YGNodeStyleSetBoxSizing(n, s[S_BOX_SIZING] == 1 ? YGBoxSizingContentBox : YGBoxSizingBorderBox);
  for (int i = 0; i < 4; i++) {
    const YGEdge e = kEdges[i];
    length(s, S_MARGIN + 2 * i, [&](float v) { YGNodeStyleSetMargin(n, e, v); }, [&](float v) { YGNodeStyleSetMarginPercent(n, e, v); },
           [&] { YGNodeStyleSetMarginAuto(n, e); });
    length(s, S_PADDING + 2 * i, [&](float v) { YGNodeStyleSetPadding(n, e, std::max(v, 0.f)); }, [&](float v) { YGNodeStyleSetPaddingPercent(n, e, std::max(v, 0.f)); },
           [&] { YGNodeStyleSetPadding(n, e, 0); });
    YGNodeStyleSetBorder(n, e, s[S_BORDER + i]);
    length(s, S_POSITION + 2 * i, [&](float v) { YGNodeStyleSetPosition(n, e, v); }, [&](float v) { YGNodeStyleSetPositionPercent(n, e, v); },
           [&] { YGNodeStyleSetPosition(n, e, YGUndefined); }); // undefined, not auto: NNYoga.swift
  }
  YGNodeStyleSetPositionType(n, static_cast<YGPositionType>(static_cast<int>(s[S_POSITION_TYPE])));
  YGNodeStyleSetOverflow(n, static_cast<YGOverflow>(static_cast<int>(s[S_OVERFLOW])));
  YGNodeStyleSetDirection(n, static_cast<YGDirection>(static_cast<int>(s[S_DIRECTION])));
  YGNodeSetPercentWidthOffset(n, s[S_WIDTH_OFFSET]);
  YGNodeSetSafeAlignment(n, static_cast<int>(s[S_SAFE_ALIGN]));
}

/// Replaces the children (each is first removed from the node that owns it).
JNIEXPORT void JNICALL Java_dev_nextnative_layout_NNYogaNative_setChildren(JNIEnv* env, jclass, jlong node, jlongArray children, jint count) {
  YGNodeRef n = reinterpret_cast<YGNodeRef>(node);
  if (badArgument(env, count < 0 || (count > 0 && (children == nullptr || env->GetArrayLength(children) < count)),
                  "NNYogaNative.setChildren: count past the array")) return;
  YGNodeRemoveAllChildren(n);
  if (count == 0) return;
  jlong stack[64];
  jlong* c = count <= 64 ? stack : new jlong[count];
  env->GetLongArrayRegion(children, 0, count, c);
  for (jint i = 0; i < count; i++) {
    YGNodeRef child = reinterpret_cast<YGNodeRef>(c[i]);
    if (YGNodeRef owner = YGNodeGetOwner(child)) YGNodeRemoveChild(owner, child);
    YGNodeInsertChild(n, child, static_cast<size_t>(i));
  }
  if (c != stack) delete[] c;
}

/// Grid items and table parts are Yoga roots of their own: detaches them from any owner.
JNIEXPORT void JNICALL Java_dev_nextnative_layout_NNYogaNative_detach(JNIEnv*, jclass, jlong node) {
  YGNodeRef child = reinterpret_cast<YGNodeRef>(node);
  if (YGNodeRef owner = YGNodeGetOwner(child)) YGNodeRemoveChild(owner, child);
}

JNIEXPORT void JNICALL Java_dev_nextnative_layout_NNYogaNative_markDirty(JNIEnv*, jclass, jlong node) {
  YGNodeRef n = reinterpret_cast<YGNodeRef>(node);
  if (YGNodeHasMeasureFunc(n)) YGNodeMarkDirty(n); // aborts on nodes without a measure function
}

/// Size containment (NNBox.sizeContainment): a container becomes a measured leaf (`id` registered) or stops being one.
JNIEXPORT void JNICALL Java_dev_nextnative_layout_NNYogaNative_setMeasured(JNIEnv*, jclass, jlong node, jint id, jint kind, jboolean on) {
  YGNodeRef n = reinterpret_cast<YGNodeRef>(node);
  YGNodeSetContext(n, reinterpret_cast<void*>(context(id, kind)));
  YGNodeSetMeasureFunc(n, on ? measure : nullptr);
}

/// A size-contained container's content root (iOS NNBox.layoutContentRoot): the container's flex layout of its
/// children, relative (the containing block of its absolute children).
JNIEXPORT void JNICALL Java_dev_nextnative_layout_NNYogaNative_copyFlexLayout(JNIEnv*, jclass, jlong from, jlong to) {
  YGNodeRef f = reinterpret_cast<YGNodeRef>(from), t = reinterpret_cast<YGNodeRef>(to);
  YGNodeStyleSetFlexDirection(t, YGNodeStyleGetFlexDirection(f));
  YGNodeStyleSetFlexWrap(t, YGNodeStyleGetFlexWrap(f));
  YGNodeStyleSetJustifyContent(t, YGNodeStyleGetJustifyContent(f));
  YGNodeStyleSetAlignItems(t, YGNodeStyleGetAlignItems(f));
  YGNodeStyleSetAlignContent(t, YGNodeStyleGetAlignContent(f));
  for (YGGutter g : {YGGutterRow, YGGutterColumn}) {
    const float gap = YGNodeStyleGetGap(f, g);
    YGNodeStyleSetGap(t, g, std::isnan(gap) ? 0 : gap);
  }
  YGNodeStyleSetPositionType(t, YGPositionTypeRelative);
  YGNodeStyleSetDirection(t, YGNodeStyleGetDirection(f));
}

JNIEXPORT void JNICALL Java_dev_nextnative_layout_NNYogaNative_calculate(JNIEnv*, jclass, jlong node, jfloat width, jfloat height) {
  YGNodeCalculateLayout(reinterpret_cast<YGNodeRef>(node), width, height, YGDirectionLTR);
}

/// An atomic inline's layout on lines `lineWidth` wide, its percentage heights against `blockHeight` (NaN: unbounded,
/// auto): nn_inline.h, iOS's NNBox.layoutAtomics calls the same function.
JNIEXPORT void JNICALL Java_dev_nextnative_layout_NNYogaNative_calculateAtomic(JNIEnv*, jclass, jlong node, jfloat lineWidth, jfloat blockHeight) {
  NNCalculateAtomicLayout(reinterpret_cast<YGNodeRef>(node), lineWidth, blockHeight);
}

/// left, top, width, height, margin ×4, padding ×4, border ×4 (edges: left, top, right, bottom).
JNIEXPORT jboolean JNICALL Java_dev_nextnative_layout_NNYogaNative_layout(
    JNIEnv* env, jclass, jlong node, jfloatArray out, jboolean consume, jboolean checkChildren) {
  if (badArgument(env, out == nullptr || env->GetArrayLength(out) < 16, "NNYogaNative.layout: an array of 16 floats")) return JNI_FALSE;
  YGNodeRef n = reinterpret_cast<YGNodeRef>(node);
  float v[16] = {YGNodeLayoutGetLeft(n), YGNodeLayoutGetTop(n), YGNodeLayoutGetWidth(n), YGNodeLayoutGetHeight(n)};
  for (int i = 0; i < 4; i++) {
    v[4 + i] = YGNodeLayoutGetMargin(n, kEdges[i]);
    v[8 + i] = YGNodeLayoutGetPadding(n, kEdges[i]);
    v[12 + i] = YGNodeLayoutGetBorder(n, kEdges[i]);
  }
  if (consume) YGNodeSetHasNewLayout(n, false);
  env->SetFloatArrayRegion(out, 0, 16, v);
  if (checkChildren) {
    const auto count = YGNodeGetChildCount(n);
    for (size_t i = 0; i < count; ++i) {
      if (YGNodeGetHasNewLayout(YGNodeGetChild(n, i))) return JNI_TRUE;
    }
  }
  return JNI_FALSE;
}

/// Single style setters used after `apply` (margin collapsing, min-content minimums, table and fixed roots).
/// prop: 0 margin (edge), 1 min-width (edge 1: a percentage), 2 flex-shrink, 3 width (NaN = auto), 4 height (NaN = auto), 5 align-self,
/// 6 box-sizing (1 content-box), 7 min-height (edge 1: a percentage), 8 max-height (edge 1: a percentage), 9 max-width (NaN = unset), 10 padding (edge),
/// 11 align-items (the Yoga root of a virtual list's row), 12 position (edge), 13 aspect-ratio (NaN = none).
JNIEXPORT void JNICALL Java_dev_nextnative_layout_NNYogaNative_set(JNIEnv*, jclass, jlong node, jint prop, jint edge, jfloat value) {
  YGNodeRef n = reinterpret_cast<YGNodeRef>(node);
  switch (prop) {
    case 0: YGNodeStyleSetMargin(n, kEdges[edge & 3], value); break;
    case 1: if (edge == 1) YGNodeStyleSetMinWidthPercent(n, value); else YGNodeStyleSetMinWidth(n, value); break; // edge 1: a percentage
    case 2: YGNodeStyleSetFlexShrink(n, value); break;
    case 3: if (std::isnan(value)) YGNodeStyleSetWidthAuto(n); else if (edge == 1) YGNodeStyleSetWidthPercent(n, value); else YGNodeStyleSetWidth(n, value); break; // edge 1: a percentage
    case 4: if (std::isnan(value)) YGNodeStyleSetHeightAuto(n); else YGNodeStyleSetHeight(n, value); break;
    case 5: YGNodeStyleSetAlignSelf(n, static_cast<YGAlign>(static_cast<int>(value))); break;
    case 6: YGNodeStyleSetBoxSizing(n, value == 1 ? YGBoxSizingContentBox : YGBoxSizingBorderBox); break;
    case 7: if (edge == 1) YGNodeStyleSetMinHeightPercent(n, value); else YGNodeStyleSetMinHeight(n, value); break; // edge 1: a percentage (NNGridCpp.areaHeights)
    case 8: if (edge == 1) YGNodeStyleSetMaxHeightPercent(n, value); else YGNodeStyleSetMaxHeight(n, value); break;
    case 9: if (edge == 1) YGNodeStyleSetMaxWidthPercent(n, value); else YGNodeStyleSetMaxWidth(n, value); break; // edge 1: a percentage (a float spacer: NNFloats.kt)
    case 10: YGNodeStyleSetPadding(n, kEdges[edge & 3], value); break;
    case 11: YGNodeStyleSetAlignItems(n, static_cast<YGAlign>(static_cast<int>(value))); break;
    case 12: YGNodeStyleSetPosition(n, kEdges[edge & 3], value); break; // a fixed box's static position (NNPositioning)
    case 13: YGNodeStyleSetAspectRatio(n, value); break; // a deferred percentage height set (NNDocument.resolveDeferredHeights)
    case 14: YGNodeStyleSetJustifyContent(n, static_cast<YGJustify>(static_cast<int>(value))); break; // a <button>'s content (NNDocument.syncItems)
    case 15: YGNodeStyleSetDisplay(n, value == 1 ? YGDisplayNone : YGDisplayFlex); break; // after a line-clamp (NNDocument.resolveLineClamps)
    case 16: YGNodeStyleSetDirection(n, static_cast<YGDirection>(static_cast<int>(value))); break; // a legend's root (NNBox.layoutLegend)
    case 17: YGNodeSetInitialBlockHeight(n, value); break; // the document root's initial containing block (NNDocument.layout)
    case 18: NNSetLayoutHeight(n, value); break; // a laid-out ratio grid item's own box (NNGridCpp.place; nn_inline.h)
    case 19: if (std::isnan(value)) YGNodeStyleSetFlexBasisAuto(n); else YGNodeStyleSetFlexBasis(n, value); break; // NNFlexShares.kt
    default: break;
  }
}

/// A box's content height at a border-box width (nn_inline.h): intrinsic min-/max-height keywords (NNDocument.resolveIntrinsicHeights).
JNIEXPORT jfloat JNICALL Java_dev_nextnative_layout_NNYogaNative_contentHeight(JNIEnv*, jclass, jlong node, jfloat width) {
  return NNContentHeight(reinterpret_cast<YGNodeRef>(node), width);
}

/// A ratio grid item's content height with its percentage heights against the ratio's height (nn_inline.h): NNGridCpp.measureItem.
JNIEXPORT jfloat JNICALL Java_dev_nextnative_layout_NNYogaNative_ratioContentHeight(JNIEnv*, jclass, jlong node, jfloat width, jfloat owner, jfloat height) {
  return NNRatioContentHeight(reinterpret_cast<YGNodeRef>(node), width, owner, height);
}

/// A flex item on the line its container's first baseline comes from (nn_inline.h): NNIntrinsic.firstBaseline.
JNIEXPORT jboolean JNICALL Java_dev_nextnative_layout_NNYogaNative_onFirstBaselineLine(JNIEnv*, jclass, jlong node) {
  return NNOnFirstBaselineLine(reinterpret_cast<YGNodeConstRef>(node)) ? JNI_TRUE : JNI_FALSE;
}

/// A laid-out node's first baseline (nn_inline.h): NNGridCpp.baseline.
JNIEXPORT jfloat JNICALL Java_dev_nextnative_layout_NNYogaNative_firstBaseline(JNIEnv*, jclass, jlong node) {
  return NNBaseline(reinterpret_cast<YGNodeConstRef>(node));
}

JNIEXPORT jboolean JNICALL Java_dev_nextnative_layout_NNYogaNative_isDirty(JNIEnv*, jclass, jlong node) {
  return YGNodeIsDirty(reinterpret_cast<YGNodeRef>(node)) ? JNI_TRUE : JNI_FALSE;
}

/// A laid-out root's border-box width before pixel-grid rounding (nn_inline.h NNMeasuredWidth).
JNIEXPORT jfloat JNICALL Java_dev_nextnative_layout_NNYogaNative_measuredWidth(JNIEnv*, jclass, jlong node) {
  return NNMeasuredWidth(reinterpret_cast<YGNodeRef>(node));
}

JNIEXPORT jfloat JNICALL Java_dev_nextnative_layout_NNYogaNative_measuredHeight(JNIEnv*, jclass, jlong node) {
  return NNMeasuredHeight(reinterpret_cast<YGNodeRef>(node));
}

/// The style padding of an edge in points: 0 when unset, NaN for a percentage.
JNIEXPORT jfloat JNICALL Java_dev_nextnative_layout_NNYogaNative_stylePadding(JNIEnv*, jclass, jlong node, jint edge) {
  const YGValue v = YGNodeStyleGetPadding(reinterpret_cast<YGNodeRef>(node), kEdges[edge & 3]);
  return v.unit == YGUnitPoint ? v.value : v.unit == YGUnitUndefined ? 0.f : NAN;
}

/// The style margin of an edge in points (NaN unless a point value): what margin collapsing set.
JNIEXPORT jfloat JNICALL Java_dev_nextnative_layout_NNYogaNative_styleMargin(JNIEnv*, jclass, jlong node, jint edge) {
  const YGValue v = YGNodeStyleGetMargin(reinterpret_cast<YGNodeRef>(node), kEdges[edge & 3]);
  return v.unit == YGUnitPoint ? v.value : NAN;
}

/// The style width (which 0), min-width (1), max-width (2), min-height (3) or max-height (4) in points (NaN unless a
/// point value): what the float pass narrowed a `stretch` width to (NNFloats.avoid), an intrinsic height limit set
/// (NNDocument.resolveIntrinsicHeights).
JNIEXPORT jfloat JNICALL Java_dev_nextnative_layout_NNYogaNative_styleWidth(JNIEnv*, jclass, jlong node, jint which) {
  YGNodeRef n = reinterpret_cast<YGNodeRef>(node);
  // 5-8: whether min-width, max-width, min-height, max-height is set at all (1, any unit; 0: undefined, removed for
  // an unclamped measure: NNBox.replacedLimits)
  const int w = which > 4 ? which - 4 : which;
  const YGValue v = w == 1 ? YGNodeStyleGetMinWidth(n) : w == 2 ? YGNodeStyleGetMaxWidth(n) : w == 3 ? YGNodeStyleGetMinHeight(n)
      : w == 4 ? YGNodeStyleGetMaxHeight(n) : YGNodeStyleGetWidth(n);
  if (which > 4) return v.unit == YGUnitUndefined ? 0.f : 1.f;
  return v.unit == YGUnitPoint ? v.value : NAN;
}

/// The style aspect-ratio (NaN: none) when the style width is a length or a percentage, else NaN.
JNIEXPORT jfloat JNICALL Java_dev_nextnative_layout_NNYogaNative_ratioWithWidth(JNIEnv*, jclass, jlong node) {
  YGNodeRef n = reinterpret_cast<YGNodeRef>(node);
  const YGUnit w = YGNodeStyleGetWidth(n).unit;
  return w == YGUnitPoint || w == YGUnitPercent ? YGNodeStyleGetAspectRatio(n) : NAN;
}

} // extern "C"
