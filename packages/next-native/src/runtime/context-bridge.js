// React context for web islands, the native side (SPEC §12 "React context in web islands"). A web island renders in
// its own React root in the WebView, under none of the providers native islands render above it. Each context has
// the same id in both bundles (compiler/context-ids.ts, contexts.js); the island's page tells which of the contexts
// provided above it its render read (`$nnNeeds`, learned per module), and each of those reaches the page one of three
// ways, by what its value is:
//   data      plain values, arrays and objects, dates, promises, React elements: the value crosses with the props and
//             again whenever it changes (the island reads it here: use());
//   functions plain data with functions, provided by stateful code (a useState/useReducer between the provider and
//             its island: a theme, a sidebar, a cart): crosses as data, its functions calling native back (their
//             results are promises in the page);
//   otherwise (class instances, Map/Set, getters, cycles, or functions over derived values) the provider cannot
//             cross: the page re-creates it from the same module when it is an island the web island is a server child
//             of (next-intl's NextIntlClientProvider from the layout: the page's copy, with the same props, around
//             the island), or the island's component that renders both the provider and the web island moves into a
//             web island itself ("hoist": react-hook-form's useForm + FormProvider and the fields it renders).
// A context is provided when a provider is above the web island (the fiber tree tells, not the value: a stateful
// provider may start at, or go back to, createContext's default; while the page reads it, it is subscribed to). A
// context no island above provides (none there) stays out; one provided outside every island stays out with a warning.
import { use } from "react";
import { contexts } from "./contexts.js";

const DATA = 0, FUNCTIONS = 1, OPAQUE = 2;
const PROVIDER = 10, CLASS = 1, HOST = 5, FUNCTION_TAGS = new Set([0, 11, 15]); // react-reconciler 0.34 fiber tags

const needsByModule = new Map(); // web island module -> ids of the contexts its page read

/** The page read these provided contexts (`$nnNeeds`): true when one is new for the module. */
export function noteNeeds(module, ids) {
  let set = needsByModule.get(module);
  if (!set) needsByModule.set(module, (set = new Set()));
  const before = set.size;
  for (const id of ids) if (typeof id === "string") set.add(id);
  return set.size !== before;
}

// what the value is (above); getters are not read (react-hook-form's formState subscribes on read)
export function kindOf(v, seen = new Set(), depth = 0) {
  if (v === null || (typeof v !== "object" && typeof v !== "function")) return DATA;
  if (typeof v === "function") return FUNCTIONS;
  if (v.$$typeof || v instanceof Date || typeof v.then === "function") return DATA; // web-proxy.js encodes these
  if (seen.has(v) || depth > 32) return OPAQUE;
  const proto = Object.getPrototypeOf(v);
  if (!Array.isArray(v) && proto !== Object.prototype && proto !== null) return OPAQUE;
  seen.add(v);
  let kind = DATA;
  for (const key of Object.keys(v)) {
    const d = Object.getOwnPropertyDescriptor(v, key);
    if (!d || d.get || d.set) return OPAQUE;
    kind = Math.max(kind, kindOf(d.value, seen, depth + 1));
    if (kind === OPAQUE) return OPAQUE;
  }
  seen.delete(v); // shared, not cyclic
  return kind;
}

const hasState = (f) => {
  if (f.tag === CLASS) return !!(f.stateNode && f.stateNode.state != null);
  if (!FUNCTION_TAGS.has(f.tag)) return false;
  for (let h = f.memoizedState; h && typeof h === "object" && "next" in h; h = h.next) if (h.queue) return true;
  return false;
};
const islandOf = (f) => f && f.type && f.type.$nnIsland; // islands.js Island: (moduleRef) -> module key

/** From the web island's host fiber (nn-web) up: the provider of `context`, the island above it (`k`), whether an
 *  island lies between the web island and the provider (`outer`: the web island is a server child of k) and whether
 *  the code from the provider up to k holds state. */
export function locate(hostFiber, context) {
  // above WebIsland; its own Island, when it is a Flight client reference, counts: it is then a server child of k
  let f = hostFiber.return && hostFiber.return.return;
  let outer = false, provider = null, stateful = false;
  for (; f; f = f.return) {
    if (!provider) {
      if (f.tag === PROVIDER && f.type === context) provider = f;
      else if (islandOf(f)) outer = true;
      continue;
    }
    if (islandOf(f)) return { k: f, outer, stateful };
    if (hasState(f)) stateful = true;
  }
  return provider ? { k: null, outer, stateful } : null;
}

export const islandKey = (k) => islandOf(k)(k.memoizedProps.moduleRef) + "#" + k.memoizedProps.exportName;
const depthOf = (f) => { let d = 0; for (; f; f = f.return) d++; return d; };

const warned = new Set();
const warnOnce = (text) => { if (!warned.has(text)) { warned.add(text); console.warn("next-native: " + text); } };

/**
 * In WebIsland's render: what its page gets. `values` [[id, value]] (provided in the page), `held` the ids provided
 * here that the page has not read yet (it reports reads of those), `wrap` the islands to re-create around it
 * (outermost first: {module, export, props}), `hoist` the key of the island to move into the web, `deferred` when a
 * decision needs the host fiber (the first render: after the commit). `wrapped`: [context, the props of its island],
 * `unsure` the contexts at their default value on the first render (provided or not: the host fiber tells; rerender).
 */
