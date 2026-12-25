// `document` without a DOM tree: the parts client code uses on the document without checking for a DOM first. Islands
// have no `document` (`typeof document` is "undefined" in their bundle, so DOM checks take their no-DOM paths); the
// islands bundle rewrites `document.<member>` to this object instead, for the members web/document-members.js lists (the
// table the DOM scan reads too; islands.ts DOCUMENT_LITE). The cookies are the app
// server's, from the native store that the RSC requests and fetch() share (HttpOnly ones hidden, as in a browser):
// shadcn's sidebar keeps its state in one. Document events are the window's (visibilitychange, from the app's
// lifecycle, reaches both, as it bubbles in a browser); events only a DOM fires (keydown, selectionchange) never come.
// Elements are found by id among those islands rendered. A download link (`a = document.createElement("a"); a.href =
// "data:text/csv,…"; a.download = name; document.body.appendChild(a); a.click()`) hands the file to the native share
// sheet, as a download on a phone's browser does: only `<a>` elements, and `document.body` only adds and removes them.
// `document.documentElement` is <html> for theming: its class list and attributes go to every native document
// (`__nnWeb.setRootTheme`, NNDocument.setRootTheme), as a theme toggle (`classList.toggle("dark")`) or a UI kit's color
// scheme (Mantine: `setAttribute("data-mantine-color-scheme", "dark")`) does on the web; `document.body`'s attributes
// too (react-remove-scroll's `body[data-scroll-locked]`), both as `"html <name>"` / `"body <name>"` with "=" + the value
// (an empty value is an attribute, as `[data-x]` matches it) or "" (removed): attributeSync. Of its `style`, only
// `colorScheme` is kept (`style="color-scheme: dark"`, as next-themes' enableColorScheme sets it): web islands' pages
// take it; and `overflow`, on it or on <body>, is a scroll lock (lockStyle); other style writes are ignored.
// Its scroll position and sizes are the page's (scrollTop, scrollLeft, scrollHeight, scrollWidth, clientHeight,
// clientWidth, scrollTo/scroll/scrollBy: web/window.js), as is `document.scrollingElement` (it); its other geometry and
// its children are not here: the DOM scan counts those uses (dom.ts ROOT_MEMBERS).
// `document.head` is the shown page's head as Chrome's document has it (native keeps it inert, never shown: the route's
// metadata, the layout's <head>, React's hoisted <title> / <meta> / <link>): read-only elements with their attributes,
// found by `document.head.querySelector`, `document.querySelector(All)` (with the inert elements Chrome keeps in
// <body>: metadata streamed after the shell, inline <script> / <style>) and `getElementById`; `document.title` reads
// and sets its <title> (a navigation brings the next route's, as Next's metadata replaces it on the web).
import { stylesChanged } from "./style-epoch.js";
import { DOM_FIXES, domGap } from "../dom-errors.js";
import { registerDOMReceiver } from "../safety-net.js";
import { createTreeWalker, dataset, DOC_TYPES, focused, nodeList, syncDocumentEvents, tokenList } from "../dom-element.js";
import { dispatchPath, DOMException, Event, EventTarget, onListen, onUnlisten } from "./events.js";
import { ATTRIBUTE_PROPS, attribute, boxSize, readRect, classCollection, decodeHTML, domRect, ifNeeded, matchesSelector, op, runtime, scrollOptions, viewRect } from "../forms.js";
import { appFocused, observe, rootScroll, visibilityState } from "./window.js";
import { attributeChanged, observing } from "./mutation-observer.js";
import { blobBytes, objectURLs } from "./blob.js";
import { btoa } from "./encoding.js";
import { HEAD_QUERY } from "./document-members.js";
import { isMarkup, markup } from "./body-markup.js";

const g = globalThis;
function setRootTheme(name, value) {
  stylesChanged();
  g.__nnWeb?.setRootTheme?.(name, value);
}
let fontSet = null, selection = null;
function fontFaceSet() {
  const set = new EventTarget();
  const ready = Promise.resolve(set);
  return Object.assign(set, { status: "loaded", size: 0, ready, onloading: null, onloadingdone: null, onloadingerror: null,
    check: () => true, load: () => Promise.resolve([]), has: () => false, forEach() {}, add() { return set; }, delete: () => false, clear() {},
    values: () => [][Symbol.iterator](), [Symbol.iterator]: () => [][Symbol.iterator]() });
}
function noSelection() {
  return { anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0, isCollapsed: true, rangeCount: 0, type: "None", direction: "none",
    getRangeAt() { throw new DOMException("Failed to execute 'getRangeAt' on 'Selection': 0 is not a valid index.", "IndexSizeError"); },
    removeAllRanges() {}, empty() {}, collapse() {}, collapseToStart() {}, collapseToEnd() {}, addRange() {}, removeRange() {},
    selectAllChildren() {}, setBaseAndExtent() {}, extend() {}, modify() {}, containsNode: () => false, deleteFromDocument() {},
    toString: () => "" };
}

