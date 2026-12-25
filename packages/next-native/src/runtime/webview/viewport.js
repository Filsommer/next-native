// The app window's viewport in a web island's page (SPEC §12, island.js). The page's own viewport is the island's box
// (the WebView is as wide as the box and as tall as its content), so a component inside an island narrower than the
// window took its phone layout: Tailwind's `sm:hidden` hamburger at 820 px (starter-blog), a stacked toolbar
// (shadcn-admin's kanban). Chrome evaluates those against the window. Here, from the viewport native gives the page
// (the app screen's CSS viewport, [width, height]: the mount, then `viewport` on a rotation / size-class change):
//   - `@media` width / height / aspect-ratio / orientation conditions of the page's stylesheets (islands.css, <style>
//     elements added later anywhere in the page, insertRule's rules: Emotion, `@import url() <media>`) are evaluated
//     against it, `calc()` / `min()` / `max()` / `clamp()` values too: each such feature is replaced by an always-true
//     or always-false one in the rule's media text, the rest (prefers-color-scheme, hover…) left to the engine
//   - the same for the `media` attribute of <link> / <style> / <picture>'s <source>, and `sizes` (<img>, <source>):
//     its conditions, and its `vw` / `vh` lengths in window px (the candidate picked, and a `w` image's natural width,
//     are the window's); the attribute holds the substituted text (the page's own is kept for later changes)
//   - `matchMedia` of such a query: a list over the same substitution, with `change` events when the window changes
//   - `innerWidth` / `innerHeight`, and <html>'s `clientWidth` and `clientHeight` (scroll locks pad by `innerWidth - clientWidth`);
//     `innerHeight` is the page's own when that is taller: a page as tall as its island is never scrolled (scrollY 0,
//     no scroll events), so what renders by window visibility (useWindowVirtualizer) must see all of it, as before; an
//     island taller than the screen scrolls with the native page in a viewport-sized page (NNWebIslandView
//     scrollViewport), whose own height is the window's
//   - `vw` / `vh` units (and vmin / vmax, their s / l / d forms): the build's CSS reads them from `--nn-vw` / `--nn-vh`
//     (compiler/web-islands.ts viewportUnits), and so do the page's inline styles and the rules it adds at run time
//     (Emotion's insertRule, <style> text): `units` here. The engine's are the WebView's, as tall as the island's
//     content: an inline `min-height: 100vh` made the content taller, the box as tall as the content, and so on without
//     end on iOS (millions of pt in a minute), 0 on Android (the hero collapsed; whole-page-island-blank-fix)
//   - `resize` events: one on a change of the window, when the page's elements have followed it (native sends the
//     window before the WebView resizes: the WebView's own next resize carries it, else ours after HOLD ms); other
//     WebView resizes (the box's layouts, a rotation's later steps) reach the page's listeners only when what they read
//     (innerWidth / innerHeight) changed, as Chrome fires them for the window; overlays.js hears every one
//     (`page.onResize`)
// The box still lays its content out at its own width (container queries stay per container). `visualViewport` and
// `screen` stay the page's: Floating UI positions popups against the visual viewport in the page's coordinates, and the
// overlay layer (overlays.js) gives the page the screen's viewport whenever one is drawn; `screen` is the device's.

const win = typeof window !== "undefined" ? window : globalThis;
let vw = 0, vh = 0; // CSS px; 0: not known yet (the page's own)
const getter = (o, name) => { for (; o; o = Object.getPrototypeOf(o)) { const d = Object.getOwnPropertyDescriptor(o, name); if (d) return d.get; } };
const ownWidth = getter(win, "innerWidth"), ownHeight = getter(win, "innerHeight");
const ownMatchMedia = win.matchMedia?.bind(win);

/** The page's own viewport (the island's box, or the overlay layer): what overlays.js sizes its container by. */
const pageResized = [];
export const page = {
  width: () => (ownWidth ? ownWidth.call(win) : win.innerWidth),
  height: () => (ownHeight ? ownHeight.call(win) : win.innerHeight),
  onResize: (f) => pageResized.push(f), // every resize of the page's own viewport
};

