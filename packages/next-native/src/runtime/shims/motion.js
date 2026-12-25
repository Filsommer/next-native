// `motion` / `framer-motion` in the islands bundle (compiler/islands.ts maps every import of the package to this file).
// Motion animates DOM nodes from JS every frame; islands have no DOM, so a motion component renders its element with
// CSS and native plays the transitions (Core Animation; nn-core samples on Android): opacity, transforms, sizes and
// background/border colors, with Motion's transition per value (its defaults: springs for transforms, a 0.3 s ease
// for the rest; durations, delays, eases as cubic-bezier() or a sampled linear(), springs as a sampled linear()).
// What native does not interpolate (filter, shadows, text colors) takes its target at once. A component's state is
// Motion's: `animate` (or `initial`, from which an entrance starts), then whileFocus, whileHover, whileTap and `exit`
// over it (Motion's priority), values merged, each value's transition from the highest state that sets it; a state
// ending sends its values back with the state now on top. Presses are the element's pointer events (down → whileTap +
// onTapStart, up → onTap, cancel → onTapCancel), hover a mouse's pointerenter/leave (iPads and Android with a pointer),
// focus the element's own focus/blur: one render per change, no JS per frame. Variant labels pass to children with
// variants as Motion's. AnimatePresence keeps a removed child mounted with `isPresent` false: its motion components
// move to `exit` and it unmounts once native reports their animations ended (`animationsEnd`); modes sync, wait and
// popLayout, custom, initial={false}, onExitComplete, propagate, usePresence/useIsPresent/usePresenceData. Motion
// values (useMotionValue, useTransform, useSpring) re-render the elements whose style reads them; springs follow at
// once. useScroll's values follow the page's or a container's scroll. Layout animations (`layout`, `layoutId`, LayoutGroup, Reorder) are native's: a component tells native its
// layout options in one `$layout` prop, with a tick that changes on each render Motion would measure it for; native
// snapshots its box before the commit lays out, then plays Motion's projection (FLIP: parent-relative targets,
// shared-element crossfades) on Core Animation / RenderNode properties (DOM/NNLayoutProjection
// ). whileInView / useInView / inView observe the element with the runtime's IntersectionObserver
// (one per root, margin and amount, as Motion shares them); variants orchestrate their children as Motion's
// animateVariant (staggerChildren, delayChildren, stagger(), staggerDirection, when; children mounted later): each
// child's transition gets its delay. useAnimationControls drives a component's `animate`; the imperative animate()
// writes an element's inline style (its `transition` first: native plays it), keyframes and sequences segment by
// segment, motion values and numbers frame by frame in JS. Drag (`drag`,
// dragConstraints / dragElastic / dragMomentum / dragTransition / dragSnapToOrigin / dragDirectionLock, whileDrag,
// onDragStart / onDrag / onDragEnd, useDragControls) is native's: the component hands native one `$drag` prop, and every
// element whose style reads a motion value native can compute from a dragged one (the value itself, or useTransform of
// it with number ranges) a `$mv` prop; native moves them on the UI thread and plays Motion's release (inertia with its
// boundary spring) from the finger's velocity, and JS hears only the drag's start, end and settle (each move too when
// something in JS follows the value: onDrag, a listener, a function useTransform) (DOM/NNDrag
// ). Pan gestures (onPan, onPanStart, onPanEnd) are not played.
// The web build keeps the real Motion; a component that needs more can be a `"use web"` island.
import { geometryChanged } from "../web/style-epoch.js";
import { Children, Component, cloneElement, createContext, createElement, forwardRef, Fragment, isValidElement, useCallback,
  useContext, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { pageScroll } from "../web/window.js";

const MOTION_PROPS = new Set(["initial", "animate", "exit", "transition", "variants", "custom", "inherit", "layout", "layoutId",
  "layoutDependency", "layoutScroll", "layoutRoot", "drag", "dragConstraints", "dragElastic", "dragMomentum", "dragListener",
  "dragControls", "dragSnapToOrigin", "dragTransition", "dragPropagation", "dragDirectionLock", "whileHover", "whileTap",
  "whileFocus", "whileDrag", "whileInView", "viewport", "onAnimationStart", "onAnimationComplete", "onUpdate", "onDrag",
  "onDragStart", "onDragEnd", "onDragTransitionEnd", "onDirectionLock", "onHoverStart", "onHoverEnd", "onTap", "onTapStart", "onTapCancel",
  "onPan", "onPanStart", "onPanEnd", "onViewportEnter", "onViewportLeave", "onLayoutAnimationStart",
  "onLayoutAnimationComplete", "transformTemplate", "propagate", "layoutAnchor", "layoutCrossfade", "nnAutoScroll"]);
// Motion's transform order (its buildTransform)
const TRANSFORMS = { transformPerspective: "perspective", x: "translateX", y: "translateY", z: "translateZ", translateX: "translateX",
  translateY: "translateY", translateZ: "translateZ", scale: "scale", scaleX: "scaleX", scaleY: "scaleY", rotate: "rotate",
  rotateX: "rotateX", rotateY: "rotateY", rotateZ: "rotateZ", skew: "skew", skewX: "skewX", skewY: "skewY" };
const TRANSFORM_ORDER = Object.keys(TRANSFORMS);
const UNITS = { perspective: "px", translateX: "px", translateY: "px", translateZ: "px", rotate: "deg", rotateX: "deg", rotateY: "deg", rotateZ: "deg", skew: "deg", skewX: "deg", skewY: "deg" };

const isMotionValue = (v) => v != null && typeof v === "object" && typeof v.get === "function" && typeof v.set === "function";
const last = (v) => (Array.isArray(v) ? v[v.length - 1] : v); // keyframes end at their last value
const isLabel = (v) => typeof v === "string" || Array.isArray(v);

/** A target's own object: variant names (and functions of `custom`) resolved and merged. */
function resolveTarget(target, variants, custom) {
  if (typeof target === "string" || Array.isArray(target)) return [].concat(target).reduce((acc, n) => ({ ...acc, ...resolveTarget(variants && variants[n], variants, custom) }), {});
  if (typeof target === "function") return resolveTarget(target(custom), variants, custom);
  return target && typeof target === "object" ? target : {};
}

/** A resolved target's values: motion values read, keyframes at their last. */
function values(target) {
  const out = {};
  for (const k in target) if (k !== "transition" && k !== "transitionEnd") out[k] = last(isMotionValue(target[k]) ? target[k].get() : target[k]);
  return out;
}

/** Values → CSS: one transform in Motion's order. `tkeys`: the transform keys of every state, at identity where these
 *  values have none, so that each state's list matches the others' function by function (CSS interpolates pairwise). */
function css(vals, tkeys) {
  const style = {}, transform = [];
  for (const k in vals) if (!TRANSFORMS[k] && k !== "originX" && k !== "originY") style[k] = vals[k];
  // Motion's originX / originY (0–1, or a length): the transform-origin (a progress bar's `originX: 0`)
  const origin = (v) => (v == null ? "50%" : typeof v === "number" ? v * 100 + "%" : v);
  if (vals.originX != null || vals.originY != null) style.transformOrigin = `${origin(vals.originX)} ${origin(vals.originY)}`;
  for (const k of TRANSFORM_ORDER) {
    if (!tkeys.has(k)) continue;
    const v = vals[k] ?? (k === "transformPerspective" ? undefined : k.startsWith("scale") ? 1 : 0);
    if (v == null) continue;
    const fn = TRANSFORMS[k];
    transform.push(`${fn}(${typeof v === "number" ? v + (UNITS[fn] || "") : v})`);
  }
  if (transform.length) style.transform = transform.join(" ");
  return style;
}

// what native transitions interpolate (SPEC: CSS animations and transitions); the rest takes its end value at once
const ANIMATED = new Set(["opacity", "width", "height", "minWidth", "minHeight", "maxWidth", "maxHeight", "top", "left", "right", "bottom",
  "backgroundColor", "borderColor", "padding", "margin", "gap"]);
const animates = (k) => !!TRANSFORMS[k] || ANIMATED.has(k);
const kebab = (k) => k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());

// ---- easings and springs ----

/** Motion's cubicBezier(): an easing function (Newton then bisection on x), `.css` its CSS form. */
export function cubicBezier(x1, y1, x2, y2) {
  const at = (t, a, b) => ((1 - 3 * b + 3 * a) * t + (3 * b - 6 * a)) * t * t + 3 * a * t;
  const fn = (p) => {
    if (x1 === y1 && x2 === y2) return p;
    let lo = 0, hi = 1, t = p;
    for (let i = 0; i < 12; i++) { const x = at(t, x1, x2) - p; if (Math.abs(x) < 1e-6) break; x > 0 ? (hi = t) : (lo = t); t = (lo + hi) / 2; }
    return at(t, y1, y2);
  };
  fn.css = `cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})`;
  return fn;
}
const reverseEasing = (e) => (p) => 1 - e(1 - p);
const mirrorEasing = (e) => (p) => (p <= 0.5 ? e(2 * p) / 2 : (2 - e(2 * (1 - p))) / 2);
export const easeIn = cubicBezier(0.42, 0, 1, 1), easeOut = cubicBezier(0, 0, 0.58, 1), easeInOut = cubicBezier(0.42, 0, 0.58, 1);
export const backOut = cubicBezier(0.33, 1.53, 0.69, 0.99), backIn = reverseEasing(backOut), backInOut = mirrorEasing(backIn);
export const circIn = (p) => 1 - Math.sin(Math.acos(p)), circOut = reverseEasing(circIn), circInOut = mirrorEasing(circIn);
export const anticipate = (p) => ((p *= 2) < 1 ? 0.5 * backIn(p) : 0.5 * (2 - Math.pow(2, -10 * (p - 1))));
const linearEase = (p) => p;
linearEase.css = "linear";
const EASES = { linear: linearEase, easeIn, easeOut, easeInOut, circIn, circOut, circInOut, backIn, backOut, backInOut, anticipate };

/** An easing (a name, a cubic-bezier array, a function, keyframes' list: its first) as CSS: functions sampled to linear(). */
function easeCss(ease) {
  if (Array.isArray(ease) && ease.length === 4 && typeof ease[0] === "number") return `cubic-bezier(${ease.join(", ")})`;
  if (Array.isArray(ease)) return easeCss(ease[0]);
  const fn = typeof ease === "function" ? ease : EASES[ease] || easeOut;
  if (fn.css) return fn.css;
  const pts = [];
  for (let i = 0; i <= 32; i++) pts.push(+fn(i / 32).toFixed(4));
  return `linear(${pts.join(", ")})`;
}

/** An easing definition (a name, cubic-bezier points, a function; keyframes' list: its first) as a function. */
function easeFn(ease) {
  if (Array.isArray(ease) && ease.length === 4 && typeof ease[0] === "number") return cubicBezier(...ease);
  if (Array.isArray(ease)) return easeFn(ease[0]);
  return typeof ease === "function" ? ease : EASES[ease] || easeOut;
}

/** A spring (Motion's stiffness/damping/mass, from rest at 0 to 1) as a CSS duration and `linear()` easing, and `fn`
 *  its progress at 0–1 of the duration; it ends where Motion's does (its rest thresholds, normalized by the value's
 *  change; 0.1 % when that is unknown). */
export function springEasing({ stiffness = 100, damping = 10, mass = 1, velocity = 0, restDelta = 0.001, restSpeed = 0.01 } = {}) {
  // Motion's closed form (motion-dom's spring generator), from 0 to 1 with `velocity` (per second, of the change)
  const w0 = Math.sqrt(stiffness / mass), z = damping / (2 * Math.sqrt(stiffness * mass)), v0 = -velocity;
  let pos;
  if (z < 1) { const wd = w0 * Math.sqrt(1 - z * z); pos = (t) => 1 - Math.exp(-z * w0 * t) * (((v0 + z * w0) / wd) * Math.sin(wd * t) + Math.cos(wd * t)); }
  else if (z === 1) pos = (t) => 1 - Math.exp(-w0 * t) * (1 + (v0 + w0) * t);
  else {
    const wd = w0 * Math.sqrt(z * z - 1);
    pos = (t) => { const f = Math.min(wd * t, 300); return 1 - (Math.exp(-z * w0 * t) * ((v0 + z * w0) * Math.sinh(f) + wd * Math.cosh(f))) / wd; };
  }
  let x = 0, t = 0;
  const dt = 1 / 60, pts = [0];
  while (t < 10) {
    t += dt; x = pos(t);
    pts.push(x);
    const v = (pos(t + 0.005) - pos(t - 0.005)) / 0.01; // (Motion's calcVelocity: a 5 ms difference)
    if (t > 0.05 && Math.abs(x - 1) <= restDelta && Math.abs(v) <= restSpeed) break;
  }
  const n = Math.min(32, pts.length - 1), out = [];
  for (let i = 0; i <= n; i++) out.push(+pts[Math.round((i / n) * (pts.length - 1))].toFixed(4));
  out[out.length - 1] = 1;
  pts[pts.length - 1] = 1;
  const m = pts.length - 1;
  const fn = (p) => { if (p >= 1) return 1; const i = Math.floor(p * m); return pts[i] + (pts[i + 1] - pts[i]) * (p * m - i); };
  return { duration: +t.toFixed(3), easing: `linear(${out.join(", ")})`, fn, spring: true };
}

/** Motion's duration-based spring (findSpring: `duration` + `bounce`, mass 1, from rest): its stiffness and damping. */
export function findSpring(duration = 0.8, bounce = 0.3) {
  const z = Math.min(1, Math.max(0.05, 1 - bounce)), d = Math.min(10, Math.max(0.01, duration)), safe = 0.001;
  const freq = (w) => w * Math.sqrt(1 - z * z);
  const env = z < 1 ? (w) => safe - (z * w / freq(w)) * Math.exp(-w * z * d) : (w) => -safe + Math.exp(-w * d) * (w * d + 1);
  const der = z < 1
    ? (w) => ((-env(w) + safe > 0 ? -1 : 1) * (-(z * z * w * w * d) * Math.exp(-w * z * d))) / freq(w * w)
    : (w) => Math.exp(-w * d) * (-w * d * d);
  let w = 5 / d;
  for (let i = 1; i < 12; i++) w -= env(w) / der(w);
  if (!Number.isFinite(w)) return { stiffness: 100, damping: 10 };
  return { stiffness: w * w, damping: z * 2 * w };
}

// transition keys that do not define the animation (Motion's isTransitionDefined)
const ORCHESTRATION = new Set(["when", "delay", "delayChildren", "staggerChildren", "staggerDirection", "repeat", "repeatType", "repeatDelay", "from", "elapsed"]);

/** Motion's spring rest thresholds (restDelta, restSpeed; granular under a change of 5) for a change of `delta`. */
function rest(t, delta) {
  if (!(delta > 0)) return {};
  const granular = delta < 5;
  return { restDelta: (t.restDelta ?? (granular ? 0.005 : 0.5)) / delta, restSpeed: (t.restSpeed ?? (granular ? 0.01 : 2)) / delta };
}

/** One value's CSS timing from Motion's transition (animateMotionValue + getDefaultTransition): `raw` its target,
 *  `delta` how far it moves (a spring's end), when known. */
export function valueTiming(k, raw, transition, delta) {
  const root = transition || {};
  const t = root[k] || root.default || root;
  const delay = t.delay || root.delay || 0;
  if (t.type === false || (t.duration === 0 && !t.repeatDelay)) return { duration: 0, easing: "linear", delay, fn: () => 1 };
  // (`nnV`: the value's velocity at the start, per second of the change: a dragged value's, which a spring keeps, as
  // Motion's animateMotionValue passes value.getVelocity())
  if (!Object.keys(t).some((x) => !ORCHESTRATION.has(x) && x !== "nnV")) { // Motion's defaults
    if (Array.isArray(raw) && raw.length > 2) return { duration: 0.8, easing: easeOut.css, delay, fn: easeOut };
    if (TRANSFORMS[k]) {
      const s = k.startsWith("scale") ? { stiffness: 550, damping: last(raw) === 0 ? 2 * Math.sqrt(550) : 30 } : { stiffness: 500, damping: 25 };
      return { ...springEasing({ ...s, ...rest({ restSpeed: 10 }, delta), velocity: t.nnV || 0 }), delay };
    }
    return { duration: 0.3, easing: DEFAULT_EASE.css, delay, fn: DEFAULT_EASE };
  }
  if (t.type === "spring") {
    const physics = t.stiffness != null || t.damping != null || t.mass != null;
    let s = { stiffness: t.stiffness ?? 100, damping: t.damping ?? 10, mass: t.mass ?? 1 };
    if (!physics && t.visualDuration != null) {
      const root2 = (2 * Math.PI) / (t.visualDuration * 1.2);
      s = { stiffness: root2 * root2, damping: 2 * Math.min(1, Math.max(0.05, 1 - (t.bounce || 0))) * root2 };
    } else if (!physics && (t.duration != null || t.bounce != null)) s = findSpring(t.duration ?? 0.8, t.bounce ?? 0.3);
    return { ...springEasing({ ...s, ...rest(t, delta), velocity: t.nnV || 0 }), delay };
  }
  return { duration: t.duration ?? 0.3, easing: easeCss(t.ease), delay, fn: easeFn(t.ease) };
}
const DEFAULT_EASE = cubicBezier(0.25, 0.1, 0.35, 1);

/** The CSS transition of `[key, transition, target value, rank, delta, moves]`s, rank: the state that sets the key (-1:
 *  none), moves: it changes in this render. One per CSS property: the transform's from the transform key that moves, of
 *  the highest state (an exit's scale, not the base's y; a released scale, not a y that stays); when none moves, the
 *  last chosen (`last`: the key per property, updated). */
function cssTransition(entries, last) {
  const chosen = new Map();
  const score = (e, prop) => (e[5] ? 2 : e[0] === last[prop] ? 1 : 0);
  for (const e of entries) {
    const prop = TRANSFORMS[e[0]] ? "transform" : ANIMATED.has(e[0]) ? kebab(e[0]) : null;
    const c = prop && chosen.get(prop);
    if (prop && (!c || score(e, prop) > score(c, prop) || (score(e, prop) === score(c, prop) && e[3] > c[3]))) chosen.set(prop, e);
  }
  const props = [];
  let end = 0, moveEnd = 0;
  for (const [prop, [k, transition, raw, , delta, moves]] of chosen) {
    last[prop] = k;
    const { duration, easing, delay } = valueTiming(k, raw, transition, delta);
    props.push(`${prop} ${duration}s ${easing} ${delay}s`);
    end = Math.max(end, duration + delay);
    if (moves) moveEnd = Math.max(moveEnd, duration + delay);
  }
  // the shorthand: the islands' inline style parser takes one value per longhand (NNInlineStyle `transition`); `end`
  // (s): when the last ends, `moveEnd`: the last of those that move in this render
  return props.length ? { transition: props.join(", "), end, moveEnd } : null;
}

// ---- tracks: one value's Motion animation, played as CSS animations over keyframes defined at run time ----
// Motion animates each value on its own (motion-dom's JSAnimation): keyframes with `times` and an easing per segment,
// a duration or a spring, a delay, then `repeat` iterations (repeatType loop / reverse / mirror, `repeatDelay` held
// after each). Native transitions cannot repeat and give an element's transform keys one timing (one CSS property), so
// an element with a value that repeats or has more than two keyframes, or with transform keys timed unlike each other,
// plays its running values as CSS animations: the shim defines their keyframes at run time (the inline style's
// `$keyframes`: NNStyleTable.define) and native runs them (iteration count, direction, fill, a negative delay for one
// already running), with no JS per frame. Values sharing a timing are one animation with exact stops (each with its
// easing); transform keys timed differently are one composed transform sampled at 60 Hz (native samples keyframes at
// that rate too), an infinite part as a second, repeating animation after the finite one.

