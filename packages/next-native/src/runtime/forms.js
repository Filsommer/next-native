// Forms in islands: DOM-like host instances (input.value, checkbox.checked, focus(), form.requestSubmit()…), FormData
// from the native form state, and React's form actions: `<form action={fn}>` runs fn in a transition with the form
// status (useFormStatus) pending, as react-dom's FormActionEventPlugin does, and the form resets afterwards.
//
// Native owns the controls and their live state. JS -> native, synchronous:
//   __nn.formOp(op, viewId, argJSON) -> resultJSON
//     "state" -> {value, checked, indeterminate, selectionStart, selectionEnd} | null     "set" {value} | {checked} | {indeterminate}
//     "focus" {focusVisible?, preventScroll} | "blur" | "select" | "reset"     "form" -> id of the owning form (0: none)
//     "click" -> true: el.click(), a tap's click and default action run on it (NNDocument.click scripted)
//     "setSelection" {start, end} (setSelectionRange, selectionStart / selectionEnd = v: input masks place the caret)
//     "activeElement" (id 0) -> id of the focused element (0: none)
//     "rect" -> {connected, x, y, width, height, offset*, client*, content*, scroll*, visible} (any element)
//     "scrollIntoView" {block, inline, behavior}     "scrollTo" {x?, y?, behavior?, by?} (an overflow box's offsets)
//     id 0 with {domId}: "scrollIntoView", "rect" of a page element getElementById found (web/document.js)
//     "style" -> {display, position, visibility, opacity, font-size, font-weight, line-height, letter-spacing, background-attachment} (any element)
//     "entries" {submitter} -> [[name, value], …]     "requestSubmit" {submitter}     "submit"
//     "validationMessage" -> {message} (Chrome's built-in one, "" when valid)     "reportField" (native's bubble)
//     "setCustomValidity" {message}     "validateForm" {report} -> bool (form.checkValidity / reportValidity: invalid events)
// Native -> JS: __nnSubmitForm(formId, submitterId, entriesJSON) -> 1 when the form (or its submitter) has a function
//   action, which then runs here; 0 lets native do the default (server action POST, GET navigation).
import { entryOf, fileList, nativeFile, setFormCollector } from "./web/form-data.js";
export { FileList } from "./web/form-data.js"; // the global (web/index.js): input.files' class
import { defineEventHandlers, Event as PlatformEvent, EventTarget, PointerEvent } from "./web/events.js";
import { activate, childFibers, domChanged, domMembers, focused, liveFiber, movedOrder, nativeEvents, nestedDispatch, nodeList, pointer, slotPortal, tagOf, userActivation } from "./dom-element.js";
import { attributeChanged, inserted, observing, replacedChildren } from "./web/mutation-observer.js";
import { DOM_FIXES, domGap } from "./dom-errors.js";
import { registerDOMReceiver } from "./safety-net.js";
import { expireStyles, geometryChanged, geometryEpoch, stylesChanged } from "./web/style-epoch.js";
import { viewportShift } from "./web/window.js";
import { setFrameEventType } from "./web/timing.js";

const g = globalThis;
/** Set by installForms: the reconciler and host config of the islands runtime (the react-dom shim uses them). */
export const runtime = { reconciler: null, host: null };

// Synchronous changes outside a renderer commit, including CSS pseudo-classes.
const styleWrites = new Set(["attributes", "runtimeSheets", "set", "setCustomValidity", "focus", "blur",
  "select", "click", "reset", "requestSubmit", "submit", "reportField", "validateForm", "topLayer"]);
export const op = (name, id, arg) => {
  if (!g.__nn || !g.__nn.formOp) return null;
  // Even a read can build a virtual row and change positions. Evict on any intervening operation.
  const writes = styleWrites.has(name);
  if (writes) stylesChanged();
  else geometryChanged();
  userActivation.scripted++; // the events it sends are scripted (dom-element.js userActivation)
  let r;
  try { r = g.__nn.formOp(name, id, arg === undefined ? "" : JSON.stringify(arg)); } finally {
    userActivation.scripted--;
    // A synchronous listener can cache the style before native finishes its default action.
    if (writes) stylesChanged();
    else geometryChanged();
  }
  return r ? JSON.parse(r) : null;
};
// The UI thread (iOS) or nn-core (Android) owns layout during a synchronous
// JS turn. Keep just the last native reply, never a DOMRect handed to a caller.
// A worker may run concurrently with UIKit. It must keep its read barrier.
let lastId, lastMode, lastRect, lastRevision = -1;
export function readRect(id, mode = undefined) {
  // Mode 3 asks for document membership. A parked route can retain its
  // frame, so a cached geometry reply can't answer that question.
  if (mode !== 3) runtime.flushSheets?.();
  if (g.__nnConcurrentLayout) return op("rect", id, mode);
  if (lastRevision === geometryEpoch && id === lastId && mode === lastMode) return lastRect;
  const r = op("rect", id, mode);
  if (r) {
    lastId = id;
    lastMode = mode;
    lastRect = r;
    lastRevision = geometryEpoch;
    expireStyles();
  }
  return r;
}
const state = (el) => op("state", el.nnId) || {};
const instance = (id) => (id ? runtime.host.instances.get(id) || null : null);
const TYPES = { input: "text", button: "submit", select: "select-one" };
const clicking = new WeakSet(); // HTML's click in progress flag (click())

