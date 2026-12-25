// glimm's React / Next adapters (`glimm/react`, `glimm/next`) in the islands bundle. On the web <GlimmProvider> wraps
// the root layout and plays a WebGL band over the viewport around each navigation (a <canvas> it creates at the first
// sweep). Natively the band is native (the "Glimm" module: ios Render/NNGlimmBand.swift, android render/NNGlimmBand.kt:
// glimm's fragment shader in Metal / AGSL over the window), played as glimm's covered sweep (its path without View
// Transitions): the band crosses with the page's colour behind it (the curtain), the route swaps while the curtain
// covers the screen (the navigation without its push animation), then a second pass reveals the new page and the band
// fades (outroMs). Options as glimm's: palette (a name or {a, b, c, d}), direction, easing (a name or a function),
// sweepMs, outroMs, midpoint, peakAlpha and the band's look (bandTight, brightness, swellAmount, rippleAmount,
// waveAmount, waveSpeed); reducedMotion as glimm's. No module (an older runtime) or reduced motion: the navigation runs
// at once (glimm's no-WebGL path: onMidpoint, then onComplete). TransitionLink is next/link with the sweep,
// useTransitionRouter Next's router with it, InterceptLinks nothing (native links get no document click listener). A
// module that imports a name this shim lacks (GlimmScope's HTML-in-canvas ripple, the core's shader factories) gets
// the real glimm: a web island where the WebGL band plays.
import { createContext, createElement, forwardRef, startTransition, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import NextLink from "next/link";
import { useRouter } from "next/navigation";
import { navigationCount, navigationSettled } from "./next-navigation.js";
import { getRoute, slashed, withoutBasePath } from "../route.js";

// glimm's defaultShouldIntercept and TransitionLink leave an in-page anchor to the browser (a TOC entry, a skip link,
// back-to-top: it scrolls): the link's pathname and search are the page's and it has a hash (`#team`, `/about#team`,
// `?tab=1#x` on /about?tab=1). Compared in route space: `href` a route (TransitionLink's) or, `server`, a server path
// (native's link: with the basePath); `#` alone counts too (the browser scrolls to the top, no navigation).
function inPage(href, server) {
  const i = href.indexOf("#");
  if (i < 0) return false;
  const route = getRoute();
  try {
    const url = new globalThis.URL(server ? withoutBasePath(href.slice(0, i)) : href.slice(0, i), "http://n" + route.pathname + route.search);
    return url.origin === "http://n" && slashed(url.pathname) === slashed(route.pathname) && url.search === route.search;
  } catch {
    return false;
  }
}

// glimm 0.4.1's PALETTES (cosine palettes: colour(t) = a + b·cos(2π(c·t + d))) and EASINGS
export const PALETTES = {
  spectrum: { a: [0.74, 0.72, 0.76], b: [0.5, 0.52, 0.48], c: [1, 1, 1], d: [0.92, 0.25, 0.58] },
  prism: { a: [0.3685, 0.4881, 0.9039], b: [0.3855, 0.2703, 0.0802], c: [0.5, 0.5, 0.5], d: [0.4942, 0.0695, 0.7768] },
  berry: { a: [0.8994, 0.1815, 0.6074], b: [0.093, 0.0547, 0.2274], c: [0.5, 0.5, 0.5], d: [0.9355, 0.281, 0.5123] },
  lagoon: { a: [0.0496, 0.6599, 0.6796], b: [0.0669, 0.1422, 0.3293], c: [0.5, 0.5, 0.5], d: [0.305, 0.6113, 0.8809] },
  citrus: { a: [0.6069, 0.6602, 0.2456], b: [0.4601, 0.1563, 0.2833], c: [0.5, 0.5, 0.5], d: [0.6417, 0.8613, 0.2081] },
  azure: { a: [0.2091, 0.5473, 0.9345], b: [0.2325, 0.178, 0.0664], c: [0.5, 0.5, 0.5], d: [0.4007, 0.0047, 0.6927] },
  ember: { a: [1, 0.49, 0.1517], b: [0, 0.2557, 0.1539], c: [0.5, 0.5, 0.5], d: [0, 0.9632, 0.4527] },
};
function cubicBezier(x1, y1, x2, y2) {
  const bx = (t) => 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
  const by = (t) => 3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t;
  const dx = (t) => 3 * (1 - 4 * t + 3 * t * t) * x1 + 3 * (2 * t - 3 * t * t) * x2 + 3 * t * t;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const e = bx(t) - x, d = dx(t);
      if (Math.abs(e) < 1e-6 || Math.abs(d) < 1e-6) break;
      t -= e / d;
    }
    return by(t);
  };
}
export const EASINGS = {
  linear: (p) => p,
  easeOutQuart: (p) => 1 - Math.pow(1 - p, 4),
  easeOutCubic: (p) => 1 - Math.pow(1 - p, 3),
  easeInCubic: (p) => p * p * p,
  easeInOutCubic: (p) => p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2,
  easeOutExpo: (p) => p === 1 ? 1 : 1 - Math.pow(2, -10 * p),
  easeInOutQuint: (p) => p < 0.5 ? 16 * p * p * p * p * p : 1 - Math.pow(-2 * p + 2, 5) / 2,
  snap: cubicBezier(1, 0, 0.35, 0.95),
  ease: cubicBezier(0.25, 0.1, 0.25, 1),
  back: cubicBezier(0.175, 0.885, 0.32, 1.1),
};

