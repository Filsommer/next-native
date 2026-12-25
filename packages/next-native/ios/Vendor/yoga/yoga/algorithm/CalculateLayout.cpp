/*
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

#include <algorithm>
#include <atomic>
#include <cfloat>
#include <cmath>
#include <cstring>
#include <utility>

#include <yoga/Yoga.h>

#include <yoga/algorithm/AbsoluteLayout.h>
#include <yoga/algorithm/Align.h>
#include <yoga/algorithm/Baseline.h>
#include <yoga/algorithm/BoundAxis.h>
#include <yoga/algorithm/Cache.h>
#include <yoga/algorithm/CalculateLayout.h>
#include <yoga/algorithm/FlexDirection.h>
#include <yoga/algorithm/FlexLine.h>
#include <yoga/algorithm/PixelGrid.h>
#include <yoga/algorithm/SizingMode.h>
#include <yoga/algorithm/TrailingPosition.h>
#include <yoga/debug/AssertFatal.h>
#include <yoga/debug/Log.h>
#include <yoga/event/event.h>
#include <yoga/node/Node.h>
#include <yoga/numeric/Comparison.h>
#include <yoga/numeric/FloatOptional.h>

namespace facebook::yoga {

std::atomic<uint32_t> gCurrentGenerationCount(0);

static void constrainMaxSizeForMode(
    const yoga::Node* node,
    Direction direction,
    FlexDirection axis,
    float ownerAxisSize,
    float ownerWidth,
    /*in_out*/ SizingMode* mode,
    /*in_out*/ float* size) {
  const FloatOptional maxSize =
      node->style().resolvedMaxDimension(
          direction, dimension(axis), ownerAxisSize, ownerWidth) +
      FloatOptional(node->style().computeMarginForAxis(axis, ownerWidth));
  switch (*mode) {
    case SizingMode::StretchFit:
    case SizingMode::FitContent:
      *size = (maxSize.isUndefined() || *size < maxSize.unwrap())
          ? *size
          : maxSize.unwrap();
      break;
    case SizingMode::MaxContent:
      if (maxSize.isDefined()) {
        *mode = SizingMode::FitContent;
        *size = maxSize.unwrap();
      }
      break;
  }
}

static void computeFlexBasisForChild(
    const yoga::Node* const node,
    yoga::Node* const child,
    const float width,
    const SizingMode widthMode,
    const float height,
    const float ownerWidth,
    const float ownerHeight,
    const SizingMode heightMode,
    const Direction direction,
    LayoutData& layoutMarkerData,
    const uint32_t depth,
    const uint32_t generationCount) {
  const FlexDirection mainAxis =
      resolveDirection(node->style().flexDirection(), direction);
  const bool isMainAxisRow = isRow(mainAxis);
  const float mainAxisSize = isMainAxisRow ? width : height;
  const float mainAxisOwnerSize = isMainAxisRow ? ownerWidth : ownerHeight;

  float childWidth = YGUndefined;
  float childHeight = YGUndefined;
  SizingMode childWidthSizingMode;
  SizingMode childHeightSizingMode;

  const FloatOptional resolvedFlexBasis = child->resolveFlexBasis(
      direction, mainAxis, mainAxisOwnerSize, ownerWidth);
  const bool isRowStyleDimDefined =
      child->hasDefiniteLength(Dimension::Width, ownerWidth);
  const bool isColumnStyleDimDefined =
      child->hasDefiniteLength(Dimension::Height, ownerHeight);

  // next-native (wpt-flexgrid-7): a px flex-basis is definite (Flexbox 9.2.3.A) also where the container's main size is
  // not (an auto-height column: `flex: 0 10px` items took their content's height, 0; WPT
  // flexbox-justify-content-vert-001b). A column item's automatic minimum (Flexbox 4.5: its min-height auto, undefined
  // here, and visible overflow) still keeps it at least its content's height (its definite height, which is measured
  // then, as before): measured below (`contentFloor`), then the larger of the two.
  // A column item with a min-height keeps the content-based basis: the runtime gives an aspect-ratio box's automatic
  // minimum as a min-height (NNYoga.ratioMinimum), which is not an explicit one (WPT flex-aspect-ratio-004: a 2/1 item
  // with `flex-basis: 0` over 100 px of content is 100 tall).
  const bool pointBasis = resolvedFlexBasis.isDefined() &&
      yoga::isUndefined(mainAxisSize) &&
      child->style().flexBasis().unit() == Unit::Point &&
      (isMainAxisRow ||
       child->style().minDimension(Dimension::Height).isUndefined());
  const bool contentFloor = pointBasis && !isMainAxisRow &&
      child->style().overflow() == Overflow::Visible;
  if (resolvedFlexBasis.isDefined() &&
      (yoga::isDefined(mainAxisSize) || pointBasis) && !contentFloor) {
    // next-native (yoga-flex-proposals): a row item's percentage basis on every call (Yoga kept a basis already computed,
    // its WebFlexBasis experiment per layout): one kept from an earlier pass is that pass's, also within one layout
    // (measured as its content while the container's width was not known: a float's or a centred column item's row of
    // `basis-[30%]` + 12 words was 150 / 150 at 300 px, Chrome 157 50 / 250; a width known after the measure is final).
    // Not a column's: a `flex-1` column whose height is only known after layout (stretched in an auto-height row,
    // NNDocument.heightBasis `afterLayout`) is indefinite in CSS (Flexbox 9.8), where 0% is the content's height, which
    // the kept basis of its indefinite pass gives (shadcn-admin's `min-h-svh` shell: the page's content area took the
    // viewport's height and its tab bar shrank to 2 px). Nor a px basis: an auto-height column's `flex-basis: 20px` item
    // keeps the content floor its indefinite pass gave it (`contentFloor`; the DOM suite's wef check).
    if (child->getLayout().computedFlexBasis.isUndefined() ||
        (isMainAxisRow && child->style().flexBasis().unit() == Unit::Percent) ||
        (child->getConfig()->isExperimentalFeatureEnabled(
             ExperimentalFeature::WebFlexBasis) &&
         child->getLayout().computedFlexBasisGeneration != generationCount)) {
      const FloatOptional paddingAndBorder = FloatOptional(
          paddingAndBorderForAxis(child, mainAxis, direction, ownerWidth));
      child->setLayoutComputedFlexBasis(
          yoga::maxOrDefined(resolvedFlexBasis, paddingAndBorder));
    }
  } else if (!contentFloor && isMainAxisRow && isRowStyleDimDefined) {
    // The width is definite, so use that as the flex basis.
    const FloatOptional paddingAndBorder =
        FloatOptional(paddingAndBorderForAxis(
            child, FlexDirection::Row, direction, ownerWidth));

    child->setLayoutComputedFlexBasis(yoga::maxOrDefined(
        child->getResolvedDimension(
            direction, Dimension::Width, ownerWidth, ownerWidth),
        paddingAndBorder));
  } else if (!contentFloor && !isMainAxisRow && isColumnStyleDimDefined) {
    // The height is definite, so use that as the flex basis.
    const FloatOptional paddingAndBorder =
        FloatOptional(paddingAndBorderForAxis(
            child, FlexDirection::Column, direction, ownerWidth));
    child->setLayoutComputedFlexBasis(yoga::maxOrDefined(
        child->getResolvedDimension(
            direction, Dimension::Height, ownerHeight, ownerWidth),
        paddingAndBorder));
  } else {
    // Compute the flex basis and hypothetical main size (i.e. the clamped flex
    // basis).
    childWidthSizingMode = SizingMode::MaxContent;
    childHeightSizingMode = SizingMode::MaxContent;

    auto marginRow =
        child->style().computeMarginForAxis(FlexDirection::Row, ownerWidth);
    auto marginColumn =
        child->style().computeMarginForAxis(FlexDirection::Column, ownerWidth);

    if (isRowStyleDimDefined) {
      childWidth = child
                       ->getResolvedDimension(
                           direction, Dimension::Width, ownerWidth, ownerWidth)
                       .unwrap() +
          marginRow;
      childWidthSizingMode = SizingMode::StretchFit;
    }
    if (isColumnStyleDimDefined) {
      childHeight =
          child
              ->getResolvedDimension(
                  direction, Dimension::Height, ownerHeight, ownerWidth)
              .unwrap() +
          marginColumn;
      childHeightSizingMode = SizingMode::StretchFit;
    }

    // The W3C spec doesn't say anything about the 'overflow' property, but all
    // major browsers appear to implement the following logic.
    // next-native (yoga-flex-sizing): not on a row's main axis: an auto (or content) flex basis is the item's
    // max-content width (Flexbox §9.2.3 E: "size the item into the available space ... treating a value of content
    // as max-content"), not min(max-content, available). The shrink is shared by flex base sizes (§9.7, the scaled
    // flex shrink factor), so a text column clamped to the line's width shrank less than an empty or 40 px item
    // beside it, and a wrapping line kept a next item beside it (Chrome 157:).
    // (Yoga already did so for a scroll container's row.)
    // next-native (wpt-ext2-intrinsic): a picture or an inline svg (YGNodeSetMeasuresInLine; not a web island, whose
    // content-sized row takes its content's width) is still measured in the line's width: its
    // max-content is its natural width, and one with a ratio but no natural width (a viewBox-only svg) takes the
    // stretch-fit width there (CSS 2.1 §10.3.2, as Chrome sizes its flex base size): `flex: 1 0 auto; margin-right:
    // 50px` in 150 px is 100 × 100 (WPT svg-root-as-flex-item-003), it was the 300 px default.
    if (!isMainAxisRow || child->measuresInLine()) {
      if (yoga::isUndefined(childWidth) && yoga::isDefined(width)) {
        childWidth = width;
        childWidthSizingMode = SizingMode::FitContent;
      }
    }

    if ((isMainAxisRow && node->style().overflow() == Overflow::Scroll) ||
        node->style().overflow() != Overflow::Scroll) {
      if (yoga::isUndefined(childHeight) && yoga::isDefined(height)) {
        childHeight = height;
        childHeightSizingMode = SizingMode::FitContent;
      }
    }

    const auto& childStyle = child->style();
    if (childStyle.aspectRatio().isDefined()) {
      if (!isMainAxisRow && childWidthSizingMode == SizingMode::StretchFit) {
        childHeight = marginColumn +
            (childWidth - marginRow) / childStyle.aspectRatio().unwrap();
        childHeightSizingMode = SizingMode::StretchFit;
      } else if (
          isMainAxisRow && childHeightSizingMode == SizingMode::StretchFit) {
        childWidth = marginRow +
            (childHeight - marginColumn) * childStyle.aspectRatio().unwrap();
        childWidthSizingMode = SizingMode::StretchFit;
      }
    }

    // If child has no defined size in the cross axis and is set to stretch, set
    // the cross axis to be measured exactly with the available inner width

    const bool hasExactWidth =
        yoga::isDefined(width) && widthMode == SizingMode::StretchFit;
    const bool childWidthStretch =
        resolveChildAlignment(node, child) == Align::Stretch &&
        childWidthSizingMode != SizingMode::StretchFit;
    if (!isMainAxisRow && !isRowStyleDimDefined && hasExactWidth &&
        childWidthStretch) {
      childWidth = width;
      childWidthSizingMode = SizingMode::StretchFit;
      if (childStyle.aspectRatio().isDefined()) {
        childHeight =
            (childWidth - marginRow) / childStyle.aspectRatio().unwrap();
        childHeightSizingMode = SizingMode::StretchFit;
      }
    }

    const bool hasExactHeight =
        yoga::isDefined(height) && heightMode == SizingMode::StretchFit;
    const bool childHeightStretch =
        resolveChildAlignment(node, child) == Align::Stretch &&
        childHeightSizingMode != SizingMode::StretchFit;
    if (isMainAxisRow && !isColumnStyleDimDefined && hasExactHeight &&
        childHeightStretch) {
      childHeight = height;
      childHeightSizingMode = SizingMode::StretchFit;

      if (childStyle.aspectRatio().isDefined()) {
        childWidth =
            (childHeight - marginColumn) * childStyle.aspectRatio().unwrap();
        childWidthSizingMode = SizingMode::StretchFit;
      }
    }

    const float unclampedMainSize = isMainAxisRow ? childWidth : childHeight;
    const SizingMode unclampedMainMode =
        isMainAxisRow ? childWidthSizingMode : childHeightSizingMode;
    constrainMaxSizeForMode(
        child,
        direction,
        FlexDirection::Row,
        ownerWidth,
        ownerWidth,
        &childWidthSizingMode,
        &childWidth);
    constrainMaxSizeForMode(
        child,
        direction,
        FlexDirection::Column,
        ownerHeight,
        ownerWidth,
        &childHeightSizingMode,
        &childHeight);
    // next-native (wpt-ext2-intrinsic): a definite cross size is also at least the item's min size (the size it is laid
    // out at): a `w-0 min-w-[50%]` paragraph's basis (its height) was its text's at width 0, a line per word (WPT
    // calc-min-width-block-1's plain percentage twin; Chrome one line)
    {
      const FlexDirection crossAxis = isMainAxisRow ? FlexDirection::Column : FlexDirection::Row;
      float* const crossSize = isMainAxisRow ? &childHeight : &childWidth;
      if ((isMainAxisRow ? childHeightSizingMode : childWidthSizingMode) == SizingMode::StretchFit && yoga::isDefined(*crossSize)) {
        const FloatOptional minSize = child->style().resolvedMinDimension(
            direction, dimension(crossAxis), isMainAxisRow ? ownerHeight : ownerWidth, ownerWidth) +
            FloatOptional(child->style().computeMarginForAxis(crossAxis, ownerWidth));
        if (minSize.isDefined() && *crossSize < minSize.unwrap()) *crossSize = minSize.unwrap();
      }
    }

    // Measure the child
    calculateLayoutInternal(
        child,
        childWidth,
        childHeight,
        direction,
        childWidthSizingMode,
        childHeightSizingMode,
        ownerWidth,
        ownerHeight,
        false,
        LayoutPassReason::kMeasureChild,
        layoutMarkerData,
        depth,
        generationCount);

    // next-native (wpt-flexgrid-6): a column item with a ratio whose width was not given (not stretched, no definite
    // width: sized as fit-content, at least its min-width) takes its height from that width through the ratio
    // (CSS Sizing 4 5.1; WPT flex-aspect-ratio-036: `min-width: 100px; aspect-ratio: 1/1` aligned start was 100 x 0)
    const float ratioMain = !isMainAxisRow &&
            childStyle.aspectRatio().isDefined() &&
            childWidthSizingMode != SizingMode::StretchFit &&
            childHeightSizingMode != SizingMode::StretchFit
        ? child->getLayout().measuredDimension(Dimension::Width) /
            childStyle.aspectRatio().unwrap()
        : YGUndefined;
    float measuredMain = yoga::isDefined(ratioMain)
        ? ratioMain
        : child->getLayout().measuredDimension(dimension(mainAxis));
    // next-native (yoga-flex-proposals): "When determining the flex base size, the item's min and max main sizes are
    // ignored (no clamping occurs)" (Flexbox 9.2.3). The measure above applies them (the item's own layout bounds its
    // size), and the shrink is shared by flex base sizes (9.7 4c): [12 words with `max-width: 200px`, 30 words] in
    // 300 px is 85.2 / 214.8 in Chrome 157 (by 710 / 1790), it was 50 / 250 (by 200 / 1790). A measure that ends at the
    // item's max size (a shrinking item) or its min size (a growing one: it grows from its base, resolveGrowFromBases)
    // is taken again without them, its own layout results kept (the measure cache holds clamped sizes only).
    if (!contentFloor && yoga::isUndefined(ratioMain)) {
      const Dimension mainDim = dimension(mainAxis);
      const FloatOptional maxMain = child->style().resolvedMaxDimension(
          direction, mainDim, mainAxisOwnerSize, ownerWidth);
      const FloatOptional minMain = child->style().resolvedMinDimension(
          direction, mainDim, mainAxisOwnerSize, ownerWidth);
      const bool atMax = maxMain >= FloatOptional{0} &&
          measuredMain >= maxMain.unwrap() - 0.01f &&
          child->resolveFlexShrink() > 0;
      const bool atMin = minMain >= FloatOptional{0} &&
          measuredMain <= minMain.unwrap() + 0.01f &&
          child->resolveFlexGrow() > 0;
      if (atMax || atMin) {
        const Style style = child->style();
        const LayoutResults layout = child->getLayout();
        child->style().setMaxDimension(mainDim, StyleLength::undefined());
        child->style().setMinDimension(mainDim, StyleLength::undefined());
        child->getLayout().nextCachedMeasurementsIndex = 0; // (a min leaves the constraints as they were)
        // (and the last layout's entry, which a measure function's node is answered from first: an image laid out at its
        // min-width's 100 px answered 100 again; WPT flex-aspect-ratio-img-row-007; the layout is restored below)
        child->getLayout().cachedLayout = CachedMeasurement{};
        calculateLayoutInternal(
            child,
            isMainAxisRow ? unclampedMainSize : childWidth,
            isMainAxisRow ? childHeight : unclampedMainSize,
            direction,
            isMainAxisRow ? unclampedMainMode : childWidthSizingMode,
            isMainAxisRow ? childHeightSizingMode : unclampedMainMode,
            ownerWidth,
            ownerHeight,
            false,
            LayoutPassReason::kMeasureChild,
            layoutMarkerData,
            depth,
            generationCount);
        measuredMain = child->getLayout().measuredDimension(mainDim);
        child->setStyle(style);
        child->setLayout(layout);
      }
    }
    child->setLayoutComputedFlexBasis(FloatOptional(yoga::maxOrDefined(
        contentFloor ? std::max(measuredMain, resolvedFlexBasis.unwrap())
                     : measuredMain,
        paddingAndBorderForAxis(child, mainAxis, direction, ownerWidth))));
  }
  child->setLayoutComputedFlexBasisGeneration(generationCount);
}

