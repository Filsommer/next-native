// MutationObserver (DOM Standard §4.3) over the islands' element trees: what React's commits do to them (host-config.js:
// insertions, removals and moves → childList, changed props → attributes as React DOM writes them, text updates →
// characterData) and what scripts do through the element members (setAttribute & co., classList, dataset, `id =`,
// `style.x =`, textContent, appendChild: forms.js, dom-element.js) and to document-lite's <html> / <body>
// (web/document.js). `document`, `document.documentElement` and `document.body` are every island element's ancestors
// (`subtree` on them sees the whole page JS rendered); the server-rendered markup is not observable (no records with it
// as their target: an island's own top-level children going in or out of its slot, a portal into a page element).
// Records are queued per observer and delivered in one microtask, observers in creation order. Not here: transient
// registered observers (a removed node's later changes reach its old ancestors' subtree observers until delivery),
// attributeNamespace (always null), records for dangerouslySetInnerHTML / innerHTML markup. Every hook returns at once
// while nothing is observed (`registrations` 0). An element React deleted keeps its registrations, as a removed DOM
// element does (a script's later write to it reaches them), but they no longer count as observing: React never changes
// it again. Keep dependencies free of the DOM: forms.js, dom-element.js and host-config.js import this.
import { registered, run as runInScope } from "../effect-scope.js";

const g = globalThis;
let registrations = 0; // registered observers alive, over all nodes React has not deleted
let attributeSubtrees = 0; // live registrations that can observe attributes on descendants
let characterDataSubtrees = 0, childListSubtrees = 0;
function countRegistration(options, delta) {
  registrations += delta;
  if (!options.subtree) return;
  if (options.attributes) attributeSubtrees += delta;
  if (options.characterData) characterDataSubtrees += delta;
  if (options.childList) childListSubtrees += delta;
}
let created = 0; // creation order of observers (the agent's mutation observers list)
let queued = false; // the mutation observer microtask queued flag
const pending = new Set(); // observers with records
const registry = new WeakMap(); // node -> its registered observer list [{ observer, options }]
if (process.env.NODE_ENV !== "production") (g.__nnSizes ||= {}).mutationObserver = () => ({ registrations, pending: pending.size }); // (leaks.test.ts)

/** Whether any node is observed (the hooks' callers skip their work otherwise); a script's write passes its element:
 *  one React deleted may still be observed itself. */
export const observing = (node) => registrations > 0 || (node != null && registry.has(node));

export class MutationRecord {
  constructor(type, target, name, oldValue, added, removed, previous, next) {
    this.type = type;
    this.target = target;
    this.addedNodes = nodeList(added);
    this.removedNodes = nodeList(removed);
    this.previousSibling = previous;
    this.nextSibling = next;
    this.attributeName = name;
    this.attributeNamespace = null;
    this.oldValue = oldValue;
  }
}
const nodeList = (list) => Object.defineProperty(list, "item", { value: (i) => list[i] ?? null });

