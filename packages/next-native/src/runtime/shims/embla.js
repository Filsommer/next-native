// embla-carousel in the islands bundle (SPEC §10.1): the same API over a native scroll view. The viewport (the root
// Embla is given, shadcn's CarouselContent `overflow-hidden` div) becomes an overflow box on the carousel's axis, so the
// platform scrolls it: drags, momentum and the rubber band are UIScrollView's / Android's, with no JS per frame. Embla's
// own geometry (8.6: alignment, slidesToScroll groups, containScroll, the loop's content size and canLoop) is computed
// here from the slides' layout boxes (offset*, as Embla's NodeRects), and native gets the result as `$nnCarousel`
// {axis, snaps (scroll offsets), loop (the period, 0: none), skip, drag, threshold, duration, drift, start (the offset
// it attaches at: startIndex's snap)}: where a drag lets
// go it rests on a snap as Embla's DragHandler picks it (the next snap past its threshold, several with skipSnaps,
// none with dragFree), scrollTo animates with Embla's scroll body (duration, friction 0.68), and a loop re-tiles the
// slide views around the viewport while the offset runs freely (DOM/NNCarousel.swift, render/NNCarousel.kt).
// JS follows the offset from scroll events: select (the snap a release or scrollTo heads for, `scrollTarget`), scroll,
// settle, slidesInView, pointerDown/pointerUp. The web keeps real Embla. Not here: direction "rtl" (overflow boxes scroll
// right-to-left natively, but the native carousel's offsets, snaps and loop are left-to-right: the carousel stays at its
// first slide, a dev warning says so), containScroll false's
// space before the first snap, watchFocus, internalEngine's animation parts (scrollBody, translate, animation: plugins
// that drive Embla's engine are web islands, compiler/dom.ts; app code reading them gets undefined). internalEngine has
// what Embla's tween examples read: slideRegistry, location, target, options, slideLooper.loopPoints.
import { op, runtime } from "../forms.js";
import { document as documentLite } from "../web/document.js";

const g = globalThis;
const abs = Math.abs;
const last = (a) => a[a.length - 1];
const keys = (a) => a.map((_, i) => i);
const range = (n, start = 0) => Array.from({ length: n }, (_, i) => start + i);

export const defaultOptions = {
  align: "center", axis: "x", container: null, slides: null, containScroll: "trimSnaps", direction: "ltr", slidesToScroll: 1,
  inViewThreshold: 0, breakpoints: {}, dragFree: false, dragThreshold: 10, loop: false, skipSnaps: false, duration: 25,
  startIndex: 0, active: true, watchDrag: true, watchResize: true, watchSlides: true, watchFocus: true,
};

const isObject = (o) => Object.prototype.toString.call(o) === "[object Object]";
function mergeDeep(a, b) {
  return Object.keys(b).reduce((out, k) => {
    out[k] = isObject(out[k]) && isObject(b[k]) ? mergeDeep(out[k], b[k]) : b[k];
    return out;
  }, { ...a });
}
const matches = (media) => { try { return !!g.matchMedia?.(media).matches; } catch { return false; } };
export const optionsHandler = {
  mergeOptions: (a, b) => mergeDeep(a, b || {}),
  optionsAtMedia: (o) => Object.keys(o.breakpoints || {}).filter(matches).reduce((a, m) => mergeDeep(a, o.breakpoints[m]), o),
  optionsMediaQueries: (list) => list.flatMap((o) => Object.keys(o.breakpoints || {})).map((m) => g.matchMedia(m)),
};

export function limit(min = 0, max = 0) {
  const length = abs(min - max);
  const reachedMin = (n) => n < min, reachedMax = (n) => n > max;
  return { min, max, length, reachedMin, reachedMax, reachedAny: (n) => reachedMin(n) || reachedMax(n),
    constrain: (n) => (reachedMin(n) ? min : reachedMax(n) ? max : n),
    removeOffset: (n) => (length ? n - length * Math.ceil((n - max) / length) : n) };
}

/** Embla's Counter (autoplay reads `internalEngine().index`). */
export function counter(max, start, loop) {
  const { constrain } = limit(0, max);
  const within = (n) => (loop ? abs((max + 1 + n) % (max + 1)) : constrain(n));
  let value = within(start);
  const self = { get: () => value, set: (n) => { value = within(n); return self; }, add: (n) => counter(max, value, loop).set(value + n), clone: () => counter(max, value, loop) };
  return self;
}