static void measureNodeWithMeasureFunc(
    yoga::Node* const node,
    const Direction direction,
    float availableWidth,
    float availableHeight,
    const SizingMode widthSizingMode,
    const SizingMode heightSizingMode,
    const float ownerWidth,
    const float ownerHeight,
    LayoutData& layoutMarkerData,
    const LayoutPassReason reason) {
  yoga::assertFatalWithNode(
      node,
      node->hasMeasureFunc(),
      "Expected node to have custom measure function");

  if (widthSizingMode == SizingMode::MaxContent) {
    availableWidth = YGUndefined;
  }
  if (heightSizingMode == SizingMode::MaxContent) {
    availableHeight = YGUndefined;
  }

  const auto& layout = node->getLayout();
  const float paddingAndBorderAxisRow = layout.padding(PhysicalEdge::Left) +
      layout.padding(PhysicalEdge::Right) + layout.border(PhysicalEdge::Left) +
      layout.border(PhysicalEdge::Right);
  const float paddingAndBorderAxisColumn = layout.padding(PhysicalEdge::Top) +
      layout.padding(PhysicalEdge::Bottom) + layout.border(PhysicalEdge::Top) +
      layout.border(PhysicalEdge::Bottom);

  // We want to make sure we don't call measure with negative size
  const float innerWidth = yoga::isUndefined(availableWidth)
      ? availableWidth
      : yoga::maxOrDefined(0.0f, availableWidth - paddingAndBorderAxisRow);
  const float innerHeight = yoga::isUndefined(availableHeight)
      ? availableHeight
      : yoga::maxOrDefined(0.0f, availableHeight - paddingAndBorderAxisColumn);

  if (widthSizingMode == SizingMode::StretchFit &&
      heightSizingMode == SizingMode::StretchFit) {
    // Don't bother sizing the text if both dimensions are already defined.
    node->setLayoutMeasuredDimension(
        boundAxis(
            node,
            FlexDirection::Row,
            direction,
            availableWidth,
            ownerWidth,
            ownerWidth),
        Dimension::Width);
    node->setLayoutMeasuredDimension(
        boundAxis(
            node,
            FlexDirection::Column,
            direction,
            availableHeight,
            ownerHeight,
            ownerWidth),
        Dimension::Height);
  } else {
    Event::publish<Event::MeasureCallbackStart>(node);

    // Measure the text under the current constraints.
    const YGSize measuredSize = node->measure(
        innerWidth,
        measureMode(widthSizingMode),
        innerHeight,
        measureMode(heightSizingMode));

    layoutMarkerData.measureCallbacks += 1;
    layoutMarkerData.measureCallbackReasonsCount[static_cast<size_t>(reason)] +=
        1;

    Event::publish<Event::MeasureCallbackEnd>(
        node,
        {innerWidth,
         unscopedEnum(measureMode(widthSizingMode)),
         innerHeight,
         unscopedEnum(measureMode(heightSizingMode)),
         measuredSize.width,
         measuredSize.height,
         reason});

    node->setLayoutMeasuredDimension(
        boundAxis(
            node,
            FlexDirection::Row,
            direction,
            (widthSizingMode == SizingMode::MaxContent ||
             widthSizingMode == SizingMode::FitContent)
                ? measuredSize.width + paddingAndBorderAxisRow
                : availableWidth,
            ownerWidth,
            ownerWidth),
        Dimension::Width);

    node->setLayoutMeasuredDimension(
        boundAxis(
            node,
            FlexDirection::Column,
            direction,
            (heightSizingMode == SizingMode::MaxContent ||
             heightSizingMode == SizingMode::FitContent)
                ? measuredSize.height + paddingAndBorderAxisColumn
                : availableHeight,
            ownerHeight,
            ownerWidth),
        Dimension::Height);
  }
}

// For nodes with no children, use the available values if they were provided,
// or the minimum size as indicated by the padding and border sizes.
static void measureNodeWithoutChildren(
    yoga::Node* const node,
    const Direction direction,
    const float availableWidth,
    const float availableHeight,
    const SizingMode widthSizingMode,
    const SizingMode heightSizingMode,
    const float ownerWidth,
    const float ownerHeight) {
  const auto& layout = node->getLayout();

  float width = availableWidth;
  if (widthSizingMode == SizingMode::MaxContent ||
      widthSizingMode == SizingMode::FitContent) {
    width = layout.padding(PhysicalEdge::Left) +
        layout.padding(PhysicalEdge::Right) +
        layout.border(PhysicalEdge::Left) + layout.border(PhysicalEdge::Right);
  }
  node->setLayoutMeasuredDimension(
      boundAxis(
          node, FlexDirection::Row, direction, width, ownerWidth, ownerWidth),
      Dimension::Width);

  float height = availableHeight;
  if (heightSizingMode == SizingMode::MaxContent ||
      heightSizingMode == SizingMode::FitContent) {
    height = layout.padding(PhysicalEdge::Top) +
        layout.padding(PhysicalEdge::Bottom) +
        layout.border(PhysicalEdge::Top) + layout.border(PhysicalEdge::Bottom);
  }
  node->setLayoutMeasuredDimension(
      boundAxis(
          node,
          FlexDirection::Column,
          direction,
          height,
          ownerHeight,
          ownerWidth),
      Dimension::Height);
}

static bool measureNodeWithFixedSize(
    yoga::Node* const node,
    const Direction direction,
    const float availableWidth,
    const float availableHeight,
    const SizingMode widthSizingMode,
    const SizingMode heightSizingMode,
    const float ownerWidth,
    const float ownerHeight) {
  // next-native: a fit-content node offered no space is still as large as its content (CSS Sizing 3 §5.3: at least its
  // min-content; WPT flex-aspect-ratio-052, a column item in a `height: 0` flex column keeps its 100 px content). Only an
  // empty leaf takes the shortcut; Yoga gave any node 0 and skipped its children.
  const bool emptyLeaf = node->getChildCount() == 0 && !node->hasMeasureFunc();
  if ((emptyLeaf && yoga::isDefined(availableWidth) &&
       widthSizingMode == SizingMode::FitContent && availableWidth <= 0.0f) ||
      (emptyLeaf && yoga::isDefined(availableHeight) &&
       heightSizingMode == SizingMode::FitContent && availableHeight <= 0.0f) ||
      (widthSizingMode == SizingMode::StretchFit &&
       heightSizingMode == SizingMode::StretchFit)) {
    node->setLayoutMeasuredDimension(
        boundAxis(
            node,
            FlexDirection::Row,
            direction,
            yoga::isUndefined(availableWidth) ||
                    (widthSizingMode == SizingMode::FitContent &&
                     availableWidth < 0.0f)
                ? 0.0f
                : availableWidth,
            ownerWidth,
            ownerWidth),
        Dimension::Width);

    node->setLayoutMeasuredDimension(
        boundAxis(
            node,
            FlexDirection::Column,
            direction,
            yoga::isUndefined(availableHeight) ||
                    (heightSizingMode == SizingMode::FitContent &&
                     availableHeight < 0.0f)
                ? 0.0f
                : availableHeight,
            ownerHeight,
            ownerWidth),
        Dimension::Height);
    return true;
  }

  return false;
}

static void zeroOutLayoutRecursively(yoga::Node* const node) {
  node->getLayout() = {};
  node->setLayoutDimension(0, Dimension::Width);
  node->setLayoutDimension(0, Dimension::Height);
  node->setHasNewLayout(true);

  node->cloneChildrenIfNeeded();
  for (const auto child : node->getChildren()) {
    zeroOutLayoutRecursively(child);
  }
}

static void cleanupContentsNodesRecursively(yoga::Node* const node) {
  for (auto child : node->getChildren()) {
    if (child->style().display() == Display::Contents) {
      child->getLayout() = {};
      child->setLayoutDimension(0, Dimension::Width);
      child->setLayoutDimension(0, Dimension::Height);
      child->setHasNewLayout(true);
      child->setDirty(false);
      child->cloneChildrenIfNeeded();

      cleanupContentsNodesRecursively(child);
    }
  }
}

// next-native: whether an in-flow child has a percentage width, min-width, max-width or (in a row) flex-basis
// (calculateLayoutImpl: resolved as auto while a content-sized box is sized).
static bool nnPercentWidthChildren(const yoga::Node* const node, const bool row) {
  for (auto child : node->getLayoutChildren()) {
    const auto& s = child->style();
    if (s.display() == Display::None || s.positionType() == PositionType::Absolute) continue;
    if (s.dimension(Dimension::Width).unit() == Unit::Percent || s.minDimension(Dimension::Width).unit() == Unit::Percent ||
        s.maxDimension(Dimension::Width).unit() == Unit::Percent || (row && s.flexBasis().unit() == Unit::Percent)) {
      return true;
    }
    // percentage paddings and margins (of the box's width, on every side): 0 in its intrinsic sizes (CSS Sizing 3
    // §5.2.1, Box 3), then against the width that gives (a `w-fit` card's `p-[5%]` body was 5 % of the space around it;
    // WPT fit-content-item-001, percentage-padding-002)
    for (auto e : {Edge::Left, Edge::Top, Edge::Right, Edge::Bottom}) {
      if (s.padding(e).unit() == Unit::Percent || s.margin(e).unit() == Unit::Percent) return true;
    }
  }
  return false;
}

static float calculateAvailableInnerDimension(
    const yoga::Node* const node,
    const Direction direction,
    const Dimension dimension,
    const float availableDim,
    const float paddingAndBorder,
    const float ownerDim,
    const float ownerWidth) {
  float availableInnerDim = availableDim - paddingAndBorder;
  // Max dimension overrides predefined dimension value; Min dimension in turn
  // overrides both of the above
  if (yoga::isDefined(availableInnerDim)) {
    // We want to make sure our available height does not violate min and max
    // constraints
    const FloatOptional minDimensionOptional =
        node->style().resolvedMinDimension(
            direction, dimension, ownerDim, ownerWidth);
    const float minInnerDim = minDimensionOptional.isUndefined()
        ? 0.0f
        : minDimensionOptional.unwrap() - paddingAndBorder;

    const FloatOptional maxDimensionOptional =
        node->style().resolvedMaxDimension(
            direction, dimension, ownerDim, ownerWidth);

    const float maxInnerDim = maxDimensionOptional.isUndefined()
        ? FLT_MAX
        : maxDimensionOptional.unwrap() - paddingAndBorder;
    availableInnerDim = yoga::maxOrDefined(
        yoga::minOrDefined(availableInnerDim, maxInnerDim), minInnerDim);
  }

  return availableInnerDim;
}

static float computeFlexBasisForChildren(
    yoga::Node* const node,
    const float availableInnerWidth,
    const float availableInnerHeight,
    SizingMode widthSizingMode,
    SizingMode heightSizingMode,
    Direction direction,
    FlexDirection mainAxis,
    bool performLayout,
    LayoutData& layoutMarkerData,
    const uint32_t depth,
    const uint32_t generationCount) {
  float totalOuterFlexBasis = 0.0f;
  YGNodeRef singleFlexChild = nullptr;
  auto children = node->getLayoutChildren();
  SizingMode sizingModeMainDim =
      isRow(mainAxis) ? widthSizingMode : heightSizingMode;
  // If there is only one child with flexGrow + flexShrink it means we can set
  // the computedFlexBasis to 0 instead of measuring and shrinking / flexing the
  // child to exactly match the remaining space
  // next-native (ui-sdk-shim-visual-parity): not in a wrapping container, where the item's basis decides where its
  // line breaks (Flexbox 9.3, the hypothetical main sizes): UI SDK's toast title (`flex: 60%`) after five 16 px icons
  // in 320 px stayed on their line at a 0 basis (Chrome 158: on the next line)
  if (sizingModeMainDim == SizingMode::StretchFit &&
      node->style().flexWrap() == Wrap::NoWrap) {
    for (auto child : children) {
      if (child->isNodeFlexible()) {
        if (singleFlexChild != nullptr ||
            yoga::inexactEquals(child->resolveFlexGrow(), 0.0f) ||
            yoga::inexactEquals(child->resolveFlexShrink(), 0.0f)) {
          // There is already a flexible child, or this flexible child doesn't
          // have flexGrow and flexShrink, abort
          singleFlexChild = nullptr;
          break;
        } else {
          singleFlexChild = child;
        }
      }
    }
  }

  for (auto child : children) {
    child->processDimensions();
    if (child->style().display() == Display::None) {
      zeroOutLayoutRecursively(child);
      child->setHasNewLayout(true);
      child->setDirty(false);
      continue;
    }
    if (performLayout) {
      // Set the initial position (relative to the owner).
      const Direction childDirection = child->resolveDirection(direction);
      child->setPosition(
          childDirection, availableInnerWidth, availableInnerHeight);
    }

    if (child->style().positionType() == PositionType::Absolute) {
      continue;
    }
    if (child == singleFlexChild) {
      child->setLayoutComputedFlexBasisGeneration(generationCount);
      child->setLayoutComputedFlexBasis(FloatOptional(0));
    } else {
      computeFlexBasisForChild(
          node,
          child,
          availableInnerWidth,
          widthSizingMode,
          availableInnerHeight,
          availableInnerWidth,
          availableInnerHeight,
          heightSizingMode,
          direction,
          layoutMarkerData,
          depth,
          generationCount);
    }

    // next-native (yoga-flex-proposals): whether the items overflow the line is a matter of their hypothetical main
    // sizes (their bases clamped, Flexbox 9.3), now that a measured base is no longer clamped (computeFlexBasisForChild):
    // five `min-width: 60px; flex-grow: 1` items wrapping in 300 px did not "overflow" by their 0 px bases, so each was
    // stretched to the container's height instead of its line's (Yoga's column_gap_wrap_align_stretch)
    totalOuterFlexBasis +=
        (boundAxisWithinMinAndMax(
             child,
             direction,
             mainAxis,
             child->getLayout().computedFlexBasis,
             isRow(mainAxis) ? availableInnerWidth : availableInnerHeight,
             availableInnerWidth)
             .unwrap() +
         child->style().computeMarginForAxis(mainAxis, availableInnerWidth));
  }

  return totalOuterFlexBasis;
}

