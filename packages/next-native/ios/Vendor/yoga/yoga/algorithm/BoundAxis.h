/*
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

#pragma once

#include <yoga/algorithm/FlexDirection.h>
#include <yoga/enums/Dimension.h>
#include <yoga/enums/FlexDirection.h>
#include <yoga/node/Node.h>
#include <yoga/numeric/Comparison.h>
#include <yoga/numeric/FloatOptional.h>

namespace facebook::yoga {

inline float paddingAndBorderForAxis(
    const yoga::Node* const node,
    const FlexDirection axis,
    const Direction direction,
    const float widthSize) {
  return node->style().computeInlineStartPaddingAndBorder(
             axis, direction, widthSize) +
      node->style().computeInlineEndPaddingAndBorder(
          axis, direction, widthSize);
}

// next-native (wpt-flexgrid-6): CSS Flexbox 9.7 scales an item's flex-shrink by its inner flex base size, without its
// padding and border (Yoga used the border box: padded items in an overflowing row shrank more than in Chrome)
inline float innerFlexBasis(
    const yoga::Node* const node,
    const FlexDirection axis,
    const Direction direction,
    const float basis,
    const float widthSize) {
  return yoga::maxOrDefined(
      basis - paddingAndBorderForAxis(node, axis, direction, widthSize), 0.0f);
}

inline FloatOptional boundAxisWithinMinAndMax(
    const yoga::Node* const node,
    const Direction direction,
    const FlexDirection axis,
    const FloatOptional value,
    const float axisSize,
    const float widthSize) {
  FloatOptional min;
  FloatOptional max;

  if (isColumn(axis)) {
    min = node->style().resolvedMinDimension(
        direction, Dimension::Height, axisSize, widthSize);
    max = node->style().resolvedMaxDimension(
        direction, Dimension::Height, axisSize, widthSize);
  } else if (isRow(axis)) {
    min = node->style().resolvedMinDimension(
        direction, Dimension::Width, axisSize, widthSize);
    max = node->style().resolvedMaxDimension(
        direction, Dimension::Width, axisSize, widthSize);
  }

  // next-native: the max first, then the min, which wins where they conflict (CSS 2.1 §10.4, §10.7; Flexbox §9.7's
  // clamp): a table's min-width is its columns' minimum (NNDocument.syncTable), so a `max-width: 50px` table over a
  // 200 px cell was 50 wide (Chrome 200, CSS Tables 3 §3.9.3)
  FloatOptional result = value;
  if (max >= FloatOptional{0} && result > max) {
    result = max;
  }

  if (min >= FloatOptional{0} && result < min) {
    result = min;
  }

  return result;
}

// Like boundAxisWithinMinAndMax but also ensures that the value doesn't
// go below the padding and border amount.
inline float boundAxis(
    const yoga::Node* const node,
    const FlexDirection axis,
    const Direction direction,
    const float value,
    const float axisSize,
    const float widthSize) {
  return yoga::maxOrDefined(
      boundAxisWithinMinAndMax(
          node, direction, axis, FloatOptional{value}, axisSize, widthSize)
          .unwrap(),
      paddingAndBorderForAxis(node, axis, direction, widthSize));
}

} // namespace facebook::yoga
