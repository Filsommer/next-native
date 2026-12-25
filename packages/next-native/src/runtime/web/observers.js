// ResizeObserver and IntersectionObserver for elements islands render. Native layout has the sizes and positions
// (forms.js "rect"); after every layout pass and scroll, native reports "layout" (once per run loop turn, only while an
// observer exists), and each observer compares its targets with what it reported last, as a browser does at its
// rendering steps. Both deliver an initial entry for every target they start observing. The viewport is the
// IntersectionObserver root unless `root` names an element (a document: its viewport) (then the target's own rect is used, not clipped by the
// boxes between them); `rootMargin` takes px and % (of the root).
import { domRect, op } from "../forms.js";
import { observe, onNative, pageScroll } from "./window.js";

const g = globalThis;
const active = new Set();
let listening = false;
if (process.env.NODE_ENV !== "production") (g.__nnSizes ||= {}).observers = () => ({ active: active.size }); // (leaks.test.ts)

// While something scrolls (iOS: JS runs on the thread that draws the frames), React renders default updates in slices that
// let the frames through (compiler/islands.ts RECONCILER_EDITS): `__nnScrolls`, until 150 ms after the last scroll report.
let scrolling = 0, scrolledAt = 0;
function scrolls() {
  scrolledAt = Date.now();
  if (scrolling) return;
  g.__nnScrolls = true;
  const over = () => {
    const left = scrolledAt + 150 - Date.now();
    scrolling = left > 0 ? setTimeout(over, left) : 0;
    if (!scrolling) g.__nnScrolls = false;
  };
  scrolling = setTimeout(over, 150);
}

const scrollListeners = new Set();
/** Calls `listener` after any scroll (the page or an overflow box, whoever rendered it), as a capturing "scroll" listener
 *  on a browser's window; returns its removal. iOS reports `scroll`, Android `scrolled` (there React's slices below do
 *  not apply: JS is not on the thread that draws). */
export function onAnyScroll(listener) {
  const own = () => listener();
  scrollListeners.add(own);
  listen();
  return () => void scrollListeners.delete(own);
}
function listen() {
  if (listening) return;
  listening = true;
  onNative("layout", (e) => {
    if (e && e.scroll) scrolls();
    // every ResizeObserver's targets in one native call (as a browser gathers them at once): one "rect" call each, at
    // every layout report, was ~4,000 calls in 40 s, 8 s of the main thread on Edge's signed-in workspace (edge-signed-in-load)
    const resize = [];
    active.forEach((o) => {
      if (o instanceof ResizeObserver) resize.push(...o._targets.keys());
    });
    sized = resize.length > 1 ? sizesOf(resize) : null;
    const intersections = [];
    try {
      active.forEach((o) => {
        if (o instanceof IntersectionObserver) intersections.push(o);
        else o._check();
      });
    } finally { sized = null; }
    checkIntersections(intersections);
    if (e && (e.scroll || e.scrolled)) scrollListeners.forEach((l) => l());
  });
  observe("layout");
}

// Measure the whole group before delivering records. A callback can change the layout,
// take another observer's records, or stop observing a target before its callback runs.
function checkIntersections(observers, force = false) {
  // A positive rootMargin can materialize virtual rows. Only combine reads that ask
  // native for the same band. Keep the single-observer path free of maps and copies.
  const batch = (observers.size ?? observers.length) > 1 ? { groups: new Map() } : null;
  for (const o of observers) if (active.has(o)) o._check(force, batch);
  if (batch) {
    for (const { band, indices, checks } of batch.groups.values()) {
      const rects = rectsOf([...indices.keys()], band);
      for (const [targets, finish] of checks) finish(targets.map((t) => rects[indices.get(t)]));
    }
  }
  for (const o of observers) o._notify();
}

// A scroll can skip distant targets in many observers. Share the wake-up and
// measure all due targets together before any callback can mutate the page.
const settling = new Map();
let settleTimer = 0;
function settle() {
  settleTimer = 0;
  const now = Date.now(), due = [];
  let next = Infinity;
  for (const [observer, deadline] of settling) {
    if (deadline > now) next = Math.min(next, deadline);
    else { settling.delete(observer); due.push(observer); }
  }
  if (next < Infinity) settleTimer = setTimeout(settle, next - now);
  if (due.length) checkIntersections(due, true);
}
function cancelSettle(observer) {
  if (settling.delete(observer) && !settling.size && settleTimer) {
    clearTimeout(settleTimer);
    settleTimer = 0;
  }
}