// The time (performance.now() ms) the delays of an emitted list count from, for native (NNBoxAnimations, NNAnimator):
// it keeps each element's offset between this clock and its own across lists, so a running track emitted again in a new
// list (a negative delay) continues where it is instead of losing the commit latency.
const EPOCH = "--nn-motion-epoch", BACK = 0.25;
const withCss = (fn, css) => { if (fn.css === css) return fn; const f = (p) => fn(p); f.css = css; return f; };
/** A value's track from its target (`raw`: a value or keyframes; null first: from where it is) and transition (the
 *  component's, with its orchestration delay), starting at `start` (ms) from `from`. */
function makeTrack(k, raw, root, from, delta, start) {
  root = root || {};
  const t = root[k] || root.default || root;
  const kf = [].concat(raw);
  if (kf.length === 1) kf.unshift(from); else if (kf[0] == null) kf[0] = from;
  // (the change, when not given: the keyframes' own, for a spring's rest thresholds; duration 0: the last keyframe at
  // once, repeats or not, as Motion's JSAnimation holds it)
  if (delta == null) { const a = num(kf[0]), b = num(kf[kf.length - 1]); if (Number.isFinite(a) && Number.isFinite(b) && a !== b) delta = Math.abs(b - a); }
  let tm = valueTiming(k, raw, root, delta);
  const n = kf.length - 1, repeats = t.repeat > 0 && tm.duration > 0;
  if (repeats && tm.spring) { // Motion times a repeating spring's iterations by its generator's duration: 50 ms steps
    const d = Math.ceil(tm.duration * 20 - 1e-6) / 20, f = tm.fn, k2 = tm.duration / d;
    const fn = (p) => f(Math.min(1, p / k2)), pts = [];
    for (let i = 0; i <= 40; i++) pts.push(+fn(i / 40).toFixed(4));
    tm = { ...tm, duration: d, fn, easing: `linear(${pts.join(", ")})` };
  }
  const one = withCss(tm.fn, tm.easing);
  const each = Array.isArray(t.ease) && typeof t.ease[0] !== "number" ? t.ease : null;
  const eases = kf.slice(1).map((_, j) => (each ? withCss(easeFn(each[Math.min(j, each.length - 1)]), easeCss(each[Math.min(j, each.length - 1)])) : one));
  const repeat = repeats ? t.repeat : 0;
  return { k, kf, offsets: t.times && t.times.length === kf.length ? t.times : kf.map((_, i) => (n ? i / n : 1)), eases,
    dur: tm.duration, delay: tm.delay, repeat, rtype: t.repeatType || "loop", rd: repeat ? t.repeatDelay || 0 : 0, start };
}
/** When a track ends (s after its start, delay included; Infinity: never). */
const trackEnd = (tr) => (tr.repeat === Infinity ? Infinity : tr.delay + (tr.dur + tr.rd) * (tr.repeat + 1) - tr.rd);
/** Where it ends (Motion's getFinalKeyframe: an odd count of reverse / mirror repeats ends at the first keyframe). */
const trackFinal = (tr) => (tr.repeat && tr.rtype !== "loop" && tr.repeat % 2 === 1 ? tr.kf[0] : tr.kf[tr.kf.length - 1]);
const needsAnimation = (tr) => tr.repeat > 0 || tr.kf.length > 2;
/** Its value `e` s after its start, as JSAnimation's tick: the iteration, reversed or mirrored on odd ones. */
function trackAt(tr, e) {
  const x = e - tr.delay;
  if (x < 0) return tr.kf[0];
  if (x >= trackEnd(tr) - tr.delay) return trackFinal(tr);
  let local = x, kf = tr.kf;
  if (tr.repeat) {
    const R = tr.dur + tr.rd, progress = x / R;
    let it = Math.floor(progress), ip = progress % 1;
    if (!ip && progress >= 1) { ip = 1; it--; } // an iteration's end, not the next one's start (Motion's)
    if (it % 2 && tr.rtype === "reverse") { ip = 1 - ip; if (tr.rd) ip -= tr.rd / R; }
    else if (it % 2 && tr.rtype === "mirror") kf = tr.kf.slice().reverse();
    local = Math.min(1, Math.max(0, ip)) * R;
  }
  const p = tr.dur > 0 ? Math.min(local, tr.dur) / tr.dur : 1, o = tr.offsets, n = kf.length - 1;
  if (p <= o[0]) return kf[0];
  if (p >= o[n]) return kf[n];
  let j = 0;
  while (j < n - 1 && p > o[j + 1]) j++;
  const u = o[j + 1] > o[j] ? (p - o[j]) / (o[j + 1] - o[j]) : 1;
  return mix(kf[j], kf[j + 1], tr.eases[j](u), u);
}
const presentedAt = (tr, T) => trackAt(tr, (T - tr.start) / 1000);
/** A timing's identity (its values and start aside): tracks with the same one can share an animation's stops. */
const timingSig = (tr) => JSON.stringify([tr.offsets, tr.eases.map((e) => e.css), tr.dur, tr.delay, tr.repeat, tr.rtype, tr.rd]);
/** The time-reversed easing (p → 1 - e(1 - p)) as CSS: a cubic-bezier's exactly, others sampled. */
function reversedCss(e) {
  const m = /^cubic-bezier\(([^)]*)\)$/.exec(e.css || "");
  if (m) { const [x1, y1, x2, y2] = m[1].split(",").map(Number); return `cubic-bezier(${+(1 - x2).toFixed(4)}, ${+(1 - y2).toFixed(4)}, ${+(1 - x1).toFixed(4)}, ${+(1 - y1).toFixed(4)})`; }
  if (e.css === "linear") return "linear";
  const pts = [];
  for (let i = 0; i <= 32; i++) pts.push(+(1 - e(1 - i / 32)).toFixed(4));
  return `linear(${pts.join(", ")})`;
}
/** One period of tracks sharing a timing as stops `{o (s), i (keyframe), rev, e (CSS easing to the next)}`: loop: the
 *  keyframes then the repeatDelay held; reverse without a delay: CSS `alternate`; mirror, or reverse with a delay (held
 *  after each iteration, which `alternate` would put first): two iterations per period, a fractional iteration count. */
function periodStops(a) {
  const n = a.kf.length - 1, R = a.dur + a.rd;
  const two = !!a.repeat && (a.rtype === "mirror" || (a.rtype === "reverse" && a.rd > 0));
  const stops = [];
  const push = (o, i, rev, e) => {
    const p = stops[stops.length - 1];
    if (p && Math.abs(p.o - o) < 1e-9) p.e = e; // the same instant (a mirror without a delay): one stop, the next easing
    else stops.push({ o, i, rev, e });
  };
  for (let i = 0; i <= n; i++) push(a.offsets[i] * a.dur, i, false, i < n ? a.eases[i].css : "linear");
  if (a.rd > 0 || two) push(R, n, false, "linear");
  if (two) {
    if (a.rtype === "mirror") for (let i = 0; i <= n; i++) push(R + a.offsets[i] * a.dur, i, true, i < n ? a.eases[i].css : "linear");
    else for (let i = 0; i <= n; i++) push(R + (1 - a.offsets[n - i]) * a.dur, i, true, i < n ? reversedCss(a.eases[n - 1 - i]) : "linear");
    push(2 * R, n, true, "linear");
  }
  const P = two ? 2 * R : R;
  return { stops, P, iterations: a.repeat === Infinity ? "infinite" : +((two ? (a.repeat + 1) / 2 : a.repeat + 1).toFixed(4)),
    direction: a.repeat && a.rtype === "reverse" && !two ? "alternate" : "normal" };
}
const period = (tr) => (tr.rtype === "loop" ? 1 : 2) * (tr.dur + tr.rd);
function hash(s) {
  let a = 2166136261, b = 5381;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 16777619); b = (Math.imul(b, 33) + c) | 0; }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}
const r5 = (x) => +x.toFixed(5);
/** The CSS animations of running tracks at `T` (ms) over the element's other values (`vals`; `tkeys`: its transform
 *  keys): `animation` (the inline shorthand), `$keyframes` (their stops, defined by native), the CSS properties they
 *  cover. `gen` alternates the names, so that a rebuilt list always restarts (native restarts animations only when the
 *  list of names changes; each one already running gets a negative delay, its place in its timeline). */
function emitTracks(tracks, vals, tkeys, T, gen) {
  const frames = {}, list = [], props = new Set();
  const styleOf = (set, e) => {
    const s = {}, tf = {};
    for (const k in set) if (TRANSFORMS[k]) tf[k] = set[k]; else s[k] = cssv(k, set[k]);
    if (Object.keys(tf).length) s.transform = css({ ...vals, ...tf }, tkeys).transform || "none";
    if (e) s.animationTimingFunction = e;
    return s;
  };
  const add = (stops, dur, delay, iterations, direction, fill) => {
    const text = JSON.stringify(stops), name = "nnm" + hash(text) + (gen & 1);
    frames[name] = stops;
    list.push(`${name} ${r5(Math.max(dur, 0.001))}s linear ${r5(delay)}s ${iterations} ${direction} ${fill}`);
  };
  const run = [...tracks.values()], tf = run.filter((tr) => TRANSFORMS[tr.k]);
  const same = (x, y) => x.start === y.start && timingSig(x) === timingSig(y);
  const tfShared = tf.length > 0 && tf.every((tr) => same(tr, tf[0]));
  const groups = [];
  for (const tr of run) {
    if (TRANSFORMS[tr.k] && !tfShared) continue;
    const g = groups.find((x) => same(x[0], tr));
    if (g) g.push(tr); else groups.push([tr]);
  }
  for (const g of groups) {
    const a = g[0], p = periodStops(a);
    const stops = p.stops.map((s) => [r5(p.P > 0 ? s.o / p.P : 1), styleOf(Object.fromEntries(g.map((tr) => [tr.k, (s.rev ? tr.kf[tr.kf.length - 1 - s.i] : tr.kf[s.i])])), s.e)]);
    // (one already running forever: whole periods earlier still, so that it covers BACK s before now too)
    let d = a.delay - (T - a.start) / 1000;
    if (d < 0 && p.iterations === "infinite" && p.P > 0 && d > -BACK) d -= Math.ceil((d + BACK) / p.P - 1e-9) * p.P;
    add(stops, p.P, d, p.iterations, p.direction, "both");
    for (const tr of g) props.add(TRANSFORMS[tr.k] ? "transform" : tr.k);
  }
  if (tf.length && !tfShared) { // transform keys timed differently: their composed transform sampled
    const sample = (from, to) => {
      const n = Math.min(600, Math.max(2, Math.round((to - from) * 60))), stops = [];
      for (let i = 0; i <= n; i++) {
        const tau = from + ((to - from) * i) / n;
        stops.push([r5(i / n), styleOf(Object.fromEntries(tf.map((tr) => [tr.k, trackAt(tr, (T - tr.start) / 1000 + tau)])))]);
      }
      return stops;
    };
    // (from BACK s before now: a list native carries onto an element's earlier clock may show before its own start, when
    // its commit is quicker than the element's first one was: NNBoxAnimations / NNAnimationSet.continueShimClock)
    const left = (tr) => trackEnd(tr) - (T - tr.start) / 1000;
    const inf = tf.filter((tr) => tr.repeat === Infinity);
    const finite = Math.max(0, ...tf.filter((tr) => tr.repeat !== Infinity).map(left), ...inf.map((tr) => tr.delay - (T - tr.start) / 1000));
    // the infinite part starts with the finite one (a negative delay puts its period's start at the hand-off: a positive
    // delay would be timed from another moment than the commit that shows them, on iOS) and runs under it until then
    // (the later animation of a property wins; the finite one fills nothing after its end, only before a start native puts
    // after the commit: NNBoxAnimations)
    if (inf.length) { const P = Math.max(...inf.map(period)); add(sample(finite, finite + P), P, finite - Math.ceil((finite + BACK) / P - 1e-9) * P, "infinite", "normal", "none"); }
    if (finite > 0 || !inf.length) add(sample(-BACK, Math.max(finite, 1 / 60)), BACK + Math.max(finite, 1 / 60), -BACK, 1, "normal", inf.length ? "backwards" : "both");
    props.add("transform");
  }
  return { animation: list.join(", "), keyframes: JSON.stringify(frames), props, epoch: String(r5(T)) };
}

// ---- layout animations (native: DOM/NNLayoutProjection) ----

const BEZIERS = { linear: [0, 0, 1, 1], easeIn: [0.42, 0, 1, 1], easeOut: [0, 0, 0.58, 1], easeInOut: [0.42, 0, 0.58, 1],
  backOut: [0.33, 1.53, 0.69, 0.99] };
/** An easing for native: a cubic-bezier's points, else 64 samples of the function (`s`). Motion's JS animations (a
 *  layout's progress is one) default to easeInOut. */
function nativeEase(ease) {
  if (Array.isArray(ease) && ease.length === 4 && typeof ease[0] === "number") return { e: ease };
  if (Array.isArray(ease)) return nativeEase(ease[0]);
  if (ease == null) return { e: BEZIERS.easeInOut };
  if (typeof ease === "string" && BEZIERS[ease]) return { e: BEZIERS[ease] };
  const fn = typeof ease === "function" ? ease : EASES[ease] || easeInOut;
  const s = [];
  for (let i = 0; i <= 64; i++) s.push(+fn(i / 64).toFixed(5));
  return { s };
}

/** The layout's transition for native (Motion's projection: `transition.layout ?? .default ?? transition`, else
 *  MotionConfig's, else its default layout transition, 0.45 s [0.4, 0, 0.1, 1]); its progress runs 0 → 1000 from
 *  rest (`velocity: 0`), so springs' rest thresholds are in those units. k: "i" instant, "e" eased, "s" spring. */
export function layoutTiming(root, reduce) {
  if (reduce) return { k: "i" };
  if (!root) return { k: "e", du: 0.45, e: [0.4, 0, 0.1, 1] };
  let t = root.layout ?? root.default ?? root;
  if (t !== root && t && t.inherit) { t = { ...root, ...t }; delete t.inherit; }
  const dl = t.delay || root.delay || 0;
  const path = t.path && t.path.__nnArc;
  const out = (o) => ({ ...o, ...(dl ? { dl } : null), ...(path ? { arc: path } : null) });
  if (t.type === false || (t.duration === 0 && !t.repeatDelay)) return out({ k: "i" });
  // (isTransitionDefined: any key but orchestration, `path` too: `{ path: arc() }` alone is a 0.3 s easeInOut tween)
  if (!Object.keys(t).some((x) => !ORCHESTRATION.has(x))) return out({ k: "e", du: 0.3, e: [0.25, 0.1, 0.35, 1] });
  if (t.type === "spring") {
    const physics = t.stiffness != null || t.damping != null || t.mass != null;
    const rest = { rd: (t.restDelta ?? 0.5) / 1000, rs: (t.restSpeed ?? 2) / 1000 };
    // (getSpringOptions: duration/bounce springs only; `visualDuration` replaces the duration's search there)
    if (!physics && t.visualDuration != null && (t.duration != null || t.bounce != null)) {
      const r = (2 * Math.PI) / (t.visualDuration * 1.2);
      return out({ k: "s", st: r * r, da: 2 * Math.min(1, Math.max(0.05, 1 - (t.bounce || 0))) * r, ma: 1, ...rest });
    }
    if (!physics && (t.duration != null || t.bounce != null)) { // Motion's findSpring: it ends at its duration
      const d = t.duration ?? 0.8;
      const { stiffness, damping } = findSpring(d, t.bounce ?? 0.3);
      return out({ k: "s", st: stiffness, da: damping, ma: 1, fx: Math.min(10, Math.max(0.01, d)) });
    }
    return out({ k: "s", st: t.stiffness ?? 100, da: t.damping ?? 10, ma: t.mass ?? 1, ...rest });
  }
  return out({ k: "e", du: t.duration ?? 0.3, ...nativeEase(t.ease) });
}

/** Motion's arc(): a curved path for `transition.layout.path` (native bends the layout's translation along it). */
export function arc({ strength = 0.5, peak = 0.5, direction, rotate = false } = {}) {
  return { __nnArc: { s: strength, pk: peak, ...(direction ? { dir: direction } : null), ...(rotate ? { rot: rotate === true ? 1 : +rotate || 0 } : null) } };
}

/** LayoutGroup: its `id` namespaces layoutIds below it; its members measure together (one re-rendering measures all). */
const LayoutGroupContext = createContext({});
let groupSerial = 0;
export function LayoutGroup({ children, id, inherit = true }) {
  const upstream = useContext(LayoutGroupContext);
  const value = useMemo(() => {
    const shared = inherit === true;
    const nsId = (shared || inherit === "id") && upstream.id ? (id ? upstream.id + "-" + id : upstream.id) : id;
    return { id: nsId, group: shared && upstream.group ? upstream.group : "g" + ++groupSerial };
  }, []);
  return createElement(LayoutGroupContext.Provider, { value }, children);
}
export const useLayoutGroupId = () => useContext(LayoutGroupContext).id;

const SVG_TAGS = new Set(["svg", "g", "path", "circle", "rect", "line", "polygon", "polyline", "ellipse", "text", "tspan", "use", "image"]);
const px = (v) => (typeof v === "number" ? v : typeof v === "string" && /^-?[\d.]+px$/.test(v.trim()) ? parseFloat(v) : undefined);

/** Re-renders when a motion value of the style changes; a value native draws (`$mv`) while a drag moves it, or that
 *  follows a scroll (`native`: the keys the last render gave native), does not re-render then (its listener is the
 *  shim's own: `nnInternal`), a drag's only once native hands it back. */
function useStyleValues(style, native) {
  const [, bump] = useReducer((x) => x + 1, 0);
  const keys = Object.keys(style).filter((k) => isMotionValue(style[k]));
  useEffect(() => {
    const offs = keys.map((k) => {
      const mv = style[k], bindable = BINDABLE.has(k) && !!binding(mv, k);
      const l = () => {
        const b = BINDABLE.has(k) ? binding(mv, k) : null;
        if (!(b && (b[0].nnDriven || (b[0].nnScroll && native.current.has(k))))) bump();
      };
      if (bindable) l.nnInternal = true;
      return mv.on("change", l);
    });
    return () => offs.forEach((off) => off());
  }, keys.flatMap((k) => [k, style[k]]));
}

// ---- motion values native draws (`$mv`): a drag's (DOM/NNDrag) or a scroll's (DOM/NNMotionScroll) ----
// A motion value native can compute: a root value (motionValue / useMotionValue, useScroll's), or useTransform of one
// with number ranges (`nnMap`), chained; after a scroll's value also useSpring (`nnSpring`). Values JS derives
// otherwise (a function useTransform, useVelocity, a spring of a dragged value…) are not.
let mvSerial = 0;
const mvId = (mv) => mv.nnId || (mv.nnId = ++mvSerial);
const BINDABLE = new Set(["x", "y", "scale", "scaleX", "scaleY", "opacity", "rotate"]);
/** The output units a key's native value may have (useTransform's string stops: `u`, last in the chain): x / y px and
 *  the % (of the element's border box, as CSS translate's) / vw / vh native resolves, rotate degrees. */
