// matchMedia over the conditions the style table uses (prefers-color-scheme, width/height, orientation,
// prefers-reduced-motion, prefers-contrast, hover/pointer), plus resolution, aspect-ratio, display-mode and a foldable's
// viewport segments and posture (horizontal-/vertical-viewport-segments, device-posture: window.js)
// (standalone: an app, like an installed web app). Media Queries 4 syntax: types, not/only, and/or, ranges.
import { EventTarget, hasListeners, onListen, platformEvent } from "./events.js";
import { currentEnv, envListeners, startEnv, viewportSegments } from "./window.js";

/** How many viewport segments lie side by side (horizontal) and above each other (vertical). */
function segmentCounts(e) {
  const s = viewportSegments(e);
  return [new Set(s.map((r) => r.x)).size, new Set(s.map((r) => r.y)).size];
}

const PX = { px: 1, em: 16, rem: 16, pt: 4 / 3, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6 };
const DPPX = { dppx: 1, x: 1, dpi: 1 / 96, dpcm: 2.54 / 96 };

function length(v) {
  const m = /^(-?[\d.]+)([a-z]*)$/.exec(v);
  if (!m) return NaN;
  return m[2] === "" ? (+m[1] === 0 ? 0 : NaN) : +m[1] * (PX[m[2]] ?? NaN);
}
const resolution = (v) => { const m = /^([\d.]+)([a-z]+)$/.exec(v); return m ? +m[1] * (DPPX[m[2]] ?? NaN) : NaN; };
const ratio = (v) => { const [a, b = "1"] = v.split("/"); return +a / +b; };

/** Value of a media feature in `e`, and how to read a query value for it. */
function feature(name, e) {
  switch (name) {
    case "width": return [e.width, length];
    case "height": return [e.height, length];
    case "device-width": return [e.screenWidth, length];
    case "device-height": return [e.screenHeight, length];
    case "aspect-ratio": return [e.width / e.height, ratio];
    case "device-aspect-ratio": return [e.screenWidth / e.screenHeight, ratio];
    case "resolution": return [e.scale, resolution];
    case "-webkit-device-pixel-ratio": return [e.scale, Number];
    case "orientation": return [e.height >= e.width ? "portrait" : "landscape"];
    case "prefers-color-scheme": return [e.dark ? "dark" : "light"];
    case "prefers-reduced-motion": return [e.reduceMotion ? "reduce" : "no-preference"];
    case "prefers-contrast": return [e.contrastMore ? "more" : "no-preference"];
    case "hover": case "any-hover": return [e.canHover ? "hover" : "none"];
    case "pointer": case "any-pointer": return [e.canHover ? "fine" : "coarse"];
    // a foldable's (Chromium's); unknown where the shell reports no posture (iOS, as Safari)
    case "horizontal-viewport-segments": return "posture" in e ? [segmentCounts(e)[0], Number] : null;
    case "vertical-viewport-segments": return "posture" in e ? [segmentCounts(e)[1], Number] : null;
    case "device-posture": return "posture" in e ? [e.posture] : null;
    case "display-mode": return ["standalone"];
    case "prefers-reduced-transparency": return [e.reduceTransparency ? "reduce" : "no-preference"];
    // the gamut the runtime draws in (env `gamut`: iOS Display P3, Android sRGB: render/NNColors.kt); a gamut matches
    // when the screen covers it (srgb on a P3 screen too, as Safari and Chrome answer)
    case "color-gamut": return [e.gamut === "p3" ? "p3" : "srgb"];
    // what native's <source media> answers (NNMediaQuery: Model/NNImageSource): SDR, no grid device
    case "dynamic-range": case "video-dynamic-range": return ["standard"];
    case "grid": return [0, Number];
    case "color": return [8, Number];
    case "monochrome": return [0, Number];
    case "forced-colors": case "inverted-colors": return ["none"];
    case "scripting": return ["enabled"];
    case "update": return ["fast"];
    default: return null;
  }
}

const RANGE_NAMES = new Set(["width", "height", "device-width", "device-height", "aspect-ratio", "device-aspect-ratio", "resolution",
  "horizontal-viewport-segments", "vertical-viewport-segments"]);
const OPS = { "<": (a, b) => a < b, "<=": (a, b) => a <= b, ">": (a, b) => a > b, ">=": (a, b) => a >= b, "=": (a, b) => a === b };
const compare = (a, op, b) => OPS[op]?.(a, b) ?? false;