export function islandContexts(module, hostFiber) {
  const needed = needsByModule.get(module);
  const out = { values: [], held: [], wrap: [], hoist: null, deferred: false, wrapped: [], unsure: [], shimsSeen: !!hostFiber };
  const wraps = [];
  let above; // the contexts provided above (from the host fiber: a provider may give the default value)
  for (const [id, c] of contexts()) {
    if (c._currentValue === c.$nnDefault) {
      if (!hostFiber) { out.unsure.push(c); continue; } // the first render: after the commit (rerender)
      if (!(above ??= providedAbove(hostFiber)).has(c)) continue; // nothing above provides it
    }
    if (!needed || !needed.has(id)) { out.held.push(id); continue; }
    const v = use(c); // subscribes: the island re-renders (and the page gets the value) when it changes
    const kind = kindOf(v);
    if (kind === DATA) { out.values.push([id, v]); continue; }
    // the first render (no host fiber to tell how it crosses: after the commit) holds it: a page that renders these
    // props first reads it as one native has not sent yet, so its throw retries, not the app's error (Racketshop C-095)
    if (!hostFiber) { out.deferred = true; out.held.push(id); continue; }
    const at = locate(hostFiber, c);
    if (!at || !at.k) { warnOnce(`${module}: context ${id} is provided outside every island; the web island does not get it`); continue; }
    if (kind === FUNCTIONS && at.stateful) {
      out.values.push([id, v]);
      if (process.env.NODE_ENV !== "production") warnOnce(`${module}: context ${id} crosses into the web island with its functions calling native (their results are promises there)`);
      continue;
    }
    if (at.outer) { if (!wraps.includes(at.k)) wraps.push(at.k); out.wrapped.push([c, at.k.memoizedProps.props]); continue; }
    out.hoist = islandKey(at.k);
    warnOnce(`${module} reads context ${id}, which ${out.hoist} provides with a value that cannot cross (${kind === FUNCTIONS ? "functions over derived values" : "objects with methods or state"}): ${out.hoist} renders in a web island`);
  }
  if (hostFiber) for (const k of shimProviderIslands(hostFiber)) if (!wraps.includes(k)) wraps.push(k);
  wraps.sort((a, b) => depthOf(a) - depthOf(b));
  for (const k of wraps) {
    const { moduleRef, exportName, props } = k.memoizedProps;
    const { children, ...rest } = props || {};
    out.wrap.push({ module: islandOf(k)(moduleRef), export: exportName, props: rest });
  }
  return out;
}

/** The islands above the web island whose render has a library provider that is a no-op natively (its shim:
 *  `$nnWebProvider`, Radix's TooltipProvider) around the server children the web island is in: the library's web copy
 *  needs the real one above its parts (tablecn's data grid: "`Tooltip` must be used within `TooltipProvider`", an empty
 *  island), so the page re-creates that island around it, as for a context that cannot cross. Only an island that
 *  renders no element of its own around those children (a providers component, not shadcn's SidebarProvider, whose
 *  wrapper would wrap the web island in the page too). */
export function shimProviderIslands(hostFiber) {
  const out = [];
  let outer = false, shim = false, top = null; // top: the outermost element since the last island
  for (let f = hostFiber.return && hostFiber.return.return; f; f = f.return) {
    if (islandOf(f)) {
      if (outer && shim && top && top.type === "nn-slot") out.push(f);
      outer = true; shim = false; top = null;
    } else if (f.tag === HOST) top = f;
    else if (f.type && f.type.$nnWebProvider) shim = true;
  }
  return out;
}

function providedAbove(hostFiber) {
  const set = new Set();
  for (let f = hostFiber.return; f; f = f.return) if (f.tag === PROVIDER) set.add(f.type);
  return set;
}

/** After the commit: whether WebIsland renders again: a decision was deferred, a context left out at its default value
 *  on the first render has a provider above (`unsure`), or an island re-created around the web island has other props
 *  now (`wrapped`: [context, props it had]); the render read the fibers of the last commit. */
export function rerender(hostFiber, ctx) {
  if (ctx.deferred) return true;
  if (!ctx.shimsSeen && shimProviderIslands(hostFiber).length) return true; // the first render had no host fiber
  if (ctx.unsure.length) { const above = providedAbove(hostFiber); if (ctx.unsure.some((c) => above.has(c))) return true; }
  return ctx.wrapped.some(([c, props]) => { const at = locate(hostFiber, c); return !at || !at.k || at.k.memoizedProps.props !== props; });
}

// Island components moved into web islands: "<module>#<export>" (islands.js Island renders them as web islands)
const hoisted = new Set();
const listeners = new Set();
let version = 0;
export const hoists = {
  has: (key) => hoisted.has(key),
  add(key) { if (!hoisted.has(key)) { hoisted.add(key); version++; listeners.forEach((l) => l()); } },
  subscribe: (l) => (listeners.add(l), () => listeners.delete(l)),
  version: () => version,
};