const KEY_UNITS = { x: ["px", "%", "vw", "vh"], y: ["px", "%", "vw", "vh"], rotate: ["deg"] };
/** What native draws beyond a number map of x / y / scale / opacity (`__nn.formOp("motionDraws")`: "rotate units"; a
 *  binary built before motion-scroll-units-rotate answers "", draws no rotate and takes a unit step's numbers as px):
 *  without it, `rotate` and unit steps stay JS's (CSS from each render). */
let nativeDrawsList;
function nativeDraws(what) {
  const n = globalThis.__nn;
  if (nativeDrawsList === undefined && n && n.formOp) nativeDrawsList = String(n.formOp("motionDraws", 0, "") || "").split(" ");
  return !!nativeDrawsList && nativeDrawsList.includes(what);
}
const stepUnit = (s) => Array.isArray(s) && s[2] && s[2].u;
/** [root value, chain of steps] when native can compute `mv` (for style key `k`: its unit fits) from a root, else null.
 *  A step: useTransform's map ([input stops, output stops], Motion's interpolate clamped; a third member {c: 0}
 *  unclamped, {e: [each segment's easing sampled at 0, 1/32 … 1, or 0 for none]}, {u: the output's unit}), or
 *  useSpring's {s: [value id, stiffness, damping, mass, restDelta, restSpeed]}. A unit is only on the last step (a
 *  string value is no number to map or spring further) and %, vw, vh only from a scroll (a drag's shown value is a
 *  number). */
function binding(mv, k) {
  const chain = [];
  let v = mv;
  for (;;) {
    if (v.nnMap) { chain.unshift(v.nnMap.step); v = v.nnMap.src; }
    else if (v.nnSpring) { chain.unshift({ s: [mvId(v), ...v.nnSpring.p] }); v = v.nnSpring.src; }
    else break;
  }
  if (v.nnDerived || v.nnPending || (!v.nnScroll && chain.some((s) => !Array.isArray(s)))) return null;
  const last = chain.length ? stepUnit(chain[chain.length - 1]) : undefined;
  if (chain.slice(0, -1).some(stepUnit) || (last && last !== "px" && last !== "deg" && !v.nnScroll)) return null;
  if (k !== undefined && last && !(KEY_UNITS[k] || []).includes(last)) return null;
  if ((k === "rotate" && !nativeDraws("rotate")) || (last && !nativeDraws("units"))) return null;
  return [v, chain];
}
/** A step's value for `x` (a spring: its target, as the shim's springs follow at once). */
const stepValue = (x, s) => (Array.isArray(s) ? interpolate(s[0], s[1], x, s[2] && { clamp: s[2].c !== 0, ease: s[2].e && s[2].e.map(sampledEase) }) : x);
function sampledEase(pts) {
  if (!pts) return undefined;
  const n = pts.length - 1;
  return (p) => { const q = Math.min(1, Math.max(0, p)) * n, i = Math.min(n - 1, Math.floor(q)); return pts[i] + (pts[i + 1] - pts[i]) * (q - i); };
}
/** Whether JS follows `mv` while it moves: a listener that is not the shim's own, or a value derived from it that is
 *  followed (a numeric useTransform only through its own listeners). */
function followed(mv) {
  for (const l of mv.nnListeners) if (l.nnFor ? followed(l.nnFor) : !l.nnInternal) return true;
  return false;
}
/** What an element shows of a style value: while native drives its root (a drag, its release), the value from before
 *  the drag (`nnHeld`, through the number maps), so the CSS stays still under native's drawing (a whileDrag transition
 *  of `transform` would otherwise animate the translate too); the value itself otherwise. */
function shownValue(mv, k) {
  const b = binding(mv, k);
  if (!b || !b[0].nnDriven || b[0].nnHeld === undefined) return mv.get();
  return b[1].reduce(stepValue, b[0].nnHeld);
}
/** JS animates (or jumps) a value native's drag release plays (Motion: value.start / jump stop the inertia, and its
 *  onDragTransitionEnd never comes but after a release done at once; set() does not, the inertia's next frame
 *  overwrites it, but after a release done at once): the drag's values are JS's again (`nnReleased`: the drag's take-back) and native stops the release where it is drawn (`yield`, DOM/NNDrag); the
 *  elements show JS's values from their next render. */
function takeBack(mv) {
  if (mv && mv.nnDriven && mv.nnReleased) mv.nnReleased();
}
const dragNum = (v) => (typeof v === "number" ? v : parseFloat(v) || 0);
const isRefObject = (v) => v != null && typeof v === "object" && Object.prototype.hasOwnProperty.call(v, "current");
/** Motion's resolveDragElastic: [left, right, top, bottom]. */
function dragElastic(e) {
  const v = e === undefined || e === true ? 0.35 : e === false ? 0 : e;
  return typeof v === "number" ? [v, v, v, v] : [v.left || 0, v.right || 0, v.top || 0, v.bottom || 0];
}
const nnFormOp = (op, id, arg) => { geometryChanged(); const n = globalThis.__nn; return n && n.formOp ? n.formOp(op, id, arg) : ""; };

// ---- contexts ----

/** A motion component's variant labels (and its active gestures) for its children with variants (Motion's MotionContext);
 *  `o`: what its variant children are orchestrated by (orchestration below). */
const MotionContext = createContext(null);
/** AnimatePresence's child: whether it is present, its exit's `custom`, and the exits it waits for. */
export const PresenceContext = createContext(null);
const ConfigContext = createContext({});
// gesture states, Motion's priority low → high (variantPriorityOrder; exit is above them all)
const GESTURES = [["whileInView", "inView"], ["whileFocus", "focus"], ["whileHover", "hover"], ["whileTap", "tap"], ["whileDrag", "drag"]];
const LABELS = ["initial", "animate", "exit", "whileInView", "whileFocus", "whileHover", "whileTap", "whileDrag"];
const NO_GESTURES = { inView: false, focus: false, hover: false, tap: false, drag: false };
const chain = (a, b) => (a ? (e) => { a(e); b(e); } : b);
const pointInfo = (e) => ({ point: { x: e.pageX ?? e.clientX ?? 0, y: e.pageY ?? e.clientY ?? 0 } });
const isControls = (v) => v != null && typeof v === "object" && typeof v.start === "function" && typeof v.subscribe === "function";
// Motion's positionalKeys: what reduced motion makes instant
const POSITIONAL = new Set(["width", "height", "top", "left", "right", "bottom", ...TRANSFORM_ORDER]);

// ---- viewport: whileInView, useInView, inView (Motion's observeIntersection: one observer per root, margin and amount) ----

const THRESHOLDS = { some: 0, all: 1 };
const viewRoots = new WeakMap(); // root element (or VIEWPORT) → { "margin|threshold": { io, watched: Map<element, { cbs, last }> } }
const VIEWPORT = {};
/** Calls `cb(entry)` with the element's intersection entries; the returned function stops. A second watcher of an
 *  element gets the entry the first already had. */
function observeView(el, { root, margin, amount = "some" } = {}, cb) {
  if (!el || typeof IntersectionObserver === "undefined") return () => {};
  const threshold = typeof amount === "number" ? amount : THRESHOLDS[amount] ?? 0;
  let byKey = viewRoots.get(root || VIEWPORT);
  if (!byKey) viewRoots.set(root || VIEWPORT, (byKey = {}));
  const key = (margin || "0px") + "|" + threshold;
  let o = byKey[key];
  if (!o) {
    const watched = new Map();
    o = byKey[key] = { watched, io: new IntersectionObserver((entries) => {
      for (const e of entries) { const w = watched.get(e.target); if (w) { w.last = e; [...w.cbs].forEach((f) => w.cbs.has(f) && f(e)); } }
    }, { root: root || undefined, rootMargin: margin, threshold }) };
  }
  let w = o.watched.get(el);
  if (!w) { o.watched.set(el, (w = { cbs: new Set(), last: null })); o.io.observe(el); }
  else if (w.last) { const e = w.last; Promise.resolve().then(() => w.cbs.has(cb) && cb(e)); }
  w.cbs.add(cb);
  return () => {
    w.cbs.delete(cb);
    if (!w.cbs.size && o.watched.get(el) === w) { o.watched.delete(el); o.io.unobserve(el); }
  };
}
/** Motion's inView(): `onStart(element, entry)` when one enters; a function it returns runs when it leaves (else the
 *  element is not watched any more). */
export function inView(subject, onStart, { root, margin, amount = "some" } = {}) {
  const offs = resolveElements(subject).map((el) => {
    let onEnd = null;
    const off = observeView(el, { root, margin, amount }, (entry) => {
      if (entry.isIntersecting === !!onEnd) return;
      if (entry.isIntersecting) {
        const r = onStart(el, entry);
        if (typeof r === "function") onEnd = r; else off();
      } else { onEnd(entry); onEnd = null; }
    });
    return off;
  });
  return () => offs.forEach((off) => off());
}
export function useInView(ref, { root, margin, amount, once = false, initial = false } = {}) {
  const [is, setIs] = useState(initial);
  useEffect(() => {
    if (!ref || !ref.current || (once && is)) return undefined;
    return inView(ref.current, () => { setIs(true); return once ? undefined : () => setIs(false); }, { root: (root && root.current) || undefined, margin, amount });
  }, [root, ref, margin, once, amount]);
  return is;
}

// ---- orchestration (Motion's animateVariant / calcChildStagger) ----
// A variant node (a component with variants or labels of its own) is the parent of the variant children below it that
// set no label of their own. When the parent's state changes, each child's change is delayed: `when: "beforeChildren"`
// after the parent's own animation, `"afterChildren"`: the parent's own after its children's, else the parent's own
// delay (from its parent) forwarded; plus `delayChildren` (a number or stagger()) and `staggerChildren` by the child's
// place among its siblings (DOM order; `staggerDirection` -1 from the last). A child mounted after its parent enters
// on its own, delayed only by a stagger() delayChildren (Motion's enteringChildren).

function kidsInOrder(kids) {
  if (kids.sorted && kids.sv === kids.v) return kids.sorted;
  const l = kids.list.slice();
  if (kids.late) l.sort((a, b) => { const x = a.node.current, y = b.node.current; return x && y && x.compareDocumentPosition ? (x.compareDocumentPosition(y) & 4 ? -1 : 1) : 0; });
  kids.sorted = l; kids.sv = kids.v;
  return l;
}
/** A child's delay (s) for its parent's change (`o`), null when the parent animates no variant. */
function orchDelay(o, me, late) {
  const t = o.t;
  if (!t) return null;
  const dc = t.delayChildren || 0, list = kidsInOrder(o.kids);
  const i = Math.max(0, list.indexOf(me)), n = list.length;
  if (late) return typeof dc === "function" ? dc(i, n) : 0;
  const base = t.when === "beforeChildren" ? o.end : t.when === "afterChildren" ? 0 : o.d;
  const sc = t.staggerChildren || 0;
  return base + (typeof dc === "function" ? dc(i, n) : dc + ((t.staggerDirection ?? 1) === 1 ? i * sc : (n - 1 - i) * sc));
}