export const document = {
  // a node as the DOM's document is one (npm-dom-lite-members: the `ownerDocument` / `getRootNode()` of every island
  // node, so libraries reach the window, the root and the focus through it)
  $nnLite: "document",
  nodeType: 9,
  nodeName: "#document",
  ownerDocument: null,
  compatMode: "CSS1Compat", // standards mode, as every Next page (<!DOCTYPE html>)
  parentNode: null,
  parentElement: null,
  isConnected: true,
  getRootNode() { return document; },
  // whether `n` is in the page: the document's own elements, and an island's while it is mounted
  contains(n) { return n === document || n === document.documentElement || n === document.body || n === document.head || isPageNode(n); },
  // the window as `defaultView` (one object): the global's members, plus the DOM classes `instanceof` tests
  get defaultView() { return view || (view = windowView()); },
  // whether the app has the system's focus (HTML: the top-level browsing context's), as Chrome's goes false on blur
  // (another app or the app switcher over it) and back on focus; the window's focus / blur events say when it changes
  hasFocus() { observe("lifecycle"); return appFocused() && visibilityState() === "visible"; },
  currentScript: null, // a next/script script's element while it runs (shims/next-script.js)
  // the `<script>` next/script appends to <body> (shims/next-script.js), as the inert ones (headNode)
  $nnScript(attrs, text) { return headNode({ tag: "script", attrs, text }, bodyParent); },
  get cookie() { return g.__nnWeb.cookies?.() ?? ""; },
  set cookie(value) { g.__nnWeb.setCookie?.(String(value)); },
  // the window's Location (HTML: `document.location === window.location`; set, it navigates as `location.href = v`),
  // and the URL members the DOM derives from it (a next/script script reads `document.location.host`: DataDome's tags.js)
  get location() { return g.location ?? null; },
  set location(v) { if (g.location) g.location.href = String(v); },
  get URL() { return g.location?.href ?? "about:blank"; },
  get documentURI() { return this.URL; },
  get domain() { return g.location?.hostname ?? ""; },
  // no document led here: an app opens no page from another one (Chrome's for a page opened without one, its value for
  // the whole visit: Next's client navigations keep it), as the analytics SDKs' document says (web/browser.js)
  referrer: "",
  get visibilityState() { observe("lifecycle"); return visibilityState(); },
  get hidden() { return this.visibilityState === "hidden"; },
  // a video's fullscreen (native presents it: requestFullscreen / webkitEnterFullscreen in forms.js, or the controls'
  // button: its fullscreenchange in dom-element.js segment names the video): the element, until it leaves
  get fullscreenElement() { const el = g.__nnFullscreenRequest; return el && (op("media", el.nnId, {}) || {}).fullscreen ? el : null; },
  get fullscreenEnabled() { return true; },
  // Pointer Lock (a mouse's): a phone has none, as Chrome on Android (no element holds it; exiting does nothing)
  pointerLockElement: null,
  exitPointerLock() {},
  // the document's fonts (CSS Font Loading §4): native has loaded the app's fonts before a page shows, so the set is
  // "loaded" and `ready` settled; no loading events come (UI SDK re-positions popups on `loadingdone`; ui-sdk-real-core)
  get fonts() { return fontSet || (fontSet = fontFaceSet()); },
  // the document's selection: islands have no text selection outside fields (a field's is its selectionStart / End),
  // so none, as Chrome's while nothing is selected (UI SDK reads it to restore a caret on focus return; ui-sdk-real-core)
  getSelection() { return selection || (selection = noSelection()); },
  exitFullscreen() {
    const el = this.fullscreenElement;
    if (!el) return Promise.reject(new TypeError("Failed to execute 'exitFullscreen' on 'Document': Document not active"));
    op("media", el.nnId, { do: "exitFullscreen" });
    return Promise.resolve();
  },
  // the first <title>'s text, white space collapsed (head first, then <body>); set: that <title>'s text, or a new one
  // in the head (no native title bar shows it)
  get title() {
    const t = headItems().all.find((n) => n.localName === "title");
    return t ? t.textContent.replace(/[\t\n\f\r ]+/g, " ").trim() : "";
  },
  set title(v) {
    const first = clientTitles()[0]?.el;
    if (first) { first.textContent = String(v); return; }
    if (!op("setTitle", 0, String(v))) localTitle = String(v);
  },
  head: headElement(),
  // Only runtime sheets have a CSSOM. Keep the owner lookup in document order.
  get styleSheets() {
    // Until a caller retains this live list, text-only edits need no sheet objects.
    return styleSheets ??= nodeList([...added.before, ...added.after, ...added.body].map((el) => el.sheet));
  },
  // its listeners of a native UI event (a tap's, a key's, focus: dom-element.js DOC_TYPES) are its own list, in Chrome's
  // order between the window's (window capture, document capture, the path, React's handlers, document bubbling,
  // window bubbling: a React handler's stopPropagation stops the window's bubbling listeners, not the document's, as
  // React's root is the document); its other listeners are the global's (visibilitychange: one dispatch reaches both)
  addEventListener: (type, ...rest) => (DOC_TYPES.has(String(type)) ? EventTarget.prototype.addEventListener.call(document, type, ...rest) : g.addEventListener(type, ...rest)),
  removeEventListener: (type, ...rest) => (DOC_TYPES.has(String(type)) ? EventTarget.prototype.removeEventListener.call(document, type, ...rest) : g.removeEventListener(type, ...rest)),
  // an event dispatched on the document (`el.ownerDocument.dispatchEvent`) reaches its listeners, then the window's
  dispatchEvent: (e) => {
    if (!(e instanceof Event) || !DOC_TYPES.has(e.type)) return g.dispatchEvent(e);
    if (e.eventPhase !== 0) return EventTarget.prototype.dispatchEvent.call(document, e); // its InvalidStateError
    dispatchPath(document, e, [g]);
    return !e.defaultPrevented;
  },
  // an element islands rendered, by its id (`document.querySelector("#voting-form")?.requestSubmit()`): the host
  // instance, with forms.js's DOM-like members; other selectors find nothing natively (a dev warning says so)
  // An element of the page that no island rendered (a layout's `<div id="modal-root" />`): a handle a portal can
  // target (react-dom shim createPortal: Nextgram's modal), found in the shown pages' documents (native, "elementById")
  // Several islands' elements with the id (a page below in the native navigation stack rendered it too: each page is
  // its own document in Chrome): the shown page's (native: the top-most page holding one, "topmost"), else the first.
  getElementById(id) {
    const instances = runtime.host && runtime.host.instances;
    if (!instances) return headItems().all.find((n) => n.attrs.id === String(id)) ?? null;
    // (its id attribute: `el.id = …` / setAttribute write it, React's props hold the rendered one)
    let first = null, more = null;
    for (const inst of instances.values()) {
      if (!inst.props || attribute(inst, "id") !== id) continue;
      if (!first) first = inst; else (more ??= [first]).push(inst);
    }
    if (more) { const top = op("topmost", 0, more.map((i) => i.nnId)); return more.find((i) => i.nnId === top) ?? first; }
    if (first) return first;
    for (const m of measuring) if (m.id === String(id)) return m;
    const built = markup.byId(String(id)); // (one a script built into <body> / <head>: body-markup.js)
    if (built) return built;
    const found = op("elementById", 0, String(id));
    if (found?.stable && found.node < 0) return stablePageElement(String(id), found);
    return found ? pageElement(String(id), found.tag) : headItems().all.find((n) => n.attrs.id === String(id)) ?? null;
  },
  // a TreeWalker over the elements an island rendered (Radix FocusScope / NavigationMenu find tabbables so)
  createTreeWalker,
  // (a fragment would hold nodes moved out of an island's elements, which natively only React places)
  createDocumentFragment() { throw domGap("next-native: document.createDocumentFragment() is not available in native client components. " + DOM_FIXES); },
  // `<a>` (a download link), `<style>`: a run-time stylesheet once it is in <head> or <body> (styleElement), a
  // `<span>` / `<div>` that measures text (measureElement), and a `<canvas>` without a 2D context (contextlessCanvas)
  createElement(tag) {
    const t = String(tag).toLowerCase();
    if (t === "style") return styleElement();
    if (t === "span" || t === "div") return measureElement(t);
    if (t === "canvas") return contextlessCanvas();
    if (t === "meta") return markup.create(t); // (into <head>: inert, as a viewport meta is natively; body-markup.js)
    if (t !== "a") throw domGap(`next-native: document.createElement(${JSON.stringify(tag)}) is not available in native client components (only "a", for downloads, "style", "span" / "div" to measure text, and a "canvas" without a 2D context)`);
    return anchor();
  },
  // an SVG `<g>` that reads a transform list (svgTransformElement: d3-interpolate's interpolateTransformSvg)
  createElementNS(ns, tag) {
    if (ns === SVG_NS && String(tag) === "g") return svgTransformElement("g");
    throw domGap(`next-native: document.createElementNS(${JSON.stringify(ns)}, ${JSON.stringify(tag)}) is not available in native client components (only an SVG "g" to read a transform). ` + DOM_FIXES);
  },
  // the element a touch at (x, y) would target (CSS px of the viewport; native's hit test, the shape under it in an
  // svg: "elementAt", innermost first): the nearest one an island rendered, else <body>; null outside the viewport, as
  // Chrome's (recharts' item tooltip follows a finger so, dnd libraries find the drop target)
  elementFromPoint(x, y) {
    x = Number(x); y = Number(y);
    if (!(x >= 0 && y >= 0 && x < g.innerWidth && y < g.innerHeight)) return null;
    const instances = runtime.host && runtime.host.instances;
    for (const id of op("elementAt", 0, { x, y }) || []) {
      const el = instances && instances.get(id);
      if (el && el.nnId === id) return el;
    }
    return document.body;
  },
  // a text node for a run-time <style> (the bundlers' CSS helper: style-inject, vaul's and sileo's __insertCSS,
  // `style.appendChild(document.createTextNode(css))`): its child, whose text (now and later) is the sheet's; the DOM
  // scan passes only that use (dom.ts styleText; runtimeSheetText: one a module's body runs)
  createTextNode: (data) => textNode(data),
  // `document.getElementsByTagName("head")[0]` (the same helpers' fallback for `document.head`): <head>, <html>,
  // <body>, else what querySelectorAll(tag) finds (a static list with HTMLCollection's item / namedItem, its liveness aside)
  getElementsByTagName(tag) {
    const t = String(tag).toLowerCase();
    return collection(t === "head" ? [document.head] : t === "html" ? [document.documentElement] : t === "body" ? [document.body] : [...document.querySelectorAll(t)]);
  },

  // what a download link needs, and <body>'s classes (shadcn's active theme: `theme-blue`), which restyle every native
  // document's <body> (NNDocument.setRootTheme "body-class"); anything else on body is DOM use (the scan reports it;
  // this names the fixes)
  // `body.style.overflow = "hidden"` is a modal's or a drawer's scroll lock: the page stops taking pans (scrollLock);
  // other style properties are kept and do nothing
  // <body> as document.activeElement (nothing focused): an element without attributes that contains nothing JS rendered
  // `body.scrollTop` / `scrollLeft` are 0 and setting them does nothing, as in Chrome's standards mode (the page scrolls
  // the root: `document.documentElement.scrollTop || document.body.scrollTop` reads the root's)
  // its attributes (`setAttribute`, `dataset`) restyle every native document's <body> (`body[data-scroll-locked]`)
  // markup a script builds into it (`insertAdjacentHTML`, an element of that markup appended: DataDome's challenge box)
  // shows over the screen in a page native keeps in step (body-markup.js)
  body: new Proxy(Object.defineProperties({ appendChild: (child) => (isMeasure(child) ? (measuring.add(child), child) : isStyle(child) ? insertStyle(child, bodyParent, null) : isMarkup(child) ? markup.insert(child, null) : child),
    removeChild: (child) => (isMarkup(child) ? markup.remove(child) : isStyle(child) || isMeasure(child) ? (child.remove(), child) : child), style: lockStyle("body"),
    insertAdjacentHTML: (where, text) => markup.insertAdjacentHTML(where, text),
    insertAdjacentElement: (where, el) => { if (!isMarkup(el)) throw domGap("next-native: `document.body.insertAdjacentElement` takes only elements a script built (insertAdjacentHTML's) in native client components. " + DOM_FIXES); return markup.insertAdjacentElement(where, el); },
    get scrollTop() { return 0; }, set scrollTop(v) {}, get scrollLeft() { return 0; }, set scrollLeft(v) {},
    tagName: "BODY", nodeName: "BODY", localName: "body", nodeType: 1, $nnLite: "body", isConnected: true,
    get ownerDocument() { return document; }, get parentNode() { return document.documentElement; }, get parentElement() { return document.documentElement; },
    getRootNode: () => document,
    // a node's tree members with nothing of JS's in them (floating-ui's getParentNode reads `assignedSlot` first)
    nnId: undefined, fiber: null, $up: null, // no island element (forms.js / computed-style.js test for these; hostParent: none)
    // what a document listener reads on its event's target, <body> for a tap on the page (dom-element.js nativeTarget):
    // react-hotkeys-hook's form-tag check reads `role` (Chrome: null, no role attribute), editors `isContentEditable`
    role: null, isContentEditable: false,
    get id() { return this.getAttribute("id") ?? ""; }, set id(v) { this.setAttribute("id", v); },
    assignedSlot: null, shadowRoot: null, previousSibling: null, nextSibling: null, previousElementSibling: null, nextElementSibling: null,
    firstChild: null, lastChild: null, firstElementChild: null, lastElementChild: null, childElementCount: 0, children: [], childNodes: [],
    // the page's box (an app's <body> has no margin: Tailwind's preflight): the root's sizes and rect (floating-ui's
    // viewport and document rects)
    get clientWidth() { return rootScroll.clientWidth; }, get clientHeight() { return rootScroll.scrollHeight; },
    get scrollWidth() { return rootScroll.scrollWidth; }, get scrollHeight() { return rootScroll.scrollHeight; },
    get offsetWidth() { return rootScroll.clientWidth; }, get offsetHeight() { return rootScroll.scrollHeight; },
    // where an offsetParent walk ends (`for (e = el; e; e = e.offsetParent) y += e.offsetTop`): CSSOM View's <body>
    offsetParent: null, offsetTop: 0, offsetLeft: 0, clientTop: 0, clientLeft: 0,
    getBoundingClientRect: () => document.documentElement.getBoundingClientRect(),
    // the page's elements are in <body>: an island's while it is mounted (floating-ui's `contains(floating, active)`)
    matches: () => false, closest: () => null, contains(n) { return n === document.body || isPageNode(n); }, focus() {}, blur() {},
    // its own listeners, on every event's path between the target and <html> (dom-element.js documentCapture /
    // documentBubble): a page-wide keydown handler (Vela's company-code form: Enter submits) hears a field's keys
    // (`this`, never the text `document.body` before a comma or parenthesis: the islands build rewrites that,
    // dom.ts downloadLinks)
    addEventListener(type, ...rest) { EventTarget.prototype.addEventListener.call(this, type, ...rest); },
    removeEventListener(type, ...rest) { EventTarget.prototype.removeEventListener.call(this, type, ...rest); },
    dispatchEvent(e) {
      const body = this;
      if (!(e instanceof Event) || e.eventPhase !== 0) return EventTarget.prototype.dispatchEvent.call(body, e); // its errors
      dispatchPath(body, e, [document.documentElement, document, g]);
      return !e.defaultPrevented;
    },
    // the shown page's markup (native serializes its tree: formOp "html", DOM/NNHTMLSerializer; inert elements left out)
    get innerHTML() { return nativeHTML(0, { root: "body" }); }, get outerHTML() { return nativeHTML(0, { root: "body", outer: true }) || "<body></body>"; },
    set innerHTML(v) { markupWrite("document.body.innerHTML"); }, set outerHTML(v) { markupWrite("document.body.outerHTML"); } },
    { ...Object.getOwnPropertyDescriptors(bodyClasses()), ...(({ attrs, ...members }) => Object.getOwnPropertyDescriptors(members))(attributeSync("body")) }), {
    get(t, k) {
      if (k in t || typeof k === "symbol") return t[k];
      if (/^on[a-z]+$/.test(k)) return null; // its handler attributes, null as in Chrome (what hasListeners reads)
      throw domGap(`next-native: \`document.body.${k}\` is not available in native client components. ` + DOM_FIXES);
    },
  }),
  documentElement: rootElement(),
  // the root: the page's scroll position (web/window.js rootScroll)
  get scrollingElement() { return document.documentElement; },
  // Native gives an island instance or the negative node number of a server element.
  // With no native answer, retain the event fallback for older hosts.
  get activeElement() {
    const id = g.__nn && g.__nn.formOp ? Number(g.__nn.formOp("activeElement", 0, "")) || 0 : 0;
    if (id < 0) {
      // The focused row may have no HTML id. Reuse its selector handle, or ask for
      // just its ancestor chain. Older shells can return more than one matching row.
      const saved = cachedPageNode(id);
      if (saved && saved.localName !== "html" && saved.localName !== "body") return saved;
      const row = op("query", id)?.find(([node]) => node === id);
      return row ? stablePageElement(row[3].id ?? "", { node: id, tag: row[1] }) : document.body;
    }
    const el = id ? runtime.host && runtime.host.instances.get(id) : focused.el;
    return el && runtime.host && runtime.host.instances.get(el.nnId) === el ? el : document.body;
  },
  // the head's and the inert <body> elements first (title, meta, link, script, style), then the shown page's (pageQuery)
  // (then the elements a script built into <body>: body-markup.js; `html` / `head` / `body`: the document's own)
  querySelector(selector) {
    const byId = /^#([\w-]+)$/.exec(String(selector).trim());
    if (byId) return document.getElementById(byId[1]);
    const root = /^\s*(html|head|body)\s*$/i.exec(String(selector));
    if (root) return { html: document.documentElement, head: document.head, body: liteBody }[root[1].toLowerCase()];
    return headItems().all.find((n) => matchesSelector(n, selector)) ?? markup.query(selector, false, "body")[0]
      ?? (HEAD_QUERY.test(selector) ? null : pageQuery(selector, false)[0] ?? null);
  },
  querySelectorAll: (selector) => [...headItems().all.filter((n) => matchesSelector(n, selector)), ...markup.query(selector, true, "body"),
    ...(HEAD_QUERY.test(selector) ? [] : pageQuery(selector, true))],
};
registerDOMReceiver(document, "#document");
// host-config.js's way to an island's <style> (not enumerable: not a document member)
Object.defineProperty(document, "$nnIslandStyle", { value: (inst, gone) => islandStyle(inst, gone) });
// native learns the types its own listeners and the window's take (dom-element.js syncDocumentEvents)
onListen(document, syncDocumentEvents);
onUnlisten(document, syncDocumentEvents);
onListen(document.documentElement, syncDocumentEvents);
onUnlisten(document.documentElement, syncDocumentEvents);
const liteBody = document.body;
markup.roots(liteBody, document.head); // (`liteBody`: the islands build would write the text `document.body,` as __nnDocument's)
onListen(liteBody, syncDocumentEvents);
onUnlisten(liteBody, syncDocumentEvents);
// Touch Events' handler attributes, as Chrome on Android has them (`"ontouchstart" in document.documentElement` is how
// libraries tell a touch screen; native sends a finger's touch events: dom-element.js)
for (const t of ["ontouchstart", "ontouchmove", "ontouchend", "ontouchcancel"]) { document[t] = null; document.documentElement[t] = null; }

