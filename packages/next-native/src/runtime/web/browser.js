// The browser-like `window` / `document` of instrumentation-client's modules (instrumentation-browser-globals) and of
// analytics / monitoring SDK packages wherever they are imported (analytics-sdk-anywhere: compiler/instrumentation.ts
// BROWSER_SDKS). Next
// runs instrumentation-client after the document loaded, before hydration, so analytics and monitoring SDKs started
// there (mixpanel-browser, posthog-js, @sentry/nextjs, Amplitude, Segment, Datadog RUM…) take their browser paths:
// `win.document.addEventListener`, `typeof document`, `document.readyState === "complete"`, `GLOBAL_OBJ.document`.
// Islands keep no `document` (island-document-leftovers §3); the islands build binds `window`, `self`, `globalThis`
// and `document` to these two objects in every module instrumentation-client imports and every SDK package's module
// (compiler/instrumentation.ts).
//
// The window is document-lite's `defaultView` (the global's members, `document`, the DOM interface objects); writes go
// to the global, as `window === globalThis` in a browser (`window.dataLayer = []` reaches gtag in an island). The
// document is document-lite plus what a loaded page answers: readyState "complete" (DOMContentLoaded and load already
// fired: an SDK that waits for them sees readyState and starts at once), referrer "", URL / location / domain, and
// elements an SDK creates beyond document-lite's: a `<script>` put in <head> / <body> loads and runs its src (the
// fetch and evaluation next/script uses natively: an SDK's lazily loaded extension, Segment's destinations, gtag.js),
// `<img>` is the islands' Image (a pixel beacon's request goes out), any other element is inert (an iframe, a link
// preload: nothing draws it; a dev warning names it once). Session replay and heatmaps record a DOM: there is none,
// so they record nothing (the vendor's native SDK records the native views: docs/REFERENCE.md "Session replay"): their
// document / window listeners of native UI events (taps, keys, focus, the page's scroll) are inert, as the events'
// targets are the runtime's elements, not a DOM's (rrweb's scroll observer called `target.matches`, Amplitude's click
// autocapture `Array.from(target.classList)`: an uncaught error per scroll / tap; instrumentation-browser-globals-fix).
import { CustomEvent, Event, EventTarget, defineEventHandlers } from "./events.js";
import { document } from "./document.js";
import { DOC_TYPES } from "../dom-element.js";

const g = globalThis;
const warned = new Set();
let pending = null;
// dev: each inert element / listener type once, the ones of a tick in one line (an SDK's init asks for a dozen)
const warnOnce = (what) => {
  if (warned.has(what) || g.process?.env?.NODE_ENV === "production") return;
  warned.add(what);
  if (pending) return void pending.push(what);
  pending = [what];
  setTimeout(() => {
    const all = pending;
    pending = null;
    console.warn(`next-native: ${all.join(", ")} (an analytics SDK's browser globals): inert natively, no DOM; events still go out (docs/REFERENCE.md "Analytics and monitoring SDKs")`);
  }, 0);
};

/** A `<script>` element: inserted into <head> / <body> with a src, it is fetched and run as a classic script (load /
 *  error events after); with inline text, the text runs. */
class ScriptElement extends EventTarget {
  constructor() {
    super();
    this.attrs = {};
    this.text = "";
    this.parentNode = null;
    this.async = true;
  }
  get tagName() { return "SCRIPT"; }
  get nodeName() { return "SCRIPT"; }
  get localName() { return "script"; }
  get nodeType() { return 1; }
  get src() { return this.attrs.src ?? ""; }
  set src(v) { this.attrs.src = String(v); }
  get type() { return this.attrs.type ?? ""; }
  set type(v) { this.attrs.type = String(v); }
  get textContent() { return this.text; }
  set textContent(v) { this.text = String(v); }
  get innerHTML() { return this.text; }
  set innerHTML(v) { this.text = String(v); }
  get isConnected() { return !!this.parentNode; }
  get ownerDocument() { return browserDocument; }
  get dataset() { return (this.$dataset ??= {}); }
  setAttribute(k, v) { this.attrs[String(k).toLowerCase()] = String(v); }
  getAttribute(k) { return this.attrs[String(k).toLowerCase()] ?? null; }
  hasAttribute(k) { return String(k).toLowerCase() in this.attrs; }
  removeAttribute(k) { delete this.attrs[String(k).toLowerCase()]; }
  remove() { this.parentNode = null; }
  appendChild(n) { if (n && typeof n.data === "string") this.text += n.data; return n; }
}
defineEventHandlers(ScriptElement.prototype, ["load", "error"]);