const components = new Map();
function component(tag) {
  let c = components.get(tag);
  if (c) return c;
  c = forwardRef(function Motion(props, ref) {
    const parent = useContext(MotionContext), presence = useContext(PresenceContext), config = useContext(ConfigContext);
    const ctx = props.inherit === false ? null : parent;
    // useAnimationControls: `animate` is what its start() / set() last asked for
    const controls = isControls(props.animate) ? props.animate : null;
    const [ctrl, setCtrl] = useState(null);
    // own labels or targets, else the parent's labels
    const L = {};
    for (const k of LABELS) L[k] = k === "animate" && controls ? (ctrl ? ctrl.def : undefined)
      : props[k] !== undefined ? props[k] : ctx && (isLabel(ctx[k]) || (k === "initial" && ctx[k] === false)) ? ctx[k] : undefined;
    const controlling = !!controls || LABELS.some((k) => isLabel(props[k]));
    const variantNode = controlling || !!props.variants;
    const o = ctx && ctx.o && variantNode && !controlling ? ctx.o : null; // the variant node orchestrating this one
    const late = useState(() => !!(o && o.kids.mounted))[0];
    const [own, setOwn] = useState(NO_GESTURES);
    const active = {};
    for (const [p, g] of GESTURES) active[g] = props[p] !== undefined ? own[g] : !!(ctx && ctx.active[g] && isLabel(ctx[p]));
    const exiting = !!presence && !presence.isPresent;
    const { variants, custom } = props;
    const resolve = (t, cu = custom) => (t == null || t === false ? null : resolveTarget(t, variants, cu));
    const exitCustom = presence && presence.custom !== undefined ? presence.custom : custom;
    const node = useRef(null);
    // what the last commit showed and its running tracks; a render works on a copy its layout effect commits, so that a
    // render React throws away (Strict Mode's second pass, an interrupted one) restarts nothing (strict-safe-shims)
    const shown = useRef({ vals: {}, delta: {}, last: {}, od: {}, raw: {}, tracks: new Map(), gen: 0, out: null });
    const setRef = useCallback((n) => { node.current = n; if (typeof ref === "function") ref(n); else if (ref) ref.current = n; }, [ref]);

    // an entrance: the first commit at `initial` (none under AnimatePresence initial={false}), then `animate`
    const [entering, setEntering] = useState(() => !(presence && presence.initial === false) && L.initial !== false && L.initial != null && L.animate != null);
    useLayoutEffect(() => {
      if (!entering) return undefined;
      let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => setEntering(false)); });
      return () => cancelAnimationFrame(frame);
    }, []);
    // what changes state before the first commit was drawn (in view at once, controls started on mount) waits for it,
    // so that native transitions from it
    const settled = useRef(null);
    const whenSettled = (fn) => (settled.current === true ? fn() : (settled.current || (settled.current = [])).push(fn));
    const watchView = props.whileInView !== undefined || !!props.onViewportEnter || !!props.onViewportLeave;
    useLayoutEffect(() => {
      if ((!watchView && !controls) || settled.current === true) return undefined;
      let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { const q = settled.current; settled.current = true; if (q) q.forEach((fn) => fn()); }); });
      return () => cancelAnimationFrame(frame);
    }, [watchView || !!controls]);
    const latest = useRef(props);
    useLayoutEffect(() => { latest.current = props; });
    const set = (g, on) => setOwn((s) => (s[g] === on ? s : { ...s, [g]: on }));
    // whileInView (Motion's InViewFeature): enter / leave as the element's intersection changes; `once`: entered for good
    const vp = props.viewport || {};
    const view = useRef({ is: false, entered: false });
    useEffect(() => {
      if (!watchView) return undefined;
      const v = view.current;
      const off = observeView(node.current, { root: vp.root && vp.root.current, margin: vp.margin, amount: vp.amount }, (entry) => {
        const on = entry.isIntersecting;
        if (v.is === on) return;
        v.is = on;
        const p = latest.current;
        if ((p.viewport || {}).once && !on && v.entered) return;
        if (on) v.entered = true;
        whenSettled(() => set("inView", on));
        const cb = on ? p.onViewportEnter : p.onViewportLeave;
        if (cb) cb(entry);
        // entered for good with no callback to call again: nothing left to watch (a long list stays cheap)
        if (on && (p.viewport || {}).once && !p.onViewportEnter && !p.onViewportLeave) off();
      });
      return () => { off(); };
    }, [watchView, vp.root, vp.margin, vp.amount]);
    useEffect(() => () => { view.current = { is: false, entered: false }; }, []);
    // controls.start(definition, transitionOverride) / set(definition): this component's `animate`
    useLayoutEffect(() => (controls ? controls.subscribe((op, def, override) => new Promise((done) => {
      if (op === "stop") { // each value where its track is now (the commit's tracks), until the next start()
        const T = now(), frozen = Object.fromEntries([...shown.current.tracks].map(([k, tr]) => [k, presentedAt(tr, T)]));
        setCtrl((c) => { if (c && c.done) c.done(); return c ? { ...c, stop: true, frozen, done: null } : c; }); done(); return;
      }
      const apply = () => setCtrl((c) => { if (c && c.done) c.done(); return { def, override, instant: op === "set", done: op === "set" ? null : done }; });
      if (op === "set") { apply(); done(); } else whenSettled(apply);
    })) : undefined), [controls]);

    let base = resolve(L.animate != null ? L.animate : L.initial);
    if (base && ctrl && L.animate === ctrl.def && (ctrl.instant || ctrl.override)) base = { ...base, transition: ctrl.instant ? { type: false } : ctrl.override };
    const layers = [base || {}];
    for (const [p, g] of GESTURES) if (active[g] && L[p] != null) layers.push(resolve(L[p]));
    const exit = resolve(L.exit, exitCustom);
    if (exiting && exit) layers.push(exit);
    let vals = Object.assign({}, ...layers.map(values));
    if (base && base.transitionEnd && layers.length === 1) Object.assign(vals, values(base.transitionEnd));
    const from = entering ? resolve(L.initial) : null;
    if (from) { // from `initial`; what it does not set from its current value (Motion reads the DOM's): the stylesheet's, a
      // transform's identity. What native cannot interpolate is at its end already.
      const start = values(from);
      for (const k in vals) if (animates(k) && !(k in start)) delete vals[k];
      for (const k in base) if (Array.isArray(base[k]) && base[k][0] != null && !(k in start)) start[k] = base[k][0]; // keyframes' first
      for (const k in start) if (animates(k)) vals[k] = start[k];
    }

    // orchestration: this component's change, delayed by its parent's (a variant child: its inherited state changed)
    const kids = useMemo(() => ({ list: [], mounted: false, late: false, v: 0, sorted: null, sv: -1 }), []);
    useLayoutEffect(() => { kids.mounted = true; }, []);
    const me = useRef(null);
    useLayoutEffect(() => {
      if (!o) return undefined;
      const e = (me.current = { node, end: 0 });
      o.kids.list.push(e); o.kids.v++;
      if (o.kids.mounted) o.kids.late = true;
      return () => { const l = o.kids.list, i = l.indexOf(e); if (i >= 0) l.splice(i, 1); o.kids.v++; me.current = null; };
    }, [o]);
    const inheritedKey = o ? LABELS.map((k) => (props[k] === undefined ? String(L[k]) : "")).join() + "|"
      + GESTURES.map(([p, g]) => (props[p] === undefined && active[g] ? 1 : 0)).join("") + "|" + (props.animate === undefined && entering) + (props.exit === undefined && exiting) : "";
    const seen = useRef(inheritedKey);
    let od = o && seen.current !== inheritedKey ? orchDelay(o, me.current, late) : null;
    useLayoutEffect(() => { seen.current = inheritedKey; });
    // the label this component animates now (the highest active state's), whose transition orchestrates its children
    let top = exiting && isLabel(L.exit) ? L.exit : null;
    for (let i = GESTURES.length - 1; !top && i >= 0; i--) if (active[GESTURES[i][1]] && isLabel(L[GESTURES[i][0]])) top = L[GESTURES[i][0]];
    if (!top && !entering && isLabel(L.animate)) top = L.animate;
    const fallback = props.transition ?? config.transition;
    const orch = useRef(null);
    if (variantNode && !orch.current) orch.current = { kids, t: null, d: 0, end: 0 };
    const stateKey = LABELS.map((k) => (isLabel(L[k]) ? [].concat(L[k]).join(" ") : typeof L[k])).join() + "|" + GESTURES.map(([, g]) => (active[g] ? 1 : 0)).join("") + "|" + entering + exiting;
    const orchT = top ? (resolve(top, exiting ? exitCustom : custom).transition ?? fallback ?? {}) : null;
    // when: "afterChildren": this component holds its values until its children reported when theirs end
    const [gate, setGate] = useState(null);
    const applied = useRef(stateKey), heldOd = useRef(0);
    const holding = !!orchT && orchT.when === "afterChildren" && kids.list.length > 0 && applied.current !== stateKey && !(gate && gate.key === stateKey);
    if (holding) heldOd.current = od || 0;
    else if (gate && gate.key === stateKey && applied.current !== stateKey) od = gate.delay;
    useLayoutEffect(() => {
      if (holding) setGate({ key: stateKey, delay: heldOd.current + Math.max(0, ...kids.list.map((k) => k.end).filter(Number.isFinite)) });
      else applied.current = stateKey;
    });
    // Motion's `style`: transform shorthands and motion values are base values under the states; the rest plain CSS
    // a drag moves the element's x / y: the style's motion values, else its own (from the style's numbers)
    const dragOwn = useMemo(() => (props.drag ? { x: motionValue(dragNum((props.style || {}).x)), y: motionValue(dragNum((props.style || {}).y)) } : null), [!!props.drag]);
    const styleProp = dragOwn ? { ...props.style, x: isMotionValue((props.style || {}).x) ? props.style.x : dragOwn.x,
      y: isMotionValue((props.style || {}).y) ? props.style.y : dragOwn.y } : props.style || {};
    const nativeKeys = useRef(new Set()); // the style keys the last render gave native (`$mv` of a scroll's value)
    useStyleValues(styleProp, nativeKeys);
    const states = [base, from, ...GESTURES.map(([p]) => resolve(L[p])), exit].filter(Boolean);
    const stateKeys = new Set(states.flatMap(Object.keys)); // (a key a state animates stays the state's: CSS)
    const dragAxis = props.drag ? (props.drag === true ? "xy" : props.drag) : "";
    const dragTaken = useRef({}); // (dragFrom's values and velocities `v<axis>` until the render commits: StrictMode renders twice)
    // Motion has one value per axis: a settled drag leaves a dragged axis a state animates where the drag left it (a
    // later drag starts there, a state animating it later starts there), until that state's target for it changes
    // (`t`: the target when the drag settled; Motion animates a value when its target changes)
    const dragHeld = useRef({});
    const targetOf = (k) => { for (let i = layers.length - 1; i >= 0; i--) if (k in layers[i]) return JSON.stringify(layers[i][k]); return undefined; };
    useLayoutEffect(() => { dragTaken.current = {}; });
    // a value native draws from a scroll shows its identity in the CSS (native draws all of it: a progress bar's
    // scaleX 0 could not be scaled from); a drag's what it held
    const scrollDrawn = (k) => { const b = isMotionValue(styleProp[k]) && !stateKeys.has(k) ? binding(styleProp[k], k) : null; return !!(b && b[0].nnScroll); };
    const styleVals = values(styleProp), plain = {}, baseTransforms = {};
    for (const k of BINDABLE) if (isMotionValue(styleProp[k])) styleVals[k] = scrollDrawn(k) ? (k === "x" || k === "y" || k === "rotate" ? 0 : 1) : shownValue(styleProp[k], k);
    for (const k in styleVals) (TRANSFORMS[k] || k === "originX" || k === "originY" ? baseTransforms : plain)[k] = styleVals[k];
    const tkeys = new Set([...states.flatMap(Object.keys), ...Object.keys(baseTransforms)].filter((k) => TRANSFORMS[k]));

    // each value's transition: the highest active state's that sets it (its own `transition`, else the component's);
    // a value no active state sets goes back with the component's
    // (Motion's removed keys: `initial`'s transition, else the component's)
    const initial = L.initial != null && typeof L.initial !== "boolean" ? resolve(L.initial) : null;
    const removed = (initial && initial.transition) || fallback;
    if (holding) vals = { ...shown.current.vals };
    const reduce = config.reducedMotion === "always" || (config.reducedMotion === "user" && reducedMotionSnapshot());
    const sc0 = shown.current;
    const sc = { ...sc0, delta: { ...sc0.delta }, last: { ...sc0.last }, od: { ...sc0.od }, raw: { ...sc0.raw },
      tracks: new Map([...sc0.tracks].map(([k, tr]) => [k, { ...tr }])) };
    // controls.stop(): each value where it was then (its track's presented value), until the next start()
    let frozen = ctrl && ctrl.stop ? ctrl.frozen : null;
    for (const k of Object.keys(dragHeld.current)) { // (a held drag value shows at once, as a stopped one)
      const h = dragHeld.current[k];
      if (!dragAxis.includes(k) || h.t !== targetOf(k)) delete dragHeld.current[k];
      else if (stateKeys.has(k)) frozen = { ...frozen, [k]: h.v };
    }
    if (frozen) vals = { ...vals, ...frozen };
    let transition = null, moved = false, finals = null;
    if (L.animate != null || exit || GESTURES.some(([p]) => L[p] != null)) {
      const keys = [...new Set(states.flatMap(Object.keys))].filter((k) => k !== "transition" && k !== "transitionEnd");
      // how far each value moves from what was shown (a spring's end: Motion's rest thresholds are in its units); a
      // render that moves nothing keeps the last move's, so that the transition stays the same
      const identity = (k) => (TRANSFORMS[k] ? (k.startsWith("scale") ? 1 : 0) : undefined);
      const delta = (k) => {
        const a = sc.vals[k] ?? identity(k), b = vals[k] ?? identity(k);
        const d = typeof a === "number" && typeof b === "number" ? Math.abs(b - a) : 0;
        return d > 0 ? (sc.delta[k] = d) : sc.delta[k];
      };
      // a value moves when what is shown changes, or its keyframes do (a whileHover pulse `[1, 1.1, 1]` ending where it
      // started); on mount, one that repeats or has keyframes plays at once without `initial` (Motion animates from the
      // value it reads), unless initial={false}
      const rawOf = (k) => { for (let i = layers.length - 1; i >= 0; i--) if (k in layers[i]) return layers[i][k]; return undefined; };
      const rawKey = (r) => (Array.isArray(r) ? JSON.stringify(r) : "");
      // (the entrance's render, after `initial` was shown, moves keyframes too: a variant child's typing dot `[0, -12, 0]`
      // ends where `initial` puts it)
      const moves = (k) => String(sc.vals[k] ?? identity(k)) !== String(vals[k] ?? identity(k))
        || (sc.mounted && (rawKey(rawOf(k)) !== (sc.raw[k] || "") || (sc.entering && !entering && Array.isArray(rawOf(k)))));
      const mountMove = !sc.mounted && !entering && L.initial !== false && !(presence && presence.initial === false);
      // a value moved by an orchestrated change keeps its delay until it moves for another reason (the transition
      // stays the same meanwhile); reduced motion: positional values at once (Motion's); stopped: where it stopped
      const timed = (k, t, mv) => {
        if ((reduce && POSITIONAL.has(k)) || (frozen && k in frozen)) return { type: false };
        if (mv) sc.od[k] = od || 0;
        const d = sc.od[k];
        return d ? { delay: d, ...t } : t;
      };
      const T = now();
      // a state moving a dragged axis while native plays the drag's release (onDragEnd closing a sheet: its exit) starts
      // from the dragged value and stops the release, as Motion's value.start does (the shim's takeBack: native's yield)
      const dragFrom = {};
      const dragRoots = ["x", "y"].map((k) => [k, dragAxis.includes(k) && stateKeys.has(k) && moves(k) && isMotionValue(styleProp[k]) && binding(styleProp[k], k)])
        .filter(([, r]) => r && !r[1].length);
      const released = dragRoots.find(([, r]) => r[0].nnDriven && r[0].nnReleased);
      const drawn = released ? released[1][0].nnReleased() || {} : null; // (native's yield: where it stopped the release)
      const dragVel = {}; // (and the velocity there, px/s: a spring starts with it, as Motion's from the value's)
      for (const [k, r] of dragRoots) {
        if (drawn) {
          const v = drawn[mvId(r[0])], vel = drawn["v" + mvId(r[0])];
          dragFrom[k] = dragTaken.current[k] = typeof v === "number" ? v : r[0].get();
          dragVel[k] = dragTaken.current["v" + k] = typeof vel === "number" ? vel : 0;
        } else if (k in dragTaken.current) { dragFrom[k] = dragTaken.current[k]; dragVel[k] = dragTaken.current["v" + k] || 0; }
      }
      // a dragged value's velocity as its spring's (per second of the change to its target, in px: a % of the box)
      const withVelocity = (k, raw, t) => {
        const to = last([].concat(raw)), m = typeof to === "string" ? /^\s*(-?[\d.]+)(px|%)?\s*$/.exec(to) : null;
        const size = node.current ? node.current[k === "x" ? "offsetWidth" : "offsetHeight"] : 0;
        const px = typeof to === "number" ? to : m && m[2] !== "%" ? parseFloat(m[1]) : m && size ? (parseFloat(m[1]) * size) / 100 : NaN;
        const dist = px - dragFrom[k];
        if (!dragVel[k] || !(Math.abs(dist) >= 1)) return [t, undefined];
        const tk = (t && (t[k] || t.default)) || t || {};
        return [{ ...t, [k]: { ...tk, nnV: dragVel[k] / dist } }, Math.abs(dist)];
      };
      const entries = keys.map((k) => {
        const mv = moves(k);
        for (let i = layers.length - 1; i >= 0; i--) if (k in layers[i]) return [k, timed(k, layers[i].transition || fallback, mv), layers[i][k], i, delta(k), mv];
        return [k, reduce && POSITIONAL.has(k) ? { type: false } : removed, undefined, -1, delta(k), mv];
      });
      // each moving value's track (from where it is now: its running track's presented value, else what was shown)
      let added = 0, animEnd = 0;
      const cands = [];
      for (const e of entries) {
        const [k, t, raw, , d] = e;
        if (!animates(k) || (raw === undefined && vals[k] === undefined && identity(k) === undefined)) continue;
        // an entrance's value that repeats or has keyframes starts with the first commit, from `initial` (Motion starts
        // at mount; a transition needs that commit drawn first): the entrance's own render does not move it again
        const early = !sc.mounted && entering && !o;
        if (sc.mounted ? !e[5] : !(mountMove || early)) continue;
        const old = sc.tracks.get(k);
        if (old && old.early !== undefined) { const same = old.early === JSON.stringify(raw); old.early = undefined; if (same) continue; }
        const to = raw !== undefined ? (frozen && k in frozen ? frozen[k] : raw) : vals[k] ?? identity(k);
        const [tt, dd] = k in dragFrom ? withVelocity(k, to, t) : [t, undefined];
        const tr = makeTrack(k, to, tt,
          k in dragFrom ? dragFrom[k] : old ? presentedAt(old, T) : (early ? vals[k] : sc.vals[k]) ?? identity(k) ?? (k === "opacity" ? 1 : undefined), early ? undefined : dd ?? d, T);
        if (early) { tr.early = JSON.stringify(raw); cands.push(tr); continue; }
        if (!sc.mounted && !needsAnimation(tr)) continue; // (mount: only what repeats or has keyframes)
        // replacing an animated one still running: animated too (a transition would start from the old base value)
        if (old && old.anim && tr.dur > 0 && T < old.start + trackEnd(old) * 1000) tr.anim = true;
        if (k in dragFrom) tr.anim = true; // (from the dragged value: a transition would start from the CSS's)
        sc.tracks.set(k, tr);
        added++;
      }
      // (an entrance with a value that repeats or has keyframes, or with transform keys timed apart: every value it
      // moves, so that they start together, as Motion's do, and none joins later; else none: its render transitions)
      const tfApart = new Set(cands.filter((tr) => TRANSFORMS[tr.k]).map(timingSig)).size > 1;
      if (tfApart || cands.some(needsAnimation)) for (const tr of cands) { sc.tracks.set(tr.k, tr); added++; }
      for (const k of keys) sc.raw[k] = rawKey(rawOf(k));
      moved = sc.mounted ? !entering && entries.some((e) => e[5]) : added > 0;
      // CSS animations while a running value repeats or has keyframes, or transform keys run with different timings;
      // once animated, a value stays so until its track ends (no hop between an animation and a transition)
      if (added || !sc.out) for (const [k, tr] of sc.tracks) if (T >= tr.start + trackEnd(tr) * 1000 && tr.start !== T) sc.tracks.delete(k);
      const run = [...sc.tracks.values()], tfRun = run.filter((tr) => TRANSFORMS[tr.k]);
      const animated = run.some((tr) => tr.anim || needsAnimation(tr)) || new Set(tfRun.map(timingSig)).size > 1;
      let anim = null;
      if (!animated) sc.out = null;
      else {
        if (added || !sc.out) {
          sc.gen++;
          for (const tr of run) tr.anim = true;
          sc.out = emitTracks(sc.tracks, { ...baseTransforms, ...vals }, tkeys, T, sc.gen);
        }
        anim = sc.out;
        // the values under the animations: where they end (an odd count of reverse / mirror repeats: the first keyframe)
        finals = {};
        const movedNow = new Set(entries.filter((e) => e[5]).map((e) => e[0]));
        for (const tr of run) {
          finals[tr.k] = trackFinal(tr);
          if (tr.start === T || movedNow.has(tr.k)) animEnd = Math.max(animEnd, trackEnd(tr) - (T - tr.start) / 1000);
        }
      }
      const tr = cssTransition(entries.filter((e) => !(anim && anim.props.has(TRANSFORMS[e[0]] ? "transform" : e[0]))), sc.last);
      transition = anim ? { transition: tr ? tr.transition : null, end: Math.max(tr ? tr.end : 0, animEnd), moveEnd: Math.max(tr ? tr.moveEnd : 0, animEnd), anim }
        : tr;
    }
    useLayoutEffect(() => { shown.current = Object.assign(sc, { vals, mounted: true, entering }); if (node.current) motionVals.set(node.current, vals); });
    // onAnimationStart / onAnimationComplete(definition): a render that moves values; complete when they (and this
    // component's variant children) ended
    const moveTick = useRef(0), tick = moved ? moveTick.current + 1 : moveTick.current;
    useLayoutEffect(() => { moveTick.current = tick; });
    let def = exiting && L.exit != null ? L.exit : null;
    for (let i = GESTURES.length - 1; def == null && i >= 0; i--) if (active[GESTURES[i][1]] && L[GESTURES[i][0]] != null) def = L[GESTURES[i][0]];
    if (def == null) def = L.animate;
    useEffect(() => {
      if (!tick) return undefined;
      const p = latest.current;
      if (p.onAnimationStart) p.onAnimationStart(def);
      if (!p.onAnimationComplete) return undefined;
      const end = Math.max(transition ? transition.moveEnd : 0, ...kids.list.map((k) => k.end));
      if (!Number.isFinite(end)) return undefined; // repeating forever: never complete (Motion's)
      const timer = setTimeout(() => { const f = latest.current.onAnimationComplete; if (f) f(def); }, end * 1000);
      return () => clearTimeout(timer);
    }, [tick]);
    if (orch.current) Object.assign(orch.current, { t: orchT, d: od || 0, end: transition && Number.isFinite(transition.moveEnd) ? transition.moveEnd : 0 });
    // when this component's animation (and its children's) ends: its orchestrating parent's afterChildren, controls
    useLayoutEffect(() => {
      if (me.current) me.current.end = Math.max(transition ? transition.moveEnd : 0, ...kids.list.map((k) => k.end));
    });
    useEffect(() => {
      if (!ctrl || !ctrl.done) return undefined;
      const end = Math.max(transition ? transition.moveEnd : 0, ...kids.list.map((k) => k.end));
      if (!Number.isFinite(end)) return undefined; // start() of a forever repeating animation never resolves (Motion's)
      const timer = setTimeout(() => { if (ctrl.done) { ctrl.done(); ctrl.done = null; } }, end * 1000);
      return () => { clearTimeout(timer); if (ctrl.done) { ctrl.done(); ctrl.done = null; } };
    }, [ctrl]);
    const style = { ...plain, ...css({ ...baseTransforms, ...vals, ...finals }, tkeys), ...(transition && transition.transition && { transition: transition.transition }),
      ...(transition && transition.anim && { animation: transition.anim.animation, $keyframes: transition.anim.keyframes, [EPOCH]: transition.anim.epoch }) };

    // presence: every motion component under AnimatePresence holds its child's removal until its exit ended
    const id = useId();
    useEffect(() => (presence && presence.register ? presence.register(id) : undefined), []);
    const exitAnimates = exiting && !!exit && Object.keys(exit).some(animates);
    const exitEnd = exitAnimates && transition ? transition.end : 0;
    useEffect(() => {
      if (!exiting || !presence.onExitComplete) return undefined;
      if (!exitAnimates) { presence.onExitComplete(id); return undefined; }
      if (!Number.isFinite(exitEnd)) return undefined; // an exit repeating forever never completes (Motion's)
      // in case native never reports the end (an element it cannot animate): never left on screen for good
      const timer = setTimeout(() => presence.onExitComplete(id), exitEnd * 1000 + 1000);
      return () => clearTimeout(timer);
    }, [exiting, exitEnd]);

    const rest = {};
    for (const k in props) if (!MOTION_PROPS.has(k) && k !== "style") rest[k] = props[k];
    const pressing = useRef(false);
    if (props.whileTap !== undefined || props.onTap || props.onTapStart || props.onTapCancel) {
      rest.onPointerDown = chain(rest.onPointerDown, (e) => {
        if (e.button > 0 || exiting) return;
        pressing.current = true;
        set("tap", true);
        if (props.onTapStart) props.onTapStart(e, pointInfo(e));
      });
      const end = (success) => (e) => {
        if (!pressing.current) return;
        pressing.current = false;
        set("tap", false);
        const cb = success ? props.onTap : props.onTapCancel;
        if (cb) cb(e, pointInfo(e));
      };
      rest.onPointerUp = chain(rest.onPointerUp, end(true));
      rest.onPointerCancel = chain(rest.onPointerCancel, end(false));
    }
    if (props.whileHover !== undefined || props.onHoverStart || props.onHoverEnd) { // a mouse's (Motion ignores touches)
      const hover = (on) => (e) => {
        if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
        set("hover", on);
        const cb = on ? props.onHoverStart : props.onHoverEnd;
        if (cb) cb(e, pointInfo(e));
      };
      rest.onPointerEnter = chain(rest.onPointerEnter, hover(true));
      rest.onPointerLeave = chain(rest.onPointerLeave, hover(false));
    }
    if (props.whileFocus !== undefined) { // the element's own focus (React's onFocus bubbles; Motion listens to `focus`)
      rest.onFocus = chain(rest.onFocus, (e) => { if (e.target === e.currentTarget) set("focus", true); });
      rest.onBlur = chain(rest.onBlur, (e) => { if (e.target === e.currentTarget) set("focus", false); });
    }
    // native: the exit's animations ended (DOM/NNLayoutAnimations); AnimatePresence unmounts the child
    if (exitAnimates) rest.onAnimationsEnd = chain(rest.onAnimationsEnd, () => presence.onExitComplete && presence.onExitComplete(id));

    // layout animations: native snapshots the box when `k` changes (Motion's willUpdate: each re-render, unless a
    // layoutDependency stays the same; a presence change), then plays the projection after the layout
    // (DOM/NNLayoutProjection). SVG elements are not projected (as Motion's).
    const group = useContext(LayoutGroupContext);
    const layoutId = props.layoutId != null ? (group.id ? group.id + "-" + props.layoutId : String(props.layoutId)) : undefined;
    const projects = typeof tag === "string" && !SVG_TAGS.has(tag) && !!(props.layout || layoutId !== undefined || props.layoutScroll || props.layoutRoot);
    const measured = useRef(null);
    let layout, k = measured.current ? measured.current.k : 0;
    useLayoutEffect(() => { if (measured.current) Object.assign(measured.current, { k, dep: props.layoutDependency, present: !exiting, mounted: true }); });
    if (projects) {
      const m = measured.current || (measured.current = { k: 0, dep: props.layoutDependency, present: !exiting, mounted: false });
      k = m.mounted && (props.layoutDependency === undefined || m.dep !== props.layoutDependency || m.present !== !exiting) ? m.k + 1 : m.k;
      const latest = { ...styleVals, ...vals };
      const r = px(latest.borderRadius);
      const reduce = config.reducedMotion === "always" || (config.reducedMotion === "user" && reducedMotionSnapshot());
      const a = props.layoutAnchor;
      layout = { m: props.layout ? (typeof props.layout === "string" ? props.layout : "both") : layoutId !== undefined ? "both" : null,
        ...(layoutId !== undefined && { id: layoutId }), ...(group.group && { g: group.group }),
        ...(props.layoutRoot && { root: 1 }), ...(props.layoutScroll && { scroll: 1 }),
        ...(a === false ? { a: false } : a ? { a: [a.x ?? 0, a.y ?? 0] } : null), ...(props.layoutCrossfade === false && { xf: 0 }),
        t: layoutTiming(props.transition ?? config.transition, reduce || !!props.layoutRoot), k, ...(exiting && { p: 0 }),
        ...(props.layoutDependency !== undefined && { d: String(props.layoutDependency) }), ...(r !== undefined && { r }),
        ...(["x", "y"].some((k) => latest[k] && parseFloat(latest[k])) || ["scale", "scaleX", "scaleY"].some((k) => latest[k] != null && +latest[k] !== 1) ? { tf: 1 } : null) };
      if (props.onLayoutAnimationStart) rest.onLayoutAnimationStart = props.onLayoutAnimationStart;
      if (props.onLayoutAnimationComplete) rest.onLayoutAnimationComplete = props.onLayoutAnimationComplete;
    }
    // a leaving shared element (layoutId) stays until the element taking over finished animating from it (native's
    // `layoutExitComplete`; at once when none takes over), as Motion's MeasureLayout holds safeToRemove
    const layoutWaits = projects && layoutId !== undefined && !!presence;
    useEffect(() => (layoutWaits && presence.register ? presence.register(id + "l") : undefined), []);
    useEffect(() => {
      if (!layoutWaits || !exiting || !presence.onExitComplete) return undefined;
      const timer = setTimeout(() => presence.onExitComplete(id + "l"), 4000); // in case native never reports
      return () => clearTimeout(timer);
    }, [exiting]);
    if (layoutWaits && exiting) rest.onLayoutExitComplete = chain(rest.onLayoutExitComplete, () => presence.onExitComplete && presence.onExitComplete(id + "l"));

    // style values native computes while a drag moves their root, or from a scroll (`$mv`: key → [shown value, root id,
    // steps, the scroll source: useScroll]). The shown value is in the steps' numbers: a unit step's string value
    // ("0.05turn") is not (18 deg), so it goes through the steps from the root's shown value, as a held one does.
    // A dragged axis a state animates too (a sheet's enter / exit `y`) is one value in Motion: the drag starts from what
    // is shown (the state's value, or where the last drag left it: dragHeld) and native draws it over the CSS; a % value
    // is its px of the element's box (Motion's drag start; mid-enter, before a box, it is not dragged). A state moving it
    // while the release plays starts from the dragged value (above: dragFrom).
    const stateDrag = {};
    for (const k of ["x", "y"]) {
      const v = dragAxis.includes(k) && stateKeys.has(k) && isMotionValue(styleProp[k]) ? vals[k] : undefined;
      const m = typeof v === "string" ? /^\s*(-?[\d.]+)(px|%)?\s*$/.exec(v) : null;
      if (typeof v === "number" || (m && m[2] !== "%")) stateDrag[k] = parseFloat(v);
      else if (m && !exiting) {
        const n = parseFloat(m[1]), size = n && node.current ? node.current[k === "x" ? "offsetWidth" : "offsetHeight"] : 0;
        if (!n || size) stateDrag[k] = (n * size) / 100;
      }
    }
    let mvProp = null;
    for (const k of BINDABLE) {
      const v = styleProp[k], b = isMotionValue(v) && (!stateKeys.has(k) || k in stateDrag) ? binding(v, k) : null;
      if (b && k in stateDrag && b[1].length) continue;
      const r = b && b[0], shown = !b ? 0 : k in stateDrag ? stateDrag[k] : r.nnScroll || !b[1].some(stepUnit) ? dragNum(styleVals[k])
        : b[1].reduce(stepValue, dragNum(r.nnDriven && r.nnHeld !== undefined ? r.nnHeld : r.get()));
      if (b) (mvProp || (mvProp = {}))[k] = [shown, mvId(r), b[1], ...(r.nnScroll ? [r.nnScroll] : [])];
    }
    nativeKeys.current = new Set(mvProp ? Object.keys(mvProp).filter((k) => mvProp[k].length > 3) : []);
    // drag (Motion's VisualElementDragControls; native plays it: DOM/NNDrag)
    let dragProp = null;
    const dragRefTarget = props.drag && isRefObject(props.dragConstraints) ? props.dragConstraints.current : null;
    const dragRefId = dragRefTarget ? dragRefTarget.nnId : undefined;
    const [, dragSeen] = useReducer((x) => x + 1, 0);
    const dragSawRef = useRef(null);
    useEffect(() => { // a ref's element exists once the commit attached it (an ancestor's: after this layout effect)
      const cur = props.drag && isRefObject(props.dragConstraints) ? props.dragConstraints.current : null;
      if (cur && dragRefId === undefined && dragSawRef.current !== cur) {
        dragSawRef.current = cur;
        dragSeen();
      }
    });
    // a listener added later (useMotionValueEvent's effect) makes JS follow the moves: rendered again with `live`
    useEffect(() => {
      if (!props.drag) return undefined;
      const mvs = [styleProp.x, styleProp.y].map((v) => binding(v)).filter(Boolean).map((b) => b[0]);
      for (const mv of mvs) (mv.nnWatch || (mv.nnWatch = new Set())).add(dragSeen);
      return () => mvs.forEach((mv) => mv.nnWatch.delete(dragSeen));
    }, [!!props.drag, styleProp.x, styleProp.y]);
    useEffect(() => (props.dragControls && props.dragControls.subscribe ? props.dragControls.subscribe((op, o) => {
      if (node.current && node.current.nnId) nnFormOp("motionDrag", node.current.nnId, JSON.stringify({ op, snap: !!(o && o.snapToCursor) }));
    }) : undefined), [props.dragControls]);
    if (props.drag) {
      const ax = styleProp.x, ay = styleProp.y, axis = props.drag === true ? "xy" : props.drag;
      const c = props.dragConstraints, elastic = props.dragElastic === undefined ? 0.35 : props.dragElastic;
      const snap = props.dragSnapToOrigin === true ? "xy" : props.dragSnapToOrigin || "";
      const dt = props.dragTransition || {};
      const live = !!props.onDrag || !!props.onDirectionLock || [ax, ay].some((v, i) => axis.includes("xy"[i]) && followed(v));
      dragProp = { a: axis, x: mvId(ax), y: mvId(ay), vx: stateDrag.x ?? dragNum(ax.get()), vy: stateDrag.y ?? dragNum(ay.get()), e: dragElastic(elastic),
        ...(dragRefId !== undefined ? { cr: dragRefId } : c && !isRefObject(c) ? { c: [c.left ?? null, c.right ?? null, c.top ?? null, c.bottom ?? null] } : null),
        // the release (Motion's startAnimation: inertia, its boundary spring stiffer without elasticity)
        t: { m: props.dragMomentum === false ? 0 : 1, p: dt.power ?? 0.8, tc: dt.timeConstant ?? 750,
          k: dt.bounceStiffness ?? (elastic ? 200 : 1e6), d: dt.bounceDamping ?? (elastic ? 40 : 1e7),
          rd: dt.restDelta ?? 1, rs: dt.restSpeed ?? 10, ...(dt.min !== undefined && { min: dt.min }), ...(dt.max !== undefined && { max: dt.max }) },
        ...(snap && { snap }), ...(props.dragDirectionLock && { lock: 1 }), ...(props.dragListener === false && { listen: 0 }),
        ...(live && { live: 1 }), ...(exiting && { off: 1 }), ...(props.nnAutoScroll && { as: 1 }),
        // onDragEnd may animate the values (a sheet's exit): native's release waits at the lift until JS has run it
        ...(props.onDragEnd && { w: 1 }) };
      // Motion's drag styles (its useHTMLProps), for a drag the element's own touches start: no scrolling along the
      // dragged axis, no text selection. One started by useDragControls only (dragListener false: a handle, a
      // long-press) keeps the element's touch-action: its rows still scroll the page.
      if (props.dragListener !== false) {
        style.touchAction = props.drag === true ? "none" : `pan-${props.drag === "x" ? "y" : "x"}`;
        style.userSelect = "none";
        rest.draggable = false;
      }
      const heldTargets = { x: targetOf("x"), y: targetOf("y") };
      const info = (e) => ({ point: e.point, delta: e.delta, offset: e.offset, velocity: e.velocity });
      // `released`: the finger lifted, native plays the release (JS animating the value takes it back: takeBack)
      const dragged = [ax, ay].filter((v, i) => axis.includes("xy"[i]));
      const drivenNow = () => dragged.some((mv) => { const b = binding(mv); return b && b[0].nnDriven; });
      // native stops the release where it is drawn and answers those values ({root id: value}; "" before this binary)
      const yieldNative = () => {
        if (!node.current || !node.current.nnId) return {};
        try { return JSON.parse(nnFormOp("motionDrag", node.current.nnId, JSON.stringify({ op: "yield" })) || "{}") || {}; } catch { return {}; }
      };
      const yieldAll = () => {
        for (const mv of [ax, ay]) { const b = binding(mv); if (b) { b[0].nnDriven = false; b[0].nnHeld = undefined; b[0].nnReleased = undefined; } }
        return yieldNative();
      };
      const setAxes = (e, driven, released) => {
        for (const [mv, v] of [[ax, e.vx], [ay, e.vy]]) {
          const b = binding(mv);
          if (b) {
            if (!driven && !b[0].nnDriven) continue; // a settle after JS took the value back: JS's
            if (driven && !b[0].nnDriven) b[0].nnHeld = b[0].get(); // what the elements keep showing until the settle
            b[0].nnDriven = driven;
            b[0].nnReleased = released ? yieldAll : undefined;
            if (!driven) b[0].nnHeld = undefined;
          }
          if (v !== undefined) mv.set(v);
        }
      };
      rest.onMotionDragStart = (e) => {
        setAxes(e, true);
        set("drag", true);
        const f = latest.current.onDragStart;
        if (f) f(e, info(e));
      };
      if (live) {
        rest.onMotionDrag = (e) => {
          if (!e.offset && !drivenNow()) return; // a release frame after JS took the values back
          setAxes(e, true, !e.offset); // (no offset: a release frame)
          const f = latest.current.onDrag;
          if (f && e.offset) f(e, info(e));
        };
        rest.onMotionDirectionLock = (e) => { const f = latest.current.onDirectionLock; if (f) f(e.axis); };
      }
      rest.onMotionDragEnd = (e) => {
        setAxes(e, true, true); // (moving still: its release)
        for (const mv of [ax, ay]) mv.nnLift = mv.get();
        set("drag", false);
        const f = latest.current.onDragEnd;
        if (f) f(e, info(e));
      };
      rest.onMotionDragSettle = (e) => {
        // JS took the values back: a late settle is not heard (a stopped inertia never ends), but a release done at once
        // (`instant`, right after the drag's end: Motion's inertia finished on its first frame, before onDragEnd) still
        // ends, with what onDragEnd left (a set() sticks; a moving inertia's next frame overwrites it), as in Chrome
        const driven = drivenNow();
        if (!driven && !e.instant) return;
        const kept = (mv, v) => (e.instant && mv.get() !== mv.nnLift ? mv.get() : v);
        if (driven) setAxes({ vx: kept(ax, e.vx), vy: kept(ay, e.vy) }, false);
        const f = latest.current.onDragTransitionEnd;
        if (f) f();
        if (driven) { // (dragHeld: the values the drag left, shown from this render on)
          for (const [k, mv] of [["x", ax], ["y", ay]]) if (axis.includes(k)) dragHeld.current[k] = { v: dragNum(mv.get()), t: heldTargets[k] };
          dragSeen();
        }
        // other values than native settled (onDragEnd's, onDragTransitionEnd's): its override ends with their render
        if (driven && [[ax, e.vx], [ay, e.vy]].some(([mv, v]) => v !== undefined && mv.get() !== v)) yieldNative();
      };
    }

    const el = createElement(tag, { ...rest, ref: setRef, style: Object.keys(style).length ? style : undefined, ...(layout && { $layout: layout }),
      ...(mvProp && { $mv: mvProp }), ...(dragProp && { $drag: dragProp }) });
    const context = useMemo(() => (variantNode ? { ...L, active, o: orch.current } : null),
      [variantNode, ...LABELS.map((k) => (isLabel(L[k]) ? [].concat(L[k]).join(" ") : L[k] === false)), active.inView, active.focus, active.hover, active.tap, active.drag, exiting]);
    return context ? createElement(MotionContext.Provider, { value: context }, el) : el;
  });
  c.displayName = `motion.${typeof tag === "string" ? tag : tag.displayName || tag.name || "component"}`;
  components.set(tag, c);
  return c;
}

