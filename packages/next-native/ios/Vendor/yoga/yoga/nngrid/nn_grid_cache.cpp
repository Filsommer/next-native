/*
 * nn_grid_cache: the grid items' measurements kept across grid computations, for
 * both runtimes. nn_grid asks each item for several sizes per computation, and a page computes a grid several times
 * (Yoga measures it, then lays it out; a nested grid once per request of its parent): each answer the runtime gives is
 * a layout of the item's Yoga tree. Here they are kept per item, keyed by its Yoga root, and answered without calling
 * the runtime while the root stays clean.
 *
 * Invalidation: Yoga's dirtied callback on the item's root (Yoga calls it when the root turns dirty: any style,
 * child or measured-content change below it propagates to it; the runtimes mark a grid dirty when its items, separate
 * Yoga roots, change, so a nested grid's change reaches the item holding it), nn_grid_cache_forget before the node is
 * freed, nn_grid_cache_clear for a new viewport. An answer is stored only while the root is clean (a change before
 * its next layout would not call the callback). The key is what the bindings' measure reads (NNGridCpp.measure,
 * NNGridCpp.measureItem): known width and height, available width, the containing block's width, the wanted sizes.
 */
#include "nn_grid.h"

#include <yoga/Yoga.h>

#include <algorithm>
#include <cmath>
#include <unordered_map>
#include <vector>