function insert(node, parent) {
  if (node instanceof ScriptElement) {
    if (node.parentNode) return node;
    node.parentNode = parent;
    added.push(node);
    const fire = (type) => { const e = new Event(type); e.isTrusted = true; node.dispatchEvent(e); };
    const { fetchScript, scriptKind } = globalThis.__nnScriptLoader; // islands.js's (shims/next-script.js)
    const kind = scriptKind(node.attrs);
    const what = "script " + (node.src || "(inline)");
    if (kind !== "classic") { if (kind === "module") warnOnce(`a module ${what}`); return node; }
    if (!node.src) { evaluate(node.text, node, what); return node; }
    fetchScript(node.src, node.attrs.integrity).then(
      (code) => { evaluate(code, node, what); fire("load"); },
      (e) => { console.warn(`next-native: ${what} did not load:`, e?.message ?? e); fire("error"); });
    return node;
  }
  if (node && node.$nnInert) return node;
  return null;
}

/** Runs a script an SDK added (its loader, an extension: vendor bundles wrap themselves in a function, defining no
 *  globals by `var`) with the same browser window and document as the SDK: `this`, `window`, `self`, `globalThis` and
 *  `document` (gtag.js reads `(this || self).document.cookie`), `document.currentScript` the element meanwhile. */
function evaluate(code, el, what) {
  const outer = document.currentScript;
  document.currentScript = el;
  try { (0, eval)(`(function (window, self, globalThis, document) {${code}\n}).call(__nnBrowserWindow, __nnBrowserWindow, __nnBrowserWindow, __nnBrowserWindow, __nnBrowserDocument)`); }
  catch (e) { console.warn(`next-native: ${what} threw:`, e); }
  finally { document.currentScript = outer; }
}

/** <head> / <body> as instrumentation code adds to them: scripts load, inert elements are accepted, the rest is
 *  document-lite's (a `<style>`). */
const container = (lite) => {
  const parent = new Proxy(lite, {
    get(t, k) {
      if (k === "appendChild" || k === "append" || k === "prepend") return (...nodes) => { let r; for (const n of nodes) r = insert(n, parent) ?? t[k](n); return r; };
      if (k === "insertBefore") return (n, ref) => insert(n, parent) ?? t.insertBefore(n, ref);
      if (k === "removeChild") return (n) => (n instanceof ScriptElement || n?.$nnInert ? (n.parentNode = null, n) : t.removeChild(n));
      // what document-lite's <head> / <body> lack reads undefined, as a missing member does on a DOM element (it throws
      // for island code, to name the fix)
      try { return Reflect.get(t, k); } catch { return undefined; }
    },
  });
  return parent;
};
let head = null, body = null;
const browserHead = () => (head ??= container(document.head));
const browserBody = () => (body ??= container(document.body));

/** An element nothing draws (iframe, link, meta, img outside a beacon…): attributes and listeners only. */
function inert(tag) {
  warnOnce(`document.createElement(${JSON.stringify(tag)})`);
  const el = new EventTarget();
  const attrs = {};
  return Object.assign(el, {
    $nnInert: true, tagName: String(tag).toUpperCase(), nodeName: String(tag).toUpperCase(), localName: String(tag).toLowerCase(), nodeType: 1,
    style: {}, dataset: {}, childNodes: [], children: [], parentNode: null, ownerDocument: browserDocument,
    setAttribute: (k, v) => { attrs[k] = String(v); }, getAttribute: (k) => attrs[k] ?? null, hasAttribute: (k) => k in attrs, removeAttribute: (k) => { delete attrs[k]; },
    appendChild: (n) => n, removeChild: (n) => n, insertBefore: (n) => n, remove() {}, querySelector: () => null, querySelectorAll: () => [],
    getBoundingClientRect: () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
  });
}

// the scripts SDK code added (`document.scripts`: gtag.js looks for its own); before any, one stands for the page's
// (the classic loader snippet inserts before `getElementsByTagName("script")[0]`)
const added = [];
let placeholder = null;
const scripts = () => (added.length ? [...added] : [(placeholder ??= Object.assign(new ScriptElement(), { parentNode: browserHead() }))]);