// next-native (wpt-flexgrid-6 fix): a line whose growing items grow from their flex base sizes resolves them as CSS 9.7
// step 4 does, not with Yoga's two passes: once minimums clamp too, freezing every clamped item at once (Yoga) can freeze
// them all and leave space no item takes, and a single round of freezes can leave an item its minimum clamps up later.
// Each round distributes the free space left (the initial free space minus what frozen items took beyond their bases,
// limited by the factors when they sum to less than 1) by grow factor, then freezes the minimum violations if the
// violations add up to more space, the maximum ones if to less, all if they cancel out; until none is clamped. An item
// whose flex base size is above its hypothetical size is frozen at that from the start. Bases and hypothetical sizes
// include the padding and border (the line's free space left that out of the hypothetical sizes). The resolved sizes
// are left in the line for distributeFreeSpaceSecondPass.
static void resolveGrowFromBases(
    FlexLine& flexLine,
    const Direction direction,
    const FlexDirection mainAxis,
    const float ownerWidth,
    const float mainAxisOwnerSize,
    const float availableInnerMainDim,
    const float availableInnerWidth) {
  const auto& items = flexLine.itemsInFlow;
  const size_t count = items.size();
  auto& sizes = flexLine.layout.grownSizes;
  sizes.assign(count, YGUndefined); // the frozen items' sizes, then everyone's
  std::vector<float> bases(count, 0.0f);
  float initialFreeSpace = flexLine.layout.remainingFreeSpace;
  for (size_t i = 0; i < count; i++) {
    if (!(items[i]->resolveFlexGrow() > 0)) {
      continue;
    }
    const float base = items[i]->getLayout().computedFlexBasis.unwrap();
    const float clamped = boundAxisWithinMinAndMax(
                              items[i],
                              direction,
                              mainAxis,
                              items[i]->getLayout().computedFlexBasis,
                              mainAxisOwnerSize,
                              ownerWidth)
                              .unwrap();
    const float hypothetical = yoga::maxOrDefined(
        clamped,
        paddingAndBorderForAxis(
            items[i], mainAxis, direction, availableInnerWidth));
    bases[i] = yoga::minOrDefined(hypothetical, base);
    initialFreeSpace -= bases[i] - yoga::minOrDefined(clamped, base);
    if (base > hypothetical) {
      sizes[i] = hypothetical;
    }
  }
  float share = 0; // per grow factor, for the unfrozen items
  for (size_t round = 0; round <= count; round++) {
    float remaining = initialFreeSpace;
    float factors = 0;
    for (size_t i = 0; i < count; i++) {
      if (items[i]->resolveFlexGrow() > 0) {
        if (yoga::isDefined(sizes[i])) {
          remaining -= sizes[i] - bases[i];
        } else {
          factors += items[i]->resolveFlexGrow();
        }
      }
    }
    if (!(factors > 0)) {
      return;
    }
    if (factors < 1 &&
        std::abs(initialFreeSpace * factors) < std::abs(remaining)) {
      remaining = initialFreeSpace * factors;
    }
    share = remaining / factors;
    float violation = 0;
    std::vector<float> violations(count, 0.0f);
    for (size_t i = 0; i < count; i++) {
      if (items[i]->resolveFlexGrow() > 0 && yoga::isUndefined(sizes[i])) {
        const float target = bases[i] + share * items[i]->resolveFlexGrow();
        violations[i] = boundAxis(
                            items[i],
                            mainAxis,
                            direction,
                            target,
                            availableInnerMainDim,
                            availableInnerWidth) -
            target;
        violation += violations[i];
      }
    }
    bool froze = false;
    for (size_t i = 0; i < count; i++) {
      if (violations[i] != 0 &&
          (violation == 0 || (violations[i] > 0) == (violation > 0))) {
        sizes[i] = bases[i] + share * items[i]->resolveFlexGrow() + violations[i];
        froze = true;
      }
    }
    if (!froze) {
      break;
    }
  }
  for (size_t i = 0; i < count; i++) {
    if (items[i]->resolveFlexGrow() > 0 && yoga::isUndefined(sizes[i])) {
      sizes[i] = bases[i] + share * items[i]->resolveFlexGrow();
    }
  }
}

// It distributes the free space to the flexible items and ensures that the size
// of the flex items abide the min and max constraints. At the end of this
// function the child nodes would have proper size. Prior using this function
// please ensure that distributeFreeSpaceFirstPass is called.
static float distributeFreeSpaceSecondPass(
    FlexLine& flexLine,
    yoga::Node* const node,
    const FlexDirection mainAxis,
    const FlexDirection crossAxis,
    const Direction direction,
    const float ownerWidth,
    const float mainAxisOwnerSize,
    const float availableInnerMainDim,
    const float availableInnerCrossDim,
    const float availableInnerWidth,
    const float availableInnerHeight,
    const bool mainAxisOverflows,
    const SizingMode sizingModeCrossDim,
    const bool performLayout,
    LayoutData& layoutMarkerData,
    const uint32_t depth,
    const uint32_t generationCount) {
  float childFlexBasis = 0;
  float flexShrinkScaledFactor = 0;
  float flexGrowFactor = 0;
  float deltaFreeSpace = 0;
  const bool isMainAxisRow = isRow(mainAxis);
  const bool isNodeFlexWrap = node->style().flexWrap() != Wrap::NoWrap;

  size_t nextIndex = 0;
  for (auto currentLineChild : flexLine.itemsInFlow) {
    const size_t itemIndex = nextIndex++;
    childFlexBasis = boundAxisWithinMinAndMax(
                         currentLineChild,
                         direction,
                         mainAxis,
                         currentLineChild->getLayout().computedFlexBasis,
                         mainAxisOwnerSize,
                         ownerWidth)
                         .unwrap();
    // (resolveFlexibleLength) in a line growing from its bases a growing item takes the size resolveGrowFromBases
    // resolved; its delta counts from the base the line's free space counted
    const float childBase =
        currentLineChild->getLayout().computedFlexBasis.unwrap();
    const bool growsFromBase = flexLine.layout.growsFromBases &&
        currentLineChild->resolveFlexGrow() > 0;
    if (growsFromBase) {
      childFlexBasis = yoga::minOrDefined(childFlexBasis, childBase);
    }
    // (resolveFlexibleLength) a shrinking item a max size clamped shrinks from its base
    if (flexLine.layout.shrinksFromBases &&
        currentLineChild->resolveFlexShrink() > 0) {
      childFlexBasis = yoga::maxOrDefined(childFlexBasis, childBase);
    }
    float updatedMainSize = childFlexBasis;
    const bool frozen = itemIndex < flexLine.layout.frozenSizes.size() &&
        yoga::isDefined(flexLine.layout.frozenSizes[itemIndex]);

    if (growsFromBase) {
      updatedMainSize = flexLine.layout.grownSizes[itemIndex]; // (resolveGrowFromBases)
    } else if (frozen) {
      updatedMainSize = flexLine.layout.frozenSizes[itemIndex]; // (distributeFreeSpaceFirstPass)
    } else if (
        yoga::isDefined(flexLine.layout.remainingFreeSpace) &&
        (flexLine.layout.remainingFreeSpace < 0 || flexLine.layout.shrinks)) {
      flexShrinkScaledFactor = -currentLineChild->resolveFlexShrink() *
          innerFlexBasis(currentLineChild,
                         mainAxis,
                         direction,
                         currentLineChild->getLayout().computedFlexBasis.unwrap(),
                         availableInnerWidth);
      // Is this child able to shrink?
      if (flexShrinkScaledFactor != 0 &&
          flexLine.layout.remainingFreeSpace < 0) {
        float childSize = YGUndefined;

        if (yoga::isDefined(flexLine.layout.totalFlexShrinkScaledFactors) &&
            flexLine.layout.totalFlexShrinkScaledFactors == 0) {
          childSize = childFlexBasis + flexShrinkScaledFactor;
        } else {
          childSize = childFlexBasis +
              (flexLine.layout.remainingFreeSpace /
               flexLine.layout.totalFlexShrinkScaledFactors) *
                  flexShrinkScaledFactor;
        }

        updatedMainSize = boundAxis(
            currentLineChild,
            mainAxis,
            direction,
            childSize,
            availableInnerMainDim,
            availableInnerWidth);
      }
    } else if (
        yoga::isDefined(flexLine.layout.remainingFreeSpace) &&
        flexLine.layout.remainingFreeSpace > 0 && !flexLine.layout.shrinks) {
      flexGrowFactor = currentLineChild->resolveFlexGrow();

      // Is this child able to grow?
      if (!std::isnan(flexGrowFactor) && flexGrowFactor != 0) {
        updatedMainSize = boundAxis(
            currentLineChild,
            mainAxis,
            direction,
            childFlexBasis +
                flexLine.layout.remainingFreeSpace /
                    flexLine.layout.totalFlexGrowFactors * flexGrowFactor,
            availableInnerMainDim,
            availableInnerWidth);
      }
    }

    deltaFreeSpace += updatedMainSize - childFlexBasis;

    const float marginMain = currentLineChild->style().computeMarginForAxis(
        mainAxis, availableInnerWidth);
    const float marginCross = currentLineChild->style().computeMarginForAxis(
        crossAxis, availableInnerWidth);

    float childCrossSize = YGUndefined;
    float childMainSize = updatedMainSize + marginMain;
    SizingMode childCrossSizingMode;
    SizingMode childMainSizingMode = SizingMode::StretchFit;

    const auto& childStyle = currentLineChild->style();
    // next-native: the ratio gives the cross size only when it is not definite (CSS Sizing 4 §5.1: it transfers a
    // size to an `auto` side): a `height: 100px; aspect-ratio: 1/2` row item flexed to 100 px stays 100 tall (Chrome;
    // the ratio made it 200: WPT flex-aspect-ratio-002 / -051)
    if (childStyle.aspectRatio().isDefined() &&
        !currentLineChild->hasDefiniteLength(
            dimension(crossAxis), availableInnerCrossDim)) {
      childCrossSize = isMainAxisRow
          ? (childMainSize - marginMain) / childStyle.aspectRatio().unwrap()
          : (childMainSize - marginMain) * childStyle.aspectRatio().unwrap();
      childCrossSizingMode = SizingMode::StretchFit;

      childCrossSize += marginCross;
    } else if (
        !std::isnan(availableInnerCrossDim) &&
        !currentLineChild->hasDefiniteLength(
            dimension(crossAxis), availableInnerCrossDim) &&
        sizingModeCrossDim == SizingMode::StretchFit &&
        !(isNodeFlexWrap && mainAxisOverflows) &&
        resolveChildAlignment(node, currentLineChild) == Align::Stretch &&
        !currentLineChild->style().flexStartMarginIsAuto(
            crossAxis, direction) &&
        !currentLineChild->style().flexEndMarginIsAuto(crossAxis, direction)) {
      childCrossSize = availableInnerCrossDim;
      childCrossSizingMode = SizingMode::StretchFit;
    } else if (!currentLineChild->hasDefiniteLength(
                   dimension(crossAxis), availableInnerCrossDim)) {
      childCrossSize = availableInnerCrossDim;
      childCrossSizingMode = yoga::isUndefined(childCrossSize)
          ? SizingMode::MaxContent
          : SizingMode::FitContent;
    } else {
      childCrossSize = currentLineChild
                           ->getResolvedDimension(
                               direction,
                               dimension(crossAxis),
                               availableInnerCrossDim,
                               availableInnerWidth)
                           .unwrap() +
          marginCross;
      const bool isLoosePercentageMeasurement =
          currentLineChild->getProcessedDimension(dimension(crossAxis))
                  .unit() == Unit::Percent &&
          sizingModeCrossDim != SizingMode::StretchFit;
      childCrossSizingMode =
          yoga::isUndefined(childCrossSize) || isLoosePercentageMeasurement
          ? SizingMode::MaxContent
          : SizingMode::StretchFit;
    }

    constrainMaxSizeForMode(
        currentLineChild,
        direction,
        mainAxis,
        availableInnerMainDim,
        availableInnerWidth,
        &childMainSizingMode,
        &childMainSize);
    constrainMaxSizeForMode(
        currentLineChild,
        direction,
        crossAxis,
        availableInnerCrossDim,
        availableInnerWidth,
        &childCrossSizingMode,
        &childCrossSize);

    const bool requiresStretchLayout =
        !currentLineChild->hasDefiniteLength(
            dimension(crossAxis), availableInnerCrossDim) &&
        resolveChildAlignment(node, currentLineChild) == Align::Stretch &&
        !currentLineChild->style().flexStartMarginIsAuto(
            crossAxis, direction) &&
        !currentLineChild->style().flexEndMarginIsAuto(crossAxis, direction);

    const float childWidth = isMainAxisRow ? childMainSize : childCrossSize;
    const float childHeight = !isMainAxisRow ? childMainSize : childCrossSize;

    const SizingMode childWidthSizingMode =
        isMainAxisRow ? childMainSizingMode : childCrossSizingMode;
    const SizingMode childHeightSizingMode =
        !isMainAxisRow ? childMainSizingMode : childCrossSizingMode;

    const bool isLayoutPass = performLayout && !requiresStretchLayout;
    // Recursively call the layout algorithm for this child with the updated
    // main size.
    calculateLayoutInternal(
        currentLineChild,
        childWidth,
        childHeight,
        node->getLayout().direction(),
        childWidthSizingMode,
        childHeightSizingMode,
        availableInnerWidth,
        availableInnerHeight,
        isLayoutPass,
        isLayoutPass ? LayoutPassReason::kFlexLayout
                     : LayoutPassReason::kFlexMeasure,
        layoutMarkerData,
        depth,
        generationCount);
    node->setLayoutHadOverflow(
        node->getLayout().hadOverflow() ||
        currentLineChild->getLayout().hadOverflow());
  }
  return deltaFreeSpace;
}

