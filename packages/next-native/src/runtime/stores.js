// Zustand stores shared across a page's JS contexts (dom-scan-matches-lite fix). On the web a store module is one store
// that every component reads and writes; natively the native islands and each web island page evaluate the module and
// make their own copy. compiler/context-ids.ts wraps a project module's store call as `__nnStore(store, "<file>:s<n>")`
// in both bundles; here the copies of one id keep their plain state in step over the window event channel
// (window-events.js: native JS and the ready island pages, in the order sent). A context that makes the store says so
// ("hello"; an island page once its channel to native is up: webview/island.js calls __nnStoresReady after "ready", a
// hello sent before it was lost); native's copy answers with its state (native is the hub: an island page's copy may
// never have heard from native, and its answer overwrote the others with its first state: Edge's chart provider island
// put the auth store back to "loading"), and from then on each change of a plain value (JSON's: no functions, class
// instances, Maps, Dates; `undefined` crosses as such) goes to the others, a bridge hop later (native passes a page's
// on to the other pages). Not carried: other values (each copy
// keeps its own), a store made more than once at one call (no single store), a page that is not loaded. Edge: the
// native AuthProvider ended the session probe in its copy while the web island login page waited on its own for good.
const g = globalThis;
const TYPE = "nn-store";
const me = Math.random().toString(36).slice(2); // this context (its own events come back to its listener)
const stores = new Map(); // id -> { api, applying, shared } | null (made twice)
const hub = () => typeof g.__nnWebEvent === "function"; // native's JS (web/window.js), not an island page
let ready = false; // an island page's channel is up
const waiting = []; // its hellos until then
g.__nnStoresReady = () => { ready = true; for (const hello of waiting.splice(0)) hello(); };

const plain = (v, depth = 0) => {
  if (v === null || typeof v === "string" || typeof v === "boolean") return true;
  if (typeof v === "number") return Number.isFinite(v);
  if (typeof v !== "object" || depth > 32) return false;
  if (Array.isArray(v)) return v.every((x) => plain(x, depth + 1));
  const p = Object.getPrototypeOf(v);
  return (p === Object.prototype || p === null) && Object.keys(v).every((k) => v[k] === undefined || plain(v[k], depth + 1));
};
/** A hello sends all plain values and removes defaults the hub has since dropped. */
function changes(state, prev, base = prev) {
  const set = {}, unset = [];
  let any = false, remove;
  for (const k of Object.keys(state)) {
    const v = state[k];
    if (prev && Object.is(v, prev[k]) && (v !== undefined || Object.hasOwn(prev, k))) continue;
    if (v === undefined) unset.push(k);
    else if (plain(v)) set[k] = v;
    else continue;
    any = true;
  }
  // Zustand replacement can drop a key entirely. Older peers understand only unset (an own undefined).
  if (base) for (const k in base) {
    if (Object.hasOwn(state, k) || !Object.hasOwn(base, k) || (base[k] !== undefined && !plain(base[k]))) continue;
    (remove ??= []).push(k);
    unset.push(k);
    any = true;
  }
  return any ? { set, unset, ...(remove && { remove }) } : null;
}
const post = (detail) => g.dispatchEvent(new CustomEvent(TYPE, { detail: { ...detail, from: me } }));

let listening = false;
function listen() {
  listening = true;
  g.addEventListener(TYPE, (ev) => {
    const d = ev.detail, e = d && d.from !== me ? stores.get(d.id) : null;
    if (!e) return;
    e.shared = true;
    if (d.op === "hello") {
      if (!hub()) return;
      const all = changes(e.api.getState(), null, e.api.getInitialState?.());
      if (all) post({ op: "state", id: d.id, ...all });
      return;
    }
    // Replacement is needed only for deletion. Start from this copy so its actions and objects survive.
    const remove = d.remove?.length ? new Set(d.remove) : null;
    const next = remove ? { ...e.api.getState(), ...d.set } : { ...d.set };
    for (const k of d.unset || []) if (!remove?.has(k)) next[k] = undefined;
    if (remove) for (const k of remove) if (next[k] === undefined || plain(next[k])) delete next[k];
    e.applying = true;
    try { e.api.setState(next, !!remove); } finally { e.applying = false; }
  });
}

g.__nnStore = (store, id) => {
  // `create<T>()(init)`: the store comes from the function create() returned
  if (typeof store === "function" && typeof store.getState !== "function") return (...a) => g.__nnStore(store(...a), id);
  if (!store || typeof store.getState !== "function" || typeof store.setState !== "function" || typeof store.subscribe !== "function") return store;
  if (stores.has(id)) { stores.set(id, null); return store; }
  if (typeof g.addEventListener !== "function" || typeof CustomEvent !== "function") return store;
  if (!listening) listen();
  const e = { api: store, applying: false, shared: false };
  stores.set(id, e);
  store.subscribe((state, prev) => {
    if (e.applying || !e.shared || stores.get(id) !== e) return;
    const c = changes(state, prev);
    if (c) post({ op: "set", id, ...c });
  });
  const hello = () => { if (stores.get(id) === e) post({ op: "hello", id }); };
  if (ready || hub()) setTimeout(hello, 0); else waiting.push(hello);
  return store;
};
export {}; // (a module: the bundles import it for its effect)