/**
 * Embla 8's engine geometry for the container's and slides' rects ({top, right, bottom, left, width, height} as
 * NodeRects measures them): the snaps (locations, ≤ 0 going forward), the content size, the limit, the slide registry
 * (which slides each snap selects) and the snaps' progress. A loop that cannot loop (canLoop) is measured without one,
 * as createEngine does. `endGap`: the last slide's end margin (px).
 */
export function geometry(o, containerRect, slideRects, endGap = 0) {
  const vertical = o.axis === "y", rtl = !vertical && o.direction === "rtl";
  const start = vertical ? "top" : rtl ? "right" : "left", end = vertical ? "bottom" : rtl ? "left" : "right";
  const dir = (n) => (rtl ? -n : n);
  const size = (r) => (vertical ? r.height : r.width);
  const viewSize = size(containerRect), pixelTolerance = 2;
  const loop = !!o.loop, containSnaps = !loop && !!o.containScroll, readEdgeGap = loop || !!o.containScroll;
  const withEdgeGap = !!slideRects[0] && readEdgeGap;
  const startGap = withEdgeGap ? abs(containerRect[start] - slideRects[0][start]) : 0;
  const endGapPx = withEdgeGap ? endGap || 0 : 0;
  const slideSizes = slideRects.map(size);
  const withGaps = slideRects.map((r, i, rs) => abs(!i ? slideSizes[i] + startGap : i === rs.length - 1 ? slideSizes[i] + endGapPx : rs[i + 1][start] - r[start]));
  // SlidesToScroll
  const byNumber = (a, n) => keys(a).filter((i) => i % n === 0).map((i) => a.slice(i, i + n));
  function bySize(a) {
    if (!a.length) return [];
    const bounds = [];
    for (let i = 0; i < a.length; i++) {
      const rectA = bounds.length ? last(bounds) : 0, isFirst = rectA === 0, isLast = i === a.length - 1;
      const edgeA = containerRect[start] - slideRects[rectA][start];
      const edgeB = containerRect[start] - slideRects[i][end];
      const gapA = !loop && isFirst ? dir(startGap) : 0, gapB = !loop && isLast ? dir(endGapPx) : 0;
      if (i && abs(edgeB - gapB - (edgeA + gapA)) > viewSize + pixelTolerance) bounds.push(i);
      if (isLast) bounds.push(a.length);
    }
    return bounds.map((cur, i) => a.slice(Math.max(bounds[i - 1] || 0), cur));
  }
  const groupSlides = (a) => (typeof o.slidesToScroll === "number" ? byNumber(a, o.slidesToScroll) : bySize(a));
  // Alignment (v8: a keyword or a function; a number is v7's fraction of the view)
  const align = o.align;
  const alignment = (n, i) => typeof align === "function" ? align(viewSize, n, i) : typeof align === "number" ? viewSize * align
    : align === "start" ? 0 : align === "end" ? viewSize - n : (viewSize - n) / 2;
  // ScrollSnaps
  const alignments = groupSlides(slideRects).map((rs) => abs(last(rs)[end] - rs[0][start])).map(alignment);
  const snaps = slideRects.map((r) => -abs(containerRect[start] - r[start]));
  const snapsAligned = groupSlides(snaps).map((gr) => gr[0]).map((s, i) => s + alignments[i]);
  const contentSize = slideRects.length ? -last(snaps) + last(withGaps) : 0;
  // ScrollContain
  const bounds = limit(-contentSize + viewSize, 0);
  const snapsBounded = snapsAligned.map((s, i) => {
    const c = bounds.constrain(s);
    if (!i) return bounds.max;
    if (i === snapsAligned.length - 1) return bounds.min;
    if (abs(bounds.min - c) <= 1) return bounds.min;
    if (abs(bounds.max - c) <= 1) return bounds.max;
    return c;
  }).map((v) => parseFloat(v.toFixed(3)));
  const containLimit = limit(snapsBounded.lastIndexOf(snapsBounded[0]), snapsBounded.indexOf(last(snapsBounded)) + 1);
  const snapsContained = contentSize <= viewSize + pixelTolerance ? [bounds.max]
    : o.containScroll === "keepSnaps" ? snapsBounded : snapsBounded.slice(containLimit.min, containLimit.max);
  const scrollSnaps = containSnaps ? snapsContained : snapsAligned.length ? snapsAligned : [0];
  // SlideLooper.canLoop
  if (loop) {
    const asc = keys(withGaps), desc = asc.slice().reverse();
    const removeSizes = (idx, from) => idx.reduce((a, i) => a - withGaps[i], from);
    const slidesInGap = (idx, gap) => idx.reduce((a, i) => (removeSizes(a, gap) > 0 ? a.concat([i]) : a), []);
    const points = slidesInGap(desc, scrollSnaps[0]).concat(slidesInGap(asc, viewSize - scrollSnaps[0] - 1));
    if (!points.every((p) => removeSizes(asc.filter((i) => i !== p), viewSize) <= 0.1)) return geometry({ ...o, loop: false }, containerRect, slideRects, endGap);
  }
  const lim = limit(loop ? scrollSnaps[0] - contentSize : last(scrollSnaps), scrollSnaps[0]);
  const progress = (n) => (lim.length ? (n - lim.max) / -lim.length : 0);
  // SlideRegistry
  const indexes = keys(slideRects), grouped = groupSlides(indexes);
  const registry = scrollSnaps.length === 1 ? [indexes] : !containSnaps || o.containScroll === "keepSnaps" ? grouped
    : grouped.slice(containLimit.min, containLimit.max).map((gr, i, grs) => !i ? range(last(grs[0]) + 1)
      : i === grs.length - 1 ? range(indexes.length - 1 - last(grs)[0] + 1, last(grs)[0]) : gr);
  return { vertical, rtl, loop, viewSize, contentSize, snaps, scrollSnaps, limit: lim, scrollSnapList: scrollSnaps.map(progress), progress,
    slideRegistry: registry, slideSizes, start, end };
}

