/*
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

#include <algorithm>
#include <cmath>

#include <yoga/Yoga.h>

#include <yoga/algorithm/PixelGrid.h>
#include <yoga/numeric/Comparison.h>

namespace facebook::yoga {

// Apply the same float32 tolerance to a measured size and to its edges.
// At 2x, 299.9998 pt is 599.9996 pixels. Treating that as fractional
// makes a measured image at a subpixel origin take an extra pixel.
static double gridTolerance(double pixels) {
  return std::max(0.0001, std::abs(pixels) * 1e-6);
}

static bool hasFractionalPixels(double pixels) {
  return std::abs(pixels - std::round(pixels)) >= gridTolerance(pixels);
}

static double roundCoordinate(
    const double value,
    const double pointScaleFactor,
    const bool forceCeil,
    const bool forceFloor) {
  double scaledValue = value * pointScaleFactor;
  // We want to calculate `fractial` such that `floor(scaledValue) = scaledValue
  // - fractial`.
  double fractial = fmod(scaledValue, 1.0);
  if (fractial < 0) {
    // This branch is for handling negative numbers for `value`.
    //
    // Regarding `floor` and `ceil`. Note that for a number x, `floor(x) <= x <=
    // ceil(x)` even for negative numbers. Here are a couple of examples:
    //   - x =  2.2: floor( 2.2) =  2, ceil( 2.2) =  3
    //   - x = -2.2: floor(-2.2) = -3, ceil(-2.2) = -2
    //
    // Regarding `fmodf`. For fractional negative numbers, `fmodf` returns a
    // negative number. For example, `fmodf(-2.2) = -0.2`. However, we want
    // `fractial` to be the number such that subtracting it from `value` will
    // give us `floor(value)`. In the case of negative numbers, adding 1 to
    // `fmodf(value)` gives us this. Let's continue the example from above:
    //   - fractial = fmodf(-2.2) = -0.2
    //   - Add 1 to the fraction: fractial2 = fractial + 1 = -0.2 + 1 = 0.8
    //   - Finding the `floor`: -2.2 - fractial2 = -2.2 - 0.8 = -3
    ++fractial;
  }
  // next-native (image-sizing-leftovers): "already on the grid" within the float32 error of the coordinate, not
  // inexactEquals' fixed 1e-4: far down a page (a top of 3933.33 px at 3x, 11800 device px) a value is ~7e-4 device px
  // off, so text rounding (every node with a measure function: images, controls too) floored the top and ceiled the
  // bottom a whole pixel; a cached subtree's layout is rounded again at every pass, so its box grew one device pixel per
  // layout (Android: a 100 x 300 raster laid out 330 tall after 90 passes; its parent stayed 300).
  const double snap = gridTolerance(scaledValue);
  if (fractial < snap) {
    // First we check if the value is already rounded
    scaledValue = scaledValue - fractial;
  } else if (fractial > 1.0 - snap) {
    scaledValue = scaledValue - fractial + 1.0;
  } else if (forceCeil) {
    // Next we check if we need to use forced rounding
    scaledValue = scaledValue - fractial + 1.0;
  } else if (forceFloor) {
    scaledValue = scaledValue - fractial;
  } else {
    // Finally we just round the value
    scaledValue = scaledValue - fractial +
        (!std::isnan(fractial) &&
                 (fractial > 0.5 || yoga::inexactEquals(fractial, 0.5))
             ? 1.0
             : 0.0);
  }
  return (std::isnan(scaledValue) || std::isnan(pointScaleFactor))
      ? YGUndefined
      : scaledValue / pointScaleFactor;
}

float roundValueToPixelGrid(
    const double value,
    const double pointScaleFactor,
    const bool forceCeil,
    const bool forceFloor) {
  return static_cast<float>(roundCoordinate(value, pointScaleFactor, forceCeil, forceFloor));
}

void roundLayoutResultsToPixelGrid(
    yoga::Node* const node,
    const double absoluteLeft,
    const double absoluteTop) {
  const double pointScaleFactor = node->getConfig()->getPointScaleFactor();
  auto& layout = node->getLayout();
  auto frame = layout.unroundedFrame();
  const double absoluteNodeLeft = absoluteLeft + frame.left;
  const double absoluteNodeTop = absoluteTop + frame.top;
  const double absoluteNodeRight = absoluteNodeLeft + frame.width;
  const double absoluteNodeBottom = absoluteNodeTop + frame.height;

  if (pointScaleFactor != 0.0f) {
    // If a node has a custom measure function we never want to round down its
    // size as this could lead to unwanted text truncation.
    const bool textRounding = node->getNodeType() == NodeType::Text;

    frame.left = roundValueToPixelGrid(
        frame.left, pointScaleFactor, false, textRounding);
    frame.top = roundValueToPixelGrid(
        frame.top, pointScaleFactor, false, textRounding);

    const bool hasFractionalWidth =
        textRounding && hasFractionalPixels(frame.width * pointScaleFactor);
    const bool hasFractionalHeight =
        textRounding && hasFractionalPixels(frame.height * pointScaleFactor);

    // Keep both snapped edges in double precision until we have the local size.
    // Rounding two large absolute coordinates to float first loses enough precision
    // to shrink a cached 66 2/3 pt row by a pixel per layout at 3x.
    frame.width = roundCoordinate(
                      absoluteNodeRight,
                      pointScaleFactor,
                      hasFractionalWidth,
                      textRounding && !hasFractionalWidth) -
        roundCoordinate(absoluteNodeLeft, pointScaleFactor, false, textRounding);
    frame.height = roundCoordinate(
                       absoluteNodeBottom,
                       pointScaleFactor,
                       hasFractionalHeight,
                       textRounding && !hasFractionalHeight) -
        roundCoordinate(absoluteNodeTop, pointScaleFactor, false, textRounding);
  }

  // A cached subtree can still gain a pixel when an ancestor moves.
  // Propagate these changes as well as Yoga's layout work to consumers
  // that retain frames below an otherwise unchanged child.
  if (layout.setRoundedFrame(frame)) {
    node->setHasNewLayout(true);
  }
  for (yoga::Node* child : node->getChildren()) {
    roundLayoutResultsToPixelGrid(child, absoluteNodeLeft, absoluteNodeTop);
    if (child->getHasNewLayout()) {
      node->setHasNewLayout(true);
    }
  }
}

} // namespace facebook::yoga
