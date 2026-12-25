// Elements a script in the islands' JS context builds into <body>. For example, DataDome's tags.js shows its
// challenge so, from a native client component's fetch that got a 403 with `x-dd-b` (`document.body.insertAdjacentHTML(
// "beforeend", '<div id="ddChallengeContainer…" style="position:fixed;…"><iframe src="https://geo.captcha-delivery.com/…"
// sandbox=…></iframe></div>')`), then waits for the iframe's `message` ("passed" with its `datadome` cookie), removes the
// box (`document.querySelector('iframe[src^="…"]').parentNode`, `getElementById(…).parentNode.removeChild(…)`) and
// replays the request. Here such markup becomes elements (an HTML fragment parser; attributes, `style`, children,
// queries, removal); native shows them in a page of its own over the whole screen (iOS NNBodyMarkup, Android
// NNBodyMarkup.kt: a web view of the app server's origin, taking touches only where it draws), kept in step by ops
// (`__nnWeb.bodyMarkup`: add / remove / attr / html, batched per microtask, so an iframe is never loaded twice), and a
// `message` its frames post reaches this window as Chrome's would (`__nnBodyMessage`: a trusted MessageEvent with the
// frame's origin). Not here: their events (an iframe's `load`), geometry, scripts in the markup (inert, as
// insertAdjacentHTML's are in Chrome), elements a script makes other than <meta> (document.createElement).
import { decodeHTML, matchesSelector } from "../forms.js";