/** ScrollTarget's shortcut: in a loop, the shortest of the distances one content size apart (in `direction` when given). */
function shortcut(geo, d, direction) {
  if (!geo.loop) return d;
  const ts = [d, d + geo.contentSize, d - geo.contentSize];
  const min = (list) => list.slice().sort((a, b) => abs(a) - abs(b))[0];
  if (!direction) return min(ts);
  const same = ts.filter((t) => Math.sign(t) === direction);
  return same.length ? min(same) : last(ts) - geo.contentSize;
}
/** The snap nearest to `location` (ScrollTarget.findTargetSnap). */
export function nearestSnap(geo, location) {
  const at = geo.loop ? geo.limit.removeOffset(location) : geo.limit.constrain(location);
  let best = 0;
  geo.scrollSnaps.forEach((s, i) => { if (abs(shortcut(geo, s - at, 0)) < abs(shortcut(geo, geo.scrollSnaps[best] - at, 0))) best = i; });
  return best;
}
/** The slides IntersectionObserver sees in the viewport (its root) at `location` (threshold: Embla's inViewThreshold;
 *  edge-adjacent counts at 0, as isIntersecting). A loop's slides are where its tiling puts them: the copy whose centre
 *  is nearest the view's (the native twins' rule). `view`: the viewport's size, `offset`: the container's start in it. */
export function inView(geo, location, threshold = 0, view = geo.viewSize, offset = 0) {
  const t = Array.isArray(threshold) ? Math.min(...threshold) : threshold;
  const out = [];
  geo.snaps.forEach((s, i) => {
    const size = geo.slideSizes[i];
    let at = offset - s + location; // the slide's start in the view
    if (geo.loop) at -= geo.contentSize * Math.round((at + size / 2 - view / 2) / geo.contentSize);
    const overlap = Math.min(at + size, view) - Math.max(at, 0);
    if (t > 0 ? size > 0 && overlap / size >= t - 1e-6 : overlap >= 0) out.push(i);
  });
  return out;
}

function eventHandler() {
  let listeners = {}, api;
  const self = {
    init: (a) => { api = a; },
    emit: (evt) => { (listeners[evt] || []).slice().forEach((e) => e(api, evt)); return self; },
    on: (evt, cb) => { listeners[evt] = (listeners[evt] || []).concat([cb]); return self; },
    off: (evt, cb) => { listeners[evt] = (listeners[evt] || []).filter((e) => e !== cb); return self; },
    clear: () => { listeners = {}; },
  };
  return self;
}
export function eventStore() {
  let list = [];
  const self = {
    add(node, type, handler, options = { passive: true }) {
      let remove;
      if ("addEventListener" in node) { node.addEventListener(type, handler, options); remove = () => node.removeEventListener(type, handler, options); }
      else { node.addListener(handler); remove = () => node.removeListener(handler); } // a MediaQueryList
      list.push(remove);
      return self;
    },
    clear: () => { list.forEach((r) => r()); list = []; },
  };
  return self;
}

