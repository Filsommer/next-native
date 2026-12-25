/*
 * nn_inline: an atomic inline's layout (nn_inline.h). Yoga's calculateLayout (algorithm/CalculateLayout.cpp, Yoga
 * 3.2.1, MIT, Copyright (c) Meta Platforms, Inc. and affiliates) with the root's sizing CSS gives an atomic inline:
 * Yoga stretches a root whose width or height is auto to its owner's size, and resolves the root's percentages against
 * that same size, so an atomic laid out at the line's width filled the line, and one laid out without it lost its
 * percentage padding, margins and min/max widths.
 */
#include "nn_inline.h"

#include <yoga/algorithm/Baseline.h>
#include <yoga/algorithm/CalculateLayout.h>
#include <yoga/algorithm/PixelGrid.h>
#include <yoga/event/event.h>
#include <yoga/node/Node.h>

#include <algorithm>
#include <cmath>
#include <atomic>

namespace facebook::yoga {
extern std::atomic<uint32_t> gCurrentGenerationCount; // CalculateLayout.cpp's
}

using namespace facebook;
using namespace facebook::yoga;

void NNCalculateAtomicLayout(YGNodeRef ref, float lineWidth, float blockHeight) {
  yoga::Node* const node = resolveRef(ref);
  Event::publish<Event::LayoutPassStart>(node);
  LayoutData markerData = {};
  // Yoga caches a node's layout by its available sizes and modes, not by its owner's sizes, which its percentages
  // resolve against: the line's width or the block's height changing would keep a stale layout (its children keep theirs)
  node->markDirtyAndPropagate();
  node->processDimensions();
  const Direction direction = node->resolveDirection(Direction::LTR);
  // a definite height as Yoga's root (StretchFit at it, margins included); else its content's
  float height = YGUndefined;
  SizingMode heightMode = SizingMode::MaxContent;
  if (node->hasDefiniteLength(Dimension::Height, blockHeight)) {
    height = node->getResolvedDimension(direction, Dimension::Height, blockHeight, lineWidth).unwrap() +
        node->style().computeMarginForAxis(FlexDirection::Column, lineWidth);
    heightMode = SizingMode::StretchFit;
  }
  auto pass = [&](float width, SizingMode widthMode) {
    gCurrentGenerationCount.fetch_add(1, std::memory_order_relaxed);
    return calculateLayoutInternal(node, width, height, Direction::LTR, widthMode, heightMode, lineWidth, blockHeight, true,
                                   LayoutPassReason::kInitial, markerData, 0,
                                   gCurrentGenerationCount.load(std::memory_order_relaxed));
  };
  bool laidOut;
  if (node->hasDefiniteLength(Dimension::Width, lineWidth)) { // a definite width, as Yoga's root
    laidOut = pass(node->getResolvedDimension(direction, Dimension::Width, lineWidth, lineWidth).unwrap() +
                       node->style().computeMarginForAxis(FlexDirection::Row, lineWidth),
                   SizingMode::StretchFit);
  } else {
    // shrink-to-fit: the max-content width, which a grid inside also takes (Yoga's FitContent would let it fill the
    // line); at most the line's width, and a max-width wraps the content: FitContent at the line or at the max-width,
    // whichever is narrower (a measured leaf, a text, is measured at the available width: Yoga clamps it only after)
    laidOut = pass(YGUndefined, SizingMode::MaxContent);
    if (yoga::isDefined(lineWidth)) {
      const float width = node->getLayout().measuredDimension(Dimension::Width);
      const float margins = node->style().computeMarginForAxis(FlexDirection::Row, lineWidth);
      const FloatOptional cap = node->style().resolvedMaxDimension(direction, Dimension::Width, lineWidth, lineWidth);
      const bool capped = cap.isDefined() && width >= cap.unwrap() - 0.01f;
      if (width + margins > lineWidth + 0.01f || capped) {
        const float available = capped ? std::min(lineWidth, cap.unwrap() + margins) : lineWidth;
        // the max-content measurement is cached with its width clamped (to the max-width): it would "still fit"
        node->markDirtyAndPropagate();
        laidOut = pass(available, SizingMode::FitContent) || laidOut;
      }
    }
  }
  if (laidOut) {
    node->setPosition(node->getLayout().direction(), lineWidth, blockHeight);
    roundLayoutResultsToPixelGrid(node, 0.0f, 0.0f);
  }
  Event::publish<Event::LayoutPassEnd>(node, {&markerData});
}