const element = Object.getOwnPropertyDescriptors({
  get tagName() { return tagOf(this); },
  get type() { return (this.props && this.props.type) || TYPES[this.localName] || this.localName; },
  get name() { return (this.props && this.props.name) || ""; },
  get form() { return instance(op("form", this.nnId)); },
  // any focusable element (a button, [tabindex], a dialog's content…), not only fields: DOM/NNFocus
  focus(options) {
    op("focus", this.nnId, options && typeof options === "object" ? { focusVisible: options.focusVisible, preventScroll: !!options.preventScroll } : {});
    focused.el = this;
  },
  blur() { op("blur", this.nnId); if (focused.el === this) focused.el = null; },
  // HTML's click(): native runs a tap's click on it ("click": the click event to JS, React's onClick included, then
  // unless prevented its activation: a file / colour / date picker, a checkbox's toggle with input + change, a submit or
  // reset, a label's control, a link) without a tap's light dismiss, haptic or keyboard dismissal. A disabled form
  // control does nothing; the click-in-progress flag stops recursion. An older native: DOM listeners only.
  click() {
    if (clicking.has(this)) return;
    clicking.add(this);
    try {
      if (nestedDispatch(() => op("click", this.nnId)) === null) this.dispatchEvent(new PointerEvent("click", { bubbles: true, cancelable: true, composed: true }));
    } finally { clicking.delete(this); }
  },
  // geometry from native layout (CSS px; the border box in viewport coordinates): measuring a ref, as libraries do to
  // truncate, size or scroll
  // Mode 1 asks only for the viewport bounds. Older hosts return the full rect.
  getBoundingClientRect() { return viewRect(readRect(this.nnId, 1)); },
  getClientRects() { const r = readRect(this.nnId); return r && r.connected ? [viewRect(r)] : []; },
  get isConnected() { return !!readRect(this.nnId, 3)?.connected; },
  // offset*, client*, scroll*Width/Height are integers as in a browser; offset* ignore transforms (the layout box)
  get offsetWidth() { return size(this, "offsetWidth"); },
  get offsetHeight() { return size(this, "offsetHeight"); },
  get offsetLeft() { return size(this, "offsetLeft"); },
  get offsetTop() { return size(this, "offsetTop"); },
  get clientWidth() { return size(this, "clientWidth"); },
  get clientHeight() { return size(this, "clientHeight"); },
  get clientLeft() { return size(this, "clientLeft"); }, // the left and top border widths (an older native: 0)
  get clientTop() { return size(this, "clientTop"); },
  get scrollWidth() { return size(this, "scrollWidth"); },
  get scrollHeight() { return size(this, "scrollHeight"); },
  // CSSOM View's offsetParent from native's resolved display / position ("style" op): null when the element is not
  // rendered (display: none on it or an ancestor), fixed, or not connected; else the nearest positioned ancestor (a
  // td / th / table too for a static element), past the island's top <body> (document-lite's: what react-virtuoso and
  // floating-ui test or measure against)
  get offsetParent() {
    const own = op("style", this.nnId) || {};
    if (own.display === "none" || own.position === "fixed" || !this.isConnected) return null;
    let found = null;
    for (let e = hostParent(this); e; e = hostParent(e)) {
      const st = op("style", e.nnId) || {};
      if (st.display === "none") return null;
      if (!found && ((st.position && st.position !== "static") || (own.position === "static" && /^(td|th|table)$/.test(e.localName)))) found = e;
    }
    return found || g.__nnDocument.body;
  },
  get scrollTop() { return (readRect(this.nnId) || {}).scrollTop || 0; },
  set scrollTop(v) { op("scrollTo", this.nnId, { y: Number(v) || 0 }); },
  get scrollLeft() { return (readRect(this.nnId) || {}).scrollLeft || 0; },
  set scrollLeft(v) { op("scrollTo", this.nnId, { x: Number(v) || 0 }); },
  scrollTo(a, b, by) { // (x, y) or ({left, top, behavior}); an overflow box's offsets, clamped by native; "smooth" (or the
    // box's scroll-behavior: smooth with "auto") animates, as Chrome
    const o = typeof a === "object" && a ? { x: a.left, y: a.top, behavior: a.behavior } : { x: a, y: b };
    op("scrollTo", this.nnId, { ...(o.x != null ? { x: Number(o.x) || 0 } : {}), ...(o.y != null ? { y: Number(o.y) || 0 } : {}), ...(o.behavior ? { behavior: String(o.behavior) } : {}), ...(by === true ? { by } : {}) });
  },
  scrollBy(a, b) { // (dx, dy) or ({left, top, behavior}): from where it is (CSSOM View)
    const o = typeof a === "object" && a ? { x: a.left, y: a.top, behavior: a.behavior } : { x: a, y: b };
    const r = readRect(this.nnId) || {};
    this.scrollTo({ ...(o.x != null ? { left: (r.scrollLeft || 0) + (Number(o.x) || 0) } : {}), ...(o.y != null ? { top: (r.scrollTop || 0) + (Number(o.y) || 0) } : {}), ...(o.behavior ? { behavior: o.behavior } : {}) }, undefined, true); // (by: true: it stops at scroll-snap-stop: always)
  },
  // CSSOM View: a boolean is `block: "start"` (true, the default) or `"end"` (false), with `inline: "nearest"`
  scrollIntoView(options) { op("scrollIntoView", this.nnId, scrollOptions(options)); },
  scrollIntoViewIfNeeded(center) { op("scrollIntoView", this.nnId, ifNeeded(center)); },
  // the element tree an island rendered (its fibers; elements outside the island are not reachable): what shadcn's
  // input group does on a tap (`e.target.closest("button")`, `e.currentTarget.parentElement?.querySelector("input")`)
  get parentElement() { return hostParent(this); },
  get parentNode() { return hostParent(this); },
  getAttribute(name) {
    // `style`: the inline style's text as a DOM serializes it (React's style object and JS's own properties), not the
    // object: recharts' legend wrapper (recharts-native)
    if (String(name).toLowerCase() === "style" && !(this.attrs && "style" in this.attrs) && typeof this.style?.cssText === "string") return this.style.cssText || null;
    const v = attribute(this, name); return v == null || v === false ? null : v === true ? "" : String(v);
  },
  hasAttribute(name) { const v = attribute(this, name); return v != null && v !== false; },
  // attributes set from JS (base-ui-docs' table cells: `setAttribute("data-scrollable", "")`) reach native as a props
  // update, so the element's [data-scrollable] rules apply; React's later commits leave them alone, as in a DOM
  setAttribute(name, value) { setAttribute(this, name, String(value)); },
  removeAttribute(name) { setAttribute(this, name, null); },
  // the element children (base-ui-docs' `el.children[0]`, observed for overflow)
  get children() { return nodeList([...hostChildren(this)]); },
  get firstElementChild() { for (const c of hostChildren(this)) return c; return null; },
  get lastElementChild() { let last = null; for (const c of hostChildren(this)) last = c; return last; },
  get childElementCount() { let n = 0; for (const _ of hostChildren(this)) n++; return n; },
  matches(selector) { return parseSelector(selector).some((s) => matchesComplex(this, s)); },
  closest(selector) {
    const list = parseSelector(selector);
    for (let e = this; e; e = hostParent(e)) if (list.some((s) => matchesComplex(e, s))) return e;
    return null;
  },
  // moves one of this element's children to its end (cmdk sorts its items by score so); a new node has no native form
  appendChild(child) {
    if (!child || !child.fiber || hostParent(child) !== this) throw domGap("next-native: appendChild in a native client component moves one of the element's own children (a new node needs a DOM)", TypeError);
    domChanged();
    const moved = this.$moved || (this.$moved = []);
    const i = moved.indexOf(child);
    if (i >= 0) moved.splice(i, 1);
    moved.push(child);
    inserted(this, child, null, false);
    runtime.host.moveChild(this, child);
    return child;
  },
  contains(other) { for (let e = other; e; e = hostParent(e)) if (e === this) return true; return false; },
  querySelector(selector) { const list = parseSelector(selector); for (const e of hostDescendants(this)) if (list.some((s) => matchesComplex(e, s))) return e; return null; },
  querySelectorAll(selector) { const list = parseSelector(selector); return [...hostDescendants(this)].filter((e) => list.some((s) => matchesComplex(e, s))); },
  // live HTMLCollections of the descendants (recharts' CartesianAxis keeps its tick labels' collection and measures them
  // when it sizes an `auto` axis, after later renders changed the ticks)
  getElementsByClassName(names) {
    return classCollection(names, () => hostDescendants(this));
  },
  getElementsByTagName(tag) {
    const t = String(tag).toLowerCase();
    return liveCollection(() => [...hostDescendants(this)].filter((e) => t === "*" || e.localName === t));
  },
});
/** A live collection. Class names are literal tokens, including colons and other CSS punctuation. */
export function classCollection(names, descendants) {
  const want = String(names).split(/[\t\n\f\r ]+/).filter(Boolean);
  return liveCollection(() => (want.length ? [...descendants(want)].filter((e) => {
    const has = String(e.getAttribute("class") || "").split(/[\t\n\f\r ]+/);
    return want.every((c) => has.includes(c));
  }) : []));
}
/** An HTMLCollection whose items are `list()` at each read (indexes, length, item(), iteration). */
function liveCollection(list) {
  const methods = { item: (i) => list()[i] ?? null, namedItem: (n) => list().find((e) => e.getAttribute("id") === n || e.getAttribute("name") === n) ?? null,
    [Symbol.iterator]: () => list()[Symbol.iterator]() };
  return new Proxy(methods, {
    get(t, k) {
      if (k === "length") return list().length;
      if (typeof k === "string" && /^\d+$/.test(k)) return list()[Number(k)];
      return t[k];
    },
    has: (t, k) => k === "length" || k in t || (typeof k === "string" && /^\d+$/.test(k) && Number(k) < list().length),
    ownKeys: () => [...list().keys()].map(String),
    getOwnPropertyDescriptor: (t, k) => (typeof k === "string" && /^\d+$/.test(k) && Number(k) < list().length
      ? { value: list()[Number(k)], enumerable: true, configurable: true } : undefined),
  });
}

// ---- the island's element tree (React fibers: HostComponent = 5, HostRoot = 3, HostPortal = 4) ----------------------
const HOST = 5;
export function hostParent(inst) {
  if (inst.$up !== undefined) return inst.$up; // a head element (web/document.js): its <head> / <body>
  for (let f = inst.fiber && inst.fiber.return; f; f = f.return) {
    if (f.tag === HOST && f.stateNode && f.stateNode.localName) return f.stateNode;
    if (f.tag === 3 || (f.tag === 4 && !slotPortal(f))) return null; // a slot's island: up to the slot (dom-element.js)
  }
  return null;
}
function* hostDescendants(inst) {
  const fiber = liveFiber(inst.fiber);
  if (fiber) yield* below(fiber);
}
function* below(fiber) {
  for (const f of hostChildFibers(fiber)) { yield f.stateNode; yield* below(f); }
}
// the host elements right below `inst` (not below another host element), in the DOM's order (movedOrder)
function hostChildren(inst) {
  const fiber = liveFiber(inst.fiber);
  return fiber ? hostChildFibers(fiber).map((f) => f.stateNode) : [];
}
function hostChildFibers(fiber) {
  const inst = fiber.stateNode, all = childFibers(fiber, false);
  const list = inst && inst.$replaced ? all.filter((f) => !f.stateNode.$gone) : all; // replaced by a script's text: setText
  if (!inst || !inst.$moved) return list;
  return movedOrder(inst, list.map((f) => f.stateNode)).map((n) => list.find((f) => f.stateNode === n));
}
export const ATTRIBUTE_PROPS = { class: "className", for: "htmlFor", tabindex: "tabIndex", readonly: "readOnly", maxlength: "maxLength",
  autoplay: "autoPlay", playsinline: "playsInline", srclang: "srcLang" };