/** An element an island rendered and has mounted (or a text node of one), or an event's target in one's server
 *  children (dom-element.js nativeTarget). */
const isPageNode = (n) => !!n && typeof n === "object" && typeof n.nnId === "number" && (n.$nnServer ? isPageNode(n.$up) : !!n.fiber && n.isConnected === true);

/** `document.defaultView`: the global object's members (it inherits them; event listeners go to the global itself), and
 *  as members the DOM interface objects a native island's `instanceof` can answer (`win.HTMLElement`, `win.Node`: forms.js
 *  __nnDomClass), `win.document` and `win.window` / `self` / `top` / `parent` this object. The global itself has no DOM
 *  classes and no `document`, so `defaultView === window` is false: a `typeof HTMLElement`, `typeof ShadowRoot` or
 *  `window.document && …` check keeps its no-DOM path (island-document-leftovers §3). */
let view = null;
const DOM_CLASS = /^(?:(?:HTML|SVG)\w*Element|Element|Node|Text|Document|DocumentFragment|ShadowRoot|CharacterData)$/;
function windowView() {
  const own = Object.create(g, {
    document: { get: () => document },
    addEventListener: { value: (...a) => g.addEventListener(...a), writable: true, configurable: true },
    removeEventListener: { value: (...a) => g.removeEventListener(...a), writable: true, configurable: true },
    dispatchEvent: { value: (e) => g.dispatchEvent(e), writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "Window" },
  });
  // a top-level browsing context: its window, self, top, parent and frames are itself, no frame element holds it
  // (floating-ui's getFrameElement: `win.parent && Object.getPrototypeOf(win.parent) ? win.frameElement : null`)
  const SELF = new Set(["window", "self", "globalThis", "top", "parent", "frames"]);
  const proxy = new Proxy(own, {
    get: (t, k, r) => (SELF.has(k) ? proxy : k === "frameElement" ? null : typeof k === "string" && DOM_CLASS.test(k) ? g.__nnDomClass(k) : Reflect.get(t, k, r)),
    has: (t, k) => (typeof k === "string" && DOM_CLASS.test(k)) || k in t,
  });
  return proxy;
}


/** The shown page's head and inert <body> elements (formOp "head", the top page's), as element objects; without a
 *  native page (tests), only a title set here. */
let localTitle = "";
const headParent = { localName: "head", attrs: {}, $up: null };
const bodyParent = { localName: "body", attrs: {}, $up: null };
// React DOM inserts new titles before older ones. A single filtered query supplies
// the attached titles and their ancestors on the shown page, excluding parked routes.
function clientTitles() {
  const host = runtime.host;
  if (!host?.titles?.size) return [];
  const rows = op("query", 0, { any: [{ t: "title" }] }) || [];
  const active = new Map(), excluded = [];
  // React hides only the topmost host nodes of an Activity. Their descendants
  // stay attached and both native queries still return them.
  for (const [id, tag, up, attrs] of rows) {
    const skip = excluded[up] || tag === "svg" || host.isHidden(id);
    excluded.push(skip);
    if (tag === "title" && !skip) active.set(id, attrs);
  }
  const found = [];
  for (const el of host.titles) {
    const attrs = active.get(el.nnId);
    if (attrs && el.props.itemProp == null) found.push({ el, attrs });
  }
  return found.reverse();
}
function headItems() {
  const r = op("head", 0) || { head: localTitle ? [{ tag: "title", attrs: {}, text: localTitle }] : [], body: [] };
  const head = [...added.before, ...r.head.map((n) => headNode(n, document.head)), ...added.after, ...markup.head];
  const titles = clientTitles();
  if (titles.length) {
    const i = head.findIndex((n) => n.localName === "title");
    head.splice(i < 0 ? head.length : i, 0, ...titles.map(({ el, attrs }) =>
      headNode({ tag: "title", attrs, text: el.textContent }, document.head)));
  }
  const body = [...r.body.map((n) => headNode(n, bodyParent)), ...added.body];
  return { head, all: [...head, ...body] };
}
const reflected = (name, url) => ({ get() { const v = this.attrs[name] ?? ""; return url && v ? new URL(v, g.location?.href ?? "http://localhost/").href : v; } });
const DOM_STRING_MAP = Object.create(Object.prototype, { [Symbol.toStringTag]: { value: "DOMStringMap" } });
const headProto = Object.create(Object.prototype, {
  nodeType: { value: 1 },
  tagName: { get() { return this.localName.toUpperCase(); } },
  nodeName: { get() { return this.localName.toUpperCase(); } },
  id: reflected("id"), name: reflected("name"), content: reflected("content"), rel: reflected("rel"), media: reflected("media"),
  type: reflected("type"), property: reflected("property"), charset: reflected("charset"), href: reflected("href", true),
  src: reflected("src", true),
  text: { get() { return this.textContent; } },
  // data-* attributes (a next/script element's `document.currentScript.dataset.domain`); read-only here
  dataset: { get() { const d = {}; for (const k in this.attrs) if (k.startsWith("data-")) d[k.slice(5).replace(/-([a-z])/g, (m, c) => c.toUpperCase())] = this.attrs[k]; return Object.assign(Object.create(DOM_STRING_MAP), d); } },
  innerText: { get() { return this.localName === "title" ? this.textContent : ""; } },
  parentElement: { get() { return this.$up; } },
  parentNode: { get() { return this.$up; } },
  isConnected: { value: true },
  children: { get() { return []; } },
  childElementCount: { value: 0 },
  // attributes: read; a write changes this object only (the head is the server's, rendered again by a navigation)
  getAttribute: { value(n) { return this.attrs[String(n).toLowerCase()] ?? null; } },
  hasAttribute: { value(n) { return String(n).toLowerCase() in this.attrs; } },
  getAttributeNames: { value() { return Object.keys(this.attrs); } },
  setAttribute: { value(n, v) { this.attrs[String(n).toLowerCase()] = String(v); } },
  removeAttribute: { value(n) { delete this.attrs[String(n).toLowerCase()]; } },
  matches: { value(selector) { return matchesSelector(this, selector); } },
  closest: { value(selector) { for (let e = this; e; e = e.$up) if (matchesSelector(e, selector)) return e; return null; } },
});
/** getElementsByTagName's HTMLCollection: `item(i)`, `namedItem(id or name)` (a static list) */
const collection = (list) => Object.defineProperties(list, { item: { value: (i) => list[i >>> 0] ?? null },
  namedItem: { value: (n) => list.find((e) => e.getAttribute?.("id") === String(n)) ?? list.find((e) => e.getAttribute?.("name") === String(n)) ?? null } });
function headNode(n, up) {
  const attrs = {}; // (in the element's order: `order`, as JSON objects do not keep it)
  for (const k of n.order || Object.keys(n.attrs || {})) if (n.attrs && k in n.attrs) attrs[k] = n.attrs[k];
  return Object.assign(Object.create(headProto), { localName: n.tag, attrs, textContent: n.text || "", $up: up });
}
/** `document.head`: its elements (read-only, as above); adding to it needs a DOM. */
function headElement() {
  const of = (tag) => collection(headItems().head.filter((n) => n.localName === String(tag).toLowerCase() || tag === "*"));
  return new Proxy(Object.defineProperties({ localName: "head", attrs: {}, props: {}, $up: null, nodeType: 1, tagName: "HEAD", nodeName: "HEAD",
    isConnected: true, getAttribute: () => null, hasAttribute: () => false,
    querySelector: (selector) => headItems().head.find((n) => matchesSelector(n, scoped(selector))) ?? null,
    querySelectorAll: (selector) => headItems().head.filter((n) => matchesSelector(n, scoped(selector))),
    getElementsByTagName: of,
    // a run-time `<style>` goes in (styleElement), and a <meta> a script made (inert: body-markup.js); other elements
    // stay the server's
    appendChild: (n) => (isMarkup(n) ? markup.insert(n, null, true) : insertStyle(n, headParent, null)),
    append: (...nodes) => { for (const n of nodes) insertStyle(n, headParent, null); },
    prepend: (...nodes) => { const first = headItems().head[0] ?? HEAD_START; for (const n of nodes) insertStyle(n, headParent, first); },
    insertBefore: (n, ref) => insertStyle(n, headParent, ref ?? null),
    removeChild: (n) => { if (isMarkup(n)) return markup.remove(n, true); if (isStyle(n) && n.$up) n.remove(); return n; },
    contains(n) { return n === this || (!!n && n.$up === this); },
    matches: (selector) => matchesSelector(headParent, selector) }, {
    innerHTML: { get() { return headHTML(); }, set() { markupWrite("document.head.innerHTML"); } },
    outerHTML: { get() { return "<head>" + headHTML() + "</head>"; }, set() { markupWrite("document.head.outerHTML"); } },
    children: { get() { return headItems().head; } },
    childElementCount: { get() { return headItems().head.length; } },
    firstElementChild: { get() { return headItems().head[0] ?? null; } },
    lastElementChild: { get() { return headItems().head.at(-1) ?? null; } },
    firstChild: { get() { return headItems().head[0] ?? null; } },
    lastChild: { get() { return headItems().head.at(-1) ?? null; } },
    parentElement: { get() { return document.documentElement; } },
  }), {
    get(t, k) {
      if (k in t || typeof k === "symbol") return t[k];
      throw domGap("next-native: `document.head` is read-only in native client components (its elements and queries). " + DOM_FIXES);
    },
  });
}

/** Run-time stylesheets: `<style>` elements a script creates (`document.createElement("style")`) and puts in <head>
 *  (append, prepend, insertBefore, `after` / `before` one of them) or <body>: UI SDK's bind-time rules, style-inject,
 *  react-toastify. Their CSS applies natively as a build sheet's (web/sheets.js files it; native "runtimeSheets" merges
 *  the entries into the style table and restyles), before passing a React commit to native or at the next microtask
 *  after a change (insertion, removal, text, `media`, insertRule). <head>'s are before the server's head elements (the build's stylesheets) when put before
 *  them (prepend, insertBefore the first) and after them otherwise; <body>'s after <head>'s. `sheet` is a CSSStyleSheet
 *  of its rules' text (`cssRules[i].cssText`, insertRule, deleteRule: Emotion's speedy mode). Other elements are not
 *  added (the head stays the server's). */