/** `motion.div`, `motion.create(Component)`, `m.span`. */
export const motion = new Proxy(function create(tag) { return component(tag); }, {
  get: (target, key) => (key === "create" ? (tag) => component(tag) : typeof key === "string" ? component(key) : undefined),
});
export const m = motion;

// motion/react-m's named exports (`import * as m from "motion/react-m"`)
const TAGS = ["a", "article", "aside", "b", "button", "circle", "div", "em", "footer", "form", "g", "h1", "h2", "h3", "h4",
  "header", "i", "img", "input", "label", "li", "line", "main", "nav", "ol", "p", "path", "polygon", "polyline", "rect", "section",
  "span", "strong", "svg", "table", "tbody", "td", "textarea", "th", "thead", "tr", "ul"];
export const { a, article, aside, b, button, circle, div, em, footer, form, g, h1, h2, h3, h4, header, i, img, input, label, li,
  line, main, nav, ol, p, path, polygon, polyline, rect, section, span, strong, svg, table, tbody, td, textarea, th, thead, tr,
  ul } = Object.fromEntries(TAGS.map((t) => [t, component(t)]));

// ---- AnimatePresence (Motion's AnimatePresence / PresenceChild / PopChild) ----

const childKey = (child) => child.key || "";
function onlyElements(children) {
  const out = [];
  Children.forEach(children, (child) => { if (isValidElement(child)) out.push(child); });
  return out;
}

/** popLayout: a leaving child is taken out of the layout at its last place (absolute; its parent should be positioned). */
class PopChild extends Component {
  constructor(props) { super(props); this.state = { pop: null }; this.el = null; }
  getSnapshotBeforeUpdate(prev) {
    const el = this.el;
    if (!el || !prev.isPresent || this.props.isPresent) return null;
    const parent = el.offsetParent, width = el.offsetWidth || 0, height = el.offsetHeight || 0, left = el.offsetLeft || 0, top = el.offsetTop || 0;
    return { position: "absolute", width, height,
      ...(this.props.anchorX === "right" ? { right: ((parent && parent.offsetWidth) || 0) - width - left } : { left }),
      ...(this.props.anchorY === "bottom" ? { bottom: ((parent && parent.offsetHeight) || 0) - height - top } : { top }) };
  }
  componentDidUpdate(prev, state, pop) {
    if (pop) this.setState({ pop });
    else if (this.props.isPresent && this.state.pop) this.setState({ pop: null });
  }
  render() {
    const child = this.props.children, own = child.props.ref;
    const ref = (node) => {
      this.el = node;
      if (typeof own === "function") own(node); else if (own) own.current = node;
    };
    const pop = !this.props.isPresent && this.state.pop;
    return cloneElement(child, { ref, ...(pop ? { style: { ...child.props.style, ...pop } } : null) });
  }
}

function PresenceChild({ children, isPresent, initial, custom, onExitComplete, mode, anchorX, anchorY }) {
  const exits = useMemo(() => new Map(), []); // its motion components (and usePresence users): exit ended
  const id = useId();
  const latest = useRef({ isPresent, onExitComplete });
  useLayoutEffect(() => { latest.current = { isPresent, onExitComplete }; });
  const context = useMemo(() => ({ id, initial, isPresent, custom,
    onExitComplete: (childId) => {
      exits.set(childId, true);
      for (const ended of exits.values()) if (!ended) return;
      if (onExitComplete) onExitComplete();
    },
    register: (childId) => {
      exits.set(childId, false);
      return () => { // one unmounted while its child leaves: one less to wait for
        exits.delete(childId);
        if (!latest.current.isPresent && !exits.size && latest.current.onExitComplete) latest.current.onExitComplete();
      };
    } }), [isPresent, onExitComplete]);
  useMemo(() => { exits.forEach((_, k) => exits.set(k, false)); }, [isPresent]);
  useEffect(() => { if (!isPresent && !exits.size && onExitComplete) onExitComplete(); }, [isPresent]); // nothing to wait for
  const content = mode === "popLayout" ? createElement(PopChild, { isPresent, anchorX, anchorY }, children) : children;
  return createElement(PresenceContext.Provider, { value: context }, content);
}

export function AnimatePresence({ children, custom, initial = true, onExitComplete, mode = "sync", propagate = false, anchorX = "left", anchorY = "top" }) {
  const [isParentPresent, safeToRemove] = usePresence(propagate);
  const present = useMemo(() => onlyElements(children), [children]);
  const presentKeys = propagate && !isParentPresent ? [] : present.map(childKey); // propagate: all leave with the parent
  const exitingKeys = useRef(new Set());
  const isInitialRender = useRef(true);
  const pending = useRef(present);
  const exitComplete = useMemo(() => new Map(), []);
  const [diffed, setDiffed] = useState(present);
  const [rendered, setRendered] = useState(present);
  useLayoutEffect(() => {
    isInitialRender.current = false;
    pending.current = present;
    for (const child of rendered) {
      const k = childKey(child);
      if (!presentKeys.includes(k)) { if (exitComplete.get(k) !== true) exitComplete.set(k, false); } else { exitComplete.delete(k); exitingKeys.current.delete(k); }
    }
  }, [rendered, presentKeys.length, presentKeys.join("-")]);
  if (present !== diffed) { // the children changed: the leaving ones stay at their place (alone in wait mode)
    let next = [...present];
    const exiting = [];
    rendered.forEach((child, i) => { if (!presentKeys.includes(childKey(child))) { next.splice(i, 0, child); exiting.push(child); } });
    if (mode === "wait" && exiting.length) next = exiting;
    setRendered(onlyElements(next));
    setDiffed(present);
    return null;
  }
  return createElement(Fragment, null, rendered.map((child) => {
    const k = childKey(child);
    const isPresent = propagate && !isParentPresent ? false : present === rendered || presentKeys.includes(k);
    const onExit = () => {
      if (exitingKeys.current.has(k) || !exitComplete.has(k)) return;
      exitingKeys.current.add(k);
      exitComplete.set(k, true);
      for (const ended of exitComplete.values()) if (!ended) return;
      setRendered(pending.current);
      if (propagate && safeToRemove) safeToRemove();
      if (onExitComplete) onExitComplete();
    };
    return createElement(PresenceChild, { key: k, isPresent, initial: !isInitialRender.current || initial ? undefined : false,
      custom, mode, anchorX, anchorY, onExitComplete: isPresent ? undefined : onExit }, child);
  }));
}

