/*
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

#pragma once

#include <vector>

#include <yoga/Yoga.h>
#include <yoga/node/Node.h>

namespace facebook::yoga {

struct FlexLineRunningLayout {
  // Total flex grow factors of flex items which are to be laid in the current
  // line. This is decremented as free space is distributed.
  float totalFlexGrowFactors{0.0f};

  // Total flex shrink factors of flex items which are to be laid in the current
  // line. This is decremented as free space is distributed.
  float totalFlexShrinkScaledFactors{0.0f};

  // The amount of available space within inner dimensions of the line which may
  // still be distributed.
  float remainingFreeSpace{0.0f};

  // The size of the mainDim for the row after considering size, padding, margin
  // and border of flex items. This is used to calculate maxLineDim after going
  // through all the rows to decide on the main axis size of owner.
  float mainDim{0.0f};

  // The size of the crossDim for the row after considering size, padding,
  // margin and border of flex items. Used for calculating containers crossSize.
  float crossDim{0.0f};

  // next-native (wpt-flexgrid-6): the line grows and its growing items grow from their flex base sizes, not from
  // their min-clamped hypothetical sizes (CSS Flexbox 9.7; resolveFlexibleLength)
  bool growsFromBases{false};
  // next-native (wpt-flexgrid-6): the line shrinks (CSS 9.7 step 1 picks the factor once): the second pass does not
  // grow its items when the first one froze them all below the line
  bool shrinks{false};
  // next-native (yoga-flex-sizing fix): the size the first pass froze each item at (by index in itemsInFlow; undefined:
  // not frozen): the second pass keeps it (Yoga relied on the clamp triggering again, which fails once the frozen items
  // leave free space or take every factor)
  std::vector<float> frozenSizes{};
  // next-native (wpt-flexgrid-6 fix): a line growing from its bases runs CSS 9.7's loop (resolveGrowFromBases): the
  // main size it resolved for each growing item (by index in itemsInFlow)
  std::vector<float> grownSizes{};
  // next-native (yoga-flex-proposals): the line shrinks and an item a max size clamped below its flex base size shrinks
  // from that base (CSS Flexbox 9.7 steps 3-4: unfrozen items start from their flex base sizes; resolveFlexibleLength)
  bool shrinksFromBases{false};
};

struct FlexLine {
  // List of children which are part of the line flow. This means they are not
  // positioned absolutely, or with `display: "none"`, and do not overflow the
  // available dimensions.
  const std::vector<yoga::Node*> itemsInFlow{};

  // Accumulation of the dimensions and margin of all the children on the
  // current line. This will be used in order to either set the dimensions of
  // the node if none already exist or to compute the remaining space left for
  // the flexible children.
  const float sizeConsumed{0.0f};

  // Number of edges along the line flow with an auto margin.
  const size_t numberOfAutoMargins{0};

  // Layout information about the line computed in steps after line-breaking
  FlexLineRunningLayout layout{};
};

// Calculates where a line starting at a given index should break, returning
// information about the collective children on the liune.
//
// This function assumes that all the children of node have their
// computedFlexBasis properly computed(To do this use
// computeFlexBasisForChildren function).
FlexLine calculateFlexLine(
    yoga::Node* node,
    Direction ownerDirection,
    float ownerWidth,
    float mainAxisownerSize,
    float availableInnerWidth,
    float availableInnerMainDim,
    Node::LayoutableChildren::Iterator& iterator,
    size_t lineCount);

} // namespace facebook::yoga