function instantSweep(navigate, options) {
  let cancelled = false;
  let resolveCancelled;
  const cancelledP = new Promise((resolve) => { resolveCancelled = resolve; });
  const task = Promise.resolve().then(async () => {
    if (cancelled) return;
    await navigate();
    if (cancelled) return;
    await options?.onMidpoint?.();
    if (!cancelled) options?.onComplete?.();
  }).catch((error) => console.error("[glimm] navigation callback failed:", error));
  const p = Promise.race([task, cancelledP]);
  return { midpoint: p, done: p, cancel: () => { cancelled = true; resolveCancelled(); } };
}

const finite = (v, fallback, min, max = Infinity) => Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
const call = (method, ...args) => globalThis.__nnModules.call("Glimm", method, ...args);
const nextFrame = () => new Promise((resolve) => (globalThis.requestAnimationFrame || setTimeout)(() => resolve()));
const HOLD_MS = 200; // as glimm's covered sweep: the curtain lifts if the new page takes longer, the reveal waits up to 8 s
let active = null; // the playing sweep's cancel (one band per app, as one per provider)

/** glimm's covered sweep with the band native: cover, navigate under the curtain, reveal (resolves as glimm's handle). */
function nativeSweep(defaults, navigate, options) {
  const o = { ...defaults, ...options };
  if (!globalThis.__nnModules || (o.reducedMotion !== "sweep" && globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches)) {
    return instantSweep(navigate, options);
  }
  active?.(true); // (interrupted: native's next cover takes the band over, as glimm's curtain.begin)
  const ease = (typeof o.easing === "function" ? o.easing : EASINGS[o.easing ?? "ease"]) ?? EASINGS.easeOutQuart;
  const palette = typeof o.palette === "string" ? PALETTES[o.palette] : o.palette;
  const band = {
    palette: palette ?? PALETTES.spectrum,
    direction: o.direction ?? "ltr",
    sweepMs: finite(o.sweepMs, 1100, 0),
    outroMs: finite(o.outroMs, 220, 0),
    midpoint: finite(o.midpoint, 0.56, 0.1, 0.9),
    peakAlpha: finite(o.peakAlpha, 1, 0, 1.5),
    // the easing sampled (native interpolates): glimm clamps each value to 0...1
    easing: Array.from({ length: 65 }, (_, i) => finite(ease(i / 64), i / 64, 0, 1)),
  };
  for (const k of ["bandTight", "brightness", "swellAmount", "rippleAmount", "waveAmount", "waveSpeed"]) {
    if (Number.isFinite(o[k])) band[k] = o[k];
  }
  let cancelled = false, resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  let resolveMidpoint;
  const midpoint = new Promise((resolve) => { resolveMidpoint = resolve; });
  const cancel = (interrupted) => {
    if (cancelled) return;
    cancelled = true;
    if (active === cancel) active = null;
    if (interrupted !== true) void call("cancel").catch(() => {});
    resolveMidpoint();
    resolveDone();
  };
  active = cancel;
  void (async () => {
    let covered;
    try { covered = await call("cover", band); } catch { /* no Glimm module (an older native runtime): no band */ }
    if (cancelled) return;
    if (covered === undefined) {
      await navigate();
      await options?.onMidpoint?.();
      resolveMidpoint();
      if (!cancelled) options?.onComplete?.();
      return;
    }
    if (!covered) return;
    // the route swaps under the curtain (native shows it without its push animation while the curtain covers), in a
    // transition as glimm's commit: its navigation ends when native reports the new page committed
    // (__nnNavigationDone), the reveal waits for that (none started: at once)
    let timer;
    try {
      const before = navigationCount();
      let result;
      startTransition(() => { result = navigate(); });
      const work = Promise.all([navigationSettled(before), result]);
      const inTime = await Promise.race([work.then(() => true), new Promise((r) => { timer = setTimeout(() => r(false), HOLD_MS); })]);
      clearTimeout(timer);
      if (!inTime && !cancelled) {
        void call("hide").catch(() => {});
        await Promise.race([work, new Promise((r) => { timer = setTimeout(r, 8000); })]);
        clearTimeout(timer);
      }
    } catch (error) {
      console.error("[glimm] content commit failed:", error);
    }
    if (cancelled) return;
    await nextFrame();
    if (cancelled) return;
    await options?.onMidpoint?.();
    resolveMidpoint();
    if (cancelled || !(await call("reveal").catch(() => true))) return;
    if (active === cancel) active = null;
    if (!cancelled) options?.onComplete?.();
  })().catch((error) => {
    console.error("[glimm] sweep failed:", error);
    void call("cancel").catch(() => {});
  }).finally(() => { resolveMidpoint(); resolveDone(); });
  return { midpoint, done, cancel: () => cancel(), interrupt: () => cancel(true) };
}