/** [isPresent, safeToRemove]: a component under AnimatePresence that runs its own exit calls safeToRemove when done. */
export function usePresence(subscribe = true) {
  const context = useContext(PresenceContext);
  const id = useId();
  useEffect(() => { if (context && subscribe) return context.register(id); }, [subscribe]);
  const safeToRemove = useCallback(() => { if (subscribe && context && context.onExitComplete) context.onExitComplete(id); }, [context, subscribe]);
  if (!context) return [true, null];
  return !context.isPresent && context.onExitComplete ? [false, safeToRemove] : [true];
}
export function useIsPresent() { const c = useContext(PresenceContext); return c ? c.isPresent : true; }
export function usePresenceData() { const c = useContext(PresenceContext); return c ? c.custom : undefined; }

/** MotionConfig's `transition`: the default of the motion components under it. */
export function MotionConfig({ children, transition, reducedMotion }) {
  const parent = useContext(ConfigContext);
  const value = useMemo(() => (transition || reducedMotion ? { ...parent, ...(transition && { transition }), ...(reducedMotion && { reducedMotion }) } : parent),
    [parent, transition, reducedMotion]);
  return createElement(ConfigContext.Provider, { value }, children);
}
const passthrough = ({ children }) => createElement(Fragment, null, children);
export const LazyMotion = passthrough;
export const domAnimation = {};
export const domMax = {};
export const domMin = {};

/** A motion value without a frame loop: get/set/on as Motion's, updates delivered at once. `new MotionValue(v)` and
 *  `instanceof MotionValue` as Motion's class. */
export function MotionValue(initial) { return motionValue(initial); }
export function motionValue(initial) {
  let value = initial;
  const listeners = new Set();
  return Object.assign(Object.create(MotionValue.prototype), {
    nnListeners: listeners, // (drag: whether JS follows the value, `followed`)
    get: () => value,
    set(v) { value = v; listeners.forEach((l) => l(v)); },
    jump(v) { takeBack(this); this.set(v); },
    on(event, l) {
      if (event !== "change") return () => {};
      listeners.add(l);
      if (!l.nnInternal && !l.nnFor) { // JS follows the value now: a drag moving it (or its root) tells native (`live`)
        let r = this;
        while (r.nnMap || r.nnSpring) r = (r.nnMap || r.nnSpring).src;
        if (r.nnWatch) r.nnWatch.forEach((f) => f());
      }
      return () => listeners.delete(l);
    },
    onChange(l) { return this.on("change", l); },
    getVelocity: () => 0,
    stop() {},
    destroy() { listeners.clear(); },
  });
}
export function useMotionValue(initial) { return useMemo(() => motionValue(initial), []); }
/** Motion's interpolate() at `v`: piecewise between the stops (descending stops reversed), each segment's progress
 *  through its easing (`ease`: one, or one per segment), clamped to the first and last stop unless `clamp` is false
 *  (Magic UI's Dock: a distance of Infinity, no pointer, is the last stop's 40, not 60); non-numbers switch halfway. */
export function interpolate(a, b, v, { clamp: clamped = true, ease } = {}) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length < 2) return Array.isArray(b) ? b[0] : v;
  if (a.length === 2 && b[0] === b[1]) return b[1];
  if (a[0] > a[a.length - 1]) { a = [...a].reverse(); b = [...b].reverse(); } // (not `ease`: as Motion's)
  if (clamped) v = Math.min(Math.max(v, a[0]), a[a.length - 1]);
  if (a[0] === a[1] && v < a[0]) return b[0];
  let i = 0;
  if (a.length > 2) for (; i < a.length - 2; i++) if (v < a[i + 1]) break;
  let t = a[i + 1] === a[i] ? 1 : (v - a[i]) / (a[i + 1] - a[i]);
  const e = Array.isArray(ease) ? ease[i] : ease;
  if (typeof e === "function") t = e(t);
  return typeof b[i] === "number" && typeof b[i + 1] === "number" ? b[i] + (b[i + 1] - b[i]) * t : mixString(b[i], b[i + 1], t);
}
const NUMBER = /-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;
/** Motion's mixComplex for strings without colours or variables: the numbers of `a` and `b` mixed into `b`'s template
 *  (so `"0px"` → `"50%"` is `"25%"` half way: `b`'s unit, no calc), `b` once past 0 when `a` has fewer numbers; colours
 *  and the rest as before (the nearer stop). */
function mixString(a, b, t) {
  if (typeof a !== "string" || typeof b !== "string" || /#|\(|var\(/.test(a + b)) return t < 0.5 ? a : b;
  const na = a.match(NUMBER) || [], nb = b.match(NUMBER) || [];
  if (na.length < nb.length) return t > 0 ? b : a;
  let j = 0;
  return b.replace(NUMBER, (m) => { const x = +na[j++]; return String(x + (+m - x) * t); });
}
const UNIT_STOP = /^\s*(-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)(px|%|vw|vh|deg|turn)\s*$/i;
/** useTransform's output stops as numbers native maps: numbers as they are; strings that are one number with a unit,
 *  the unit of every stop after the first the same (Motion mixes each segment into its end stop's template: the first
 *  stop's unit is never shown), as [numbers, unit] (turn as deg); else null (JS's: mixed units, numbers with strings). */
function unitStops(b) {
  if (b.every((x) => typeof x === "number" && Number.isFinite(x))) return [b, undefined];
  const m = b.map((x) => (typeof x === "string" ? UNIT_STOP.exec(x) : null));
  if (m.some((x) => !x)) return null;
  const u = m[1][2].toLowerCase();
  if (m.slice(1).some((x) => x[2].toLowerCase() !== u)) return null;
  return [m.map((x) => +x[1] * (u === "turn" ? 360 : 1)), u === "turn" ? "deg" : u];
}
const EASE_SAMPLES = 32;
/** useTransform's `ease` for native: each segment's easing at 0, 1/32 … 1 (0: none); null when one is not a function. */
function sampledEases(ease, n) {
  const list = Array.isArray(ease) ? ease : Array.from({ length: n }, () => ease);
  if (list.some((e) => e != null && typeof e !== "function")) return null;
  return list.slice(0, n).map((e) => (e ? Array.from({ length: EASE_SAMPLES + 1 }, (_, j) => +e(j / EASE_SAMPLES).toFixed(5)) : 0));
}
export function useTransform(input, a, b, options) {
  const sources = isMotionValue(input) ? [input] : Array.isArray(input) && input.every(isMotionValue) ? input : [];
  const opts = options || {};
  const compute = () => {
    if (typeof input === "function" && !isMotionValue(input)) return input();
    const v = sources.length === 1 && isMotionValue(input) ? input.get() : sources.map((s) => s.get());
    return typeof a === "function" ? a(v) : interpolate(a, b, v, opts);
  };
  const out = useMemo(() => motionValue(compute()), []);
  // native computes a number map of one value itself (a drag moving it, a scroll: `nnMap`, binding); anything else is JS's
  let step = null;
  if (sources.length === 1 && isMotionValue(input) && Array.isArray(a) && Array.isArray(b) && a.length >= 2 && a.length === b.length
    && !opts.mixer && a.every((x) => typeof x === "number" && Number.isFinite(x))) {
    const e = opts.ease ? sampledEases(opts.ease, a.length - 1) : undefined;
    // (descending stops reversed as Motion's, so native sees ascending ones; the easings stay in their order)
    const desc = a[0] > a[a.length - 1];
    const ou = unitStops(desc ? [...b].reverse() : b);
    if (e !== null && ou) {
      const i = desc ? [...a].reverse() : a, [o, u] = ou;
      step = opts.clamp === false || e || u ? [i, o, { ...(opts.clamp === false && { c: 0 }), ...(e && { e }), ...(u && { u }) }] : [i, o];
    }
  }
  if (step) { out.nnMap = { src: input, step }; out.nnDerived = false; } else { out.nnMap = null; out.nnDerived = true; }
  const next = compute();
  if (next !== out.get()) out.set(next); // (unchanged: no listener runs during this render)
  useEffect(() => {
    const offs = sources.map((s) => { const l = () => out.set(compute()); if (step) l.nnFor = out; return s.on("change", l); });
    return () => offs.forEach((off) => off());
  }, sources);
  return out;
}
/** Motion's spring options as physics: stiffness, damping, mass (`duration` + `bounce`, `visualDuration`: Motion's
 *  conversions). useSpring hands its options to the spring generator as they are: `duration` in ms (a transition's
 *  seconds are converted before it), `visualDuration` in s. */
function springPhysics(t) {
  if (t.stiffness != null || t.damping != null || t.mass != null || (t.visualDuration == null && t.duration == null && t.bounce == null))
    return { stiffness: t.stiffness ?? 100, damping: t.damping ?? 10, mass: t.mass ?? 1 };
  if (t.visualDuration != null) {
    const root2 = (2 * Math.PI) / (t.visualDuration * 1.2);
    return { stiffness: root2 * root2, damping: 2 * Math.min(1, Math.max(0.05, 1 - (t.bounce || 0))) * root2, mass: 1 };
  }
  return { ...findSpring(t.duration != null ? t.duration / 1000 : 0.8, t.bounce ?? 0.3), mass: 1 };
}
/** useSpring(value, options): JS follows the source at once; native plays the spring (Motion's followValue: restarted
 *  from where it is, with its velocity, at each change) when the source follows a scroll (`nnSpring`: binding). */
export function useSpring(v, options = {}) {
  const own = useMotionValue(isMotionValue(v) ? v.get() : v);
  if (isMotionValue(v)) {
    const s = springPhysics(options);
    own.nnSpring = { src: v, p: [s.stiffness, s.damping, s.mass, options.restDelta ?? 0.001, options.restSpeed ?? 0.01] };
  } else own.nnDerived = true;
  useEffect(() => {
    if (!isMotionValue(v)) return undefined;
    const l = (x) => own.set(x);
    l.nnFor = own;
    return v.on("change", l);
  }, [v]);
  if (!isMotionValue(v) && own.get() !== v) own.set(v);
  return own;
}
// the system's setting (Motion plays its animations whatever it is unless MotionConfig asks otherwise)
// (the shim's own MotionConfig reducedMotion="user" reads call the plain function: they sit behind conditions, a hook
// there would change the hooks' order)
const reducedMotionSnapshot = () => !!(globalThis.matchMedia && globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches);
function subscribeReducedMotion(cb) {
  const mql = globalThis.matchMedia && globalThis.matchMedia("(prefers-reduced-motion: reduce)");
  if (!mql) return () => {};
  if (mql.addEventListener) { mql.addEventListener("change", cb); return () => mql.removeEventListener("change", cb); }
  if (mql.addListener) { mql.addListener(cb); return () => mql.removeListener(cb); }
  return () => {};
}
export const useReducedMotion = () => useSyncExternalStore(subscribeReducedMotion, reducedMotionSnapshot, () => false);
export const useReducedMotionConfig = useReducedMotion;

// ---- Motion's other documented hooks and utilities (an import of a name this file
// does not export makes its module use the real Motion, in a web island: islands.ts packageShims) ----
export { isMotionValue, LayoutGroupContext, MotionContext, ConfigContext as MotionConfigContext };
export const MotionGlobalConfig = { skipAnimations: false, useManualTiming: false, instantAnimations: false };
export const AnimateSharedLayout = passthrough; // deprecated in Motion: LayoutGroup
/** useMotionValueEvent(value, "change" | …, callback): the listener for the component's lifetime. */
export function useMotionValueEvent(value, event, callback) {
  useEffect(() => value.on(event, callback), [value, event, callback]);
}
/** useMotionTemplate`translateX(${x}px)`: a motion value of the template, following its motion values. */
export function useMotionTemplate(fragments, ...values) {
  const build = () => fragments.reduce((s, f, i) => s + f + (i < values.length ? (isMotionValue(values[i]) ? values[i].get() : values[i]) : ""), "");
  return useTransform(values.filter(isMotionValue), () => build());
}
/** useVelocity(value): its velocity in units per second, 0 once it has not changed for a frame (Motion's 30 ms). */
export function useVelocity(value) {
  const velocity = useMotionValue(0);
  velocity.nnDerived = true;
  useEffect(() => {
    let last = value.get(), at = performance.now(), idle = 0;
    const off = value.on("change", (v) => {
      const now = performance.now();
      if (typeof v === "number" && now > at) velocity.set(((v - last) / (now - at)) * 1000);
      last = v; at = now;
      clearTimeout(idle);
      idle = setTimeout(() => velocity.set(0), 30);
    });
    return () => { off(); clearTimeout(idle); };
  }, [value]);
  return velocity;
}
/** useAnimationFrame((time, delta) => …): every frame while mounted, `time` since the first one (ms). */
export function useAnimationFrame(callback) {
  const ref = useRef(callback);
  ref.current = callback;
  useEffect(() => {
    let id = 0, start, last;
    const tick = (t) => { if (start === undefined) start = last = t; ref.current(t - start, t - last); last = t; id = requestAnimationFrame(tick); };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, []);
}
/** useTime(): a motion value of the ms since mount, updated every frame. */
export function useTime() {
  const time = useMotionValue(0);
  time.nnDerived = true;
  useAnimationFrame((t) => time.set(t));
  return time;
}
export function useWillChange() { return useMemo(() => motionValue("auto"), []); }
/** useDomEvent(ref, "wheel", handler, options): a listener on the ref's element. */
export function useDomEvent(ref, event, handler, options) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !handler) return undefined;
    el.addEventListener(event, handler, options);
    return () => el.removeEventListener(event, handler, options);
  }, [ref, event, handler, options]);
}
export const useViewportScroll = () => useScroll();
export const useElementScroll = (ref) => useScroll({ container: ref });
// Motion's frame loop (frame.read / update / render …, cancelFrame, frameData) on requestAnimationFrame: one pass per
// frame, steps in Motion's order, `keepAlive` jobs again every frame
const STEPS = ["setup", "read", "resolveKeyframes", "preUpdate", "update", "preRender", "render", "postRender"];
export const frameData = { delta: 0, timestamp: 0, isProcessing: false };
let frameJobs = new Map(), frameRequest = 0;
function runFrame(t) {
  frameRequest = 0;
  frameData.delta = frameData.timestamp ? t - frameData.timestamp : 1000 / 60;
  frameData.timestamp = t;
  frameData.isProcessing = true;
  const jobs = frameJobs;
  frameJobs = new Map();
  for (const step of STEPS) for (const [fn, job] of jobs) if (job.step === step) { if (job.keepAlive) schedule(fn, step, true); fn(frameData); }
  frameData.isProcessing = false;
}
function schedule(fn, step, keepAlive) {
  frameJobs.set(fn, { step, keepAlive });
  if (!frameRequest) frameRequest = requestAnimationFrame(runFrame);
  return fn;
}
export const frame = Object.fromEntries(STEPS.map((step) => [step, (fn, keepAlive = false) => schedule(fn, step, keepAlive)]));
export const cancelFrame = (fn) => { frameJobs.delete(fn); };
export const sync = frame, cancelSync = Object.fromEntries(STEPS.map((step) => [step, cancelFrame]));
// value utilities (motion-utils / motion-dom)
export const noop = (v) => v;
export const clamp = (min, max, v) => (v > max ? max : v < min ? min : v);
export const progress = (from, to, value) => (to - from === 0 ? 1 : (value - from) / (to - from));
// Motion supports both mix(a, b)(progress) and the numeric mix(a, b, progress).
function mixValues(from, to, p) {
  if (typeof from === "number" && typeof to === "number") {
    return typeof p === "number" ? from + (to - from) * p : (t) => from + (to - from) * t;
  }
  return (t) => mixString(from, to, t);
}
export { mixValues as mix };
export const wrap = (min, max, v) => { const r = max - min; return ((((v - min) % r) + r) % r) + min; };
export const pipe = (...fns) => (v) => fns.reduce((a, f) => f(a), v);
export const distance = (a, b) => Math.abs(a - b);
export const distance2D = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
/** transform(value?, inputRange, outputRange, options?) uses the same range options as useTransform. */
export function transform(...args) {
  const now = !Array.isArray(args[0]);
  const [input, output, options] = now ? args.slice(1) : args;
  const f = (v) => interpolate(input, output, v, options);
  return now ? f(args[0]) : f;
}
export const steps = (n, direction = "end") => (p) => {
  const q = direction === "end" ? Math.min(p, 0.999) : Math.max(p, 0.001);
  return clamp(0, 1, (direction === "end" ? Math.floor(q * n) : Math.ceil(q * n)) / n);
};
/** delay(callback, seconds): a timer; returns its cancel. */
export function delay(callback, seconds) {
  const start = performance.now();
  const id = setTimeout(() => callback(performance.now() - start), seconds * 1000);
  return () => clearTimeout(id);
}
/** useDragControls(): start(event, { snapToCursor }) begins the drag of the components given these controls
 *  (`dragControls`) with the touch that is down (native's: DOM/NNDrag), stop() ends it as a lift, cancel() without
 *  the release animation. */
export function useDragControls() {
  return useMemo(() => {
    const subs = new Set(), call = (op, o) => subs.forEach((f) => f(op, o));
    return { subscribe: (f) => { subs.add(f); return () => subs.delete(f); },
      start: (event, o) => call("start", o), stop: () => call("stop"), cancel: () => call("cancel") };
  }, []);
}
// useScroll(): the page's scroll (web/window.js) or a `container` ref's as motion values, set at mount and on each scroll
// event (one per frame at most) and resize, as Motion's scroll info: scrollX / scrollY the offsets, the progress values
// offset / range (1 when nothing scrolls); on `axis` (Motion's "y") with `target` or `offset`, the progress through
// `offset`'s points (Motion's resolveOffsets: each a target edge minus a container edge; start / center / end, 0–1, px,
// %, vw, vh; the target's offsetTop chain inside the container, its client size), clamped to 0–1. Once the refs are
// attached, each value carries its source (`nnScroll`: container id, 0 the page; axis; progress; target id; the points
// as [fraction, px] edge pairs), and an element whose style reads it (or a number map / spring of it) is drawn by
// native from the scroller's offset on the UI thread (DOM/NNMotionScroll, dom/NNMotionScroll.kt): no re-render per
// scroll; listeners (useMotionValueEvent) still hear every change in JS.
const EDGE = { start: 0, center: 0.5, end: 1 };
/** Motion's resolveEdge as [fraction of the length, px]. */
function edgeOf(e) {
  if (typeof e === "number") return [e, 0];
  const t = String(e).trim();
  if (Object.prototype.hasOwnProperty.call(EDGE, t)) return [EDGE[t], 0];
  const n = parseFloat(t) || 0, g = globalThis;
  if (t.endsWith("px")) return [0, n];
  if (t.endsWith("%")) return [n / 100, 0];
  if (t.endsWith("vw")) return [0, (n / 100) * (g.innerWidth || 0)];
  if (t.endsWith("vh")) return [0, (n / 100) * (g.innerHeight || 0)];
  return [n, 0];
}
/** Motion's resolveOffset: one point as [target edge, container edge]. */
function pointOf(o) {
  let d = Array.isArray(o) ? o : [0, 0];
  if (typeof o === "number") d = [o, o];
  else if (typeof o === "string") { const t = o.trim(); d = t.includes(" ") ? t.split(" ") : [t, Object.prototype.hasOwnProperty.call(EDGE, t) ? t : "0"]; }
  return [edgeOf(d[0]), edgeOf(d[1])];
}
const ALL_POINTS = [[[0, 0], [0, 0]], [[1, 0], [1, 0]]]; // Motion's ScrollOffset.All
/** The progress at scroll offset `at` (Motion's: the points' scroll offsets → evenly spaced progress, unclamped, then
 *  clamped to 0–1); `inset`: the target's offset in the container's content, `target` / `port` the lengths. */
