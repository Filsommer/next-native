/*
 * nn_grid: CSS grid layout for next-native (see nn_grid.h for the C API).
 * A port of the grid algorithm of Taffy v0.15.1 (https://github.com/DioxusLabs/taffy, src/compute/grid, commit
 * 0064bd54cbe38bf1d8bcd6ec6ab0704d45fb048a): explicit grid (repeat(auto-fill|auto-fit)), placement (row/column,
 * sparse/dense, negative lines, spans), the track sizing algorithm (CSS Grid 1 §11, with Taffy's browser quirks),
 * content alignment, item alignment (auto margins, safe alignment) and baseline shims. Not ported: named lines and
 * areas (the converter drops them), subgrid (Taffy has none: the runtimes keep their own engine for it), RTL,
 * vertical writing, absolutely positioned children (the runtimes place those), sizing keywords as item sizes,
 * scrollable overflow and Taffy's detailed grid info. Comments that quote the spec are Taffy's.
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
#include "nn_grid.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <limits>
#include <cstdlib>
#include <new>
#include <optional>
#include <vector>
#if defined(__has_feature)
#if __has_feature(address_sanitizer)
#include <sanitizer/asan_interface.h>
#define NN_GRID_ASAN 1
#endif
#endif
#ifdef NN_GRID_DEBUG
#include <cstdio>
#endif

namespace {

constexpr float INF = std::numeric_limits<float>::infinity();
constexpr int MAX_GRID_TRACKS = 10000; // https://www.w3.org/TR/css-grid-1/#overlarge-grids
constexpr int MIN_OZ_LINE = -MAX_GRID_TRACKS;
constexpr int MAX_OZ_LINE = MAX_GRID_TRACKS;

std::atomic<int64_t> gComputations{0}, gBatches{0}, gMeasured{0};

using Opt = std::optional<float>;

// ---- Scratch memory -------------------------------------------------------
// With the arena on (nn_grid_arena_set), a computation's vectors come from one bump arena, rewound when the
// computation returns: nested grids, computed from a measure callback, nest inside it (last in, first out), and
// freeing is free. Allocations that do not fit go to the heap. Off: the heap, as before. Under ASan the rewound part
// is poisoned, so a vector outliving its computation is caught.
struct Arena {
  static constexpr size_t kSize = 256 * 1024;
  char* base = nullptr;
  size_t top = 0;
  bool on = false;
  void* take(size_t n, size_t align) {
    if (!on || base == nullptr) return nullptr;
    const size_t at = (top + align - 1) & ~(align - 1);
    if (n > kSize || at > kSize - n) return nullptr; // (not `at + n > kSize`: a size near SIZE_MAX wraps)
    top = at + n;
#ifdef NN_GRID_ASAN
    ASAN_UNPOISON_MEMORY_REGION(base + at, n);
#endif
    return base + at;
  }
  bool owns(const void* p) const { return base != nullptr && p >= base && p < base + kSize; }
  void rewind(size_t mark) {
#ifdef NN_GRID_ASAN
    if (base != nullptr && top > mark) ASAN_POISON_MEMORY_REGION(base + mark, top - mark);
#endif
    top = mark;
  }
};
Arena gArena;

template <class T>
struct Scratch {
  using value_type = T;
  Scratch() = default;
  template <class U>
  Scratch(const Scratch<U>&) {}
  T* allocate(size_t n) {
    if (void* p = gArena.take(n * sizeof(T), alignof(T))) return static_cast<T*>(p);
    return static_cast<T*>(::operator new(n * sizeof(T)));
  }
  void deallocate(T* p, size_t) {
    if (!gArena.owns(p)) ::operator delete(p);
  }
  template <class U>
  bool operator==(const Scratch<U>&) const { return true; }
  template <class U>
  bool operator!=(const Scratch<U>&) const { return false; }
};
template <class T>
using Vec = std::vector<T, Scratch<T>>;

// ---- Option<f32> arithmetic (Taffy's MaybeMath; f32::min/max ignore NaN like fminf/fmaxf) ----------------------
inline Opt omax(Opt a, Opt b) { return a && b ? Opt(std::fmax(*a, *b)) : (b ? std::nullopt : a); }
inline Opt omax(Opt a, float b) { return a ? Opt(std::fmax(*a, b)) : a; }
inline Opt oadd(Opt a, float b) { return a ? Opt(*a + b) : a; }
inline Opt osub(Opt a, float b) { return a ? Opt(*a - b) : a; }
inline Opt oclamp(Opt v, Opt lo, Opt hi) {
  if (!v) return v;
  float x = *v;
  if (hi) x = std::fmin(x, *hi);
  if (lo) x = std::fmax(x, *lo);
  return x;
}
inline float fmin_opt(float a, Opt b) { return b ? std::fmin(a, *b) : a; }
inline float fclamp(float v, Opt lo, Opt hi) {
  if (hi) v = std::fmin(v, *hi);
  if (lo) v = std::fmax(v, *lo);
  return v;
}

template <class T>
struct Sz {
  T w{}, h{};
  T& get(int axis) { return axis == 0 ? w : h; }
  const T& get(int axis) const { return axis == 0 ? w : h; }
  Sz with(int axis, T v) const { Sz s = *this; s.get(axis) = v; return s; }
};
using SzO = Sz<Opt>;
inline bool operator==(const SzO& a, const SzO& b) { return a.w == b.w && a.h == b.h; }

inline SzO aspect(SzO s, Opt ratio) { // maybe_apply_aspect_ratio
  if (!ratio || !(*ratio > 0)) return s;
  if (s.w && !s.h) s.h = *s.w / *ratio;
  else if (s.h && !s.w) s.w = *s.h * *ratio;
  return s;
}

// ---- Lengths and track sizing functions -------------------------------------------------------------------------
enum Tag : uint8_t { T_AUTO = 0, T_PX, T_PCT, T_FR, T_MIN, T_MAX, T_FITPX, T_FITPCT, T_NONE };
// `px`: the px part of a percentage (`calc(% + px)`; a padding's, item floats 48..51), 0 for every other length
struct Len { uint8_t tag = T_AUTO; float v = 0; float px = 0; };

inline bool isIntrinsic(Len l) { return l.tag == T_AUTO || l.tag == T_MIN || l.tag == T_MAX || l.tag == T_FITPX || l.tag == T_FITPCT; }
inline bool isMaxContentAlike(Len l) { return l.tag == T_AUTO || l.tag == T_MAX || l.tag == T_FITPX || l.tag == T_FITPCT; }
inline bool isFr(Len l) { return l.tag == T_FR; }
inline bool isAuto(Len l) { return l.tag == T_AUTO; }
inline bool isMinContent(Len l) { return l.tag == T_MIN; }
inline bool isMaxContent(Len l) { return l.tag == T_MAX; }
inline bool isFitContent(Len l) { return l.tag == T_FITPX || l.tag == T_FITPCT; }
inline bool isMaxOrFitContent(Len l) { return l.tag == T_MAX || isFitContent(l); }
inline bool isMinOrMaxContent(Len l) { return l.tag == T_MIN || l.tag == T_MAX; }
inline bool usesPct(Len l) { return l.tag == T_PCT || l.tag == T_FITPCT; }
inline bool isLengthPct(Len l) { return l.tag == T_PX || l.tag == T_PCT; }
inline Opt definite(Len l, Opt parent) {
  if (l.tag == T_PX) return l.v;
  if (l.tag == T_PCT && parent) return l.px == 0 ? l.v * *parent : std::fmax(0.f, l.v * *parent + l.px);
  return std::nullopt;
}
inline bool hasDefinite(Len l, Opt parent) { return l.tag == T_PX || (l.tag == T_PCT && parent); }
inline Opt fitLimit(Len l, Opt parent) {
  if (l.tag == T_FITPX) return l.v;
  if (l.tag == T_FITPCT && parent) return l.v * *parent;
  return std::nullopt;
}
inline Opt definiteLimit(Len l, Opt parent) { return isFitContent(l) ? fitLimit(l, parent) : definite(l, parent); }
inline bool behavesAsAuto(Len minf, Opt parent) { return minf.tag == T_AUTO || (!parent && usesPct(minf)); }
// a size style (width, min-width...): auto/none -> none, px, percent of the basis
inline Opt resolveSize(Len l, Opt basis) { return definite(l, basis); }
// padding, border, non-auto margins: resolve_or_zero
// (a `calc(% + px)` padding against an indefinite basis: its px part, the percentage as 0, CSS Sizing 3 §5.2.1)
inline float resolveOrZero(Len l, Opt basis) { return definite(l, basis).value_or(l.tag == T_PCT ? std::fmax(0.f, l.px) : 0.f); }

struct TrackFn { Len min, max; };
inline bool hasFixedComponent(const TrackFn& t) { return isLengthPct(t.min) || isLengthPct(t.max); }

struct Component { int kind = 0; Vec<TrackFn> tracks; }; // kind 0 single, 1 auto-fill, 2 auto-fit
using Template = Vec<Component>;

// ---- Available space ----------------------------------------------------------------------------------------------
struct Avail {
  enum Kind : uint8_t { DEF, MIN, MAX } kind = MAX;
  float v = 0;
  static Avail def(float x) { return {DEF, x}; }
  bool isDefinite() const { return kind == DEF; }
  Opt opt() const { return kind == DEF ? Opt(v) : std::nullopt; }
  float freeSpace(float used) const { return kind == MAX ? INF : kind == MIN ? 0.f : v - used; }
  bool operator==(const Avail& o) const { return kind == o.kind && (kind != DEF || v == o.v); }
};

// A decoded int field: NaN, infinities and finite numbers out of int's range (a float->int cast of those is undefined)
// read as the fallback
inline int toInt(float f, int fallback) { return std::isfinite(f) && std::fabs(f) < 1e9f ? static_cast<int>(f) : fallback; }

// ---- Alignment ----------------------------------------------------------------------------------------------------
enum ContentAlign { CA_NORMAL = 0, CA_START, CA_END, CA_FLEX_START, CA_FLEX_END, CA_CENTER, CA_STRETCH, CA_SPACE_BETWEEN, CA_SPACE_AROUND, CA_SPACE_EVENLY };
enum ItemAlign { IA_NORMAL = 0, IA_START, IA_END, IA_FLEX_START, IA_FLEX_END, IA_CENTER, IA_STRETCH, IA_BASELINE, IA_SELF_START, IA_SELF_END };
struct Align { int keyword = 0; bool safe = false; };
inline Align decodeAlign(float f, int max) {
  int v = toInt(f, 0);
  Align a{v & 15, (v & 16) != 0};
  if (a.keyword < 0 || a.keyword > max) a.keyword = 0;
  return a;
}

// ---- Tracks -------------------------------------------------------------------------------------------------------
struct GridTrack {
  bool gutter = false;
  bool collapsed = false;
  Len minf, maxf;
  float offset = 0, baseSize = 0, growthLimit = 0, contentAlignmentAdjustment = 0;
  float itemIncurredIncrease = 0, baseSizePlannedIncrease = 0, growthLimitPlannedIncrease = 0;
  bool infinitelyGrowable = false;
  float fitContentLimit = INF;

  static GridTrack track(TrackFn f) { GridTrack t; t.minf = f.min; t.maxf = f.max; return t; }
  static GridTrack gutterOf(Len gap) { GridTrack t; t.gutter = true; t.minf = gap; t.maxf = gap; return t; }
  void collapse() { collapsed = true; minf = {T_PX, 0}; maxf = {T_PX, 0}; fitContentLimit = INF; }
  bool isFlexible() const { return isFr(maxf); }
  bool usesPercentage() const { return usesPct(minf) || usesPct(maxf); }
  bool hasIntrinsicSizingFunction() const { return isIntrinsic(minf) || isIntrinsic(maxf); }
  float flexFactor() const { return isFr(maxf) ? maxf.v : 0.f; }
  float fitContentLimitedGrowthLimit() const { return std::fmin(growthLimit, fitContentLimit); }
};

struct TrackCounts {
  int neg = 0, explicitCount = 0, pos = 0;
  int len() const { return neg + explicitCount + pos; }
  int implicitStartLine() const { return -neg; }
  int implicitEndLine() const { return explicitCount + pos; }
  int ozLineToNextTrack(int line) const { return line + neg; }
  int trackToPrevOzLine(int index) const { return index - neg; }
  int trackVecIndex(int line) const { return 2 * (line + neg); }
};

// ---- Placement ----------------------------------------------------------------------------------------------------
struct GP { int kind = 0; int v = 0; }; // origin-zero placement: 0 auto, 1 line, 2 span
struct LineP { GP start, end; };
inline bool isDefinite(const LineP& l) { return l.start.kind == 1 || l.end.kind == 1; }
inline int indefiniteSpan(const LineP& l) {
  if (l.start.kind == 2) return l.start.v;
  if (l.end.kind == 2) return l.end.v;
  return 1;
}
struct Span { int start = 0, end = 0; int span() const { return std::max(end - start, 0); } };
inline Span resolveDefinite(const LineP& l) {
  if (l.start.kind == 1 && l.end.kind == 1) {
    if (l.start.v == l.end.v) return {l.start.v, l.start.v + 1};
    return {std::min(l.start.v, l.end.v), std::max(l.start.v, l.end.v)};
  }
  if (l.start.kind == 1) return {l.start.v, l.start.v + (l.end.kind == 2 ? l.end.v : 1)};
  // end is the line
  return {l.end.v - (l.start.kind == 2 ? l.start.v : 1), l.end.v};
}
inline Span indefiniteAt(int position, int span) { // resolve_indefinite_grid_span (clamped like Taffy's i16 lines)
  auto c = [](long v) { return static_cast<int>(std::clamp<long>(v, INT16_MIN, INT16_MAX)); };
  return {c(position), c(static_cast<long>(position) + span)};
}

// The cell occupancy matrix: per track, the occupied ranges of the other axis' lines (merged; Taffy keeps the
// placement state of each range, which only its debug output reads).
struct Occupancy {
  TrackCounts columns, rows;
  struct Intervals { Vec<std::pair<int, int>> ranges; std::optional<int> cursor; };
  Vec<Intervals> rowIntervals, columnIntervals;

  Occupancy(TrackCounts c, TrackCounts r) : columns(c), rows(r), rowIntervals(r.len()), columnIntervals(c.len()) {}
  TrackCounts& counts(int axis) { return axis == 0 ? columns : rows; } // axis 0: horizontal (columns)
  const TrackCounts& counts(int axis) const { return axis == 0 ? columns : rows; }
  Vec<Intervals>& lists(int axis) { return axis == 0 ? columnIntervals : rowIntervals; }
  const Vec<Intervals>& lists(int axis) const { return axis == 0 ? columnIntervals : rowIntervals; }

  static void paint(Intervals& t, int s, int e) {
    if (s >= e) return;
    auto& v = t.ranges;
    Vec<std::pair<int, int>> out;
    out.reserve(v.size() + 1);
    bool placed = false;
    for (auto r : v) {
      if (r.second < s) out.push_back(r);
      else if (r.first > e) {
        if (!placed) { out.push_back({s, e}); placed = true; }
        out.push_back(r);
      } else { s = std::min(s, r.first); e = std::max(e, r.second); }
    }
    if (!placed) out.push_back({s, e});
    v.swap(out);
  }
  static std::optional<int> collisionExtent(const Intervals& t, int s, int e) {
    for (auto it = t.ranges.rbegin(); it != t.ranges.rend() && it->second > s; ++it)
      if (it->first < e && it->second > s) return it->second - 1;
    return std::nullopt;
  }

  void expandToFit(Span row, Span col) {
    int needNegRows = std::max(-rows.neg - row.start, 0), needPosRows = std::max(row.end - rows.implicitEndLine(), 0);
    int needNegCols = std::max(-columns.neg - col.start, 0), needPosCols = std::max(col.end - columns.implicitEndLine(), 0);
    if (needNegRows) rowIntervals.insert(rowIntervals.begin(), needNegRows, Intervals{});
    if (needPosRows) rowIntervals.resize(rowIntervals.size() + needPosRows);
    if (needNegCols) columnIntervals.insert(columnIntervals.begin(), needNegCols, Intervals{});
    if (needPosCols) columnIntervals.resize(columnIntervals.size() + needPosCols);
    rows.neg += needNegRows; rows.pos += needPosRows; columns.neg += needNegCols; columns.pos += needPosCols;
  }

  void markArea(int primaryAxis, Span primary, Span secondary, bool autoPlaced) {
    Span row = primaryAxis == 0 ? secondary : primary, col = primaryAxis == 0 ? primary : secondary;
    expandToFit(row, col);
    if (autoPlaced && primary.start < primary.end && secondary.start < secondary.end) {
      int idx = counts(1 - primaryAxis).ozLineToNextTrack(secondary.start);
      auto& cursor = lists(1 - primaryAxis)[idx].cursor;
      cursor = cursor ? std::max(*cursor, primary.end) : primary.end;
    }
    for (int r = rows.ozLineToNextTrack(row.start); r < rows.ozLineToNextTrack(row.end); r++) paint(rowIntervals[r], col.start, col.end);
    for (int c = columns.ozLineToNextTrack(col.start); c < columns.ozLineToNextTrack(col.end); c++) paint(columnIntervals[c], row.start, row.end);
  }

  std::optional<int> lineAreaCollisionJump(int primaryAxis, Span primary, Span secondary) const {
    const auto& tl = lists(1 - primaryAxis);
    const auto& sc = counts(1 - primaryAxis);
    int s = std::max(sc.ozLineToNextTrack(secondary.start), 0), e = std::min(sc.ozLineToNextTrack(secondary.end), static_cast<int>(tl.size()));
    std::optional<int> extent;
    for (int i = s; i < e; i++) {
      auto cell = collisionExtent(tl[i], primary.start, primary.end);
      if (cell) extent = extent ? std::max(*extent, *cell) : *cell;
    }
    if (extent) return *extent + 1;
    return std::nullopt;
  }

  std::optional<int> occupiedTrackJump(int axis, Span span) const {
    const auto& c = counts(axis);
    const auto& tl = lists(axis);
    int s = std::max(c.ozLineToNextTrack(span.start), 0), e = std::min(c.ozLineToNextTrack(span.end), static_cast<int>(tl.size()));
    for (int i = e - 1; i >= s; i--)
      if (!tl[i].ranges.empty()) return c.trackToPrevOzLine(i) + 1;
    return std::nullopt;
  }

  bool isOccupied(int axis, int index) const {
    const auto& tl = lists(axis);
    return index >= 0 && index < static_cast<int>(tl.size()) && !tl[index].ranges.empty();
  }

  std::optional<int> autoPlacementCursor(int primaryAxis, int startAt) const {
    const auto& c = counts(1 - primaryAxis);
    const auto& tl = lists(1 - primaryAxis);
    int idx = c.ozLineToNextTrack(startAt);
    if (idx < 0 || idx >= static_cast<int>(tl.size())) return std::nullopt;
    return tl[idx].cursor;
  }
};

// ---- Items --------------------------------------------------------------------------------------------------------
struct Item {
  int index = 0;              // the caller's item index (= source order)
  LineP placement[2];         // origin-zero placement styles: [0] columns, [1] rows
  Span line[2];               // placed lines (origin zero)
  int idx0[2] = {0, 0}, idx1[2] = {0, 0}; // track vector indexes of the bounding lines
  Len size[2], minSize[2], maxSize[2];
  Len margin[4];              // left, right, top, bottom
  Len padding[4];
  float border[4] = {0, 0, 0, 0};
  bool contentBox = false;
  Opt aspectRatio;
  int overflow[2] = {0, 0};
  Align alignSelf, justifySelf;
  bool replaced = false, compressible = false;
  float baseline = NAN; bool hasBaseline = false;
  float baselineShim = 0;
  bool crossesFlex[2] = {false, false}, crossesIntrinsic[2] = {false, false};
  std::optional<SzO> areaCache;
  std::optional<std::pair<SzO, SzO>> knownCache;
  Opt minContentCache[2], minimumCache[2], maxContentCache[2];
  float yPosition = 0, height = 0;
  float width = 0; Sz<float> area{0, 0}; // (its placed border box's width and its grid area: the container's baseline)

  bool isScrollContainer(int axis) const { return overflow[axis] >= 2; }
  int span(int axis) const { return line[axis].span(); }
  int rangeStart(int axis) const { return idx0[axis] + 1; }
  int rangeEnd(int axis) const { return idx1[axis]; }
  bool hasAutoBlockMargin() const { return isAuto(margin[2]) || isAuto(margin[3]); }
  bool participatesInBaseline() const {
    bool cyclic = usesPct(size[1]) && (crossesIntrinsic[1] || crossesFlex[1]);
    return alignSelf.keyword == IA_BASELINE && !hasAutoBlockMargin() && !cyclic;
  }
  template <class P>
  bool spansTrackMatching(int axis, const Vec<GridTrack>& tracks, P pred) const {
    for (int i = rangeStart(axis); i < rangeEnd(axis); i++) if (pred(tracks[i])) return true;
    return false;
  }
  Sz<float> marginSums(Opt innerNodeWidth) const { // margins_axis_sums_with_baseline_shims
    return {resolveOrZero(margin[0], 0.f) + resolveOrZero(margin[1], 0.f),
            resolveOrZero(margin[2], innerNodeWidth) + baselineShim + resolveOrZero(margin[3], innerNodeWidth)};
  }
  Sz<float> paddingBorder(Opt basisWidth) const {
    return {resolveOrZero(padding[0], basisWidth) + resolveOrZero(padding[1], basisWidth) + border[0] + border[1],
            resolveOrZero(padding[2], basisWidth) + resolveOrZero(padding[3], basisWidth) + border[2] + border[3]};
  }
  bool isStretchAligned(Align a) const { return a.keyword == IA_STRETCH || (a.keyword == IA_NORMAL && !replaced); }
};

// ---- Measurement: the runtime's callback, batched, with a per-computation cache ----------------------------------
struct Measurer {
  NNGridMeasureFn fn;
  void* context;
  // want: 1 the width, 2 the height, 4 the baseline (the runtime computes only what is asked: a width alone costs no
  // layout at that width); C: the content's height at the known width, its aspect-ratio not applied (ratioMinimum)
  enum { W = 1, H = 2, B = 4, C = 8 };
  struct Entry { SzO known; Avail aw, ah; SzO parent; int want; float w, h, b; };
  Vec<Vec<Entry>> cache; // per item
  Vec<float> req;

  static float enc(Avail a) { return a.kind == Avail::DEF ? std::fmax(a.v, 0.f) : a.kind == Avail::MIN ? -1.f : -2.f; }
  const Entry* find(int item, SzO known, Avail aw, Avail ah, SzO parent, int want) const {
    for (const auto& e : cache[item])
      if (e.known == known && e.aw == aw && e.ah == ah && e.parent == parent && (e.want & want) == want && ((e.want ^ want) & C) == 0) return &e;
    return nullptr;
  }
  struct Request { int item; SzO known; Avail aw, ah; SzO parent; int want; };
  void fetch(const Vec<Request>& requests) {
    Vec<const Request*> todo;
    for (const auto& r : requests)
      if (!find(r.item, r.known, r.aw, r.ah, r.parent, r.want)) todo.push_back(&r);
    if (todo.empty()) return;
    const int n = static_cast<int>(todo.size());
    req.assign(n * NN_GRID_REQUEST_FLOATS, 0.f);
    for (int i = 0; i < n; i++) {
      float* q = &req[i * NN_GRID_REQUEST_FLOATS];
      q[0] = static_cast<float>(todo[i]->item);
      q[1] = todo[i]->known.w ? *todo[i]->known.w : NAN;
      q[2] = todo[i]->known.h ? *todo[i]->known.h : NAN;
      q[3] = enc(todo[i]->aw);
      q[4] = enc(todo[i]->ah);
      q[5] = todo[i]->parent.w ? *todo[i]->parent.w : NAN;
      q[6] = todo[i]->parent.h ? *todo[i]->parent.h : NAN;
      const int want = todo[i]->want;
      q[7] = static_cast<float>(((want & B) ? 1 : 0) | ((want & W) ? 2 : 0) | ((want & H) ? 4 : 0) | ((want & C) ? 8 : 0));
    }
    gBatches++;
    gMeasured += n;
    Vec<float> out(n * NN_GRID_RESULT_FLOATS, NAN);
    fn(context, n, req.data(), out.data()); // nested grids measured from here have their own Measurer
    for (int i = 0; i < n; i++) {
      const int want = todo[i]->want;
      float w = out[i * 3], h = out[i * 3 + 1], b = out[i * 3 + 2];
      if (!(want & W) || !std::isfinite(w) || w < 0) w = (want & W) ? 0.f : NAN; // what was not asked for stays unknown
      if (!(want & H) || !std::isfinite(h) || h < 0) h = (want & H) ? 0.f : NAN;    // (also when the runtime gave it)
      if (!std::isfinite(b)) b = NAN;
      w = std::fmin(w, 1e7f), h = std::fmin(h, 1e7f), b = std::clamp(b, -1e7f, 1e7f); // the cap of every input length
      cache[todo[i]->item].push_back({todo[i]->known, todo[i]->aw, todo[i]->ah, todo[i]->parent, want, w, h, b});
    }
  }
  Entry measure(int item, SzO known, Avail aw, Avail ah, SzO parent, int want) {
    if (const Entry* e = find(item, known, aw, ah, parent, want)) return *e;
    fetch({{item, known, aw, ah, parent, want}});
    return cache[item].back(); // the entry just fetched (a key with a NaN never finds itself again)
  }
};

// The last layout's grid lines (nn_grid_last_lines): per axis the implicit tracks before the explicit grid, the
// explicit tracks, the number of lines, then each line's start edge (the start of the track after it, the end of the
// grid for the last line) and end edge (the end of the track before it, the start for the first line).
std::vector<float> gLines;
void recordLines(const Vec<GridTrack>* tracks, const TrackCounts* counts) {
  gLines.clear();
  for (int a = 0; a < 2; a++) {
    const auto& t = tracks[a];
    const int lines = counts[a].len() + 1;
    gLines.push_back(static_cast<float>(counts[a].neg));
    gLines.push_back(static_cast<float>(counts[a].explicitCount));
    gLines.push_back(static_cast<float>(lines));
    for (int i = 0; i < lines; i++) {
      const size_t g = static_cast<size_t>(2 * i); // the line's gutter; its track follows it
      gLines.push_back(g + 1 < t.size() ? t[g + 1].offset : t[g].offset + t[g].baseSize);
      gLines.push_back(t[g].offset);
    }
  }
}

// ---- Per-item intrinsic sizes (GridItem's methods) ---------------------------------------------------------------
struct Grid; // forward

// An explicit `stretch` (not `normal`) of an item with an aspect-ratio and an auto size in axis `axis` (0 inline, 1
// block): it fills its area there, the ratio not transferring the other axis' size (CSS Align 3 §6.1, Grid §6.2: Chrome;
// WPT grid-aspect-ratio-036). Not with an auto margin in that axis, which turns the stretch off (Grid §11.3: `aspect-square
// self-stretch mt-auto` in a 200 × 100 area is 200 × 200 in Chrome; it was 0 × 0).
// (NN_GRID_TAFFY_EXACT, the differential test's oracle build: Taffy's behaviour, neither this nor `ratioMinimum`)
#ifdef NN_GRID_TAFFY_EXACT
bool stretchesOverRatio(const Item&, int, Align) { return false; }
#else
bool stretchesOverRatio(const Item& it, int axis, Align a) {
  return it.aspectRatio && isAuto(it.size[axis]) && a.keyword == IA_STRETCH && !a.safe && !isAuto(it.margin[2 * axis]) &&
         !isAuto(it.margin[2 * axis + 1]);
}
#endif

// Sizing 4 §5.1: the automatic minimum height of a non-replaced, non-scroll item whose height its aspect-ratio gives is
// its content's height (capped by its max-height): content taller than the ratio's height grows it, as in Chrome
// (`aspect-video` cards in a grid). `ratioHeight`: the ratio's (border-box) height at `width`.
template <class M>
float ratioMinimum(const Item& it, M& m, Opt specifiedH, float width, float ratioHeight, Opt maxH, SzO area) {
#ifdef NN_GRID_TAFFY_EXACT
  return ratioHeight;
#endif
  if (!it.aspectRatio || it.replaced || it.compressible || it.isScrollContainer(1) || !isAuto(it.minSize[1]) || specifiedH ||
      stretchesOverRatio(it, 1, it.alignSelf)) return ratioHeight;
  auto e = m.measure(it.index, SzO{Opt(width), std::nullopt}, Avail::def(width), Avail{Avail::MAX, 0}, area, Measurer::H | Measurer::C);
  return std::fmax(ratioHeight, maxH ? std::fmin(e.h, *maxH) : e.h);
}

SzO knownDimensions(const Item& it, SzO area) {
  Sz<float> margins = it.marginSums(area.w);
  Sz<float> pb = it.paddingBorder(area.w);
  Sz<float> adj = it.contentBox ? pb : Sz<float>{0, 0};
  SzO inherent = aspect({resolveSize(it.size[0], area.w), resolveSize(it.size[1], area.h)}, it.aspectRatio);
  inherent = {oadd(inherent.w, adj.w), oadd(inherent.h, adj.h)};
  SzO stretchArea = {omax(osub(area.w, margins.w), 0.f), omax(osub(area.h, margins.h), 0.f)};
  if (stretchesOverRatio(it, 0, it.justifySelf) && stretchArea.w) inherent.w = stretchArea.w;
  if (stretchesOverRatio(it, 1, it.alignSelf) && stretchArea.h) inherent.h = stretchArea.h;
  SzO minS = aspect({resolveSize(it.minSize[0], area.w), resolveSize(it.minSize[1], area.h)}, it.aspectRatio);
  minS = {oadd(minS.w, adj.w), oadd(minS.h, adj.h)};
  minS = {omax(minS.w ? minS.w : Opt(pb.w), pb.w), omax(minS.h ? minS.h : Opt(pb.h), pb.h)};
  SzO maxS = aspect({resolveSize(it.maxSize[0], area.w), resolveSize(it.maxSize[1], area.h)}, it.aspectRatio);
  maxS = {oadd(maxS.w, adj.w), oadd(maxS.h, adj.h)};
  SzO areaMinusMargins = {omax(osub(area.w, margins.w), 0.f), omax(osub(area.h, margins.h), 0.f)};
  Opt width = inherent.w;
  if (!width && !isAuto(it.margin[0]) && !isAuto(it.margin[1]) && it.isStretchAligned(it.justifySelf)) width = areaMinusMargins.w;
  SzO s = aspect({width, inherent.h}, it.aspectRatio);
  Opt height = s.h;
  if (!height && !isAuto(it.margin[2]) && !isAuto(it.margin[3]) && it.isStretchAligned(it.alignSelf)) height = areaMinusMargins.h;
  s = aspect({s.w, height}, it.aspectRatio);
  return {oclamp(s.w, minS.w, maxS.w), oclamp(s.h, minS.h, maxS.h)};
}

SzO knownDimensionsCached(Item& it, SzO area) {
  if (it.knownCache && it.knownCache->first == area) return it.knownCache->second;
  SzO k = knownDimensions(it, area);
  it.knownCache = std::make_pair(area, k);
  return k;
}

SzO availableMinusMargins(const Item& it, SzO area, SzO avail) {
  if (!avail.w && !avail.h) return avail;
  float mh = resolveOrZero(it.margin[0], area.w) + resolveOrZero(it.margin[1], area.w);
  float mv = resolveOrZero(it.margin[2], area.w) + resolveOrZero(it.margin[3], area.w);
  return {avail.w ? Opt(std::fmax(*avail.w - mh, 0.f)) : avail.w, avail.h ? Opt(std::fmax(*avail.h - mv - it.baselineShim, 0.f)) : avail.h};
}

// The measure request a contribution sends (min: min-content constraint where indefinite, else max-content)
Measurer::Request contributionRequest(Item& it, int axis, SzO area, SzO avail, bool min) {
  SzO known = knownDimensionsCached(it, area);
  SzO a = availableMinusMargins(it, area, avail);
  auto conv = [&](Opt v) { return v ? Avail::def(*v) : Avail{min ? Avail::MIN : Avail::MAX, 0}; };
  return {it.index, known, conv(a.w), conv(a.h), area, axis == 0 ? Measurer::W : Measurer::H};
}

float contribution(Item& it, int axis, Measurer& m, SzO area, SzO avail, bool min) {
  SzO known = knownDimensionsCached(it, area);
  if (axis == 1 && known.w && known.h && it.aspectRatio) { // a height its ratio gives: at least its content's
    Sz<float> adj = it.contentBox ? it.paddingBorder(area.w) : Sz<float>{0, 0};
    return ratioMinimum(it, m, resolveSize(it.size[1], area.h), *known.w, *known.h, oadd(resolveSize(it.maxSize[1], area.h), adj.h), area);
  }
  if (known.get(axis)) return *known.get(axis);
  auto r = contributionRequest(it, axis, area, avail, min);
  auto e = m.measure(r.item, r.known, r.aw, r.ah, r.parent, r.want);
  return axis == 0 ? e.w : e.h;
}

float minContentContributionCached(Item& it, int axis, Measurer& m, SzO area, SzO avail) {
  if (it.minContentCache[axis]) return *it.minContentCache[axis];
  float v = contribution(it, axis, m, area, avail, true);
  it.minContentCache[axis] = v;
  return v;
}
float maxContentContributionCached(Item& it, int axis, Measurer& m, SzO area, SzO avail) {
  if (it.maxContentCache[axis]) return *it.maxContentCache[axis];
  float v = contribution(it, axis, m, area, avail, false);
  it.maxContentCache[axis] = v;
  return v;
}

Opt spannedTrackLimit(const Item& it, int axis, const Vec<GridTrack>& tracks, Opt parent, bool fixedOnly) {
  float sum = 0;
  for (int i = it.rangeStart(axis); i < it.rangeEnd(axis); i++) {
    Opt v = fixedOnly ? definite(tracks[i].maxf, parent) : definiteLimit(tracks[i].maxf, parent);
    if (!v) return std::nullopt;
    sum += *v;
  }
  return sum;
}

float minimumContribution(Item& it, Measurer& m, int axis, const Vec<GridTrack>& tracks, SzO area, SzO inner) {
  Sz<float> pb = it.paddingBorder(area.w);
  Sz<float> adj = it.contentBox ? pb : Sz<float>{0, 0};
  SzO pref = aspect({resolveSize(it.size[0], area.w), resolveSize(it.size[1], area.h)}, it.aspectRatio);
  pref = {oadd(pref.w, adj.w), oadd(pref.h, adj.h)};
  if (Opt size = pref.get(axis)) {
    Len minL = it.minSize[axis], maxL = it.maxSize[axis];
    if (isAuto(minL) && (maxL.tag == T_NONE || isAuto(maxL))) return *size;
    Opt basis = area.get(axis);
    Opt maxBasis = it.replaced ? (basis ? basis : Opt(0.f)) : basis;
    Opt lo = oadd(resolveSize(minL, basis), adj.get(axis)), hi = oadd(resolveSize(maxL, maxBasis), adj.get(axis));
    return *oclamp(size, lo, hi);
  }
  SzO zeroArea = {Opt(area.w.value_or(0.f)), Opt(area.h.value_or(0.f))};
  SzO minS = aspect({resolveSize(it.minSize[0], zeroArea.w), resolveSize(it.minSize[1], zeroArea.h)}, it.aspectRatio);
  if (Opt v = oadd(minS.get(axis), adj.get(axis))) return *v;
  if (it.isScrollContainer(axis)) return 0.f;
  // Automatic minimum size: https://www.w3.org/TR/css-grid-1/#min-size-auto
  bool spansAutoMin = false, anyFr = false;
  for (int i = it.rangeStart(axis); i < it.rangeEnd(axis); i++) {
    spansAutoMin |= behavesAsAuto(tracks[i].minf, inner.get(axis));
    anyFr |= isFr(tracks[i].maxf);
  }
  bool onlyOne = it.rangeEnd(axis) - it.rangeStart(axis) == 1;
  if (!(spansAutoMin && (onlyOne || !anyFr))) return 0.f;
  float v = minContentContributionCached(it, axis, m, area, area);
  if (it.compressible) {
    v = fmin_opt(v, resolveSize(it.size[axis], 0.f));
    v = fmin_opt(v, resolveSize(it.maxSize[axis], 0.f));
  }
  Opt limit = spannedTrackLimit(it, axis, tracks, inner.get(axis), true);
  return limit ? std::fmin(v, std::fmax(*limit, pb.get(axis))) : v;
}

float minimumContributionCached(Item& it, Measurer& m, int axis, const Vec<GridTrack>& tracks, SzO area, SzO inner) {
  if (it.minimumCache[axis]) return *it.minimumCache[axis];
  float v = minimumContribution(it, m, axis, tracks, area, inner);
  it.minimumCache[axis] = v;
  return v;
}

// grid_area_size: the item's area in `axis` when every spanned track is fixed, and the other axis' estimate
SzO gridAreaSize(const Item& it, int axis, const Vec<GridTrack>& axisTracks, const Vec<GridTrack>& other,
                 SzO avail, bool estimateFromBase) {
  SzO size;
  Opt a = 0.f;
  for (int i = it.rangeStart(axis); i < it.rangeEnd(axis) && a; i++) {
    const auto& t = axisTracks[i];
    Opt mn = definite(t.minf, avail.get(axis)), mx = definite(t.maxf, avail.get(axis));
    if (mn && mx && *mn == *mx) a = *a + t.baseSize;
    else a = std::nullopt;
  }
  size.get(axis) = a;
  int o = 1 - axis;
  Opt b = 0.f;
  for (int i = it.rangeStart(o); i < it.rangeEnd(o) && b; i++) {
    const auto& t = other[i];
    Opt est = estimateFromBase ? Opt(t.baseSize) : definite(t.maxf, avail.get(o));
    b = est ? Opt(*b + *est + t.contentAlignmentAdjustment) : std::nullopt;
  }
  size.get(o) = b;
  return size;
}

// ---- Track sizing (CSS Grid 1 §11) --------------------------------------------------------------------------------
struct Sizer {
  Measurer& m;
  int axis;
  Vec<GridTrack>& tracks;
  Vec<GridTrack>& other;
  SzO inner;
  bool estimateFromBase;

  SzO area(Item& it) {
    if (!it.areaCache) it.areaCache = gridAreaSize(it, axis, tracks, other, inner, estimateFromBase);
    return *it.areaCache;
  }
  float minContent(Item& it) {
    SzO a = area(it);
    SzO av = a.with(axis, std::nullopt);
    return minContentContributionCached(it, axis, m, a, av) + it.marginSums(av.w).get(axis);
  }
  float maxContent(Item& it) {
    SzO a = area(it);
    SzO av = a.with(axis, std::nullopt);
    return maxContentContributionCached(it, axis, m, a, av) + it.marginSums(av.w).get(axis);
  }
  float minimum(Item& it) {
    SzO a = area(it);
    SzO av = a.with(axis, std::nullopt);
    return minimumContributionCached(it, m, axis, tracks, a, inner) + it.marginSums(av.w).get(axis);
  }
  // Batching: the min-/max-content measurements the single-span step will ask for, in one callback. Only warms the
  // measure cache: the items' own caches (Taffy's, whose fill order shows in results) are left as they are.
  void prefetch(Vec<Item*>& batch) {
    Vec<Measurer::Request> reqs;
    for (Item* it : batch) {
      const GridTrack& t = tracks[it->idx0[axis] + 1];
      bool wantMin = t.hasIntrinsicSizingFunction() && !it->minContentCache[axis];
      bool wantMax = (isMaxContent(t.minf) || isMaxContentAlike(t.maxf) || (usesPct(t.maxf) && !inner.get(axis))) && !it->maxContentCache[axis];
      if (!wantMin && !wantMax) continue;
      SzO a = it->areaCache ? *it->areaCache : gridAreaSize(*it, axis, tracks, other, inner, estimateFromBase);
      if (knownDimensions(*it, a).get(axis)) continue;
      SzO av = a.with(axis, std::nullopt);
      SzO known = knownDimensions(*it, a);
      for (int k = 0; k < 2; k++) {
        if (!(k ? wantMax : wantMin)) continue;
        SzO am = availableMinusMargins(*it, a, av);
        auto conv = [&](Opt v) { return v ? Avail::def(*v) : Avail{k ? Avail::MAX : Avail::MIN, 0}; };
        reqs.push_back({it->index, known, conv(am.w), conv(am.h), a, axis == 0 ? Measurer::W : Measurer::H});
      }
    }
    if (reqs.size() > 1) m.fetch(reqs);
  }
};

void flushBase(Vec<GridTrack>& tracks) {
  for (auto& t : tracks) { t.baseSize += t.baseSizePlannedIncrease; t.baseSizePlannedIncrease = 0; }
}
void flushGrowth(Vec<GridTrack>& tracks, bool setInfinitelyGrowable) {
  for (auto& t : tracks) {
    if (t.growthLimitPlannedIncrease > 0) {
      t.growthLimit = t.growthLimit == INF ? t.baseSize + t.growthLimitPlannedIncrease : t.growthLimit + t.growthLimitPlannedIncrease;
      t.infinitelyGrowable = setInfinitelyGrowable;
    } else {
      t.infinitelyGrowable = false;
    }
    t.growthLimitPlannedIncrease = 0;
  }
}

template <class Affected, class Proportion, class Property, class Limit>
float distributeUpToLimits(float space, GridTrack* tracks, int n, Affected affected, Proportion proportion, Property property, Limit limit) {
  const float THRESHOLD = 0.01f;
  for (int iter = 0; iter < n + 1; iter++) {
    if (!(space > THRESHOLD)) break;
    float sum = 0;
    for (int i = 0; i < n; i++) {
      GridTrack& t = tracks[i];
      if (property(t) + t.itemIncurredIncrease < limit(t) && affected(t)) sum += proportion(t);
    }
    if (sum == 0) break;
    float minIncreaseLimit = INF;
    bool any = false;
    for (int i = 0; i < n; i++) {
      GridTrack& t = tracks[i];
      if (property(t) + t.itemIncurredIncrease < limit(t) && affected(t)) {
        float v = (limit(t) - property(t) - t.itemIncurredIncrease) / proportion(t);
        if (!any || v < minIncreaseLimit || std::isnan(minIncreaseLimit)) minIncreaseLimit = v;
        any = true;
      }
    }
    float inc = std::fmin(minIncreaseLimit, space / sum);
    for (int i = 0; i < n; i++) {
      GridTrack& t = tracks[i];
      if (!affected(t)) continue;
      float increase = inc * proportion(t);
      if (increase > 0 && property(t) + t.itemIncurredIncrease + increase <= limit(t) + THRESHOLD) {
        t.itemIncurredIncrease += increase;
        space -= increase;
      }
    }
  }
  return space;
}

enum Contribution { MINIMUM, MAXIMUM };

template <class Affected, class Limit>
void distributeToBaseInner(float space, GridTrack* tracks, int n, Affected affected, bool proportional, Limit limit, Contribution type) {
  bool any = false;
  for (int i = 0; i < n; i++) any |= affected(tracks[i]);
  if (space == 0 || !any) return;
  auto proportion = [&](const GridTrack& t) { return proportional ? t.flexFactor() : 1.f; };
  auto base = [](const GridTrack& t) { return t.baseSize; };
  float sizes = 0;
  for (int i = 0; i < n; i++) sizes += tracks[i].baseSize;
  float extra = std::fmax(0.f, space - sizes);
  extra = distributeUpToLimits(extra, tracks, n, affected, proportion, base, limit);
  if (extra > 0.000001f) {
    auto filter = [type](const GridTrack& t) { return type == MINIMUM ? isIntrinsic(t.maxf) : isMaxOrFitContent(t.maxf); };
    int count = 0;
    for (int i = 0; i < n; i++) if (affected(tracks[i]) && filter(tracks[i])) count++;
    bool all = count == 0;
    distributeUpToLimits(extra, tracks, n, [&](const GridTrack& t) { return affected(t) && (all || filter(t)); }, proportion, base,
                         [](const GridTrack& t) { return t.fitContentLimit; });
  }
  for (int i = 0; i < n; i++) {
    GridTrack& t = tracks[i];
    if (t.itemIncurredIncrease > t.baseSizePlannedIncrease) t.baseSizePlannedIncrease = t.itemIncurredIncrease;
    t.itemIncurredIncrease = 0;
  }
}

template <class Affected, class Limit>
void distributeToBase(bool isFlex, float space, GridTrack* tracks, int n, Affected affected, Limit limit, Contribution type) {
  if (isFlex) {
    auto filter = [&](const GridTrack& t) { return t.isFlexible() && affected(t); };
    float sum = 0;
    for (int i = 0; i < n; i++) if (filter(tracks[i])) sum += tracks[i].flexFactor();
    distributeToBaseInner(space, tracks, n, filter, sum > 0, limit, type);
  } else {
    distributeToBaseInner(space, tracks, n, affected, false, limit, type);
  }
}

template <class Affected>
void distributeToGrowth(float space, GridTrack* tracks, int n, Affected affected) {
  int count = 0;
  for (int i = 0; i < n; i++) if (affected(tracks[i])) count++;
  if (space == 0 || count == 0) return;
  auto glOrBase = [](const GridTrack& t) { return t.growthLimit == INF ? t.baseSize : t.growthLimit; };
  float sizes = 0;
  for (int i = 0; i < n; i++) sizes += glOrBase(tracks[i]);
  float extra = std::fmax(0.f, space - sizes);
  auto one = [](const GridTrack&) { return 1.f; };
  auto fit = [](const GridTrack& t) { return t.fitContentLimit; };
  extra = distributeUpToLimits(extra, tracks, n, [&](const GridTrack& t) { return affected(t) && (t.infinitelyGrowable || t.growthLimit == INF); },
                               one, glOrBase, fit);
  if (extra > 0) distributeUpToLimits(extra, tracks, n, affected, one, glOrBase, fit);
  for (int i = 0; i < n; i++) {
    GridTrack& t = tracks[i];
    if (t.itemIncurredIncrease > t.growthLimitPlannedIncrease) t.growthLimitPlannedIncrease = t.itemIncurredIncrease;
    t.itemIncurredIncrease = 0;
  }
}

float crossedFlexFactorSum(const GridTrack* tracks, int n) {
  float s = 0;
  for (int i = 0; i < n; i++) if (tracks[i].isFlexible()) s += tracks[i].flexFactor();
  return s;
}

// 11.5 Resolve Intrinsic Track Sizes
void resolveIntrinsicTrackSizes(Sizer& sz, Vec<Item>& allItems, Avail axisAvail) {
  const int axis = sz.axis;
  auto& tracks = sz.tracks;
  const Opt innerAxis = sz.inner.get(axis);
  Vec<Item*> front, back;
  bool needsSort = false;
  for (auto& it : allItems) {
    if (it.crossesFlex[axis]) back.push_back(&it);
    else { needsSort |= it.span(axis) > 1; front.push_back(&it); }
  }
  if (needsSort) std::stable_sort(front.begin(), front.end(), [axis](Item* a, Item* b) { return a->span(axis) < b->span(axis); });
  std::reverse(back.begin(), back.end()); // FrontBackVecBuilder pushes the back from the end
  Vec<Item*> items = front;
  items.insert(items.end(), back.begin(), back.end());

  size_t offset = 0;
  bool currentIsFlex = false;
  while (!currentIsFlex && offset < items.size()) {
    int currentSpan = items[offset]->span(axis);
    currentIsFlex = items[offset]->crossesFlex[axis];
    size_t next = items.size();
    if (!currentIsFlex)
      for (size_t i = offset; i < items.size(); i++)
        if (items[i]->crossesFlex[axis] || items[i]->span(axis) > currentSpan) { next = i; break; }
    Vec<Item*> batch(items.begin() + offset, items.begin() + next);
    offset = next;
    const bool isFlex = currentIsFlex;
    const int batchSpan = batch[0]->span(axis);

    if (!isFlex && batchSpan == 1) {
      sz.prefetch(batch);
      for (Item* it : batch) {
        int ti = it->idx0[axis] + 1;
        GridTrack& track = tracks[ti];
        float nb;
        if (isMinContent(track.minf)) nb = std::fmax(track.baseSize, sz.minContent(*it));
        else if (isMaxContent(track.minf)) nb = std::fmax(track.baseSize, sz.maxContent(*it));
        else if (behavesAsAuto(track.minf, innerAxis)) {
          float space;
          if (axisAvail.kind != Avail::DEF && !it->isScrollContainer(axis)) {
            float minimum = sz.minimum(*it), minContent = sz.minContent(*it);
            Opt limit = definiteLimit(track.maxf, innerAxis);
            space = std::fmax(fmin_opt(minContent, limit), minimum);
          } else {
            space = sz.minimum(*it);
          }
          nb = std::fmax(track.baseSize, space);
        } else nb = track.baseSize;
        tracks[ti].baseSize = nb;
#ifdef NN_GRID_DEBUG
        std::fprintf(stderr, "  item %d axis %d track %d: base %g (min tag %d)\n", it->index, axis, ti, nb, track.minf.tag);
#endif

        GridTrack& t2 = tracks[ti];
        Len maxf = t2.maxf;
        float fitLimitV = t2.fitContentLimit;
        Opt minC = t2.hasIntrinsicSizingFunction() ? Opt(sz.minContent(*it)) : std::nullopt;
        Opt planned;
        if (isFitContent(maxf)) {
          float maxC = std::fmin(sz.maxContent(*it), fitLimitV);
          planned = (minC && !it->isScrollContainer(axis)) ? std::fmax(*minC, maxC) : maxC;
        } else if (isMaxContentAlike(maxf) || (usesPct(maxf) && !innerAxis)) {
          planned = sz.maxContent(*it);
        } else if (isIntrinsic(maxf)) {
          planned = minC;
        }
        if (planned) tracks[ti].growthLimitPlannedIncrease = std::fmax(tracks[ti].growthLimitPlannedIncrease, *planned);
      }
      for (auto& t : tracks) {
        if (t.growthLimitPlannedIncrease > 0) t.growthLimit = t.growthLimit == INF ? t.growthLimitPlannedIncrease : std::fmax(t.growthLimit, t.growthLimitPlannedIncrease);
        t.infinitelyGrowable = false;
        t.growthLimitPlannedIncrease = 0;
        if (t.growthLimit < t.baseSize) t.growthLimit = t.baseSize;
      }
      continue;
    }

    auto spanned = [&](Item* it) { return std::make_pair(&tracks[it->rangeStart(axis)], it->rangeEnd(axis) - it->rangeStart(axis)); };

    // 1. For intrinsic minimums
    for (Item* it : batch) {
      if (!it->crossesIntrinsic[axis]) continue;
      float space;
      if (axisAvail.kind != Avail::DEF && !it->isScrollContainer(axis)) {
        float minimum = sz.minimum(*it), minContent = sz.minContent(*it);
        Opt limit = spannedTrackLimit(*it, axis, tracks, innerAxis, false);
        float limited = std::fmax(fmin_opt(minContent, limit), minimum);
        if (isFlex) {
          auto [p, n] = spanned(it);
          float inflexible = 0;
          for (int i = 0; i < n; i++) if (!p[i].isFlexible()) inflexible += p[i].baseSize;
          float scale = std::fmin(crossedFlexFactorSum(p, n), 1.f);
          float excess = std::fmax(limited - inflexible, 0.f);
          space = std::fmax(minimum, inflexible + excess * scale);
        } else space = limited;
      } else space = sz.minimum(*it);
      auto [p, n] = spanned(it);
      if (space > 0) {
        auto intrinsicMin = [&](const GridTrack& t) { return !definite(t.minf, innerAxis); };
        if (it->isScrollContainer(axis)) distributeToBase(isFlex, space, p, n, intrinsicMin, [](const GridTrack& t) { return t.fitContentLimitedGrowthLimit(); }, MINIMUM);
        else distributeToBase(isFlex, space, p, n, intrinsicMin, [](const GridTrack& t) { return t.growthLimit; }, MINIMUM);
      }
    }
    flushBase(tracks);

    // 2. For content-based minimums
    auto minOrMax = [](const GridTrack& t) { return isMinOrMaxContent(t.minf); };
    for (Item* it : batch) {
      if (!it->spansTrackMatching(axis, tracks, minOrMax)) continue;
      float space = sz.minContent(*it);
      auto [p, n] = spanned(it);
      if (space > 0) {
        if (it->isScrollContainer(axis)) distributeToBase(isFlex, space, p, n, minOrMax, [](const GridTrack& t) { return t.fitContentLimitedGrowthLimit(); }, MINIMUM);
        else distributeToBase(isFlex, space, p, n, minOrMax, [](const GridTrack& t) { return t.growthLimit; }, MINIMUM);
      }
    }
    flushBase(tracks);

    // 3. For max-content minimums
    auto maxContentMin = [](const GridTrack& t) { return isMaxContent(t.minf); };
    if (axisAvail.kind == Avail::MAX) {
      auto autoMin = [](const GridTrack& t) { return isAuto(t.minf) && !isMinContent(t.maxf); };
      for (Item* it : batch) {
        if (!it->spansTrackMatching(axis, tracks, [&](const GridTrack& t) { return autoMin(t) || maxContentMin(t); })) continue;
        float maxC = sz.maxContent(*it);
        Opt limit = spannedTrackLimit(*it, axis, tracks, innerAxis, false);
        float space = fmin_opt(maxC, limit);
        auto [p, n] = spanned(it);
        if (isFlex) {
          float inflexible = 0;
          for (int i = 0; i < n; i++) if (!p[i].isFlexible()) inflexible += p[i].baseSize;
          float scale = std::fmin(crossedFlexFactorSum(p, n), 1.f);
          space = inflexible + std::fmax(space - inflexible, 0.f) * scale;
        }
        if (space > 0) {
          bool anyMaxContentMin = false;
          for (int i = 0; i < n; i++) anyMaxContentMin |= maxContentMin(p[i]);
          if (anyMaxContentMin) distributeToBase(isFlex, space, p, n, maxContentMin, [](const GridTrack&) { return INF; }, MAXIMUM);
          else distributeToBase(isFlex, space, p, n, autoMin, [](const GridTrack& t) { return t.fitContentLimitedGrowthLimit(); }, MAXIMUM);
        }
      }
      flushBase(tracks);
    }

    // In all cases, max-content minimums from max-content contributions
    for (Item* it : batch) {
      if (!it->spansTrackMatching(axis, tracks, maxContentMin)) continue;
      float space = sz.maxContent(*it);
      auto [p, n] = spanned(it);
      if (space > 0) distributeToBase(isFlex, space, p, n, maxContentMin, [](const GridTrack& t) { return t.growthLimit; }, MAXIMUM);
    }
    flushBase(tracks);

    // 4.
    for (auto& t : tracks) if (t.growthLimit < t.baseSize) t.growthLimit = t.baseSize;

    if (!isFlex) {
      // 5. For intrinsic maximums
      auto intrinsicMax = [innerAxis](const GridTrack& t) { return !hasDefinite(t.maxf, innerAxis); };
      for (Item* it : batch) {
        if (!it->spansTrackMatching(axis, tracks, intrinsicMax)) continue;
        float space = sz.minContent(*it);
        auto [p, n] = spanned(it);
        if (space > 0) distributeToGrowth(space, p, n, intrinsicMax);
      }
      flushGrowth(tracks, true);
      // 6. For max-content maximums
      auto maxContentMax = [innerAxis](const GridTrack& t) { return isMaxContentAlike(t.maxf) || (usesPct(t.maxf) && !innerAxis); };
      for (Item* it : batch) {
        if (!it->spansTrackMatching(axis, tracks, maxContentMax)) continue;
        float space = sz.maxContent(*it);
        auto [p, n] = spanned(it);
        if (space > 0) distributeToGrowth(space, p, n, maxContentMax);
      }
      flushGrowth(tracks, false);
    }
  }
  // Step 5: infinite growth limits become the base size
  for (auto& t : tracks) if (t.growthLimit == INF) t.growthLimit = t.baseSize;
}

// 11.7.1 Find the Size of an fr
float findSizeOfFr(const GridTrack* tracks, int n, float spaceToFill) {
  if (spaceToFill == 0) return 0;
  float hyp = INF, prev;
  for (int iter = 0; iter < n + 1; iter++) {
    float used = 0, sum = 0;
    for (int i = 0; i < n; i++) {
      const auto& t = tracks[i];
      if (isFr(t.maxf) && t.maxf.v * hyp >= t.baseSize) sum += t.maxf.v;
      else used += t.baseSize;
    }
    prev = hyp;
    hyp = (spaceToFill - used) / std::fmax(sum, 1.f);
    bool valid = true;
    for (int i = 0; i < n && valid; i++) {
      const auto& t = tracks[i];
      if (isFr(t.maxf)) valid = t.maxf.v * hyp >= t.baseSize || t.maxf.v * prev < t.baseSize;
    }
    if (valid) break;
  }
  return hyp;
}

void trackSizingAlgorithm(Measurer& m, int axis, Opt axisMin, Opt axisMax, Align axisAlignment, Align otherAlignment,
                          Sz<Avail> availGrid, SzO inner, Vec<GridTrack>& tracks, Vec<GridTrack>& other,
                          Vec<Item>& items, bool estimateFromBase, bool hasBaselineItem) {
  // 11.4 Initialise Track sizes
  Opt pctBasis = inner.get(axis) ? inner.get(axis) : axisMin;
  for (auto& t : tracks) {
    t.baseSize = definite(t.minf, pctBasis).value_or(0.f);
    t.growthLimit = definite(t.maxf, pctBasis).value_or(INF);
    if (t.growthLimit < t.baseSize) t.growthLimit = t.baseSize;
  }
  const Opt innerAxis = inner.get(axis);
  for (auto& t : tracks) t.fitContentLimit = fitLimit(t.maxf, innerAxis).value_or(INF);

  // 11.5.1 Shim item baselines (rows of items with align-self: baseline, inline axis only)
  if (hasBaselineItem && axis == 0) {
    Vec<Item*> sorted;
    for (auto& it : items) sorted.push_back(&it);
    std::stable_sort(sorted.begin(), sorted.end(), [](Item* a, Item* b) { return a->line[1].start < b->line[1].start; });
    size_t i = 0;
    while (i < sorted.size()) {
      size_t j = i;
      while (j < sorted.size() && sorted[j]->line[1].start == sorted[i]->line[1].start) j++;
      int count = 0;
      for (size_t k = i; k < j; k++) count += sorted[k]->participatesInBaseline();
      if (count > 1) {
        for (size_t k = i; k < j; k++) {
          Item* it = sorted[k];
          if (!it->participatesInBaseline()) continue;
          auto e = m.measure(it->index, SzO{}, Avail{Avail::MIN, 0}, Avail{Avail::MIN, 0}, inner, Measurer::W | Measurer::H | Measurer::B);
          it->baseline = std::isnan(e.b) ? e.h : e.b;
          it->hasBaseline = true;
        }
        float rowMax = -INF;
        for (size_t k = i; k < j; k++)
          if (sorted[k]->participatesInBaseline()) rowMax = std::fmax(rowMax, sorted[k]->baseline + resolveOrZero(sorted[k]->margin[2], inner.w));
        for (size_t k = i; k < j; k++) {
          Item* it = sorted[k];
          if (!it->participatesInBaseline()) continue;
          it->baselineShim = rowMax - (it->baseline + resolveOrZero(it->margin[2], inner.w));
          it->knownCache.reset();
        }
      }
      i = j;
    }
  }

  // All tracks fixed and final: nothing to size
  bool allFixed = true;
  for (auto& t : tracks)
    if (!(t.baseSize == t.growthLimit && definite(t.minf, pctBasis))) { allFixed = false; break; }
  if (allFixed) {
#ifdef NN_GRID_DEBUG
    std::fprintf(stderr, "axis %d all fixed\n", axis);
#endif
    return;
  }

  // Content alignment gutter adjustment in the other axis
  float adjust = 0;
  if (other.size() > 1) {
    int outer = 0, innerW = 0;
    switch (otherAlignment.keyword) {
      case CA_START: case CA_FLEX_START: case CA_END: case CA_FLEX_END: case CA_CENTER: outer = 1; break;
      case CA_SPACE_AROUND: outer = 1; innerW = 2; break;
      case CA_SPACE_EVENLY: outer = 1; innerW = 1; break;
      case CA_SPACE_BETWEEN: innerW = 1; break;
      default: break;
    }
    if (innerW != 0 && inner.get(1 - axis)) {
      float sum = 0;
      bool all = true;
      for (auto& t : other) {
        Opt est = estimateFromBase ? Opt(t.baseSize) : definite(t.maxf, inner.get(1 - axis));
        if (!est) { all = false; break; }
        sum += *est;
      }
      float free = all ? std::fmax(0.f, *inner.get(1 - axis) - sum) : 0.f;
      int weighted = static_cast<int>((other.size() - 3) / 2) * innerW + 2 * outer;
      if (weighted > 0) adjust = free / static_cast<float>(weighted) * static_cast<float>(innerW);
    }
  }
  if (other.size() > 3)
    for (size_t i = 2; i < other.size(); i += 2) other[i].contentAlignmentAdjustment = adjust;

  Sizer sz{m, axis, tracks, other, inner, estimateFromBase};
  resolveIntrinsicTrackSizes(sz, items, availGrid.get(axis));
#ifdef NN_GRID_DEBUG
  std::fprintf(stderr, "axis %d intrinsic:", axis);
  for (size_t i = 1; i < tracks.size(); i += 2) std::fprintf(stderr, " %g/%g", tracks[i].baseSize, tracks[i].growthLimit);
  std::fprintf(stderr, "\n");
#endif

  // 11.6 Maximise Tracks
  {
    float used = 0;
    for (auto& t : tracks) used += t.baseSize;
    float free = availGrid.get(axis).freeSpace(used);
    if (free == INF) {
      for (auto& t : tracks) t.baseSize = t.growthLimit;
    } else if (free > 0) {
      distributeUpToLimits(free, tracks.data(), static_cast<int>(tracks.size()), [](const GridTrack&) { return true; },
                           [](const GridTrack&) { return 1.f; }, [](const GridTrack& t) { return t.baseSize; },
                           [](const GridTrack& t) { return t.fitContentLimitedGrowthLimit(); });
      for (auto& t : tracks) { t.baseSize += t.itemIncurredIncrease; t.itemIncurredIncrease = 0; }
    }
  }

  Avail expansion = innerAxis ? Avail::def(*innerAxis)
                              : (availGrid.get(axis).kind == Avail::MIN && axis == 0 ? Avail{Avail::MIN, 0} : Avail{Avail::MAX, 0});

  // 11.7 Expand Flexible Tracks
  {
    float flexFraction = 0;
    const int n = static_cast<int>(tracks.size());
    if (expansion.kind == Avail::DEF) {
      float used = 0;
      for (auto& t : tracks) used += t.baseSize;
      flexFraction = expansion.v - used <= 0 ? 0.f : findSizeOfFr(tracks.data(), n, expansion.v);
    } else if (expansion.kind == Avail::MAX) {
      float a = 0;
      bool anyA = false;
      for (auto& t : tracks)
        if (isFr(t.maxf)) {
          float f = t.flexFactor();
          float v = f > 1 ? t.baseSize / f : t.baseSize;
          a = anyA ? std::fmax(a, v) : v;
          anyA = true;
        }
      float b = 0;
      bool anyB = false;
      for (auto& it : items) {
        if (!it.crossesFlex[axis]) continue;
        float maxC = sz.maxContent(it);
        float v = findSizeOfFr(&tracks[it.rangeStart(axis)], it.rangeEnd(axis) - it.rangeStart(axis), maxC);
        b = anyB ? std::fmax(b, v) : v;
        anyB = true;
      }
      flexFraction = std::fmax(a, b);
      float hypothetical = 0;
      for (auto& t : tracks) hypothetical += isFr(t.maxf) ? std::fmax(t.baseSize, t.maxf.v * flexFraction) : t.baseSize;
      float lo = axisMin.value_or(0.f), hi = axisMax.value_or(INF);
      if (hypothetical < lo) flexFraction = findSizeOfFr(tracks.data(), n, lo);
      else if (hypothetical > hi) flexFraction = findSizeOfFr(tracks.data(), n, hi);
    }
    for (auto& t : tracks)
      if (isFr(t.maxf)) t.baseSize = std::fmax(t.baseSize, t.maxf.v * flexFraction);
  }

  // 11.8 Stretch auto Tracks
  if (axisAlignment.keyword == CA_STRETCH && !axisAlignment.safe) {
    int autos = 0;
    float used = 0;
    for (auto& t : tracks) { autos += isAuto(t.maxf); used += t.baseSize; }
    if (autos > 0) {
      float free = expansion.kind == Avail::DEF ? expansion.freeSpace(used) : (axisMin ? *axisMin - used : 0.f);
      if (free > 0)
        for (auto& t : tracks) if (isAuto(t.maxf)) t.baseSize += free / static_cast<float>(autos);
    }
  }
}

// ---- Explicit grid ------------------------------------------------------------------------------------------------
std::pair<int, int> explicitGridSize(const Template& tpl, Len gap, Opt autoFitSize, bool maxRepetitionsThatDoNotOverflow) {
  if (tpl.empty()) return {0, 0};
  for (auto& c : tpl) if (c.kind != 0 && c.tracks.empty()) return {0, 0};
  long nonAuto = 0;
  int autoReps = 0;
  bool allFixed = true;
  for (auto& c : tpl) {
    if (c.kind == 0) nonAuto += 1;
    else autoReps++;
    for (auto& t : c.tracks) allFixed &= hasFixedComponent(t);
  }
  nonAuto = std::min<long>(nonAuto, MAX_GRID_TRACKS);
  if (!(autoReps == 0 || (autoReps == 1 && allFixed))) return {0, 0};
  if (autoReps == 0) return {0, static_cast<int>(nonAuto)};

  long insertion = 0;
  const Component* rep = nullptr;
  for (auto& c : tpl) {
    if (c.kind == 0) insertion++;
    else { rep = &c; break; }
  }
  const int repCount = static_cast<int>(std::min<size_t>(rep->tracks.size(), UINT16_MAX));
  long reps = 1;
  if (autoFitSize) {
    const float size = *autoFitSize;
    auto value = [&](const TrackFn& t) {
      Opt mx = definite(t.max, size), mn = definite(t.min, size);
      return mx ? *omax(mx, mn) : mn.value_or(0.f);
    };
    float nonRepeating = 0;
    for (auto& c : tpl) if (c.kind == 0) nonRepeating += value(c.tracks[0]);
    float gapSize = resolveOrZero(gap, size);
    float perRep = 0;
    // CSS Grid §7.2.3.2: "the UA must floor the track size to a UA-specified value to avoid division by zero. It is
    // suggested that this floor be 1px" (Blink does). Taffy does not: zero-size tracks repeat up to the 10,000-track
    // limit (found by the fuzzer: 0.8 s for one layout). NN_GRID_TAFFY_EXACT keeps Taffy's behaviour for the oracle.
#ifdef NN_GRID_TAFFY_EXACT
    for (auto& t : rep->tracks) perRep += value(t);
#else
    for (auto& t : rep->tracks) perRep += std::fmax(value(t), 1.f);
#endif
    float first = nonRepeating + perRep + static_cast<float>(std::max<long>(nonAuto + repCount - 1, 0)) * gapSize;
    if (first > size) reps = 1;
    else {
      float perRepUsed = perRep + static_cast<float>(repCount) * gapSize;
      float fit = (size - first) / perRepUsed;
      double r = maxRepetitionsThatDoNotOverflow ? std::floor(static_cast<double>(fit)) : std::ceil(static_cast<double>(fit));
      if (std::isnan(r) || r < 0) r = 0; // as-casts from f32 saturate (NaN -> 0)
      reps = static_cast<long>(std::min(r, 4294967295.0)) + 1;
    }
  }
  long remaining = std::max<long>(MAX_GRID_TRACKS - insertion, 0);
  if (remaining == 0) reps = 0;
  else reps = std::clamp<long>(reps, 1, (remaining + repCount - 1) / repCount);
  long count = std::min<long>(nonAuto + static_cast<long>(repCount) * reps, MAX_GRID_TRACKS);
  return {static_cast<int>(reps), static_cast<int>(count)};
}

void initializeTracks(Vec<GridTrack>& tracks, TrackCounts counts, const Template& tpl, const Vec<TrackFn>& autoTracks,
                      Len gap, int autoRepetitions, const Occupancy& occ, int axis) {
  tracks.clear();
  tracks.reserve(counts.len() * 2 + 1);
  tracks.push_back(GridTrack::gutterOf(gap));
  const TrackFn AUTO{{T_AUTO, 0}, {T_AUTO, 0}};
  auto implicit = [&](int count, size_t offset) {
    for (int i = 0; i < count; i++) {
      TrackFn f = autoTracks.empty() ? AUTO : autoTracks[(offset + i) % autoTracks.size()];
      tracks.push_back(GridTrack::track(f));
      tracks.push_back(GridTrack::gutterOf(gap));
    }
  };
  if (counts.neg > 0) implicit(counts.neg, autoTracks.empty() ? 0 : autoTracks.size() - counts.neg % autoTracks.size());
  int current = counts.neg;
  const int limit = counts.neg + counts.explicitCount;
  if (counts.explicitCount > 0) {
    for (auto& c : tpl) {
      if (c.kind == 0) {
        if (current < limit) {
          tracks.push_back(GridTrack::track(c.tracks[0]));
          tracks.push_back(GridTrack::gutterOf(gap));
          current++;
        }
        continue;
      }
      size_t n = std::min<size_t>(c.tracks.size() * static_cast<size_t>(autoRepetitions), static_cast<size_t>(std::max(limit - current, 0)));
      for (size_t i = 0; i < n; i++) {
        GridTrack t = GridTrack::track(c.tracks[i % c.tracks.size()]);
        GridTrack g = GridTrack::gutterOf(gap);
        if (c.kind == 2 && !occ.isOccupied(axis, current)) { t.collapse(); g.collapse(); }
        tracks.push_back(t);
        tracks.push_back(g);
        current++;
      }
      if (c.kind == 2 && current == counts.len()) {
        for (auto it = tracks.rbegin(); it != tracks.rend(); ++it) {
          if (!it->gutter && !it->collapsed) break;
          it->collapse();
        }
      }
    }
  }
  int gridAreaTracks = counts.neg + counts.explicitCount - current;
  implicit(counts.pos + gridAreaTracks, 0);
  tracks.front().collapse();
  tracks.back().collapse();
}

// ---- Alignment helpers --------------------------------------------------------------------------------------------
int alignmentFallback(float free, int numItems, Align a) {
  int k = a.keyword == CA_NORMAL ? CA_STRETCH : a.keyword;
  bool safe = a.safe;
  if (numItems <= 1 || free <= 0) {
    if (k == CA_STRETCH || k == CA_SPACE_BETWEEN) { k = CA_FLEX_START; safe = true; }
    else if (k == CA_SPACE_AROUND || k == CA_SPACE_EVENLY) { k = CA_CENTER; safe = true; }
  }
  if (free <= 0 && safe) k = CA_START;
  return k;
}

float alignmentOffset(float free, int numItems, int k, bool isFirst) {
  if (isFirst) {
    switch (k) {
      case CA_END: case CA_FLEX_END: return free;
      case CA_CENTER: return free / 2;
      case CA_SPACE_AROUND: return free >= 0 ? free / static_cast<float>(numItems) / 2 : free / 2;
      case CA_SPACE_EVENLY: return free >= 0 ? free / static_cast<float>(numItems + 1) : free / 2;
      default: return 0;
    }
  }
  free = std::fmax(free, 0.f);
  switch (k) {
    case CA_SPACE_BETWEEN: return free / static_cast<float>(numItems - 1);
    case CA_SPACE_AROUND: return free / static_cast<float>(numItems);
    case CA_SPACE_EVENLY: return free / static_cast<float>(numItems + 1);
    default: return 0;
  }
}

void alignTracks(float contentSize, Vec<GridTrack>& tracks, Align style) {
  float used = 0;
  for (auto& t : tracks) used += t.baseSize;
  float free = contentSize - used;
  int num = 0;
  for (size_t i = 1; i < tracks.size(); i += 2) num += !tracks[i].collapsed;
  int k = alignmentFallback(free, num, style);
  float total = num == 0 ? alignmentOffset(free, num, k, true) : 0.f;
  bool seen = false;
  for (size_t i = 0; i < tracks.size(); i++) {
    bool isTrack = i % 2 == 1 && !tracks[i].collapsed;
    float off = isTrack ? alignmentOffset(free, num, k, !seen) : 0.f;
    tracks[i].offset = total + off;
    total += off + tracks[i].baseSize;
    if (isTrack) seen = true;
  }
}

// align_item_within_area: returns the border-box start and the resolved start margin
float alignWithinArea(float start, float end, Align a, float size, Opt marginStart, Opt marginEnd, float shim) {
  float nonAutoStart = marginStart.value_or(0.f) + shim, nonAutoEnd = marginEnd.value_or(0.f);
  float area = std::fmax(end - start, 0.f);
  float free = std::fmax(area - size - nonAutoStart - nonAutoEnd, 0.f);
  int autos = !marginStart + !marginEnd;
  float autoSize = autos ? free / static_cast<float>(autos) : 0.f;
  float rStart = marginStart.value_or(autoSize) + shim, rEnd = marginEnd.value_or(autoSize);
  bool overflows = size + nonAutoStart + nonAutoEnd > area;
  int k = a.safe && overflows ? IA_START : a.keyword;
  float off;
  switch (k) {
    case IA_END: case IA_FLEX_END: case IA_SELF_END: off = area - size - rEnd; break;
    case IA_CENTER: off = (area - size + rStart - rEnd) / 2; break;
    default: off = rStart; break;
  }
  return start + off;
}

// ---- Parsing ------------------------------------------------------------------------------------------------------
struct Reader {
  const float* p;
  int len, pos = 0;
  bool ok = true;
  float next() {
    if (pos >= len) { ok = false; return 0; }
    return p[pos++];
  }
};

inline float finiteOr(float v, float fallback) { return std::isfinite(v) ? v : fallback; }

Len decodeLen(float tag, float value, bool allowNegative = false) {
  int t = toInt(tag, 0);
  if (t < T_AUTO || t > T_NONE) t = T_AUTO;
  Len l{static_cast<uint8_t>(t), finiteOr(value, 0)};
  if (!allowNegative && (t == T_PX || t == T_PCT || t == T_FR || t == T_FITPX || t == T_FITPCT)) l.v = std::fmax(l.v, 0.f);
  if (t == T_PX || t == T_FITPX) l.v = std::clamp(l.v, -1e7f, 1e7f); // a negative one: a margin
  if (t == T_PCT || t == T_FITPCT || t == T_FR) l.v = std::clamp(l.v, -1e5f, 1e5f);
  if (t == T_FR && l.v > 0) l.v = std::fmax(l.v, 1e-6f); // space is shared in proportion to it: a sum over 1e-6 stays finite
  return l;
}

TrackFn decodeTrack(Reader& r) {
  float a = r.next(), b = r.next(), c = r.next(), d = r.next();
  TrackFn t{decodeLen(a, b), decodeLen(c, d)};
  // a minimum cannot be flexible or fit-content (treated as auto); a maximum cannot be `none`
  if (t.min.tag == T_FR || isFitContent(t.min) || t.min.tag == T_NONE) t.min = {T_AUTO, 0};
  if (t.max.tag == T_NONE) t.max = {T_AUTO, 0};
  return t;
}

bool decodeTemplate(Reader& r, Template& out, bool singlesOnly) {
  float countF = r.next();
  if (!r.ok || !std::isfinite(countF) || countF < 0 || countF > 100000) return false;
  int count = static_cast<int>(countF);
  for (int i = 0; i < count && r.ok; i++) {
    float kindF = r.next();
    int kind = toInt(kindF, -1);
    if (kind == 0) {
      Component c;
      c.tracks.push_back(decodeTrack(r));
      out.push_back(std::move(c));
    } else if ((kind == 1 || kind == 2) && !singlesOnly) {
      float nF = r.next();
      if (!std::isfinite(nF) || nF < 0 || nF > 100000) return false;
      Component c;
      c.kind = kind;
      for (int k = 0; k < static_cast<int>(nF) && r.ok; k++) c.tracks.push_back(decodeTrack(r));
      out.push_back(std::move(c));
    } else return false;
  }
  return r.ok;
}

GP decodeLine(float kindF, float valueF, int explicitCount) {
  int kind = toInt(kindF, 0);
  long v = std::isfinite(valueF) ? static_cast<long>(std::clamp(valueF, -32768.f, 32767.f)) : 0;
  if (kind == 2) return {2, static_cast<int>(std::clamp<long>(v, 1, MAX_GRID_TRACKS))};
  if (kind == 1 && v != 0) {
    long oz = v > 0 ? v - 1 : v + explicitCount + 1;
    return {1, static_cast<int>(std::clamp<long>(oz, MIN_OZ_LINE, MAX_OZ_LINE))};
  }
  return {0, 0};
}

Avail decodeAvail(float v) {
  if (!std::isfinite(v)) return {Avail::MAX, 0};
  if (v >= 0) return Avail::def(std::fmin(v, 1e7f));
  return v > -1.5f ? Avail{Avail::MIN, 0} : Avail{Avail::MAX, 0};
}
Opt decodeOpt(float v) { return std::isfinite(v) ? Opt(std::clamp(v, 0.f, 1e7f)) : std::nullopt; }

// ---- The algorithm (compute_grid_layout) --------------------------------------------------------------------------
int computeGrid(const float* container, int containerLength, const float* itemData, int itemCount, int mode, Measurer& m, float* out) {
  if (!container || containerLength < NN_GRID_CONTAINER_HEADER || itemCount < 0 || (itemCount > 0 && !itemData) || !out) return -1;
  const float* c = container;
  int flowF = toInt(c[0], 0);
  if (flowF < 0 || flowF > 3) flowF = 0;
  const int primaryAxis = flowF & 1 ? 1 : 0; // row flow places along the columns (horizontal) axis first
  const bool dense = flowF >= 2;
  Len gap[2] = {decodeLen(c[1], c[2]), decodeLen(c[3], c[4])};
  for (auto& g : gap) if (!isLengthPct(g)) g = {T_PX, 0}; // normal
  Align alignContent = decodeAlign(c[5], CA_SPACE_EVENLY), justifyContent = decodeAlign(c[6], CA_SPACE_EVENLY);
  if (alignContent.keyword == CA_NORMAL) alignContent = {CA_STRETCH, false}; // `normal` behaves as `stretch` for grid containers
  if (justifyContent.keyword == CA_NORMAL) justifyContent = {CA_STRETCH, false};
  const Align alignItems = decodeAlign(c[7], IA_SELF_END), justifyItems = decodeAlign(c[8], IA_SELF_END);
  const SzO known = {decodeOpt(c[9]), decodeOpt(c[10])};
  const Sz<Avail> available = {decodeAvail(c[11]), decodeAvail(c[12])};
  const SzO minSize = {decodeOpt(c[13]), decodeOpt(c[15])}, maxSize = {decodeOpt(c[14]), decodeOpt(c[16])};

  Reader r{container + NN_GRID_CONTAINER_HEADER, containerLength - NN_GRID_CONTAINER_HEADER};
  Template tpl[2], autoTpl[2];
  if (!decodeTemplate(r, tpl[0], false) || !decodeTemplate(r, tpl[1], false) || !decodeTemplate(r, autoTpl[0], true) ||
      !decodeTemplate(r, autoTpl[1], true))
    return -2;
  Vec<TrackFn> autoTracks[2];
  for (int a = 0; a < 2; a++) for (auto& comp : autoTpl[a]) autoTracks[a].push_back(comp.tracks[0]);

  gComputations++;
  m.cache.assign(itemCount, {});

  // 1. Available grid space (the container is its content box: no padding, border or scrollbar gutter here)
  Sz<Avail> availGrid;
  SzO outer;
  for (int a = 0; a < 2; a++) {
    Avail av = known.get(a) ? Avail::def(*known.get(a)) : available.get(a);
    if (av.kind == Avail::DEF) av.v = std::fmax(fclamp(av.v, minSize.get(a), maxSize.get(a)), 0.f);
    availGrid.get(a) = av;
    outer.get(a) = omax(oclamp(known.get(a), minSize.get(a), maxSize.get(a)), 0.f);
  }
  SzO inner = outer;

  if (mode == NN_GRID_COMPUTE_SIZE && outer.w && outer.h) {
    out[0] = *outer.w; out[1] = *outer.h; out[2] = NAN;
    return 0;
  }

  // 2. The explicit grid
  int autoReps[2], explicitCount[2];
  for (int a = 0; a < 2; a++) {
    Opt fit = outer.get(a) ? outer.get(a) : maxSize.get(a) ? maxSize.get(a) : minSize.get(a);
    fit = omax(oclamp(fit, minSize.get(a), maxSize.get(a)), 0.f);
    bool maxStrategy = outer.get(a) || maxSize.get(a);
    auto [reps, count] = explicitGridSize(tpl[a], gap[a], fit, maxStrategy);
    autoReps[a] = reps;
    // grid-template-areas wider or taller than the template adds explicit tracks (Grid §7.3; sized as implicit ones)
    explicitCount[a] = std::min(std::max(count, toInt(c[a == 0 ? 17 : 18], 0)), MAX_GRID_TRACKS);
  }

  // 3. Items, in document order, with their origin-zero placements
  Vec<Item> items(itemCount);
  for (int i = 0; i < itemCount; i++) {
    const float* d = itemData + static_cast<size_t>(i) * NN_GRID_ITEM_FLOATS;
    Item& it = items[i];
    it.index = i;
    it.placement[0] = {decodeLine(d[0], d[1], explicitCount[0]), decodeLine(d[2], d[3], explicitCount[0])};
    it.placement[1] = {decodeLine(d[4], d[5], explicitCount[1]), decodeLine(d[6], d[7], explicitCount[1])};
    it.size[0] = decodeLen(d[8], d[9]); it.size[1] = decodeLen(d[10], d[11]);
    it.minSize[0] = decodeLen(d[12], d[13]); it.minSize[1] = decodeLen(d[14], d[15]);
    it.maxSize[0] = decodeLen(d[16], d[17]); it.maxSize[1] = decodeLen(d[18], d[19]);
    for (int k = 0; k < 2; k++) {
      if (!(it.size[k].tag <= T_PCT)) it.size[k] = {T_AUTO, 0};
      if (!(it.minSize[k].tag <= T_PCT)) it.minSize[k] = {T_AUTO, 0};
      if (!(it.maxSize[k].tag == T_PX || it.maxSize[k].tag == T_PCT)) it.maxSize[k] = {T_NONE, 0};
    }
    for (int k = 0; k < 4; k++) {
      it.margin[k] = decodeLen(d[20 + 2 * k], d[21 + 2 * k], true);
      if (!(it.margin[k].tag <= T_PCT)) it.margin[k] = {T_PX, 0};
      it.padding[k] = decodeLen(d[28 + 2 * k], d[29 + 2 * k]);
      if (!(it.padding[k].tag == T_PX || it.padding[k].tag == T_PCT)) it.padding[k] = {T_PX, 0};
      if (it.padding[k].tag == T_PCT) it.padding[k].px = std::clamp(finiteOr(d[48 + k], 0), -1e7f, 1e7f);
      it.border[k] = std::clamp(finiteOr(d[36 + k], 0), 0.f, 1e7f);
    }
    it.contentBox = d[40] == 1;
    if (std::isfinite(d[41]) && d[41] > 0) it.aspectRatio = std::clamp(d[41], 1e-6f, 1e6f); // a size over it stays finite
    for (int k = 0; k < 2; k++) {
      int o = toInt(d[42 + k], 0);
      it.overflow[k] = o < 0 || o > 4 ? 0 : o;
    }
    it.alignSelf = d[44] < 0 || !std::isfinite(d[44]) ? alignItems : decodeAlign(d[44], IA_SELF_END);
    it.justifySelf = d[45] < 0 || !std::isfinite(d[45]) ? justifyItems : decodeAlign(d[45], IA_SELF_END);
    int flags = toInt(d[46], 0);
    it.replaced = flags & 1;
    it.compressible = flags & 3; // Taffy's Style: a replaced element is a compressible one
  }

  // 4. Estimate the implicit grid
  TrackCounts estimate[2];
  for (int a = 0; a < 2; a++) {
    int minLine = 0, maxLine = 0, maxSpan = 0;
    for (auto& it : items) {
      const LineP& l = it.placement[a];
      int lo = 0, hi = 0, span = 1;
      if (l.start.kind == 1 && l.end.kind == 1) {
        lo = l.start.v == l.end.v ? l.start.v : std::min(l.start.v, l.end.v);
        hi = l.start.v == l.end.v ? l.start.v + 1 : std::max(l.start.v, l.end.v);
      } else if (l.start.kind == 1) {
        lo = l.start.v;
        hi = l.start.v + (l.end.kind == 2 ? l.end.v : 1);
      } else if (l.end.kind == 1) {
        lo = l.end.v - (l.start.kind == 2 ? l.start.v : 1);
        hi = l.end.v;
      } else span = indefiniteSpan(l);
      minLine = std::min(minLine, std::max(lo, MIN_OZ_LINE));
      maxLine = std::max(maxLine, std::min(hi, MAX_OZ_LINE));
      maxSpan = std::max(maxSpan, span);
    }
    TrackCounts& e = estimate[a];
    e.neg = minLine < 0 ? -minLine : 0;
    e.explicitCount = explicitCount[a];
    e.pos = maxLine > explicitCount[a] ? maxLine - explicitCount[a] : 0;
    if (e.len() < maxSpan) e.pos = maxSpan - e.explicitCount - e.neg;
  }

  // 5. Placement (https://www.w3.org/TR/css-grid-1/#auto-placement-algo)
  Occupancy occ(estimate[0], estimate[1]);
  const int secondaryAxis = 1 - primaryAxis;
  auto clampSpan = [](Span s) {
    int start = std::clamp(s.start, MIN_OZ_LINE, MAX_OZ_LINE - 1);
    return Span{start, std::clamp(s.end, start + 1, MAX_OZ_LINE)};
  };
  auto record = [&](Item& it, Span primary, Span secondary, bool autoPlaced) {
    primary = clampSpan(primary);
    secondary = clampSpan(secondary);
    occ.markArea(primaryAxis, primary, secondary, autoPlaced);
    it.line[primaryAxis] = primary;
    it.line[secondaryAxis] = secondary;
  };
  for (auto& it : items)
    if (isDefinite(it.placement[0]) && isDefinite(it.placement[1]))
      record(it, resolveDefinite(it.placement[primaryAxis]), resolveDefinite(it.placement[secondaryAxis]), false);
  for (auto& it : items) {
    if (!(isDefinite(it.placement[secondaryAxis]) && !isDefinite(it.placement[primaryAxis]))) continue;
    Span secondary = resolveDefinite(it.placement[secondaryAxis]);
    int position = dense ? occ.counts(primaryAxis).implicitStartLine()
                         : occ.autoPlacementCursor(primaryAxis, secondary.start).value_or(occ.counts(primaryAxis).implicitStartLine());
    int span = indefiniteSpan(it.placement[primaryAxis]);
    Span primary;
    for (;;) {
      primary = indefiniteAt(position, span);
      auto jump = occ.lineAreaCollisionJump(primaryAxis, primary, secondary);
      if (!jump) break;
      position = *jump;
    }
    record(it, primary, secondary, true);
  }
  const int gridStartPrimary = occ.counts(primaryAxis).implicitStartLine();
  const int gridStartSecondary = occ.counts(secondaryAxis).implicitStartLine();
  int cursorPrimary = gridStartPrimary, cursorSecondary = gridStartSecondary;
  for (auto& it : items) {
    if (isDefinite(it.placement[secondaryAxis])) continue;
    // the grid's bounds as placed so far (an item with a definite primary line can grow it)
    const int primaryStart = occ.counts(primaryAxis).implicitStartLine();
    const int primaryEnd = occ.counts(primaryAxis).implicitEndLine();
    const int secondaryStart = occ.counts(secondaryAxis).implicitStartLine();
    const int secondarySpan = indefiniteSpan(it.placement[secondaryAxis]);
    int p = cursorPrimary, s = cursorSecondary;
    Span primary, secondary;
    if (isDefinite(it.placement[primaryAxis])) {
      primary = resolveDefinite(it.placement[primaryAxis]);
      s = dense ? secondaryStart : (primary.start < p ? std::min(s + 1, INT16_MAX + 0) : s);
      for (;;) {
        secondary = indefiniteAt(s, secondarySpan);
        auto jump = occ.lineAreaCollisionJump(secondaryAxis, secondary, primary);
        if (!jump) break;
        s = *jump;
      }
    } else {
      const int primarySpan = indefiniteSpan(it.placement[primaryAxis]);
      const bool spansAll = primarySpan >= occ.counts(primaryAxis).len();
      for (;;) {
        primary = indefiniteAt(p, primarySpan);
        secondary = indefiniteAt(s, secondarySpan);
        if (primary.end > primaryEnd) {
          if (p == primaryStart) break;
          s = std::min(s + 1, INT16_MAX + 0);
          p = primaryStart;
          continue;
        }
        if (spansAll) {
          auto jump = occ.occupiedTrackJump(secondaryAxis, secondary);
          if (jump) { s = *jump; p = primaryStart; continue; }
          break;
        }
        auto jump = occ.lineAreaCollisionJump(primaryAxis, primary, secondary);
        if (jump) { p = *jump; continue; }
        break;
      }
    }
    record(it, primary, secondary, true);
    if (dense) { cursorPrimary = gridStartPrimary; cursorSecondary = gridStartSecondary; }
    else { cursorPrimary = it.line[primaryAxis].end; cursorSecondary = it.line[secondaryAxis].start; }
  }

  const TrackCounts finalCounts[2] = {occ.columns, occ.rows};

  // Tracks (and gutters)
  Vec<GridTrack> tracks[2];
  for (int a = 0; a < 2; a++) initializeTracks(tracks[a], finalCounts[a], tpl[a], autoTracks[a], gap[a], autoReps[a], occ, a);
  auto& columns = tracks[0];
  auto& rows = tracks[1];

  // 6. Track sizing
  for (auto& it : items)
    for (int a = 0; a < 2; a++) {
      it.idx0[a] = finalCounts[a].trackVecIndex(it.line[a].start);
      it.idx1[a] = finalCounts[a].trackVecIndex(it.line[a].end);
    }
  for (auto& it : items)
    for (int a = 0; a < 2; a++) {
      it.crossesFlex[a] = it.spansTrackMatching(a, tracks[a], [](const GridTrack& t) { return t.isFlexible(); });
      it.crossesIntrinsic[a] = it.spansTrackMatching(a, tracks[a], [](const GridTrack& t) { return t.hasIntrinsicSizingFunction(); });
    }
  bool hasBaseline = false;
  for (auto& it : items) hasBaseline |= it.participatesInBaseline();

  trackSizingAlgorithm(m, 0, minSize.w, maxSize.w, justifyContent, alignContent, availGrid, inner, columns, rows, items, false, hasBaseline);
  float initialColumnSum = 0;
  for (auto& t : columns) initialColumnSum += t.baseSize;
  if (!inner.w) inner.w = initialColumnSum;

  for (auto& it : items) it.areaCache.reset();
  trackSizingAlgorithm(m, 1, minSize.h, maxSize.h, alignContent, justifyContent, availGrid, inner, rows, columns, items, true, false);
  float initialRowSum = 0;
  for (auto& t : rows) initialRowSum += t.baseSize;

  Sz<float> box = {std::fmax(fclamp(known.w.value_or(initialColumnSum), minSize.w, maxSize.w), 0.f),
                   std::fmax(fclamp(known.h.value_or(initialRowSum), minSize.h, maxSize.h), 0.f)};
  if (mode == NN_GRID_COMPUTE_SIZE) {
    // Taffy's ComputeSize returns here; the re-runs below can change the size of an intrinsically sized grid, so run
    // them in both modes (a grid measured and then laid out at its measured size must keep it)
  }
  inner = {Opt(box.w), Opt(box.h)};

  const bool hasPctColumn = std::any_of(columns.begin(), columns.end(), [](const GridTrack& t) { return t.usesPercentage(); });
  const bool hasPctRow = std::any_of(rows.begin(), rows.end(), [](const GridTrack& t) { return t.usesPercentage(); });
  bool rerunColumns = !outer.w && hasPctColumn;
  bool columnChanged = false;
  if (!rerunColumns) {
    for (auto& it : items) {
      if (!it.crossesIntrinsic[0]) continue;
      SzO a = gridAreaSize(it, 0, columns, rows, inner, true);
      SzO av = a.with(0, std::nullopt);
      float v = contribution(it, 0, m, a, av, true);
      columnChanged |= !it.minContentCache[0] || *it.minContentCache[0] != v;
      it.areaCache = a;
      it.minContentCache[0] = v;
      it.maxContentCache[0].reset();
      it.minimumCache[0].reset();
    }
    rerunColumns = columnChanged;
  } else {
    for (auto& it : items) { it.areaCache.reset(); it.minContentCache[0].reset(); it.maxContentCache[0].reset(); it.minimumCache[0].reset(); }
  }
  bool rerunRows = !outer.h && hasPctRow;
  bool rowChanged = false;
  if (rerunRows)
    for (auto& it : items) { it.areaCache.reset(); it.minContentCache[1].reset(); it.maxContentCache[1].reset(); it.minimumCache[1].reset(); }
  if (rerunColumns) {
    trackSizingAlgorithm(m, 0, minSize.w, maxSize.w, justifyContent, alignContent, availGrid, inner, columns, rows, items, true, hasBaseline);
    if (!rerunRows) {
      for (auto& it : items) {
        if (!it.crossesIntrinsic[1]) continue;
        SzO a = gridAreaSize(it, 1, rows, columns, inner, true);
        SzO av = a.with(1, std::nullopt);
        float v = contribution(it, 1, m, a, av, true);
        rowChanged |= !it.minContentCache[1] || *it.minContentCache[1] != v;
        it.areaCache = a;
        it.minContentCache[1] = v;
        it.maxContentCache[1].reset();
        it.minimumCache[1].reset();
      }
      rerunRows = rowChanged;
    }
  }
  if (rerunRows) trackSizingAlgorithm(m, 1, minSize.h, maxSize.h, alignContent, justifyContent, availGrid, inner, rows, columns, items, true, false);

  // Blink (GridLayoutAlgorithm::ComputeGridGeometry) takes the container's block size from the first row sizing, before
  // the additional column / row pass: rows that grow in that pass overflow it. Taking theirs made the layout pass (the
  // container's height known) stretch its auto rows to them, whose ratio items then grew their column again: commerce's
  // `aspect-square` tiles over an `h-full` link grew by the line's strut on every layout (ratio-grid-strut; Chrome 157:
  // a 395 px grid's column 402, rows 409, the grid 2 x 402 + gap). Taffy's own behaviour in the oracle build.
#ifdef NN_GRID_TAFFY_EXACT
  const bool rowsSizeContainer = true;
#else
  const bool rowsSizeContainer = false;
#endif
  if ((columnChanged && !hasPctColumn) || (rowChanged && !hasPctRow && rowsSizeContainer)) {
    float colSum = 0, rowSum = 0;
    for (auto& t : columns) colSum += t.baseSize;
    for (auto& t : rows) rowSum += t.baseSize;
    if (columnChanged && !hasPctColumn) box.w = std::fmax(fclamp(known.w.value_or(colSum), minSize.w, maxSize.w), 0.f);
    if (rowChanged && !hasPctRow && rowsSizeContainer) box.h = std::fmax(fclamp(known.h.value_or(rowSum), minSize.h, maxSize.h), 0.f);
  }

  out[0] = box.w;
  out[1] = box.h;
  out[2] = NAN;
  if (mode == NN_GRID_COMPUTE_SIZE) return 0;

  // 8. Track alignment
  alignTracks(box.w, columns, justifyContent);
  alignTracks(box.h, rows, alignContent);
#ifdef NN_GRID_DEBUG
  for (int a = 0; a < 2; a++) {
    std::fprintf(stderr, "%s:", a ? "rows" : "columns");
    for (size_t i = 1; i < tracks[a].size(); i += 2) std::fprintf(stderr, " [%g +%g]", tracks[a][i].offset, tracks[a][i].baseSize);
    std::fprintf(stderr, "\n");
  }
#endif

  // 9. Size, align and position the items
  for (auto& it : items) {
    const float left = columns[it.idx0[0] + 1].offset, right = columns[it.idx1[0]].offset;
    const float top = rows[it.idx0[1] + 1].offset, bottom = rows[it.idx1[1]].offset;
    const Sz<float> area = {right - left, bottom - top};
    const Sz<float> pb = it.paddingBorder(Opt(area.w));
    const Sz<float> adj = it.contentBox ? pb : Sz<float>{0, 0};
    SzO inherent = aspect({resolveSize(it.size[0], area.w), resolveSize(it.size[1], area.h)}, it.aspectRatio);
    inherent = {oadd(inherent.w, adj.w), oadd(inherent.h, adj.h)};
    SzO minS = {oadd(resolveSize(it.minSize[0], area.w), adj.w), oadd(resolveSize(it.minSize[1], area.h), adj.h)};
    minS = aspect({omax(minS.w ? minS.w : Opt(pb.w), pb.w), omax(minS.h ? minS.h : Opt(pb.h), pb.h)}, it.aspectRatio);
    SzO maxS = aspect({resolveSize(it.maxSize[0], area.w), resolveSize(it.maxSize[1], area.h)}, it.aspectRatio);
    maxS = {oadd(maxS.w, adj.w), oadd(maxS.h, adj.h)};
    Align justify = it.justifySelf, align = it.alignSelf;
    // (a ratio item stretched explicitly in the block axis: `normal` in the inline axis is start, its width the ratio's
    // from the stretched height: a stretch alignment in the block axis is preferred over normal alignment in the inline
    // axis, Chrome; `aspect-square self-stretch` in a 100 px row of a 200 px column is 100 × 100, WPT grid-aspect-ratio-028)
    if (justify.keyword == IA_NORMAL)
      justify = {inherent.w || it.replaced || stretchesOverRatio(it, 1, align) ? IA_START : IA_STRETCH, false};
    if (align.keyword == IA_NORMAL) align = {inherent.h || it.aspectRatio || it.replaced ? IA_START : IA_STRETCH, false};
    // only an unsafe `stretch` stretches here (Taffy compares with AlignSelf::STRETCH); `safe stretch` is start-like
    const bool stretchX = justify.keyword == IA_STRETCH && !justify.safe, stretchY = align.keyword == IA_STRETCH && !align.safe;
    if (justify.keyword == IA_SELF_START) justify.keyword = IA_START;
    if (align.keyword == IA_SELF_START) align.keyword = IA_START;
    Opt margin[4];
    for (int k = 0; k < 4; k++) margin[k] = isAuto(it.margin[k]) ? std::nullopt : Opt(resolveOrZero(it.margin[k], area.w));
    const Sz<float> areaMinusMargins = {std::fmax(area.w - margin[0].value_or(0.f) - margin[1].value_or(0.f), 0.f),
                                        std::fmax(area.h - margin[2].value_or(0.f) - margin[3].value_or(0.f) - it.baselineShim, 0.f)};
    if (stretchesOverRatio(it, 0, justify)) inherent.w = areaMinusMargins.w;
    if (stretchesOverRatio(it, 1, align)) inherent.h = areaMinusMargins.h;
    Opt width = inherent.w;
    if (!width && margin[0] && margin[1] && stretchX) width = areaMinusMargins.w;
    SzO s = aspect({width, inherent.h}, it.aspectRatio);
    Opt height = s.h;
    if (!height && margin[2] && margin[3] && stretchY) height = areaMinusMargins.h;
    s = aspect({s.w, height}, it.aspectRatio);
    s = {oclamp(s.w, minS.w, maxS.w), oclamp(s.h, minS.h, maxS.h)};
    if (s.w && s.h && it.aspectRatio) s.h = ratioMinimum(it, m, resolveSize(it.size[1], area.h), *s.w, *s.h, maxS.h, SzO{Opt(area.w), Opt(area.h)});
    Sz<float> size;
    float baseline = NAN;
    if (s.w && s.h && !it.hasBaseline && align.keyword != IA_BASELINE) {
      size = {*s.w, *s.h};
    } else {
      const int want = (s.w ? 0 : Measurer::W) | (s.h ? 0 : Measurer::H) | Measurer::B;
      auto e = m.measure(it.index, s, Avail::def(areaMinusMargins.w), Avail::def(areaMinusMargins.h), SzO{Opt(area.w), Opt(area.h)}, want);
      size = {s.w.value_or(e.w), s.h.value_or(e.h)};
      baseline = e.b;
    }
    size = {*oclamp(size.w, minS.w, maxS.w), *oclamp(size.h, minS.h, maxS.h)};
    const float x = alignWithinArea(left, right, justify, size.w, margin[0], margin[1], 0);
    const float y = alignWithinArea(top, bottom, align, size.h, margin[2], margin[3], it.baselineShim);
    float* o = out + NN_GRID_OUT_HEADER + static_cast<size_t>(it.index) * NN_GRID_OUT_ITEM;
    o[0] = x; o[1] = y; o[2] = size.w; o[3] = size.h;
    o[4] = left; o[5] = top; o[6] = area.w; o[7] = area.h;
    it.yPosition = y;
    it.height = size.h;
    it.width = size.w;
    it.area = area;
    it.baseline = baseline;
  }

  // The grid container's first baseline (Grid §10.7): the first row's first baseline-aligned item, else its first item
  // in grid order (row-major: the smallest column, not the first in document order; Chrome too, with placed items);
  // with NN_GRID_FIRST_BASELINE that item's own baseline at its placed size when it was not asked for (else the bottom
  // edge of an item laid out without one: a nested grid of text sat on its first item's bottom, Chrome on the text)
  if (!items.empty()) {
    int firstRow = INT32_MAX;
    for (auto& it : items) firstRow = std::min(firstRow, it.idx0[1]);
    const Item* chosen = nullptr;
    for (auto& it : items) {
      if (it.idx0[1] != firstRow) continue;
      if (!chosen || it.idx0[0] < chosen->idx0[0]) chosen = &it;
      if (it.participatesInBaseline()) { chosen = &it; break; }
    }
    float b = chosen->baseline;
    if (std::isnan(b) && (mode & NN_GRID_FIRST_BASELINE)) {
      const Sz<float> a = chosen->area;
      b = m.measure(chosen->index, SzO{Opt(chosen->width), Opt(chosen->height)}, Avail::def(a.w), Avail::def(a.h), SzO{Opt(a.w), Opt(a.h)},
                    Measurer::B).b;
    }
    out[2] = chosen->yPosition + (std::isnan(b) ? chosen->height : b);
  }
  // Item and baseline measurements can lay out nested grids. Publish this grid's
  // lines after the final callback so positioned children use their parent's tracks.
  recordLines(tracks, finalCounts);
  return 0;
}

} // namespace

extern "C" int32_t nn_grid_compute(const float* container, int32_t containerLength, const float* items, int32_t itemCount, int32_t mode,
                                   NNGridMeasureFn measure, void* context, float* out) {
  if (!measure) return -1;
  struct Rewind { size_t mark = gArena.top; ~Rewind() { gArena.rewind(mark); } } rewind; // after the vectors below are gone
  Measurer m{measure, context, {}, {}};
  return computeGrid(container, containerLength, items, itemCount, mode, m, out);
}

extern "C" int32_t nn_grid_last_lines(float* out, int32_t capacity) {
  const int32_t n = static_cast<int32_t>(gLines.size());
  if (out && n <= capacity) std::copy(gLines.begin(), gLines.end(), out);
  return n;
}

extern "C" void nn_grid_arena_set(int32_t on) {
  if (on && gArena.base == nullptr) {
    gArena.base = static_cast<char*>(std::malloc(Arena::kSize));
#ifdef NN_GRID_ASAN
    if (gArena.base) ASAN_POISON_MEMORY_REGION(gArena.base, Arena::kSize);
#endif
  }
  gArena.on = on != 0 && gArena.base != nullptr;
}

extern "C" void nn_grid_stats(int64_t* out3) {
  out3[0] = gComputations.load();
  out3[1] = gBatches.load();
  out3[2] = gMeasured.load();
}

extern "C" void nn_grid_stats_reset(void) {
  gComputations = 0;
  gBatches = 0;
  gMeasured = 0;
}