let initialIntersections;
function track(observer) {
  active.add(observer);
  listen();
  // the first check, after this commit lays out: one for all the targets observed until then (an effect observes a list's
  // 200 rows one by one: one check each read 40,000 rects, 260 ms of main thread at each page of an infinite list)
  // Observers registered together share this first check and its timer.
  if (observer instanceof IntersectionObserver) {
    if (!initialIntersections) {
      initialIntersections = new Set();
      Promise.resolve().then(() => setTimeout(() => {
        const group = initialIntersections;
        initialIntersections = null;
        checkIntersections(group);
      }, 0));
    }
    initialIntersections.add(observer);
    return;
  }
  if (observer._queued) return;
  observer._queued = true;
  Promise.resolve().then(() => setTimeout(() => {
    observer._queued = false;
    if (active.has(observer)) observer._check();
  }, 0));
}

/** React deleted an observed element (host-config.js detachDeletedInstance, the passive phase: the layout report of its
 *  removal may have come before): its observers check again. */
function targetDeleted(target) { active.forEach((o) => { if (o._targets.has(target)) track(o); }); }

/** The native id of an island's element, or of a page element document.querySelectorAll found (web/document.js pageQuery) */
const idOf = (el) => (!el || el.$nnLite ? undefined : typeof el.nnId === "number" ? el.nnId : typeof el.__nnNode === "number" ? el.__nnNode : undefined);
// document-lite's <html> / <body> (web/document.js): the page's box
const rectOf = (el) => (el && el.$nnLite ? { ...el.getBoundingClientRect(), connected: true } : idOf(el) !== undefined ? op("rect", idOf(el)) : null);
/** The targets' rects for an IntersectionObserver's check: native's "rects" answers all of them in one call, per target
 *  null (no box) or [x, y, width, height] and, where it has a box, its clipped visible rect (null: nothing left) — one
 *  forced layout, a list of 200 rows checked on each scroll frame; a binary without it (an OTA bundle on an older app)
 *  answers nothing: one "rect" each, made the same arrays. Targets that are no element: undefined (skipped). */
function rectsOf(targets, band) {
  const own = targets.map(idOf), ids = own.filter((id) => id !== undefined); // (each read once: a page element's is a native lookup)
  // `band`: [top, bottom] of a viewport root that reaches past the screen (rootMargin): native builds a virtual list's rows
  // there first, as the ones on screen (virtual-lists-on-demand)
  const all = ids.length ? op("rects", 0, band ? { ids, band } : ids) : [];
  const batched = Array.isArray(all) && all.length === ids.length;
  let i = 0;
  return targets.map((t, n) => {
    if (batched && own[n] !== undefined) return all[i++];
    const r = rectOf(t);
    if (!r) return undefined;
    if (!r.connected) return null;
    return "visible" in r ? [r.x, r.y, r.width, r.height, r.visible] : [r.x, r.y, r.width, r.height];
  });
}

/** The targets' sizes from native's "sizes" in one call: target → [contentWidth, contentHeight, offsetWidth, offsetHeight],
 *  false (not connected) or null (no native element); a binary without it (an OTA bundle on an older app): null (each
 *  target reads its "rect"). */
let sized = null;
function sizesOf(targets) {
  const ids = [], keyed = [];
  for (const t of targets) { const id = t.$deleted ? undefined : idOf(t); if (id !== undefined) { ids.push(id); keyed.push(t); } }
  const all = ids.length ? op("sizes", 0, ids) : null;
  if (!Array.isArray(all) || all.length !== ids.length) return null;
  const map = new Map();
  keyed.forEach((t, i) => map.set(t, all[i]));
  return map;
}
/** ResizeObserver's reading of a target: [contentWidth, contentHeight, offsetWidth, offsetHeight], or null (skipped). */
function sizeOf(target, batch) {
  if (batch && batch.has(target)) { const s = batch.get(target); return Array.isArray(s) ? s : null; }
  const r = rectOf(target);
  return r && r.connected ? [r.contentWidth, r.contentHeight, r.offsetWidth ?? r.width, r.offsetHeight ?? r.height] : null;
}

