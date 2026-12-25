/*
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

#pragma once

#include <yoga/Yoga.h>
#include <yoga/node/Node.h>

namespace facebook::yoga {

// Calculate baseline represented as an offset from the top edge of the node.
float calculateBaseline(const yoga::Node* node);

// Whether any of the children of this node participate in baseline alignment
bool isBaselineLayout(const yoga::Node* node);

// next-native (wpt-ext2-baselines): whether a row's item is in its line's
// baseline-sharing group (CSS Flexbox §8.3, §9.4 step 8): `align-self:
// baseline` and neither cross-axis margin auto (auto margins take the free
// space instead, §8.1).
bool participatesInBaseline(
    const yoga::Node* node,
    const yoga::Node* child,
    Direction direction);

// next-native (wpt-ext2-baselines): the line a flex container's first baseline
// comes from (CSS Flexbox §8.5): the first line, the last with wrap-reverse
// (it is the one at the cross-start side of the box, Chrome 157: WPT
// flexbox-baseline-multi-line-{horiz,vert}-002).
size_t firstBaselineLine(const yoga::Node* node);

} // namespace facebook::yoga
