// Host harness of the C++ grid module (ios/Vendor/yoga/yoga/nngrid), built by run.sh with or without
// -fsanitize=address,undefined:
//   harness run            < cases   one case per line (format: oracle/main.rs), prints what the oracle prints
//   harness gen <seed> <n>           n random cases (seeded) on stdout
//   harness edge                     hand-made edge inputs (out-of-range numbers, extreme aspect-ratios)
//   harness fuzz <seconds> <seed>    random cases against the invariants below, until the time is up
//   harness bench <items> <n>        n layouts of a grid of <items> mock text items (columns repeat(auto-fill, 160px))
// The measure callback is a mock leaf: Taffy's compute_leaf_layout (src/compute/leaf.rs) over a text-like content
// model (min-content width, max-content width, line height), the same model the oracle gives Taffy.
// Invariants (fuzz): no crash or sanitizer report; every output finite and >= 0 where a size; the same input gives
// the same bytes (twice in a row, and after other layouts); an item that fits its grid area (and has no negative
// margin) lies inside it, and the areas lie inside the container when the tracks fit; COMPUTE_SIZE gives the size
// PERFORM_LAYOUT gives.
// With NN_GRID_CACHE_TEST (run.sh; Yoga and nn_grid_cache.cpp linked in), every checked case also goes through the
// measurement cache (nn_grid_cache.cpp) with a Yoga node per item: the cached layouts (cold, then from the cache) are
// the uncached bytes, and after an item's content changes and its node turns dirty, the cached layout is a fresh
// one; `harness run-cached` prints a case's second cached layout (the differential test against Taffy, cache on).
#include <yoga/nngrid/nn_grid.h>
#ifdef NN_GRID_CACHE_TEST
#include <yoga/Yoga.h>
#endif

#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <optional>
#include <random>
#include <sstream>
#include <string>
#include <vector>