function scrollProgress(points, at, inset, target, port) {
  const stops = points.map(([t, c]) => inset + t[0] * target + t[1] - (c[0] * port + c[1]));
  const p = interpolate(stops, stops.map((_, i) => i / (stops.length - 1)), at, { clamp: false });
  return Math.min(1, Math.max(0, p));
}
export function useScroll({ container, target, offset, axis: main = "y" } = {}) {
  const v = useMemo(() => {
    const o = { scrollX: motionValue(0), scrollY: motionValue(0), scrollXProgress: motionValue(0), scrollYProgress: motionValue(0) };
    for (const k in o) o[k].nnPending = true; // (native draws from it once its refs are known)
    // Lengths are measured in JS, independent of the native scroll animation sources.
    return { ...o, scrollXLength: motionValue(0), scrollYLength: motionValue(0) };
  }, []);
  const key = JSON.stringify(offset);
  useEffect(() => {
    const g = globalThis, el = container ? container.current : null, tg = target ? target.current : null;
    if ((container && !el) || (target && !tg)) return undefined;
    const points = offset ? offset.map(pointOf) : ALL_POINTS;
    const c = el ? el.nnId : 0, t = tg ? tg.nnId : undefined, known = c !== undefined && (!tg || t !== undefined);
    for (const a of ["x", "y"]) {
      const A = a.toUpperCase(), uses = a === main && (offset || tg);
      v["scroll" + A].nnScroll = { c, a };
      v["scroll" + A + "Progress"].nnScroll = { c, a, p: 1, ...(uses && tg && { t }), o: uses ? points : ALL_POINTS };
      v["scroll" + A].nnPending = v["scroll" + A + "Progress"].nnPending = !known;
    }
    const update = () => {
      const page = el ? null : pageScroll();
      const at = { x: el ? el.scrollLeft : page.x, y: el ? el.scrollTop : page.y };
      const port = { x: el ? el.clientWidth : g.innerWidth, y: el ? el.clientHeight : g.innerHeight };
      const range = { x: el ? el.scrollWidth - port.x : page.maxX, y: el ? el.scrollHeight - port.y : page.maxY };
      // the target's offset in the container's content: Motion's offsetTop chain (layout, untransformed)
      const inset = { x: 0, y: 0 };
      for (let n = tg; n && n !== el; n = n.offsetParent) { inset.x += n.offsetLeft || 0; inset.y += n.offsetTop || 0; }
      for (const a of ["x", "y"]) {
        const A = a.toUpperCase(), uses = a === main && (offset || tg);
        v["scroll" + A].set(at[a]);
        v["scroll" + A + "Length"].set(range[a]);
        const size = a === "x" ? "clientWidth" : "clientHeight";
        v["scroll" + A + "Progress"].set(uses && tg ? scrollProgress(points, at[a], inset[a], tg[size] || 0, port[a])
          : scrollProgress(uses ? points : ALL_POINTS, at[a], 0, range[a] + port[a], port[a]));
      }
    };
    // first once every effect of this commit ran: the values' dependents (a useTransform declared after this hook, an
    // element) listen by then, and render again with the sources
    let live = true;
    Promise.resolve().then(() => { if (live) update(); });
    const source = el || g;
    source.addEventListener("scroll", update, { passive: true });
    g.addEventListener("resize", update);
    const observer = el && new ResizeObserver(update);
    observer?.observe(el);
    return () => { live = false; observer?.disconnect(); source.removeEventListener("scroll", update); g.removeEventListener("resize", update); };
  }, [container, target, key, main]);
  return v;
}
export function useCycle(...items) {
  const [index, setIndex] = useState(0);
  const len = items.length;
  return [items[index], (next) => setIndex((i) => (typeof next === "number" ? next : len > 0 ? (i + 1) % len : 0))];
}

// ---- imperative animations (Motion's animate / useAnimate / stagger / animation controls) ----
// An element's animation writes its inline style: `transition` first, then the values, so native plays it (as the
// components' CSS transitions); keyframes beyond two and sequences are segments, each written when it starts (the
// first with a CSS delay, later ones by a timer). Explicit start values are written first and the targets a frame
// later. Motion values and numbers animate in JS, one step per frame (their readers re-render).

/** Motion's stagger(): a delay (s) for index `i` of `total`. */
export function stagger(duration = 0.1, { startDelay = 0, from = 0, ease } = {}) {
  return (i, total) => {
    const origin = typeof from === "number" ? from : from === "first" ? 0 : from === "last" ? total - 1 : (total - 1) / 2;
    let delay = duration * Math.abs(origin - i);
    if (ease) { const max = total * duration; delay = easeFn(ease)(delay / max) * max; }
    return startDelay + delay;
  };
}

function resolveElements(subject, scope) {
  if (subject == null) return [];
  if (typeof subject === "string") {
    const root = scope && scope.current ? scope.current : globalThis.document;
    return root && root.querySelectorAll ? Array.from(root.querySelectorAll(subject)) : [];
  }
  if (Array.isArray(subject)) return subject.filter((x) => x != null);
  if (typeof subject.length === "number" && typeof subject.item === "function") return Array.from(subject); // a NodeList
  return [subject];
}

const now = () => (globalThis.performance ? globalThis.performance.now() : Date.now());
const afterFrame = (fn) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => requestAnimationFrame(fn)) : fn());
const NO_PX = new Set(["opacity", "zIndex", "fillOpacity", "strokeOpacity", "flexGrow", "flexShrink", "fontWeight", "lineHeight", "order"]);
const cssv = (k, v) => (v == null ? "" : typeof v === "number" && v !== 0 && !NO_PX.has(k) ? v + "px" : String(v));
const num = (v) => (typeof v === "number" ? v : typeof v === "string" && /^-?[\d.]+(px|%|deg|em|rem|vh|vw)?$/.test(v.trim()) ? parseFloat(v) : NaN);
/** a value between `a` and `b` at eased progress `f` (numbers and same-unit lengths; others switch at the end) */
function mix(a, b, f, p) {
  const x = num(a), y = num(b);
  if (Number.isNaN(x) || Number.isNaN(y)) return p < 1 ? a : b;
  const v = x + (y - x) * f;
  return typeof b === "number" ? v : v + String(b).trim().replace(/^-?[\d.]+/, "");
}
const identity = (k) => (TRANSFORMS[k] ? (k.startsWith("scale") ? 1 : 0) : k === "opacity" ? 1 : undefined);

// the element of a motion component → the values it shows (an imperative animation of its transform keeps the others)
const motionVals = new WeakMap();
const elStates = new WeakMap();
function elState(el) {
  let st = elStates.get(el);
  if (!st) {
    elStates.set(el, (st = { vals: { ...motionVals.get(el) }, tkeys: new Set(), run: new Map(), prev: el.style ? el.style.transition || "" : "", tracks: null, gen: 0 }));
    for (const k in st.vals) if (TRANSFORMS[k]) st.tkeys.add(k);
  }
  return st;
}
/** Writes `set` ({key: value}; undefined: the stylesheet's) to the element, `timing[key]` ({duration, easing, delay})
 *  its transition; keys without one change at once. One CSS transform: the first transform key's timing. */
function writeStyle(el, st, set, timing) {
  const style = el.style;
  if (!style) return;
  const t = now();
  for (const [prop, r] of st.run) if (r.end <= t) st.run.delete(prop);
  let transform = false, tf = null;
  for (const k in set) {
    const tm = timing && timing[k];
    if (TRANSFORMS[k]) { transform = true; st.tkeys.add(k); tf = tf || tm; } else if (tm && ANIMATED.has(k)) st.run.set(kebab(k), { str: `${kebab(k)} ${tm.duration}s ${tm.easing} ${tm.delay}s`, end: t + (tm.duration + tm.delay) * 1000 });
    else st.run.delete(kebab(k));
    st.vals[k] = set[k];
  }
  if (transform) tf ? st.run.set("transform", { str: `transform ${tf.duration}s ${tf.easing} ${tf.delay}s`, end: t + (tf.duration + tf.delay) * 1000 }) : st.run.delete("transform");
  style.transition = [...st.run.values()].map((r) => r.str).join(", ") || st.prev;
  for (const k in set) if (!TRANSFORMS[k]) style[k] = cssv(k, set[k]);
  if (transform) style.transform = css(st.vals, st.tkeys).transform || "none";
}

/** Segments of one value from its keyframes: `at`, `dur` (s), `from` (an explicit start, else null), `to`, its easing. */
function segments(out, k, at, dur, kf, t, single) {
  if (kf.length <= 2) { out.push({ k, at, dur, from: kf.length > 1 ? kf[0] : null, s0: kf.length > 1 ? kf[0] : null, to: kf[kf.length - 1], ...single }); return; }
  const n = kf.length - 1, times = t.times && t.times.length === kf.length ? t.times : kf.map((_, i) => i / n);
  const eases = Array.isArray(t.ease) && typeof t.ease[0] !== "number" ? t.ease : null;
  for (let j = 0; j < n; j++) {
    const e = eases ? eases[Math.min(j, eases.length - 1)] : t.ease;
    out.push({ k, at: at + times[j] * dur, dur: (times[j + 1] - times[j]) * dur, from: j === 0 ? kf[0] : null, s0: kf[j], to: kf[j + 1], easing: easeCss(e), fn: easeFn(e) });
  }
}

/** A part of an animation: its `done` promise, `end` (s), stop / cancel / complete. */
function elementPart(el, segs) {
  const st = elState(el), t0 = now(), before = { ...st.vals }, timers = new Set();
  const end = Math.max(0, ...segs.map((x) => x.at + x.dur));
  let finish;
  const done = new Promise((r) => (finish = r));
  segs.sort((a, b) => a.at - b.at);
  const first = {};
  for (const x of segs) if (!(x.k in first)) first[x.k] = x;
  const later = (ms, fn) => { const id = setTimeout(() => { timers.delete(id); fn(); }, Math.max(0, ms)); timers.add(id); };
  const go = (list, initial = false) => {
    const jump = {};
    for (const x of list) if (x.from != null) jump[x.k] = x.from;
    const defer = Object.keys(jump).length > 0;
    const apply = () => {
      // Synchronous transitions start at the style write. Only a frame or timer consumes a scheduled delay.
      const set = {}, timing = {}, t = now(), e = initial && !defer ? 0 : (t - t0) / 1000;
      for (const x of list) {
        if (x.s0 == null) x.s0 = st.vals[x.k] ?? identity(x.k);
        const delay = Math.max(0, x.at - e);
        x.start = t + delay * 1000;
        set[x.k] = x.to;
        if (x.dur > 0) timing[x.k] = { duration: +x.dur.toFixed(3), easing: x.easing, delay: +delay.toFixed(3) };
      }
      writeStyle(el, st, set, timing);
    };
    if (defer) { writeStyle(el, st, jump, null); afterFrame(apply); } else apply();
  };
  // a value native interpolates starts with a CSS delay; the rest (and later segments) when they start
  const now0 = [], groups = new Map();
  for (const x of segs) {
    if (x === first[x.k] && (animates(x.k) || x.at <= 0)) now0.push(x);
    else { const at = Math.round(x.at * 1000); groups.set(at, [...(groups.get(at) || []), x]); }
  }
  if (now0.length) go(now0, true);
  for (const [at, list] of groups) later(at, () => go(list));
  const restore = () => { if (![...st.run.values()].some((r) => r.end > now()) && el.style) el.style.transition = st.prev; };
  later(end * 1000, () => { restore(); finish(); });
  const halt = (vals) => { timers.forEach(clearTimeout); timers.clear(); writeStyle(el, st, vals, null); restore(); finish(); };
  return { done, end,
    stop() { // each running value where it is now
      const t = now(), vals = {};
      for (const x of segs) if (x.start != null && t >= x.start) {
        const p = x.dur > 0 ? Math.min(1, (t - x.start) / (x.dur * 1000)) : 1;
        vals[x.k] = mix(x.s0, x.to, x.fn(p), p);
      }
      halt(vals);
    },
    cancel() { const vals = {}; for (const k in first) vals[k] = before[k]; halt(vals); },
    complete() { const vals = {}; for (const x of segs) vals[x.k] = x.to; halt(vals); } };
}

// motion values and numbers: one step per frame for every running one
const ticking = new Set();
let tickFrame = 0;
function tick() {
  tickFrame = 0;
  const t = now();
  for (const a of [...ticking]) a(t);
  if (ticking.size) tickFrame = requestAnimationFrame(tick);
}
function valuePart(mv, segs, onUpdate, track) {
  takeBack(mv);
  const t0 = now(), end = track ? trackEnd(track) : Math.max(0, ...segs.map((x) => x.at + x.dur));
  segs.sort((a, b) => a.at - b.at);
  let finish;
  const done = new Promise((r) => (finish = r));
  const put = (v) => { if (v !== undefined && v !== mv.get()) { mv.set(v); if (onUpdate) onUpdate(v); } };
  const at = (e) => {
    if (track) return trackAt(track, e); // repeating: Motion's iterations, stepped per frame like the rest
    let v;
    for (const x of segs) {
      if (e < x.at) break;
      if (x.s0 == null) x.s0 = x.from ?? mv.get();
      const p = x.dur > 0 ? Math.min(1, (e - x.at) / x.dur) : 1;
      v = mix(x.s0, x.to, x.fn(p), p);
    }
    return v;
  };
  const halt = (v) => { ticking.delete(step); put(v); finish(); };
  const step = (t) => { const e = (t - t0) / 1000; put(at(e)); if (e >= end) halt(); };
  if (typeof requestAnimationFrame !== "function") { put(track ? trackFinal(track) : at(end)); finish(); } // no frames (server rendering): its end
  else { ticking.add(step); if (!tickFrame) tickFrame = requestAnimationFrame(tick); }
  return { done, end, stop: () => halt(), cancel: () => halt(segs.length ? segs[0].s0 ?? segs[0].from : undefined), complete: () => halt(at(end)) };
}

/** One value's segments from `animate`'s keyframes and transition (Motion's defaults, as the components'). */
function valueSegments(k, raw, t, current, reduce) {
  const kf = [].concat(raw), out = [];
  const a = num(kf.length > 1 && kf[0] != null ? kf[0] : current ?? identity(k)), b = num(kf[kf.length - 1]);
  const tm = reduce && POSITIONAL.has(k) ? { duration: 0, easing: "linear", delay: 0, fn: () => 1 }
    : valueTiming(k, raw, t, Number.isNaN(a) || Number.isNaN(b) ? undefined : Math.abs(b - a));
  segments(out, k, tm.delay, tm.duration, kf, t[k] || t.default || t, { easing: tm.easing, fn: tm.fn });
  return out;
}

const isDOMKeyframes = (kf) => kf != null && typeof kf === "object" && !Array.isArray(kf);
function animateSubject(subject, keyframes, options, scope, reduce) {
  if (isMotionValue(subject) || typeof subject === "number" || (typeof subject === "string" && !isDOMKeyframes(keyframes))) {
    const t = (options && options.default) || options || {}, mv = isMotionValue(subject) ? subject : motionValue(subject);
    const kf = isDOMKeyframes(keyframes) ? keyframes.default || keyframes : keyframes;
    const track = t.repeat > 0 ? makeTrack("", kf, t, mv.get(), Math.abs(num(last(kf)) - num(mv.get())) || undefined, 0) : null;
    return [valuePart(mv, valueSegments("", kf, t, mv.get(), reduce), t.onUpdate, track)];
  }
  const els = resolveElements(subject, scope);
  return els.map((el, i) => {
    const t = { ...options };
    if (typeof t.delay === "function") t.delay = t.delay(i, els.length);
    const st = elState(el), keys = Object.keys(keyframes).filter((k) => k !== "transition" && k !== "transitionEnd");
    // repeating, transform keys timed differently, or an element whose values already run as CSS animations: tracks
    const T = now(), tracks = keys.filter(animates).map((k) => {
      const kt = reduce && POSITIONAL.has(k) ? { ...t, [k]: { type: false } } : t, old = st.tracks && st.tracks.get(k);
      const from = old ? presentedAt(old, T) : st.vals[k] ?? identity(k), raw = keyframes[k], kf = [].concat(raw);
      const a = num(kf.length > 1 && kf[0] != null ? kf[0] : from), b = num(kf[kf.length - 1]);
      return makeTrack(k, raw, kt, from, Number.isNaN(a) || Number.isNaN(b) ? undefined : Math.abs(b - a), T);
    });
    const tf = tracks.filter((tr) => TRANSFORMS[tr.k]);
    if (tracks.some((tr) => tr.repeat > 0) || new Set(tf.map(timingSig)).size > 1 || (st.tracks && st.tracks.size))
      return trackPart(el, st, tracks, keys.filter((k) => !animates(k)).map((k) => [k, last(keyframes[k])]), T);
    const segs = [];
    for (const k of keys) segs.push(...valueSegments(k, keyframes[k], t, st.vals[k], reduce));
    return elementPart(el, segs);
  });
}

/** An element's values as tracks played by CSS animations (repeat, per-key timing): every running track of the element
 *  (an earlier call's too) emitted again from now; `other`: values native does not interpolate, at their end at once. */