// It distributes the free space to the flexible items.For those flexible items
// whose min and max constraints are triggered, those flex item's clamped size
// is removed from the remaingfreespace.
static void distributeFreeSpaceFirstPass(
    FlexLine& flexLine,
    const Direction direction,
    const FlexDirection mainAxis,
    const float ownerWidth,
    const float mainAxisOwnerSize,
    const float availableInnerMainDim,
    const float availableInnerWidth) {
  // next-native (yoga-flex-sizing): Flexbox §9.7 step 4's loop. Each round computes every unfrozen item's target from
  // the same sums of flex factors and the free space left (step 4c; Yoga subtracted a clamped item's factor inside the
  // loop, so the items after it took the whole free space by a smaller sum and were all clamped too), freezes the items
  // the round clamped (their violations all have one sign: a shrinking item's basis is at most its max, a growing one's
  // at least its min, resolveGrowFromBases takes the other lines) and repeats until a round clamps none: an item that
  // only violates once another froze is clamped with the space redistributed ([flex: 1 1 0%] with max-width 50px /
  // 101px / none in 300 px: 50 / 101 / 149 as in Chrome 157; one round left 125). The second pass keeps the sizes.
  const auto& items = flexLine.itemsInFlow;
  auto& frozen = flexLine.layout.frozenSizes;
  frozen.assign(items.size(), YGUndefined);
  const bool shrinking = flexLine.layout.remainingFreeSpace < 0;
  if (!(shrinking || flexLine.layout.remainingFreeSpace > 0)) {
    return;
  }
  for (size_t round = 0; round < items.size(); round++) {
    const float freeSpace = flexLine.layout.remainingFreeSpace;
    const float factors = shrinking ? flexLine.layout.totalFlexShrinkScaledFactors
                                    : flexLine.layout.totalFlexGrowFactors;
    float deltaFreeSpace = 0;
    float deltaFactors = 0;
    for (size_t i = 0; i < items.size(); i++) {
      if (yoga::isDefined(frozen[i])) {
        continue;
      }
      const auto child = items[i];
      float childFlexBasis =
          boundAxisWithinMinAndMax(
              child,
              direction,
              mainAxis,
              child->getLayout().computedFlexBasis,
              mainAxisOwnerSize,
              ownerWidth)
              .unwrap();
      if (flexLine.layout.shrinksFromBases && child->resolveFlexShrink() > 0) {
        childFlexBasis = yoga::maxOrDefined(
            childFlexBasis, child->getLayout().computedFlexBasis.unwrap());
      }
      const float factor = shrinking
          ? -child->resolveFlexShrink() *
              innerFlexBasis(child,
                             mainAxis,
                             direction,
                             child->getLayout().computedFlexBasis.unwrap(),
                             availableInnerWidth)
          : child->resolveFlexGrow();
      if (!yoga::isDefined(factor) || factor == 0) {
        continue;
      }
      const float baseMainSize = childFlexBasis + freeSpace / factors * factor;
      const float boundMainSize = boundAxis(
          child,
          mainAxis,
          direction,
          baseMainSize,
          availableInnerMainDim,
          availableInnerWidth);
      if (yoga::isDefined(baseMainSize) && yoga::isDefined(boundMainSize) &&
          baseMainSize != boundMainSize) {
        frozen[i] = boundMainSize;
        deltaFreeSpace += boundMainSize - childFlexBasis;
        deltaFactors += factor;
      }
    }
    if (deltaFactors == 0) {
      return;
    }
    flexLine.layout.remainingFreeSpace -= deltaFreeSpace;
    if (shrinking) {
      flexLine.layout.totalFlexShrinkScaledFactors -= deltaFactors;
    } else {
      flexLine.layout.totalFlexGrowFactors -= deltaFactors;
    }
  }
}

// Do two passes over the flex items to figure out how to distribute the
// remaining space.
//
// The first pass finds the items whose min/max constraints trigger, freezes
// them at those sizes, and excludes those sizes from the remaining space.
//
// The second pass sets the size of each flexible item. It distributes the
// remaining space amongst the items whose min/max constraints didn't trigger in
// the first pass. For the other items, it sets their sizes by forcing their
// min/max constraints to trigger again.
//
// This two pass approach for resolving min/max constraints deviates from the
// spec. The spec
// (https://www.w3.org/TR/CSS-flexbox-1/#resolve-flexible-lengths) describes a
// process that needs to be repeated a variable number of times. The algorithm
// implemented here won't handle all cases but it was simpler to implement and
// it mitigates performance concerns because we know exactly how many passes
// it'll do.
//
// At the end of this function the child nodes would have the proper size
// assigned to them.
//
static void resolveFlexibleLength(
    yoga::Node* const node,
    FlexLine& flexLine,
    const FlexDirection mainAxis,
    const FlexDirection crossAxis,
    const Direction direction,
    const float ownerWidth,
    const float mainAxisOwnerSize,
    const float availableInnerMainDim,
    const float availableInnerCrossDim,
    const float availableInnerWidth,
    const float availableInnerHeight,
    const bool mainAxisOverflows,
    const SizingMode sizingModeCrossDim,
    const bool performLayout,
    LayoutData& layoutMarkerData,
    const uint32_t depth,
    const uint32_t generationCount) {
  // next-native (wpt-flexgrid-6): Yoga started a growing item from its hypothetical size (its flex base size clamped
  // by min/max), so an automatic minimum (min-content) unbalanced `flex-1` shares: CSS Flexbox 9.7 picks grow or
  // shrink from the hypothetical sizes, then grows each item from its flex base size and clamps the result. The
  // free space counts the bases of the growing items a minimum clamped up, which then grow from them.
  flexLine.layout.growsFromBases = false;
  flexLine.layout.shrinks = flexLine.layout.remainingFreeSpace < 0;
  flexLine.layout.frozenSizes.clear();
  if (yoga::isDefined(flexLine.layout.remainingFreeSpace) &&
      flexLine.layout.remainingFreeSpace > 0) {
    float clampedUp = 0;
    for (auto child : flexLine.itemsInFlow) {
      if (!(child->resolveFlexGrow() > 0)) {
        continue;
      }
      const float base = child->getLayout().computedFlexBasis.unwrap();
      const float hypothetical = boundAxisWithinMinAndMax(
                                     child,
                                     direction,
                                     mainAxis,
                                     child->getLayout().computedFlexBasis,
                                     mainAxisOwnerSize,
                                     ownerWidth)
                                     .unwrap();
      if (yoga::isDefined(base) && hypothetical > base) {
        clampedUp += hypothetical - base;
      }
    }
    if (clampedUp > 0) {
      flexLine.layout.remainingFreeSpace += clampedUp;
      flexLine.layout.growsFromBases = true;
    }
  }
  // next-native (yoga-flex-proposals): in a shrinking line an item whose max size clamped its flex base size starts
  // shrinking from that base, and the free space counts it (Flexbox 9.7 steps 3-4: only items whose base is below
  // their hypothetical size, or that do not shrink, are frozen at the hypothetical size): `flex-basis: 400px;
  // max-width: 200px` beside 30 words in 300 px is 54.8 / 245.2 in Chrome 157, it was 50 / 250.
  flexLine.layout.shrinksFromBases = false;
  if (flexLine.layout.shrinks && yoga::isDefined(flexLine.layout.remainingFreeSpace)) {
    float clampedDown = 0;
    for (auto child : flexLine.itemsInFlow) {
      if (!(child->resolveFlexShrink() > 0)) {
        continue;
      }
      const float base = child->getLayout().computedFlexBasis.unwrap();
      const float hypothetical = boundAxisWithinMinAndMax(
                                     child,
                                     direction,
                                     mainAxis,
                                     child->getLayout().computedFlexBasis,
                                     mainAxisOwnerSize,
                                     ownerWidth)
                                     .unwrap();
      if (yoga::isDefined(base) && base > hypothetical) {
        clampedDown += base - hypothetical;
      }
    }
    if (clampedDown > 0) {
      flexLine.layout.remainingFreeSpace -= clampedDown;
      flexLine.layout.shrinksFromBases = true;
    }
  }
  // next-native (wpt-ext4-sizing): Flexbox §9.7 step 4b when shrinking: flex-shrink factors summing below 1 distribute
  // that fraction of the negative free space only (`flex-shrink: 0.9; width: 550px` in 50 px is 100 wide, Chrome; Yoga
  // floored the scaled factors' sum to 1 and shrank it to 50: WPT flex-shrink-008). Growing lines have the rule in
  // resolveGrowFromBases and Yoga's floored grow sum.
  const float unscaledFreeSpace = flexLine.layout.remainingFreeSpace; // (the line's own, after the distribution)
  if (flexLine.layout.shrinks) {
    float shrinkFactors = 0;
    for (auto child : flexLine.itemsInFlow) {
      if (child->isNodeFlexible()) {
        shrinkFactors += child->resolveFlexShrink();
      }
    }
    if (shrinkFactors > 0 && shrinkFactors < 1) {
      flexLine.layout.remainingFreeSpace *= shrinkFactors;
    }
  }
  const float originalFreeSpace = flexLine.layout.remainingFreeSpace;
  // First pass: detect the flex items whose min/max constraints trigger
  (flexLine.layout.growsFromBases ? resolveGrowFromBases
                                  : distributeFreeSpaceFirstPass)(
      flexLine,
      direction,
      mainAxis,
      ownerWidth,
      mainAxisOwnerSize,
      availableInnerMainDim,
      availableInnerWidth);

  // Second pass: resolve the sizes of the flexible items
  const float distributedFreeSpace = distributeFreeSpaceSecondPass(
      flexLine,
      node,
      mainAxis,
      crossAxis,
      direction,
      ownerWidth,
      mainAxisOwnerSize,
      availableInnerMainDim,
      availableInnerCrossDim,
      availableInnerWidth,
      availableInnerHeight,
      mainAxisOverflows,
      sizingModeCrossDim,
      performLayout,
      layoutMarkerData,
      depth,
      generationCount);

  flexLine.layout.remainingFreeSpace = (flexLine.layout.shrinks ? unscaledFreeSpace : originalFreeSpace) - distributedFreeSpace;
}

// next-native (wpt-layout-flexgrid-11): `align-self: baseline` in a column
// container (CSS Flexbox §8.3, CSS Align 3 §9.3). A horizontal item has no
// baseline in the cross (inline) axis: one is synthesized from its border box,
// its left edge (Chrome 157). The line's baseline items share it: the one
// farthest from its cross-start margin edge is flush with the line's
// cross-start, the others' left edges in line with its own (in ltr without
// wrap-reverse that is flex-start; in rtl or with wrap-reverse the group is
// flush right, the narrower items are not). resolveChildAlignment gives such
// items flex-start; columnBaselineExtent is (ascent, descent): from the baseline
// to the item's cross-start and cross-end margin edges (the offset from
// flex-start is the line's largest ascent less the item's own).
static bool isColumnBaselineItem(
    const yoga::Node* const node,
    const yoga::Node* const child) {
  const Align align = child->style().alignSelf() == Align::Auto
      ? node->style().alignItems()
      : child->style().alignSelf();
  return align == Align::Baseline &&
      isColumn(node->style().flexDirection()) &&
      child->style().positionType() != PositionType::Absolute;
}

static std::pair<float, float> columnBaselineExtent(
    const yoga::Node* const node,
    const yoga::Node* const child,
    const Direction direction) {
  const auto& layout = child->getLayout();
  const float left = layout.margin(PhysicalEdge::Left);
  const float rest = layout.measuredDimension(Dimension::Width) +
      layout.margin(PhysicalEdge::Right);
  // the cross-start side: right in rtl, swapped by wrap-reverse (whose
  // mirroring at the end maps offsets from Yoga's start onto that side)
  const bool startIsRight = (direction == Direction::RTL) !=
      (node->style().flexWrap() == Wrap::WrapReverse);
  return startIsRight ? std::pair<float, float>{rest, left}
                      : std::pair<float, float>{left, rest};
}

// next-native (tw-safe-alignment): the child's alignment in its line is `safe` (its own align-self's, else the
// container's align-items': YGNodeSetSafeAlignment): when it would overflow the line it sits at the start (CSS Align 3
// §4.4).
static bool safeInLine(const yoga::Node* node, const yoga::Node* child) {
  return child->style().alignSelf() == Align::Auto
      ? (node->safeAlignment() & YGSafeAlignItems) != 0
      : (child->safeAlignment() & YGSafeAlignSelf) != 0;
}

