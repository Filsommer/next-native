// A client component that renders in a web island (SPEC §12): the islands bundle has this proxy in place of the module
// (islands.ts), the web islands bundle has the real one. The proxy renders `<nn-web>`, a native element hosting a
// WKWebView, with the props as JSON: functions become {"$nnFn": path}, dates {"$nnDate": iso} and React elements
// {"$nnEl": {tag, props, key?}} (host elements and fragments, tag null; server-rendered children as their tree) or
// {"$nnEl": {module, export, props, key?}} (other web islands, native twins and components the web bundle has: below). When the web side calls a function prop, native dispatches `onWebCall` {fn, args, callId} to
// the element; the result goes back with __nn.webReply(viewId, callId, ok, resultJSON).
import { createElement, Fragment, useContext, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { hoists, islandContexts, noteNeeds, rerender } from "./context-bridge.js";
import { isHostElement } from "./forms.js";
import { TextNode } from "./dom-element.js";
import { promiseMarker } from "./promises.js";
import { getRoute, RouteContext, SegmentDepthContext, SegmentSlotContext, subscribeRoute } from "./route.js";
import { nativeRouter as router, selectedLayoutSegments } from "./shims/next-navigation.js";

const g = globalThis;
// a web island's router call ("push", href, options): the native router's (shims/next-navigation.js)
const navigate = (method, ...args) => { if (Object.hasOwn(router, method)) router[method](...args); };
// the app's parallel slot names (`@modal` → "modal"; islands.ts defines them from app/): a web island's
// useSelectedLayoutSegment(s)(slot) reads its slot's answer from the route it is sent, asked here as a native island's is
const SLOT_NAMES = typeof __NN_SLOT_NAMES__ !== "undefined" ? __NN_SLOT_NAMES__ : [];
// web island module -> its mounted islands ({held: the ids its last props held, bump}): a page's context reads
const mounted = new Map();

// Keep arbitrary exception text out of release logs. A missing global's identifier
// is enough to locate a failing import on JavaScriptCore and Hermes.
export function webInitFailure(module, error, problem) {
  const absent = error instanceof ReferenceError && /(?:Can't find variable: |Property ')([$\w]+)|^([$\w]+) is not defined/.exec(error.message);
  g.__nnCompatibility?.([{ module, owner: module + "#*", reason: module + " does not evaluate natively, so its exports are its web islands: " +
    (process.env.NODE_ENV !== "production" ? String(error) : absent ? "missing " + (absent[1] || absent[2]) : problem),
    fix: 'Use a .native.tsx variant or an explicit "use web" boundary.' }]);
}

export function webComponent(module, exportName) {
  function WebIsland(props) {
    // next/navigation in the island (webview/next-navigation.js): the screen's route, segments below this layout,
    // and the native router's methods (island.js takes both out of the props)
    const latest = useRef(props);
    const host = useRef(null); // the nn-web host instance: its fiber, for the providers above (context-bridge.js)
    const [setHost] = useState(() => (el) => { if (el) host.current = el; }); // (kept while its page is parked: refs detach, a render there still sends the context)
    const [, bump] = useReducer((n) => n + 1, 0); // a promise settled, the page read a context, a provider moved
    const last = useSyncExternalStore(subscribeRoute, getRoute, getRoute);
    const route = useContext(RouteContext) ?? last;
    const { pathname, search, params } = route;
    const depth = useContext(SegmentDepthContext);
    const inSlot = useContext(SegmentSlotContext);
    const segments = selectedLayoutSegments(route, depth, inSlot);
    const slots = SLOT_NAMES.length ? Object.fromEntries(SLOT_NAMES.map((s) => [s, selectedLayoutSegments(route, depth, inSlot, s)])) : undefined;
    // React context from the native islands above (context-bridge.js): the page provides it around the island
    const ctx = islandContexts(module, host.current && host.current.fiber);
    const me = useRef(null);
    me.current ??= { held: [], bump };
    useLayoutEffect(() => {
      let set = mounted.get(module);
      if (!set) mounted.set(module, (set = new Set()));
      set.add(me.current);
      return () => { set.delete(me.current); };
    }, []);
    useLayoutEffect(() => {
      // no nn-web committed: native code called the proxy as a function (MUI calls a theme that is a function), it was
      // never rendered; the island that called it falls back (its web island gets the page's copy: encode)
      if (!host.current) throw new Error("next-native: " + module + "#" + exportName + " is in a web island (its DOM use): native code cannot call it, only render it");
      me.current.held = ctx.held;
      if (ctx.hoist) hoists.add(ctx.hoist);
      else if (rerender(host.current.fiber, ctx)) bump();
    });
    const $nnCtx = ctx.values.length || ctx.held.length || ctx.wrap.length ? { values: ctx.values, held: ctx.held, wrap: ctx.wrap } : undefined;
    // the page read contexts its props held back: the module learns them (islands mounted later send them at once) and
    // every mounted island of the module whose last props held one renders again with them now, this one included, not
    // each a round trip later when its own page reports the same reads (base-ui's FAQ: seven Accordion triggers mounted
    // before the first report; /menu's dozens of parts revealed ~0.3 s later on Android with per-island reports)
    const $nnNeeds = ctx.held.length ? (ids) => {
      noteNeeds(module, ids);
      for (const other of mounted.get(module) ?? []) if (ids.some((id) => other.held.includes(id))) other.bump();
    } : undefined;
    // (`$nnBoot`: the document's boot scripts, which the page runs once before its first render: islands.js bootScripts)
    const boot = g.__nnBootScripts;
    latest.current = { ...props, $nnRoute: { pathname, search, params, segments, ...(slots ? { slots } : {}) }, $nnNav: navigate, $nnCtx, $nnNeeds,
      ...(boot && boot.length ? { $nnBoot: boot } : {}) };
    return createElement("nn-web", { ref: setHost, module, export: exportName, props: encode(latest.current, module, bump, WebIsland.displayName), onWebCall: (e) => call(latest.current, e) });
  }
  WebIsland.displayName = "WebIsland(" + module.replace(/^\[project\]\//, "") + (exportName === "default" ? "" : "#" + exportName) + ")";
  WebIsland.$nnWeb = { module, export: exportName };
  WebIsland.$nnInPage = true; // the web islands page has its module: given as a value, it crosses as the page's copy
  return WebIsland;
}

// A native export of a module only partly in web islands (islands.ts, dom-exports.ts: shadcn's TooltipProvider and
// TooltipTrigger beside the TooltipContent that needs a DOM) renders natively; its elements given to a web island are
// the web bundle's copy of it, which has the whole module. `inPage` false (islands.js resolveComponent tags every client
// module the Flight payload references): the page may lack the module, so a function of it given as a value stays a
// call back to native ({"$nnFn"}), not {"$nnRef"} (the page would skip the module: the handler lost)
export function nativeTwin(value, module, exportName, inPage = true) {
  if (typeof value === "function" || (value && typeof value === "object" && value.$$typeof)) {
    try {
      Object.defineProperty(value, "$nnWeb", { value: { module, export: exportName }, configurable: true });
      if (inPage) Object.defineProperty(value, "$nnInPage", { value: true, configurable: true });
    } catch {}
  }
  return value;
}

// A web island module's exports (islands.ts webProxies) are the module's own values natively: its code is loaded in the
// islands bundle too. What makes one a web island is only how it is used: an element whose type is one of them renders
// its WebIsland (react-reconciler's createFiberFromTypeAndProps, islands.ts RECONCILER_EDITS, asks __nnWebType). Called,
// read, constructed or given as a value it is itself, whatever its name or shape (Edge: a SCREAMING_CASE array read at
// another module's top level, a factory called there, a hook a call makes). `exports`: name -> value; `islands`: the
// names that render as web islands (null: all; a split module's: those that need a DOM). An export given to a web island
// as a value (MUI's `<ThemeProvider theme={theme}>`) crosses as the page's copy of it (twinOf: encode).
const REACT_TYPES = new Set([Symbol.for("react.forward_ref"), Symbol.for("react.memo"), Symbol.for("react.lazy")]);
const islandOf = new WeakMap(); // export -> its WebIsland
const twinOf = new WeakMap(); // export (a function or an object) -> { module, export }
const webType = (type) => { if (pending.length) settle(); return islandOf.get(type); };
// (read when first needed: a namespace in an import cycle may not have its values yet when the proxy runs)
const pending = [];
export function webModule(module, exports, islands) {
  pending.push({ module, exports, islands });
  g.__nnWebType = webType;
}
function settle() {
  for (const m of pending.splice(0)) {
    let later = false;
    for (const name of Object.keys(m.exports)) {
      let v;
      try { v = m.exports[name]; } catch { later = true; continue; } // (not initialized yet)
      if (typeof v !== "function" && (v === null || typeof v !== "object")) continue;
      if (!twinOf.has(v)) twinOf.set(v, { module: m.module, export: name });
      if ((m.islands === null || m.islands.includes(name)) && !islandOf.has(v) && (typeof v === "function" || REACT_TYPES.has(v.$$typeof))) {
        islandOf.set(v, webComponent(m.module, name));
      }
    }
    if (later) pending.push(m);
  }
}
// what a value given to a web island is in the page: a web island module's export, a native twin (nativeTwin), or null
const twin = (v) => { if (pending.length) settle(); return twinOf.get(v) ?? (v.$nnWeb && v.$nnInPage ? v.$nnWeb : null); };

// Functions are called back by their key path in the props ("onSelect", "options.onClick", "title.$nnEl.props.onClick"),
// looked up at call time. A context's value by its id, not its index in `values` ("$nnCtx.values.app/p%2Etsx:0.1.toggle"):
// a read that comes later (a menu the page opens) inserts its context, and the page keeps the functions it has.
// Values by their type, never their key: a native element (a host instance, by its prototype: `trigger={triggerRef}`
// holding a <button>) is {"$nnHost": path}, also looked up at call time: the page's stand-in runs its focus / blur / click
// / scrollIntoView ("$nnHost", `call`). A text node is null (dev: a warning). A cycle throws, naming the island and the
// prop's path. React's own `ref` of an element (the island's, an element prop's) is left out: the page's element is not
// the native one (a callback ref would be called with null).
const VALUES = "$nnCtx.values";
const idKey = (id) => id.replaceAll(".", "%2E");
function encode(props, module, settled, island) {
  const paths = new WeakMap(); // object -> its key path
  const holder = new WeakMap(); // object -> the object it is in, while JSON.stringify is inside it (its ancestors)
  const elementProps = new WeakSet([props]); // React elements' props: their `ref` is React's
  return JSON.stringify(props, function (key, value) {
    const of = paths.get(this);
    const at = of ? of + "." + (of === VALUES ? idKey(value[0]) : key) : key;
    if (key === "ref" && elementProps.has(this)) return undefined;
    if (value && typeof value === "object") {
      if (isHostElement(value)) return { $nnHost: at };
      if (value instanceof TextNode) {
        if (process.env.NODE_ENV !== "production") console.warn("next-native: " + island + ": prop " + at + " is a text node, which a web island cannot use; it is null there");
        return null;
      }
      for (let h = this; h; h = holder.get(h)) {
        if (h === value) throw new TypeError("next-native: " + island + ": prop " + at + " is a cyclic structure (it contains " + (paths.get(value) || "the props") + "); a web island's props cross to its page as JSON");
      }
    }
    // a web island's (or native twin's) export given as a value, not rendered (MUI's `<ThemeProvider theme={theme}>`
    // with theme.ts a web island): the page's copy of it, as in server children (serverTree), not a call to native;
    // only for modules the page has (a client module's handler the page lacks stays a call to native)
    const page = (typeof value === "function" || (value && typeof value === "object")) && twin(value);
    if (page) return { $nnRef: { module: page.module, export: page.export } };
    if (typeof value === "function") return { $nnFn: at };
    if (this[key] instanceof Date) return { $nnDate: value };
    if (value && typeof value === "object") {
      if (value.$$typeof) value = element(value, at, module, elementProps);
      // a promise (a Server Component's `$@`, or one made here): its state; a pending one re-sends the props once settled
      else if (typeof value.then === "function") value = promiseMarker(value, settled);
      if (value) { paths.set(value, at); holder.set(value, this); }
    }
    return value;
  });
}

function element(el, at, module, elementProps) {
  const key = el.key == null ? {} : { key: el.key };
  // server-rendered children (and elements a server component passed in another prop): native rendered them into a
  // holder; they cross as that holder's tree, nested islands as their modules (SPEC §12)
  if (el.type === "nn-slot") return slotElement(serverTree(el.props.slot, module), key);
  elementProps.add(el.props);
  if (el.type === Fragment || typeof el.type === "string") {
    return { $nnEl: { tag: el.type === Fragment ? null : el.type, props: el.props, ...key } };
  }
  // next/link, next/image: the host element they render (a link to an app path navigates the app from the island)
  if (el.type && el.type.$nnWebHost) {
    const host = el.type.$nnWebHost(el.props);
    if (host.props) elementProps.add(host.props);
    return { $nnEl: { ...host, ...key } };
  }
  // a web island, a native twin, or a component the islands build tagged as one the web bundle has (islands.ts)
  if (pending.length) settle();
  const page = el.type && (twinOf.get(el.type) ?? el.type.$nnWeb);
  if (page) return { $nnEl: { module: page.module, export: page.export, props: el.props, ...key } };
  if (process.env.NODE_ENV !== "production") {
    console.warn("next-native: " + module + ": the element of a native component (" + name(el.type) + ") in prop " + at +
      " is not in the web islands bundle and is left out");
  }
  return undefined;
}

// a Flight client module id → its key in the islands' registry, which the web islands page shares (islands.js keyFor)
let moduleKey = (id) => id;
export function setModuleKey(keyFor) { moduleKey = keyFor; }

function serverTree(slot, module) {
  const json = typeof slot === "number" && g.__nn && g.__nn.formOp ? g.__nn.formOp("slot", slot, "") : "";
  const fromSlot = (k, v) => {
    // FlightTreeBuilder attaches layout metadata to client elements. As in islands.js, keep it out of their props.
    if (k === "$nnEl" && typeof v?.module === "string" && typeof v.props?.$nnDepth === "number") {
      const { $nnDepth, $nnInSlot, ...props } = v.props;
      v.props = props;
    }
    // a client module's export passed as a value (MUI's `<ThemeProvider theme={theme}>`): the page's copy of the module
    return v && v.$nnRef ? { $nnRef: { module: moduleKey(v.$nnRef.module) ?? v.$nnRef.module, export: v.$nnRef.export } } : v;
  };
  try { return json ? JSON.parse(json, fromSlot) : []; } catch {
    g.__nnCompatibility?.([{ module, owner: module + "#*", reason: "Malformed server children were omitted from the web island.",
      fix: "Check that the server, JavaScript bundle and native shell have matching versions." }]);
    return [];
  }
}

// One server element crosses as itself, not in a fragment: what takes it as its only child and clones it (asChild,
// Base UI's render, Headless UI's as={Fragment}: park-ui's `<Drawer.Trigger asChild>` around a server button) gives
// it its props; a fragment would take none (React drops them, the trigger did nothing). Several, or text: a fragment.
export function slotElement(tree, key) {
  if (tree.length === 1 && tree[0] && typeof tree[0] === "object" && tree[0].$nnEl) return { $nnEl: { ...tree[0].$nnEl, ...key } };
  return { $nnEl: { tag: null, props: { children: tree }, ...key } };
}

const name = (type) => (type && (type.displayName || type.name)) || String(type);

function call(props, e) {
  const reply = (ok, value) => g.__nn.webReply(e.target.nnId, e.callId, ok, JSON.stringify(value === undefined ? null : value));
  // a Server Action's redirect native already followed (actions.js redirectError: another page, the auth sheet for a
  // sign-in): the island's call settles, its form is done; an error there would empty the island (no boundary in its page)
  // Anything else rejects the page's call with the thrown class's name and message (webview/island.js `reply`): a Server
  // Action's TypeError "Failed to fetch" stays a TypeError, an UnrecognizedActionError keeps its name
  const failed = (err) => (err && err.handled && String(err.digest).startsWith("NEXT_REDIRECT;") ? reply(true, undefined)
    : reply(false, err instanceof Error ? { name: err.name, message: err.message } : String(err)));
  // own properties only: a path never reaches prototypes (`constructor.constructor`)
  const values = props.$nnCtx && props.$nnCtx.values;
  const lookup = (path) => path.split(".").reduce((o, k) => (o == null ? undefined : o === values ? o.find(([id]) => idKey(id) === k) : k === "$nnEl" && o.$$typeof ? o : Object.hasOwn(o, k) ? o[k] : undefined), props);
  try {
    // WebView blob downloads carry their own bytes, never a native URL or path.
    if (e.fn === "$nnDownload") {
      const [file, name] = e.args;
      if (typeof file !== "string" || !file.startsWith("data:") || typeof name !== "string") throw new Error("Invalid download");
      // Already encoded. Loading the native anchor shim here would pull
      // document-lite and the blob APIs into every app's startup chunks.
      g.__nnWeb.share(JSON.stringify({ file, name: name || "download" }), 0);
      return reply(true, undefined);
    }
    // a Server Action the page imports (webview/island.js __nnWebAction): the islands' server reference of its key
    if (e.fn === "$nnAction") {
      const [key, args] = revive(e.args || []);
      if (!g.__nnServerReference) throw new Error("next-native: no Server Actions in this app's islands bundle for " + key);
      return void Promise.resolve(g.__nnServerReference(String(key))(...(args || []))).then((v) => reply(true, v)).catch(failed);
    }
    // a native element's method the page's stand-in called (webview/props.js nativeElement)
    if (e.fn === "$nnHost") {
      const [path, method, arg] = revive(e.args || []);
      const el = lookup(String(path));
      if (!isHostElement(el) || !HOST_METHODS.includes(method)) throw new Error("no native element method " + path + "." + method);
      el[method](arg);
      return reply(true, undefined);
    }
    const fn = lookup(e.fn);
    if (typeof fn !== "function") throw new Error("no function prop " + e.fn);
    // (a result JSON cannot carry, a BigInt or a cycle, is answered as the error it throws: the page's call settles)
    Promise.resolve(fn(...revive(e.args || []))).then((v) => reply(true, v)).catch(failed);
  } catch (err) {
    reply(false, String(err && err.message || err));
  }
}

const HOST_METHODS = ["focus", "blur", "click", "scrollIntoView"];
const revive = (args) => JSON.parse(JSON.stringify(args), (k, v) => (v && typeof v.$nnDate === "string" ? new Date(v.$nnDate) : v));