export class ResizeObserver {
  constructor(callback) {
    if (typeof callback !== "function") throw new TypeError("ResizeObserver: callback must be a function");
    this._callback = callback;
    this._targets = new Map(); // target -> [width, height] last reported
  }
  observe(target) {
    if (!this._targets.has(target)) this._targets.set(target, null);
    if (target && target.nnId) target.$observed = targetDeleted;
    track(this);
  }
  unobserve(target) {
    this._targets.delete(target);
    if (!this._targets.size) active.delete(this);
  }
  disconnect() {
    this._targets.clear();
    active.delete(this);
  }
  _check() {
    const entries = [];
    // (the layout report's batch of every observer's targets, else this one's targets in one call)
    const batch = sized || (this._targets.size > 1 ? sizesOf([...this._targets.keys()]) : null);
    for (const [target, last] of this._targets) {
      // an element React deleted (never back): one last entry, 0 x 0, as `display: none` (native's rect is all zeros)
      const gone = target.$deleted, r = gone ? [0, 0, 0, 0] : sizeOf(target, batch);
      if (gone) this.unobserve(target);
      else if (!r) continue;
      const [w, h] = r;
      if (last && last[0] === w && last[1] === h) continue;
      if (!gone) this._targets.set(target, [w, h]);
      const box = (inlineSize, blockSize) => [{ inlineSize, blockSize }];
      entries.push({
        target, contentRect: domRect({ x: 0, y: 0, width: w, height: h }),
        contentBoxSize: box(w, h), borderBoxSize: box(r[2], r[3]), devicePixelContentBoxSize: box(w * g.devicePixelRatio, h * g.devicePixelRatio),
      });
    }
    if (entries.length) this._callback(entries, this);
  }
}

/** `rootMargin`: "10px", "0px 0px 200px", "-10% 0px" → [top, right, bottom, left] in px of a root of `w`×`h`. */
function margins(spec, w, h) {
  const parts = String(spec || "0px").trim().split(/\s+/);
  const [t, r = t, b = t, l = r] = parts;
  const px = (v, of) => (v.endsWith("%") ? (parseFloat(v) / 100) * of : parseFloat(v) || 0);
  return [px(t, h), px(r, w), px(b, h), px(l, w)];
}

/** IntersectionObserverEntry: its rects are made when they are read (an observed list's every row is an entry of the
 *  first check, and most callbacks read `isIntersecting` alone). */
