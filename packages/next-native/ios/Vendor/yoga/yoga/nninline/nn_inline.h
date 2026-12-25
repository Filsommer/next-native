/*
 * nn_inline: the layout of an atomic inline for next-native (an inline-block, inline-flex or inline-grid box, or a
 * replaced element, on a line of text), one C++ function shared by the iOS (Swift) and Android (Kotlin, JNI) runtimes.
 * It lives next to Yoga (compiled into the same static library / libnn.so) but is not part of Yoga: a variant of
 * Yoga's calculateLayout (algorithm/CalculateLayout.cpp, MIT, Copyright (c) Meta Platforms, Inc. and affiliates) that
 * sizes the root as CSS sizes an atomic inline instead of as a Yoga root.
 */
#ifndef NN_INLINE_H
#define NN_INLINE_H

#include <yoga/YGNode.h>

#ifdef __cplusplus
extern "C" {
#endif

/// Lays `node` (a Yoga root) out as an atomic inline on lines `lineWidth` wide (NaN: unbounded, a max-content
/// measure), CSS 2.1 §10.3.9 and §10.6.6: a definite width as YGNodeCalculateLayout lays it out, else shrink-to-fit (its
/// max-content width; when that runs past the line less its margins or past its max-width, laid out again at most the
/// line's width: Yoga's FitContent), and its height its content's unless definite (never stretched to the block's, as a
/// Yoga root with an owner height is). Percentages of widths, margins, paddings and offsets resolve against `lineWidth`
/// (the block's content width) in both passes, of heights against `blockHeight` (the block's content height when
/// definite; NaN: they are `auto`).
void NNCalculateAtomicLayout(YGNodeRef node, float lineWidth, float blockHeight);

/// The border-box height `node` takes at border-box width `width` with an auto height and no min- or max-height: its
/// content height, which CSS Sizing 3 §5.2 makes a block's min-content, max-content and fit-content heights (what
/// `min-height` / `max-height: min-content | max-content | fit-content` resolve to). `node` is laid out as a root
/// (percentages of its padding and margins against its owner's content width, of its children's heights as auto), its
/// own style is put back after: the tree must be laid out again before its layout is read (the node is marked dirty).
float NNContentHeight(YGNodeRef node, float width);

/// The content height of `node` (a Yoga root: a grid item) whose aspect-ratio gives it border-box height `height` at
/// border-box width `width`, with a child of a percentage height: laid out at that height, so the percentages resolve
/// against it (CSS Sizing 4 §5.1: a height the ratio gives from a definite width is definite), the in-flow children's
/// margin boxes' bottom plus its bottom padding and border (Chrome: an `aspect-square` grid item whose `h-full`
/// inline-block link sits on a line with the strut below it is that much taller; commerce's product tiles). `owner`:
/// its containing block's content width. Its style is put back after, as NNContentHeight's.
float NNRatioContentHeight(YGNodeRef node, float width, float owner, float height);

/// Sets laid-out root `node`'s border-box height (its children keep their layout): a ratio grid item laid out at the
/// ratio's height for its percentage children, its own box its grid frame's (NNGridCpp.place). Until its next layout.
void NNSetLayoutHeight(YGNodeRef node, float height);

/// Laid-out root `node`'s border-box width before rounding to the pixel grid (YGNodeLayoutGetWidth's is rounded): where
/// floats sit side by side, three `width: 33.3333%` floats of 820 px are 273.33 each and fit, as in Chrome; rounded up to
/// 273.5 the third dropped to the next row (NNFloats.place; WPT multi-line-wrap-with-column-reverse's reference).
float NNMeasuredWidth(YGNodeConstRef node);

/// Border-box height before pixel rounding. Grid track sizing uses the measured height.
float NNMeasuredHeight(YGNodeConstRef node);

/// Whether laid-out flex item `node` is on the line its flex container's first baseline comes from (CSS Flexbox §8.5):
/// the first line, the last one with `flex-wrap: wrap-reverse` (Baseline.cpp firstBaselineLine). True without an owner.
bool NNOnFirstBaselineLine(YGNodeConstRef node);

/// Laid-out `node`'s first baseline from its border box's top, as Yoga aligns it in a flex row (Baseline.cpp
/// calculateBaseline: its callback, else its first line's baseline-aligned or first item's, else its bottom edge): a grid
/// item's alignment baseline (NNGridCpp's measure callback, Grid §11.5 step 1).
float NNBaseline(YGNodeConstRef node);

#ifdef __cplusplus
}
#endif

#endif