const added = { before: [], after: [], body: [] };
let styleSheets;
const isStyle = (n) => !!n && n.$nnStyle === true;
const HEAD_START = {}; // prepend into a <head> without elements: before the build's sheets still
const AFTER = (el) => ({ $after: el }); // right after one of them (`el.after(…)`), in its list
/** `:scope > x` of a head query: the head's children (every head element is one). */
const scoped = (selector) => String(selector).replace(/^\s*:scope\s*>\s*/, "");
function listOf(n) { return n.$up === bodyParent ? added.body : added.before.includes(n) ? added.before : added.after.includes(n) ? added.after : null; }
function insertStyle(n, parent, ref) {
  if (!isStyle(n)) {
    if (parent === headParent) throw domGap("next-native: `document.head` takes only <style> elements in native client components. " + DOM_FIXES);
    return n;
  }
  if (n.$up) detach(n);
  let list, at;
  if (parent === bodyParent) { list = added.body; at = isStyle(ref) && list.includes(ref) ? list.indexOf(ref) : list.length; }
  else if (isStyle(ref) && listOf(ref)) { list = listOf(ref); at = list.indexOf(ref); }
  else if (ref === HEAD_START) { list = added.before; at = 0; }
  else if (ref && ref.$after && listOf(ref.$after)) { list = listOf(ref.$after); at = list.indexOf(ref.$after) + 1; }
  else if (ref) { list = added.before; at = list.length; } // before a server element: before the build's sheets
  else { list = added.after; at = list.length; }
  list.splice(at, 0, n);
  n.$up = parent === bodyParent ? bodyParent : document.head;
  const offset = list === added.before ? 0 : added.before.length + (list === added.after ? 0 : added.after.length);
  styleSheets?.splice(offset + at, 0, n.sheet);
  windowName(n.attrs.id);
  sheetsChanged();
  return n;
}
/** `window[id]` of a run-time <style> with an id (HTML's named access on Window): goober finds its sheet as
 *  `window._goober` on every css() call, else it makes another. Only for a name the global does not have. */
function windowName(id) {
  if (!id || id in globalThis) return;
  Object.defineProperty(globalThis, id, { configurable: true, get: () => [...added.before, ...added.after, ...added.body].find((el) => el.attrs.id === id) });
}
function detach(n) {
  const list = listOf(n);
  if (list) list.splice(list.indexOf(n), 1);
  styleSheets?.splice(styleSheets.indexOf(n.sheet), 1);
  n.$up = null;
  n.$sheet = null;
  sheetsChanged();
}
function sheetsChanged() {
  if (runtime.flushSheets) return;
  // A commit can drain this batch early. Its queued callback must leave
  // a later batch alone, even when both were scheduled in the same turn.
  const flush = () => {
    if (runtime.flushSheets !== flush) return;
    runtime.flushSheets = null;
    flushSheets();
  };
  runtime.flushSheets = flush;
  queueMicrotask(flush);
}
let serverStyles = [];
/** The installed Flight document replaces the previous route's styles. Keep script
 *  insertions separate so CSSOM writes and removals rebuild the same cascade. */
export function setServerStyles(styles) {
  // A framework error page can include a default style even in a release
  // with the parser pruned. Skip both installation and retirement in that case.
  if (!("runtimeEntries" in require("./sheets.js"))) return;
  serverStyles = styles.map((n) => ({ css: n.text, media: n.attrs?.media ?? "", before: false }));
  sheetsChanged();
}
function flushSheets() {
  // (the table's cascade: none from a binary before run-time sheets, or without a table; none yet while the islands
  // bundle loads, before the app's first page: a sheet a module's body inserts (sileo's, vaul's __insertCSS) waits
  // for the first island's mount: islands.js calls __nnSheetsRetry)
  const cascade = op("styleCascade", 0);
  if (!cascade) { g.__nnSheetsRetry = sheetsChanged; return; }
  const sheets = [...added.before.map((el) => [el, true]), ...added.after.map((el) => [el, false]), ...added.body.map((el) => [el, false])]
    .map(([el, before]) => ({ css: sheetText(el), before, media: el.attrs.media ?? "" }));
  if (serverStyles.length) sheets.splice(added.before.length, 0, ...serverStyles);
  op("runtimeSheets", 0, require("./sheets.js").runtimeEntries(sheets, cascade));
}
const sheetText = (el) => el.$sheet?.$rules ? el.$sheet.$rules.map((r) => r.cssText).join("\n") : el.$text;
/** A text node (document.createTextNode): in a run-time <style>, its text is part of the sheet's, and a change of it
 *  (`data`, `nodeValue`, `textContent`) is the <style>'s child text change (HTML: the sheet is made again). */
const textProto = Object.create(Object.prototype, Object.getOwnPropertyDescriptors({
  nodeType: 3, nodeName: "#text",
  get data() { return this.$data; },
  set data(v) { this.$data = v == null ? "" : String(v); if (this.$parent) textChanged(this.$parent); },
  get textContent() { return this.data; }, set textContent(v) { this.data = v; },
  get nodeValue() { return this.data; }, set nodeValue(v) { this.data = v; },
  // All supported children of a style element are adjacent text nodes.
  get wholeText() { return this.$parent ? this.$parent.$text : this.data; },
  get length() { return this.$data.length; },
  appendData(v) { this.data = this.$data + String(v); },
  get parentNode() { return this.$parent; }, get parentElement() { return this.$parent; },
  get isConnected() { return !!this.$parent && !!this.$parent.$up; },
  remove() { if (this.$parent) this.$parent.removeChild(this); },
}));
function textNode(data) {
  return Object.assign(Object.create(textProto), { $data: data == null ? "" : String(data), $parent: null });
}
const isText = (n) => !!n && Object.getPrototypeOf(n) === textProto;
function textChanged(el) {
  // Child edits replace the sheet, including any CSSOM-only rules. A retained
  // handle to the previous sheet must no longer change this element.
  if (el.$sheet) {
    const index = styleSheets?.indexOf(el.$sheet) ?? -1;
    el.$sheet = null;
    if (index >= 0) styleSheets[index] = el.sheet;
  }
  if (el.$up) sheetsChanged();
}
/** what a <style> takes as a child: a text node (moved from its parent), else the text of what code passed */
function adopt(el, child) {
  const n = isText(child) ? child : textNode(child && typeof child === "object" ? child.data ?? child.textContent ?? "" : child);
  if (n.$parent) n.$parent.removeChild(n);
  n.$parent = el;
  return n;
}
const styleProto = Object.create(headProto, Object.getOwnPropertyDescriptors({
  $nnStyle: true,
  get isConnected() { return !!this.$up; },
  // its text: its text nodes' (setting it replaces them with one, none for "")
  get $text() { return this.$kids.map((n) => n.$data).join(""); },
  get ownerDocument() { return document; },
  getRootNode() { return this.$up ? document : this; },
  get nextElementSibling() { return this.nextSibling; },
  get nextSibling() {
    const list = this.$up === bodyParent ? added.body : headItems().head;
    return this.$up ? list[list.indexOf(this) + 1] ?? null : null;
  },
  get textContent() { return this.$text; },
  set textContent(v) {
    for (const n of this.$kids) n.$parent = null;
    this.$kids.length = 0;
    if (v != null && v !== "") this.$kids.push(adopt(this, String(v)));
    textChanged(this);
  },
  get innerHTML() { return this.textContent; }, set innerHTML(v) { this.textContent = v; },
  get innerText() { return this.textContent; }, set innerText(v) { this.textContent = v; },
  get id() { return this.attrs.id ?? ""; }, set id(v) { this.attrs.id = String(v); },
  get media() { return this.attrs.media ?? ""; }, set media(v) { this.setAttribute("media", v); },
  get type() { return this.attrs.type ?? ""; }, set type(v) { this.attrs.type = String(v); },
  get nonce() { return this.$nonce ?? ""; }, set nonce(v) { this.$nonce = String(v); },
  setAttribute(n, v) { const k = String(n).toLowerCase(); this.attrs[k] = String(v); if (k === "media" && this.$up) sheetsChanged(); },
  removeAttribute(n) { const k = String(n).toLowerCase(); delete this.attrs[k]; if (k === "media" && this.$up) sheetsChanged(); },
  // its children: text nodes (the bundlers' CSS helper appends one), in order
  appendChild(child) { return this.insertBefore(child, null); },
  insertBefore(child, ref) {
    if (ref && !this.$kids.includes(ref)) throw new DOMException("The node before which the new node is to be inserted is not a child of this node.", "NotFoundError");
    if (child === ref && ref) return child;
    const n = adopt(this, child), at = ref ? this.$kids.indexOf(ref) : -1;
    this.$kids.splice(at < 0 ? this.$kids.length : at, 0, n);
    textChanged(this);
    return child;
  },
  append(...nodes) { for (const n of nodes) this.insertBefore(n, null); },
  removeChild(child) {
    const at = this.$kids.indexOf(child);
    if (at < 0) throw new DOMException("The node to be removed is not a child of this node.", "NotFoundError");
    this.$kids.splice(at, 1);
    child.$parent = null;
    textChanged(this);
    return child;
  },
  hasChildNodes() { return this.$kids.length > 0; },
  prepend(...nodes) { for (const n of nodes.reverse()) this.insertBefore(n, this.firstChild); },
  replaceChildren(...nodes) { this.textContent = ""; this.append(...nodes); },
  get childNodes() { return this.$kids; },
  get firstChild() { return this.$kids[0] ?? null; },
  get lastChild() { return this.$kids.at(-1) ?? null; },
  get parentNode() { return this.$up; },
  get parentElement() { return this.$up; },
  remove() { if (this.$up) detach(this); },
  after(...nodes) {
    if (!this.$up) return;
    let at = this;
    for (const n of nodes) { insertStyle(n, this.$up === bodyParent ? bodyParent : headParent, AFTER(at)); at = n; }
  },
  before(...nodes) { if (this.$up) for (const n of nodes) insertStyle(n, this.$up === bodyParent ? bodyParent : headParent, this); },
  get sheet() { return this.$up ? (this.$sheet ??= new RuntimeSheet(this)) : null; },
}));

// Keep cssRules live. In particular reading .length for each speedy insert
// must not rebuild every preceding CSSRule. Parse text lazily, once per sheet.
class RuntimeSheet {
  constructor(el) { this.$element = el; this.$source = el.$text; this.$rules = null; }
  get ownerNode() { return this.$element.$sheet === this ? this.$element : null; }
  get cssRules() {
    return this.$rules ??= nodeList(require("./sheets.js").topLevelRules(this.$source).map((cssText) => ({ cssText })));
  }
  insertRule(rule, index = 0) {
    const list = this.cssRules;
    index >>>= 0;
    if (index > list.length) throw new DOMException("Index outside the rule list.", "IndexSizeError");
    const text = String(rule);
    if (require("./sheets.js").topLevelRules(text).length !== 1) throw new DOMException("Expected one CSS rule.", "SyntaxError");
    list.splice(index, 0, { cssText: text });
    if (this.ownerNode) sheetsChanged();
    return index;
  }
  deleteRule(index) {
    const list = this.cssRules;
    index >>>= 0;
    if (index >= list.length) throw new DOMException("Index outside the rule list.", "IndexSizeError");
    list.splice(index, 1);
    if (this.ownerNode) sheetsChanged();
  }
  replaceSync(text) {
    const list = this.cssRules;
    list.length = 0;
    for (const cssText of require("./sheets.js").topLevelRules(text)) list.push({ cssText });
    if (this.ownerNode) sheetsChanged();
  }
}
function styleElement() {
  return Object.assign(Object.create(styleProto), { localName: "style", attrs: {}, $kids: nodeList([]), $sheet: null, $up: null });
}

