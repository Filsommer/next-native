/*
 * nn_grid: CSS grid layout for next-native, one C++ module shared by the iOS (Swift) and Android (Kotlin, JNI) runtimes.
 * A port of the grid algorithm of Taffy v0.15.1 (https://github.com/DioxusLabs/taffy, src/compute/grid, commit
 * 0064bd54cbe38bf1d8bcd6ec6ab0704d45fb048a). It lives next to Yoga (compiled into the same static library / libnn.so)
 * but is not part of Yoga.
 *
 * MIT License
 *
 * Copyright (c) 2018 Visly Inc.
 * Copyright (c) 2026 Taffy Authors
 * (C++ port: next-native)
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
 * rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
 * persons to whom the Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
 * Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
 * WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
 * COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 * OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
#ifndef NN_GRID_H
#define NN_GRID_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/*
 * The C API: a grid container's style and its in-flow items go in as packed float arrays (the same layout from Swift
 * and from Kotlin through JNI), item measurements come back through one callback that takes a batch of requests, and
 * the container's content size and each item's border box come out. Lengths are in points (iOS) / dp (Android); the
 * container is its content box (the runtime's Yoga lays out its padding and border). LTR, horizontal writing only.
 *
 * Length tags (a length is two floats: tag, value):
 *   0 auto · 1 px · 2 percent (value: fraction, 0.5 = 50 %) · 3 fr · 4 min-content · 5 max-content
 *   6 fit-content(px) · 7 fit-content(percent) · 8 none (max-width/max-height)
 * A track is 4 floats: min (tag, value), max (tag, value). A bare `1fr` is min auto, max 1fr.
 * A track list: count of components, then per component: kind (0 single: one track; 1 repeat(auto-fill), 2
 * repeat(auto-fit): followed by the number of tracks n and n tracks). Integer repeat()s come expanded.
 *
 * Container (NN_GRID_CONTAINER_HEADER floats, then 4 track lists: template columns, template rows, auto columns,
 * auto rows):
 *   0 auto-flow: 0 row, 1 column, 2 row dense, 3 column dense
 *   1,2 column-gap (tag, value) · 3,4 row-gap (tag, value)
 *   5 align-content · 6 justify-content: 0 normal, 1 start, 2 end, 3 flex-start, 4 flex-end, 5 center, 6 stretch,
 *     7 space-between, 8 space-around, 9 space-evenly (+16: safe)
 *   7 align-items · 8 justify-items: 0 normal, 1 start, 2 end, 3 flex-start, 4 flex-end, 5 center, 6 stretch,
 *     7 baseline, 8 self-start, 9 self-end (+16: safe)
 *   9 known content width · 10 known content height (NaN: not known)
 *   11 available width · 12 available height: >= 0 definite, -1 min-content, -2 max-content (used when not known)
 *   13 min-width · 14 max-width · 15 min-height · 16 max-height of the content box (NaN: none)
 *   17 columns · 18 rows of grid-template-areas (the explicit grid has at least as many tracks; 0: none)
 *   19..23 reserved (0)
 *
 * Item (NN_GRID_ITEM_FLOATS floats each):
 *   0,1 column-start (kind: 0 auto, 1 line, 2 span; value) · 2,3 column-end · 4,5 row-start · 6,7 row-end
 *   8,9 width · 10,11 height (auto, px, percent) · 12,13 min-width · 14,15 min-height (auto, px, percent)
 *   16,17 max-width · 18,19 max-height (none, px, percent)
 *   20..27 margin left, right, top, bottom (tag, value; auto, px, percent)
 *   28..35 padding left, right, top, bottom (tag, value; px, percent) · 36..39 border left, right, top, bottom (px)
 *   40 box-sizing (0 border-box, 1 content-box) · 41 aspect-ratio (NaN: none)
 *   42 overflow-x · 43 overflow-y: 0 visible, 1 clip, 2 hidden, 3 scroll, 4 auto
 *   44 align-self · 45 justify-self: -1 auto, else as align-items
 *   46 flags: 1 replaced element, 2 compressible replaced element
 *   47 reserved
 *   48..51 the px part of a percentage padding left, right, top, bottom (`calc(% + px)`: the percentage in 28..35; 0
 *          otherwise): the percentage against the grid area's width, only the px part while that is indefinite
 *
 * Measure requests (NN_GRID_REQUEST_FLOATS each): item index, known width, known height (border box; NaN: not
 * known), available width, available height (of the border box: >= 0 definite, -1 min-content, -2 max-content),
 * the containing block's width and height (the grid area: the item's percentages resolve against it; NaN:
 * indefinite), flags (1: the baseline is wanted, 2: the width, 4: the height, 8: the content's height at the known width
 * with the aspect-ratio not applied: the ratio's automatic minimum, Sizing 4 §5.1). Results (NN_GRID_RESULT_FLOATS each):
 * border-box width, height (each only when asked for: a width alone must not cost a layout at that width; a
 * height given unasked is ignored, and kept by nn_grid_cache), first
 * baseline from the border-box top (NaN: none).
 *
 * Output: [0] content width, [1] content height, [2] first baseline (NaN: none), then per item (NN_GRID_OUT_ITEM
 * floats) x, y, width, height of its border box and x, y, width, height of its grid area, relative to the content box
 * (NN_GRID_OUT_HEADER + NN_GRID_OUT_ITEM * itemCount floats; with NN_GRID_COMPUTE_SIZE only the header is written).
 */