// a query naming a viewport feature (not device-width: `[\s(]` before it)
const VIEWPORT = /[(\s:<>=](?:min-|max-)?(?:width|height|aspect-ratio|orientation)\b/i;
const TRUE = "(min-width: 0px)", FALSE = "(min-width: 1000000px)";

function length(s) {
  if (/^\s*(?:calc|min|max|clamp)\(/i.test(s)) return math(s);
  const m = /^(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(px|em|rem|vw|vh|in|cm|mm|pt|pc)?$/i.exec(s.trim());
  if (!m) return NaN;
  const n = +m[1], unit = (m[2] || "px").toLowerCase();
  if (unit !== "px" && n === 0) return 0;
  // (em / rem in a media query are the initial font size's)
  return n * ({ px: 1, em: 16, rem: 16, vw: vw / 100, vh: vh / 100, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 4 / 3, pc: 16 })[unit];
}
const UNIT = /(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)[sld]?(vw|vh|vmin|vmax)\b/gi;
const unit = (u) => ({ vw: vw, vh: vh, vmin: Math.min(vw, vh), vmax: Math.max(vw, vh) })[u.toLowerCase()] / 100;
/** calc() / min() / max() / clamp() of lengths and numbers, in CSS px (NaN: not understood). */
function math(s) {
  const t = s.match(/(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?[a-z]*|[a-z-]+\(|[-+*\/(),]/gi) ?? [];
  if (t.join("") !== s.replace(/\s+/g, "")) return NaN;
  let i = 0;
  const sum = () => { let v = product(); while (t[i] === "+" || t[i] === "-") v = t[i++] === "+" ? v + product() : v - product(); return v; };
  const product = () => { let v = unary(); while (t[i] === "*" || t[i] === "/") v = t[i++] === "*" ? v * unary() : v / unary(); return v; };
  const unary = () => (t[i] === "-" ? (i++, -unary()) : t[i] === "+" ? (i++, unary()) : primary());
  const args = () => { const a = [sum()]; while (t[i] === ",") { i++; a.push(sum()); } return t[i++] === ")" ? a : [NaN]; };
  const primary = () => {
    const k = (t[i++] ?? "").toLowerCase();
    if (k === "(" || k === "calc(") { const v = sum(); return t[i++] === ")" ? v : NaN; }
    if (k === "min(") return Math.min(...args());
    if (k === "max(") return Math.max(...args());
    if (k === "clamp(") { const [a, b, c] = args(); return Math.max(a, Math.min(b, c)); }
    return /^[\d.]/.test(k) ? (/[a-z]$/.test(k) ? length(k) : +k) : NaN;
  };
  const v = sum();
  return i === t.length ? v : NaN;
}
const ratio = (s) => { const [a, b] = s.split("/"); return b === undefined ? +a : +a / +b; };
const value = (feature, s) => (feature === "aspect-ratio" ? ratio(s) : length(s));
const actual = (feature) => (feature === "width" ? vw : feature === "height" ? vh : vw / vh);
const compare = (a, op, b) => (op === "<" ? a < b : op === "<=" ? a <= b : op === ">" ? a > b : op === ">=" ? a >= b : Math.abs(a - b) < 1e-6);
const flip = { "<": ">", "<=": ">=", ">": "<", ">=": "<=", "=": "=" };

/** One media feature's text (inside its parentheses) against the window: true / false, undefined when not one of
 *  its viewport features (or not understood: the engine evaluates it as before). */
function evaluate(text) {
  let m = /^\s*(min-|max-)?(width|height|aspect-ratio|orientation)\s*(?::\s*(.+?))?\s*$/i.exec(text);
  if (m) {
    const prefix = (m[1] || "").toLowerCase(), feature = m[2].toLowerCase(), raw = m[3];
    if (feature === "orientation") {
      if (prefix) return undefined;
      const o = vh >= vw ? "portrait" : "landscape";
      return raw === undefined ? true : raw.trim().toLowerCase() === o ? true : /^(portrait|landscape)$/i.test(raw.trim()) ? false : undefined;
    }
    if (raw === undefined) return prefix ? undefined : actual(feature) !== 0;
    const v = value(feature, raw);
    if (!Number.isFinite(v)) return undefined;
    return compare(actual(feature), prefix === "min-" ? ">=" : prefix === "max-" ? "<=" : "=", v);
  }
  m = /^\s*([^<>=]+?)\s*(<=|>=|<|>|=)\s*([^<>=]+?)(?:\s*(<=|>=|<|>|=)\s*([^<>=]+?))?\s*$/.exec(text);
  if (!m) return undefined;
  const name = (s) => /^(width|height|aspect-ratio)$/i.test(s) ? s.toLowerCase() : null;
  if (m[4]) { // `a op feature op b`
    const f = name(m[3]);
    if (!f) return undefined;
    const a = value(f, m[1]), b = value(f, m[5]);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return undefined;
    return compare(a, m[2], actual(f)) && compare(actual(f), m[4], b);
  }
  const left = name(m[1]), right = name(m[3]);
  if (left && !right) { const b = value(left, m[3]); return Number.isFinite(b) ? compare(actual(left), m[2], b) : undefined; }
  if (right && !left) { const a = value(right, m[1]); return Number.isFinite(a) ? compare(actual(right), flip[m[2]], a) : undefined; }
  return undefined;
}

/** `media` with its viewport features evaluated against the window (constant features), the rest as it was. */
export function substitute(media) {
  if (!(vw > 0 && vh > 0) || !VIEWPORT.test(media)) return media;
  return groups(media);
}
// each parenthesized group (balanced: a value may hold calc()): a viewport feature's is a constant, others are walked
function groups(text) {
  let out = "", i = 0;
  for (let open; (open = text.indexOf("(", i)) >= 0;) {
    let depth = 0, close = -1;
    for (let j = open; j < text.length && close < 0; j++) if (text[j] === "(") depth++; else if (text[j] === ")" && --depth === 0) close = j;
    if (close < 0) break;
    const inner = text.slice(open + 1, close), v = evaluate(inner);
    out += text.slice(i, open) + (v === undefined ? `(${groups(inner)})` : v ? TRUE : FALSE);
    i = close + 1;
  }
  return out + text.slice(i);
}
/** An <img> / <source> `sizes` value against the window: its conditions, and viewport units in px. */
export function sizes(text) {
  if (!(vw > 0 && vh > 0)) return text;
  return substitute(text).replace(UNIT, (_, n, u) => `${Math.round(n * unit(u) * 1000) / 1000}px`);
}

// viewport units in a declaration value as the window's (`calc(var(--nn-vh, 1vh) * N)`: compiler/web-islands.ts
// viewportUnits' form, which this leaves as it is)
const UNITS = /(?<!--nn-v[hw],)(^|[\s:,(*/+])(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)[sld]?v(h|w|min|max)\b/gi;
const VARS = { h: "var(--nn-vh, 1vh)", w: "var(--nn-vw, 1vw)", min: "min(var(--nn-vw, 1vw), var(--nn-vh, 1vh))", max: "max(var(--nn-vw, 1vw), var(--nn-vh, 1vh))" };
export const units = (text) => text.replace(UNITS, (_, before, n, u) => `${before}calc(${VARS[u.toLowerCase()]} * ${n})`);
/** A style declaration's (an element's inline style, a rule's) viewport units as the window's. */
function unitsOf(style) {
  if (!style || !/\d[sld]?v[hwm]/i.test(style.cssText)) return;
  for (let i = 0; i < style.length; i++) {
    const name = style[i], value = style.getPropertyValue(name), text = units(value);
    if (text !== value) style.setProperty(name, text, style.getPropertyPriority(name));
  }
}
// the build's islands.css (its units are the window's already: not walked for them)
const built = (sheet) => !!sheet?.ownerNode?.matches?.('link[href="/__nn/web/islands.css"], style[data-nn-css]');

// The page's media rules (and @import rules) that name a viewport feature, per stylesheet; their own media texts
const sheets = new Map(), texts = new WeakMap();
function collect(list, out, ownUnits = true) {
  let rules;
  try { rules = list.cssRules; } catch { return; } // (another origin's sheet)
  if (!rules) return;
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    if (ownUnits && r.style) unitsOf(r.style); // (a style rule, nested declarations, a keyframe)
    // @media (cssRules) and @import (styleSheet) rules
    if (r.media && (r.cssRules || "styleSheet" in r) && typeof r.media.mediaText === "string") {
      if (!texts.has(r)) texts.set(r, r.media.mediaText);
      if (VIEWPORT.test(texts.get(r))) out.push(r);
    }
    if (r.cssRules) collect(r, out, ownUnits); // @layer, @supports, nested rules, @media in @media
    if (r.styleSheet) collect(r.styleSheet, out, ownUnits); // an @import's sheet (once loaded)
  }
}
function applyRule(rule) {
  const media = substitute(texts.get(rule));
  if (rule.media.mediaText !== media) rule.media.mediaText = media;
}
function scan(sheet, again) {
  if (!sheet || (sheets.has(sheet) && !again)) return;
  const out = [];
  collect(sheet, out, !built(sheet));
  sheets.set(sheet, out);
  if (vw > 0) out.forEach(applyRule);
}
// elements whose `media` / `sizes` attribute is evaluated against the window: name -> [the page's own, ours]
const ELEMENTS = "link[media],style[media],source[media],source[sizes],img[sizes]";
const own = new WeakMap(), elements = new Set();
function applyElement(el) {
  if (!el.isConnected) { elements.delete(el); return; }
  let o = own.get(el);
  if (!o) own.set(el, (o = {}));
  for (const name of ["media", "sizes"]) {
    const now = el.getAttribute(name);
    if (now === null) { delete o[name]; continue; }
    if (!o[name] || now !== o[name][1]) o[name] = [now, now]; // (set by the page: its new own)
    const text = name === "media" ? substitute(o[name][0]) : sizes(o[name][0]);
    if (text !== now) { o[name][1] = text; el.setAttribute(name, text); }
  }
  elements.add(el);
}
function applyAll() {
  const doc = win.document;
  for (const s of doc?.styleSheets ?? []) scan(s);
  for (const [sheet, list] of sheets) {
    if (sheet.ownerNode && !sheet.ownerNode.isConnected) { sheets.delete(sheet); continue; }
    list.forEach(applyRule);
  }
  for (const el of doc?.querySelectorAll?.(ELEMENTS) ?? []) applyElement(el);
  for (const el of elements) if (!el.isConnected) elements.delete(el);
}
// an element added to the page (or a subtree): stylesheets, <source> / <img> attributes, an inline style's units
function added(el) {
  const tag = el.tagName;
  if (el.hasAttribute("style")) unitsOf(el.style);
  if (tag === "STYLE" || tag === "LINK") {
    if (el.hasAttribute("media")) applyElement(el);
    if (el.sheet) scan(el.sheet, true);
    el.addEventListener("load", () => scan(el.sheet, true), { once: true }); // (a link's sheet, @import's sheets)
  } else if ((tag === "SOURCE" || tag === "IMG") && (el.hasAttribute("media") || el.hasAttribute("sizes"))) applyElement(el);
}

// matchMedia of a viewport query: its `matches` against the window; `change` events when the window or (through the
// engine's own list of the substituted query) another feature changes it
const watched = new Set(); // (lists with a change listener / onchange: unwatched when the last goes, MUI / shadcn unmount)
class ViewportMediaQueryList extends EventTarget {
  #query; #inner = null; #last; #onchange = null;
  #listeners = [new Map(), new Map()]; // change listener -> its wrapper, bubble / capture (once and signal remove here too)
  constructor(query) { super(); this.#query = query; this.#last = this.matches; }
  get media() { return ownMatchMedia(this.#query).media; }
  get matches() { return ownMatchMedia(substitute(this.#query)).matches; }
  get onchange() { return this.#onchange; }
  set onchange(f) { this.#onchange = typeof f === "function" ? f : null; this.#watch(); }
  addListener(f) { this.addEventListener("change", f); }
  removeListener(f) { this.removeEventListener("change", f); }
  addEventListener(type, f, o) {
    if (type !== "change" || !f) return super.addEventListener(type, f, o);
    const capture = typeof o === "boolean" ? o : !!o?.capture, key = this.#listeners[+capture];
    if (key.has(f) || o?.signal?.aborted) return;
    const wrapper = (e) => { if (o?.once) this.removeEventListener(type, f, capture); typeof f === "function" ? f.call(this, e) : f.handleEvent?.(e); };
    key.set(f, wrapper);
    super.addEventListener(type, wrapper, capture);
    o?.signal?.addEventListener?.("abort", () => this.removeEventListener(type, f, capture), { once: true });
    this.#watch();
  }
  removeEventListener(type, f, o) {
    if (type !== "change" || !f) return super.removeEventListener(type, f, o);
    const capture = typeof o === "boolean" ? o : !!o?.capture, key = this.#listeners[+capture], wrapper = key.get(f);
    if (!wrapper) return;
    key.delete(f);
    super.removeEventListener(type, wrapper, capture);
    this.#watch();
  }
  /** Watched while it has a listener or onchange; unwatched (no engine listener, no reference) when they are gone. */
  #watch() {
    const on = this.#onchange !== null || this.#listeners[0].size + this.#listeners[1].size > 0;
    if (on && !watched.has(this)) { watched.add(this); this.#last = this.matches; this.sync(); }
    else if (!on && watched.has(this)) { watched.delete(this); this.#inner?.removeEventListener("change", this.#changed); this.#inner = null; }
  }
  /** Re-evaluated (the window or another feature changed): a `change` event when `matches` did. */
  sync() {
    const query = substitute(this.#query);
    if (this.#inner?.media !== ownMatchMedia(query).media) {
      this.#inner?.removeEventListener("change", this.#changed);
      this.#inner = ownMatchMedia(query);
      this.#inner.addEventListener("change", this.#changed);
    }
    this.#changed();
  }
  #changed = () => {
    const matches = this.matches;
    if (matches === this.#last) return;
    this.#last = matches;
    let e;
    try { e = new MediaQueryListEvent("change", { media: this.media, matches }); } catch { e = Object.assign(new Event("change"), { media: this.media, matches }); }
    this.dispatchEvent(e);
    this.#onchange?.call(this, e);
  };
}

// (at the page's start: what the modules read before the mount is the page's own until it comes)
function install() {
  if (ownMatchMedia) win.matchMedia = (query) => (VIEWPORT.test(String(query)) ? new ViewportMediaQueryList(String(query)) : ownMatchMedia(query));
  // (assignable, as [Replaceable] attributes are: the value replaces the getter)
  const define = (o, name, get) => {
    try { Object.defineProperty(o, name, { configurable: true, enumerable: true, get, set(v) { Object.defineProperty(o, name, { value: v, writable: true, configurable: true, enumerable: true }); } }); } catch {}
  };
  // (whole CSS px, as the browsers' `long` attributes; media queries and units take the exact size)
  define(win, "innerWidth", () => (vw > 0 ? Math.round(vw) : page.width()));
  define(win, "innerHeight", () => (vh > 0 ? Math.max(Math.round(vh), page.height()) : page.height()));
  const html = win.document?.documentElement, ownClient = html && getter(html, "clientWidth");
  if (ownClient) define(html, "clientWidth", () => (vw > 0 ? Math.round(vw) : ownClient.call(html)));
  // A fixed canvas can read the viewport before its overlay grows the WebView.
  const ownHeight = html && getter(html, "clientHeight");
  if (ownHeight) define(html, "clientHeight", () => (vh > 0 ? Math.max(Math.round(vh), ownHeight.call(html)) : ownHeight.call(html)));
  // stylesheets added later anywhere (a <style> or <link>, a route's CSS), a <style>'s new text, <source> / <img>
  // elements and their media / sizes changes; rules inserted into a sheet (Emotion's insertRule) below
  const doc = win.document;
  if (doc?.documentElement && typeof MutationObserver !== "undefined") {
    new MutationObserver((records) => {
      for (const r of records) {
        if (r.attributeName === "style") { unitsOf(r.target.style); if (r.target === doc.documentElement) rootUnits(); continue; }
        if (r.type === "attributes") { if (own.has(r.target) || r.target.matches?.(ELEMENTS)) applyElement(r.target); continue; }
        const node = r.target.nodeType === 1 ? r.target : r.target.parentNode;
        if (node?.tagName === "STYLE" && node.sheet) scan(node.sheet, true);
        for (const n of r.addedNodes) {
          if (n.nodeType !== 1) continue;
          added(n);
          if (n.firstElementChild) for (const el of n.querySelectorAll("style,link,source,img[sizes],[style]")) added(el);
        }
      }
    }).observe(doc.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["media", "sizes", "style"] });
  }
  win.addEventListener?.("resize", resized, true); // (before the page's listeners)
  const insert = win.CSSStyleSheet?.prototype.insertRule;
  if (insert) {
    win.CSSStyleSheet.prototype.insertRule = function (rule, index) {
      const at = insert.call(this, rule, index);
      if (vw > 0 && !sheets.has(this)) scan(this);
      else {
        const out = [];
        collect({ cssRules: [this.cssRules[at]] }, out, !built(this)); // (its units now, its media once the window is known)
        if (vw > 0 && out.length) { sheets.get(this).push(...out); out.forEach(applyRule); }
      }
      return at;
    };
  }
}

let seen = null; // [innerWidth, innerHeight] at the page's last resize event
let held = 0; // a window change's resize waiting for the WebView's own (its timer)
const HOLD = 300; // ms (a box that keeps its size gets none)
/** A `resize` event on the window: the WebView's own (trusted; the box's layouts, a rotation's steps) reach the page's
 *  listeners when a window change waits for it (its elements now have their new size: ECharts / Leaflet / Plotly
 *  measure them on resize) or innerWidth / innerHeight changed since the last one, as Chrome fires them for the window;
 *  ours and the page's own `dispatchEvent(new Event("resize"))` pass. overlays.js hears every own one. */
export function resized(e) {
  if (!e.isTrusted) return;
  for (const f of pageResized) f(e);
  if (!(vw > 0)) return;
  const now = [win.innerWidth, win.innerHeight];
  if (held) { clearTimeout(held); held = 0; }
  else if (seen && now[0] === seen[0] && now[1] === seen[1]) e.stopImmediatePropagation();
  seen = now;
}

// A CSSOM round trip can lose precision (WebView 109 reads 4.114285714285715px as 4.11429px).
// Comparing the readback to the input would have the style observer feed itself forever.
const writtenUnits = new Map();

/** `--nn-vw` / `--nn-vh` on <html>'s inline style, again after anything rewrote that attribute: island.js `theme`
 *  (`style="color-scheme: light"`, scaffold-eth's next-themes) set it right after the mount, and Android's WebView
 *  then resolved the `1vh` fallback against no height: `min-h-screen` 0 px (island-page-geometry). */
function rootUnits() {
  const s = win.document?.documentElement?.style;
  if (!s || !(vw > 0)) return;
  for (const [name, value] of [["--nn-vw", `${vw / 100}px`], ["--nn-vh", `${vh / 100}px`]]) {
    const last = writtenUnits.get(name);
    if (last?.value === value && last.text === s.getPropertyValue?.(name)) continue;
    s.setProperty(name, value);
    writtenUnits.set(name, { value, text: s.getPropertyValue?.(name) });
  }
}

/** The app screen's CSS viewport ([width, height]) from native: at the mount and on a change. */
export function setViewport(viewport) {
  if (!Array.isArray(viewport) || !(viewport[0] > 0) || !(viewport[1] > 0)) return;
  if (viewport[0] === vw && viewport[1] === vh) return;
  const changed = vw > 0;
  [vw, vh] = viewport;
  rootUnits();
  applyAll();
  seen = [win.innerWidth, win.innerHeight];
  if (changed) {
    clearTimeout(held);
    held = setTimeout(() => { held = 0; win.dispatchEvent?.(new Event("resize")); }, HOLD);
  }
  for (const list of watched) list.sync();
}

if (typeof window !== "undefined" && win.document) install();