/** A page element by its id (server-rendered: no island instance): what a portal into it needs (`__nnDomId`, the
 *  react-dom shim's createPortal), what code reads of a node to check it, and CSSOM View's scrolling and rect, native by
 *  its id (a "jump to section" button, a table of contents: the shown pages' first element with it); one object per id.
 *  A page node's other members (pageProto: classList, focus…) find the top page's element with the id each time. */
const pageElements = new Map();
const byIdNode = (el) => pageQuery(`[id="${String(el.id).replace(/["\\]/g, "\\$&")}"]`, false)[0];
/** A page element's native id: native's "elementById" answers its node (one lookup there: an IntersectionObserver reads it
 *  for each target at every scroll report, where a full "query" sent the whole page to JS, ~170 ms of the iPhone's main
 *  thread on Edge's landing: edge-landing-scroll); a binary without `node` in its answer (an OTA bundle on an older app):
 *  the query. */
const nodeById = (el) => {
  const found = op("elementById", 0, String(el.id));
  return !found ? 0 : typeof found.node === "number" ? found.node : byIdNode(el)?.__nnNode ?? 0;
};
/** innerHTML / outerHTML of the page's elements: native serializes its tree as Chrome's DOM has it after React DOM
 *  rendered the same props (formOp "html": DOM/NNHTMLSerializer, both twins); "" without a native page (tests). */
/** Writing markup into the document's elements needs a DOM (the scan reports it: compiler/dom.ts HTML_READS). */
const markupWrite = (what) => { throw domGap(`next-native: setting \`${what}\` is not available in native client components. ` + DOM_FIXES); };
const nativeHTML = (id, arg) => { const r = op("html", id, arg); return r && typeof r.html === "string" ? r.html : ""; };
const HEAD_VOID = new Set(["meta", "link", "base"]);
const HEAD_RAW = new Set(["style", "script", "noscript"]);
const escapeHTML = (t, attribute) => {
  const s = String(t).replace(/&/g, "&amp;").replace(/\u00a0/g, "&nbsp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return attribute ? s.replace(/"/g, "&quot;") : s;
};
/** The head's elements as HTML serializes them (HTML §13.3): the server's inert ones with their attributes in order and
 *  the run-time <style> elements (their CSS text), in the head's order. */
function headHTML() {
  return headItems().head.map((n) => {
    const tag = n.localName, attrs = Object.entries(n.attrs || {}).map(([k, v]) => ` ${k}="${escapeHTML(v, true)}"`).join("");
    if (HEAD_VOID.has(tag)) return `<${tag}${attrs}>`;
    const text = n.textContent ?? "";
    return `<${tag}${attrs}>${HEAD_RAW.has(tag) ? text : escapeHTML(text, false)}</${tag}>`;
  }).join("");
}

// A native node keeps its identity when a server patch changes its attributes or moves it.
// Share the live handle with selectors, including when a selector found the node first.
function stablePageElement(id, { node, tag }) {
  if (tag === "html") return document.documentElement;
  if (tag === "body") return document.body;
  const el = pageNode(node, tag);
  el.$nnLookupId = id;
  return el;
}

function pageNode(node, tag) {
  let el = cachedPageNode(node);
  if (!el) {
    el = Object.defineProperty(Object.create(pageProto), "__nnNode", { value: node });
    el.localName = tag;
    rememberPageNode(node, el);
  }
  return el;
}

// Native looks up the node number directly and returns only its ancestor chain. Older
// binaries ignore the number and honor the tag filter. Match the exact node in either case,
// even after an ID change, and leave a parked node's last values alone.
function refreshPageNode(el) {
  const rows = op("query", el.__nnNode, { any: [{ t: el.localName }] }) || [];
  let row = rows.find(([node]) => node === el.__nnNode);
  while (row) {
    el.$nnProps = row[3];
    row = rows[row[2]];
    el.$nnParent = row ? pageNode(row[0], row[1]) : null;
    el = el.$nnParent;
  }
}

// ID and geometry reads avoid serializing ancestor rows. On an older host, the previous
// HTML id still names this node unless it was renamed, removed or replaced.
function htmlId(el) {
  const known = el.$nnProps ? el.$nnProps.id ?? "" : el.$nnLookupId ?? "";
  if (readingPageRows) return known;
  const found = op("elementById", el.__nnNode, known);
  if (found?.htmlId !== undefined) return found.htmlId;
  if (found?.node === el.__nnNode) return known;
  refreshPageNode(el);
  return el.$nnProps ? el.$nnProps.id ?? "" : known;
}

function pageElement(id, tag) {
  let el = pageElements.get(id);
  if (!el) {
    const name = String(tag || "div");
    pageElements.set(id, (el = Object.create(pageProto, Object.getOwnPropertyDescriptors({ __nnDomId: id, id, nodeType: 1, localName: name, nodeName: name.toUpperCase(), tagName: name.toUpperCase(), isConnected: true,
      get __nnNode() { return nodeById(this); }, get props() { return byIdNode(this)?.$nnProps; }, set props(v) {}, get $up() { return byIdNode(this)?.$nnParent ?? null; },
      scrollIntoView(options) { op("scrollIntoView", 0, { ...scrollOptions(options), domId: id }); },
      scrollIntoViewIfNeeded(center) { op("scrollIntoView", 0, { ...ifNeeded(center), domId: id }); },
      getBoundingClientRect() { return viewRect(op("rect", 0, { domId: id })); },
      get innerHTML() { return nativeHTML(0, { domId: id }); }, get outerHTML() { return nativeHTML(0, { domId: id, outer: true }); } }))));
  }
  return el;
}

/** The shown page's elements a selector other than #id matches (`getComputedStyle(document.querySelector("h1"))`), in
 *  document order: native lists the top page's elements through the wrappers of client components and segments
 *  (formOp "query": id, tag, parent's index, scalar props), matched here as an island's own are (forms.js). One an
 *  island rendered is its host instance; another is a page node by its native id, kept per id: what code reads to check
 *  a node, its attributes, `matches` / `closest`, getComputedStyle, getBoundingClientRect and scrollIntoView (native's
 *  element ops by that id), and what code writes: setAttribute / removeAttribute / toggleAttribute (native "attributes":
 *  the element's props, restyled as an island's element is; a scroll-reveal component that renders nothing marks the
 *  server-rendered sections it found, edge-island-ref-props-fix), and IntersectionObserver observes it (web/observers.js).
 *  The members an effect uses on what it queried work too, as on an island's element (dom-scan-matches-lite fix: the
 *  scan no longer makes such a component a web island, where it found nothing): `classList` / `className =` /
 *  `dataset` through the attributes above; focus, blur, click, scrollTo / scrollBy / scrollTop / scrollLeft and the
 *  sizes (native's element ops); its children, descendants (`querySelector(All)`, `contains`) and `textContent` from
 *  the page's rows and markup. `style` keeps what is written and does nothing natively (a server element's style is
 *  its CSS), listeners hear only events scripts dispatch on it, `remove()` leaves it on the page. `<html>` and
 *  `<body>` are document-lite's own (theme classes, the scroll lock). Other members are missing (a TypeError, logged).
 *  Without a native page (tests): none. */
// A caller can hold the first result of a large query, for example as a ResizeObserver target.
// Clearing the cache after 500 matches gave that node a second identity. Weak entries preserve
// live handles. Reclaim stale keys incrementally because JavaScriptCore can defer finalizers.
const pageNodes = new Map();
const weakPageNodes = typeof WeakRef === "function";
let pageCursor;
function cachedPageNode(id) {
  const entry = pageNodes.get(id);
  return weakPageNodes ? entry?.deref() : entry;
}
function rememberPageNode(id, el) {
  if (!weakPageNodes) {
    if (pageNodes.size >= 500) pageNodes.delete(pageNodes.keys().next().value);
    pageNodes.set(id, el);
    return;
  }
  if (pageNodes.size >= 500) {
    // Examine two entries per insert, independent of the number of matches or mounted screens.
    for (let i = 0; i < 2; i++) {
      const next = (pageCursor ??= pageNodes.entries()).next();
      if (next.done) { pageCursor = null; break; }
      const [key, ref] = next.value;
      if (!ref.deref()) pageNodes.delete(key);
    }
  }
  pageNodes.set(id, new WeakRef(el));
}
const pageTree = { attribute, setAttribute: (n, k, v) => setPageAttribute(n, k, v == null ? null : String(v)) };
const pageScroll = (n, a, b, by) => {
  const o = typeof a === "object" && a ? { x: a.left, y: a.top, behavior: a.behavior } : { x: a, y: b };
  const r = by ? readRect(n.__nnNode) || {} : {};
  if (o.x != null) o.x = (Number(o.x) || 0) + (by ? r.scrollLeft || 0 : 0);
  if (o.y != null) o.y = (Number(o.y) || 0) + (by ? r.scrollTop || 0 : 0);
  op("scrollTo", n.__nnNode, { ...(o.x != null ? { x: o.x } : {}), ...(o.y != null ? { y: o.y } : {}), ...(o.behavior ? { behavior: String(o.behavior) } : {}), ...(by ? { by } : {}) });
};
const inertStyle = () => ({
  setProperty(k, v) { this[k] = v == null ? "" : String(v); }, removeProperty(k) { const o = this[k] ?? ""; delete this[k]; return o; },
  getPropertyValue(k) { return this[k] ?? ""; }, getPropertyPriority: () => "", cssText: "",
});
const sizes = Object.fromEntries(["offsetWidth", "offsetHeight", "offsetTop", "offsetLeft", "clientWidth", "clientHeight", "clientLeft", "clientTop", "scrollWidth", "scrollHeight"]
  .map((k) => [k, { get() { return boxSize(this.__nnNode, k); } }]));