/** One `( … )` feature test: (name), (name: value), (min-/max-name: value), or a range such as (400px <= width < 800px). */
function matchFeature(tokens, e) {
  if (tokens.length === 1) {
    const f = feature(tokens[0], e);
    return !!f && f[0] !== 0 && f[0] !== "none" && f[0] !== "no-preference";
  }
  if (tokens[1] === ":") {
    let name = tokens[0], prefix = null;
    const m = /^(min|max)-(.*)$/.exec(name);
    if (m) { prefix = m[1]; name = m[2]; }
    if (name === "-webkit-min-device-pixel-ratio" || name === "-webkit-max-device-pixel-ratio") { prefix = name.slice(8, 11); name = "-webkit-device-pixel-ratio"; }
    const f = feature(name, e);
    if (!f) return false;
    const value = tokens.slice(2).join("");
    if (name === "color-gamut") return !prefix && (value === "srgb" || value === f[0]);
    if (!f[1]) return !prefix && f[0] === value;
    const want = f[1](value);
    return prefix === "min" ? f[0] >= want : prefix === "max" ? f[0] <= want : Math.abs(f[0] - want) < 1e-9;
  }
  const at = tokens.findIndex((t) => RANGE_NAMES.has(t));
  const right = tokens.slice(at + 1);
  if ((at !== 0 && at !== 2) || (right.length !== 0 && right.length !== 2) || (at === 0 && right.length === 0)) return false;
  const f = feature(tokens[at], e);
  if (!f) return false;
  const [value, read] = f;
  return (at === 0 || compare(read(tokens[0]), tokens[1], value)) && (right.length === 0 || compare(value, right[0], read(right[1])));
}

/** Evaluates a media query list against an environment; unparsable queries are false ("not all"). */
export function evaluateMedia(query, e) {
  const tokens = query.toLowerCase().match(/\(|\)|,|[<>]=?|=|:|[^\s(),:<>=]+/g) ?? [];
  let i = 0;
  const peek = () => tokens[i];
  function condition() {
    let result = term();
    while (peek() === "and" || peek() === "or") {
      const op = tokens[i++];
      const next = term();
      result = op === "and" ? result && next : result || next;
    }
    return result;
  }
  function term() {
    if (peek() === "not") { i++; return !term(); }
    if (peek() !== "(") throw new SyntaxError();
    i++;
    let result;
    if (peek() === "(" || peek() === "not") result = condition();
    else {
      const inner = [];
      while (i < tokens.length && peek() !== ")") inner.push(tokens[i++]);
      result = matchFeature(inner, e);
    }
    if (tokens[i++] !== ")") throw new SyntaxError();
    return result;
  }
  function mediaQuery() {
    if (peek() === "(" || (peek() === "not" && tokens[i + 1] === "(")) return condition();
    const negate = peek() === "not";
    if (negate || peek() === "only") i++;
    const type = tokens[i++];
    let result = type === "all" || type === "screen";
    if (peek() === "and") { i++; result = condition() && result; }
    return negate ? !result : result;
  }
  let any = false;
  while (i < tokens.length) {
    const start = i;
    let result;
    try { result = mediaQuery(); } catch { result = false; }
    if (i < tokens.length && peek() !== ",") { result = false; while (i < tokens.length && peek() !== ",") i++; }
    any ||= result;
    if (i === start) i++;
    i++; // the comma
  }
  return any || tokens.length === 0;
}

const watched = new Set(); // MediaQueryLists with change listeners
envListeners.add(() => watched.forEach((mql) => mql._update()));

export class MediaQueryList extends EventTarget {
  #handler = null;
  constructor(media) {
    super();
    this.media = media;
    this._last = this.matches;
    onListen(this, (type) => { if (type === "change") this.#watch(); });
  }
  get matches() { return evaluateMedia(this.media, currentEnv()); }
  get onchange() { return this.#handler; }
  set onchange(fn) { this.#handler = fn; this.#watch(); }
  addListener(cb) { this.addEventListener("change", cb); }
  removeListener(cb) { this.removeEventListener("change", cb); }
  get [Symbol.toStringTag]() { return "MediaQueryList"; }

  #watch() {
    startEnv();
    this._last = this.matches;
    watched.add(this);
  }
  _update() {
    if (!hasListeners(this, "change")) return watched.delete(this);
    const matches = this.matches;
    if (matches === this._last) return;
    this._last = matches;
    this.dispatchEvent(platformEvent("change", { matches, media: this.media }));
  }
}

export function matchMedia(query) {
  if (arguments.length === 0) throw new TypeError("matchMedia: 1 argument required");
  return new MediaQueryList(String(query).trim());
}