const g = globalThis;
const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;
const RAW = /^(?:script|style|textarea|title|xmp|noscript)$/;
const TAG = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<![^>]*>|<\/([a-zA-Z][^\s/>]*)[^>]*>|<([a-zA-Z][^\s/>]*)((?:[^>"']|"[^"]*"|'[^']*')*?)\s*(\/?)>/g;
const ATTR = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
const esc = (s, attr) => String(s).replace(attr ? /[&"\u00a0]/g : /[&<>\u00a0]/g, (c) => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;", "\u00a0": "&nbsp;" })[c]);

// The page native shows it in (both twins load it as is, at the app server's origin, over the whole screen): native
// applies the ops (`__nnBody.apply`); the page reports the rects its markup draws (native takes touches there only:
// `{rects}`), passes on what its frames post (`{message: {s} | {j}, origin}`; not its own window's), and says when it
// is `{ready}`. iOS: webkit.messageHandlers.nnBody (main frame only); Android: a port native posts as "nn-body-port".
const PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><style>html,body{margin:0;padding:0;background:transparent}</style></head><body><script>
(function () {
  // The host page runs only this bootstrap. Inserted markup may display frames and
  // styles but must not install handlers, invoke scripts or redirect the document.
  var policy = document.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; frame-src https: 'self'; img-src https: 'self' data:; base-uri 'none'; form-action 'none'";
  document.head.appendChild(policy);
  var port = null, early = [];
  function post(x) {
    var s = JSON.stringify(x);
    if (window.webkit && webkit.messageHandlers && webkit.messageHandlers.nnBody) webkit.messageHandlers.nnBody.postMessage(s);
    else if (port) port.postMessage(s); else early.push(s);
  }
  function by(k) { return k ? document.querySelector('[data-nnk="' + k + '"]') : document.body; }
  function nodes(html) {
    var t = document.createElement("template");
    t.innerHTML = html;
    t.content.querySelectorAll("meta,base,script,object,embed").forEach(function (el) { el.remove(); });
    t.content.querySelectorAll("iframe").forEach(function (el) { el.removeAttribute("srcdoc"); });
    return t.content;
  }
  function report() {
    var rects = [];
    for (var c = document.body.firstElementChild; c; c = c.nextElementSibling) {
      if (c.tagName === "SCRIPT" || c.tagName === "STYLE") continue;
      var cs = getComputedStyle(c), r = c.getBoundingClientRect();
      if (cs.display === "none" || cs.visibility === "hidden" || cs.pointerEvents === "none" || cs.opacity === "0" || r.width < 1 || r.height < 1) continue;
      if (r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) continue;
      rects.push([r.left, r.top, r.width, r.height]);
    }
    post({ rects: rects });
  }
  window.__nnBody = { apply: function (ops) {
    ops.forEach(function (o) {
      var e = o.op === "add" ? by(o.parent) : by(o.key);
      if (!e) return;
      if (o.op === "add") { var b = o.before ? by(o.before) : null; e.insertBefore(nodes(o.html), b && b.parentNode === e ? b : null); }
      else if (o.op === "remove") e.remove();
      else if (o.op === "attr" && o.name !== "srcdoc" && o.name !== "data-nnk") { if (o.value === null) e.removeAttribute(o.name); else e.setAttribute(o.name, o.value); }
      else if (o.op === "html") e.replaceChildren(nodes(o.html));
    });
    requestAnimationFrame(report);
  } };
  addEventListener("resize", report);
  addEventListener("message", function (e) {
    if (!e.isTrusted) return;
    // Android: native's port (postWebMessage: no source window); then what a frame posted (its window, its origin)
    if (e.source === null && !port && e.data === "nn-body-port" && e.ports && e.ports[0]) { port = e.ports[0]; early.splice(0).forEach(function (s) { port.postMessage(s); }); return; }
    if (!e.source || e.source === window || !/^https?:/.test(e.origin)) return;
    var source = e.source;
    if (!Array.prototype.some.call(document.querySelectorAll("iframe[data-nnk]"), function (f) { return f.contentWindow === source; })) return;
    var m; try { m = typeof e.data === "string" ? { s: e.data } : { j: JSON.parse(JSON.stringify(e.data)) }; } catch (x) { return; }
    post({ message: m, origin: e.origin });
  });
  post({ ready: true });
})();
</script></body></html>`;

let nextKey = 1;
// the parents of a top-level element: <body> / <head> for selector matching (forms.js walks `$up`: plain objects, as
// document.js's head elements have), document.js's own objects as `parentNode` (roots)
const BODY = { localName: "body", attrs: {}, $up: null }, HEAD = { localName: "head", attrs: {}, $up: null };
const roots = { body: null, head: null };
const top = []; // <body>'s script-built children, in order (after the page's own)
const headList = []; // <meta>s a script put in <head> (inert: tags.js's viewport meta)
let ops = [], flushing = false;
function emit(op) {
  ops.push(op);
  if (flushing) return;
  flushing = true;
  queueMicrotask(() => {
    flushing = false;
    const batch = ops;
    ops = [];
    if (batch.length) g.__nnWeb.bodyMarkup(JSON.stringify({ ops: batch, shown: top.some((c) => c instanceof MarkupElement), page: PAGE }));
  });
}
/** Whether `n` is in <body> (what native shows). */
const connected = (n) => { while (n instanceof MarkupElement || n instanceof Text) n = n.$up; return n === BODY; };
const parentOf = (n) => (n.$up === BODY ? roots.body : n.$up === HEAD ? roots.head : n.$up);

class Text {
  constructor(data) { this.data = String(data); this.$up = null; }
  get nodeType() { return 3; }
  get nodeName() { return "#text"; }
  get textContent() { return this.data; }
  get parentNode() { return parentOf(this); }
}

/** One element: a tag, attributes in their order, children; `$up` its parent (an element, <body> or <head>). */
export class MarkupElement {
  constructor(tag) { this.localName = String(tag).toLowerCase(); this.attrs = {}; this.childNodes = []; this.$up = null; this.$key = nextKey++; }
  get nodeType() { return 1; }
  get tagName() { return this.localName.toUpperCase(); }
  get nodeName() { return this.tagName; }
  get parentNode() { return parentOf(this); }
  get parentElement() { return parentOf(this); }
  get isConnected() { return connected(this) || this.$up === HEAD; }
  get ownerDocument() { return g.__nnDocument ?? null; }
  get children() { return this.childNodes.filter((c) => c instanceof MarkupElement); }
  get childElementCount() { return this.children.length; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  get firstElementChild() { return this.children[0] ?? null; }
  get lastElementChild() { return this.children.at(-1) ?? null; }
  get nextSibling() { const l = siblings(this); return l ? l[l.indexOf(this) + 1] ?? null : null; }
  get previousSibling() { const l = siblings(this); return l ? l[l.indexOf(this) - 1] ?? null : null; }
  get id() { return this.attrs.id ?? ""; }
  set id(v) { this.setAttribute("id", v); }
  get className() { return this.attrs.class ?? ""; }
  set className(v) { this.setAttribute("class", v); }
  get name() { return this.attrs.name ?? ""; }
  set name(v) { this.setAttribute("name", v); }
  get content() { return this.attrs.content ?? ""; }
  set content(v) { this.setAttribute("content", v); }
  get src() { const v = this.attrs.src; return v ? new URL(v, g.location?.href).href : ""; }
  set src(v) { this.setAttribute("src", v); }
  get title() { return this.attrs.title ?? ""; }
  set title(v) { this.setAttribute("title", v); }
  get sandbox() { return this.attrs.sandbox ?? ""; }
  set sandbox(v) { this.setAttribute("sandbox", v); }
  // `el.style = "…"` (tags.js on its iframe's second load) is `el.style.cssText = "…"`, as in Chrome
  get style() { return styleOf(this); }
  set style(v) { this.setAttribute("style", v); }
  getAttribute(n) { return this.attrs[String(n).toLowerCase()] ?? null; }
  hasAttribute(n) { return String(n).toLowerCase() in this.attrs; }
  getAttributeNames() { return Object.keys(this.attrs); }
  setAttribute(n, v) { n = String(n).toLowerCase(); v = String(v); if (this.attrs[n] === v) return; this.attrs[n] = v; if (connected(this)) emit({ op: "attr", key: this.$key, name: n, value: v }); }
  removeAttribute(n) { n = String(n).toLowerCase(); if (!(n in this.attrs)) return; delete this.attrs[n]; if (connected(this)) emit({ op: "attr", key: this.$key, name: n, value: null }); }
  toggleAttribute(n, force) { const on = force ?? !this.hasAttribute(n); if (on) { if (!this.hasAttribute(n)) this.setAttribute(n, ""); } else this.removeAttribute(n); return on; }
  matches(selector) { return matchesSelector(this, selector); }
  closest(selector) { for (let e = this; e instanceof MarkupElement; e = e.$up) if (matchesSelector(e, selector)) return e; return null; }
  querySelector(selector) { return query(this.childNodes, selector, false)[0] ?? null; }
  querySelectorAll(selector) { return query(this.childNodes, selector, true); }
  getElementsByTagName(tag) { const t = String(tag).toLowerCase(); return [...descendants(this.childNodes)].filter((e) => t === "*" || e.localName === t); }
  contains(n) { for (; n; n = n.$up) if (n === this) return true; return false; }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(""); }
  set textContent(v) { setChildren(this, v === null || v === "" ? [] : [new Text(v)]); }
  get innerText() { return this.textContent; }
  set innerText(v) { this.textContent = v; }
  get innerHTML() { return this.childNodes.map((c) => html(c, false)).join(""); }
  set innerHTML(v) { setChildren(this, parse(String(v), this.localName)); }
  get outerHTML() { return html(this, false); }
  appendChild(n) { return insert(this, n, null); }
  insertBefore(n, ref) { return insert(this, n, ref ?? null); }
  append(...nodes) { for (const n of nodes) insert(this, typeof n === "string" ? new Text(n) : n, null); }
  prepend(...nodes) { const first = this.childNodes[0] ?? null; for (const n of nodes) insert(this, typeof n === "string" ? new Text(n) : n, first); }
  removeChild(n) { if (n?.$up !== this) throw new (g.DOMException)("Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.", "NotFoundError"); detach(n); return n; }
  remove() { if (this.$up) detach(this); }
  insertAdjacentHTML(where, markup) { adjacent(this, where, parse(String(markup), this.localName)); }
  insertAdjacentElement(where, el) { adjacent(this, where, [el]); return el; }
  // events: an element of this markup takes none natively (an iframe's load, a tap on it: the page's own)
  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() { return true; }
  getBoundingClientRect() { return { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 }; }
}

const siblings = (n) => (n.$up instanceof MarkupElement ? n.$up.childNodes : n.$up === BODY ? top : n.$up === HEAD ? headList : null);
function* descendants(list) { for (const c of list) if (c instanceof MarkupElement) { yield c; yield* descendants(c.childNodes); } }
const query = (list, selector, all) => { const out = []; for (const e of descendants(list)) if (matchesSelector(e, selector)) { out.push(e); if (!all) break; } return out; };

function styleOf(el) {
  const decls = () => {
    const m = new Map();
    for (const d of (el.attrs.style ?? "").split(";")) { const i = d.indexOf(":"); if (i > 0) m.set(d.slice(0, i).trim().toLowerCase(), d.slice(i + 1).trim()); }
    return m;
  };
  const write = (m) => el.setAttribute("style", [...m].map(([k, v]) => k + ": " + v + ";").join(" "));
  const kebab = (k) => (k.startsWith("--") ? k : k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()));
  const api = {
    get cssText() { return el.attrs.style ?? ""; }, set cssText(v) { el.setAttribute("style", v); },
    getPropertyValue: (n) => decls().get(String(n)) ?? "",
    setProperty: (n, v) => { const m = decls(); if (v === null || v === "") m.delete(String(n)); else m.set(String(n), String(v)); write(m); },
    removeProperty: (n) => { const m = decls(), v = m.get(String(n)) ?? ""; m.delete(String(n)); write(m); return v; },
  };
  return new Proxy(api, {
    get: (t, k) => (k in t || typeof k === "symbol" ? t[k] : decls().get(kebab(k)) ?? ""),
    set: (t, k, v) => { if (k === "cssText") t.cssText = v; else if (typeof k === "string") api.setProperty(kebab(k), v); return true; },
  });
}

/** An HTML fragment as nodes (`context`: the element it goes into; a <style>'s text stays text). */
export function parse(markup, context) {
  if (RAW.test(context)) return markup ? [new Text(markup)] : [];
  const root = new MarkupElement("#fragment"), stack = [root];
  let at = 0;
  const text = (s) => { if (s) stack.at(-1).childNodes.push(Object.assign(new Text(decodeHTML(s)), { $up: stack.at(-1) })); };
  TAG.lastIndex = 0;
  for (let m; (m = TAG.exec(markup)); ) {
    text(markup.slice(at, m.index));
    at = TAG.lastIndex;
    if (m[1]) { // an end tag closes the nearest open element of its name
      const name = m[1].toLowerCase(), i = stack.findLastIndex((e) => e.localName === name);
      if (i > 0) stack.length = i;
      continue;
    }
    if (!m[2]) continue; // a comment, doctype, CDATA
    const el = new MarkupElement(m[2]);
    for (const [, n, a, b, c] of m[3].matchAll(ATTR)) { const k = n.toLowerCase(); if (!(k in el.attrs)) el.attrs[k] = decodeHTML(a ?? b ?? c ?? ""); }
    el.$up = stack.at(-1);
    stack.at(-1).childNodes.push(el);
    if (VOID.test(el.localName) || m[4]) continue;
    if (RAW.test(el.localName)) { // its text up to its end tag, as is
      const end = markup.toLowerCase().indexOf("</" + el.localName, at), to = end < 0 ? markup.length : end;
      if (to > at) el.childNodes.push(Object.assign(new Text(markup.slice(at, to)), { $up: el }));
      at = end < 0 ? to : markup.indexOf(">", end) + 1 || markup.length;
      TAG.lastIndex = at;
      continue;
    }
    stack.push(el);
  }
  text(markup.slice(at));
  for (const c of root.childNodes) c.$up = null;
  return root.childNodes;
}

/** Its markup; `keyed`: each element with `data-nnk` (the page native shows finds it by that for later ops). */
function html(n, keyed) {
  if (!(n instanceof MarkupElement)) return n.$up instanceof MarkupElement && RAW.test(n.$up.localName) ? n.data : esc(n.data, false);
  let s = "<" + n.localName;
  for (const [k, v] of Object.entries(n.attrs)) if (!keyed || k !== "data-nnk") s += " " + k + '="' + esc(v, true) + '"';
  if (keyed) s += ' data-nnk="' + n.$key + '"';
  return VOID.test(n.localName) ? s + ">" : s + ">" + n.childNodes.map((c) => html(c, keyed)).join("") + "</" + n.localName + ">";
}

function detach(n) {
  const list = siblings(n), parent = n.$up, was = connected(n);
  if (list) { const i = list.indexOf(n); if (i >= 0) list.splice(i, 1); }
  n.$up = null;
  if (was) changed(n, parent);
}
/** Native's page follows: `n` went (`parent` the one it left), or came (into its `$up`). */
function changed(n, parent) {
  if (n instanceof MarkupElement) {
    if (n.$up === null) return emit({ op: "remove", key: n.$key });
    const list = siblings(n), next = list.slice(list.indexOf(n) + 1).find((c) => c instanceof MarkupElement);
    return emit({ op: "add", parent: parent instanceof MarkupElement ? parent.$key : 0, before: next ? next.$key : 0, html: html(n, true) });
  }
  if (parent instanceof MarkupElement) emit({ op: "html", key: parent.$key, html: parent.childNodes.map((c) => html(c, true)).join("") });
  // (text right in <body>: native shows none of it)
}
function setChildren(el, nodes) {
  for (const c of el.childNodes) c.$up = null;
  el.childNodes = [];
  for (const c of nodes) { c.$up = el; el.childNodes.push(c); }
  if (connected(el)) emit({ op: "html", key: el.$key, html: el.childNodes.map((c) => html(c, true)).join("") });
}
function insert(parent, n, ref) {
  if (!(n instanceof MarkupElement || n instanceof Text)) throw new TypeError("Failed to execute 'appendChild' on 'Node': parameter 1 is not of type 'Node'.");
  if (n === parent || n.contains?.(parent)) throw new (g.DOMException)("A node cannot contain itself.", "HierarchyRequestError");
  // An OTA can land on an older shell. Don't let a caller wait on an invisible frame.
  if (parent === BODY && (typeof g.__nnWeb.bodyMarkup !== "function" || !/^https?:/.test(g.__nnWeb.origin()))) {
    throw new (g.DOMException)("Displaying body markup requires an app server and native markup support.", "NotSupportedError");
  }
  const list = parent instanceof MarkupElement ? parent.childNodes : parent === HEAD ? headList : top;
  if (ref && !list.includes(ref)) throw new (g.DOMException)("Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node.", "NotFoundError");
  if (ref === n) return n;
  if (n.$up) detach(n);
  list.splice(ref ? list.indexOf(ref) : list.length, 0, n);
  n.$up = parent;
  if (connected(n)) changed(n, parent);
  return n;
}
function adjacent(el, where, nodes) {
  const w = String(where).toLowerCase();
  if (w === "beforeend") for (const n of nodes) insert(el, n, null);
  else if (w === "afterbegin") { const first = (el instanceof MarkupElement ? el.childNodes : top)[0] ?? null; for (const n of nodes) insert(el, n, first); }
  else if (el instanceof MarkupElement && el.$up && (w === "beforebegin" || w === "afterend")) {
    const parent = el.$up, ref = w === "beforebegin" ? el : el.nextSibling;
    for (const n of nodes) insert(parent, n, ref);
  } else throw new (g.DOMException)(`Failed to execute 'insertAdjacentHTML' on 'Element': The value provided ('${where}') is not one of 'beforeBegin', 'afterBegin', 'beforeEnd', or 'afterEnd'.`, "SyntaxError");
}

// ---- <body> and <head> (document.js hands these on) ----------------------------------------------------------------
export const isMarkup = (n) => n instanceof MarkupElement || n instanceof Text;
const NOT_CHILD = "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.";
export const markup = {
  roots(body, head) { roots.body = body; roots.head = head; },
  /** document.createElement of a tag only this markup has (<meta>) */
  create: (tag) => new MarkupElement(tag),
  insertAdjacentHTML: (where, text) => adjacent(BODY, where, parse(String(text), "body")),
  insertAdjacentElement: (where, el) => { adjacent(BODY, where, [el]); return el; },
  /** into <body> (`head`: into <head>), before `ref` if it is one of these */
  insert: (n, ref, head = false) => insert(head ? HEAD : BODY, n, isMarkup(ref) ? ref : null),
  remove: (n, head = false) => { if (!isMarkup(n) || n.$up !== (head ? HEAD : BODY)) throw new (g.DOMException)(NOT_CHILD, "NotFoundError"); detach(n); return n; },
  /** what a selector matches among <body>'s (`where` "body") or <head>'s ("head") of these, or both */
  query: (selector, all, where) => [...(where !== "head" ? query(top, selector, all) : []), ...(where !== "body" ? query(headList, selector, all) : [])],
  byId: (id) => { for (const e of descendants([...top, ...headList])) if (e.attrs.id === id) return e; return null; },
  get head() { return headList; },
};

// a message the native page's frames posted (`__nnBodyMessage(json, origin)`: {s: a string} or {j: its JSON}): a
// `message` event on this window, as Chrome's from an iframe (trusted, the frame's origin; no `source` window here)
g.__nnBodyMessage = (json, origin) => {
  let data = null;
  try { const m = JSON.parse(json); data = "s" in m ? m.s : m.j; } catch { return; }
  const e = new g.MessageEvent("message", { data, origin: String(origin) });
  e.isTrusted = true;
  g.dispatchEvent(e);
};