class Entry {
  #rects; #made = [];
  constructor(target, isIntersecting, intersectionRatio, time, ...rects) {
    this.target = target; this.isIntersecting = isIntersecting; this.intersectionRatio = intersectionRatio; this.time = time;
    this.#rects = rects;
  }
  #rect(i) {
    const r = this.#rects[i];
    return this.#made[i] || (this.#made[i] = domRect(r ? { x: r[0], y: r[1], width: r[2], height: r[3] } : null));
  }
  get boundingClientRect() { return this.#rect(0); }
  get rootBounds() { return this.#rect(1); }
  get intersectionRect() { return this.#rect(2); }
}

export class IntersectionObserver {
  constructor(callback, options = {}) {
    if (typeof callback !== "function") throw new TypeError("IntersectionObserver: callback must be a function");
    this._callback = callback;
    this.root = options.root || null;
    this.rootMargin = options.rootMargin || "0px";
    this.thresholds = [].concat(options.threshold ?? 0).map(Number).sort((a, b) => a - b);
    this._targets = new Map(); // target -> state key last reported
    this._entries = null;
    this._far = new Map(); // target -> [the root's scroll x, y when measured, its distance outside the root (px), checks skipped]
    this._spread = 0;
  }
  observe(target) {
    if (!this._targets.has(target)) this._targets.set(target, null);
    if (target && target.nnId) target.$observed = targetDeleted;
    track(this);
  }
  unobserve(target) {
    this._targets.delete(target);
    this._far.delete(target);
    if (this._entries) this._entries = this._entries.filter((entry) => entry.target !== target);
    if (!this._targets.size) { cancelSettle(this); active.delete(this); }
  }
  disconnect() {
    this._targets.clear();
    this._far.clear();
    this._entries = null;
    cancelSettle(this);
    active.delete(this);
  }
  takeRecords() {
    const entries = this._entries;
    this._entries = null;
    return entries || [];
  }
  _notify() {
    const entries = this._entries;
    if (!entries?.length) return;
    this._entries = null;
    try { this._callback(entries, this); } catch (e) { g.reportError(e); }
  }
  /** `force`: every target measured. Otherwise a target last seen outside the root by more than the root (the page, an
   *  element root its own content) has scrolled since is not measured (that scroll cannot have brought it in: a long list
   *  of rows stays cheap on each scroll frame); at least every 8th check measures it anyway (staggered across targets)
   *  (boxes scrolled inside the root, layout moves), and a check that skipped some is followed by a full one once the
   *  reports pause (200 ms). */
  _check(force, batch) {
    // a Document root is its viewport, as the implicit root (floating-ui's `root: html.ownerDocument`)
    const viewport = !this.root || this.root.$nnLite === "document";
    const base = !viewport ? rectOf(this.root) : { x: 0, y: 0, width: g.innerWidth, height: g.innerHeight, connected: true };
    if (!base || !base.connected) return;
    const [mt, mr, mb, ml] = margins(this.rootMargin, base.width, base.height);
    // (`below`: a page that ends in the bottom bar's band does not scroll (SPEC §10.5): what is there is in view, or an
    // infinite list's empty sentinel would never be)
    const at = !viewport ? null : batch ? (batch.page ??= pageScroll()) : pageScroll();
    const rx0 = base.x - ml, ry0 = base.y - mt, rx1 = base.x + base.width + mr, ry1 = base.y + base.height + mb + ((at && at.below) || 0);
    const sx = (at ? at.x : base.scrollLeft) || 0, sy = (at ? at.y : base.scrollTop) || 0;
    const targets = [];
    let skipped = false;
    for (const t of this._targets.keys()) {
      const f = !force && !t.$deleted && this._far.get(t);
      if (f && f[3] < 8 && Math.abs(sx - f[0]) + Math.abs(sy - f[1]) < f[2]) { f[3]++; skipped = true; continue; }
      targets.push(t);
    }
    if (skipped) {
      settling.set(this, Date.now() + 200);
      if (!settleTimer) settleTimer = setTimeout(settle, 200);
    } else cancelSettle(this);
    if (!targets.length) return;
    const band = viewport && (ry0 < base.y || ry1 > base.y + base.height) ? [ry0, ry1] : null;
    const finish = (rects) => this._measure(targets, rects, viewport, sx, sy, rx0, ry0, rx1, ry1);
    if (!batch) return finish(rectsOf(targets, band));
    const key = band && band.join(",");
    let group = batch.groups.get(key);
    if (!group) batch.groups.set(key, group = { band, indices: new Map(), checks: [] });
    for (const t of targets) if (!group.indices.has(t)) group.indices.set(t, group.indices.size);
    group.checks.push([targets, finish]);
  }
  _measure(targets, rects, viewport, sx, sy, rx0, ry0, rx1, ry1) {
    const entries = [], th = this.thresholds;
    let deleted = null; // targets React deleted: their last entry (not intersecting), then they are dropped
    const rootRect = [rx0, ry0, rx1 - rx0, ry1 - ry0], time = g.performance ? g.performance.now() : Date.now();
    // no allocation for a target whose state stays (the common case on a scroll frame: interpreters run this per row)
    for (let n = 0; n < targets.length; n++) {
      const a = rects[n];
      if (a === undefined) continue;
      const target = targets[n];
      if (!a && target.$deleted) (deleted ||= []).push(target);
      // with the viewport as root, the target as the boxes around it that clip (overflow) leave it (null when nothing
      // is left); an element root: its own rect
      const v = !a ? null : viewport && a.length > 4 ? a[4] : a;
      const left = v ? Math.max(v[0], rx0) : 0, top = v ? Math.max(v[1], ry0) : 0;
      const right = v ? Math.min(v[0] + v[2], rx1) : -1, bottom = v ? Math.min(v[1] + v[3], ry1) : -1;
      const touches = !!a && right >= left && bottom >= top;
      const area = a ? a[2] * a[3] : 0;
      const ratio = !touches ? 0 : area > 0 ? (Math.max(0, right - left) * Math.max(0, bottom - top)) / area : 1;
      let index = 0;
      for (let k = 0; k < th.length; k++) if (th[k] === 0 ? touches : ratio >= th[k]) index++;
      // as Chromium (IntersectionGeometry: threshold index > 0): below the smallest threshold it is not intersecting
      // (Motion's `amount: 0.5` / "all" waits for that share; Chrome 157: ratio 0.31 at threshold 0.5 → false)
      const isIntersecting = index > 0;
      // how far outside the root it is (0: touching, clipped away or no box: measured each check)
      const gap = v && !touches ? Math.max(v[1] - ry1, ry0 - (v[1] + v[3]), v[0] - rx1, rx0 - (v[0] + v[2])) : 0;
      // (the forced re-measures of far targets spread over the 8 checks: no check measures them all)
      if (gap > 0) this._far.set(target, [sx, sy, gap, (this._spread = (this._spread + 1) % 8)]); else this._far.delete(target);
      const key = index * 2 + (isIntersecting ? 1 : 0);
      if (key === this._targets.get(target)) continue;
      this._targets.set(target, key);
      entries.push(new Entry(target, isIntersecting, ratio, time, a, rootRect, touches ? [left, top, right - left, bottom - top] : null));
    }
    if (deleted) for (const t of deleted) this.unobserve(t);
    if (entries.length) this._entries = this._entries ? this._entries.concat(entries) : entries;
  }
}