static void justifyMainAxis(
    yoga::Node* const node,
    FlexLine& flexLine,
    const FlexDirection mainAxis,
    const FlexDirection crossAxis,
    const Direction direction,
    const SizingMode sizingModeMainDim,
    const SizingMode sizingModeCrossDim,
    const float mainAxisOwnerSize,
    const float ownerWidth,
    const float availableInnerMainDim,
    const float availableInnerCrossDim,
    const float availableInnerWidth,
    const bool performLayout,
    const bool canSkipFlex) {
  const auto& style = node->style();

  const float leadingPaddingAndBorderMain =
      node->style().computeFlexStartPaddingAndBorder(
          mainAxis, direction, ownerWidth);
  const float trailingPaddingAndBorderMain =
      node->style().computeFlexEndPaddingAndBorder(
          mainAxis, direction, ownerWidth);

  const float gap =
      node->style().computeGapForAxis(mainAxis, availableInnerMainDim);
  // If we are using "at most" rules in the main axis, make sure that
  // remainingFreeSpace is 0 when min main dimension is not given
  if (sizingModeMainDim == SizingMode::FitContent &&
      flexLine.layout.remainingFreeSpace > 0) {
    if (style.minDimension(dimension(mainAxis)).isDefined() &&
        style
            .resolvedMinDimension(
                direction, dimension(mainAxis), mainAxisOwnerSize, ownerWidth)
            .isDefined()) {
      // This condition makes sure that if the size of main dimension(after
      // considering child nodes main dim, leading and trailing padding etc)
      // falls below min dimension, then the remainingFreeSpace is reassigned
      // considering the min dimension

      // `minAvailableMainDim` denotes minimum available space in which child
      // can be laid out, it will exclude space consumed by padding and border.
      const float minAvailableMainDim =
          style
              .resolvedMinDimension(
                  direction, dimension(mainAxis), mainAxisOwnerSize, ownerWidth)
              .unwrap() -
          leadingPaddingAndBorderMain - trailingPaddingAndBorderMain;
      const float occupiedSpaceByChildNodes =
          availableInnerMainDim - flexLine.layout.remainingFreeSpace;
      flexLine.layout.remainingFreeSpace = yoga::maxOrDefined(
          0.0f, minAvailableMainDim - occupiedSpaceByChildNodes);
    } else {
      flexLine.layout.remainingFreeSpace = 0;
    }
  }

  // In order to position the elements in the main axis, we have two controls.
  // The space between the beginning and the first element and the space between
  // each two elements.
  float leadingMainDim = 0;
  float betweenMainDim = gap;
  // next-native (tw-safe-alignment): a `safe` justify-content, and space-around /
  // space-evenly (overflow fallback `safe center`, CSS Align 3 §4.3), of
  // overflowing items aligns at the writing mode's start, which is flex-end in a
  // reversed direction: Chrome 157/158 (a 384-case matrix,
  //). The 2026-10 WD words `safe` as
  // flex-start; Chrome does not follow that: it is the oracle here.
  const auto dir = node->style().flexDirection();
  const bool reversed =
      dir == FlexDirection::RowReverse || dir == FlexDirection::ColumnReverse;
  const Justify styleJustify = node->style().justifyContent();
  const Justify justifyContent = flexLine.layout.remainingFreeSpace >= 0
      ? styleJustify
      : ((node->safeAlignment() & YGSafeJustifyContent) != 0 ||
         styleJustify == Justify::SpaceAround ||
         styleJustify == Justify::SpaceEvenly)
      ? (reversed ? Justify::FlexEnd : Justify::FlexStart)
      : fallbackAlignment(styleJustify);

  if (flexLine.numberOfAutoMargins == 0) {
    switch (justifyContent) {
      case Justify::Center:
        leadingMainDim = flexLine.layout.remainingFreeSpace / 2;
        break;
      case Justify::FlexEnd:
        leadingMainDim = flexLine.layout.remainingFreeSpace;
        break;
      case Justify::SpaceBetween:
        if (flexLine.itemsInFlow.size() > 1) {
          betweenMainDim += flexLine.layout.remainingFreeSpace /
              static_cast<float>(flexLine.itemsInFlow.size() - 1);
        }
        break;
      case Justify::SpaceEvenly:
        // Space is distributed evenly across all elements
        leadingMainDim = flexLine.layout.remainingFreeSpace /
            static_cast<float>(flexLine.itemsInFlow.size() + 1);
        betweenMainDim += leadingMainDim;
        break;
      case Justify::SpaceAround:
        // Space on the edges is half of the space between elements
        leadingMainDim = 0.5f * flexLine.layout.remainingFreeSpace /
            static_cast<float>(flexLine.itemsInFlow.size());
        betweenMainDim += leadingMainDim * 2;
        break;
      case Justify::FlexStart:
        break;
    }
  }

  flexLine.layout.mainDim = leadingPaddingAndBorderMain + leadingMainDim;
  flexLine.layout.crossDim = 0;

  // next-native (wpt-ext2-baselines): the line's cross size (Flexbox §9.4
  // step 8) is the largest outer size of its items that are not in the
  // baseline-sharing group, and the group's largest ascent plus its largest
  // descent: a descent is negative when the baseline is below the item (Yoga
  // took every item's baseline and floored descents at 0: a 100 px item whose
  // text sits 200 px down made a 214 px line, Chrome 100)
  float maxAscentForCurrentLine = 0;
  float maxDescentForCurrentLine = 0;
  bool hasBaselineItem = false;
  float columnBaselineAscent = 0, columnBaselineDescent = 0;
  bool isNodeBaselineLayout = isBaselineLayout(node);
  for (auto child : flexLine.itemsInFlow) {
    const LayoutResults& childLayout = child->getLayout();
    if (child->style().flexStartMarginIsAuto(mainAxis, direction) &&
        flexLine.layout.remainingFreeSpace > 0.0f) {
      flexLine.layout.mainDim += flexLine.layout.remainingFreeSpace /
          static_cast<float>(flexLine.numberOfAutoMargins);
    }

    if (performLayout) {
      child->setLayoutPosition(
          childLayout.position(flexStartEdge(mainAxis)) +
              flexLine.layout.mainDim,
          flexStartEdge(mainAxis));
    }

    if (child != flexLine.itemsInFlow.back()) {
      flexLine.layout.mainDim += betweenMainDim;
    }

    if (child->style().flexEndMarginIsAuto(mainAxis, direction) &&
        flexLine.layout.remainingFreeSpace > 0.0f) {
      flexLine.layout.mainDim += flexLine.layout.remainingFreeSpace /
          static_cast<float>(flexLine.numberOfAutoMargins);
    }
    if (canSkipFlex) {
      // If we skipped the flex step, then we can't rely on the measuredDims
      // because they weren't computed. This means we can't call
      // dimensionWithMargin.
      // next-native (wpt-flexgrid-6): the item's hypothetical size, its basis clamped by its min/max (as the line's
      // sizeConsumed): an auto-height column measured as `h-[20px] min-h-[60px]` + 40 px was 60 tall, and the
      // layout then shrank the sibling to 0 (Chrome 100)
      flexLine.layout.mainDim +=
          child->style().computeMarginForAxis(mainAxis, availableInnerWidth) +
          boundAxisWithinMinAndMax(
              child,
              direction,
              mainAxis,
              childLayout.computedFlexBasis,
              sizingModeMainDim == SizingMode::StretchFit
                  ? availableInnerMainDim
                  : YGUndefined,
              availableInnerWidth)
              .unwrap();
      flexLine.layout.crossDim = availableInnerCrossDim;
    } else {
      // The main dimension is the sum of all the elements dimension plus
      // the spacing.
      flexLine.layout.mainDim +=
          child->dimensionWithMargin(mainAxis, availableInnerWidth);

      if (isNodeBaselineLayout &&
          participatesInBaseline(node, child, direction)) {
        // If the child is baseline aligned then the cross dimension is
        // calculated by adding maxAscent and maxDescent from the baseline.
        const float ascent = calculateBaseline(child) +
            child->style().computeFlexStartMargin(
                FlexDirection::Column, direction, availableInnerWidth);
        const float descent =
            child->getLayout().measuredDimension(Dimension::Height) +
            child->style().computeMarginForAxis(
                FlexDirection::Column, availableInnerWidth) -
            ascent;

        maxAscentForCurrentLine = hasBaselineItem
            ? yoga::maxOrDefined(maxAscentForCurrentLine, ascent)
            : ascent;
        maxDescentForCurrentLine = hasBaselineItem
            ? yoga::maxOrDefined(maxDescentForCurrentLine, descent)
            : descent;
        hasBaselineItem = true;
      } else {
        // The cross dimension is the max of the elements dimension since
        // there can only be one element in that cross dimension in the case
        // when the items are not baseline aligned
        flexLine.layout.crossDim = yoga::maxOrDefined(
            flexLine.layout.crossDim,
            child->dimensionWithMargin(crossAxis, availableInnerWidth));
        if (isColumnBaselineItem(node, child)) { // (its group's extent)
          const auto [ascent, descent] =
              columnBaselineExtent(node, child, direction);
          columnBaselineAscent = yoga::maxOrDefined(columnBaselineAscent, ascent);
          columnBaselineDescent =
              yoga::maxOrDefined(columnBaselineDescent, descent);
          flexLine.layout.crossDim = yoga::maxOrDefined(
              flexLine.layout.crossDim,
              columnBaselineAscent + columnBaselineDescent);
        }
      }
    }
  }
  flexLine.layout.mainDim += trailingPaddingAndBorderMain;

  if (hasBaselineItem) {
    flexLine.layout.crossDim = yoga::maxOrDefined(
        flexLine.layout.crossDim,
        maxAscentForCurrentLine + maxDescentForCurrentLine);
  }
}