export class MutationObserver {
  constructor(callback) {
    if (typeof callback !== "function") throw new TypeError("Failed to construct 'MutationObserver': parameter 1 is not a function.");
    this._callback = registered(callback);
    this._records = [];
    this._nodes = new Set();
    this._n = created++;
  }
  observe(target, options) {
    if (!target || typeof target !== "object") throw new TypeError("Failed to execute 'observe' on 'MutationObserver': parameter 1 is not of type 'Node'.");
    const o = options == null ? {} : options;
    const filter = o.attributeFilter === undefined ? undefined : Array.from(o.attributeFilter, String);
    let attributes = o.attributes === undefined ? undefined : !!o.attributes;
    let characterData = o.characterData === undefined ? undefined : !!o.characterData;
    if ((o.attributeOldValue !== undefined || filter !== undefined) && attributes === undefined) attributes = true;
    if (o.characterDataOldValue !== undefined && characterData === undefined) characterData = true;
    const fail = (why) => { throw new TypeError("Failed to execute 'observe' on 'MutationObserver': " + why); };
    if (!o.childList && !attributes && !characterData) fail("The options object must set at least one of 'attributes', 'characterData', or 'childList' to true.");
    if (o.attributeOldValue && !attributes) fail("The options object may only set 'attributeOldValue' to true when 'attributes' is true or not present.");
    if (filter !== undefined && !attributes) fail("The options object may only set 'attributeFilter' when 'attributes' is true or not present.");
    if (o.characterDataOldValue && !characterData) fail("The options object may only set 'characterDataOldValue' to true when 'characterData' is true or not present.");
    const opts = { childList: !!o.childList, attributes: !!attributes, characterData: !!characterData, subtree: !!o.subtree,
      attributeOldValue: !!o.attributeOldValue, characterDataOldValue: !!o.characterDataOldValue, attributeFilter: filter };
    let list = registry.get(target);
    if (!list) registry.set(target, (list = []));
    const own = list.find((r) => r.observer === this);
    if (own) { // the same target again: its options replaced
      if (!own.gone) {
        countRegistration(own.options, -1);
        countRegistration(opts, 1);
      }
      own.options = opts;
      return;
    }
    // React sets this flag on deleted host instances. The document proxies throw on unknown members.
    const gone = Object.hasOwn(target, "$deleted") && !!target.$deleted;
    list.push({ observer: this, options: opts, gone });
    this._nodes.add(target);
    if (!gone) countRegistration(opts, 1);
  }
  disconnect() {
    for (const node of this._nodes) {
      const list = registry.get(node);
      const i = list ? list.findIndex((r) => r.observer === this) : -1;
      if (i < 0) continue;
      if (!list[i].gone) countRegistration(list[i].options, -1);
      list.splice(i, 1);
      if (!list.length) registry.delete(node);
    }
    this._nodes.clear();
    this._records = [];
    pending.delete(this);
  }
  takeRecords() {
    const records = this._records;
    this._records = [];
    pending.delete(this);
    return records;
  }
}

/** DOM's "notify mutation observers": every observer with records, in creation order, once per microtask. */
function notify() {
  queued = false;
  const list = [...pending].sort((a, b) => a._n - b._n);
  pending.clear();
  for (const mo of list) {
    const records = mo.takeRecords();
    if (!records.length) continue;
    // The microtask may have been queued by someone else's guarded effect.
    try { runInScope(null, mo._callback, mo, [records, mo]); } catch (e) { if (typeof g.reportError === "function") g.reportError(e); else setTimeout(() => { throw e; }); }
  }
}

/** DOM's "queue a mutation record": to each observer of `target` or (`subtree`) of an ancestor that wants it. */
function queue(type, target, name, oldValue, added, removed, previous, next) {
  let interested = null;
  for (let node = target; node; node = parentOf(node)) {
    const list = registry.get(node);
    if (!list) continue;
    for (const { observer, options: o } of list) {
      if (node !== target && !o.subtree) continue;
      if (type === "attributes" ? !o.attributes || (o.attributeFilter && !o.attributeFilter.includes(name)) : type === "characterData" ? !o.characterData : !o.childList) continue;
      const old = (type === "attributes" && o.attributeOldValue) || (type === "characterData" && o.characterDataOldValue);
      if (!interested) interested = new Map();
      if (old || !interested.has(observer)) interested.set(observer, old ? oldValue : interested.get(observer) ?? null);
    }
  }
  if (!interested) return;
  for (const [mo, old] of interested) {
    mo._records.push(new MutationRecord(type, target, name, old, added.slice(), removed.slice(), previous, next));
    pending.add(mo);
  }
  if (!queued) { queued = true; queueMicrotask(notify); }
}

// ---- the tree: an element's parent, document-lite's <html> / <body> / document above the islands -------------------
const doc = () => g.__nnDocument;
/** React DOM's <html> / <body> singletons (host-config.js) are document-lite's elements. */
const lite = (el) => (el.$nnLite === undefined && el.singleton !== undefined ? (el.localName === "html" ? doc().documentElement : doc().body) : el);
function parentOf(n) {
  const lt = n.$nnLite; // (first: document-lite's <body> throws at an unknown member)
  if (lt !== undefined) return lt === "body" ? doc().documentElement : lt === "html" ? doc() : null;
  if (n.$up !== undefined) return null; // a head element (inert)
  for (let f = n.fiber && n.fiber.return; f; f = f.return) {
    if (f.tag === 5 && f.stateNode && f.stateNode.localName) return lite(f.stateNode);
    if (f.tag === 3) return doc() ? doc().body : null; // an island's top: the page's, in <body>
    // a portal (not a slot's island, dom-element.js slotPortal): into an element of an island, or a page element (in <body>)
    if (f.tag === 4 && !(f.return && f.return.tag === 5 && f.return.stateNode && f.return.stateNode.localName === "nn-slot")) {
      const c = f.stateNode && f.stateNode.containerInfo;
      return c && c.el ? lite(c.el) : doc() ? doc().body : null;
    }
  }
  return null; // removed (React detached its fiber)
}