function setAttribute(inst, name, value) {
  name = String(name).toLowerCase();
  if (name === "style") return; // a style string has no native form: React's style prop does
  if (observing(inst)) attributeChanged(inst, name, attribute(inst, name), value);
  (inst.attrs || (inst.attrs = {}))[name] = value;
  runtime.host.updateProps(inst, { [ATTRIBUTE_PROPS[name] || name]: value });
}
export function attribute(inst, name) {
  const p = inst.props || {};
  name = String(name).toLowerCase();
  // a tap on a summary, close(), Escape change `open` natively (DOM/NNTopLayer)
  if (name === "open" && (inst.localName === "details" || inst.localName === "dialog")) return inst.open ? "" : null;
  if (inst.attrs && name in inst.attrs) return inst.attrs[name];
  if (name.startsWith("data-") || name.startsWith("aria-")) { const v = p[name]; return typeof v === "boolean" ? String(v) : v; } // React DOM: "true" / "false"
  return p[ATTRIBUTE_PROPS[name] || name] ?? p[name.replace(/-([a-z])/g, (_, c) => c.toUpperCase())];
}
// selectors: lists of complex selectors (descendant ` ` and child `>` combinators) of compound ones (tag, #id, .class,
// [attr], [attr=value], [attr~=value], [attr^=value], [attr$=value], [attr*=value], :not(<compounds>): cmdk's
// `[cmdk-item=""]:not([aria-disabled="true"])`) and the state pseudo-classes in STATE; another pseudo-class matches nothing
const selectorCache = new Map();
function parseSelector(selector) {
  let list = selectorCache.get(selector);
  if (list) return list;
  list = String(selector).split(/,(?![^(]*\))/).map((complex) => {
    const parts = [];
    let combinator = null;
    for (const token of complex.trim().replace(/\s*>\s*/g, " > ").split(/\s+(?![^(]*\))(?![^[]*\])/)) {
      if (token === ">") { combinator = ">"; continue; }
      if (token) { parts.push({ compound: token, combinator: parts.length ? combinator || " " : null }); combinator = null; }
    }
    return parts;
  }).filter((p) => p.length);
  if (selectorCache.size > 200) selectorCache.clear();
  selectorCache.set(selector, list);
  return list;
}
// the user-action and input pseudo-classes, from the state JS has (Chrome / Safari match them in el.matches too): `:active`
// from a touch's pointerdown to its end on the element it began on and its ancestors (ui-skills-conformance: native
// painted the :active style but el.matches(":active") stayed false); `:focus` / `:focus-within` document.activeElement's
const FORM_CONTROL = new Set(["button", "input", "select", "textarea", "fieldset", "optgroup", "option"]);
const within = (inst, el) => { for (let e = el; e; e = hostParent(e)) if (e === inst) return true; return false; };
const STATE = {
  active: (inst) => pointer.active && within(inst, pointer.down),
  focus: (inst) => focused.el === inst,
  "focus-within": (inst) => within(inst, focused.el),
  disabled: (inst) => FORM_CONTROL.has(inst.localName) && present(attribute(inst, "disabled")),
  enabled: (inst) => FORM_CONTROL.has(inst.localName) && !present(attribute(inst, "disabled")),
  checked: (inst) => inst.localName === "input" && !!inst.checked,
};
function matchesCompound(inst, compound) {
  const m = /^(\*|[a-zA-Z][\w-]*)?((?:[.#][\w-]+|\[[^\]]+\]|:not\([^()]*\)|:[a-z-]+(?![\w(-]))*)$/.exec(compound);
  if (!m) return false;
  if (m[1] && m[1] !== "*" && m[1].toLowerCase() !== inst.localName) return false;
  for (const [, kind, name, attr, not, pseudo] of m[2].matchAll(/([.#])([\w-]+)|\[([^\]]+)\]|:not\(([^()]*)\)|:([a-z-]+)/g)) {
    if (not !== undefined) { if (not.split(",").some((c) => matchesCompound(inst, c.trim()))) return false; }
    else if (pseudo !== undefined) { if (!(STATE[pseudo] && STATE[pseudo](inst))) return false; }
    else if (kind === "#") { if (attribute(inst, "id") !== name) return false; }
    else if (kind === ".") { if (!String(attribute(inst, "class") || "").split(/\s+/).includes(name)) return false; }
    else {
      const a = /^\s*([\w-]+)\s*(?:([~^$*|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s]*)))?\s*$/.exec(attr);
      if (!a) return false;
      const raw = attribute(inst, a[1]);
      if (raw == null || raw === false) return false;
      if (!a[2]) continue;
      const v = String(raw), want = a[3] ?? a[4] ?? a[5] ?? "";
      const ok = a[2] === "=" ? v === want : a[2] === "~=" ? v.split(/\s+/).includes(want) : a[2] === "^=" ? v.startsWith(want)
        : a[2] === "$=" ? v.endsWith(want) : a[2] === "*=" ? v.includes(want) : v === want || v.startsWith(want + "-");
      if (!ok) return false;
    }
  }
  return true;
}
/** Whether an element (an island's, or a head element of web/document.js) matches a selector list. */
export const matchesSelector = (inst, selector) => parseSelector(selector).some((s) => matchesComplex(inst, s));
function matchesComplex(inst, parts, i = parts.length - 1) {
  if (!matchesCompound(inst, parts[i].compound)) return false;
  if (i === 0) return true;
  if (parts[i].combinator === ">") { const p = hostParent(inst); return !!p && matchesComplex(p, parts, i - 1); }
  for (let p = hostParent(inst); p; p = hostParent(p)) if (matchesComplex(p, parts, i - 1)) return true;
  return false;
}

// Mode 2 returns untransformed box dimensions in this order. A previous host
// returns the full record. Positions and intrinsic scrollWidth still need it.
const dimensionIndex = { offsetWidth: 0, offsetHeight: 1, clientWidth: 2, clientHeight: 3, clientLeft: 4, clientTop: 5, scrollHeight: 6 };
function size(el, key) { return boxSize(el.nnId, key); }
export function boxSize(id, key) {
  const index = dimensionIndex[key];
  const r = readRect(id, index === undefined ? undefined : 2) || {};
  if (Array.isArray(r)) return Math.round(r[index]) || 0;
  return Math.round(r[key] ?? (key === "offsetWidth" ? r.width : key === "offsetHeight" ? r.height : 0) ?? 0) || 0;
}
/** scrollIntoView's argument as the native op takes it (CSSOM View: true is `block: "start"`, false `"end"`). */
export const scrollOptions = (options) => (typeof options === "object" && options ? options : options === false ? { block: "end" } : {});
/** Chrome's (Android's too) non-standard scrollIntoViewIfNeeded(centerIfNeeded = true): nothing when the element is in
 *  view, else centred (partly in view: to the nearest edge), on both axes; false: to the nearest edge. */
export const ifNeeded = (center) => { const a = center === false ? "nearest" : "center-if-needed"; return { block: a, inline: a }; };
/** A rect in the viewport (getBoundingClientRect): as JS sees the page's scroll (web/window.js scrollFrom). */
export function viewRect(r) {
  const s = viewportShift();
  return domRect(s && r ? { ...r, x: (r.x || 0) + s.x, y: (r.y || 0) + s.y } : r);
}
export function domRect(r) {
  const x = (r && r.x) || 0, y = (r && r.y) || 0, width = (r && r.width) || 0, height = (r && r.height) || 0;
  return { x, y, width, height, top: y, left: x, right: x + width, bottom: y + height, toJSON() { return { x, y, width, height }; } };
}
const base = Object.create(Object.prototype, element);
// EventTarget, classList, dataset, style, the node tree, compareDocumentPosition (dom-element.js)
Object.defineProperties(base, domMembers({ hostParent, hostChildren, attribute, setAttribute }, (inst, name, remove) => {
  const d = inst.dom;
  if (remove) {
    d.sent?.delete(name);
    if (!inst.handlers?.[name] && !inst.handlers?.[name + "Capture"])
      runtime.host.updateProps(inst, { $events: nativeEvents(inst.handlers, inst) });
    return;
  }
  if ((inst.handlers && inst.handlers[name]) || (d.sent && d.sent.has(name))) return;
  (d.sent || (d.sent = new Set())).add(name);
  runtime.host.updateProps(inst, { $events: nativeEvents(inst.handlers, inst) });
}, (inst, style) => runtime.host.updateProps(inst, { style })));
// `el.textContent = v` where the element's one child is a text node (react-spring's animated text children, a counter):
// that text, as the DOM's one new text node shows it; on an element without children (react-type-animation types into
// an empty span) a text node of the script's own, kept for the next writes and read back; other children are replaced
// by it (setText)
const textContent = Object.getOwnPropertyDescriptor(base, "textContent");
Object.defineProperty(base, "textContent", { ...textContent, set(v) { setText(this, v); },
  get() { return this.$text && this.childNodes.length === 0 ? this.$text.text : textContent.get.call(this); } });
// `el.innerHTML = s` where `s` holds no markup (no "<": countup.js prints its number so): its text, as textContent's
// (HTML parses such a string into one text node: character references decoded, CR LF as LF; null is ""; the children it
// replaces: setText); a string with
// markup changes nothing natively, as before (the scan keeps a module that may assign one a web island: compiler/dom.ts
// textOnlyHTML).
// Read (and `outerHTML`): the element's markup as Chrome's DOM serializes it after React DOM rendered the same props
// (HTML §13.3), from native's tree: its elements, attributes and text, server children and dangerouslySetInnerHTML
// content included (formOp "html": DOM/NNHTMLSerializer, both twins). Not yet in a native document (a ref read during a
// render, tests without a native): its text as HTML serializes it while it holds only text, else "".
Object.defineProperty(base, "innerHTML", { configurable: true,
  get() { return serialized(this, false); },
  set(v) { const text = v == null ? "" : String(v); if (!text.includes("<")) setText(this, decodeHTML(text)); } });
// (setting outerHTML replaces the element: a DOM use the scan reports, compiler/dom.ts)
Object.defineProperty(base, "outerHTML", { configurable: true,
  get() { return serialized(this, true); },
  set() { throw domGap("next-native: setting `outerHTML` is not available in native client components. " + DOM_FIXES); } });
/** innerHTML / outerHTML: native's serialization of the element (formOp "html"). */
export function serialized(inst, outer) {
  const r = op("html", inst.nnId, { outer });
  if (r && typeof r.html === "string") return r.html;
  const text = inst.childNodes.every((c) => c.nodeType === 3) ? escapeHTML(inst.textContent) : "";
  return outer ? `<${inst.localName}>${text}</${inst.localName}>` : text;
}
// constraint validation (HTML §4.10.20) of input, select, textarea and button: native's built-in verdict and Chrome's
// message (Forms/NNForms builtInMessage) with the custom error setCustomValidity() keeps here and natively (`:invalid`,
// a submit's validation and its bubble: NNForms.validationMessage); a number's range and step flags as Chrome sets them
const validation = Object.getOwnPropertyDescriptors({
  get willValidate() { return willValidate(this); },
  get validationMessage() { return willValidate(this) ? this.$custom || builtInMessage(this) : ""; },
  get validity() { return validity(this); },
  checkValidity() { return checkValidity(this, false); },
  // Chrome also shows its bubble at the field when no listener cancelled `invalid`: native's (NNValidationBubble / toast)
  reportValidity() { return checkValidity(this, true); },
  setCustomValidity(...a) { setCustomValidity(this, a); op("setCustomValidity", this.nnId, { message: this.$custom }); },
  // the reflected `disabled` (a script's `el.disabled = true` bars it natively too: NNForms.isDisabled)
  get disabled() { return present(attribute(this, "disabled")); },
  set disabled(v) { setAttribute(this, "disabled", !!v); },
});
const field = Object.create(base, Object.getOwnPropertyDescriptors({
  // a number field's text that is no valid floating-point number (typed: bad input) reads as "" (Chrome)
  // a colour field's value is a valid simple colour, lowercase, else #000000 (HTML's sanitization; the controls sanitize too)
  get value() {
    const v = state(this).value ?? "", type = inputType(this);
    if (type === "color") return /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : "#000000";
    return v && type === "number" && Number.isNaN(parseNumber(v)) ? "" : v;
  },
  set value(v) { op("set", this.nnId, { value: String(v) }); },
  // HTML's defaultValue reflects the `value` attribute: React's `defaultValue` (a controlled field's `value`, which react-dom
  // syncs to the attribute), a server-rendered field's `value`; a textarea's, its text. Not a property of <select>.
  get defaultValue() {
    if (this.localName === "select") return undefined;
    const p = this.props || {}, set = this.attrs && "value" in this.attrs ? this.attrs.value : null;
    const v = set ?? p.defaultValue ?? p.value ?? (this.localName === "textarea" ? this.textContent : null);
    return v == null ? "" : String(v);
  },
  // the `value` attribute (getAttribute reads it); natively the default, which a field not edited yet shows
  set defaultValue(v) {
    if (this.localName === "select") return;
    (this.attrs || (this.attrs = {})).value = String(v);
    runtime.host.updateProps(this, { defaultValue: String(v) });
  },
  get checked() { return !!state(this).checked; },
  set checked(v) { op("set", this.nnId, { checked: !!v }); },
  // a checkbox's `indeterminate` (a property only, HTML): native keeps it for `:indeterminate` (Forms/NNFormStates)
  get indeterminate() { return !!state(this).indeterminate; },
  set indeterminate(v) { op("set", this.nnId, { indeterminate: !!v }); },
  // null where HTML gives no selection (checkbox, radio, range, date, color…; Android's state has numbers for every control)
  get selectionStart() { return selectable(this) ? state(this).selectionStart ?? null : null; },
  // HTML's setSelectionRange (text, search, url, tel, password inputs and textareas; others throw InvalidStateError):
  // input masks (react-number-format, react-phone-number-input's input-format) place the caret in every change handler;
  // without it their handler threw and the field showed its old value (npm-sample-2 §3.3)
  setSelectionRange(start, end, direction) {
    if (!selectable(this)) throw domException("InvalidStateError", "The input element's type ('" + this.type + "') does not support selection.");
    const len = this.value.length, clamp = (n) => Math.min(Math.max(0, Math.trunc(Number(n)) || 0), len);
    let s = clamp(start), e = end === undefined ? s : clamp(end);
    if (s > e) s = e;
    op("setSelection", this.nnId, { start: s, end: e });
  },
  set selectionStart(v) { const e = this.selectionEnd; this.setSelectionRange(v, Math.max(Number(v) || 0, e ?? 0)); },
  set selectionEnd(v) { const s = this.selectionStart ?? 0; this.setSelectionRange(Math.min(s, Number(v) || 0), v); },
  get selectionDirection() { return selectable(this) ? "none" : null; },
  get selectionEnd() { return selectable(this) ? state(this).selectionEnd ?? null : null; },
  select() { op("select", this.nnId); },
  // file inputs: the picked files (the same FileList until the choice changes)
  get files() {
    if (this.type !== "file") return null;
    const list = op("files", this.nnId) || [];
    const key = JSON.stringify(list);
    if (!this.picked || this.picked.key !== key) {
      const files = fileList(list.map(nativeFile));
      this.picked = { key, files };
    }
    return this.picked.files;
  },
  // date and time inputs open their picker; HTML's valueAsNumber/valueAsDate (below)
  showPicker() { op("showPicker", this.nnId); },
  get valueAsNumber() { return asNumber(inputType(this), this.value); },
  set valueAsNumber(n) {
    const t = inputType(this);
    if (!DATE_TYPES.has(t) && t !== "number" && t !== "range") throw domException("InvalidStateError", "This input element does not support Number values.");
    n = Number(n);
    if (n === Infinity || n === -Infinity) throw new TypeError("Failed to set the 'valueAsNumber' property on 'HTMLInputElement': The value provided is infinite.");
    this.value = fromNumber(t, n, DATE_TYPES.has(t) ? stepRange(this).step : NaN);
  },
  // HTML's stepUp()/stepDown() of number, range, date and time inputs (Chrome 157's InputType::ApplyStep)
  stepUp(n = 1) { applyStep(this, Math.trunc(Number(n)) || 0, "stepUp"); },
  stepDown(n = 1) { applyStep(this, -(Math.trunc(Number(n)) || 0), "stepDown"); },
  get valueAsDate() { const n = DATE_TYPES.has(this.type) && this.type !== "datetime-local" ? asNumber(this.type, this.value) : NaN; return Number.isNaN(n) ? null : new Date(this.type === "month" ? monthMs(n) : n); },
  set valueAsDate(d) { this.value = d == null ? "" : fromNumber(this.type, this.type === "month" ? (d.getUTCFullYear() - 1970) * 12 + d.getUTCMonth() : d.getTime(), stepRange(this).step); },
}));
Object.defineProperties(field, validation);

const inputType = (el) => String(el.type).toLowerCase();
// ---- number fields: HTML's valid floating-point number, the step range and stepUp/stepDown (Chrome 157's
// number_input_type.cc, step_range.cc, InputType::ApplyStep); native keeps the same rules (NNNumberValue) ----
const FLOAT = /^-?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;
function parseNumber(s) { if (!FLOAT.test(s)) return NaN; const n = Number(s); return Number.isFinite(n) ? n : NaN; }
const tidy = (x) => (Number.isFinite(x) ? Number(x.toPrecision(15)) : x); // decimal arithmetic's results (0.1 × 3 is 0.3)
const roundAway = (x) => Math.sign(x) * Math.round(Math.abs(x)); // Decimal::Round: half away from zero
// Chrome's step description per steppable type (number_input_type.cc, date_input_type.cc… StepRange::StepDescription):
// [default step, step scale, default step base, integer rule: "parsed" (date, month, week: the attribute's number rounded,
// at least 1) or "scaled" (time, datetime-local: whole milliseconds)], and the types' default minimum / maximum
// (DateComponents' limits: 0001-01-01 … 275760-09-13); a date's number is ms, a month's months since 1970-01
const STEP = { number: [1, 1, 0], range: [1, 1, 0], date: [1, 864e5, 0, "parsed"], month: [1, 1, 0, "parsed"],
  week: [1, 6048e5, -2592e5, "parsed"], time: [60, 1000, 0, "scaled"], "datetime-local": [60, 1000, 0, "scaled"] };
const LIMITS = { range: [0, 100], date: [-62135596800000, 864e13], "datetime-local": [-62135596800000, 864e13], month: [-23628, 3285488],
  time: [0, 86399999], week: [-62135596800000, 8639999568000000] };
/** {min, max, step (NaN: "any"), base, real}: the step base is min, else the value attribute (React keeps it in step with
 *  the value), else the type's default; `real`: a number's or range's (float tolerance in stepMismatch). */
function stepRange(el) {
  const t = inputType(el), p = el.props || {}, [defStep, scale, defBase, rule] = STEP[t] || STEP.number;
  const parse = (v) => (v == null || v === false ? NaN : asNumber(t === "range" ? "number" : t, String(v)));
  const min = parse(attribute(el, "min")), max = parse(attribute(el, "max")), raw = attribute(el, "step");
  const s = raw == null || raw === false ? "" : String(raw), parsed = parseNumber(s);
  const value = parse(p.defaultValue ?? p.value), [lo, hi] = LIMITS[t] || [-Number.MAX_VALUE, Number.MAX_VALUE];
  let step = defStep * scale;
  if (s.toLowerCase() === "any") step = NaN;
  else if (parsed > 0) step = rule === "parsed" ? Math.max(Math.round(parsed), 1) * scale : rule === "scaled" ? Math.max(Math.round(parsed * scale), 1) : parsed;
  return { min: Number.isNaN(min) ? lo : min, max: Number.isNaN(max) ? hi : max, hasMin: !Number.isNaN(min), hasMax: !Number.isNaN(max),
    step, base: !Number.isNaN(min) ? min : !Number.isNaN(value) ? value : defBase, real: !rule };
}
function stepMismatch(v, r) {
  if (!(r.step > 0) || !Number.isFinite(v)) return false;
  const d = Math.abs(v - r.base);
  if (!Number.isFinite(d) || d / 2 ** 53 > r.step) return false;
  const rem = Math.abs(d - r.step * roundAway(d / r.step)), err = r.real ? r.step / 2 ** 24 : 0;
  return err < rem && rem < r.step - err;
}
// HTML's stepUp()/stepDown() (Chrome 157's InputType::StepUp + ApplyStep): a value that is no number is 0 (1970-01-01,
// midnight), snapped to the step in the direction, clamped to the aligned minimum / maximum, never against the direction
const STEPPABLE = new Set(["number", "range", "date", "month", "week", "time", "datetime-local"]);
function applyStep(el, count, method) {
  const t = inputType(el), fail = `Failed to execute '${method}' on 'HTMLInputElement': `;
  if (!STEPPABLE.has(t)) throw domException("InvalidStateError", fail + "This form element is not steppable.");
  const r = stepRange(el), { base, step } = r;
  if (!(step > 0)) throw domException("InvalidStateError", fail + "This form element does not have an allowed value step.");
  if (r.min > r.max) return;
  const divided = (r.max - base) / step;
  if (base - step === base || !Number.isFinite(base / step)) return;
  let alignedMax = divided === Math.floor(divided) ? r.max : tidy(base + Math.floor(divided) * step);
  if (alignedMax > r.max) alignedMax = tidy(alignedMax - step);
  if (!Number.isFinite(alignedMax)) return;
  let current = asNumber(t === "range" ? "number" : t, el.value);
  const invalid = Number.isNaN(current);
  if (invalid) current = 0;
  const mismatch = stepMismatch(current, r);
  let v = current;
  if (mismatch) {
    if (count < 0) { v = base + Math.floor((v - base) / step) * step; count++; }
    else if (count > 0) { v = base + Math.ceil((v - base) / step) * step; count--; }
  }
  v = tidy(v + step * count);
  if (!mismatch && v < 1e21) v = tidy(base + roundAway((v - base) / step) * step);
  if (v < r.min) v = tidy(base + Math.ceil((r.min - base) / step) * step);
  if (v > r.max) v = alignedMax;
  if (!invalid && ((count < 0 && current < v) || (count > 0 && current > v))) return;
  el.value = fromNumber(t, v, step);
}
// ---- constraint validation in islands: the flags of native's verdict (its message is Chrome's: Forms/NNForms) ----
const NOT_VALIDATED = new Set(["hidden", "reset", "button", "image"]);
function willValidate(el) {
  const name = el.localName;
  if (name === "button") return (attribute(el, "type") || "submit").toString().toLowerCase() === "submit" && !barred(el);
  if (name !== "input" && name !== "select" && name !== "textarea") return false;
  if (name === "input" && NOT_VALIDATED.has(inputType(el))) return false;
  return !barred(el) && !(name !== "select" && attribute(el, "readonly") != null && attribute(el, "readonly") !== false);
}
function barred(el) {
  for (let e = el; e; e = hostParent(e)) {
    if (e.localName === "datalist") return true;
    const d = attribute(e, "disabled");
    if (d != null && d !== false && (e === el || e.localName === "fieldset")) return true;
  }
  return false;
}
const FLAGS = ["valueMissing", "typeMismatch", "patternMismatch", "tooLong", "tooShort", "rangeUnderflow", "rangeOverflow", "stepMismatch", "badInput", "customError"];
// native's constraint checks (NNForms.builtInError, both twins): the flag of the constraint the element fails and
// Chrome's message for it ({} when it satisfies them)
const builtInError = (el) => op("validationMessage", el.nnId) || {};
const builtInMessage = (el) => builtInError(el).message || "";
// A native binary before exact-rules sends the message alone: its flag by Chrome's message, as native wrote it (that
// binary's fixed English texts, never an app's). Newer binaries send the flag; drop this at the next NN_ABI.
const legacyFlag = (message) => /^Please (fill|select (an item|one|a file)|check this box)/.test(message) ? "valueMissing"
  : /^Please lengthen/.test(message) ? "tooShort" : /^Please match/.test(message) ? "patternMismatch"
  : /^Value must be .*(greater|or later)/.test(message) ? "rangeUnderflow" : /^Value must be/.test(message) ? "rangeOverflow"
  : /^Please enter a valid value/.test(message) ? "stepMismatch" : /^Please enter a number/.test(message) ? "badInput" : "typeMismatch";
const INTERFACE = { input: "Input", select: "Select", textarea: "TextArea", button: "Button", fieldset: "FieldSet", output: "Output" };
/** setCustomValidity(message): HTML's custom validity error message (a DOMString: null is "null"); "" clears it. */
function setCustomValidity(el, args) {
  if (!args.length) throw new TypeError(`Failed to execute 'setCustomValidity' on 'HTML${INTERFACE[el.localName]}Element': 1 argument required, but only 0 present.`);
  el.$custom = String(args[0]);
}
function validity(el) {
  const flags = Object.fromEntries(FLAGS.map((k) => [k, false]));
  // exact-rules: the flag native's constraint check names, never parsed from the message
  const error = willValidate(el) ? builtInError(el) : {}, message = error.message || "";
  const flag = !message ? "" : typeof error.flag === "string" ? error.flag : legacyFlag(message);
  if (inputType(el) === "number" && el.localName === "input") {
    const raw = state(el).value ?? "", n = parseNumber(raw), r = stepRange(el);
    if (raw && Number.isNaN(n)) flags.badInput = true;
    else if (raw) { flags.rangeUnderflow = r.hasMin && n < r.min; flags.rangeOverflow = r.hasMax && n > r.max; flags.stepMismatch = stepMismatch(n, r); }
    // a required field's bad input is also valueMissing (its value is "": Chrome's TextFieldInputType::ValueMissing)
    if (flag === "valueMissing" || (flags.badInput && present(attribute(el, "required")))) flags.valueMissing = true;
  } else if (FLAGS.includes(flag)) flags[flag] = true;
  flags.customError = !!el.$custom; // whether or not the element is validated (Chrome's ValidityState)
  flags.valid = !FLAGS.some((k) => flags[k]);
  return flags;
}
/** checkValidity() / reportValidity() of an element: an invalid candidate gets `invalid` (cancelable, not bubbling) as
 *  native's events reach islands (islands.js __nnDispatch): one event (a serial) offered up the element path, the first
 *  element with a handler or listener runs the whole path (ancestors' capture listeners, React's capture handlers and
 *  its onInvalid along the path; no bubble phase), then (`report`, not cancelled) native's bubble with its message,
 *  read after the listeners (one may set a custom one). */
let invalidSerial = 0;
function checkValidity(el, report) {
  if (!willValidate(el) || validity(el).valid) return true;
  let r = 0;
  const payload = JSON.stringify({ $nnTarget: el.nnId, $nnEvent: "invalid" + ++invalidSerial });
  for (let e = el; e && g.__nnDispatch && !(r & 2); e = hostParent(e)) r |= g.__nnDispatch(e.nnId, "onInvalid", payload);
  if (report && !(r & 4)) op("reportField", el.nnId);
  return false;
}
// ---- valueAsNumber / valueAsDate of date, time, month, week, datetime-local, number and range inputs (HTML §4.10.5) --
const DATE_TYPES = new Set(["date", "time", "datetime-local", "month", "week"]);
const pad = (n, w = 2) => String(n).padStart(w, "0");
// Date.UTC, also for years 0–99 (Date.UTC reads them as 1900–1999)
const utc = (y, mo, d) => new Date(0).setUTCFullYear(y, mo, d);
const monthMs = (m) => utc(1970 + Math.floor(m / 12), ((m % 12) + 12) % 12, 1);
function asNumber(type, v) {
  let m;
  if (type === "number" || type === "range") return parseNumber(v);
  if (type === "date" && (m = /^(\d{4,})-(\d\d)-(\d\d)$/.exec(v))) return utc(+m[1], m[2] - 1, +m[3]);
  if (type === "month" && (m = /^(\d{4,})-(\d\d)$/.exec(v))) return (m[1] - 1970) * 12 + (m[2] - 1);
  if (type === "time" && (m = /^(\d\d):(\d\d)(?::(\d\d)(?:\.(\d{1,3}))?)?$/.exec(v))) return ((+m[1] * 60 + +m[2]) * 60 + +(m[3] || 0)) * 1000 + +((m[4] || "0").padEnd(3, "0"));
  if (type === "datetime-local" && (m = /^(\d{4,}-\d\d-\d\d)[T ](.+)$/.exec(v))) return asNumber("date", m[1]) + asNumber("time", m[2]);
  if (type === "week" && (m = /^(\d{4,})-W(\d\d)$/.exec(v))) {
    const jan4 = utc(+m[1], 0, 4), day = (new Date(jan4).getUTCDay() + 6) % 7; // the Monday of week 1
    return jan4 - day * 864e5 + (m[2] - 1) * 7 * 864e5;
  }
  return NaN;
}
/** HTML's number → string of a type; a time's seconds / milliseconds as Chrome writes them for the allowed step
 *  (BaseTemporalInputType::SerializeWithComponents: a step of whole minutes shows them only when set, whole seconds
 *  always the seconds, else always the milliseconds). */
function fromNumber(type, n, step = NaN) {
  if (!Number.isFinite(n)) return "";
  if (type === "number" || type === "range") return String(n);
  if (type === "month") { const d = new Date(monthMs(Math.floor(n))); return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}`; }
  const d = new Date(n);
  const date = `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const s = d.getUTCSeconds(), ms = d.getUTCMilliseconds();
  const sec = ms || (step > 0 && step % 1000) ? 2 : s || (step > 0 && step % 60000) ? 1 : 0;
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}${sec ? ":" + pad(s) : ""}${sec === 2 ? "." + pad(ms, 3) : ""}`;
  if (type === "date") return date;
  if (type === "time") return time;
  if (type === "datetime-local") return `${date}T${time}`;
  if (type === "week") { // the ISO week: the year and week of the date's Thursday
    const t = new Date(utc(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    t.setUTCDate(t.getUTCDate() + 3 - ((t.getUTCDay() + 6) % 7));
    const y = t.getUTCFullYear();
    return `${pad(y, 4)}-W${pad(1 + Math.floor((t - utc(y, 0, 1)) / 864e5 / 7))}`;
  }
  return "";
}
const form = Object.create(base, Object.getOwnPropertyDescriptors({
  requestSubmit(submitter) { op("requestSubmit", this.nnId, { submitter: submitter ? submitter.nnId : 0 }); },
  // HTML's static / interactive validation of the form's fields (native: their invalid events, the first unhandled
  // one's bubble); an island's own fields and server-rendered ones alike
  checkValidity() { return op("validateForm", this.nnId, { report: false }) !== false; },
  reportValidity() { return op("validateForm", this.nnId, { report: true }) !== false; },
  submit() { op("submit", this.nnId); },
  reset() { op("reset", this.nnId); resetOutputs(this); },
}));
// ---- <output> (HTML §4.10.12): its value is its text; `defaultValue` keeps the text from before the first `value` set
// (the default value override) and form.reset() puts it back. Setting the text changes the output's one text child (what
// React renders for `<output>{x}</output>`); an output without one keeps its text. ----
const LABELABLE = new Set(["button", "meter", "output", "progress", "select", "textarea", "input"]);
const labelable = (e) => LABELABLE.has(e.localName) && !(e.localName === "input" && String(attribute(e, "type") || "").toLowerCase() === "hidden");
// the inputs HTML gives a selection (setSelectionRange, selectionStart / End / Direction): text-like ones and textareas
const SELECTABLE = new Set(["text", "search", "url", "tel", "password"]);
const selectable = (el) => el.localName === "textarea" || (el.localName === "input" && SELECTABLE.has(el.type));
// HTML's character references in text (HTML §13.2.5.72): numeric ones (0, surrogates and beyond U+10FFFF as U+FFFD,
// 0x80–0x9F as windows-1252), the named ones native's HTML fragments know (Model/NNHTMLFragment.entities), the legacy
// ones without ";" as a prefix (`&copy2024` is "©2024"); another name stays as written
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", copy: "©", reg: "®", trade: "™", hellip: "…",
  mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•", middot: "·", deg: "°", times: "×", euro: "€",
  laquo: "«", raquo: "»" };
const LEGACY = ["amp", "lt", "gt", "quot", "nbsp", "copy", "reg", "middot", "deg", "times", "laquo", "raquo"];
const C1 = [0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178];
export function decodeHTML(text) {
  const s = text.replace(/\r\n?/g, "\n");
  if (!s.includes("&")) return s;
  return s.replace(/&(?:#([xX][0-9a-fA-F]+|[0-9]+);?|([A-Za-z][A-Za-z0-9]*)(;?))/g, (m, num, word, semi) => {
    if (num) {
      const c = num[0] === "x" || num[0] === "X" ? parseInt(num.slice(1), 16) : parseInt(num, 10);
      if (c === 0 || c > 0x10ffff || (c >= 0xd800 && c <= 0xdfff)) return "\ufffd";
      return String.fromCodePoint(c >= 0x80 && c <= 0x9f ? C1[c - 0x80] : c);
    }
    if (semi && Object.prototype.hasOwnProperty.call(ENTITIES, word)) return ENTITIES[word];
    const legacy = LEGACY.filter((n) => word.startsWith(n)).sort((a, b) => b.length - a.length)[0];
    return legacy ? ENTITIES[legacy] + word.slice(legacy.length) + semi : m;
  });
}
const escapeHTML = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\u00a0/g, "&nbsp;");
// The DOM's text setters replace the children with one text node: one text child (React's or the script's) takes the
// text in place; other children (several text nodes, elements) leave childNodes (`$gone`) and native shows none of them
// (elements hidden, text nodes blank; React's later updates of them stay unseen, as a DOM's detached nodes): the text
// goes to a text node of the script's own
function setText(inst, value) {
  domChanged();
  const text = String(value), nodes = inst.childNodes;
  if (nodes.length === 1 && nodes[0].nodeType === 3) { replacedChildren(inst, nodes[0]); return runtime.host.updateText(inst, nodes[0], text); }
  for (const c of nodes) {
    if (c === inst.$text) continue;
    c.$gone = inst.$replaced = true;
    if (c.nodeType === 3) runtime.host.updateText(inst, c, ""); else runtime.host.hideChild(inst, c);
  }
  if (inst.$text) runtime.host.updateText(inst, inst.$text, text);
  else if (text !== "") inst.$text = runtime.host.appendText(inst, text);
  replacedChildren(inst, inst.$text || null);
}
const outputProto = Object.create(base, Object.getOwnPropertyDescriptors({
  get value() { return this.textContent; },
  set value(v) { if (this.$defaultValue == null) this.$defaultValue = this.textContent; setText(this, v); },
  get defaultValue() { return this.$defaultValue ?? this.textContent; },
  set defaultValue(v) { if (this.$defaultValue == null) setText(this, v); else this.$defaultValue = String(v); },
  get htmlFor() {
    const v = String(attribute(this, "for") ?? "");
    const list = v.split(/[\t\n\f\r ]+/).filter(Boolean);
    return Object.assign(list, { value: v, contains: (t) => list.includes(t), item: (i) => list[i] ?? null, toString: () => v });
  },
}));
// <output> and <fieldset>: never validated (HTML), their custom error is only in `validity` (Chrome's)
const unvalidated = Object.getOwnPropertyDescriptors({
  get willValidate() { return false; },
  checkValidity() { return true; },
  reportValidity() { return true; },
  get validationMessage() { return ""; },
  get validity() { const flags = Object.fromEntries(FLAGS.map((k) => [k, false])); flags.customError = !!this.$custom; flags.valid = !this.$custom; return flags; },
  setCustomValidity(...a) { setCustomValidity(this, a); },
});
Object.defineProperties(outputProto, unvalidated);
const fieldsetProto = Object.create(base, { ...unvalidated, disabled: validation.disabled });
const buttonProto = Object.create(base, validation);
/** form.reset() for the outputs JS changed (HTML: their text back to the default value). */
function resetOutputs(form) {
  let root = form;
  for (let p = hostParent(root); p; p = hostParent(p)) root = p;
  for (const e of [root, ...hostDescendants(root)]) {
    if (e.localName === "output" && e.$defaultValue != null && e.form === form) { const d = e.$defaultValue; e.$defaultValue = null; setText(e, d); }
  }
}
// labelable elements' `labels` (HTML §4.10.4): the island's labels whose `for` names the element's id, or that hold it as
// their first labelable descendant without a `for` (labels outside the island are not reachable from here)
Object.defineProperty(base, "labels", { get() {
  if (!labelable(this)) return undefined;
  let root = this;
  for (let p = hostParent(root); p; p = hostParent(p)) root = p;
  const id = attribute(this, "id");
  const out = [];
  for (const l of [root, ...hostDescendants(root)]) {
    if (l.localName !== "label") continue;
    const f = attribute(l, "for");
    if (f != null && f !== false ? id != null && String(f) === String(id) : [...hostDescendants(l)].find(labelable) === this) out.push(l);
  }
  out.item = (i) => out[i] ?? null;
  return out;
} });
// ---- <select> and <option> (HTML §4.10.7, §4.10.10): native keeps the selection (ios Forms/NNSelectControl, android
// forms/NNControl); the `state` op answers its option indices (`selected`), `set {selected}` picks exactly those. The
// options are the select's option descendants in tree order, as native lists them. ----
const pickedOf = (sel) => (op("state", sel.nnId) || {}).selected || [];
const optionsOf = (sel) => [...hostDescendants(sel)].filter((e) => e.localName === "option");
const listOf = (list) => Object.assign(list, { item: (i) => list[i] ?? null, namedItem: (n) => list.find((o) => attribute(o, "id") === n || attribute(o, "name") === n) ?? null });
const selectOf = (opt) => { for (let p = hostParent(opt); p; p = hostParent(p)) { if (p.localName === "select") return p; if (p.localName !== "optgroup") return null; } return null; };
const present = (v) => v != null && v !== false;
const selectProto = Object.create(field, Object.getOwnPropertyDescriptors({
  get options() { return listOf(optionsOf(this)); },
  get length() { return optionsOf(this).length; },
  get selectedOptions() { const all = optionsOf(this); return listOf(pickedOf(this).map((i) => all[i]).filter(Boolean)); },
  get selectedIndex() { const p = pickedOf(this); return p.length ? p[0] : -1; },
  set selectedIndex(i) { op("set", this.nnId, { selected: Number(i) >= 0 ? [Number(i)] : [] }); },
  // the first selected option's value (native's own when the options are not the island's: server children)
  get value() { const all = optionsOf(this); if (!all.length) return state(this).value ?? ""; const o = all[pickedOf(this)[0]]; return o ? o.value : ""; },
  set value(v) { op("set", this.nnId, { value: String(v) }); },
  get multiple() { return present(attribute(this, "multiple")); },
  get type() { return this.multiple ? "select-multiple" : "select-one"; },
  item(i) { return optionsOf(this)[i] ?? null; },
}));
const optionProto = Object.create(base, Object.getOwnPropertyDescriptors({
  get selected() {
    const sel = selectOf(this);
    return sel ? pickedOf(sel).includes(optionsOf(sel).indexOf(this)) : present(attribute(this, "selected"));
  },
  set selected(v) {
    const sel = selectOf(this);
    if (!sel) return;
    const i = optionsOf(sel).indexOf(this), now = pickedOf(sel);
    const next = v ? (sel.multiple ? [...new Set([...now, i])] : [i]) : now.filter((x) => x !== i);
    op("set", sel.nnId, { selected: next });
  },
  get value() { const v = attribute(this, "value"); return present(v) ? String(v) : this.text; },
  get text() { return this.textContent.replace(/[\t\n\f\r ]+/g, " ").trim(); },
  get label() { const l = attribute(this, "label"); return present(l) ? String(l) : this.text; },
  get index() { const sel = selectOf(this); return sel ? optionsOf(sel).indexOf(this) : 0; },
  get defaultSelected() { return present(attribute(this, "selected")); },
  get disabled() { return present(attribute(this, "disabled")); },
  get form() { const sel = selectOf(this); return sel ? sel.form : null; },
}));

// ---- <img>: currentSrc is the URL native shows (its srcset's or a <picture> source's pick: ios NNDocument.imageURL,
// android NNDocument.imageURL), resolved against the page's URL as the DOM's; `complete` and the natural size are its
// current request's (ios DOM/NNImageEvents, android dom/NNImageEvents: they fire load / error), decode() waits for it ----
const resolved = (u) => { try { return new URL(u, g.location && g.location.href).href; } catch { return u; } };
// not known natively yet (a ref callback during the commit that creates it): loading, as a new <img> in Chrome
const imageRequest = (img) => op("image", img.nnId) || { complete: false, width: 0, height: 0 };
const imageProto = Object.create(base, Object.getOwnPropertyDescriptors({
  get currentSrc() {
    const u = (op("currentSrc", this.nnId) || {}).url;
    return u ? resolved(u) : "";
  },
  get src() { const v = attribute(this, "src"); return v == null || v === "" ? "" : resolved(String(v)); },
  set src(v) { setAttribute(this, "src", String(v)); }, // next/image's ref sets it again (the same URL: no new request)
  get complete() { return !!imageRequest(this).complete; },
  get naturalWidth() { return Math.trunc(imageRequest(this).width); }, // unsigned long
  get naturalHeight() { return Math.trunc(imageRequest(this).height); },
  decode() {
    const broken = () => domException("EncodingError", "The source image cannot be decoded.");
    const r = imageRequest(this);
    if (r.complete) return r.width > 0 ? Promise.resolve() : Promise.reject(broken());
    return new Promise((resolve, reject) => {
      const done = (e) => { this.removeEventListener("load", done); this.removeEventListener("error", done); e.type === "load" ? resolve() : reject(broken()); };
      this.addEventListener("load", done);
      this.addEventListener("error", done);
    });
  },
}));

// one constructor per prototype: instances of a kind share a shape (thousands are created for long lists)
const kind = (proto) => {
  function HostInstance(id, localName, handlers, props, fiber) {
    registerDOMReceiver(this, localName);
    this.nnId = id;
    this.localName = localName;
    this.handlers = handlers;
    this.props = props;
    this.fiber = fiber;
    this.attrs = null; // attributes set from JS (setAttribute)
    this.dom = null; // listeners, classList, dataset, style set from JS (dom-element.js)
  }
  HostInstance.prototype = proto;
  return HostInstance;
};
const Element = kind(base), Field = kind(field), Form = kind(form);
const KINDS = { input: Field, textarea: Field, select: kind(selectProto), form: Form, output: kind(outputProto), img: kind(imageProto),
  option: kind(optionProto), button: kind(buttonProto), fieldset: kind(fieldsetProto) };

// ---- `x instanceof HTMLElement` & co. (compiler dom.ts domInstanceofChecks: `instanceof __nnDomClass("HTMLElement")`):
// the elements an island renders are its Elements (they have the Element members above), so a library that keeps the
// element children of a ref (`Array.from(el.children).filter((c) => c instanceof HTMLElement)`, shadcn's message
// scroller) sees them. SVG*Element: an element in an <svg>; HTML<Tag>Element by its tag; Text, Document, ShadowRoot
// and the HTML classes not listed have no instances. ----
const HTML_TAGS = { Anchor: "a", Area: "area", Audio: "audio", BR: "br", Body: "body", Button: "button", Canvas: "canvas",
  DList: "dl", Details: "details", Dialog: "dialog", Div: "div", Fieldset: "fieldset", Form: "form", HR: "hr",
  Head: "head", Html: "html", IFrame: "iframe", Image: "img", Input: "input", Label: "label", Legend: "legend", LI: "li",
  Media: "audio video", OList: "ol", Option: "option", Output: "output", Paragraph: "p", Picture: "picture", Pre: "pre", Progress: "progress",
  Select: "select", Source: "source", Span: "span", Summary: "summary", Table: "table", TableCell: "td th",
  TableRow: "tr", TableSection: "thead tbody tfoot", TextArea: "textarea", UList: "ul", Video: "video",
  Heading: "h1 h2 h3 h4 h5 h6" };
const inSvg = (el) => { for (let e = el; e; e = hostParent(e)) if (e.localName === "svg") return true; return false; };
// document-lite's document, <html> and <body> (web/document.js `$nnLite`)
const LITE_CLASSES = { document: ["Node", "Document"], html: ["Node", "Element", "HTMLElement", "HTMLHtmlElement"],
  body: ["Node", "Element", "HTMLElement", "HTMLBodyElement"] };
function isA(x, cls) {
  if (x && typeof x === "object" && typeof x.$nnLite === "string") return LITE_CLASSES[x.$nnLite].includes(cls);
  if (!x || typeof x !== "object" || !base.isPrototypeOf(x)) return false;
  if (cls === "Node" || cls === "Element") return true;
  if (cls === "HTMLElement") return !inSvg(x);
  if (cls === "SVGElement" || cls === "SVGGraphicsElement") return inSvg(x);
  if (cls === "SVGSVGElement") return x.localName === "svg";
  const m = /^HTML(\w+)Element$/.exec(cls);
  const tags = m && HTML_TAGS[m[1]];
  return !!tags && tags.split(" ").includes(x.localName) && !inSvg(x);
}
const domClasses = new Map();
export const domClass = (cls) => {
  let c = domClasses.get(cls);
  if (!c) {
    c = function DomClass() {};
    Object.defineProperty(c, Symbol.hasInstance, { value: (x) => isA(x, cls) });
    // the prototype the island's elements of the class have, as Chrome's `HTMLElement.prototype` holds its members: a
    // feature test reads it (UI SDK: `typeof HTMLElement.prototype.showPopover === "function"`, else it portals into
    // document.body; ui-sdk-real-core)
    const m = /^HTML(\w+)Element$/.exec(cls), tag = m && HTML_TAGS[m[1]];
    const proto = tag && KINDS[tag] ? KINDS[tag].prototype : /^(Node|Element|SVGElement|HTML\w*Element)$/.test(cls) ? base : null;
    if (proto) c.prototype = proto;
    domClasses.set(cls, c);
  }
  return c;
};

// ---- <dialog>, <details> and the Popover API: native keeps their state (ios DOM/NNTopLayer.swift, android
// dom/NNTopLayer.kt); the `topLayer` op runs a method and answers {open, modal, popoverOpen, returnValue, error?} ----
const topLayer = (el, what, arg) => {
  const r = op("topLayer", el.nnId, { do: what, ...arg }) || {};
  if (r.error) throw domException(r.error);
  return r;
};
function domException(name, text) {
  const message = text || (name === "NotSupportedError" ? "Not supported on an element without a popover attribute" : "Invalid state");
  if (typeof DOMException === "function") return new DOMException(message, name);
  const e = new Error(message);
  e.name = name;
  return e;
}
const forceOf = (o) => (typeof o === "boolean" ? o : o && typeof o.force === "boolean" ? o.force : undefined);
Object.defineProperties(base, Object.getOwnPropertyDescriptors({
  showPopover(o) { topLayer(this, "showPopover", { source: (o && o.source && o.source.nnId) || 0 }); },
  hidePopover() { topLayer(this, "hidePopover"); },
  togglePopover(o) {
    const force = forceOf(o);
    return !!topLayer(this, "togglePopover", { ...(force === undefined ? {} : { force }), source: (o && o.source && o.source.nnId) || 0 }).popoverOpen;
  },
  get popover() {
    const v = attribute(this, "popover");
    if (v == null || v === false) return null;
    const k = String(v === true ? "" : v).toLowerCase();
    return k === "" || k === "auto" ? "auto" : k === "hint" ? "hint" : "manual";
  },
}));
const opened = Object.getOwnPropertyDescriptors({
  get open() { return !!topLayer(this, "state").open; },
  set open(v) { topLayer(this, "setOpen", { open: !!v }); },
});
const dialog = Object.create(base, { ...opened, ...Object.getOwnPropertyDescriptors({
  show() { topLayer(this, "show"); },
  showModal() { topLayer(this, "showModal"); },
  close(returnValue) { topLayer(this, "close", returnValue === undefined ? {} : { returnValue: String(returnValue) }); },
  requestClose(returnValue) { topLayer(this, "requestClose", returnValue === undefined ? {} : { returnValue: String(returnValue) }); },
  get returnValue() { return topLayer(this, "state").returnValue || ""; },
  set returnValue(v) { topLayer(this, "setReturnValue", { returnValue: String(v) }); },
}) });
KINDS.dialog = kind(dialog);

// ---- <video> and <audio> (HTMLMediaElement): native owns the player (ios DOM/NNMedia.swift, android render/NNMedia.kt);
// the `media` op runs a method and answers the element's state. play() is rejected at once with NotAllowedError when
// playback with sound needs a gesture (Mobile Safari's rule), NotSupportedError without a playable source; else it
// resolves at `playing` (at once when already playing), or rejects with AbortError at a `pause` before it, as Chrome. ----
const media = (el, what, arg) => op("media", el.nnId, what ? { do: what, ...arg } : {}) || {};
const seconds = (v) => (v === "NaN" || v == null ? NaN : v === "Infinity" ? Infinity : v);
const ranges = (list) => ({ length: list.length, start: (i) => list[i][0], end: (i) => list[i][1] });
const boolAttribute = (name) => ({
  get() { const v = attribute(this, name); return v != null && v !== false; },
  set(v) { setAttribute(this, name, v ? "" : null); },
});
const stringAttribute = (name) => ({
  get() { const v = attribute(this, name); return v == null || v === false ? "" : String(v); },
  set(v) { setAttribute(this, name, String(v)); },
});
const mediaProto = Object.create(base, {
  ...Object.getOwnPropertyDescriptors({
    play() {
      const r = media(this, "play");
      if (r.rejected) return Promise.reject(domException(r.rejected, r.rejected === "NotAllowedError"
        ? "play() failed because the user didn't interact with the document first." : "The element has no supported sources."));
      if (r.playing) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const done = () => { this.removeEventListener("playing", ok); this.removeEventListener("pause", abort); };
        const ok = () => { done(); resolve(); };
        const abort = () => { done(); reject(domException("AbortError", "The play() request was interrupted by a call to pause().")); };
        this.addEventListener("playing", ok);
        this.addEventListener("pause", abort);
      });
    },
    pause() { media(this, "pause"); },
    load() { media(this, "load"); },
    canPlayType(type) { return media(this, "canPlayType", { type: String(type) }).result || ""; },
    get currentTime() { return media(this).currentTime || 0; },
    set currentTime(v) { media(this, "seek", { time: Number(v) || 0 }); },
    get duration() { return seconds(media(this).duration); },
    get paused() { return media(this).paused !== false; },
    get ended() { return !!media(this).ended; },
    get seeking() { return !!media(this).seeking; },
    get muted() { return !!media(this).muted; },
    set muted(v) { media(this, "muted", { value: !!v }); },
    get volume() { const v = media(this).volume; return v == null ? 1 : v; },
    set volume(v) {
      v = Number(v);
      if (!(v >= 0 && v <= 1)) throw domException("IndexSizeError", `The volume provided (${v}) is outside the range [0, 1].`);
      media(this, "volume", { value: v });
    },
    get playbackRate() { const r = media(this).playbackRate; return r == null ? 1 : r; },
    set playbackRate(v) { media(this, "rate", { value: Number(v) }); },
    get defaultPlaybackRate() { return 1; },
    get readyState() { return media(this).readyState || 0; },
    get networkState() { return media(this).networkState || 0; },
    get videoWidth() { return media(this).videoWidth || 0; },
    get videoHeight() { return media(this).videoHeight || 0; },
    get currentSrc() { return media(this).currentSrc || ""; },
    get error() { const c = media(this).error; return c ? { code: c, message: "" } : null; },
    get seekable() { const r = media(this); const d = seconds(r.duration); return ranges(r.readyState > 0 && d > 0 ? [[0, d]] : []); },
    get buffered() { return this.seekable; },
    get played() { return ranges([]); },
    // <track> children (DOM/NNCaptions): the list keeps its TextTrack objects while their <track> elements stay
    get textTracks() { return tracksOf(this).list; },
    // fullscreen (videos): iOS presents AVKit's player, Android a full-screen view (landscape for a wide video);
    // `fullscreenchange` comes from native at the element and bubbles, on to the document's listeners (every video names
    // it in its $events: dom-element.js nativeEvents / TO_WINDOW)
    requestFullscreen() {
      if (this.localName !== "video") return Promise.reject(new TypeError("Failed to execute 'requestFullscreen' on 'Element': not supported for this element."));
      g.__nnFullscreenRequest = this; // document.fullscreenElement reads native's state of it (web/document.js)
      media(this, "fullscreen");
      return Promise.resolve();
    },
    webkitEnterFullscreen() { g.__nnFullscreenRequest = this; media(this, "fullscreen"); },
  }),
  src: stringAttribute("src"), poster: stringAttribute("poster"), preload: stringAttribute("preload"),
  autoplay: boolAttribute("autoplay"), loop: boolAttribute("loop"), controls: boolAttribute("controls"),
  defaultMuted: boolAttribute("muted"), playsInline: boolAttribute("playsinline"),
});
for (const [i, n] of ["HAVE_NOTHING", "HAVE_METADATA", "HAVE_CURRENT_DATA", "HAVE_FUTURE_DATA", "HAVE_ENOUGH_DATA"].entries()) mediaProto[n] = i;
for (const [i, n] of ["NETWORK_EMPTY", "NETWORK_IDLE", "NETWORK_LOADING", "NETWORK_NO_SOURCE"].entries()) mediaProto[n] = i;
// ---- text tracks (HTML §4.8.11.11): native keeps the tracks, loads their WebVTT and works out the active cues
// (DOM/NNCaptions, render/NNCaptions.kt); `media` ops "tracks", "cues" {track}, "trackMode" {track, mode}; a change of a
// track's active cues comes as `nncuechange` at the video: its tracks fire `cuechange` (and their <track> elements) ----
const TRACK_MODES = new Set(["disabled", "hidden", "showing"]);
class TextTrack extends EventTarget {
  constructor(video, i) { super(); this.$video = video; this.$i = i; this.$active = ""; this.$cues = null; }
  get $state() { return tracksOf(this.$video).states[this.$i] || {}; }
  get kind() { return this.$state.kind || "subtitles"; }
  get label() { return this.$state.label || ""; }
  get language() { return this.$state.language || ""; }
  get id() { return this.$state.id || ""; }
  get inBandMetadataTrackDispatchType() { return ""; }
  get mode() { return this.$state.mode || "disabled"; }
  set mode(v) {
    v = String(v);
    if (!TRACK_MODES.has(v) || v === this.mode) return;
    const t = tracksOf(this.$video, false);
    t.states = media(this.$video, "trackMode", { track: this.$i, mode: v }).tracks || t.states;
    setTimeout(() => t.list.dispatchEvent(new PlatformEvent("change")), 0);
  }
  get cues() {
    const st = this.$state;
    if (st.mode === "disabled" || st.mode == null) return null;
    const key = st.readyState + ":" + st.cues;
    if (!this.$cues || this.$cues.key !== key) {
      const list = (media(this.$video, "cues", { track: this.$i }).cues || []).map((c) => Object.assign(Object.create(VTTCue.prototype), cueFields(c), { track: this }));
      list.getCueById = (id) => list.find((c) => c.id === String(id)) || null;
      this.$cues = { key, list };
    }
    return this.$cues.list;
  }
  get activeCues() {
    const all = this.cues;
    if (!all) return null;
    const list = (this.$state.active || []).map((i) => all[i]).filter(Boolean);
    list.getCueById = (id) => list.find((c) => c.id === String(id)) || null;
    return list;
  }
}
defineEventHandlers(TextTrack.prototype, ["cuechange"]);
const cueFields = (c) => ({ id: c.id, startTime: c.startTime, endTime: c.endTime, text: c.text, line: c.line, snapToLines: c.snapToLines,
  position: c.position, size: c.size, align: c.align, lineAlign: c.lineAlign, positionAlign: c.positionAlign, vertical: "", pauseOnExit: false, region: null });
class VTTCue extends EventTarget {
  constructor(startTime, endTime, text) {
    super();
    Object.assign(this, cueFields({ id: "", startTime: Number(startTime), endTime: Number(endTime), text: String(text), line: "auto", snapToLines: true,
      position: "auto", size: 100, align: "center", lineAlign: "start", positionAlign: "auto" }), { track: null });
  }
}
if (typeof g.VTTCue !== "function") g.VTTCue = VTTCue;
if (typeof g.TextTrack !== "function") g.TextTrack = TextTrack;
/** A video's text tracks: `{list, tracks, states}`, refreshed from native (`refresh` false: the last answer). */
function tracksOf(video, refresh = true) {
  let t = video.$tracks;
  if (!t) {
    const list = new EventTarget();
    defineEventHandlers(list, ["change", "addtrack", "removetrack"]);
    list.getTrackById = (id) => t.tracks.find((x) => x.id === String(id)) || null;
    list[Symbol.iterator] = function* () { yield* t.tracks; };
    t = video.$tracks = { list, tracks: [], states: [] };
    video.addEventListener("nncuechange", () => { // native: a track's active cues changed
      tracksOf(video);
      for (const [i, track] of t.tracks.entries()) {
        const st = t.states[i] || {}, now = (st.active || []).join();
        if (now === track.$active) continue;
        track.$active = now;
        track.dispatchEvent(new PlatformEvent("cuechange"));
        const el = trackElement(video, st.element);
        if (el) el.dispatchEvent(new Event("cuechange"));
      }
    });
  }
  if (refresh) {
    // the <track> children are the list at once (as Chrome's, from insertion); native's state for each (by element id)
    // once it synced them, their attributes until then (the first default subtitles / captions track shows)
    const els = [...hostChildren(video)].filter((c) => c.localName === "track");
    const native = media(video, "tracks").tracks || [];
    let shown = false;
    t.states = els.map((el, i) => {
      const st = native.find((n) => n.element === el.nnId) || (native[i] && !native[i].element ? native[i] : null);
      if (st) { if (st.mode === "showing") shown = true; return st; }
      const kind = String(attribute(el, "kind") || "subtitles").toLowerCase();
      const d = attribute(el, "default");
      const mode = !shown && (kind === "subtitles" || kind === "captions") && d != null && d !== false ? ((shown = true), "showing") : "disabled";
      return { kind, label: String(attribute(el, "label") ?? ""), language: String(attribute(el, "srclang") ?? ""), id: String(attribute(el, "id") ?? ""),
        mode, readyState: 0, cues: 0, active: [], element: el.nnId };
    });
    if (!els.length) t.states = native; // (a fake host without elements: native's list)
    while (t.tracks.length < t.states.length) t.tracks.push(new TextTrack(video, t.tracks.length));
    t.tracks.length = t.states.length;
    for (let i = 0; i < 64; i++) { if (i < t.tracks.length) t.list[i] = t.tracks[i]; else if (i in t.list) delete t.list[i]; else break; }
    t.list.length = t.tracks.length;
  }
  return t;
}
const trackElement = (video, id) => (id ? [...hostChildren(video)].find((c) => c.nnId === id) || null : null);
const trackProto = Object.create(base, {
  ...Object.getOwnPropertyDescriptors({
    get track() {
      const video = hostParent(this);
      if (!video || video.localName !== "video") return null;
      const t = tracksOf(video);
      const i = t.states.findIndex((st) => st.element === this.nnId);
      return i >= 0 ? t.tracks[i] : null;
    },
    get readyState() { const tr = this.track; return tr ? tr.$state.readyState || 0 : 0; },
  }),
  kind: stringAttribute("kind"), src: stringAttribute("src"), srclang: stringAttribute("srclang"), label: stringAttribute("label"),
  default: boolAttribute("default"),
});
for (const [i, n] of ["NONE", "LOADING", "LOADED", "ERROR"].entries()) trackProto[n] = i;
KINDS.track = kind(trackProto);
KINDS.video = kind(mediaProto);
KINDS.audio = kind(Object.create(mediaProto));
KINDS.details = kind(Object.create(base, opened));
// SVG graphics elements: getBBox, the box of what the element draws in its own user space (its transform not applied,
// its children's are), from the native drawing ("bbox"; zero when nothing is drawn), as Chrome's: recharts' label
// backgrounds and text-path font size, d3 / visx label layout. Only on SVG tags (`"getBBox" in el` tells an SVG element
// from an HTML one: recharts' pointer coordinates)
const svgGraphics = kind(Object.create(base, Object.getOwnPropertyDescriptors({ getBBox() { const r = op("bbox", this.nnId) || {}; return domRect(r); } })));
for (const t of "svg g path rect circle ellipse line polyline polygon text tspan textPath use image foreignObject".split(" ")) KINDS[t] = svgGraphics;

/** A host instance with DOM-like members (more for form elements). */
export const hostInstance = (localName, id, handlers, props, fiber) =>
  new (KINDS[localName] || Element)(id, localName, handlers, props, fiber);
/** Whether `x` is one of the host instances above (its prototype chain, not its shape): web-proxy.js encode. */
export const isHostElement = (x) => base.isPrototypeOf(x);

export function installForms(reconciler, host) {
  runtime.reconciler = reconciler;
  runtime.host = host;
  if (g.__nnHost?.native?.runtime?.platform === "ios") setFrameEventType(host.config.resolveEventType);
  g.__nnDomClass = domClass;
  setFormCollector((f, submitter) => op("entries", f.nnId, { submitter: submitter ? submitter.nnId : 0 }) || []);

  g.__nnSubmitForm = function (formId, submitterId, entriesJSON) {
    const f = instance(formId);
    if (!f || !f.fiber) return 0;
    const submitter = instance(submitterId);
    let action = f.props.action;
    if (submitter && submitter.props.formAction != null) action = submitter.props.formAction;
    if (typeof action !== "function") return 0;
    activate("onSubmit"); // a form with an action function and no onSubmit: native's submit reached no JS before
    const data = new FormData();
    for (const [name, value] of JSON.parse(entriesJSON)) data.append(name, entryOf(value));
    const pending = { pending: true, data, method: String(f.props.method || "get").toLowerCase(), action };
    host.withEvent(host.DiscreteEventPriority, "submit", () =>
      reconciler.discreteUpdates(() => reconciler.startHostTransition(f.fiber, pending, action, data)));
    reconciler.flushSyncWork();
    return 1;
  };
}