const DEV = process.env.NODE_ENV !== "production";
const SETTLE_MS = 120; // no scroll event for this long and no finger down: the carousel has settled
const rect = (el) => {
  const r = op("rect", el.nnId) || {};
  const left = Math.round(r.offsetLeft || 0), top = Math.round(r.offsetTop || 0), width = Math.round(r.offsetWidth || 0), height = Math.round(r.offsetHeight || 0);
  return { top, right: left + width, bottom: top + height, left, width, height };
};

export default function EmblaCarousel(root, userOptions, userPlugins) {
  const events = eventHandler(), media = eventStore();
  const { mergeOptions, optionsAtMedia, optionsMediaQueries } = optionsHandler;
  let destroyed = false, engine, pluginApis = {}, active = [], container, slides;
  let optionsBase = mergeOptions(defaultOptions, EmblaCarousel.globalOptions), options = optionsBase, pluginList = [];

  function storeElements() {
    const c = options.container, s = options.slides;
    container = (typeof c === "string" ? root.querySelector(c) : c) || root.children[0];
    const custom = typeof s === "string" ? container.querySelectorAll(s) : s;
    slides = [].slice.call(custom || container.children);
    // slides a Server Component passed (shadcn's CarouselItems in a server page): the container's one child is their
    // server-children holder (nn-slot, islands.js), the slides its client islands, as the DOM has them in the container
    // (a slot per slide when the slides are React children one by one: the slides are their children)
    if (!custom && slides.length && slides.every((s) => s.localName === "nn-slot")) slides = slides.flatMap((s) => [].slice.call(s.children));
  }

  function createEngine(o) {
    const geo = geometry(o, rect(container), slides.map(rect), slides.length ? parseFloat(g.getComputedStyle?.(last(slides))?.getPropertyValue(`margin-${o.axis === "y" ? "bottom" : "right"}`)) || 0 : 0);
    const index = counter(geo.scrollSnaps.length - 1, o.startIndex, geo.loop), indexPrevious = index.clone();
    const view = rect(root), c = rect(container);
    let location = geo.scrollSnaps[index.get()] ?? 0;
    const e = {
      ...geo, options: { ...o, loop: geo.loop }, index, indexPrevious, eventHandler: events, eventStore: eventStore(),
      ownerDocument: documentLite, ownerWindow: g, slideIndexes: keys(slides),
      location: { get: () => location, set: (n) => { location = typeof n === "object" ? n.get() : n; } },
      dragging: false, moved: false, unsettled: false, pointer: false, native: false, settleTimer: 0, inView: [], resize: null,
      view: geo.vertical ? view.height : view.width, viewOffset: geo.vertical ? c.top - view.top : c.left - view.left,
    };
    e.offsetLocation = e.location;
    // Embla's tween examples (scale, opacity, parallax) read a loop's loopPoints: each slide's shift (px, + after the
    // others), here the native tiling's (the copy whose centre is nearest the view's: inView), and target: where a
    // release or scrollTo heads, else the location
    e.target = { get: () => e.heading ?? location };
    e.slideLooper = { canLoop: () => geo.loop, loop() {}, clear() {}, loopPoints: geo.loop ? geo.snaps.map((s, index) => ({ index, target() {
      const at = e.viewOffset - s + location, size = geo.slideSizes[index];
      return -geo.contentSize * Math.round((at + size / 2 - e.view / 2) / geo.contentSize) || 0;
    } })) : [] };
    return e;
  }

  // the scroll offset along the axis is minus Embla's location (location 0: the container where layout put it)
  const offsetKey = () => (engine.vertical ? "scrollTop" : "scrollLeft");
  function readLocation() {
    const r = op("rect", root.nnId) || {};
    let loc = -(r[offsetKey()] || 0);
    if (engine.loop) loc = engine.limit.removeOffset(loc); // the native offset runs freely; Embla's stays in one period
    engine.location.set(loc);
    engine.held = !!r.scrollHeld;
    engine.heading = r.scrollTarget == null ? null : engine.loop ? engine.limit.removeOffset(-r.scrollTarget) : -r.scrollTarget;
    return r.scrollTarget;
  }

  function sendConfig(extra = {}) {
    const e = engine, o = e.options;
    const drag = o.watchDrag !== false;
    runtime.host.updateProps(root, { $nnCarousel: {
      axis: e.vertical ? "y" : "x", snaps: o.dragFree ? [] : e.scrollSnaps.map((s) => -s), loop: e.loop ? e.contentSize : 0,
      skip: !!o.skipSnaps, drag, threshold: Math.min(Math.max(e.viewSize * 0.2, 50), 225), duration: o.duration, drift: 0, ...extra } });
  }

  function select(i) {
    if (i === engine.index.get()) return;
    engine.indexPrevious.set(engine.index.get());
    engine.index.set(i);
    events.emit("select");
  }

  // the snap nearest `location`, unless the selected one is at the same position (keepSnaps repeats the end ones;
  // Embla changes the index only in scrollTo)
  function selectAt(location) {
    const i = nearestSnap(engine, location);
    if (abs(engine.scrollSnaps[i] - engine.scrollSnaps[engine.index.get()]) > 0.5) select(i);
  }
  function onScroll() {
    if (!engine || destroyed) return;
    const target = readLocation();
    engine.moved = engine.unsettled = true;
    if (target != null) {
      if (engine.dragging) { engine.dragging = false; events.emit("pointerUp"); } // a drag let go: native picked its snap
      selectAt(-target);
    } else if (!engine.dragging) selectAt(engine.location.get());
    g.clearTimeout(engine.settleTimer); // (before the listeners: one that throws does not stop settle)
    engine.settleTimer = g.setTimeout(settled, SETTLE_MS);
    events.emit("scroll");
    updateInView();
  }
  function settled() {
    if (!engine || destroyed) return;
    const target = readLocation();
    if (target != null || engine.held) { engine.settleTimer = g.setTimeout(settled, SETTLE_MS); return; } // still on its way, or held
    if (engine.dragging) { engine.dragging = false; events.emit("pointerUp"); }
    selectAt(engine.location.get());
    if (!engine.unsettled) return; // no scroll since the last settle (a touch the page took): Embla's scrollTo(0 px) settles nothing
    engine.unsettled = false;
    events.emit("settle");
  }
  function updateInView() {
    const list = inView(engine, engine.location.get(), engine.options.inViewThreshold, engine.view, engine.viewOffset);
    if (list.length === engine.inView.length && list.every((v, i) => v === engine.inView[i])) return;
    engine.inView = list;
    events.emit("slidesInView");
  }
  // Embla's pointerDown/pointerUp. A scroll that starts cancels the touch (pointercancel): the finger is down until the
  // release native reports (scrollTarget, then scrollHeld false) or the settle; one the carousel never scrolls (the page
  // took it: Embla's up() on a cross-axis move) ends at the settle check once the finger is up
  const onPointerDown = () => { engine.dragging = true; engine.moved = false; events.emit("pointerDown"); };
  const onPointerUp = () => { if (engine.dragging && !engine.moved) { engine.dragging = false; events.emit("pointerUp"); } };
  const onPointerCancel = () => { if (engine.dragging && !engine.moved) { g.clearTimeout(engine.settleTimer); engine.settleTimer = g.setTimeout(settled, SETTLE_MS); } };

  function activate(withOptions, withPlugins) {
    if (destroyed) return;
    optionsBase = mergeOptions(optionsBase, withOptions);
    options = optionsAtMedia(optionsBase);
    pluginList = withPlugins || pluginList;
    storeElements();
    optionsMediaQueries([optionsBase, ...pluginList.map((p) => p.options)]).forEach((q) => media.add(q, "change", reActivate));
    if (!options.active || options.direction === "rtl") {
      if (DEV && options.active && options.direction === "rtl") console.warn('next-native: Embla direction "rtl" has no native carousel (it stays at its first slide); list the module in next-native.config.json dom.web to run it as a web island');
      engine = createEngine({ ...options, loop: false });
      return;
    }
    // the viewport scrolls on the axis (inline style over the class's overflow-hidden), without scrollbars
    const s = root.style;
    if (options.axis === "y") { s.overflowY = "auto"; s.overflowX = "hidden"; } else { s.overflowX = "auto"; s.overflowY = "hidden"; }
    s.scrollbarWidth = "none";
    engine = createEngine(options);
    const store = engine.eventStore;
    store.add(root, "scroll", onScroll);
    if (options.watchDrag !== false) {
      store.add(root, "pointerdown", onPointerDown).add(root, "pointerup", onPointerUp).add(root, "pointercancel", onPointerCancel);
    }
    if (options.watchResize !== false && g.ResizeObserver) {
      let sizes = null;
      const ro = new g.ResizeObserver((entries) => {
        if (destroyed) return;
        const now = [root, ...slides].map((el) => { const r = rect(el); return engine.vertical ? r.height : r.width; });
        if (sizes && now.some((v, i) => v !== sizes[i]) && (typeof options.watchResize !== "function" || options.watchResize(self, entries))) {
          sizes = now; reActivate(); events.emit("resize"); return;
        }
        sizes = now;
      });
      [root, ...slides].forEach((el) => ro.observe(el));
      engine.resize = ro;
    }
    engine.native = true;
    events.init(self);
    sendConfig({ start: -engine.location.get() });
    jumpTo(engine.location.get());
    engine.inView = inView(engine, engine.location.get(), options.inViewThreshold, engine.view, engine.viewOffset);
    pluginApis = initPlugins(pluginList);
  }
  function initPlugins(list) {
    active = list.filter((p) => optionsAtMedia(p.options || {}).active !== false);
    active.forEach((p) => p.init(self, optionsHandler));
    return list.reduce((map, p) => Object.assign(map, { [p.name]: p }), {});
  }
  function deActivate() {
    if (!engine) return;
    g.clearTimeout(engine.settleTimer);
    engine.eventStore.clear();
    engine.resize?.disconnect();
    active = active.filter((p) => p.destroy());
    media.clear();
    if (engine.native) {
      const s = root.style;
      s.overflowX = ""; s.overflowY = ""; s.scrollbarWidth = "";
      runtime.host.updateProps(root, { $nnCarousel: null });
    }
  }
  function reActivate(withOptions, withPlugins) {
    const startIndex = selectedScrollSnap();
    deActivate();
    activate(mergeOptions({ startIndex }, withOptions), withPlugins);
    events.emit("reInit");
  }
  function destroy() {
    if (destroyed) return;
    destroyed = true;
    media.clear();
    deActivate();
    events.emit("destroy");
    events.clear();
  }

  // the offset `location` maps to (a loop's copy nearest to where the box is), set at once or animated by native
  function jumpTo(location) { op("scrollTo", root.nnId, { [engine.vertical ? "y" : "x"]: -location }); }
  function scrollTo(index, jump, direction) {
    if (!options.active || destroyed || !engine?.native) return;
    readLocation();
    const i = engine.index.clone().set(index).get();
    const from = engine.location.get();
    const distance = shortcut(engine, engine.scrollSnaps[i] - from, direction || 0);
    const raw = (op("rect", root.nnId) || {})[offsetKey()] || 0; // the native offset (a loop's runs past one period)
    op("scrollTo", root.nnId, { [engine.vertical ? "y" : "x"]: raw - distance, duration: jump === true ? 0 : options.duration });
    select(i);
  }
  const selectedScrollSnap = () => (engine ? engine.index.get() : 0);
  const self = {
    canScrollNext: () => engine.index.add(1).get() !== selectedScrollSnap(),
    canScrollPrev: () => engine.index.add(-1).get() !== selectedScrollSnap(),
    containerNode: () => container,
    internalEngine: () => engine,
    destroy,
    off: events.off, on: events.on, emit: events.emit,
    plugins: () => pluginApis,
    previousScrollSnap: () => engine.indexPrevious.get(),
    reInit: reActivate,
    rootNode: () => root,
    scrollNext: (jump) => scrollTo(engine.index.add(1).get(), jump, -1),
    scrollPrev: (jump) => scrollTo(engine.index.add(-1).get(), jump, 1),
    scrollProgress: () => { readLocation(); return engine.progress(engine.location.get()); },
    scrollSnapList: () => engine.scrollSnapList,
    scrollTo,
    selectedScrollSnap,
    slideNodes: () => slides,
    slidesInView: () => engine.inView,
    slidesNotInView: () => engine.slideIndexes.filter((i) => !engine.inView.includes(i)),
    /** auto-scroll (shims/embla-auto-scroll.js): native drifts the offset `speed` px per 1/60 s (0: stops) */
    nnDrift: (speed) => { if (engine?.native && !destroyed) sendConfig({ drift: speed }); },
  };
  activate(userOptions, userPlugins);
  g.setTimeout(() => events.emit("init"), 0);
  return self;
}
EmblaCarousel.globalOptions = undefined;