// ---- record sources -----------------------------------------------------------------------------------------------
const attrString = (v) => (v == null || v === false ? null : v === true ? "" : String(v));

/** An attribute set (`value` a string, "" for a boolean one) or removed (null / false) on `el`; `old`: its value before. */
export function attributeChanged(el, name, old, value) {
  old = attrString(old);
  if (attrString(value) === null && old === null) return; // removing what is not there queues nothing
  queue("attributes", lite(el), name, old, [], [], null, null);
}

/** commitTextUpdate: a text node's data replaced. */
export function characterDataChanged(text, old) {
  if (!text.$gone && (characterDataSubtrees || registry.has(text))) queue("characterData", text, null, old, [], [], null, null);
}

/** React deleted `node` (host-config.js detachDeletedInstance): its registrations stay (Chrome delivers a script's later
 *  write to a removed element to its observers) but stop counting, so an observer never disconnected (a library that
 *  forgets) does not keep `observing()` true for good (MAIN 17adea6b: 80 / 880 / 1680 registrations after 10 / 110 /
 *  210 navigations, leaks.test.ts). */
export function detachObserved(node) {
  const list = registry.get(node);
  if (list) for (const r of list) if (!r.gone) { r.gone = true; countRegistration(r.options, -1); }
}

// Only a subtree registration can care about a different target. Check the registry
// even for detached nodes, whose own observers no longer count as live. Singletons
// use the document-lite target, never the React wrapper.
function observesChildren(parent) {
  return childListSubtrees || registry.has(lite(parent));
}

// Each element keeps its node children in the DOM's order (`$kids`, what native's view has: host-config.js applies React's
// ops to it) for the records' siblings. They are kept whether or not anything is observed: an observer may start any time.
/** `child` inserted into `parent` before `before` (null: at the end); `fresh`: a node new to the tree (else a move,
 *  which DOM's insert does as a removal first: two records). */
export function inserted(parent, child, before, fresh) {
  const kids = parent.$kids || (parent.$kids = []);
  if (!fresh) removed(parent, child);
  let i = before ? kids.indexOf(before) : -1;
  if (i < 0) i = kids.length;
  if (observesChildren(parent)) queue("childList", lite(parent), null, null, [child], [], kids[i - 1] ?? null, kids[i] ?? null);
  kids.splice(i, 0, child);
}
/** `child` removed from `parent`. */
export function removed(parent, child) {
  const kids = parent.$kids, i = kids ? kids.indexOf(child) : -1;
  if (i < 0) return;
  if (observesChildren(parent)) queue("childList", lite(parent), null, null, [], [child], kids[i - 1] ?? null, kids[i + 1] ?? null);
  kids.splice(i, 1);
}
/** A script's textContent / innerHTML text: `parent`'s children replaced by the text node `node` (null: none). */
export function replacedChildren(parent, node) {
  const old = parent.$kids || [];
  parent.$kids = node ? [node] : [];
  if ((old.length || node) && observesChildren(parent)) queue("childList", lite(parent), null, null, node ? [node] : [], old, null, null);
}