const GlimmContext = createContext(null);

export function GlimmProvider({ children, ...defaults }) {
  const ref = useRef(defaults);
  ref.current = defaults;
  // one value for the provider's life (`defaults`, a new rest object each render, read when a sweep starts)
  const value = useMemo(() => ({ sweep: (navigate, options) => nativeSweep(ref.current, navigate, options), get defaults() { return ref.current; } }), []);
  return createElement(GlimmContext.Provider, { value }, children);
}
// a web island below (a GlimmScope file with TransitionLink / useGlimm: the real glimm) reads the real provider's context,
// which this one cannot give across: the page re-creates the island that renders it around the web island
// (context-bridge.js shimProviderIslands); before, its useGlimm threw "must be used inside <GlimmProvider>" (0x0 island)
GlimmProvider.$nnWebProvider = true;

export function useGlimm() {
  const ctx = useContext(GlimmContext);
  if (!ctx) throw new Error("useGlimm must be used inside <GlimmProvider>");
  return ctx;
}

// glimm's TransitionLink: a plain click on a same-origin link of the app sweeps (a modifier, another target, a download,
// noTransition: next/link's own navigation)
export const TransitionLink = forwardRef(function TransitionLink({ onClick, sweep: sweepOptions, noTransition, ...props }, ref) {
  const router = useRouter();
  const ctx = useContext(GlimmContext);
  const handleClick = (e) => {
    onClick?.(e);
    if (e.defaultPrevented || noTransition || !ctx) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (e.button ?? 0) !== 0) return;
    if ((props.target && props.target !== "_self") || props.download != null) return;
    const href = typeof props.href === "string" ? props.href : formatHref(props.href);
    if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//") || inPage(href, false)) return;
    e.preventDefault();
    ctx.sweep(() => props.replace ? router.replace(href, { scroll: props.scroll }) : router.push(href, { scroll: props.scroll }), sweepOptions);
  };
  return createElement(NextLink, { ...props, ref, onClick: handleClick });
});
function formatHref(url) {
  if (!url || typeof url !== "object") return "";
  const query = url.query ? "?" + new URLSearchParams(url.query).toString() : (url.search ?? "");
  return (url.pathname ?? "") + (query === "?" ? "" : query) + (url.hash ? (url.hash.startsWith("#") ? url.hash : "#" + url.hash) : "");
}

export function useTransitionRouter() {
  const router = useRouter();
  const ctx = useContext(GlimmContext);
  return useMemo(() => {
    const sweep = (navigate, options) => ctx ? ctx.sweep(navigate, options) : instantSweep(navigate, options);
    return {
      push: (href, options) => sweep(() => router.push(href), options),
      replace: (href, options) => sweep(() => router.replace(href), options),
      back: (options) => sweep(() => router.back(), options),
      refresh: (options) => sweep(() => router.refresh(), options),
    };
  }, [router, ctx]);
}

// glimm's InterceptLinks listens for clicks on the document's links; native links get no document listener, so while
// it is mounted the native router hands a tap on a link of the app to `__nnGlimmLink` (NNRouter / NNScreen navigate:
// not a form, not `data-glimm-skip`), which sweeps the navigation (not an in-page anchor: inPage) (`shouldIntercept` gets no DOM event natively)
export function interceptLinks(sweep, navigate, opts = {}) {
  const take = (json) => {
    const { href, replace, scroll } = JSON.parse(json);
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//") || inPage(href, true)) return false;
    sweep(() => navigate(href, { replace, scroll }), opts.sweep);
    return true;
  };
  globalThis.__nnGlimmLink = take;
  return () => { if (globalThis.__nnGlimmLink === take) delete globalThis.__nnGlimmLink; };
}

export function InterceptLinks(props) {
  const router = useRouter();
  const ctx = useContext(GlimmContext);
  useEffect(() => ctx ? interceptLinks(ctx.sweep, (href, o) => o?.replace ? router.replace(href, { scroll: o.scroll })
    : router.push(href, { scroll: o?.scroll }), props) : undefined, [router, ctx, props.sweep]);
  return null;
}

export function supportsHtmlInCanvas() {
  return false;
}

// usePageEffect's switch, as glimm keeps it: localStorage "glimm:page-effect" = "off", an event on change
const KEY = "glimm:page-effect";
export function getPageEffect() {
  try { return localStorage.getItem(KEY) !== "off"; } catch { return true; }
}
export function setPageEffect(on) {
  try { if (on) localStorage.removeItem(KEY); else localStorage.setItem(KEY, "off"); } catch {}
  window.dispatchEvent(new Event(KEY));
}
const subscribe = (fn) => {
  window.addEventListener(KEY, fn);
  return () => window.removeEventListener(KEY, fn);
};
export function usePageEffect() {
  return [useSyncExternalStore(subscribe, getPageEffect, () => true), setPageEffect];
}