export const pageProto = Object.create(EventTarget.prototype, {
  ...sizes,
  nodeType: { value: 1 }, isConnected: { value: true },
  tagName: { get() { return this.localName.toUpperCase(); } },
  nodeName: { get() { return this.localName.toUpperCase(); } },
  id: { get() { return htmlId(this); } },
  $nnPortalId: { get() { return this.$nnLookupId === undefined ? undefined : this.id || undefined; } },
  props: { get() { if (!readingPageRows) refreshPageNode(this); return this.$nnProps; }, set(value) { this.$nnProps = value; } },
  $up: { get() { if (!readingPageRows) refreshPageNode(this); return this.$nnParent; } },
  className: { get() { return attribute(this, "class") ?? ""; }, set(v) { setPageAttribute(this, "class", String(v)); } },
  classList: { get() { return (this.$classList ??= tokenList(this, pageTree)); } },
  dataset: { get() { return (this.$dataset ??= dataset(this, pageTree)); } },
  style: { get() { return (this.$style ??= inertStyle()); } },
  href: { get() { const h = this.localName === "a" || this.localName === "area" ? attribute(this, "href") : null; return h == null ? undefined : new URL(String(h), document.location.href).href; } },
  focus: { value(o) { op("focus", this.__nnNode, o && typeof o === "object" ? { focusVisible: o.focusVisible, preventScroll: !!o.preventScroll } : {}); } },
  blur: { value() { op("blur", this.__nnNode); } },
  click: { value() { op("click", this.__nnNode); } },
  remove: { value() {} },
  scrollTop: { get() { return (readRect(this.__nnNode) || {}).scrollTop || 0; }, set(v) { pageScroll(this, null, v); } },
  scrollLeft: { get() { return (readRect(this.__nnNode) || {}).scrollLeft || 0; }, set(v) { pageScroll(this, v, null); } },
  scrollTo: { value(a, b) { pageScroll(this, a, b); } },
  scroll: { value(a, b) { pageScroll(this, a, b); } },
  scrollBy: { value(a, b) { pageScroll(this, a, b, true); } },
  children: { get() { return nodeList(pageQuery("*", true, this, true)); } },
  childElementCount: { get() { return this.children.length; } },
  firstElementChild: { get() { return this.children[0] ?? null; } },
  lastElementChild: { get() { const c = this.children; return c[c.length - 1] ?? null; } },
  querySelector: { value(selector) { return pageQuery(selector, false, this)[0] ?? null; } },
  querySelectorAll: { value(selector) { return nodeList(pageQuery(selector, true, this)); } },
  contains: { value(other) {
    return withPageRows(other, () => {
      for (let e = other; e; e = e.$up) if (e === this || (e.__nnNode != null && e.__nnNode === this.__nnNode)) return true;
      return false;
    });
  } },
  textContent: { get() { return decodeHTML(this.innerHTML.replace(/<(style|script)\b[\s\S]*?<\/\1>|<[^>]*>/gi, "")); } },
  parentElement: { get() { return this.$up; } },
  parentNode: { get() { return this.$up; } },
  getAttribute: { value(n) { const v = attribute(this, n); return v == null || v === false ? null : String(v); } },
  hasAttribute: { value(n) { return this.getAttribute(n) !== null; } },
  setAttribute: { value(n, v) { setPageAttribute(this, n, String(v)); } },
  removeAttribute: { value(n) { if (this.hasAttribute(n)) setPageAttribute(this, n, null); } },
  toggleAttribute: { value(n, force) {
    const has = this.hasAttribute(n), on = force === undefined ? !has : !!force;
    if (on !== has) setPageAttribute(this, n, on ? "" : null);
    return on;
  } },
  matches: { value(selector) { return withPageRows(this, () => matchesSelector(this, selector)); } },
  closest: { value(selector) {
    return withPageRows(this, () => {
      for (let e = this; e; e = e.$up) if (matchesSelector(e, selector)) return e;
      return null;
    });
  } },
  scrollIntoView: { value(options) { op("scrollIntoView", this.__nnNode, scrollOptions(options)); } },
  scrollIntoViewIfNeeded: { value(center) { op("scrollIntoView", this.__nnNode, ifNeeded(center)); } },
  getBoundingClientRect: { value() { return viewRect(readRect(this.__nnNode, 1)); } },
  innerHTML: { get() { return nativeHTML(this.__nnNode, { outer: false }); } },
  outerHTML: { get() { return nativeHTML(this.__nnNode, { outer: true }); } },
});
function setPageAttribute(node, name, value) {
  name = String(name).toLowerCase();
  if (name === "style") return; // a style string has no native form (as an island element's: forms.js setAttribute)
  const prop = ATTRIBUTE_PROPS[name] || name;
  const props = (node.props = { ...node.props });
  if (value === null) delete props[prop]; else props[prop] = value;
  op("attributes", node.__nnNode, { [prop]: value });
}
/** What `selector`'s subjects ask of an element, for native to list only the elements that have it and their ancestors
 *  (formOp "query" `{any}`; NNFormsBridge.queryRows): per selector of the list its tag, data-* / aria-* / id attribute
 *  names and classes, outside `:not()`. A necessary condition only (the rows are matched here as before); undefined
 *  (the whole page) when a selector of the list asks none. Each query sent the whole page to JS: ~64 ms of the main
 *  thread per `document.querySelector('[data-theme-lock="dark"]')` in Edge's theme readers (edge-signed-in-load). */