enum {
  NN_GRID_CONTAINER_HEADER = 24,
  NN_GRID_ITEM_FLOATS = 52,
  NN_GRID_REQUEST_FLOATS = 8,
  NN_GRID_RESULT_FLOATS = 3,
  NN_GRID_OUT_HEADER = 3,
  NN_GRID_OUT_ITEM = 8,
};

/* mode */
/* NN_GRID_FIRST_BASELINE (with NN_GRID_PERFORM_LAYOUT): output [2] measures the first-baseline item's own baseline when the
 * layout did not (an item not baseline-aligned: its bottom edge otherwise); a caller that wants the grid's baseline. */
enum { NN_GRID_COMPUTE_SIZE = 0, NN_GRID_PERFORM_LAYOUT = 1, NN_GRID_FIRST_BASELINE = 2 };

typedef void (*NNGridMeasureFn)(void* context, int32_t count, const float* requests, float* results);

/* Returns 0, or a negative number for malformed input (nothing is written then). */
int32_t nn_grid_compute(const float* container, int32_t containerLength, const float* items, int32_t itemCount,
                        int32_t mode, NNGridMeasureFn measure, void* context, float* out);

/* The grid lines of the last NN_GRID_PERFORM_LAYOUT computation (read right after it: absolutely positioned children's
   grid areas, Grid §9.1), relative to the content box: per axis (columns, then rows) the implicit tracks before the
   explicit grid, the explicit tracks, the number of lines n, then n pairs: the line's start edge (where the track after
   it starts; the grid's end for the last line) and end edge (where the track before it ends; the start for the first
   line). Returns the number of floats; writes them only when they fit in `capacity`. */
int32_t nn_grid_last_lines(float* out, int32_t capacity);

/* Scratch memory: on, a computation's working memory comes from one 256 KB arena rewound when it returns (no heap
   allocation per item or per step); off (the default), the heap. Set once at launch, before any computation. */
void nn_grid_arena_set(int32_t on);

/* Counters since the last reset: [0] computations, [1] measure callbacks (batches), [2] items measured. */
void nn_grid_stats(int64_t* out3);
void nn_grid_stats_reset(void);

/*
 * The measurement cache across computations (nn_grid_cache.cpp): nn_grid_compute
 * with each item's Yoga root in `nodes` (YGNodeRef, the cache key): requests answered before, while the root stayed
 * clean, are not sent to `measure`. Cache modes (nn_grid_cache_set_mode, once at launch; it empties the cache): 0 off
 * (nn_grid_compute as is), 1 on, 2 on + the bindings' known-width and max-content layouts done in C++ through Yoga's C
 * API (a diagnostic arm: the cost of the callback vs the layout); + 4: no height from a max-content answer (the host
 * harness: exact against Taffy's leaf, whose heights are not the bindings'); + 8: the whole request as the key (the
 * harness's leaf also reads the available height and the containing block's height; the bindings do not). The cache sets Yoga's dirtied callback on the item
 * roots (the runtimes set none). nn_grid_cache_forget: before YGNodeFree of a node (any node); nn_grid_cache_clear: a
 * new viewport.
 */
int32_t nn_grid_compute_cached(const float* container, int32_t containerLength, const float* items, int32_t itemCount,
                               void* const* nodes, int32_t mode, NNGridMeasureFn measure, void* context, float* out);
void nn_grid_cache_set_mode(int32_t mode);
void nn_grid_cache_forget(const void* node);
void nn_grid_cache_clear(void);
/* [0] requests seen, [1] answered from the cache, [2] of them a height from an earlier answer at the same width,
   [3] Yoga layouts made here (mode 2), [4] callbacks to the runtime, [5] requests sent through them, [6] items held */
void nn_grid_cache_stats(int64_t* out7);
void nn_grid_cache_stats_reset(void);

/*
 * Compute once per page layout (nn_grid_once.cpp, with the cache the default
 * since cpp-grid-devices): nothing outlives a pass. nn_grid_once_set_mode (once at launch): 0 off; 1 the pass's
 * packing memo; 2 the scratch arena (nn_grid_arena_set). Between
 * nn_grid_pass_begin and nn_grid_pass_end (nestable; the runtimes: around one Yoga layout of the page and the
 * application of its frames, during which no style or content changes), nn_grid_compute_pass is
 * nn_grid_compute_cached that keeps each grid box's (`grid`: its Yoga node) packed items and item roots from its first
 * computation in the pass (`items`/`nodes` may then be NULL: it returns 1 when they are needed); the items'
 * measurements are the cache's. Outside a pass (or without the memo) it is
 * nn_grid_compute_cached (1 for NULL items).
 */
void nn_grid_once_set_mode(int32_t mode);
void nn_grid_pass_begin(void);
void nn_grid_pass_end(void);
int32_t nn_grid_compute_pass(const void* grid, const float* container, int32_t containerLength, const float* items, int32_t itemCount,
                             void* const* nodes, int32_t mode, NNGridMeasureFn measure, void* context, float* out);
/* [0] computations in passes, [1] of them with the items kept (no packing), [2] [3] 0 (the removed per-item
   measurement arrays), [4] grids held at most */
void nn_grid_once_stats(int64_t* out5);
void nn_grid_once_stats_reset(void);

#ifdef __cplusplus
}
#endif

#endif