namespace {

using Opt = std::optional<float>;

struct Case {
  std::vector<float> container;
  std::vector<float> items;   // NN_GRID_ITEM_FLOATS per item (case files: the first 48, the oracle's; the rest 0)
  std::vector<float> content; // 3 per item
  int count = 0;
};

// ---- the mock leaf (compute_leaf_layout + the text model) ------------------------------------------------------
float fin(float v) { return std::isfinite(v) ? v : 0.f; }
int ival(float f) { return std::isfinite(f) && std::fabs(f) < 1e9f ? static_cast<int>(f) : 0; } // as the engine decodes
int tagOf(float t) { int v = ival(t); return v < 0 || v > 8 ? 0 : v; }
float val(int tag, float v) {
  v = fin(v);
  if (tag == 1 || tag == 2 || tag == 3 || tag == 6 || tag == 7) v = std::fmax(v, 0.f);
  if (tag == 1 || tag == 6) v = std::fmin(v, 1e7f);
  if (tag == 2 || tag == 3 || tag == 7) v = std::fmin(v, 1e5f);
  return v;
}
Opt resolve(float t, float v, Opt basis) { // Dimension / LengthPercentageAuto
  int tag = tagOf(t);
  if (tag == 1) return val(1, v);
  if (tag == 2 && basis) return val(2, v) * *basis;
  return std::nullopt;
}
float lp(float t, float v, Opt basis) { // LengthPercentage, resolve_or_zero
  int tag = tagOf(t);
  if (tag == 2) return basis ? val(2, v) * *basis : 0.f;
  if (tag == 1) return val(1, v);
  return 0.f;
}
Opt oclamp(Opt v, Opt lo, Opt hi) {
  if (!v) return v;
  float x = *v;
  if (hi) x = std::fmin(x, *hi);
  if (lo) x = std::fmax(x, *lo);
  return x;
}
Opt oadd(Opt a, float b) { return a ? Opt(*a + b) : a; }

struct Avail { int kind; float v; }; // 0 definite, 1 min, 2 max
Avail decodeAvail(float v) {
  if (!std::isfinite(v)) return {2, 0};
  if (v >= 0) return {0, v};
  return v > -1.5f ? Avail{1, 0} : Avail{2, 0};
}

struct Leaf { float minW, maxW, line; };
void textContent(const Leaf& l, Opt kw, Opt kh, Avail aw, float out[2]) {
  float w = kw ? *kw : aw.kind == 1 ? l.minW : aw.kind == 2 ? l.maxW : std::fmin(l.maxW, std::fmax(l.minW, aw.v));
  float h;
  if (kh) h = *kh;
  else if (l.maxW <= 0) h = 0;
  else {
    float per = std::fmax(w, l.minW);
    float lines = per <= 0 ? std::ceil(l.maxW) : std::ceil(l.maxW / per);
    h = lines * l.line;
  }
  out[0] = w;
  out[1] = h;
}

struct MockContext { const Case* c; int calls = 0; };
float gAnswer = NAN; // harness edge: a callback answering this size for every item (NaN: the mock leaf)

void leafLayout(const float* d, const Leaf& leaf, Opt kw, Opt kh, Avail aw, Avail ah, Opt pw, Opt ph, bool perform, float out[3]) {
  float pad[4], bor[4];
  for (int k = 0; k < 4; k++) {
    pad[k] = lp(d[28 + 2 * k], d[29 + 2 * k], pw);
    bor[k] = std::fmin(std::fmax(fin(d[36 + k]), 0.f), 1e7f);
  }
  float pbw = pad[0] + pad[1] + bor[0] + bor[1], pbh = pad[2] + pad[3] + bor[2] + bor[3];
  float adjw = d[40] == 1 ? pbw : 0, adjh = d[40] == 1 ? pbh : 0;
  Opt ar = std::isfinite(d[41]) && d[41] > 0 ? Opt(std::fmin(d[41], 1e6f)) : std::nullopt;
  auto aspect = [&](Opt& w, Opt& h) {
    if (!ar) return;
    if (w && !h) h = *w / *ar;
    else if (h && !w) w = *h * *ar;
  };
  Opt sw = resolve(d[8], d[9], pw), sh = resolve(d[10], d[11], ph);
  aspect(sw, sh);
  sw = oadd(sw, adjw); sh = oadd(sh, adjh);
  Opt minw = resolve(d[12], d[13], pw), minh = resolve(d[14], d[15], ph);
  aspect(minw, minh);
  minw = oadd(minw, adjw); minh = oadd(minh, adjh);
  Opt maxw = resolve(d[16], d[17], pw), maxh = resolve(d[18], d[19], ph);
  maxw = oadd(maxw, adjw); maxh = oadd(maxh, adjh);
  Opt nw = kw ? kw : sw, nh = kh ? kh : sh;
  if (!perform && nw && nh) {
    out[0] = std::fmax(*oclamp(nw, minw, maxw), pbw);
    out[1] = std::fmax(*oclamp(nh, minh, maxh), pbh);
    out[2] = NAN;
    return;
  }
  auto avail = [](Opt known, Avail a, Opt node, Opt lo, Opt hi, float inset) {
    if (known) a = {0, *known};
    if (node) a = {0, *node};
    if (a.kind == 0) a.v = *oclamp(Opt(a.v), lo, hi) - inset;
    return a;
  };
  Avail cw = avail(kw, aw, nw, minw, maxw, pbw), ch = avail(kh, ah, nh, minh, maxh, pbh);
  float measured[2];
  textContent(leaf, perform ? std::nullopt : kw, perform ? std::nullopt : kh, cw, measured);
  (void)ch;
  Opt w = kw ? kw : nw, h = kh ? kh : nh;
  float fw = w ? *w : measured[0] + pbw, fh = h ? *h : measured[1] + pbh;
  fw = *oclamp(Opt(fw), minw, maxw);
  fh = *oclamp(Opt(fh), minh, maxh);
  fh = std::fmax(fh, ar ? fw / *ar : 0.f);
  out[0] = std::fmax(fw, pbw);
  out[1] = std::fmax(fh, pbh);
  out[2] = NAN;
}

void mockMeasure(void* context, int32_t count, const float* requests, float* results) {
  auto* mc = static_cast<MockContext*>(context);
  mc->calls++;
  for (int i = 0; i < count; i++) {
    const float* q = requests + i * NN_GRID_REQUEST_FLOATS;
    int item = static_cast<int>(q[0]);
    if (item < 0 || item >= mc->c->count) { std::fprintf(stderr, "bad item index %d\n", item); std::abort(); }
    const float* d = mc->c->items.data() + item * NN_GRID_ITEM_FLOATS;
    const float* ct = mc->c->content.data() + item * 3;
    float maxW = std::fmax(fin(ct[1]), 0.f);
    Leaf leaf{std::fmin(std::fmax(fin(ct[0]), 0.f), maxW), maxW, std::fmax(fin(ct[2]), 0.f)};
    auto opt = [](float v) { return std::isfinite(v) ? Opt(v) : std::nullopt; };
    const int flags = static_cast<int>(q[7]);
    float* r = results + i * NN_GRID_RESULT_FLOATS;
    leafLayout(d, leaf, opt(q[1]), opt(q[2]), decodeAvail(q[3]), decodeAvail(q[4]), opt(q[5]), opt(q[6]), (flags & 1) != 0, r);
    if (!std::isnan(gAnswer)) r[0] = r[1] = r[2] = gAnswer;
    // what was not asked for is not computed: NaN here, so the oracle comparison shows if the grid ever reads it
    if (!(flags & 2)) r[0] = NAN;
    if (!(flags & 4)) r[1] = NAN;
  }
}

// ---- I/O ----------------------------------------------------------------------------------------------------------
bool parse(const std::string& line, Case& c) {
  std::istringstream in(line);
  std::vector<float> v;
  std::string t;
  while (in >> t) v.push_back(t == "NaN" || t == "nan" ? NAN : std::strtof(t.c_str(), nullptr));
  if (v.empty()) return false;
  size_t i = 0;
  size_t nc = static_cast<size_t>(v[i++]);
  if (nc < NN_GRID_CONTAINER_HEADER || i + nc >= v.size()) return false;
  c.container.assign(v.begin() + i, v.begin() + i + nc);
  i += nc;
  c.count = static_cast<int>(v[i++]);
  if (c.count < 0 || i + static_cast<size_t>(c.count) * 51 > v.size()) return false;
  for (int k = 0; k < c.count; k++) {
    c.items.insert(c.items.end(), v.begin() + i, v.begin() + i + 48);
    c.items.insert(c.items.end(), NN_GRID_ITEM_FLOATS - 48, 0.f); // (48..51: calc() paddings' px parts, not in case files)
    c.content.insert(c.content.end(), v.begin() + i + 48, v.begin() + i + 51);
    i += 51;
  }
  return true;
}

std::string fmt(float f) {
  if (std::isnan(f)) return "NaN";
  char b[32];
  std::snprintf(b, sizeof b, "%.9g", f);
  return b;
}

std::string serialize(const Case& c) {
  std::string s = std::to_string(c.container.size());
  for (float f : c.container) s += " " + fmt(f);
  s += " " + std::to_string(c.count);
  for (int k = 0; k < c.count; k++) {
    for (int j = 0; j < 48; j++) s += " " + fmt(c.items[k * NN_GRID_ITEM_FLOATS + j]);
    for (int j = 0; j < 3; j++) s += " " + fmt(c.content[k * 3 + j]);
  }
  return s;
}

int layout(const Case& c, int mode, std::vector<float>& out) {
  out.assign(NN_GRID_OUT_HEADER + NN_GRID_OUT_ITEM * c.count, -12345.f);
  MockContext mc{&c};
  return nn_grid_compute(c.container.data(), static_cast<int>(c.container.size()), c.items.data(), c.count, mode, mockMeasure, &mc, out.data());
}

#ifdef NN_GRID_CACHE_TEST
YGSize noMeasure(YGNodeConstRef, float, YGMeasureMode, float, YGMeasureMode) { return {0, 0}; } // YGNodeMarkDirty needs one
struct Nodes { // a clean Yoga root per item (the runtimes' grid items), forgotten and freed with the case
  std::vector<YGNodeRef> n;
  explicit Nodes(int count) {
    for (int i = 0; i < count; i++) {
      YGNodeRef x = YGNodeNew();
      YGNodeSetMeasureFunc(x, noMeasure);
      YGNodeCalculateLayout(x, YGUndefined, YGUndefined, YGDirectionLTR);
      n.push_back(x);
    }
  }
  ~Nodes() { for (YGNodeRef x : n) { nn_grid_cache_forget(x); YGNodeFree(x); } }
  Nodes(const Nodes&) = delete;
  Nodes& operator=(const Nodes&) = delete;
};

int layoutCached(const Case& c, int mode, std::vector<float>& out, Nodes& nodes) {
  out.assign(NN_GRID_OUT_HEADER + NN_GRID_OUT_ITEM * c.count, -12345.f);
  MockContext mc{&c};
  return nn_grid_compute_cached(c.container.data(), static_cast<int>(c.container.size()), c.items.data(), c.count,
                                reinterpret_cast<void* const*>(nodes.n.data()), mode, mockMeasure, &mc, out.data());
}

// compute-once (nn_grid_once.cpp): a computation within the current pass; `packed` false: the pass's kept items
int layoutPass(const Case& c, const void* grid, int mode, std::vector<float>& out, Nodes& nodes, bool packed) {
  out.assign(NN_GRID_OUT_HEADER + NN_GRID_OUT_ITEM * c.count, -12345.f);
  MockContext mc{&c};
  return nn_grid_compute_pass(grid, c.container.data(), static_cast<int>(c.container.size()), packed ? c.items.data() : nullptr, c.count,
                              packed ? reinterpret_cast<void* const*>(nodes.n.data()) : nullptr, mode, mockMeasure, &mc, out.data());
}
bool gArenaOn = false; // NN_GRID_ARENA: every computation with the scratch arena (ASan poisons what it rewinds)
bool gRunOnce = false; // `run-once`: each case's layout from a pass (sized, then laid out from the kept items)
#endif

std::string result(const Case& c) {
  std::vector<float> out;
#ifdef NN_GRID_CACHE_TEST
  Nodes nodes(c.count);
  int r;
  if (gRunOnce) {
    nn_grid_pass_begin();
    r = layoutPass(c, &c, NN_GRID_COMPUTE_SIZE, out, nodes, true);
    if (r == 0) r = layoutPass(c, &c, NN_GRID_PERFORM_LAYOUT, out, nodes, false); // the items kept by the first
    nn_grid_pass_end();
  } else {
    r = layoutCached(c, NN_GRID_PERFORM_LAYOUT, out, nodes);
    if (r == 0) r = layoutCached(c, NN_GRID_PERFORM_LAYOUT, out, nodes); // the second: from the cache
  }
#else
  int r = layout(c, NN_GRID_PERFORM_LAYOUT, out);
#endif
  if (r != 0) return "skip " + std::to_string(r);
  std::string s = "ok " + fmt(out[0]) + " " + fmt(out[1]);
  for (int k = 0; k < c.count; k++)
    for (int j = 0; j < 4; j++) s += " " + fmt(out[NN_GRID_OUT_HEADER + k * NN_GRID_OUT_ITEM + j]);
  return s;
}

// ---- Random cases -------------------------------------------------------------------------------------------------
// Draws come from a seeded generator (gen, fuzz) or from libFuzzer's input bytes (the fuzz target): the same
// generator either way, so libFuzzer's coverage guidance mutates choices, not raw floats.
struct Gen {
  std::mt19937 rng;
  const uint8_t* bytes = nullptr;
  size_t size = 0, pos = 0;
  explicit Gen(uint32_t seed) : rng(seed) {}
  Gen(const uint8_t* data, size_t n) : rng(0), bytes(data), size(n) {}
  uint32_t raw() {
    if (!bytes) return static_cast<uint32_t>(rng());
    uint32_t v = 0;
    for (int k = 0; k < 4; k++) v = (v << 8) | (pos < size ? bytes[pos++] : 0);
    return v;
  }
  int ri(int lo, int hi) { return lo + static_cast<int>(raw() % static_cast<uint32_t>(hi - lo + 1)); }
  float rf(float lo, float hi) { return lo + static_cast<float>(raw() / 4294967296.0) * (hi - lo); }
  bool chance(float p) { return rf(0, 1) < p; }
  float px() { return chance(0.2f) ? 0.f : std::round(rf(0, 300)); }
  float pct() { return std::round(rf(0, 100)) / 100.f; }
  void push(std::vector<float>& v, float a, float b) { v.push_back(a); v.push_back(b); }
  void trackFn(std::vector<float>& v, bool fixedOnly) {
    // min
    int mt = fixedOnly ? (chance(0.8f) ? 1 : 2) : std::vector<int>{0, 0, 1, 1, 2, 4, 5}[ri(0, 6)];
    if (!fixedOnly && chance(0.4f)) { // a bare fr / fit-content / minmax with a flexible or fixed max
      int xt = std::vector<int>{3, 3, 3, 6, 7, 1, 0, 4, 5, 2}[ri(0, 9)];
      push(v, xt == 3 ? 0.f : static_cast<float>(mt), mt == 1 ? px() : pct());
      push(v, static_cast<float>(xt), xt == 3 ? std::round(rf(0, 4) * 2) / 2 : xt == 1 || xt == 6 ? px() : pct());
      return;
    }
    float mv = mt == 1 ? px() : pct();
    push(v, static_cast<float>(mt), mv);
    if (chance(0.6f)) push(v, static_cast<float>(mt), mv); // a single breadth
    else {
      int xt = fixedOnly ? std::vector<int>{1, 2, 3, 0}[ri(0, 3)] : ri(0, 7);
      push(v, static_cast<float>(xt), xt == 3 ? std::round(rf(0, 4) * 2) / 2 : xt == 1 || xt == 6 ? px() : pct());
    }
  }
  void trackList(std::vector<float>& v, bool singles) {
    int n = chance(0.15f) ? 0 : ri(1, 6);
    bool hasRepeat = !singles && chance(0.25f);
    int repeatAt = hasRepeat ? ri(0, n) : -1;
    bool fixedAll = hasRepeat && chance(0.8f);
    v.push_back(static_cast<float>(n + (hasRepeat ? 1 : 0)));
    for (int i = 0; i <= n; i++) {
      if (i == repeatAt) {
        v.push_back(static_cast<float>(ri(1, 2)));
        int k = ri(chance(0.05f) ? 0 : 1, 3);
        v.push_back(static_cast<float>(k));
        for (int j = 0; j < k; j++) trackFn(v, fixedAll);
      }
      if (i < n) { v.push_back(0); trackFn(v, fixedAll); }
    }
  }
  void line(std::vector<float>& v) {
    int k = std::vector<int>{0, 0, 0, 1, 1, 2}[ri(0, 5)];
    v.push_back(static_cast<float>(k));
    v.push_back(k == 1 ? static_cast<float>(ri(-6, 8)) : k == 2 ? static_cast<float>(ri(chance(0.05f) ? 0 : 1, 4)) : 0.f);
  }
  void len(std::vector<float>& v, bool allowAuto, bool none) {
    int t = ri(0, 4);
    if (t == 0 || t == 3) push(v, none ? 8.f : 0.f, 0);
    else if (t == 1 || t == 4) push(v, 1, px());
    else push(v, 2, pct());
    (void)allowAuto;
  }
  Case make() {
    Case c;
    auto& h = c.container;
    h.assign(NN_GRID_CONTAINER_HEADER, 0.f);
    h[0] = static_cast<float>(ri(0, 3));
    h[1] = chance(0.3f) ? 2.f : 1.f; h[2] = h[1] == 2 ? pct() / 4 : std::round(rf(0, 24));
    h[3] = chance(0.3f) ? 2.f : 1.f; h[4] = h[3] == 2 ? pct() / 4 : std::round(rf(0, 24));
    auto ca = [&]() { return static_cast<float>(ri(0, 9) + (chance(0.1f) ? 16 : 0)); };
    auto ia = [&]() { return static_cast<float>(ri(0, 9) + (chance(0.1f) ? 16 : 0)); };
    h[5] = chance(0.6f) ? 0.f : ca(); h[6] = chance(0.6f) ? 0.f : ca();
    h[7] = chance(0.6f) ? 0.f : ia(); h[8] = chance(0.6f) ? 0.f : ia();
    h[9] = chance(0.6f) ? std::round(rf(0, 900)) : NAN;
    h[10] = chance(0.3f) ? std::round(rf(0, 900)) : NAN;
    h[11] = chance(0.6f) ? std::round(rf(0, 900)) : chance(0.5f) ? -1.f : -2.f;
    h[12] = chance(0.5f) ? std::round(rf(0, 900)) : chance(0.5f) ? -1.f : -2.f;
    for (int k = 13; k <= 16; k++) h[k] = chance(0.12f) ? std::round(rf(0, 800)) : NAN;
    trackList(h, false);
    trackList(h, false);
    trackList(h, true);
    trackList(h, true);
    c.count = chance(0.05f) ? 0 : ri(1, 14);
    for (int i = 0; i < c.count; i++) {
      std::vector<float> d;
      for (int k = 0; k < 4; k++) line(d);
      len(d, true, false); len(d, true, false);         // width, height
      if (chance(0.7f)) { push(d, 0, 0); push(d, 0, 0); } else { len(d, true, false); len(d, true, false); } // min
      if (chance(0.7f)) { push(d, 8, 0); push(d, 8, 0); } else { len(d, false, true); len(d, false, true); } // max
      for (int k = 0; k < 4; k++) { // margins
        int t = std::vector<int>{1, 1, 1, 0, 2}[ri(0, 4)];
        push(d, static_cast<float>(t), t == 1 ? (chance(0.6f) ? 0.f : std::round(rf(-20, 30))) : t == 2 ? pct() / 5 : 0.f);
      }
      for (int k = 0; k < 4; k++) { if (chance(0.15f)) push(d, 2, pct() / 5); else push(d, 1, chance(0.6f) ? 0.f : std::round(rf(0, 20))); }
      for (int k = 0; k < 4; k++) d.push_back(chance(0.7f) ? 0.f : std::round(rf(0, 6)));
      d.push_back(chance(0.2f) ? 1.f : 0.f);
      d.push_back(chance(0.1f) ? rf(0.25f, 4) : NAN);
      d.push_back(static_cast<float>(chance(0.8f) ? 0 : ri(1, 4)));
      d.push_back(static_cast<float>(chance(0.8f) ? 0 : ri(1, 4)));
      d.push_back(chance(0.6f) ? -1.f : ia());
      d.push_back(chance(0.6f) ? -1.f : ia());
      d.push_back(static_cast<float>(chance(0.9f) ? 0 : ri(1, 3)));
      d.push_back(0);
      d.resize(NN_GRID_ITEM_FLOATS, 0.f); // (48..51: calc() paddings' px parts, 0: no extra draws, the cases stay the same)
      c.items.insert(c.items.end(), d.begin(), d.end());
      float maxW = std::round(rf(0, 400));
      c.content.push_back(std::round(rf(0, maxW)));
      c.content.push_back(maxW);
      c.content.push_back(chance(0.2f) ? 0.f : std::round(rf(10, 24)));
    }
    return c;
  }
};

// ---- Invariants -----------------------------------------------------------------------------------------------------
int failures = 0;
#ifdef NN_GRID_CACHE_TEST
long cacheServed = 0; // cases whose undirtied change the cache answered with the old sizes
#endif
void fail(const Case& c, const char* what) {
  failures++;
  std::fprintf(stderr, "INVARIANT %s\n%s\n", what, serialize(c).c_str());
#ifdef NN_GRID_FUZZ_TARGET
  std::abort(); // libFuzzer keeps the input
#endif
}

#ifdef NN_GRID_CACHE_TEST
bool same(const std::vector<float>& x, const std::vector<float>& y) { return x.size() == y.size() && std::memcmp(x.data(), y.data(), x.size() * sizeof(float)) == 0; }

void checkCache(const Case& c, const std::vector<float>& a) {
  Nodes nodes(c.count);
  std::vector<float> x;
  for (int round = 0; round < 2; round++) // cold, then from the cache
    if (layoutCached(c, NN_GRID_PERFORM_LAYOUT, x, nodes) != 0 || !same(x, a)) { fail(c, round ? "cached layout (warm) differs" : "cached layout (cold) differs"); return; }
  if (layoutCached(c, NN_GRID_COMPUTE_SIZE, x, nodes) != 0 || x[0] != a[0] || x[1] != a[1]) { fail(c, "cached compute-size differs"); return; }
  if (c.count == 0) return;
  // an item's content changes and its root turns dirty (then laid out, as the runtimes' measuring does): the cache
  // must answer the new sizes
  const int k = static_cast<int>(c.content.size() / 3) / 2;
  Case m = c;
  m.content[k * 3 + 1] = fin(m.content[k * 3 + 1]) * 1.5f + 37.f;
  m.content[k * 3] = fin(m.content[k * 3]) + 11.f;
  std::vector<float> fresh;
  if (layout(m, NN_GRID_PERFORM_LAYOUT, fresh) != 0) return;
  YGNodeMarkDirty(nodes.n[k]);
  YGNodeCalculateLayout(nodes.n[k], YGUndefined, YGUndefined, YGDirectionLTR);
  for (int round = 0; round < 2; round++)
    if (layoutCached(m, NN_GRID_PERFORM_LAYOUT, x, nodes) != 0 || !same(x, fresh)) { fail(c, round ? "stale after a change (warm)" : "stale after a change"); return; }
  // the same change with no dirty node is answered from the cache (the old sizes): proof the cache is in the path
  m.content[k * 3 + 1] += 1000.f;
  if (layout(m, NN_GRID_PERFORM_LAYOUT, fresh) == 0 && layoutCached(m, NN_GRID_PERFORM_LAYOUT, x, nodes) == 0 && !same(x, fresh)) cacheServed++;
}

// compute-once, with the cache off and on: within a pass every way of answering gives the uncached bytes; the next
// pass starts fresh (nothing kept)
void checkOnce(const Case& c, const std::vector<float>& a) {
  for (int cacheMode : {0, 1 | 4 | 8}) {
    nn_grid_cache_set_mode(cacheMode);
    nn_grid_once_set_mode(1 | (gArenaOn ? 2 : 0));
    Nodes nodes(c.count);
    std::vector<float> x;
    const char* what = nullptr;
    nn_grid_pass_begin();
    if (layoutPass(c, &c, NN_GRID_COMPUTE_SIZE, x, nodes, true) != 0 || x[0] != a[0] || x[1] != a[1]) what = "once: compute-size differs";
    else if (layoutPass(c, &c, NN_GRID_PERFORM_LAYOUT, x, nodes, false) != 0 || !same(x, a)) what = "once: layout from the kept items differs";
    else if (layoutPass(c, &c, NN_GRID_PERFORM_LAYOUT, x, nodes, true) != 0 || !same(x, a)) what = "once: second layout differs";
    std::vector<float> fresh;
    Case m = c;
    const int k = static_cast<int>(c.content.size() / 3) / 2;
    if (!what && c.count > 0 && cacheMode == 0) { // a change between passes (the runtimes change nothing within one)
      m.content[k * 3 + 1] = fin(m.content[k * 3 + 1]) * 1.5f + 37.f;
      m.content[k * 3] = fin(m.content[k * 3]) + 11.f;
    }
    nn_grid_pass_end();
    if (!what && c.count > 0 && cacheMode == 0) { // the next pass: nothing kept
      if (layout(m, NN_GRID_PERFORM_LAYOUT, fresh) == 0) {
        nn_grid_pass_begin();
        if (layoutPass(m, &c, NN_GRID_PERFORM_LAYOUT, x, nodes, false) != 1) what = "once: items kept across passes";
        else if (layoutPass(m, &c, NN_GRID_PERFORM_LAYOUT, x, nodes, true) != 0 || !same(x, fresh)) what = "once: stale in the next pass";
        nn_grid_pass_end();
      }
    }
    nn_grid_once_set_mode(gArenaOn ? 2 : 0);
    nn_grid_cache_set_mode(1 | 4 | 8);
    if (what) { fail(c, what); return; }
  }
}
#endif

void check(const Case& c) {
  std::vector<float> a, b, s;
  int ra = layout(c, NN_GRID_PERFORM_LAYOUT, a);
  int rb = layout(c, NN_GRID_PERFORM_LAYOUT, b);
  int rs = layout(c, NN_GRID_COMPUTE_SIZE, s);
  if (ra != 0) { if (ra != rb || ra != rs) fail(c, "inconsistent error"); return; }
  if (std::memcmp(a.data(), b.data(), a.size() * sizeof(float)) != 0) fail(c, "not deterministic");
  for (size_t i = NN_GRID_OUT_HEADER; i < s.size(); i++)
    if (s[i] != -12345.f) { fail(c, "compute-size wrote item frames"); break; }
  if (rs != 0 || s[0] != a[0] || s[1] != a[1]) fail(c, "compute-size differs from perform-layout");
  for (size_t i = 0; i < a.size(); i++) {
    if (i == 2) continue; // the baseline may be NaN
    if (!std::isfinite(a[i])) { fail(c, "not finite"); return; }
  }
  if (a[0] < 0 || a[1] < 0) fail(c, "negative container size");
#ifdef NN_GRID_CACHE_TEST
  checkCache(c, a);
  checkOnce(c, a);
#endif
  for (int k = 0; k < c.count; k++) {
    const float* o = a.data() + NN_GRID_OUT_HEADER + k * NN_GRID_OUT_ITEM;
    const float* r = o + 4;
    if (o[2] < 0 || o[3] < 0 || r[2] < -0.001f || r[3] < -0.001f) { fail(c, "negative item or area size"); return; }
    // an item that fits its area (border box + margins, margins >= 0 px or auto) lies inside it
    const float* d = c.items.data() + k * NN_GRID_ITEM_FLOATS;
    float m[4];
    bool plain = true;
    for (int j = 0; j < 4; j++) {
      int tag = ival(d[20 + 2 * j]);
      if (tag == 0) m[j] = 0;
      else if (tag == 1 && d[21 + 2 * j] >= 0) m[j] = d[21 + 2 * j];
      else { plain = false; m[j] = 0; }
    }
    // baseline-aligned items are shimmed down by their row's baseline (Taffy's 11.5.1); not checked
    const int alignSelf = d[44] < 0 || !std::isfinite(d[44]) ? ival(c.container[7]) : ival(d[44]);
    if ((alignSelf & 15) == 7) plain = false;
    // 0.01 px, or float precision at large coordinates (a 341,000 px offset is only 0.03 px exact)
    const float e = std::fmax(0.01f, 4e-7f * std::fmax(std::fabs(r[1]) + std::fabs(r[3]), std::fabs(r[0]) + std::fabs(r[2])));
    if (plain && o[2] + m[0] + m[1] <= r[2] && o[3] + m[2] + m[3] <= r[3] &&
        (o[0] < r[0] - e || o[1] < r[1] - e || o[0] + o[2] > r[0] + r[2] + e || o[1] + o[3] > r[1] + r[3] + e))
    {
      char msg[256];
      std::snprintf(msg, sizeof msg, "item %d fits its grid area (%g %g %g %g) but lies outside it (%g %g %g %g)", k, r[0], r[1], r[2], r[3], o[0], o[1], o[2], o[3]);
      fail(c, msg);
    }
  }
}


// Hand-made edge inputs (harness edge): the decoders' finite out-of-range numbers (each int-decoded field set to
// +-1e30: no float-cast-overflow, a malformed or default value) and extreme aspect-ratios (1e-37 x 100px once made a
// NaN measurement-cache key and a null dereference), huge measured sizes, each against the invariants.
int edge() {
  auto base = []() {
    Case c;
    c.container.assign(NN_GRID_CONTAINER_HEADER, 0.f);
    c.container[1] = 1; c.container[2] = 8; c.container[3] = 1; c.container[4] = 8;
    c.container[9] = 600; c.container[10] = NAN; c.container[11] = 600; c.container[12] = -2;
    for (int k = 13; k <= 16; k++) c.container[k] = NAN;
    float lists[] = {2, 0, 1, 100, 3, 1, 1, 1, 1, 80, 3, 1,    // columns: minmax(100px, 1fr) repeat(auto-fill, minmax(80px, 1fr))
                     1, 0, 1, 40, 1, 40,                         // rows: 40px
                     0, 1, 0, 0, 0, 0, 0};                       // auto columns: none; auto rows: auto
    c.container.insert(c.container.end(), std::begin(lists), std::end(lists));
    c.count = 3;
    for (int i = 0; i < c.count; i++) {
      std::vector<float> d(NN_GRID_ITEM_FLOATS, 0.f);
      d[16] = 8; d[18] = 8; d[41] = NAN; d[44] = -1; d[45] = -1;
      if (i == 1) { d[0] = 1; d[1] = 2; d[2] = 2; d[3] = 2; d[8] = 1; d[9] = 100; } // column 2 / span 2, width 100px
      c.items.insert(c.items.end(), d.begin(), d.end());
      c.content.push_back(30); c.content.push_back(120); c.content.push_back(18);
    }
    return c;
  };
  long n = 0;
  auto run = [&](const Case& c) { check(c); n++; };
  // Measuring a child's baseline can lay out another grid after the parent has aligned its tracks.
  // The parent still needs its own lines to position absolutely positioned children.
  {
    const Case parent = base();
    Case child = base();
    child.container[9] = child.container[11] = 180;
    auto lines = [] {
      std::vector<float> result(nn_grid_last_lines(nullptr, 0));
      nn_grid_last_lines(result.data(), static_cast<int>(result.size()));
      return result;
    };
    const int mode = NN_GRID_PERFORM_LAYOUT | NN_GRID_FIRST_BASELINE;
    std::vector<float> out;
    if (layout(parent, mode, out)) fail(parent, "parent layout failed");
    const auto expected = lines();
    struct Nested { MockContext outer; const Case* inner; bool measured; } nested{{&parent}, &child, false};
    auto measure = [](void* ctx, int32_t count, const float* requests, float* results) {
      auto& state = *static_cast<Nested*>(ctx);
      std::vector<float> inner;
      if (layout(*state.inner, NN_GRID_PERFORM_LAYOUT, inner)) fail(*state.inner, "nested layout failed");
      state.measured = true;
      mockMeasure(&state.outer, count, requests, results);
    };
    if (nn_grid_compute(parent.container.data(), static_cast<int>(parent.container.size()), parent.items.data(),
                        parent.count, mode, measure, &nested, out.data()) ||
        !nested.measured || expected.empty() || lines() != expected)
      fail(parent, "a nested layout replaced its parent's grid lines");
    n++;
  }
  // the skeptic's repro: an auto-sized grid with no tracks, item 0 width 100px and the aspect-ratio
  auto implicit = [](float ar) { // no tracks: one implicit column, a row per item
    Case c;
    c.container.assign(NN_GRID_CONTAINER_HEADER + 4, 0.f);
    c.container[9] = NAN; c.container[10] = NAN; c.container[11] = 800; c.container[12] = -2;
    for (int k = 13; k <= 16; k++) c.container[k] = NAN;
    c.count = 3;
    for (int i = 0; i < c.count; i++) {
      std::vector<float> d(NN_GRID_ITEM_FLOATS, 0.f);
      d[16] = 8; d[18] = 8; d[41] = NAN; d[44] = -1; d[45] = -1;
      if (i == 0) { d[8] = 1; d[9] = 100; d[41] = ar; }
      c.items.insert(c.items.end(), d.begin(), d.end());
      c.content.push_back(50); c.content.push_back(50); c.content.push_back(20);
    }
    return c;
  };
  for (float ar : {1.f, 1e-30f, 1e-37f, 1e-38f, 1e-45f, 1e30f, 3e38f}) {
    run(implicit(ar));
    for (int axis = 0; axis < 2; axis++) { // the ratio against a height, and in a sized grid
      Case b = base();
      float* d = &b.items[NN_GRID_ITEM_FLOATS];
      d[8 + 2 * axis] = 1; d[9 + 2 * axis] = 100; d[10 - 2 * axis] = 0; d[41] = ar;
      run(b);
    }
  }
  // a measure callback answering huge finite sizes (3e38 px: two of them sum to inf): the outputs stay finite
  for (float big : {1e8f, 1e30f, 3e38f}) {
    gAnswer = big;
    run(base());
    run(implicit(NAN));
    gAnswer = NAN;
  }
  // the skeptic's raw fuzzer: a max-content grid, margin-right -2.6e36 % against margin-left auto (an inf x before
  // margins were clamped from below)
  {
    Case c;
    if (!parse("28 0 0 -87 0 0 0 127.5 inf nan nan nan nan nan nan nan inf nan nan nan 0 -inf nan 0 0 0 0 0 0 1 0 0 0 0 0 0 "
               "84.5 0 0 0 1e+30 0 23.5 -2 0 7.28368 0 nan nan nan nan nan 2.5 -2.61675e+36 -2.61675e+36 -2.61675e+36 "
               "-2.61675e+36 -2.61675e+36 -2.61675e+36 -2.61675e+36 -1.62841e-24 -1e+30 127.5 127.5 0 0 nan 0 0 0 0 60 nan "
               "0 0 -1 0 0 500 500 18", c)) { std::fprintf(stderr, "edge: bad case\n"); return 1; }
    run(c);
  }
  // the raw fuzzer again: auto rows minmax(auto, 3.85e-37fr) (space shared in proportion to the flex factors: / 1e-37
  // overflowed to an inf row position before fr was clamped from below)
  {
    Case c;
    if (!parse(
               "48 nan nan nan nan inf nan 0 nan nan nan nan nan nan 0 0 676 0 0 0 0 0 0 676 0 0 0 0 1 0 11 -1e+30 3 "
               "3.85097e-37 -23 0 0 -48 nan nan nan 0 0 inf 127.5 0 0 0 0 9 0 0 0 0 119.5 0 -1 -1 2 84 0 0 inf 0 nan 0 -inf -1 "
               "-1 127.5 127.5 127.5 2.5 nan -1 0 0 nan nan 376 inf 0 0 0 0 0 0 1 0 2 676 1 0 0 103 103 99 103 50 120 18 103 "
               "103 103 103 103 103 2 103 0 103 0 932 0 0 0 0 0 1 0 11 -1e+30 3 3.85097e-37 -23 0 0 -48 nan nan nan 0 0 nan 0 "
               "0 0 0 0 0 0 119.5 0 -1 -1 2 84 0 0 50 120 18 inf 0 nan 0 -inf -1 -1 127.5 127.5 127.5 2.5 nan -1 0 0 nan nan "
               "376 inf 0 0 0 0 0 0 1 0 2 676 8 116.5 7 0 nan nan -1e+30 1e+30 0 0 0 103 103 nan 99 nan nan nan nan 50 120 18 "
               "nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan "
               "nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan 50 120 18 nan nan nan nan "
               "nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan "
               "nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan 50 120 18 nan nan nan nan nan nan nan nan "
               "nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan "
               "nan nan nan nan nan nan nan nan nan nan nan nan nan 50 120 18 nan nan nan nan nan nan nan nan nan nan nan nan "
               "nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan "
               "nan nan nan nan nan nan nan nan nan 50 120 18 nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan "
               "nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan "
               "nan nan nan nan nan 50 120 18 nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan "
               "nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan nan "
               "nan 50 120 18 ", c)) { std::fprintf(stderr, "edge: bad case\n"); return 1; }
    run(c);
  }
  // every number the decoders turn into an int
  std::vector<int> header = {0, 1, 3, 5, 6, 7, 8};
  std::vector<int> lists = {24, 25, 26, 28, 30, 31, 32, 34, 36, 37, 38, 40, 42, 43, 44, 45, 47}; // counts, kinds, repeat counts, track tags
  std::vector<int> item = {0, 1, 2, 3, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 40, 42, 43, 44, 45, 46};
  for (float v : {1e30f, -1e30f, 3e9f, -3e9f, 2147483648.f}) {
    for (int k : header) { Case c = base(); c.container[k] = v; run(c); }
    for (int k : lists) { Case c = base(); c.container[k] = v; run(c); }
    for (int k : item) for (int i = 0; i < 3; i++) { Case c = base(); c.items[i * NN_GRID_ITEM_FLOATS + k] = v; run(c); }
  }
  // every length value, px and % (negative margins are the one signed length)
  std::vector<int> headerValues = {2, 4, 9, 10, 11, 12, 13, 14, 15, 16};
  std::vector<int> itemValues = {9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 31, 33, 35, 36, 37, 38, 39};
  for (float v : {1e30f, -1e30f, 3e38f, -3e38f}) {
    for (float tag : {1.f, 2.f}) {
      for (int k : headerValues) { Case c = base(); c.container[k] = v; if (k == 2 || k == 4) c.container[k - 1] = tag; run(c); }
      for (int k : itemValues) for (int i = 0; i < 3; i++) {
        Case c = base();
        float* d = &c.items[i * NN_GRID_ITEM_FLOATS];
        d[k] = v;
        if (k < 36) d[k - 1] = tag;
        run(c);
      }
      for (int i = 0; i < 3; i++) for (int axis = 0; axis < 2; axis++) { // an auto margin against a huge negative one
        Case c = base();
        float* d = &c.items[i * NN_GRID_ITEM_FLOATS + 20 + 4 * axis];
        d[0] = 0; d[1] = 0; d[2] = tag; d[3] = v;
        run(c);
      }
      for (int i = 0; i < 3; i++) { // all four margins (their sum)
        Case c = base();
        for (int j = 0; j < 4; j++) { c.items[i * NN_GRID_ITEM_FLOATS + 20 + 2 * j] = tag; c.items[i * NN_GRID_ITEM_FLOATS + 21 + 2 * j] = v; }
        run(c);
      }
    }
  }
  std::printf("edge: %ld cases, %d invariant failures\n", n, failures);
  return failures ? 1 : 0;
}

} // namespace