static void restoreLength(YGNodeRef n, YGValue v, void (*point)(YGNodeRef, float), void (*percent)(YGNodeRef, float),
                          void (*automatic)(YGNodeRef)) {
  if (v.unit == YGUnitPercent) percent(n, v.value);
  else if (v.unit == YGUnitAuto && automatic) automatic(n);
  else point(n, v.unit == YGUnitPoint ? v.value : YGUndefined);
}

// Lays `n` out as a root at border-box `width` and `height` (NaN: auto), no min- or max-height; `measure` reads the
// layout before the style is put back (the node is left dirty, its layout the measure's).
template <class F>
static float laidOutAt(YGNodeRef n, float width, float owner, float height, F measure) {
  const YGValue w = YGNodeStyleGetWidth(n), h = YGNodeStyleGetHeight(n), lo = YGNodeStyleGetMinHeight(n), hi = YGNodeStyleGetMaxHeight(n);
  const YGBoxSizing sizing = YGNodeStyleGetBoxSizing(n);
  YGNodeStyleSetBoxSizing(n, YGBoxSizingBorderBox);
  YGNodeStyleSetWidth(n, width);
  if (std::isnan(height)) YGNodeStyleSetHeightAuto(n); else YGNodeStyleSetHeight(n, height);
  YGNodeStyleSetMinHeight(n, YGUndefined);
  YGNodeStyleSetMaxHeight(n, YGUndefined);
  YGNodeCalculateLayout(n, std::max(owner, 0.0f), YGUndefined, YGNodeStyleGetDirection(n));
  const float result = measure();
  YGNodeStyleSetBoxSizing(n, sizing);
  restoreLength(n, w, YGNodeStyleSetWidth, YGNodeStyleSetWidthPercent, YGNodeStyleSetWidthAuto);
  restoreLength(n, h, YGNodeStyleSetHeight, YGNodeStyleSetHeightPercent, YGNodeStyleSetHeightAuto);
  restoreLength(n, lo, YGNodeStyleSetMinHeight, YGNodeStyleSetMinHeightPercent, nullptr);
  restoreLength(n, hi, YGNodeStyleSetMaxHeight, YGNodeStyleSetMaxHeightPercent, nullptr);
  // (restoring an unchanged style does not dirty the node: its layout and its position in its parent are the measure's)
  YGNodeStyleSetMinHeight(n, lo.unit == YGUnitPoint && lo.value == 0.0f ? 1.0f : 0.0f);
  restoreLength(n, lo, YGNodeStyleSetMinHeight, YGNodeStyleSetMinHeightPercent, nullptr);
  return result;
}

float NNContentHeight(YGNodeRef n, float width) {
  float owner = width; // its containing block's content width
  if (YGNodeRef parent = YGNodeGetOwner(n)) {
    owner = YGNodeLayoutGetWidth(parent);
    for (YGEdge e : {YGEdgeLeft, YGEdgeRight}) owner -= YGNodeLayoutGetPadding(parent, e) + YGNodeLayoutGetBorder(parent, e);
  }
  return laidOutAt(n, width, owner, YGUndefined, [n] { return YGNodeLayoutGetHeight(n); });
}

float NNRatioContentHeight(YGNodeRef n, float width, float owner, float height) {
  return laidOutAt(n, width, owner, height, [n] {
    float bottom = 0.0f;
    for (size_t i = 0, count = YGNodeGetChildCount(n); i < count; i++) {
      YGNodeRef c = YGNodeGetChild(n, i);
      if (YGNodeStyleGetPositionType(c) == YGPositionTypeAbsolute || YGNodeStyleGetDisplay(c) == YGDisplayNone) continue;
      bottom = std::max(bottom, YGNodeLayoutGetTop(c) + YGNodeLayoutGetHeight(c) + YGNodeLayoutGetMargin(c, YGEdgeBottom));
    }
    return bottom + YGNodeLayoutGetPadding(n, YGEdgeBottom) + YGNodeLayoutGetBorder(n, YGEdgeBottom);
  });
}

void NNSetLayoutHeight(YGNodeRef n, float height) {
  resolveRef(n)->setLayoutDimension(height, Dimension::Height);
}

float NNMeasuredWidth(YGNodeConstRef n) {
  return resolveRef(n)->getLayout().measuredDimension(Dimension::Width);
}

float NNMeasuredHeight(YGNodeConstRef n) {
  return resolveRef(n)->getLayout().measuredDimension(Dimension::Height);
}

bool NNOnFirstBaselineLine(YGNodeConstRef n) {
  const yoga::Node* node = resolveRef(n);
  const yoga::Node* owner = node->getOwner();
  return owner == nullptr || node->getLineIndex() == firstBaselineLine(owner);
}

float NNBaseline(YGNodeConstRef n) {
  return calculateBaseline(resolveRef(n));
}