// React DOM's attributes for props (react-dom-bindings setProp): class / for / http-equiv / accept-charset, data-* and
// aria-* as written, other HTML names lowercased; in SVG React's dashed names (strokeWidth → stroke-width, xlinkHref →
// xlink:href), others as written (viewBox). Properties that write no attribute (checked, selected, muted, a select's or
// textarea's value) and React's own props make none.
const ALIASES = { className: "class", htmlFor: "for", httpEquiv: "http-equiv", acceptCharset: "accept-charset", defaultChecked: "checked", defaultValue: "value", xmlnsXlink: "xmlns:xlink" };
const NOT_ATTRIBUTE = /^(?:children|key|ref|dangerouslySetInnerHTML|suppress\w+Warning|checked|selected|muted|autoFocus|innerHTML|textContent|innerText|\$.*|on[A-Z].*)$/;
const SVG_DASHED = /^(?:accent|alignment|arabic|baseline|cap|clip(?:Path|Rule)$|color|dominant|enable|fill|flood|font|glyph(?!Ref)|horiz|image|letter|lighting|marker(?:End|Mid|Start)$|overline|paint|panose|pointer|rendering|shape|stop|strikethrough|stroke|text(?!Length)|transformOrigin|underline|unicode|units|v[A-Z]|vector|vert|word|writing|xHeight)/;
const BOOLEAN = /^(?:allowfullscreen|async|autoplay|controls|default|defer|disabled|disablepictureinpicture|disableremoteplayback|formnovalidate|hidden|inert|loop|nomodule|novalidate|open|playsinline|readonly|required|reversed|scoped|seamless|itemscope|checked|multiple)$/;
const BOOLEANISH = /^(?:contenteditable|draggable|spellcheck|autoreverse|externalresourcesrequired|focusable|preservealpha)$/;
const inSvg = (el) => { for (let e = el; e; e = parentOf(e)) if (e.localName === "svg") return true; return false; };
function attributeName(el, prop) {
  if (NOT_ATTRIBUTE.test(prop)) return null;
  if ((prop === "value" || prop === "defaultValue") && (el.localName === "select" || el.localName === "textarea")) return null;
  if (ALIASES[prop]) return ALIASES[prop];
  if (!/[A-Z]/.test(prop)) return prop;
  if (!inSvg(el)) return prop.toLowerCase();
  if (/^xlink[A-Z]/.test(prop)) return "xlink:" + prop.slice(5).toLowerCase();
  if (/^xml[A-Z]/.test(prop)) return "xml:" + prop.slice(3).toLowerCase();
  return SVG_DASHED.test(prop) ? prop.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()) : prop;
}
/** The attribute value React DOM writes for a prop value (null: none). */
function propValue(name, v) {
  if (v == null || typeof v === "function" || typeof v === "symbol") return null;
  if (BOOLEAN.test(name)) return name === "hidden" && v === "until-found" ? v : v ? "" : null;
  if (typeof v === "boolean") return name === "capture" || name === "download" ? (v ? "" : null) : name.startsWith("data-") || name.startsWith("aria-") || BOOLEANISH.test(name) ? String(v) : null;
  return String(v);
}

/** commitUpdate (before the instance takes `next`): an attributes record per attribute React DOM would write, in its
 *  order (the props removed, then the changed ones), "style" once per style property it sets (`cssText`: the inline
 *  style's text, dom-element.js). */
export function propsChanged(el, prev, next, cssText) {
  // Without subtree attribute observers only the element itself can receive a record.
  // A theme observer on <html> need not make every row serialize styles and attributes.
  // Singletons use document-lite targets, so keep their normal lookup.
  if (!attributeSubtrees && el.singleton === undefined && !registry.has(el)) return;
  for (const k in prev) if (!(k in next)) prop(el, k, prev[k], undefined, cssText);
  for (const k in next) if (next[k] !== prev[k]) prop(el, k, prev[k], next[k], cssText);
}
function prop(el, k, a, b, cssText) {
  if (k === "style") return styleChanged(el, a || {}, b || {}, cssText);
  const name = attributeName(el, k);
  if (name === null) return;
  const js = el.attrs && name in el.attrs; // a script's value is what the element has
  attributeChanged(el, name, js ? el.attrs[name] : propValue(name, a), propValue(name, b));
}
function styleChanged(el, a, b, cssText) {
  const js = el.dom && el.dom.jsStyle, now = { ...a };
  for (const k in js) { if (js[k] == null) delete now[k]; else now[k] = js[k]; }
  let had = Object.keys(now).length > 0;
  const write = (k, v) => {
    attributeChanged(el, "style", had ? cssText(now) : null, "");
    had = true;
    if (v == null || v === "") delete now[k]; else now[k] = v;
  };
  for (const k in a) if (b[k] == null && a[k] != null && k in now) write(k, null);
  for (const k in b) if (b[k] !== a[k] && (b[k] != null || k in now)) write(k, b[k]);
}