#ifdef NN_GRID_FUZZ_TARGET
// libFuzzer target (run.sh libfuzzer): one generated case per input, checked against the invariants.
extern "C" int LLVMFuzzerTestOneInput(const uint8_t* data, size_t size) {
  Gen g(data, size);
  check(g.make());
  return 0;
}
#else
int main(int argc, char** argv) {
  std::string cmd = argc > 1 ? argv[1] : "run";
  if (getenv("NN_GRID_ARENA")) nn_grid_arena_set(1); // the scratch arena (nn_grid.cpp)
#ifdef NN_GRID_CACHE_TEST
  gArenaOn = getenv("NN_GRID_ARENA") != nullptr;
#endif
#ifdef NN_GRID_CACHE_TEST
  // the mock leaf reads every request field (+ 8) and is Taffy's leaf, not a binding (+ 4: exact unless asked; nn_grid.h)
  nn_grid_cache_set_mode(getenv("NN_GRID_CACHE_REUSE") ? 1 | 8 : 1 | 4 | 8);
  if (cmd == "run-cached") cmd = "run";
  if (cmd == "run-once" || cmd == "run-once-cached") { // compute-once alone (cache off) or with the cache
    if (cmd == "run-once") nn_grid_cache_set_mode(0);
    nn_grid_once_set_mode(1 | (gArenaOn ? 2 : 0));
    gRunOnce = true;
    cmd = "run";
  }
#endif
  if (cmd == "run") {
    std::string line;
    while (std::getline(std::cin, line)) {
      Case c;
      if (!parse(line, c)) { std::printf("skip parse\n"); continue; }
      std::printf("%s\n", result(c).c_str());
    }
    return 0;
  }
  if (cmd == "gen") {
    Gen g(static_cast<uint32_t>(std::atoi(argv[2])));
    int n = std::atoi(argv[3]);
    for (int i = 0; i < n; i++) std::printf("%s\n", serialize(g.make()).c_str());
    return 0;
  }
  if (cmd == "decode") { // a libFuzzer input file as a case line
    FILE* f = std::fopen(argv[2], "rb");
    if (!f) return 2;
    std::vector<uint8_t> bytes;
    for (int ch; (ch = std::fgetc(f)) != EOF;) bytes.push_back(static_cast<uint8_t>(ch));
    std::fclose(f);
    Gen g(bytes.data(), bytes.size());
    std::printf("%s\n", serialize(g.make()).c_str());
    return 0;
  }
  if (cmd == "edge") return edge();
  if (cmd == "fuzz") {
    double seconds = std::atof(argv[2]);
    Gen g(static_cast<uint32_t>(std::atoi(argv[3])));
    auto t0 = std::chrono::steady_clock::now();
    long n = 0;
    while (std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count() < seconds) {
      check(g.make());
      n++;
      if (failures > 20) break;
    }
    std::printf("fuzz: %ld cases, %d invariant failures\n", n, failures);
#ifdef NN_GRID_CACHE_TEST
    int64_t st[7];
    nn_grid_cache_stats(st);
    std::printf("cache: %lld of %lld requests answered from it; %ld cases served old sizes for an undirtied change\n",
                static_cast<long long>(st[1]), static_cast<long long>(st[0]), cacheServed);
    int64_t os[5];
    nn_grid_once_stats(os);
    std::printf("once%s: %lld of %lld computations from kept items\n", gArenaOn ? " (+ arena)" : "",
                static_cast<long long>(os[1]), static_cast<long long>(os[0]));
#endif
    return failures ? 1 : 0;
  }
  if (cmd == "bench") {
    int items = std::atoi(argv[2]), n = std::atoi(argv[3]);
    Case c;
    c.container.assign(NN_GRID_CONTAINER_HEADER, 0.f);
    c.container[1] = 1; c.container[2] = 16; c.container[3] = 1; c.container[4] = 16;
    c.container[9] = 1000; c.container[10] = NAN; c.container[11] = 1000; c.container[12] = -2;
    for (int k = 13; k <= 16; k++) c.container[k] = NAN;
    // columns: repeat(auto-fill, minmax(160px, 1fr)); rows: none; auto rows: none
    float cols[] = {1, 1, 1, 1, 160, 3, 1};
    c.container.insert(c.container.end(), cols, cols + 7);
    c.container.push_back(0); c.container.push_back(0); c.container.push_back(0);
    c.count = items;
    for (int i = 0; i < items; i++) {
      std::vector<float> d(NN_GRID_ITEM_FLOATS, 0.f);
      d[16] = 8; d[18] = 8; for (int k = 20; k < 28; k += 2) d[k] = 1;
      for (int k = 28; k < 36; k += 2) { d[k] = 1; d[k + 1] = 12; }
      d[44] = -1; d[45] = -1; d[41] = NAN;
      c.items.insert(c.items.end(), d.begin(), d.end());
      c.content.push_back(60); c.content.push_back(80.f + static_cast<float>(i % 7) * 40.f); c.content.push_back(20);
    }
    std::vector<float> out;
    auto t0 = std::chrono::steady_clock::now();
    for (int i = 0; i < n; i++) layout(c, NN_GRID_PERFORM_LAYOUT, out);
    double us = std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - t0).count() / n;
    int64_t st[3];
    nn_grid_stats(st);
    std::printf("bench: %d items, %.1f us per layout; %lld batches, %lld measured over %d layouts\n", items, us,
                static_cast<long long>(st[1]), static_cast<long long>(st[2]), n);
    return 0;
  }
  std::fprintf(stderr, "usage: harness run|gen <seed> <n>|fuzz <seconds> <seed>|bench <items> <n>\n");
  return 2;
}
#endif
