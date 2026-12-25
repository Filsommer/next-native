/*
 * nn_grid_once: compute once per page layout, for both runtimes, with the
 * cross-layout measurement cache (nn_grid_cache.cpp) the default grid engine.
 * Nothing outlives one layout pass of the page (nn_grid_pass_begin … nn_grid_pass_end, around one Yoga layout + the
 * application of its frames), so there is nothing to invalidate: within a pass no style or content changes.
 *
 * Per grid box (keyed by its Yoga node, one hash lookup per computation): its packed items and item roots, kept from
 * its first computation in the pass (the bindings pack them once per pass, not once per computation:
 * nn_grid_compute_pass with items = NULL returns 1 when they are needed). The items' measurements are the cache's
 * (with the cache off they are asked every time: the pass's own per-item measurement arrays, which only that arm used,
 * were removed with the adoption, cpp-grid-devices). Mode 2 turns nn_grid's scratch arena on (nn_grid_arena_set: no
 * heap allocation inside a computation).
 * (A memo of whole grid results by the size asked was tried and dropped: Yoga's own measure cache already answers a
 * grid asked twice at one size; 0 hits on /bench-500 and grid-lab, cpp-grid-cache-vs-once §0.)
 */
#include "nn_grid.h"

#include <algorithm>
#include <deque>
#include <unordered_map>
#include <vector>

namespace {

struct Grid {
  int32_t count = 0;
  bool packed = false;
  std::vector<float> items; // count * NN_GRID_ITEM_FLOATS
  std::vector<void*> nodes; // count (the cache's keys)
};

std::deque<Grid> gGrids; // stable addresses: nested grids are added while an outer one computes
std::unordered_map<const void*, Grid*> gIndex;
int gDepth = 0, gMode = 0;
int64_t gComputed = 0, gPackSkipped = 0, gPeakGrids = 0;

inline bool active() { return (gMode & 1) && gDepth > 0; }

Grid* gridOf(const void* grid, int32_t count) {
  auto [it, fresh] = gIndex.try_emplace(grid, nullptr);
  if (fresh) {
    Grid& g = gGrids.emplace_back();
    g.count = count;
    it->second = &g;
    gPeakGrids = std::max<int64_t>(gPeakGrids, static_cast<int64_t>(gGrids.size()));
  }
  return it->second->count == count ? it->second : nullptr; // a grid whose items changed within the pass: not kept
}

} // namespace

extern "C" void nn_grid_once_set_mode(int32_t mode) {
  gMode = mode;
  nn_grid_arena_set(mode & 2);
  gGrids.clear();
  gIndex.clear();
}

extern "C" void nn_grid_pass_begin(void) {
  if (gDepth++ == 0 && !gGrids.empty()) { gGrids.clear(); gIndex.clear(); }
}

extern "C" void nn_grid_pass_end(void) {
  if (gDepth > 0 && --gDepth == 0) { gGrids.clear(); gIndex.clear(); }
}

extern "C" int32_t nn_grid_compute_pass(const void* grid, const float* container, int32_t containerLength, const float* items,
                                        int32_t itemCount, void* const* nodes, int32_t mode, NNGridMeasureFn measure, void* context,
                                        float* out) {
  Grid* g = active() && grid != nullptr && containerLength >= NN_GRID_CONTAINER_HEADER && itemCount >= 0 ? gridOf(grid, itemCount) : nullptr;
  if (g == nullptr) {
    if (items == nullptr && itemCount > 0) return 1;
    return nn_grid_compute_cached(container, containerLength, items, itemCount, nodes, mode, measure, context, out);
  }
  if (!g->packed) {
    if (items == nullptr && itemCount > 0) return 1;
    g->items.assign(items, items + static_cast<size_t>(itemCount) * NN_GRID_ITEM_FLOATS);
    g->nodes.assign(itemCount, nullptr);
    if (nodes) std::copy_n(nodes, itemCount, g->nodes.data());
    g->packed = true;
  } else if (items == nullptr) {
    gPackSkipped++;
  }
  gComputed++;
  return nn_grid_compute_cached(container, containerLength, g->items.data(), itemCount, g->nodes.data(), mode, measure, context, out);
}

extern "C" void nn_grid_once_stats(int64_t* out5) {
  const int64_t v[5] = {gComputed, gPackSkipped, 0, 0, gPeakGrids}; // (2, 3: the removed per-item measurement arrays)
  std::copy_n(v, 5, out5);
}

extern "C" void nn_grid_once_stats_reset(void) { gComputed = gPackSkipped = gPeakGrids = 0; }