function trackPart(el, st, tracks, other, T) {
  const all = st.tracks || (st.tracks = new Map()), mine = new Set(tracks);
  for (const [k, tr] of all) if (T >= tr.start + trackEnd(tr) * 1000) all.delete(k);
  for (const tr of tracks) all.set(tr.k, tr);
  for (const tr of tracks) if (TRANSFORMS[tr.k]) st.tkeys.add(tr.k);
  const end = Math.max(0, ...tracks.map(trackEnd));
  let finish, timer = 0, over = false;
  const done = new Promise((r) => (finish = r));
  const show = (vals) => { // the running tracks' animations over these values (their ends), else none
    const style = el.style;
    st.gen = (st.gen || 0) + 1;
    const out = all.size ? emitTracks(all, { ...st.vals, ...vals }, st.tkeys, now(), st.gen) : null;
    if (style) { style["$keyframes"] = out ? out.keyframes : ""; style.animation = out ? out.animation : ""; style[EPOCH] = out ? out.epoch : ""; }
    writeStyle(el, st, vals, null);
  };
  const finals = Object.fromEntries([...tracks.map((tr) => [tr.k, trackFinal(tr)]), ...other]);
  show(finals);
  const halt = (vals) => {
    if (over) return;
    over = true; clearTimeout(timer);
    for (const tr of tracks) if (all.get(tr.k) === tr) all.delete(tr.k);
    show(vals); finish();
  };
  if (Number.isFinite(end)) timer = setTimeout(() => {
    over = true;
    for (const tr of tracks) if (all.get(tr.k) === tr) all.delete(tr.k);
    // the last one ended: no animation left over the values (a later transition shows), they are at their ends already
    if (!all.size && el.style) { el.style["$keyframes"] = ""; el.style.animation = ""; el.style[EPOCH] = ""; }
    finish();
  }, end * 1000);
  return { done, end,
    stop() { const t = now(); halt(Object.fromEntries(tracks.filter((tr) => mine.has(all.get(tr.k))).map((tr) => [tr.k, presentedAt(tr, t)]))); },
    cancel() { halt(Object.fromEntries(tracks.map((tr) => [tr.k, tr.kf[0]]))); },
    complete() { halt(finals); } };
}

/** Motion's sequences: `[subject, keyframes, {at, duration, delay…}]` segments one after the other (`at`: a time, "+0.2",
 *  "-0.2", "<", "<0.2" or a label), each value 0.3 s easeOut unless its transition says otherwise. */
function animateSequence(seq, { defaultTransition = {}, ...seqT } = {}, scope, reduce) {
  const labels = new Map(), tracks = new Map();
  let prev = 0, cur = 0;
  const next = (at) => (typeof at === "number" ? at : at.startsWith("+") || at.startsWith("-") ? Math.max(0, cur + parseFloat(at))
    : at === "<" ? prev : at.startsWith("<") ? Math.max(0, prev + parseFloat(at.slice(1))) : labels.get(at) ?? cur);
  for (const segment of seq) {
    if (typeof segment === "string") { labels.set(segment, cur); continue; }
    if (!Array.isArray(segment)) { labels.set(segment.name, next(segment.at)); continue; }
    const [subject, kfs, t = {}] = segment;
    if (t.at !== undefined) cur = next(t.at);
    let max = 0;
    const mv = isMotionValue(subject), subjects = mv ? [subject] : resolveElements(subject, scope);
    subjects.forEach((x, i) => {
      for (const [k, v, vt] of mv ? [["", kfs, t]] : Object.keys(kfs).map((key) => [key, kfs[key], t[key] ? { ...t, ...t[key] } : t])) {
        const delay = typeof vt.delay === "function" ? vt.delay(i, subjects.length) : vt.delay || 0;
        const kf = [].concat(v), ease = vt.ease ?? defaultTransition.ease ?? "easeOut";
        let dur = vt.duration, single = { easing: easeCss(ease), fn: easeFn(ease) };
        if ((vt.type ?? defaultTransition.type) === "spring" && kf.length <= 2) {
          const d = kf.length === 2 ? Math.abs(num(kf[1]) - num(kf[0])) : NaN;
          const sp = valueTiming(k, v, { ...defaultTransition, ...vt, type: "spring", delay: 0, ...(dur !== undefined ? { duration: dur } : null) }, Number.isNaN(d) ? 100 : d);
          dur = sp.duration; single = { easing: sp.easing, fn: sp.fn };
        }
        dur = reduce && POSITIONAL.has(k) ? 0 : dur ?? (defaultTransition.duration || 0.3);
        if (!tracks.has(x)) tracks.set(x, []);
        segments(tracks.get(x), k, cur + delay, dur, kf, { ...vt, ease }, single);
        max = Math.max(max, delay + dur);
      }
    });
    prev = cur; cur += max;
  }
  // the sequence repeated (its options' repeat / repeatType / repeatDelay): each element's values as tracks over the
  // whole timeline, keyframes at their segments' times (Motion's createAnimationsFromSequence + the sequence transition)
  if (seqT.repeat > 0 && cur > 0) {
    const T = now();
    return [...tracks].map(([x, segs]) => {
      if (isMotionValue(x)) return valuePart(x, segs, seqT.onUpdate);
      const st = elState(x), byKey = new Map(), out = [];
      for (const g of segs) byKey.set(g.k, [...(byKey.get(g.k) || []), g]);
      for (const [k, list] of byKey) {
        if (!animates(k)) continue;
        list.sort((a, b) => a.at - b.at);
        const old = st.tracks && st.tracks.get(k);
        let v = list[0].from ?? (old ? presentedAt(old, T) : st.vals[k] ?? identity(k));
        const kf = [v], offsets = [0], eases = [];
        const stop = (t, val, e) => { kf.push(val); offsets.push(Math.min(1, t / cur)); eases.push(e); v = val; };
        for (const g of list) {
          if (g.at > offsets[offsets.length - 1] * cur + 1e-6) stop(g.at, v, linearEase);
          stop(g.at + g.dur, g.to, withCss(g.fn || linearEase, g.easing || "linear"));
        }
        if (offsets[offsets.length - 1] < 1) stop(cur, v, linearEase);
        out.push({ k, kf, offsets, eases, dur: cur, delay: 0, repeat: seqT.repeat, rtype: seqT.repeatType || "loop", rd: seqT.repeatDelay || 0, start: T });
      }
      return trackPart(x, st, out, [], T);
    });
  }
  return [...tracks].map(([x, segs]) => (isMotionValue(x) ? valuePart(x, segs, seqT.onUpdate) : elementPart(x, segs)));
}

/** Playback controls over parts (Motion's GroupAnimationWithThen): then / finished, time, duration, stop, cancel,
 *  complete; `speed` and setting `time` are not played. */
function group(parts) {
  const t0 = now(), duration = Math.max(0, ...parts.map((x) => x.end));
  let over = false;
  const finished = Promise.all(parts.map((x) => x.done)).then(() => { over = true; });
  return { finished, then: (a, b) => finished.then(a, b), duration, speed: 1, startTime: t0,
    get time() { return Math.min(duration, (now() - t0) / 1000); }, set time(v) {},
    get state() { return over ? "finished" : "running"; },
    stop() { parts.forEach((x) => x.stop()); }, cancel() { parts.forEach((x) => x.cancel()); }, complete() { parts.forEach((x) => x.complete()); },
    pause() { this.stop(); }, play() {} };
}

function scopedAnimate(scope, reduce) {
  return function animate(subject, keyframes, options) {
    let parts, onComplete;
    if (Array.isArray(subject) && subject.some(Array.isArray)) {
      const { onComplete: f, ...rest } = keyframes || {};
      onComplete = f; parts = animateSequence(subject, rest, scope, reduce);
    } else {
      const { onComplete: f, ...rest } = options || {};
      onComplete = f; parts = animateSubject(subject, keyframes, rest, scope, reduce);
    }
    const controls = group(parts);
    if (typeof onComplete === "function") controls.finished.then(onComplete);
    if (scope) { scope.animations.push(controls); controls.finished.then(() => { const i = scope.animations.indexOf(controls); if (i >= 0) scope.animations.splice(i, 1); }); }
    return controls;
  };
}
/** `animate(element | selector | motion value | number, keyframes, options)`, `animate(sequence, options)`. */
export const animate = scopedAnimate(null, false);
export const animateMini = animate;
/** [scope, animate]: selectors inside `scope.current`; its animations stop when the component unmounts. */
export function useAnimate() {
  const scope = useMemo(() => ({ current: null, animations: [] }), []);
  const config = useContext(ConfigContext);
  const reduce = config.reducedMotion === "always" || (config.reducedMotion === "user" && reducedMotionSnapshot());
  const run = useMemo(() => scopedAnimate(scope, reduce), [reduce]);
  useEffect(() => () => { scope.animations.splice(0).forEach((a) => a.stop()); }, []);
  return [scope, run];
}

/** useAnimationControls(): `animate={controls}` components take what start(definition, transitionOverride) asks for
 *  (a label orchestrates their children); start resolves when they finished; set() at once. */
export function animationControls() {
  const subs = new Set();
  return {
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    start(definition, transitionOverride) { return Promise.all([...subs].map((fn) => fn("start", definition, transitionOverride))); },
    set(definition) { subs.forEach((fn) => fn("set", definition)); },
    stop() { subs.forEach((fn) => fn("stop")); }, // each component's values where they are now
    mount() { return () => {}; },
  };
}
export function useAnimationControls() { return useMemo(animationControls, []); }
export const useAnimation = useAnimationControls;

/** Reorder (Motion 15's Reorder.Group / Reorder.Item): an item is a motion component dragged along the group's axis (`x`,
 *  `y`, or `xy`: a wrapping grid; native plays the drag: DOM/NNDrag) that springs back to its slot (dragSnapToOrigin). JS
 *  follows each move (onDrag) and, as Motion's checkReorder, moves the item: on one axis past a neighbour once its leading
 *  edge crosses that neighbour's centre, on `xy` to the line its centre is nearest, then to the slot nearest it; onReorder
 *  with the new order. The list re-renders, the other items slide through `layout`, and native keeps the dragged one under
 *  the finger (its layout moved: the drag's origin moves the other way, as Motion's projection does; it is no layout
 *  animation while dragged). Near an edge of the scroll container (the closest one that scrolls along the axis, else the
 *  page) native scrolls it as Motion's autoScrollIfNeeded does (50 px from the edge, up to 1.5 px/ms, started by a move
 *  towards the edge), the drag following the scroll (Motion's PanSession scroll compensation): `nnAutoScroll`. Boxes are
 *  the items' layout boxes at each move (offsetTop / offsetLeft: without transforms, as Motion's projection measures;
 *  getBoundingClientRect includes the drag's own translation on Android, which counted the offset twice: an item went one
 *  place too far). The dragged item is judged where the finger put it: its layout box at the drag's first move moved by
 *  the finger's offset since then (Motion: its layout box plus its value, both rebased together on a layout change in the
 *  same frame). Native's value is rebased when the layout moves (NNDrag.relaid) and a move can leave native before that
 *  and reach JS after the new order rendered: its value judged against the new box moved the item again (Android: two to
 *  four places for one). Without dragConstraints the two agree. */
const ReorderContext = createContext(null);
function layoutBox(n) {
  const raw = n && n.nnId ? nnFormOp("rect", n.nnId) : "";
  const r = raw ? JSON.parse(raw) : n && n.getBoundingClientRect ? n.getBoundingClientRect() : null;
  if (!r || r.connected === false) return null;
  const x = r.offsetLeft ?? r.left ?? r.x, y = r.offsetTop ?? r.top ?? r.y;
  return { x: { min: x, max: x + r.width }, y: { min: y, max: y + r.height } };
}
// Motion's check-reorder.mjs (`offset`: the item's offset from its layout box, `velocity` the finger's)
const centre = ({ min, max }) => (min + max) / 2;
const moveItem = (list, from, to) => { const out = list.slice(); out.splice(to, 0, out.splice(from, 1)[0]); return out; };
function reorderLines(order) {
  const lines = [];
  for (const item of order) {
    const { min, max } = item.layout.y, line = lines[lines.length - 1];
    if (!line || min >= line.max || max <= line.min) lines.push({ items: [item], min, max });
    else { line.items.push(item); line.min = Math.min(line.min, min); line.max = Math.max(line.max, max); }
  }
  return lines;
}
const toLine = (y, line) => (y < line.min ? line.min - y : y > line.max ? y - line.max : 0);
function toBox(p, box) {
  const x = Math.max(box.x.min - p.x, 0, p.x - box.x.max), y = Math.max(box.y.min - p.y, 0, p.y - box.y.max);
  return x * x + y * y;
}
function checkReorder(order, index, offset, velocity, axis, rtl) {
  if (axis === "xy") {
    const { layout } = order[index], p = { x: centre(layout.x) + offset.x, y: centre(layout.y) + offset.y };
    const lines = reorderLines(order), from = lines.find((l) => l.items.includes(order[index]));
    const to = lines.reduce((best, l) => (toLine(p.y, l) < toLine(p.y, best) ? l : best));
    if (to !== from) {
      const rest = order.filter((_, i) => i !== index);
      const before = to.items.find((it) => (rtl ? p.x > centre(it.layout.x) : p.x < centre(it.layout.x)));
      const at = before ? rest.indexOf(before) : rest.indexOf(to.items[to.items.length - 1]) + 1;
      rest.splice(at, 0, order[index]);
      return rest.every((it, i) => it === order[i]) ? order : rest;
    }
    let target = -1, best = toBox(p, layout);
    order.forEach((it, i) => { if (i !== index) { const d = toBox(p, it.layout); if (d < best) { target = i; best = d; } } });
    return target === -1 ? order : moveItem(order, index, index + Math.sign(target - index));
  }
  if (!velocity[axis]) return order;
  const step = velocity[axis] > 0 ? 1 : -1, next = order[index + step];
  if (!next) return order;
  const me = order[index].layout[axis], c = centre(next.layout[axis]);
  return (step === 1 && me.max + offset[axis] > c) || (step === -1 && me.min + offset[axis] < c) ? moveItem(order, index, index + step) : order;
}
const ReorderGroup = forwardRef(function ReorderGroup({ as = "ul", axis = "y", values, onReorder, children, ...rest }, ref) {
  const items = useRef(new Map()), pending = useRef(false), latest = useRef(null), own = useRef(null), boxes = useRef(null), lineBoxes = useRef(null);
  latest.current = { values, onReorder };
  // the new order rendered: the next crossing may move it again, and a grid's boxes are measured again (they move only
  // with a render: offsetTop / offsetLeft are not scrolled by the auto-scroll)
  useEffect(() => { pending.current = false; boxes.current = null; lineBoxes.current = null; });
  const setRef = useCallback((n) => { own.current = n; if (typeof ref === "function") ref(n); else if (ref) ref.current = n; }, [ref]);
  const ctx = useMemo(() => ({
    axis,
    register(value, node) { boxes.current = lineBoxes.current = null; if (node) items.current.set(value, node); else items.current.delete(value); },
    /** Where the item's box starts at a finger offset 0 (its layout box + value - the finger's offset, at one move). */
    base(value, at, offset) {
      lineBoxes.current = null; // (a drag measures afresh: the page may have moved since the last one)
      const b = layoutBox(items.current.get(value));
      return b ? { x: b.x.min + at.x - offset.x, y: b.y.min + at.y - offset.y } : null;
    },
    update(value, at, velocity) { // at: { base, offset (the finger's), value } (no base: its layout box + value)
      const { values: list, onReorder: reorder } = latest.current;
      if (pending.current || !reorder) return;
      // a line (x / y) is judged against the neighbour the finger heads to: two boxes a move (all of them each move took
      // a long list's main thread 40 ms a frame: reorder-drag-fix); a grid's lines need every box, kept until a render
      let order = [];
      if (axis !== "xy") {
        const step = velocity[axis] > 0 ? 1 : velocity[axis] < 0 ? -1 : 0, k = list.indexOf(value);
        if (!step || k < 0) return;
        // (kept until the next render, as a grid's: a layout box moves only with one; the moves between two re-orders
        // ask native for none: reorder-followups)
        const seen = lineBoxes.current || (lineBoxes.current = new Map());
        for (const v of step > 0 ? [value, list[k + 1]] : [list[k - 1], value]) {
          if (v === undefined) continue;
          if (!seen.has(v)) seen.set(v, layoutBox(items.current.get(v)));
          const b = seen.get(v);
          if (b) order.push({ value: v, layout: b });
        }
      } else {
        if (!boxes.current) {
          boxes.current = [];
          for (const v of list) { const b = layoutBox(items.current.get(v)); if (b) boxes.current.push({ value: v, layout: b }); }
        }
        order = boxes.current;
      }
      const i = order.findIndex((o) => o.value === value);
      if (i < 0) return;
      const box = order[i].layout, off = (k) => (at.base ? at.base[k] + at.offset[k] - box[k].min : at.value[k]);
      const g = own.current, rtl = axis === "xy" && !!(g && typeof getComputedStyle === "function" && getComputedStyle(g).direction === "rtl");
      const next = checkReorder(order, i, { x: off("x"), y: off("y") }, velocity, axis, rtl);
      if (next !== order) {
        pending.current = true;
        if (axis === "xy") reorder(next.map((o) => o.value).filter((v) => list.indexOf(v) !== -1));
        else { const k = list.indexOf(value); reorder(moveItem(list, k, k + Math.sign(velocity[axis]))); }
      }
    },
  }), [axis]);
  // Motion's Group gives its items a new context value each render: every item re-renders (memo'd ones too) and its
  // layout is measured, so the items a re-order moves animate there. The shim keeps one value and ticks them with one
  // prop: native measures the group's items as if each re-rendered (NNLayoutProjection.groupTicked). A re-render of each
  // took 20 ms of JavaScript and 34 kB to native a re-order for 100 rows (JavaScriptCore without a JIT); a stable value
  // alone left memo'd rows jumping (dnd-animate-and-drop fix).
  const value = useMemo(() => ({ group: ctx }), [ctx]);
  const rendered = useRef(0), tick = rendered.current + 1;
  useLayoutEffect(() => { rendered.current = tick; });
  return createElement(ReorderContext.Provider, { value }, createElement(component(as), { ...rest, $layoutTick: tick, ref: setRef }, children));
});
const ReorderItem = forwardRef(function ReorderItem({ as = "li", value, layout = true, style, onDrag, onDragStart, onDragTransitionEnd, children, ...rest }, ref) {
  const group = (useContext(ReorderContext) || {}).group, axis = group ? group.axis : "y";
  const own = { x: useMotionValue(0), y: useMotionValue(0) };
  const point = { x: style && isMotionValue(style.x) ? style.x : own.x, y: style && isMotionValue(style.y) ? style.y : own.y };
  const [dragging, setDragging] = useState(false), base = useRef(null);
  const setRef = useCallback((n) => {
    if (typeof ref === "function") ref(n); else if (ref) ref.current = n;
    if (group) group.register(value, n);
  }, [group, value, ref]);
  return createElement(component(as), {
    drag: axis === "xy" ? true : axis, nnAutoScroll: true, ...rest, dragSnapToOrigin: true, ref: setRef, layout: dragging ? false : layout,
    style: { ...style, x: point.x, y: point.y, ...(dragging && { zIndex: 1 }) },
    onDragStart(e, info) {
      base.current = null;
      setDragging(true);
      if (onDragStart) onDragStart(e, info);
    },
    onDrag(e, info) {
      const at = { x: point.x.get(), y: point.y.get() }, off = info.offset;
      // (from the first move: its value and offset are of one finger position, before any re-order; native's start event
      // has the value before that move: a start delayed by a busy JS thread put the item 30 px behind the finger)
      if (group && base.current == null) base.current = group.base(value, at, off);
      if (group) group.update(value, { base: base.current, offset: off, value: at }, info.velocity);
      if (onDrag) onDrag(e, info);
    },
    onDragTransitionEnd() { setDragging(false); if (onDragTransitionEnd) onDragTransitionEnd(); },
  }, children);
});
export const Reorder = { Group: ReorderGroup, Item: ReorderItem };

/** Test hooks (src/compiler/test/motion-shim.test.ts): tree-shaken from apps. */
export const __nnTracks = { makeTrack, trackAt, trackEnd, trackFinal, emitTracks, periodStops };