namespace {

struct Slot {
  float key[7]; // known width, known height, available width, containing block width, flags; mode + 8: available
                // height, containing block height
  float result[3];
};
constexpr size_t kSlots = 8; // per item: a few sizes per computation, alike across computations

std::unordered_map<const void*, std::vector<Slot>> gCache;
int gMode = 0;
int64_t gSeen = 0, gHits = 0, gReused = 0, gDirect = 0, gCalls = 0, gSent = 0;

void dirtied(YGNodeConstRef node) { gCache.erase(node); }

bool same(float a, float b) { return a == b || (std::isnan(a) && std::isnan(b)); }
void keyOf(const float* q, float* k) {
  k[0] = q[1], k[1] = q[2], k[2] = q[3], k[3] = q[5], k[4] = q[7];
  k[5] = gMode & 8 ? q[4] : 0.f, k[6] = gMode & 8 ? q[6] : 0.f;
}

bool lookup(YGNodeRef node, const float* q, float* r) {
  auto it = gCache.find(node);
  if (it == gCache.end() || YGNodeGetDirtiedFunc(node) != dirtied || YGNodeIsDirty(node)) return false;
  float k[7];
  keyOf(q, k);
  const int flags = static_cast<int>(k[4]);
  for (const Slot& s : it->second) {
    if ((static_cast<int>(s.key[4]) & flags) != flags) continue; // an answer with more sizes answers fewer
    if ((static_cast<int>(s.key[4]) ^ flags) & 8) continue;        // a content height (no ratio) answers only its kind
    if (same(s.key[0], k[0]) && same(s.key[1], k[1]) && same(s.key[2], k[2]) && same(s.key[3], k[3]) && same(s.key[5], k[5]) &&
        same(s.key[6], k[6])) {
      r[0] = s.result[0], r[1] = s.result[1], r[2] = s.result[2];
      return true;
    }
  }
  // a height at a known width that an earlier answer (min-content, max-content or a fit) had as its width, with its
  // height: that height (the bindings take an answer's height at its width as for a known width: a layout at the
  // same owner size, or for an unclamped max-content width the unconstrained layout's height)
  if ((flags & 4) && !std::isnan(k[0]) && std::isnan(k[1]) && !(flags & 1) && !(flags & 8) && !(gMode & 4)) {
    for (const Slot& s : it->second) {
      if (std::isnan(s.key[0]) && std::isnan(s.key[1]) && same(s.key[3], k[3]) && (static_cast<int>(s.key[4]) & 4) &&
          same(s.key[6], k[6]) && s.result[0] == k[0]) {
        r[0] = k[0], r[1] = s.result[1], r[2] = NAN;
        gReused++;
        return true;
      }
    }
  }
  return false;
}

void store(YGNodeRef node, const float* q, const float* r) {
  if (YGNodeIsDirty(node)) return;
  auto& slots = gCache[node];
  if (YGNodeGetDirtiedFunc(node) != dirtied) { // another node's entries at a reused address, or none
    slots.clear();
    YGNodeSetDirtiedFunc(node, dirtied);
  }
  if (slots.size() >= kSlots) slots.erase(slots.begin());
  Slot s;
  keyOf(q, s.key);
  if (std::isfinite(r[1])) s.key[4] = static_cast<float>(static_cast<int>(s.key[4]) | 4); // a height given unasked (the bindings' free one)
  s.result[0] = r[0], s.result[1] = r[1], s.result[2] = r[2];
  slots.push_back(s);
}

// Mode 2 (diagnostic): the bindings' layouts for a known width and for max-content, done here through Yoga's C API
// (no callback): the same rules as NNGridCpp.measure (and its free height). Min-content widths (NNIntrinsic) still go
// to the runtime.
bool direct(YGNodeRef node, const float* q, const float* item, float* r) {
  const float kw = q[1], kh = q[2], aw = q[3], pw = q[5];
  const int flags = static_cast<int>(q[7]);
  const float basis = std::isnan(pw) ? 0.f : pw;
  auto margin = [&](int k) { const float tag = item[20 + 2 * k], v = item[21 + 2 * k]; return tag == 1 ? v : tag == 2 ? v * basis : 0.f; };
  float width, maxContentHeight = NAN;
  if (!std::isnan(kw)) {
    width = kw;
  } else if (aw == -1) {
    return false;
  } else {
    YGNodeCalculateLayout(node, YGUndefined, YGUndefined, YGDirectionLTR);
    gDirect++;
    width = YGNodeLayoutGetWidth(node);
    maxContentHeight = YGNodeLayoutGetHeight(node);
    if (aw >= 0 && width > aw) return false; // a fit: needs the min-content width
  }
  r[0] = width, r[1] = NAN, r[2] = NAN;
  const float ml = margin(0), mr = margin(1), mt = margin(2), mb = margin(3);
  const float owner = item[8] == 2 && !std::isnan(pw) ? basis : width + ml + mr;
  const float ratio = item[41];
  const float ownerHeight = ratio > 0 && item[10] != 1 && !(flags & 8) ? width / ratio + mt + mb : NAN;
  if (!std::isnan(maxContentHeight) && std::isnan(kh) && std::isnan(ownerHeight) && owner == width + ml + mr) { r[1] = maxContentHeight; return true; }
  if (!(flags & 4)) return true;
  if (!std::isnan(kh)) { r[1] = kh; return true; }
  YGNodeCalculateLayout(node, owner, ownerHeight, YGDirectionLTR);
  gDirect++;
  r[1] = YGNodeLayoutGetHeight(node);
  return true;
}

struct Wrap {
  NNGridMeasureFn fn;
  void* context;
  void* const* nodes;
  const float* items;
  int32_t count;
};

void measureCached(void* context, int32_t n, const float* requests, float* results) {
  const Wrap& w = *static_cast<const Wrap*>(context);
  constexpr int RQ = NN_GRID_REQUEST_FLOATS, RS = NN_GRID_RESULT_FLOATS;
  auto nodeOf = [&](const float* q) {
    const int i = static_cast<int>(q[0]);
    return i >= 0 && i < w.count ? static_cast<YGNodeRef>(w.nodes[i]) : nullptr;
  };
  std::vector<int> miss;
  for (int i = 0; i < n; i++) {
    const float* q = requests + i * RQ;
    float* r = results + i * RS;
    YGNodeRef node = nodeOf(q);
    gSeen++;
    if (node && lookup(node, q, r)) { gHits++; continue; }
    if (node && (gMode & 3) == 2 && direct(node, q, w.items + static_cast<int>(q[0]) * NN_GRID_ITEM_FLOATS, r)) { store(node, q, r); continue; }
    miss.push_back(i);
  }
  if (miss.empty()) return;
  const int m = static_cast<int>(miss.size());
  gCalls++;
  gSent += m;
  if (m == n) {
    w.fn(w.context, n, requests, results);
  } else {
    std::vector<float> rq(m * RQ), rs(m * RS, NAN);
    for (int j = 0; j < m; j++) std::copy_n(requests + miss[j] * RQ, RQ, &rq[j * RQ]);
    w.fn(w.context, m, rq.data(), rs.data());
    for (int j = 0; j < m; j++) std::copy_n(&rs[j * RS], RS, results + miss[j] * RS);
  }
  for (int i : miss)
    if (YGNodeRef node = nodeOf(requests + i * RQ)) store(node, requests + i * RQ, results + i * RS);
}

} // namespace

extern "C" int32_t nn_grid_compute_cached(const float* container, int32_t containerLength, const float* items, int32_t itemCount,
                                          void* const* nodes, int32_t mode, NNGridMeasureFn measure, void* context, float* out) {
  if (gMode == 0 || nodes == nullptr || measure == nullptr)
    return nn_grid_compute(container, containerLength, items, itemCount, mode, measure, context, out);
  Wrap w{measure, context, nodes, items, itemCount};
  return nn_grid_compute(container, containerLength, items, itemCount, mode, measureCached, &w, out);
}

extern "C" void nn_grid_cache_set_mode(int32_t mode) {
  gMode = mode;
  gCache.clear();
}


extern "C" void nn_grid_cache_forget(const void* node) {
  if (!gCache.empty()) gCache.erase(node);
}

extern "C" void nn_grid_cache_clear(void) { gCache.clear(); }

extern "C" void nn_grid_cache_stats(int64_t* out7) {
  const int64_t v[7] = {gSeen, gHits, gReused, gDirect, gCalls, gSent, static_cast<int64_t>(gCache.size())};
  std::copy_n(v, 7, out7);
}

extern "C" void nn_grid_cache_stats_reset(void) { gSeen = gHits = gReused = gDirect = gCalls = gSent = 0; }