//
// This is the main routine that implements a subset of the flexbox layout
// algorithm described in the W3C CSS documentation:
// https://www.w3.org/TR/CSS3-flexbox/.
//
// Limitations of this algorithm, compared to the full standard:
//  * Display property is always assumed to be 'flex' except for Text nodes,
//    which are assumed to be 'inline-flex'.
//  * The 'zIndex' property (or any form of z ordering) is not supported. Nodes
//    are stacked in document order.
//  * The 'order' property is not supported. The order of flex items is always
//    defined by document order.
//  * The 'visibility' property is always assumed to be 'visible'. Values of
//    'collapse' and 'hidden' are not supported.
//  * There is no support for forced breaks.
//  * It does not support vertical inline directions (top-to-bottom or
//    bottom-to-top text).
//
// Deviations from standard:
//  * Section 4.5 of the spec indicates that all flex items have a default
//    minimum main size. For text blocks, for example, this is the width of the
//    widest word. Calculating the minimum width is expensive, so we forego it
//    and assume a default minimum main size of 0.
//  * Min/Max sizes in the main axis are not honored when resolving flexible
//    lengths.
//  * The spec indicates that the default value for 'flexDirection' is 'row',
//    but the algorithm below assumes a default of 'column'.
//
// Input parameters:
//    - node: current node to be sized and laid out
//    - availableWidth & availableHeight: available size to be used for sizing
//      the node or YGUndefined if the size is not available; interpretation
//      depends on layout flags
//    - ownerDirection: the inline (text) direction within the owner
//      (left-to-right or right-to-left)
//    - widthSizingMode: indicates the sizing rules for the width (see below
//      for explanation)
//    - heightSizingMode: indicates the sizing rules for the height (see below
//      for explanation)
//    - performLayout: specifies whether the caller is interested in just the
//      dimensions of the node or it requires the entire node and its subtree to
//      be laid out (with final positions)
//
// Details:
//    This routine is called recursively to lay out subtrees of flexbox
//    elements. It uses the information in node.style, which is treated as a
//    read-only input. It is responsible for setting the layout.direction and
//    layout.measuredDimensions fields for the input node as well as the
//    layout.position and layout.lineIndex fields for its child nodes. The
//    layout.measuredDimensions field includes any border or padding for the
//    node but does not include margins.
//
//    When calling calculateLayoutImpl and calculateLayoutInternal, if the
//    caller passes an available size of undefined then it must also pass a
//    measure mode of SizingMode::MaxContent in that dimension.
//
static void calculateLayoutImpl(
    yoga::Node* const node,
    const float availableWidth,
    const float availableHeight,
    const Direction ownerDirection,
    const SizingMode widthSizingMode,
    const SizingMode heightSizingMode,
    const float ownerWidth,
    const float ownerHeight,
    const bool performLayout,
    LayoutData& layoutMarkerData,
    const uint32_t depth,
    const uint32_t generationCount,
    const LayoutPassReason reason) {
  yoga::assertFatalWithNode(
      node,
      yoga::isUndefined(availableWidth)
          ? widthSizingMode == SizingMode::MaxContent
          : true,
      "availableWidth is indefinite so widthSizingMode must be "
      "SizingMode::MaxContent");
  yoga::assertFatalWithNode(
      node,
      yoga::isUndefined(availableHeight)
          ? heightSizingMode == SizingMode::MaxContent
          : true,
      "availableHeight is indefinite so heightSizingMode must be "
      "SizingMode::MaxContent");

  (performLayout ? layoutMarkerData.layouts : layoutMarkerData.measures) += 1;

  // Set the resolved resolution in the node's layout.
  const Direction direction = node->resolveDirection(ownerDirection);
  node->setLayoutDirection(direction);

  const FlexDirection flexRowDirection =
      resolveDirection(FlexDirection::Row, direction);
  const FlexDirection flexColumnDirection =
      resolveDirection(FlexDirection::Column, direction);

  const auto startEdge =
      direction == Direction::LTR ? PhysicalEdge::Left : PhysicalEdge::Right;
  const auto endEdge =
      direction == Direction::LTR ? PhysicalEdge::Right : PhysicalEdge::Left;

  const float marginRowLeading = node->style().computeInlineStartMargin(
      flexRowDirection, direction, ownerWidth);
  node->setLayoutMargin(marginRowLeading, startEdge);
  const float marginRowTrailing = node->style().computeInlineEndMargin(
      flexRowDirection, direction, ownerWidth);
  node->setLayoutMargin(marginRowTrailing, endEdge);
  const float marginColumnLeading = node->style().computeInlineStartMargin(
      flexColumnDirection, direction, ownerWidth);
  node->setLayoutMargin(marginColumnLeading, PhysicalEdge::Top);
  const float marginColumnTrailing = node->style().computeInlineEndMargin(
      flexColumnDirection, direction, ownerWidth);
  node->setLayoutMargin(marginColumnTrailing, PhysicalEdge::Bottom);

  const float marginAxisRow = marginRowLeading + marginRowTrailing;
  const float marginAxisColumn = marginColumnLeading + marginColumnTrailing;

  node->setLayoutBorder(
      node->style().computeInlineStartBorder(flexRowDirection, direction),
      startEdge);
  node->setLayoutBorder(
      node->style().computeInlineEndBorder(flexRowDirection, direction),
      endEdge);
  node->setLayoutBorder(
      node->style().computeInlineStartBorder(flexColumnDirection, direction),
      PhysicalEdge::Top);
  node->setLayoutBorder(
      node->style().computeInlineEndBorder(flexColumnDirection, direction),
      PhysicalEdge::Bottom);

  node->setLayoutPadding(
      node->style().computeInlineStartPadding(
          flexRowDirection, direction, ownerWidth),
      startEdge);
  node->setLayoutPadding(
      node->style().computeInlineEndPadding(
          flexRowDirection, direction, ownerWidth),
      endEdge);
  node->setLayoutPadding(
      node->style().computeInlineStartPadding(
          flexColumnDirection, direction, ownerWidth),
      PhysicalEdge::Top);
  node->setLayoutPadding(
      node->style().computeInlineEndPadding(
          flexColumnDirection, direction, ownerWidth),
      PhysicalEdge::Bottom);

  if (node->hasMeasureFunc()) {
    measureNodeWithMeasureFunc(
        node,
        direction,
        availableWidth - marginAxisRow,
        availableHeight - marginAxisColumn,
        widthSizingMode,
        heightSizingMode,
        ownerWidth,
        ownerHeight,
        layoutMarkerData,
        reason);

    // Clean and update all display: contents nodes with a direct path to the
    // current node as they will not be traversed
    cleanupContentsNodesRecursively(node);
    return;
  }

  const auto childCount = node->getLayoutChildCount();
  if (childCount == 0) {
    measureNodeWithoutChildren(
        node,
        direction,
        availableWidth - marginAxisRow,
        availableHeight - marginAxisColumn,
        widthSizingMode,
        heightSizingMode,
        ownerWidth,
        ownerHeight);

    // Clean and update all display: contents nodes with a direct path to the
    // current node as they will not be traversed
    cleanupContentsNodesRecursively(node);
    return;
  }

  // If we're not being asked to perform a full layout we can skip the algorithm
  // if we already know the size
  if (!performLayout &&
      measureNodeWithFixedSize(
          node,
          direction,
          availableWidth - marginAxisRow,
          availableHeight - marginAxisColumn,
          widthSizingMode,
          heightSizingMode,
          ownerWidth,
          ownerHeight)) {
    // Clean and update all display: contents nodes with a direct path to the
    // current node as they will not be traversed
    cleanupContentsNodesRecursively(node);
    return;
  }

  // At this point we know we're going to perform work. Ensure that each child
  // has a mutable copy.
  node->cloneChildrenIfNeeded();
  // Reset layout flags, as they could have changed.
  node->setLayoutHadOverflow(false);

  // Clean and update all display: contents nodes with a direct path to the
  // current node as they will not be traversed
  cleanupContentsNodesRecursively(node);

  // next-native: a box sized by its content (a FitContent width, or a MaxContent one being laid out) whose in-flow
  // children have percentage widths (width, min-/max-width, a row's flex-basis): CSS resolves those as auto for the
  // box's own size (a cyclic percentage, CSS Sizing 3 §5.2.1) and then against the width that gives. Yoga resolved
  // them against the available width (a `w-1/2` item made a content-sized row half as wide again) or, with none, as
  // auto for good (a float's `w-1/2` child as wide as the float). It is measured at max-content first and laid out at
  // fit-content (CSS Sizing 3 §5.1: min(max-content, max(min-content, available))) as a definite width: the max-content
  // when it fits, else the available width, or the old path's width when the content overflows that (min-content wider).
  static thread_local const yoga::Node* nnOldPath = nullptr;
  if (node != nnOldPath &&
      (widthSizingMode == SizingMode::FitContent ||
       (widthSizingMode == SizingMode::MaxContent && performLayout)) &&
      nnPercentWidthChildren(node, isRow(resolveDirection(node->style().flexDirection(), direction)))) {
    calculateLayoutInternal(
        node, YGUndefined, availableHeight, ownerDirection, SizingMode::MaxContent, heightSizingMode, ownerWidth,
        ownerHeight, false, LayoutPassReason::kMeasureChild, layoutMarkerData, depth, generationCount);
    float width = node->getLayout().measuredDimension(Dimension::Width) + marginAxisRow;
    if (widthSizingMode == SizingMode::FitContent && width > availableWidth + 0.01f) {
      const yoga::Node* const outer = nnOldPath;
      nnOldPath = node;
      calculateLayoutImpl(
          node, availableWidth, availableHeight, ownerDirection, SizingMode::FitContent, heightSizingMode, ownerWidth,
          ownerHeight, false, layoutMarkerData, depth, generationCount, reason);
      nnOldPath = outer;
      width = yoga::maxOrDefined(node->getLayout().measuredDimension(Dimension::Width) + marginAxisRow, availableWidth);
    }
    calculateLayoutImpl(
        node, width, availableHeight, ownerDirection, SizingMode::StretchFit, heightSizingMode, ownerWidth,
        ownerHeight, performLayout, layoutMarkerData, depth, generationCount, reason);
    return;
  }

  // STEP 1: CALCULATE VALUES FOR REMAINDER OF ALGORITHM
  const FlexDirection mainAxis =
      resolveDirection(node->style().flexDirection(), direction);
  const FlexDirection crossAxis = resolveCrossDirection(mainAxis, direction);
  const bool isMainAxisRow = isRow(mainAxis);
  const bool isNodeFlexWrap = node->style().flexWrap() != Wrap::NoWrap;

  const float mainAxisOwnerSize = isMainAxisRow ? ownerWidth : ownerHeight;
  const float crossAxisOwnerSize = isMainAxisRow ? ownerHeight : ownerWidth;

  const float paddingAndBorderAxisMain =
      paddingAndBorderForAxis(node, mainAxis, direction, ownerWidth);
  const float paddingAndBorderAxisCross =
      paddingAndBorderForAxis(node, crossAxis, direction, ownerWidth);
  const float leadingPaddingAndBorderCross =
      node->style().computeFlexStartPaddingAndBorder(
          crossAxis, direction, ownerWidth);

  SizingMode sizingModeMainDim =
      isMainAxisRow ? widthSizingMode : heightSizingMode;
  SizingMode sizingModeCrossDim =
      isMainAxisRow ? heightSizingMode : widthSizingMode;

  const float paddingAndBorderAxisRow =
      isMainAxisRow ? paddingAndBorderAxisMain : paddingAndBorderAxisCross;
  const float paddingAndBorderAxisColumn =
      isMainAxisRow ? paddingAndBorderAxisCross : paddingAndBorderAxisMain;

  // STEP 2: DETERMINE AVAILABLE SIZE IN MAIN AND CROSS DIRECTIONS

  float availableInnerWidth = calculateAvailableInnerDimension(
      node,
      direction,
      Dimension::Width,
      availableWidth - marginAxisRow,
      paddingAndBorderAxisRow,
      ownerWidth,
      ownerWidth);
  float availableInnerHeight = calculateAvailableInnerDimension(
      node,
      direction,
      Dimension::Height,
      availableHeight - marginAxisColumn,
      paddingAndBorderAxisColumn,
      ownerHeight,
      ownerWidth);

  float availableInnerMainDim =
      isMainAxisRow ? availableInnerWidth : availableInnerHeight;
  const float availableInnerCrossDim =
      isMainAxisRow ? availableInnerHeight : availableInnerWidth;

  // STEP 3: DETERMINE FLEX BASIS FOR EACH ITEM

  // Computed basis + margins + gap
  float totalMainDim = 0;
  totalMainDim += computeFlexBasisForChildren(
      node,
      availableInnerWidth,
      availableInnerHeight,
      widthSizingMode,
      heightSizingMode,
      direction,
      mainAxis,
      performLayout,
      layoutMarkerData,
      depth,
      generationCount);

  if (childCount > 1) {
    totalMainDim +=
        node->style().computeGapForAxis(mainAxis, availableInnerMainDim) *
        static_cast<float>(childCount - 1);
  }

  const bool mainAxisOverflows =
      (sizingModeMainDim != SizingMode::MaxContent) &&
      totalMainDim > availableInnerMainDim;

  if (isNodeFlexWrap && mainAxisOverflows &&
      sizingModeMainDim == SizingMode::FitContent) {
    sizingModeMainDim = SizingMode::StretchFit;
  }
  // next-native (wpt-flexgrid-6): the items' percentage min-/max-sizes on the main axis resolve against this
  // container's inner main size when it is definite (CSS: the flex container is their containing block; an
  // indefinite size leaves them unresolved), not against the container's own owner (Yoga passed mainAxisOwnerSize:
  // `min-height: 50%` in a 200 px column was 50 % of the grandparent) nor the content size step 5 may assign
  const float itemsMainPercentBasis =
      sizingModeMainDim == SizingMode::StretchFit ? availableInnerMainDim
                                                  : YGUndefined;

  // STEP 4: COLLECT FLEX ITEMS INTO FLEX LINES

  // Iterator representing the beginning of the current line
  Node::LayoutableChildren::Iterator startOfLineIterator =
      node->getLayoutChildren().begin();

  // Number of lines.
  size_t lineCount = 0;

  // Accumulated cross dimensions of all lines so far.
  float totalLineCrossDim = 0;

  const float crossAxisGap =
      node->style().computeGapForAxis(crossAxis, availableInnerCrossDim);

  // Max main dimension of all the lines.
  float maxLineMainDim = 0;
  for (; startOfLineIterator != node->getLayoutChildren().end(); lineCount++) {
    auto flexLine = calculateFlexLine(
        node,
        ownerDirection,
        availableInnerWidth,
        itemsMainPercentBasis,
        availableInnerWidth,
        availableInnerMainDim,
        startOfLineIterator,
        lineCount);

    // next-native (layout-leftovers): a content-sized row whose bases do not fit the space shrinks into it (STEP 5;
    // not a column: an auto height is its content's, whatever height is available)
    const bool nnFitShrink = isMainAxisRow && sizingModeMainDim == SizingMode::FitContent &&
        yoga::isDefined(availableInnerMainDim) &&
        flexLine.sizeConsumed > availableInnerMainDim + 0.01f;

    // If we don't need to measure the cross axis, we can skip the entire flex
    // step. (next-native: not where the line shrinks: its main size is then its items' shrunk sizes)
    const bool canSkipFlex = !performLayout &&
        sizingModeCrossDim == SizingMode::StretchFit && !nnFitShrink;

    // STEP 5: RESOLVING FLEXIBLE LENGTHS ON MAIN AXIS
    // Calculate the remaining available space that needs to be allocated. If
    // the main dimension size isn't known, it is computed based on the line
    // length, so there's no more space left to distribute.

    bool sizeBasedOnContent = false;
    // If we don't measure with exact main dimension we want to ensure we don't
    // violate min and max
    if (sizingModeMainDim != SizingMode::StretchFit) {
      const auto& style = node->style();
      const float minInnerWidth =
          style
              .resolvedMinDimension(
                  direction, Dimension::Width, ownerWidth, ownerWidth)
              .unwrap() -
          paddingAndBorderAxisRow;
      const float maxInnerWidth =
          style
              .resolvedMaxDimension(
                  direction, Dimension::Width, ownerWidth, ownerWidth)
              .unwrap() -
          paddingAndBorderAxisRow;
      const float minInnerHeight =
          style
              .resolvedMinDimension(
                  direction, Dimension::Height, ownerHeight, ownerWidth)
              .unwrap() -
          paddingAndBorderAxisColumn;
      const float maxInnerHeight =
          style
              .resolvedMaxDimension(
                  direction, Dimension::Height, ownerHeight, ownerWidth)
              .unwrap() -
          paddingAndBorderAxisColumn;

      const float minInnerMainDim =
          isMainAxisRow ? minInnerWidth : minInnerHeight;
      const float maxInnerMainDim =
          isMainAxisRow ? maxInnerWidth : maxInnerHeight;

      if (yoga::isDefined(minInnerMainDim) &&
          flexLine.sizeConsumed < minInnerMainDim) {
        availableInnerMainDim = minInnerMainDim;
      } else if (
          yoga::isDefined(maxInnerMainDim) &&
          flexLine.sizeConsumed > maxInnerMainDim) {
        availableInnerMainDim = maxInnerMainDim;
      } else if (nnFitShrink) {
        // next-native (layout-leftovers): a content-sized (fit-content) line whose items' bases do not fit is as wide
        // as the space, and its items shrink into it (Flexbox §9.2-9.7 with the container's main size
        // min(max-content, max(min-content, available)), CSS Sizing 3 §5.1; items stop at their automatic minimums, so
        // a line of min-content wider than the space stays that wide). Yoga took the bases' sum as the size.
      } else {
        bool useLegacyStretchBehaviour =
            node->hasErrata(Errata::StretchFlexBasis);

        if (!useLegacyStretchBehaviour &&
            ((yoga::isDefined(flexLine.layout.totalFlexGrowFactors) &&
              flexLine.layout.totalFlexGrowFactors == 0) ||
             (yoga::isDefined(node->resolveFlexGrow()) &&
              node->resolveFlexGrow() == 0))) {
          // If we don't have any children to flex or we can't flex the node
          // itself, space we've used is all space we need. Root node also
          // should be shrunk to minimum
          availableInnerMainDim = flexLine.sizeConsumed;
        }

        sizeBasedOnContent = !useLegacyStretchBehaviour;
      }
    }

    if (!sizeBasedOnContent && yoga::isDefined(availableInnerMainDim)) {
      flexLine.layout.remainingFreeSpace =
          availableInnerMainDim - flexLine.sizeConsumed;
    } else if (flexLine.sizeConsumed < 0) {
      // availableInnerMainDim is indefinite which means the node is being sized
      // based on its content. sizeConsumed is negative which means
      // the node will allocate 0 points for its content. Consequently,
      // remainingFreeSpace is 0 - sizeConsumed.
      flexLine.layout.remainingFreeSpace = -flexLine.sizeConsumed;
    }

    if (!canSkipFlex) {
      resolveFlexibleLength(
          node,
          flexLine,
          mainAxis,
          crossAxis,
          direction,
          availableInnerWidth,
          itemsMainPercentBasis,
          availableInnerMainDim,
          availableInnerCrossDim,
          availableInnerWidth,
          availableInnerHeight,
          mainAxisOverflows,
          sizingModeCrossDim,
          performLayout,
          layoutMarkerData,
          depth,
          generationCount);
    }

    // next-native (layout-leftovers fix): a content-sized line whose items stop shrinking short of the space (flex-shrink
    // 0, or at their minimums) is as wide as they are (fit-content = max(min-content, ...)): no negative free space for
    // justify-content to move them by, and the container is not measured narrower than them.
    if (nnFitShrink && flexLine.layout.remainingFreeSpace < 0) {
      flexLine.layout.remainingFreeSpace = 0;
    }
    node->setLayoutHadOverflow(
        node->getLayout().hadOverflow() ||
        (flexLine.layout.remainingFreeSpace < 0));

    // STEP 6: MAIN-AXIS JUSTIFICATION & CROSS-AXIS SIZE DETERMINATION

    // At this point, all the children have their dimensions set in the main
    // axis. Their dimensions are also set in the cross axis with the exception
    // of items that are aligned "stretch". We need to compute these stretch
    // values and set the final positions.

    justifyMainAxis(
        node,
        flexLine,
        mainAxis,
        crossAxis,
        direction,
        sizingModeMainDim,
        sizingModeCrossDim,
        mainAxisOwnerSize,
        ownerWidth,
        availableInnerMainDim,
        availableInnerCrossDim,
        availableInnerWidth,
        performLayout,
        canSkipFlex);

    float containerCrossAxis = availableInnerCrossDim;
    if (sizingModeCrossDim == SizingMode::MaxContent ||
        sizingModeCrossDim == SizingMode::FitContent) {
      // Compute the cross axis from the max cross dimension of the children.
      containerCrossAxis =
          boundAxis(
              node,
              crossAxis,
              direction,
              flexLine.layout.crossDim + paddingAndBorderAxisCross,
              crossAxisOwnerSize,
              ownerWidth) -
          paddingAndBorderAxisCross;
    }

    // If there's no flex wrap, the cross dimension is defined by the container.
    if (!isNodeFlexWrap && sizingModeCrossDim == SizingMode::StretchFit) {
      flexLine.layout.crossDim = availableInnerCrossDim;
    }

    // As-per https://www.w3.org/TR/css-flexbox-1/#cross-sizing, the
    // cross-size of the line within a single-line container should be bound to
    // min/max constraints before alignment within the line. In a multi-line
    // container, affecting alignment between the lines.
    if (!isNodeFlexWrap) {
      flexLine.layout.crossDim =
          boundAxis(
              node,
              crossAxis,
              direction,
              flexLine.layout.crossDim + paddingAndBorderAxisCross,
              crossAxisOwnerSize,
              ownerWidth) -
          paddingAndBorderAxisCross;
    }

    // STEP 7: CROSS-AXIS ALIGNMENT
    // We can skip child alignment if we're just measuring the container.
    if (performLayout) {
      float columnBaselineAscent = 0; // (isColumnBaselineItem)
      // next-native (wpt-ext2-baselines): a single line's baseline-sharing
      // group (participatesInBaseline) sits at the line's start, its items'
      // baselines on the group's largest ascent (Flexbox §8.3, §9.6 step 14);
      // the line stays the container's inner cross size (§9.4 step 15): Yoga
      // laid any baseline row out as multi-line (STEP 8), a line only as tall
      // as its items, so `align-items: center` items of a 6em row sat at its
      // top beside an `align-self: baseline` one
      float rowBaselineAscent = 0;
      const bool singleLineBaseline =
          !isNodeFlexWrap && isBaselineLayout(node);
      for (auto child : flexLine.itemsInFlow) {
        if (isColumnBaselineItem(node, child)) {
          columnBaselineAscent = yoga::maxOrDefined(
              columnBaselineAscent,
              columnBaselineExtent(node, child, direction).first);
        }
        if (singleLineBaseline &&
            participatesInBaseline(node, child, direction)) {
          rowBaselineAscent = yoga::maxOrDefined(
              rowBaselineAscent,
              calculateBaseline(child) +
                  child->style().computeFlexStartMargin(
                      crossAxis, direction, availableInnerWidth));
        }
      }
      for (auto child : flexLine.itemsInFlow) {
        float leadingCrossDim = leadingPaddingAndBorderCross;

        // For a relative children, we're either using alignItems (owner) or
        // alignSelf (child) in order to determine the position in the cross
        // axis
        const Align alignItem = resolveChildAlignment(node, child);

        // If the child uses align stretch, we need to lay it out one more
        // time, this time forcing the cross-axis size to be the computed
        // cross size for the current line.
        if (alignItem == Align::Stretch &&
            !child->style().flexStartMarginIsAuto(crossAxis, direction) &&
            !child->style().flexEndMarginIsAuto(crossAxis, direction)) {
          // If the child defines a definite size for its cross axis, there's
          // no need to stretch.
          if (!child->hasDefiniteLength(
                  dimension(crossAxis), availableInnerCrossDim)) {
            float childMainSize =
                child->getLayout().measuredDimension(dimension(mainAxis));
            const auto& childStyle = child->style();
            float childCrossSize = childStyle.aspectRatio().isDefined()
                ? child->style().computeMarginForAxis(
                      crossAxis, availableInnerWidth) +
                    (isMainAxisRow
                         ? childMainSize / childStyle.aspectRatio().unwrap()
                         : childMainSize * childStyle.aspectRatio().unwrap())
                : flexLine.layout.crossDim;

            childMainSize += child->style().computeMarginForAxis(
                mainAxis, availableInnerWidth);

            SizingMode childMainSizingMode = SizingMode::StretchFit;
            SizingMode childCrossSizingMode = SizingMode::StretchFit;
            constrainMaxSizeForMode(
                child,
                direction,
                mainAxis,
                availableInnerMainDim,
                availableInnerWidth,
                &childMainSizingMode,
                &childMainSize);
            constrainMaxSizeForMode(
                child,
                direction,
                crossAxis,
                availableInnerCrossDim,
                availableInnerWidth,
                &childCrossSizingMode,
                &childCrossSize);

            const float childWidth =
                isMainAxisRow ? childMainSize : childCrossSize;
            const float childHeight =
                !isMainAxisRow ? childMainSize : childCrossSize;

            auto alignContent = node->style().alignContent();
            auto crossAxisDoesNotGrow =
                alignContent != Align::Stretch && isNodeFlexWrap;
            const SizingMode childWidthSizingMode =
                yoga::isUndefined(childWidth) ||
                    (!isMainAxisRow && crossAxisDoesNotGrow)
                ? SizingMode::MaxContent
                : SizingMode::StretchFit;
            const SizingMode childHeightSizingMode =
                yoga::isUndefined(childHeight) ||
                    (isMainAxisRow && crossAxisDoesNotGrow)
                ? SizingMode::MaxContent
                : SizingMode::StretchFit;

            calculateLayoutInternal(
                child,
                childWidth,
                childHeight,
                direction,
                childWidthSizingMode,
                childHeightSizingMode,
                availableInnerWidth,
                availableInnerHeight,
                true,
                LayoutPassReason::kStretch,
                layoutMarkerData,
                depth,
                generationCount);
          }
        } else {
          const float remainingCrossDim = containerCrossAxis -
              child->dimensionWithMargin(crossAxis, availableInnerWidth);

          if (child->style().flexStartMarginIsAuto(crossAxis, direction) &&
              child->style().flexEndMarginIsAuto(crossAxis, direction)) {
            leadingCrossDim += yoga::maxOrDefined(0.0f, remainingCrossDim / 2);
          } else if (child->style().flexEndMarginIsAuto(crossAxis, direction)) {
            // No-Op
          } else if (child->style().flexStartMarginIsAuto(
                         crossAxis, direction)) {
            leadingCrossDim += yoga::maxOrDefined(0.0f, remainingCrossDim);
          } else if (alignItem == Align::FlexStart) {
            if (isColumnBaselineItem(node, child)) {
              leadingCrossDim += columnBaselineAscent -
                  columnBaselineExtent(node, child, direction).first;
            }
          } else if (alignItem == Align::Baseline && singleLineBaseline) {
            leadingCrossDim += rowBaselineAscent -
                (calculateBaseline(child) +
                 child->style().computeFlexStartMargin(
                     crossAxis, direction, availableInnerWidth));
          } else if (remainingCrossDim < 0 && safeInLine(node, child)) {
            // next-native (tw-safe-alignment): a `safe` center / end item
            // taller than its line (a single line: a wrapped line is as tall as
            // its items) sits at its start
          } else if (alignItem == Align::Center) {
            leadingCrossDim += remainingCrossDim / 2;
          } else {
            leadingCrossDim += remainingCrossDim;
          }
        }
        // And we apply the position
        child->setLayoutPosition(
            child->getLayout().position(flexStartEdge(crossAxis)) +
                totalLineCrossDim + leadingCrossDim,
            flexStartEdge(crossAxis));
      }
    }

    const float appliedCrossGap = lineCount != 0 ? crossAxisGap : 0.0f;
    totalLineCrossDim += flexLine.layout.crossDim + appliedCrossGap;
    maxLineMainDim =
        yoga::maxOrDefined(maxLineMainDim, flexLine.layout.mainDim);
  }

  // STEP 8: MULTI-LINE CONTENT ALIGNMENT
  // currentLead stores the size of the cross dim
  // (a single line's baseline group: STEP 7)
  if (performLayout && isNodeFlexWrap) {
    float leadPerLine = 0;
    float currentLead = leadingPaddingAndBorderCross;
    float extraSpacePerLine = 0;

    const float unclampedCrossDim = sizingModeCrossDim == SizingMode::StretchFit
        ? availableInnerCrossDim + paddingAndBorderAxisCross
        : node->hasDefiniteLength(dimension(crossAxis), crossAxisOwnerSize)
        ? node->getResolvedDimension(
                  direction,
                  dimension(crossAxis),
                  crossAxisOwnerSize,
                  ownerWidth)
              .unwrap()
        : totalLineCrossDim + paddingAndBorderAxisCross;

    const float innerCrossDim = boundAxis(
                                    node,
                                    crossAxis,
                                    direction,
                                    unclampedCrossDim,
                                    ownerHeight,
                                    ownerWidth) -
        paddingAndBorderAxisCross;

    const float remainingAlignContentDim = innerCrossDim - totalLineCrossDim;

    // next-native (tw-safe-alignment): `safe` align-content of overflowing
    // lines is `start` (flex-end before wrap-reverse's flip)
    const auto alignContent = remainingAlignContentDim >= 0
        ? node->style().alignContent()
        : (node->safeAlignment() & YGSafeAlignContent) == 0
        ? fallbackAlignment(node->style().alignContent())
        : node->style().flexWrap() == Wrap::WrapReverse
        ? Align::FlexEnd
        : Align::FlexStart;

    switch (alignContent) {
      case Align::FlexEnd:
        currentLead += remainingAlignContentDim;
        break;
      case Align::Center:
        currentLead += remainingAlignContentDim / 2;
        break;
      case Align::Stretch:
        extraSpacePerLine =
            remainingAlignContentDim / static_cast<float>(lineCount);
        break;
      case Align::SpaceAround:
        currentLead +=
            remainingAlignContentDim / (2 * static_cast<float>(lineCount));
        leadPerLine = remainingAlignContentDim / static_cast<float>(lineCount);
        break;
      case Align::SpaceEvenly:
        currentLead +=
            remainingAlignContentDim / static_cast<float>(lineCount + 1);
        leadPerLine =
            remainingAlignContentDim / static_cast<float>(lineCount + 1);
        break;
      case Align::SpaceBetween:
        if (lineCount > 1) {
          leadPerLine =
              remainingAlignContentDim / static_cast<float>(lineCount - 1);
        }
        break;
      case Align::Auto:
      case Align::FlexStart:
      case Align::Baseline:
        break;
    }
    Node::LayoutableChildren::Iterator endIterator =
        node->getLayoutChildren().begin();
    for (size_t i = 0; i < lineCount; i++) {
      const Node::LayoutableChildren::Iterator startIterator = endIterator;
      auto iterator = startIterator;

      // compute the line's height and find the endIndex
      float lineHeight = 0;
      float maxAscentForCurrentLine = 0;
      float maxDescentForCurrentLine = 0;
      bool hasBaselineItem = false; // (justifyMainAxis)
      float columnBaselineAscent = 0, columnBaselineDescent = 0;
      for (; iterator != node->getLayoutChildren().end(); iterator++) {
        const auto child = *iterator;
        if (child->style().display() == Display::None) {
          continue;
        }
        if (child->style().positionType() != PositionType::Absolute) {
          if (child->getLineIndex() != i) {
            break;
          }
          if (child->isLayoutDimensionDefined(crossAxis)) {
            lineHeight = yoga::maxOrDefined(
                lineHeight,
                child->getLayout().measuredDimension(dimension(crossAxis)) +
                    child->style().computeMarginForAxis(
                        crossAxis, availableInnerWidth));
          }
          if (participatesInBaseline(node, child, direction)) {
            const float ascent = calculateBaseline(child) +
                child->style().computeFlexStartMargin(
                    FlexDirection::Column, direction, availableInnerWidth);
            const float descent =
                child->getLayout().measuredDimension(Dimension::Height) +
                child->style().computeMarginForAxis(
                    FlexDirection::Column, availableInnerWidth) -
                ascent;
            maxAscentForCurrentLine = hasBaselineItem
                ? yoga::maxOrDefined(maxAscentForCurrentLine, ascent)
                : ascent;
            maxDescentForCurrentLine = hasBaselineItem
                ? yoga::maxOrDefined(maxDescentForCurrentLine, descent)
                : descent;
            hasBaselineItem = true;
            lineHeight = yoga::maxOrDefined(
                lineHeight, maxAscentForCurrentLine + maxDescentForCurrentLine);
          }
          if (isColumnBaselineItem(node, child)) {
            const auto [ascent, descent] =
                columnBaselineExtent(node, child, direction);
            columnBaselineAscent =
                yoga::maxOrDefined(columnBaselineAscent, ascent);
            columnBaselineDescent =
                yoga::maxOrDefined(columnBaselineDescent, descent);
            lineHeight = yoga::maxOrDefined(
                lineHeight, columnBaselineAscent + columnBaselineDescent);
          }
        }
      }
      endIterator = iterator;
      currentLead += i != 0 ? crossAxisGap : 0;
      lineHeight += extraSpacePerLine;

      for (iterator = startIterator; iterator != endIterator; iterator++) {
        const auto child = *iterator;
        if (child->style().display() == Display::None) {
          continue;
        }
        if (child->style().positionType() != PositionType::Absolute) {
          // next-native (wpt-flexgrid-7 fix): each item's relative offset
          // (CSS Position 3 §3.1) moves it from where the line puts it, in
          // every alignment (Yoga dropped it but for flex-start's start inset;
          // a plain `flex-wrap: wrap` row's `top: 5px` item stayed at 0). The
          // cross axis's flex-start edge measures it (in RTL a column's is
          // the right edge, as Node::setPosition).
          const float rel = child->relativePosition(
              crossAxis,
              direction,
              isRow(crossAxis) ? availableInnerWidth : availableInnerHeight);
          switch (resolveChildAlignment(node, child)) {
            case Align::FlexStart: {
              child->setLayoutPosition(
                  currentLead +
                      child->style().computeFlexStartMargin(
                          crossAxis, direction, availableInnerWidth) +
                      rel +
                      (isColumnBaselineItem(node, child)
                           ? columnBaselineAscent -
                               columnBaselineExtent(node, child, direction)
                                   .first
                           : 0.0f),
                  flexStartEdge(crossAxis));
              break;
            }
            case Align::FlexEnd: {
              child->setLayoutPosition(
                  currentLead + lineHeight -
                      child->style().computeFlexEndMargin(
                          crossAxis, direction, availableInnerWidth) -
                      child->getLayout().measuredDimension(
                          dimension(crossAxis)) +
                      rel,
                  flexStartEdge(crossAxis));
              break;
            }
            case Align::Center: {
              // (the margin box is centred in the line, Flexbox §8.3)
              const float childHeight =
                  child->getLayout().measuredDimension(dimension(crossAxis)) +
                  child->style().computeMarginForAxis(
                      crossAxis, availableInnerWidth);

              child->setLayoutPosition(
                  currentLead + (lineHeight - childHeight) / 2 +
                      child->style().computeFlexStartMargin(
                          crossAxis, direction, availableInnerWidth) +
                      rel,
                  flexStartEdge(crossAxis));
              break;
            }
            case Align::Stretch: {
              child->setLayoutPosition(
                  currentLead +
                      child->style().computeFlexStartMargin(
                          crossAxis, direction, availableInnerWidth) +
                      rel,
                  flexStartEdge(crossAxis));

              // Remeasure child with the line height as it as been only
              // measured with the owners height yet.
              if (!child->hasDefiniteLength(
                      dimension(crossAxis), availableInnerCrossDim)) {
                const float childWidth = isMainAxisRow
                    ? (child->getLayout().measuredDimension(Dimension::Width) +
                       child->style().computeMarginForAxis(
                           mainAxis, availableInnerWidth))
                    : leadPerLine + lineHeight;

                // next-native (wpt-flexgrid-7 fix): a column's item keeps its
                // height plus its vertical (main-axis) margins; Yoga added the
                // horizontal ones (a `margin-left: 4px` item grew 4 px taller)
                const float childHeight = !isMainAxisRow
                    ? (child->getLayout().measuredDimension(Dimension::Height) +
                       child->style().computeMarginForAxis(
                           mainAxis, availableInnerWidth))
                    : leadPerLine + lineHeight;

                if (!(yoga::inexactEquals(
                          childWidth,
                          child->getLayout().measuredDimension(
                              Dimension::Width)) &&
                      yoga::inexactEquals(
                          childHeight,
                          child->getLayout().measuredDimension(
                              Dimension::Height)))) {
                  calculateLayoutInternal(
                      child,
                      childWidth,
                      childHeight,
                      direction,
                      SizingMode::StretchFit,
                      SizingMode::StretchFit,
                      availableInnerWidth,
                      availableInnerHeight,
                      true,
                      LayoutPassReason::kMultilineStretch,
                      layoutMarkerData,
                      depth,
                      generationCount);
                }
              }
              break;
            }
            case Align::Baseline: {
              // next-native (wpt-ext2-baselines): cross-axis auto margins
              // take the line's free space instead (Flexbox §8.1)
              const auto& st = child->style();
              const bool autoStart =
                  st.flexStartMarginIsAuto(crossAxis, direction);
              const bool autoEnd = st.flexEndMarginIsAuto(crossAxis, direction);
              if (autoStart || autoEnd) {
                const float free = yoga::maxOrDefined(
                    0.0f,
                    lineHeight -
                        child->dimensionWithMargin(
                            crossAxis, availableInnerWidth));
                child->setLayoutPosition(
                    currentLead +
                        st.computeFlexStartMargin(
                            crossAxis, direction, availableInnerWidth) +
                        (autoStart ? (autoEnd ? free / 2 : free) : 0.0f) + rel,
                    flexStartEdge(crossAxis));
                break;
              }
              child->setLayoutPosition(
                  currentLead + maxAscentForCurrentLine -
                      calculateBaseline(child) + rel,
                  PhysicalEdge::Top);

              break;
            }
            case Align::Auto:
            case Align::SpaceBetween:
            case Align::SpaceAround:
            case Align::SpaceEvenly:
              break;
          }
        }
      }

      currentLead = currentLead + leadPerLine + lineHeight;
    }
  }

  // STEP 9: COMPUTING FINAL DIMENSIONS

  node->setLayoutMeasuredDimension(
      boundAxis(
          node,
          FlexDirection::Row,
          direction,
          availableWidth - marginAxisRow,
          ownerWidth,
          ownerWidth),
      Dimension::Width);

  node->setLayoutMeasuredDimension(
      boundAxis(
          node,
          FlexDirection::Column,
          direction,
          availableHeight - marginAxisColumn,
          ownerHeight,
          ownerWidth),
      Dimension::Height);

  // If the user didn't specify a width or height for the node, set the
  // dimensions based on the children.
  if (sizingModeMainDim == SizingMode::MaxContent ||
      (node->style().overflow() != Overflow::Scroll &&
       sizingModeMainDim == SizingMode::FitContent)) {
    // Clamp the size to the min/max size, if specified, and make sure it
    // doesn't go below the padding and border amount.
    node->setLayoutMeasuredDimension(
        boundAxis(
            node,
            mainAxis,
            direction,
            maxLineMainDim,
            mainAxisOwnerSize,
            ownerWidth),
        dimension(mainAxis));

  } else if (
      sizingModeMainDim == SizingMode::FitContent &&
      node->style().overflow() == Overflow::Scroll) {
    node->setLayoutMeasuredDimension(
        yoga::maxOrDefined(
            yoga::minOrDefined(
                availableInnerMainDim + paddingAndBorderAxisMain,
                boundAxisWithinMinAndMax(
                    node,
                    direction,
                    mainAxis,
                    FloatOptional{maxLineMainDim},
                    mainAxisOwnerSize,
                    ownerWidth)
                    .unwrap()),
            paddingAndBorderAxisMain),
        dimension(mainAxis));
  }

  if (sizingModeCrossDim == SizingMode::MaxContent ||
      (node->style().overflow() != Overflow::Scroll &&
       sizingModeCrossDim == SizingMode::FitContent)) {
    // Clamp the size to the min/max size, if specified, and make sure it
    // doesn't go below the padding and border amount.
    node->setLayoutMeasuredDimension(
        boundAxis(
            node,
            crossAxis,
            direction,
            totalLineCrossDim + paddingAndBorderAxisCross,
            crossAxisOwnerSize,
            ownerWidth),
        dimension(crossAxis));

  } else if (
      sizingModeCrossDim == SizingMode::FitContent &&
      node->style().overflow() == Overflow::Scroll) {
    node->setLayoutMeasuredDimension(
        yoga::maxOrDefined(
            yoga::minOrDefined(
                availableInnerCrossDim + paddingAndBorderAxisCross,
                boundAxisWithinMinAndMax(
                    node,
                    direction,
                    crossAxis,
                    FloatOptional{
                        totalLineCrossDim + paddingAndBorderAxisCross},
                    crossAxisOwnerSize,
                    ownerWidth)
                    .unwrap()),
            paddingAndBorderAxisCross),
        dimension(crossAxis));
  }

  // As we only wrapped in normal direction yet, we need to reverse the
  // positions on wrap-reverse.
  // next-native: the margin box is mirrored inside the content box (CSS
  // Flexbox §5.2: cross-start and cross-end swap; margins and the container's
  // padding and border stay on their physical sides), not the border box in
  // the border box (an item's `margin-top` ended up below it; WPT
  // multi-line-wrap-reverse-row-reverse).
  if (performLayout && node->style().flexWrap() == Wrap::WrapReverse) {
    const PhysicalEdge start = flexStartEdge(crossAxis);
    const PhysicalEdge end = flexEndEdge(crossAxis);
    const auto& box = node->getLayout();
    const float contentStart = box.border(start) + box.padding(start);
    const float contentEnd = box.measuredDimension(dimension(crossAxis)) -
        box.border(end) - box.padding(end);
    const float crossOwnerSize =
        isRow(crossAxis) ? availableInnerWidth : availableInnerHeight;
    for (auto child : node->getLayoutChildren()) {
      if (child->style().positionType() != PositionType::Absolute) {
        const auto& c = child->getLayout();
        // (a relative offset is not mirrored: it moves the mirrored box; STEP
        // 8 added it from the cross axis's flex-start edge, as here)
        const float rel =
            child->relativePosition(crossAxis, direction, crossOwnerSize);
        child->setLayoutPosition(
            contentStart + contentEnd - (c.position(start) - rel) -
                c.measuredDimension(dimension(crossAxis)) - c.margin(end) +
                c.margin(start) + rel,
            start);
      }
    }
  }

  if (performLayout) {
    // STEP 10: SETTING TRAILING POSITIONS FOR CHILDREN
    const bool needsMainTrailingPos = needsTrailingPosition(mainAxis);
    const bool needsCrossTrailingPos = needsTrailingPosition(crossAxis);

    if (needsMainTrailingPos || needsCrossTrailingPos) {
      for (auto child : node->getLayoutChildren()) {
        // Absolute children will be handled by their containing block since we
        // cannot guarantee that their positions are set when their parents are
        // done with layout.
        if (child->style().display() == Display::None ||
            child->style().positionType() == PositionType::Absolute) {
          continue;
        }
        if (needsMainTrailingPos) {
          setChildTrailingPosition(node, child, mainAxis);
        }

        if (needsCrossTrailingPos) {
          setChildTrailingPosition(node, child, crossAxis);
        }
      }
    }

    // STEP 11: SIZING AND POSITIONING ABSOLUTE CHILDREN
    // Let the containing block layout its absolute descendants.
    if (node->style().positionType() != PositionType::Static ||
        node->alwaysFormsContainingBlock() || depth == 1) {
      // next-native (wpt-wave9): a static document root lays its absolute descendants out against the initial
      // containing block, the viewport's height (CSS 2.1 §10.1; YGNodeSetInitialBlockHeight), its own height after
      const float rootHeight =
          node->getLayout().measuredDimension(Dimension::Height);
      const bool initialBlock = depth == 1 &&
          yoga::isDefined(node->initialBlockHeight()) &&
          node->style().positionType() == PositionType::Static &&
          !node->alwaysFormsContainingBlock();
      if (initialBlock) {
        node->setLayoutMeasuredDimension(
            node->initialBlockHeight() +
                node->getLayout().border(PhysicalEdge::Top) +
                node->getLayout().border(PhysicalEdge::Bottom),
            Dimension::Height);
      }
      layoutAbsoluteDescendants(
          node,
          node,
          isMainAxisRow ? sizingModeMainDim : sizingModeCrossDim,
          direction,
          layoutMarkerData,
          depth,
          generationCount,
          0.0f,
          0.0f,
          availableInnerWidth,
          availableInnerHeight);
      if (initialBlock) {
        node->setLayoutMeasuredDimension(rootHeight, Dimension::Height);
      }
    }
  }
}