const needCache = new Map();
function queryNeed(selector) {
  if (needCache.has(selector)) return needCache.get(selector);
  let any = [];
  for (const complex of String(selector).split(/,(?![^(]*\))/)) {
    const subject = complex.trim().replace(/\s*>\s*/g, " ").split(/\s+(?![^(]*\))(?![^[]*\])/).pop() || "";
    const m = /^(\*|[a-zA-Z][\w-]*)?((?:[.#][\w-]+|\[[^\]]+\]|:not\([^()]*\))*)$/.exec(subject);
    const need = { a: [], c: [] };
    if (m) {
      if (m[1] && m[1] !== "*") need.t = m[1].toLowerCase();
      for (const [, kind, name, attr] of m[2].matchAll(/([.#])([\w-]+)|\[([^\]]+)\]|:not\([^()]*\)/g)) {
        const a = attr !== undefined ? (/^\s*([\w-]+)/.exec(attr) || [])[1]?.toLowerCase() : kind === "#" ? "id" : undefined;
        if (kind === ".") need.c.push(name);
        else if (a && (a === "id" || a.startsWith("data-") || a.startsWith("aria-"))) need.a.push(a);
      }
    }
    if (!need.t && !need.a.length && !need.c.length) { any = undefined; break; }
    any.push(need);
  }
  const out = any && any.length ? { any } : undefined;
  if (needCache.size > 200) needCache.clear();
  needCache.set(selector, out);
  return out;
}
// A native query already contains the attributes and ancestors needed for selector matching.
// A live handle must use those same rows without recursively querying the tree.
let readingPageRows = false;
/** `within`: only a page node's descendants (`direct`: its children). */
function pageQuery(selector, all, within, direct) {
  const rows = op("query", 0, queryNeed(selector)) || [];
  return withPageRows(null, () => readPageRows(rows, selector, all, within, direct));
}

function withPageRows(target, read) {
  if (readingPageRows) return read();
  if (target && pageProto.isPrototypeOf(target) && !target.__nnDomId) refreshPageNode(target);
  readingPageRows = true;
  try { return read(); }
  finally { readingPageRows = false; }
}

function readPageRows(rows, selector, all, within, direct) {
  const nodes = [], found = [];
  for (const [id, tag, up, props] of rows) {
    // (every row a node for the walk; only the ones returned are kept, per id, so the same element is the same object)
    const kept = cachedPageNode(id);
    const n = kept || Object.defineProperty(Object.create(pageProto), "__nnNode", { value: id });
    n.localName = tag;
    n.$nnProps = props;
    n.$nnParent = nodes[up] ?? null;
    nodes.push(n);
    if (within && !(direct ? n.$up?.__nnNode === within.__nnNode : within.contains(n.$up))) continue;
    if (!matchesSelector(n, selector)) continue;
    const inst = id > 0 && runtime.host ? runtime.host.instances.get(id) : null;
    const root = !inst && (tag === "html" ? document.documentElement : tag === "body" ? document.body : null);
    if (root) { found.push(root); if (!all) break; continue; }
    if (!inst && !kept) rememberPageNode(id, n);
    found.push(inst ?? n);
    if (!all) break;
  }
  return found;
}

/** Scroll locks: `overflow: hidden` (or `clip`) set on <body>'s or <html>'s style (tailadmin's Modal:
 *  `document.body.style.overflow = "hidden"`; Headless UI's dialogs lock <html>) stops the user scrolling the page, as
 *  the viewport takes the root's overflow in Chrome; programmatic scrolls still move it. Natively the page's pan does not
 *  begin while one is held (`setRootTheme("scroll-lock", "1")`, NNDocument.scrollLocked); a navigation drops it (the page
 *  that held it is off screen, as on the web where it unmounts). */
const overflows = { body: "", html: "" };
const locks = (v) => /^(hidden|clip)$/.test(v);
function setOverflow(el, v) {
  const was = locks(overflows.body) || locks(overflows.html);
  overflows[el] = v == null ? "" : String(v).trim();
  const locked = locks(overflows.body) || locks(overflows.html);
  // every lock is sent: one a page left behind (dropped natively by the navigation) must not hide the next page's
  if (locked !== was || locks(overflows[el])) setRootTheme("scroll-lock", locked ? "1" : "");
}

/** `style` of <body> / <html> without a DOM: `overflow` (also by `setProperty`) is the scroll lock above; custom
 *  properties (`setProperty("--primary", v)`: theme presets, colour pickers) are the element's inline ones natively
 *  (setRootTheme "var" / "body-var": they restyle every native document, the table switching what reads them to
 *  templates) and read back (getPropertyValue here; getComputedStyle asks native: web/computed-style.js); other
 *  properties are kept and do nothing. `extra` adds <html>'s own (colorScheme).
 *  @template {object} T
 *  @param {"body" | "html"} el
 *  @param {T} [extra]
 *  @returns {T & { overflow: string, setProperty(name: string, v: unknown): void, removeProperty(name: string): string, getPropertyValue(name: string): string, getPropertyPriority(name: string): string }} */
function lockStyle(el, extra = /** @type {T} */ ({})) {
  const rest = new Map(), custom = new Map();
  const setCustom = (name, v) => {
    const text = v == null ? "" : String(v).trim();
    if ((custom.get(name) ?? "") === text) return;
    if (text) custom.set(name, text); else custom.delete(name);
    setRootTheme((el === "body" ? "body-var " : "var ") + name, text);
  };
  const named = () => [...(extra.getPropertyValue ? ["color-scheme", "font-size"] : []), "overflow", ...rest.keys(), ...custom.keys()];
  const style = {
    get overflow() { return overflows[el]; },
    set overflow(v) { setOverflow(el, v); },
    setProperty(name, v) {
      if (String(name).startsWith("--")) setCustom(String(name), v);
      else if (name === "overflow") setOverflow(el, v); else if (extra.setProperty) extra.setProperty(name, v); else rest.set(name, String(v));
    },
    removeProperty(name) {
      if (String(name).startsWith("--")) { const old = custom.get(String(name)) ?? ""; setCustom(String(name), ""); return old; }
      if (name === "overflow") { const old = overflows[el]; setOverflow(el, ""); return old; }
      if (extra.removeProperty) return extra.removeProperty(name);
      const old = rest.get(name) ?? ""; rest.delete(name); return old;
    },
    getPropertyValue: (name) => (String(name).startsWith("--") ? custom.get(String(name)) ?? "" : name === "overflow" ? overflows[el]
      : extra.getPropertyValue ? extra.getPropertyValue(name) : rest.get(name) ?? ""),
    // no `!important` inline here (setProperty's priority is dropped): a scroll lock that saves and restores a property
    // with its priority (UI SDK's modal `setStyle`) reads ""
    getPropertyPriority: () => "",
    // `cssText` (a theme preset written at once) replaces the inline style, as in a DOM: what it leaves out is removed
    // (custom properties, overflow, <html>'s color-scheme), the rest as setProperty takes it
    get cssText() { return named().map((k) => [k, style.getPropertyValue(k)]).filter(([, v]) => v).map(([k, v]) => `${k}: ${v};`).join(" "); },
    set cssText(text) {
      const decls = String(text ?? "").split(";").map((d) => [d.slice(0, d.indexOf(":")).trim(), d.slice(d.indexOf(":") + 1)]).filter(([k]) => k);
      for (const k of named()) if (!decls.some(([n]) => n === k) && style.getPropertyValue(k)) style.removeProperty(k);
      for (const [k, v] of decls) style.setProperty(k, v.trim());
    },
  };
  for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(extra))) if (!(k in style)) Object.defineProperty(style, k, d);
  return style;
}

/** <body>'s class list without a DOM: `classList` (iterable, as `Array.from(document.body.classList)` reads it) and
 *  `className`. */
function bodyClasses() {
  const classes = new Set();
  const all = () => [...new Set([...reactClasses("body"), ...classes])].join(" "); // React's <body> classes (a client root layout's), then JS's
  let was = null; // (the class attribute before: a MutationObserver record's oldValue)
  const sync = () => {
    if (observing()) attributeChanged(document.body, "class", was, "");
    was = [...classes].join(" ") || null;
    setRootTheme("body-class", was ?? "");
  };
  const classList = {
    add: (...names) => { for (const n of names) classes.add(String(n)); sync(); },
    remove: (...names) => { for (const n of names) classes.delete(String(n)); sync(); },
    toggle(name, force) {
      const on = force === undefined ? !classes.has(name) : !!force;
      if (on) classes.add(String(name)); else classes.delete(String(name));
      sync();
      return on;
    },
    contains: (name) => classes.has(name) || reactClasses("body").includes(name),
    replace(a, b) { if (!classes.delete(a)) return false; classes.add(String(b)); sync(); return true; },
    item: (i) => [...classes][i] ?? null,
    get length() { return classes.size; },
    [Symbol.iterator]: () => classes.values(),
    toString: () => [...classes].join(" "),
  };
  return {
    classList,
    get className() { return all(); },
    set className(v) { classes.clear(); for (const n of String(v).split(/\s+/)) if (n) classes.add(n); sync(); },
  };
}

/** Attributes of <html> or <body> without a DOM (other than <html>'s class and style, its own paths): kept here and sent to
 *  native as `"<el> <name>"` with "=" + the value, "" when removed, so an empty value stays an attribute (NNDocument.
 *  setRootTheme). `dataset` maps `colorScheme` to `data-color-scheme`.
 *  @param {"html" | "body"} el */
function attributeSync(el) {
  const attrs = new Map();
  const send = (n, v) => {
    if (observing()) attributeChanged(el === "html" ? document.documentElement : document.body, n, attrs.get(n), v === "" ? null : "");
    setRootTheme(el + " " + n, v);
  };
  const setAttribute = (name, value) => { const n = String(name).toLowerCase(), v = String(value); send(n, "=" + v); attrs.set(n, v); };
  const removeAttribute = (name) => { const n = String(name).toLowerCase(); if (attrs.has(n)) { send(n, ""); attrs.delete(n); } };
  const data = (k) => "data-" + k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
  return {
    attrs,
    setAttribute,
    removeAttribute,
    getAttribute: (name) => attrs.get(String(name).toLowerCase()) ?? null,
    hasAttribute: (name) => attrs.has(String(name).toLowerCase()),
    toggleAttribute(name, force) {
      const on = force === undefined ? !attrs.has(String(name).toLowerCase()) : !!force;
      if (on) { if (!attrs.has(String(name).toLowerCase())) setAttribute(name, ""); } else removeAttribute(name);
      return on;
    },
    dataset: new Proxy(/** @type {Record<string, string | undefined>} */ ({}), {
      get: (_, k) => (typeof k === "string" ? attrs.get(data(k)) : undefined),
      set: (_, k, v) => { if (typeof k === "string") setAttribute(data(k), v); return true; },
      deleteProperty: (_, k) => { if (typeof k === "string") removeAttribute(data(k)); return true; },
      has: (_, k) => typeof k === "string" && attrs.has(data(k)),
    }),
  };
}

/** An `<a>` without a DOM: attributes, and click() that downloads (`download`, data: URLs, a Blob's object URL) through
 *  the share sheet or follows the link. */
function anchor() {
  const attrs = {};
  const a = {
    tagName: "A",
    nodeName: "A",
    style: {},
    dataset: {},
    get href() { return attrs.href ?? ""; },
    set href(v) { attrs.href = String(v); },
    get download() { return attrs.download ?? ""; },
    set download(v) { attrs.download = String(v); },
    setAttribute(n, v) { attrs[String(n).toLowerCase()] = String(v); },
    getAttribute(n) { return attrs[String(n).toLowerCase()] ?? null; },
    removeAttribute(n) { delete attrs[String(n).toLowerCase()]; },
    remove() {},
    click() {
      let href = attrs.href;
      if (!href) return;
      // a Blob's object URL (`URL.createObjectURL(new Blob([csv], { type }))`: streamdown's code / table downloads): its
      // bytes as a data: URL, read now (the page revokes the URL right after the click)
      const blob = /^blob:/i.test(href) ? objectURLs.get(href.replace(/#.*$/, "")) : null;
      if (blob) href = `data:${blob.type || "application/octet-stream"};base64,${base64(blobBytes(blob) ?? new Uint8Array(0))}`;
      let protocol = "";
      try { protocol = new URL(href, g.location?.href).protocol; } catch {}
      // (a file: or script URL downloads nothing, as a browser on an https page; antigravity-security H7)
      if (/^(?:file|vbscript|javascript):$/.test(protocol)) return console.error(`next-native: <a download> blocked a ${protocol} URL as a security precaution.`);
      if ("download" in attrs || /^data:/i.test(href)) g.__nnWeb.share?.(JSON.stringify({ file: href, name: attrs.download || "" }), 0);
      else g.location?.assign?.(href);
    },
  };
  return a;
}

const base64 = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

/** A `<canvas>` a script makes for itself (streamdown's PNG export: `c = document.createElement("canvas"); ctx =
 *  c.getContext("2d"); if (!ctx) reject(…)`): no 2D context natively, so getContext() gives null, as a browser's canvas
 *  does for a context type it cannot make; the DOM scan lets only code that checks for that through (dom.ts liteElement).
 *  toDataURL() is "data:," and toBlob() calls back with null, as for a canvas without a bitmap. */
function contextlessCanvas() {
  const attrs = {};
  return {
    tagName: "CANVAS", nodeName: "CANVAS", localName: "canvas", nodeType: 1, style: {}, width: 300, height: 150,
    getContext() { return null; },
    toDataURL() { return "data:,"; },
    toBlob(callback) { setTimeout(() => callback(null), 0); },
    setAttribute(n, v) { attrs[String(n).toLowerCase()] = String(v); },
    getAttribute(n) { return attrs[String(n).toLowerCase()] ?? null; },
    removeAttribute(n) { delete attrs[String(n).toLowerCase()]; },
    remove() {},
  };
}

/** A `<style>` an island renders (shadcn's ChartStyle: its chart colors as `--color-<key>` of `[data-chart=<id>]`): its
 *  CSS (`dangerouslySetInnerHTML`, else its text) is a run-time sheet after <body>'s others while it is mounted, as Chrome
 *  applies a `<style>` in <body> (host-config.js calls this when it is placed, updated and deleted: `gone`). */
export function islandStyle(inst, gone) {
  const p = inst.props || {};
  const css = gone ? null : p.dangerouslySetInnerHTML ? String(p.dangerouslySetInnerHTML.__html ?? "")
    : [].concat(p.children ?? []).filter((c) => typeof c === "string" || typeof c === "number").join("");
  let s = inst.$sheet;
  if (css == null) { if (s) { s.remove(); inst.$sheet = null; } return; }
  if (!s) { s = inst.$sheet = styleElement(); s.textContent = css; if (p.media) s.attrs.media = String(p.media); insertStyle(s, bodyParent, null); return; }
  if (s.textContent !== css) s.textContent = css;
  if ((s.attrs.media ?? "") !== String(p.media ?? "")) s.setAttribute("media", String(p.media ?? ""));
}

/** A `<span>` / `<div>` a script makes to measure text (recharts' getStringSize: `el = document.createElement("span");
 *  Object.assign(el.style, {position: "absolute", top: "-20000px", whiteSpace: "pre", fontSize: "12px"});
 *  el.textContent = text; document.body.appendChild(el); el.getBoundingClientRect()`). It has no native view: once in
 *  <body> its box is its text's as native text layout sets it in one line ("measureText": the font, letter- and word-
 *  spacing and text-transform of its inline style over the shown page's <body>), at its `left` / `top` when it is
 *  positioned; out of the page, or `display: none`, every size is 0, as Chrome's. Its padding, border, `width` and
 *  child elements are not measured (the scan keeps only this measuring use lite: dom.ts measuring). */
const measuring = new Set(); // the ones in <body> (document.getElementById finds them)
const UNITLESS = new Set(["fontWeight", "lineHeight", "opacity", "zIndex", "flex", "flexGrow", "flexShrink", "order"]);
function measureElement(tag) {
  const attrs = {};
  let text = "";
  const decl = {}; // camelCase property -> its value, as CSSOM keeps an inline style
  const camel = (p) => String(p).trim().replace(/^-(?:webkit|moz|ms)-/, "").replace(/-([a-z])/g, (m, c) => c.toUpperCase());
  const set = (p, v) => {
    const k = camel(p), s = v == null ? "" : String(v).trim();
    // a number without a unit is no length (CSSOM ignores `style.fontSize = 12`), but 0 and the unitless properties
    if (s === "") delete decl[k]; else if (!/^-?[\d.]+$/.test(s) || s === "0" || UNITLESS.has(k)) decl[k] = s;
  };
  const cssText = (t) => { for (const k of Object.keys(decl)) delete decl[k]; for (const d of String(t).split(";")) { const i = d.indexOf(":"); if (i > 0) set(d.slice(0, i), d.slice(i + 1)); } };
  const style = new Proxy({
    setProperty: (p, v) => set(p, v), removeProperty: (p) => { const v = decl[camel(p)] ?? ""; delete decl[camel(p)]; return v; },
    getPropertyValue: (p) => decl[camel(p)] ?? "",
  }, {
    get: (t, k) => (k in t ? t[k] : k === "cssText" ? Object.entries(decl).map(([p, v]) => `${p.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())}: ${v};`).join(" ")
      : typeof k === "string" ? decl[k] ?? "" : undefined),
    set: (t, k, v) => { if (k === "cssText") cssText(v); else set(k, v); return true; },
  });
  const box = (el) => {
    if (!measuring.has(el) || decl.display === "none") return { x: 0, y: 0, width: 0, height: 0 };
    const r = op("measureText", 0, { text, style: decl }) || {};
    const at = (v) => (/^-?[\d.]+px$/.test(v ?? "") ? parseFloat(v) : 0);
    const placed = decl.position === "absolute" || decl.position === "fixed";
    return { x: placed ? at(decl.left) : 0, y: placed ? at(decl.top) : 0, width: r.width || 0, height: r.height || 0 };
  };
  const el = {
    $nnMeasure: true, nodeType: 1, localName: tag, tagName: tag.toUpperCase(), nodeName: tag.toUpperCase(), style, dataset: {},
    get ownerDocument() { return document; },
    get id() { return attrs.id ?? ""; }, set id(v) { attrs.id = String(v); },
    get className() { return attrs.class ?? ""; }, set className(v) { attrs.class = String(v); },
    get textContent() { return text; }, set textContent(v) { text = v == null ? "" : String(v); },
    get innerText() { return text; }, set innerText(v) { text = v == null ? "" : String(v); },
    get innerHTML() { return escapeText(text); },
    set innerHTML(v) { if (/</.test(String(v))) markupWrite("innerHTML of a measuring element"); text = decodeHTML(String(v)); },
    setAttribute(n, v) { const k = String(n).toLowerCase(); if (k === "style") cssText(v); else attrs[k] = String(v); },
    getAttribute(n) { const k = String(n).toLowerCase(); return k === "style" ? style.cssText || null : attrs[k] ?? null; },
    hasAttribute(n) { return String(n).toLowerCase() in attrs; },
    removeAttribute(n) { delete attrs[String(n).toLowerCase()]; },
    get isConnected() { return measuring.has(el); },
    get parentNode() { return measuring.has(el) ? document.body : null; },
    get parentElement() { return measuring.has(el) ? document.body : null; },
    remove() { measuring.delete(el); },
    getBoundingClientRect() { return domRect(box(el)); },
    getClientRects() { return measuring.has(el) && decl.display !== "none" ? [domRect(box(el))] : []; },
    get offsetWidth() { return Math.round(box(el).width); }, get offsetHeight() { return Math.round(box(el).height); },
    get clientWidth() { return Math.round(box(el).width); }, get clientHeight() { return Math.round(box(el).height); },
    get scrollWidth() { return Math.round(box(el).width); }, get scrollHeight() { return Math.round(box(el).height); },
  };
  return el;
}
const isMeasure = (n) => !!n && n.$nnMeasure === true;
const escapeText = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/ /g, "&nbsp;");

/** `document.createElementNS(SVG, "g")` that d3-interpolate makes to read an SVG transform list (interpolateTransformSvg:
 *  `g.setAttribute("transform", v); g.transform.baseVal.consolidate().matrix`): the list's matrix (SVG 1.1 §7.6:
 *  matrix, translate, scale, rotate about a point, skewX, skewY, in order), null when it is empty or invalid. */
function svgTransformElement(tag) {
  const attrs = {};
  const consolidate = () => {
    const v = String(attrs.transform ?? "").trim();
    let m = [1, 0, 0, 1, 0, 0], any = false;
    const re = /\s*(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)\s*,?/gy;
    let x, end = 0;
    while ((x = re.exec(v))) {
      const n = x[2].trim().split(/[\s,]+/).filter(Boolean).map(Number);
      if (n.some(Number.isNaN)) return null;
      const r = Math.PI / 180, mul = (b) => { m = [m[0] * b[0] + m[2] * b[1], m[1] * b[0] + m[3] * b[1], m[0] * b[2] + m[2] * b[3], m[1] * b[2] + m[3] * b[3], m[0] * b[4] + m[2] * b[5] + m[4], m[1] * b[4] + m[3] * b[5] + m[5]]; };
      const [a = 0, b, c] = n;
      switch (x[1]) {
        case "matrix": if (n.length !== 6) return null; mul(n); break;
        case "translate": mul([1, 0, 0, 1, a, b ?? 0]); break;
        case "scale": mul([a, 0, 0, b ?? a, 0, 0]); break;
        case "rotate": mul([1, 0, 0, 1, b ?? 0, c ?? 0]); mul([Math.cos(a * r), Math.sin(a * r), -Math.sin(a * r), Math.cos(a * r), 0, 0]); mul([1, 0, 0, 1, -(b ?? 0), -(c ?? 0)]); break;
        case "skewX": mul([1, 0, Math.tan(a * r), 1, 0, 0]); break;
        case "skewY": mul([1, Math.tan(a * r), 0, 1, 0, 0]); break;
      }
      any = true;
      end = re.lastIndex;
    }
    if (!any || end !== v.length) return null;
    const [a, b, c, d, e, f] = m;
    return { type: 1, matrix: { a, b, c, d, e, f } };
  };
  return {
    nodeType: 1, localName: tag, tagName: tag, nodeName: tag, namespaceURI: SVG_NS,
    setAttribute(n, v) { attrs[String(n)] = String(v); }, getAttribute(n) { return attrs[String(n)] ?? null; }, removeAttribute(n) { delete attrs[String(n)]; },
    transform: { baseVal: { consolidate, get numberOfItems() { return consolidate() ? 1 : 0; } } },
  };
}
const SVG_NS = "http://www.w3.org/2000/svg";

/** <html> without a DOM: what themes set on it reaches the native documents' root (StyleTable.darkRoot). */
// The attributes a client root layout's <html> / <body> rendered (React DOM's singletons, host-config.js), under what JS set
const reactAttribute = (tag, name) => { const i = g.__nnSingletons?.[tag]; const v = i ? attribute(i, name) : null; return v == null ? null : String(v); };
const reactClasses = (tag) => (reactAttribute(tag, "class") ?? "").split(/\s+/).filter(Boolean);

function rootElement() {
  const own = attributeSync("html");
  const attrs = own.attrs;
  const classes = new Set();
  const allClasses = () => [...new Set([...reactClasses("html"), ...classes])].join(" ");
  const set = setRootTheme;
  let was = null; // (the class attribute before: a MutationObserver record's oldValue)
  const syncClasses = () => {
    if (observing()) attributeChanged(document.documentElement, "class", was, "");
    was = allClasses() || null;
    set("class", [...classes].join(" "));
  };
  const setClassName = (v) => {
    classes.clear();
    for (const n of String(v).split(/\s+/)) if (n) classes.add(n);
    syncClasses();
  };
  const getAttribute = (name) => {
    const n = String(name).toLowerCase();
    return n === "class" ? allClasses() || null : attrs.get(n) ?? reactAttribute("html", n);
  };
  // class and style (color-scheme) keep their own paths ("class", "style"); others go through attributeSync
  const setAttribute = (name, value) => {
    const n = String(name).toLowerCase();
    if (n === "class") return setClassName(value);
    if (n !== "style") return own.setAttribute(n, value);
    attrs.set(n, String(value));
    set(n, String(value));
  };
  const removeAttribute = (name) => {
    const n = String(name).toLowerCase();
    if (n === "class") return setClassName("");
    if (n !== "style") return own.removeAttribute(n);
    if (attrs.delete(n)) set(n, "");
  };
  // `dataset.colorScheme = "dark"` is `data-color-scheme="dark"`
  const dataset = own.dataset;
  const classList = {
    add: (...names) => { for (const n of names) classes.add(String(n)); syncClasses(); },
    remove: (...names) => { for (const n of names) classes.delete(String(n)); syncClasses(); },
    toggle(name, force) {
      const on = force === undefined ? !classes.has(name) : !!force;
      if (on) classes.add(String(name)); else classes.delete(String(name));
      syncClasses();
      return on;
    },
    contains: (name) => classes.has(name) || reactClasses("html").includes(name),
    replace(a, b) { if (!classes.delete(a)) return false; classes.add(String(b)); syncClasses(); return true; },
  };
  // `style.colorScheme = "dark"` (or `setProperty("color-scheme", "dark")`) is `style="color-scheme: dark"`: native
  // declares it on <html> (NNDocument.setRootTheme "style": the canvas, CanvasText, light-dark() and form controls follow
  // the used scheme), web islands' pages take the attribute. `style.fontSize` (`setProperty("font-size", …)`: a text-size
  // control) the same way: <html>'s font size, which rem lengths follow (NNDocument.rootFontChanged). Custom properties:
  // lockStyle; other style properties are ignored.
  const declared = (name) => new RegExp("(?:^|;)\\s*" + name + ":\\s*([^;]*)").exec(attrs.get("style") ?? "")?.[1]?.trim() ?? "";
  const scheme = () => declared("color-scheme");
  const fontSize = () => declared("font-size");
  // as Chrome serializes it (`color-scheme: dark; font-size: 20px;`)
  const setRootStyle = (colorScheme, size) => {
    const text = [colorScheme && "color-scheme: " + colorScheme + ";", size && "font-size: " + size + ";"].filter(Boolean).join(" ");
    return text ? setAttribute("style", text) : removeAttribute("style");
  };
  const setScheme = (v) => setRootStyle(v == null ? "" : String(v).trim(), fontSize());
  const setFontSize = (v) => setRootStyle(scheme(), v == null ? "" : typeof v === "number" ? "" : String(v).trim());
  return Object.defineProperties({
    tagName: "HTML",
    nodeName: "HTML",
    localName: "html",
    nodeType: 1,
    $nnLite: "html",
    isConnected: true,
    get ownerDocument() { return document; },
    get parentNode() { return document; },
    parentElement: null,
    getRootNode: () => document,
    // its own listeners, on every event's path between <body> and the document (dom-element.js documentCapture /
    // documentBubble): a native UI event's (a tap's pointerdown, a key) reach them; events only a desktop's pointer
    // fires on the root (pointerleave as a mouse leaves the window) never come (@ui-sdk's Resizable listens so:
    // `el.ownerDocument.documentElement.addEventListener("pointerleave", …)`)
    addEventListener(type, ...rest) { EventTarget.prototype.addEventListener.call(document.documentElement, type, ...rest); },
    removeEventListener(type, ...rest) { EventTarget.prototype.removeEventListener.call(document.documentElement, type, ...rest); },
    dispatchEvent(e) {
      const html = document.documentElement;
      if (!(e instanceof Event) || e.eventPhase !== 0) return EventTarget.prototype.dispatchEvent.call(html, e); // its errors
      dispatchPath(html, e, [document, g]);
      return !e.defaultPrevented;
    },
    contains: (n) => n === document.documentElement || document.contains(n),
    // the root's box: the page's scroll range at its scroll offset (floating-ui's getHTMLOffset)
    getBoundingClientRect() {
      const x = -rootScroll.scrollLeft, y = -rootScroll.scrollTop, width = rootScroll.scrollWidth, height = rootScroll.scrollHeight;
      return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height, toJSON() { return { x, y, width, height }; } };
    },
    style: lockStyle("html", {
      get colorScheme() { return scheme(); },
      set colorScheme(v) { setScheme(v); },
      get fontSize() { return fontSize(); },
      set fontSize(v) { setFontSize(v); },
      setProperty(name, v) { if (name === "color-scheme") setScheme(v); else if (name === "font-size") setFontSize(v); },
      removeProperty(name) {
        const old = name === "color-scheme" ? scheme() : name === "font-size" ? fontSize() : "";
        if (old) (name === "color-scheme" ? setScheme : setFontSize)("");
        return old;
      },
      getPropertyValue: (name) => (name === "color-scheme" ? scheme() : name === "font-size" ? fontSize() : ""),
    }),
    get lang() { return getAttribute("lang") ?? ""; },
    set lang(v) { setAttribute("lang", v); },
    get dir() { return getAttribute("dir") ?? ""; },
    set dir(v) { setAttribute("dir", v); },
    classList,
    dataset,
    getElementsByClassName(names) {
      return classCollection(names, (want) => {
        // Limit the native query when possible. Never interpret a class token as a compound selector.
        const token = want.find((c) => /^[\w-]+$/.test(c));
        return document.querySelectorAll(token ? "." + token : "*").filter((el) => el !== this);
      });
    },
    get className() { return allClasses(); },
    set className(v) { setClassName(v); },
    setAttribute,
    getAttribute,
    hasAttribute: (name) => getAttribute(name) !== null,
    removeAttribute,
    toggleAttribute: own.toggleAttribute,
    // the document's markup: <head> (its inert elements, run-time <style>s) and the shown page's <body> (native)
    get innerHTML() { const r = op("html", 0, { root: "html" }); return "<head>" + headHTML() + "</head>" + (r?.body ?? "<body></body>"); },
    get outerHTML() { const r = op("html", 0, { root: "html" }); return (r?.start ?? "<html>") + "<head>" + headHTML() + "</head>" + (r?.body ?? "<body></body>") + "</html>"; },
    set innerHTML(v) { markupWrite("document.documentElement.innerHTML"); },
    set outerHTML(v) { markupWrite("document.documentElement.outerHTML"); },
  }, Object.getOwnPropertyDescriptors(rootScroll)); // the page's scroll position (web/window.js)
}
