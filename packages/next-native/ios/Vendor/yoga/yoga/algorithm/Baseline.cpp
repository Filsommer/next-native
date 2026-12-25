/*
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

#include <algorithm>

#include <yoga/Yoga.h>

#include <yoga/algorithm/Align.h>
#include <yoga/algorithm/Baseline.h>
#include <yoga/debug/AssertFatal.h>
#include <yoga/event/event.h>

namespace facebook::yoga {

float calculateBaseline(const yoga::Node* node) {
  if (node->hasBaselineFunc()) {
    Event::publish<Event::NodeBaselineStart>(node);

    const float baseline = node->baseline(
        node->getLayout().measuredDimension(Dimension::Width),
        node->getLayout().measuredDimension(Dimension::Height));

    Event::publish<Event::NodeBaselineEnd>(node);

    yoga::assertFatalWithNode(
        node,
        !std::isnan(baseline),
        "Expect custom baseline function to not return NaN");
    return baseline;
  }

  yoga::Node* baselineChild = nullptr;
  const size_t line = firstBaselineLine(node);
  for (auto child : node->getLayoutChildren()) {
    if (child->style().positionType() == PositionType::Absolute) {
      continue;
    }
    if (child->getLineIndex() != line) {
      if (child->getLineIndex() > line) {
        break;
      }
      continue;
    }
    if (participatesInBaseline(node, child, node->getLayout().direction()) ||
        child->isReferenceBaseline()) {
      baselineChild = child;
      break;
    }

    if (baselineChild == nullptr) {
      baselineChild = child;
    }
  }

  if (baselineChild == nullptr) {
    return node->getLayout().measuredDimension(Dimension::Height);
  }

  const float baseline = calculateBaseline(baselineChild);
  // next-native (wpt-inline-2): the first child of a block-flow node (a column from the start) is at its top margin
  // edge after the node's top padding and border. Its laid-out position is not set yet in a measure pass (only the
  // final layout places grandchildren), and a flex row with `align-items: baseline` asks then: an item whose first line
  // is an inline-block alone on it (NNLineBox margins) made the row 8 px too tall (css-inline §7).
  const auto& children = node->getLayoutChildren();
  if (baselineChild == *children.begin() && isColumn(node->style().flexDirection()) &&
      node->style().flexDirection() == FlexDirection::Column &&
      node->style().justifyContent() == Justify::FlexStart &&
      !baselineChild->style().margin(Edge::Top).isAuto()) {
    const auto& l = node->getLayout();
    return baseline + l.padding(PhysicalEdge::Top) + l.border(PhysicalEdge::Top) +
        baselineChild->getLayout().margin(PhysicalEdge::Top);
  }
  return baseline + baselineChild->getLayout().position(PhysicalEdge::Top);
}

bool participatesInBaseline(
    const yoga::Node* node,
    const yoga::Node* child,
    Direction direction) {
  return resolveChildAlignment(node, child) == Align::Baseline &&
      !child->style().flexStartMarginIsAuto(FlexDirection::Column, direction) &&
      !child->style().flexEndMarginIsAuto(FlexDirection::Column, direction);
}

size_t firstBaselineLine(const yoga::Node* node) {
  if (node->style().flexWrap() != Wrap::WrapReverse) {
    return 0;
  }
  size_t last = 0;
  for (auto child : node->getLayoutChildren()) {
    if (child->style().positionType() != PositionType::Absolute &&
        child->style().display() != Display::None) {
      last = std::max(last, child->getLineIndex());
    }
  }
  return last;
}

bool isBaselineLayout(const yoga::Node* node) {
  if (isColumn(node->style().flexDirection())) {
    return false;
  }
  if (node->style().alignItems() == Align::Baseline) {
    return true;
  }
  for (auto child : node->getLayoutChildren()) {
    if (child->style().positionType() != PositionType::Absolute &&
        child->style().alignSelf() == Align::Baseline) {
      return true;
    }
  }

  return false;
}

} // namespace facebook::yoga