//
// This is a wrapper around the calculateLayoutImpl function. It determines
// whether the layout request is redundant and can be skipped.
//
// Parameters:
//  Input parameters are the same as calculateLayoutImpl (see above)
//  Return parameter is true if layout was performed, false if skipped
//
bool calculateLayoutInternal(
    yoga::Node* const node,
    const float availableWidth,
    const float availableHeight,
    const Direction ownerDirection,
    const SizingMode widthSizingMode,
    const SizingMode heightSizingMode,
    const float ownerWidth,
    const float ownerHeight,
    const bool performLayout,
    const LayoutPassReason reason,
    LayoutData& layoutMarkerData,
    uint32_t depth,
    const uint32_t generationCount) {
  LayoutResults* layout = &node->getLayout();

  depth++;

  const bool needToVisitNode =
      (node->isDirty() && layout->generationCount != generationCount) ||
      layout->configVersion != node->getConfig()->getVersion() ||
      layout->lastOwnerDirection != ownerDirection;

  if (needToVisitNode) {
    // Invalidate the cached results.
    layout->nextCachedMeasurementsIndex = 0;
    layout->cachedLayout.availableWidth = -1;
    layout->cachedLayout.availableHeight = -1;
    layout->cachedLayout.widthSizingMode = SizingMode::MaxContent;
    layout->cachedLayout.heightSizingMode = SizingMode::MaxContent;
    layout->cachedLayout.computedWidth = -1;
    layout->cachedLayout.computedHeight = -1;
  }

  CachedMeasurement* cachedResults = nullptr;

  // Determine whether the results are already cached. We maintain a separate
  // cache for layouts and measurements. A layout operation modifies the
  // positions and dimensions for nodes in the subtree. The algorithm assumes
  // that each node gets laid out a maximum of one time per tree layout, but
  // multiple measurements may be required to resolve all of the flex
  // dimensions. We handle nodes with measure functions specially here because
  // they are the most expensive to measure, so it's worth avoiding redundant
  // measurements if at all possible.
  if (node->hasMeasureFunc()) {
    const float marginAxisRow =
        node->style().computeMarginForAxis(FlexDirection::Row, ownerWidth);
    const float marginAxisColumn =
        node->style().computeMarginForAxis(FlexDirection::Column, ownerWidth);

    // First, try to use the layout cache.
    if (canUseCachedMeasurement(
            widthSizingMode,
            availableWidth,
            heightSizingMode,
            availableHeight,
            layout->cachedLayout.widthSizingMode,
            layout->cachedLayout.availableWidth,
            layout->cachedLayout.heightSizingMode,
            layout->cachedLayout.availableHeight,
            layout->cachedLayout.computedWidth,
            layout->cachedLayout.computedHeight,
            marginAxisRow,
            marginAxisColumn,
            node->getConfig())) {
      cachedResults = &layout->cachedLayout;
    } else {
      // Try to use the measurement cache.
      for (size_t i = 0; i < layout->nextCachedMeasurementsIndex; i++) {
        if (canUseCachedMeasurement(
                widthSizingMode,
                availableWidth,
                heightSizingMode,
                availableHeight,
                layout->cachedMeasurements[i].widthSizingMode,
                layout->cachedMeasurements[i].availableWidth,
                layout->cachedMeasurements[i].heightSizingMode,
                layout->cachedMeasurements[i].availableHeight,
                layout->cachedMeasurements[i].computedWidth,
                layout->cachedMeasurements[i].computedHeight,
                marginAxisRow,
                marginAxisColumn,
                node->getConfig())) {
          cachedResults = &layout->cachedMeasurements[i];
          break;
        }
      }
    }
  } else if (performLayout) {
    if (yoga::inexactEquals(
            layout->cachedLayout.availableWidth, availableWidth) &&
        yoga::inexactEquals(
            layout->cachedLayout.availableHeight, availableHeight) &&
        layout->cachedLayout.widthSizingMode == widthSizingMode &&
        layout->cachedLayout.heightSizingMode == heightSizingMode) {
      cachedResults = &layout->cachedLayout;
    }
  } else {
    for (uint32_t i = 0; i < layout->nextCachedMeasurementsIndex; i++) {
      if (yoga::inexactEquals(
              layout->cachedMeasurements[i].availableWidth, availableWidth) &&
          yoga::inexactEquals(
              layout->cachedMeasurements[i].availableHeight, availableHeight) &&
          layout->cachedMeasurements[i].widthSizingMode == widthSizingMode &&
          layout->cachedMeasurements[i].heightSizingMode == heightSizingMode) {
        cachedResults = &layout->cachedMeasurements[i];
        break;
      }
    }
  }

  if (!needToVisitNode && cachedResults != nullptr) {
    layout->setMeasuredDimension(
        Dimension::Width, cachedResults->computedWidth);
    layout->setMeasuredDimension(
        Dimension::Height, cachedResults->computedHeight);

    (performLayout ? layoutMarkerData.cachedLayouts
                   : layoutMarkerData.cachedMeasures) += 1;
  } else {
    calculateLayoutImpl(
        node,
        availableWidth,
        availableHeight,
        ownerDirection,
        widthSizingMode,
        heightSizingMode,
        ownerWidth,
        ownerHeight,
        performLayout,
        layoutMarkerData,
        depth,
        generationCount,
        reason);

    layout->lastOwnerDirection = ownerDirection;
    layout->configVersion = node->getConfig()->getVersion();

    if (cachedResults == nullptr) {
      layoutMarkerData.maxMeasureCache = std::max(
          layoutMarkerData.maxMeasureCache,
          layout->nextCachedMeasurementsIndex + 1u);

      if (layout->nextCachedMeasurementsIndex ==
          LayoutResults::MaxCachedMeasurements) {
        layout->nextCachedMeasurementsIndex = 0;
      }

      CachedMeasurement* newCacheEntry = nullptr;
      if (performLayout) {
        // Use the single layout cache entry.
        newCacheEntry = &layout->cachedLayout;
      } else {
        // Allocate a new measurement cache entry.
        newCacheEntry =
            &layout->cachedMeasurements[layout->nextCachedMeasurementsIndex];
        layout->nextCachedMeasurementsIndex++;
      }

      newCacheEntry->availableWidth = availableWidth;
      newCacheEntry->availableHeight = availableHeight;
      newCacheEntry->widthSizingMode = widthSizingMode;
      newCacheEntry->heightSizingMode = heightSizingMode;
      newCacheEntry->computedWidth =
          layout->measuredDimension(Dimension::Width);
      newCacheEntry->computedHeight =
          layout->measuredDimension(Dimension::Height);
    }
  }

  if (performLayout) {
    node->setLayoutDimension(
        node->getLayout().measuredDimension(Dimension::Width),
        Dimension::Width);
    node->setLayoutDimension(
        node->getLayout().measuredDimension(Dimension::Height),
        Dimension::Height);

    node->setHasNewLayout(true);
    node->setDirty(false);
  }

  layout->generationCount = generationCount;

  LayoutType layoutType;
  if (performLayout) {
    layoutType = !needToVisitNode && cachedResults == &layout->cachedLayout
        ? LayoutType::kCachedLayout
        : LayoutType::kLayout;
  } else {
    layoutType = cachedResults != nullptr ? LayoutType::kCachedMeasure
                                          : LayoutType::kMeasure;
  }
  Event::publish<Event::NodeLayout>(node, {layoutType});

  return (needToVisitNode || cachedResults == nullptr);
}