// the native UI events (dom-element.js DOC_TYPES and the rest of their kind); the window's focus / blur are the app's
const UI_TYPES = new Set([...DOC_TYPES, "keyup", "keypress", "contextmenu", "wheel", "scroll", "scrollend", "selectionchange",
  "mouseenter", "mouseleave", "pointerenter", "pointerleave", "dragstart", "drag", "dragend", "dragenter", "dragover", "dragleave", "drop"]);
const WINDOW_UI_TYPES = new Set([...UI_TYPES].filter((t) => t !== "focus" && t !== "blur"));
/** add / removeEventListener of `target` with the UI types inert. */
const listeners = (target, inert) => ({
  addEventListener(type, ...rest) {
    if (!inert.has(String(type))) return target.addEventListener(type, ...rest);
    warnOnce(`a "${type}" listener`);
  },
  removeEventListener(type, ...rest) { if (!inert.has(String(type))) return target.removeEventListener(type, ...rest); },
});
const documentListeners = listeners(document, UI_TYPES);

const OWN = {
  readyState: () => "complete",
  referrer: () => "",
  URL: () => g.location?.href ?? "",
  documentURI: () => g.location?.href ?? "",
  baseURI: () => g.location?.href ?? "",
  location: () => g.location,
  domain: () => g.location?.hostname ?? "",
  characterSet: () => "UTF-8",
  charset: () => "UTF-8",
  inputEncoding: () => "UTF-8",
  contentType: () => "text/html",
  defaultView: () => browserWindow,
  head: browserHead,
  body: browserBody,
  ownerDocument: () => null,
  scripts: () => scripts(),
  addEventListener: () => documentListeners.addEventListener,
  removeEventListener: () => documentListeners.removeEventListener,
  // the legacy event constructor (`createEvent("Event")` + `initEvent`): gtag.js dispatches its own events so
  createEvent: () => (kind) => {
    const e = /^customevents?$/i.test(String(kind)) ? new CustomEvent("") : new Event("");
    return Object.assign(e, {
      initEvent(type, bubbles, cancelable) { Object.assign(this, { type: String(type), bubbles: !!bubbles, cancelable: !!cancelable }); },
      initCustomEvent(type, bubbles, cancelable, detail) { this.initEvent(type, bubbles, cancelable); Object.defineProperty(this, "detail", { value: detail ?? null, configurable: true }); },
    });
  },
  childNodes: () => [document.documentElement],
  prerendering: () => false,
  createElement: () => (tag) => {
    const t = String(tag).toLowerCase();
    if (t === "script") return new ScriptElement();
    if (t === "img") return new g.Image();
    try { return document.createElement(tag); } catch { return inert(t); }
  },
  createElementNS: () => (ns, tag) => { try { return document.createElementNS(ns, tag); } catch { return inert(tag); } },
  getElementsByTagName: () => (name) => {
    const t = String(name).toLowerCase();
    return t === "head" ? [browserHead()] : t === "body" ? [browserBody()] : t === "html" ? [document.documentElement] : t === "script" ? scripts() : [];
  },
};

/** document-lite with a loaded page's answers (above). */
export const browserDocument = new Proxy(document, {
  get(t, k, r) { return Object.hasOwn(OWN, k) ? OWN[k]() : Reflect.get(t, k, t); },
  has(t, k) { return Object.hasOwn(OWN, k) || k in t; },
  set(t, k, v) { return Reflect.set(t, k, v, t); },
});

const view = document.defaultView;
const windowListeners = listeners(view, WINDOW_UI_TYPES);
/** The window: document-lite's defaultView, its `document` the one above; writes go to the global object. */
export const browserWindow = new Proxy(view, {
  get(t, k, r) {
    if (k === "document") return browserDocument;
    if (k === "window" || k === "self" || k === "globalThis" || k === "top" || k === "parent" || k === "frames") return browserWindow;
    return k === "addEventListener" || k === "removeEventListener" ? windowListeners[k] : Reflect.get(t, k);
  },
  has(t, k) { return k in t; },
  // (not `document`: the global keeps none)
  set(t, k, v) { if (k !== "document") g[k] = v; return true; },
  defineProperty(t, k, d) { return Reflect.defineProperty(g, k, d); },
  deleteProperty(t, k) { return delete g[k]; },
});