void calculateLayout(
    yoga::Node* const node,
    const float ownerWidth,
    const float ownerHeight,
    const Direction ownerDirection) {
  Event::publish<Event::LayoutPassStart>(node);
  LayoutData markerData = {};

  // Increment the generation count. This will force the recursive routine to
  // visit all dirty nodes at least once. Subsequent visits will be skipped if
  // the input parameters don't change.
  gCurrentGenerationCount.fetch_add(1, std::memory_order_relaxed);
  node->processDimensions();
  const Direction direction = node->resolveDirection(ownerDirection);
  float width = YGUndefined;
  SizingMode widthSizingMode = SizingMode::MaxContent;
  const auto& style = node->style();
  if (node->hasDefiniteLength(Dimension::Width, ownerWidth)) {
    width =
        (node->getResolvedDimension(
                 direction,
                 dimension(FlexDirection::Row),
                 ownerWidth,
                 ownerWidth)
             .unwrap() +
         node->style().computeMarginForAxis(FlexDirection::Row, ownerWidth));
    widthSizingMode = SizingMode::StretchFit;
  } else if (style
                 .resolvedMaxDimension(
                     direction, Dimension::Width, ownerWidth, ownerWidth)
                 .isDefined()) {
    width = style
                .resolvedMaxDimension(
                    direction, Dimension::Width, ownerWidth, ownerWidth)
                .unwrap();
    widthSizingMode = SizingMode::FitContent;
  } else {
    width = ownerWidth;
    widthSizingMode = yoga::isUndefined(width) ? SizingMode::MaxContent
                                               : SizingMode::StretchFit;
  }

  float height = YGUndefined;
  SizingMode heightSizingMode = SizingMode::MaxContent;
  if (node->hasDefiniteLength(Dimension::Height, ownerHeight)) {
    height =
        (node->getResolvedDimension(
                 direction,
                 dimension(FlexDirection::Column),
                 ownerHeight,
                 ownerWidth)
             .unwrap() +
         node->style().computeMarginForAxis(FlexDirection::Column, ownerWidth));
    heightSizingMode = SizingMode::StretchFit;
  } else if (style
                 .resolvedMaxDimension(
                     direction, Dimension::Height, ownerHeight, ownerWidth)
                 .isDefined()) {
    height = style
                 .resolvedMaxDimension(
                     direction, Dimension::Height, ownerHeight, ownerWidth)
                 .unwrap();
    heightSizingMode = SizingMode::FitContent;
  } else {
    height = ownerHeight;
    heightSizingMode = yoga::isUndefined(height) ? SizingMode::MaxContent
                                                 : SizingMode::StretchFit;
  }
  if (calculateLayoutInternal(
          node,
          width,
          height,
          ownerDirection,
          widthSizingMode,
          heightSizingMode,
          ownerWidth,
          ownerHeight,
          true,
          LayoutPassReason::kInitial,
          markerData,
          0, // tree root
          gCurrentGenerationCount.load(std::memory_order_relaxed))) {
    node->setPosition(node->getLayout().direction(), ownerWidth, ownerHeight);
    roundLayoutResultsToPixelGrid(node, 0.0f, 0.0f);
  }

  Event::publish<Event::LayoutPassEnd>(node, {&markerData});
}

} // namespace facebook::yoga
