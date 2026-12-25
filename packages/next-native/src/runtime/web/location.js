// location and history over the native navigation stack. The origin is the app's server (dev server or serverUrl);
// paths are routes. assign/replace/reload push, replace and refresh native screens; another origin opens outside the
// app. Same-document entries (a fragment link, `location.hash`, pushState/replaceState: shallow, as in the Next.js App
// Router, they change the current screen's URL and so usePathname/useSearchParams) are the native navigator's entries
// of the page too (sameDocument): back/forward (the back button and swipe included) step through them natively, which
// reports each entry shown ("route" events with an `op`) and this fires popstate, then hashchange as a task when the
// fragment changed, as Chrome does. A native pop (back button, swipe) fires popstate with the state of the screen
// that is shown again.
//
// The JS route (route.js, read by next/navigation) is per screen: native reports the screen with every route
// (__nnSetRoute(json {…, screen}, screenId)) and the visible screen after a push or pop ("route" events: {screen, route,
// depth, pop}). Shallow entries change pathname/search only; native's params and segments are kept, and the screen id
// is passed on so that screen's RouteContext follows (route.js).
// URL and structuredClone are read from the global object when used: they load on first use (index.js).
import { DOMException, Event, platformEvent } from "./events.js";
import { observe, onNative } from "./window.js";
import { belowBasePath, getRoute, onForgetScreen, slashed, withBasePath, withoutBasePath } from "../route.js";

const g = globalThis;
const native = () => g.__nnWeb;
let setRoute; // route.js's __nnSetRoute: updates next/navigation's subscribers

const screens = new Map(); // screen id -> { route (native's), entries: [{ url: path?query#hash, state }], index, native }
const histories = new Map(); // iOS screen -> pages still reachable through history or tabs
onForgetScreen((id) => { screens.delete(id); histories.delete(id); }); // (native pruned it)
let current;
if (process.env.NODE_ENV !== "production") (g.__nnSizes ||= {}).location = () => ({ screens: screens.size }); // (leaks.test.ts)
// The state of an entry Next's router made (a page, a Link's fragment): Next writes `{__NA: true,
// __PRIVATE_NEXTJS_INTERNALS_TREE}` into every entry it pushes or replaces (app-router's HistoryUpdater), so app code
// reads `history.state.x` without a null check. The tree is the web router's own and stays out (native has none).
const routerState = () => ({ __NA: true });

/** The screen's history; a route native has not reported for it before starts a new one. `urls`/`index`: native's
 *  same-document entries of the page shown (their states are kept while the URLs are the same). */
function screenFor(id, route, nativeRoute, urls, index, key, keys) {
  let s = screens.get(id);
  if (key) {
    let pages = histories.get(id);
    if (!pages) histories.set(id, (pages = new Map()));
    if (keys) {
      const live = new Set(keys);
      for (const k of pages.keys()) if (!live.has(k)) pages.delete(k);
    }
    s = pages.get(key);
    if (!s) pages.set(key, (s = { route, entries: [], index: 0, native: { params: {} } }));
    screens.set(id, s);
  }
  // Android appends segment entries to the same document. Reconcile by position,
  // including repeated URLs from pushState. A changed suffix is a fresh branch.
  if (!s || (s.route !== route && !urls?.length)) screens.set(id, (s = { route, entries: [{ url: route, state: routerState() }], index: 0, native: { params: {} } }));
  s.route = route;
  if (urls?.length) {
    let i = 0;
    while (i < urls.length && urls[i] === s.entries[i]?.url) i++;
    if (i !== urls.length || i !== s.entries.length) {
      s.entries = s.entries.slice(0, i).concat(urls.slice(i).map((url) => ({ url, state: routerState() })));
    }
  }
  if (urls && index != null && s.entries[index]) s.index = index;
  if (nativeRoute) s.native = nativeRoute;
  return s;
}

const hashOf = (url) => { const i = url.indexOf("#"); return i < 0 ? null : url.slice(i); };
const withoutHash = (url) => { const i = url.indexOf("#"); return i < 0 ? url : url.slice(0, i); };

/** A same-document entry shown (a navigation to a fragment, a traversal): popstate now, hashchange as a task when only
 *  the fragment changed (Chromium's and WebKit's rule: /more#x back to / fires none). */
function fragmentEvents(oldUrl, url, state) {
  popstate(state);
  if (hashOf(oldUrl) === hashOf(url) || withoutHash(oldUrl) !== withoutHash(url)) return;
  const o = origin();
  setTimeout(() => g.dispatchEvent(platformEvent("hashchange", { oldURL: o + withBasePath(oldUrl), newURL: o + withBasePath(url) }, HashChangeEvent)), 0);
}

/** native: a same-document entry of `screen` was added ("push"), replaced, or shown again ("traverse") at `index`. */
function documentEntry({ screen, op, url, index, events }) {
  const s = screens.get(screen);
  if (!s) return;
  const old = s.entries[s.index].url;
  if (op === "traverse") {
    while (s.entries.length <= index) s.entries.push({ url, state: routerState() });
    if (url != null) s.entries[index].url = url;
  } else {
    goFrom = null;
    if (op === "replace") s.entries[s.index] = { url, state: routerState() };
    else s.entries = [...s.entries.slice(0, index), { url, state: routerState() }];
  }
  s.index = index;
  if (screen === current) show(screen);
  if (events) fragmentEvents(arrived(old), s.entries[index].url, s.entries[index].state);
}
// history.go's traversal: the URL it left. Native shows the pages on its way without events (`events` false) and its
// "route" events can come after the routes it sent (iOS: __nnSetRoute at once, events on a later turn), so the
// destination's popstate and hashchange compare with this, as Chrome's one step. Another navigation drops it.
let goFrom = null;
const arrived = (old) => { const from = goFrom ?? old; goFrom = null; return from; };
const entry = () => { const s = screens.get(current); return s && s.entries[s.index]; };
/** navigation.canGoBack (navigation.js): a page below, or an earlier same-document entry of this one. */
const canGoBack = () => native().historyLength() > 1 || (screens.get(current)?.index ?? 0) > 0;

// (`transition`: the app's own pushState / replaceState, route.js)
function show(id, transition) {
  current = id;
  const s = screens.get(id);
  // (entries hold routes, which have no trailing slash: usePathname() has the URL's, next.config trailingSlash's)
  const [, pathname, search] = /^([^?#]*)(\?[^#]*)?/.exec(s.entries[s.index].url);
  setRoute(JSON.stringify({ ...s.native, pathname: slashed(pathname), search: search && search !== "?" ? search : "" }), id, transition);
}

function popstate(state) {
  g.dispatchEvent(platformEvent("popstate", { state }, PopStateEvent));
}

export class PopStateEvent extends Event {
  constructor(type, init = {}) {
    if (arguments.length === 0) throw new TypeError("Failed to construct 'PopStateEvent': 1 argument required, but only 0 present.");
    super(type, init);
    this.state = init.state ?? null;
  }
  get [Symbol.toStringTag]() { return "PopStateEvent"; }
}
export class HashChangeEvent extends Event {
  constructor(type, init = {}) {
    if (arguments.length === 0) throw new TypeError("Failed to construct 'HashChangeEvent': 1 argument required, but only 0 present.");
    super(type, init);
    this.oldURL = init.oldURL ?? "";
    this.newURL = init.newURL ?? "";
  }
  get [Symbol.toStringTag]() { return "HashChangeEvent"; }
}

function origin() {
  return native().origin() || "http://localhost";
}

/** `url` against the current location; null for another origin. */
function sameOrigin(url) {
  const target = new g.URL(String(url), location.href);
  return target.origin === new g.URL(origin()).origin ? target : null;
}

/** `path?query#hash` of a URL (`#` kept when the fragment is empty: `/#`, as Chrome's href shows it). */
const pathOf = (u) => u.pathname + u.search + (u.href.includes("#") ? "#" + u.href.slice(u.href.indexOf("#") + 1) : "");
/** The route of a URL of the app's origin: its path without next.config basePath (route.js; entries hold routes). */
const routeOf = (u) => withoutBasePath(pathOf(u));

// not navigated to nor handed to the OS (logged, no exception, as a browser): a browser runs a javascript: URL in the
// page (never evaluated here), blocks a top-level data: navigation and a file: one from a web origin, has no vbscript:
const BLOCKED = /^(?:javascript|data|file|vbscript):$/;

function navigate(url, replace) {
  const target = new g.URL(String(url), location.href);
  if (BLOCKED.test(target.protocol)) return console.error(`next-native: blocked a navigation to a ${target.protocol} URL as a security precaution.`);
  if (target.origin !== new g.URL(origin()).origin) return g.__nn.openURL(target.href);
  const here = new g.URL(location.href);
  if (target.pathname === here.pathname && target.search === here.search && target.href.includes("#")) {
    // a fragment navigation stays on the screen: an entry (the same URL again replaces it), native scrolls to the
    // fragment and sets :target
    const old = entry()?.url ?? routeOf(here);
    const to = routeOf(target);
    replace = replace || to === old;
    change(null, target, replace);
    native().sameDocument?.(to, "link", replace);
    fragmentEvents(old, to, null);
    return;
  }
  // (a path outside next.config basePath is not the app's: as an absolute URL native leaves the app for it)
  native().navigate(belowBasePath(target.pathname) ? routeOf(target) : target.href, replace);
}

function change(state, target, replace) {
  goFrom = null;
  const s = screens.get(current) ?? screenFor(current, getRoute().pathname + getRoute().search, {});
  const e = { url: routeOf(target), state };
  if (replace) s.entries[s.index] = e;
  else {
    s.entries = [...s.entries.slice(0, s.index + 1), e];
    s.index++;
  }
  show(current, true);
}

export class Location {
  get href() {
    const e = entry();
    return origin() + withBasePath(e ? e.url : getRoute().pathname + getRoute().search); // (below next.config basePath)
  }
  set href(v) { this.assign(v); }
  get origin() { return new g.URL(origin()).origin; }
  get protocol() { return new g.URL(origin()).protocol; }
  get host() { return new g.URL(origin()).host; }
  get hostname() { return new g.URL(origin()).hostname; }
  get port() { return new g.URL(origin()).port; }
  get pathname() { return withBasePath(getRoute().pathname); }
  set pathname(v) { const u = new g.URL(this.href); u.pathname = v; this.assign(u.href); }
  get search() { return getRoute().search; }
  set search(v) { const u = new g.URL(this.href); u.search = v; this.assign(u.href); }
  get hash() { return new g.URL(this.href).hash; }
  set hash(v) {
    // HTML: the fragment set to the value (one leading `#` dropped), empty included (`location.hash = ''` → `/#`, an
    // entry); the same fragment again is no navigation (URL's setter drops an empty fragment: kept here)
    const href = this.href, i = href.indexOf("#");
    const u = new g.URL(href);
    u.hash = String(v).replace(/^#/, "");
    const fragment = u.hash.slice(1); // (percent-encoded as the URL setter does)
    if (i >= 0 && href.slice(i + 1) === fragment) return;
    this.assign((i < 0 ? href : href.slice(0, i)) + "#" + fragment);
  }
  get ancestorOrigins() { return []; }
  assign(url) { navigate(url, false); }
  replace(url) { navigate(url, true); }
  reload() { native().reload(); }
  toString() { return this.href; }
  get [Symbol.toStringTag]() { return "Location"; }
}

export class History {
  // native counts the pages and the same-document entries of the pages below; this page's are here (forward ones too)
  get length() { const s = screens.get(current); return native().historyLength() + (s ? s.entries.length - 1 : 0); }
  get state() { return entry()?.state ?? null; }
  get scrollRestoration() { return "auto"; }
  set scrollRestoration(_) {}
  pushState(state, unused, url) { if (!told) this.#change(state, url, false); }
  replaceState(state, unused, url) { if (!told) this.#change(state, url, true); }
  back() { this.go(-1); }
  forward() { this.go(1); }
  go(delta = 0) {
    delta = Math.trunc(delta) || 0;
    if (delta === 0) return location.reload();
    // a traversal, as a task (popstate fires later, as in a browser): native steps through the page's same-document
    // entries (their scroll positions) and reports the entry shown, else goes back a page
    setTimeout(() => {
      goFrom = entry()?.url ?? null;
      native().traverse ? native().traverse(delta) : delta < 0 && native().back();
    }, 0);
  }
  get [Symbol.toStringTag]() { return "History"; }

  #change(state, url, replace) {
    state = g.structuredClone(state);
    // as Next's patched pushState / replaceState (app-router.js copyNextJsInternalHistoryState): the router's marker
    // is copied into the app's data (null → {}), unless the data is a router's own (`__NA`, the pages router's `_N`)
    if (!(state && (state.__NA || state._N)) && entry()?.state?.__NA) {
      if (state == null) state = {};
      if (typeof state === "object") state.__NA = true;
    }
    let target = new g.URL(location.href);
    if (url != null) {
      target = sameOrigin(url);
      if (!target) throw new DOMException(`A history state object with URL '${url}' cannot be created in a document with origin '${location.origin}'.`, "SecurityError");
    }
    change(state, target, replace);
    native().sameDocument?.(routeOf(target), "state", replace);
  }
}

export const location = new Location();

// A page native pushed (or replaced) is told to an app's own wrapper of history.pushState / replaceState, as Next's
// router calls them for every navigation on the web: analytics scripts count a single-page app's page views so
// (plausible, GA4's history events, umami: next/script, shims/next-script.js). The entry is native's: the History
// methods themselves do nothing then.
let told = false, shownDepth = 0;
function tell(replace) {
  const name = replace ? "replaceState" : "pushState", h = g.history;
  if (!h || h[name] === History.prototype[name]) return;
  told = true;
  try { h[name](entry()?.state ?? null, "", location.href); } catch (e) { console.warn("next-native: history." + name + " (the app's own):", e); } finally { told = false; }
}

// instrumentation-client.js's `onRouterTransitionStart(url, navigationType)` (islands.ts runs the file before the
// runtime starts and keeps its exports in __nnInstrumentation): at each push, replace or pop native reports. As Next,
// an error in the hook is logged and changes nothing else.
function transitionStart(type) {
  const hook = g.__nnInstrumentation && g.__nnInstrumentation.onRouterTransitionStart;
  if (typeof hook !== "function") return;
  try { hook(location.pathname + location.search + location.hash, type); } catch (e) { console.error("next-native: instrumentation-client onRouterTransitionStart:", e); }
}

export function installLocation() {
  setRoute = g.__nnSetRoute;
  // native: a screen mounted or dispatched an event (its route; the screen keeps its shallow history). `urls`/`index`:
  // a segment entry's (Android NNNavigator.pushSegment) same-document entries, sent with the route its islands mount
  // on: history.length counts them in their mount effects, before native's "route" event
  g.__nnSetRoute = (json, screenId, transition, ahead) => {
    const r = JSON.parse(json);
    const id = r.screen ?? screenId;
    screenFor(id, r.pathname + r.search, r, r.urls, r.index, r.historyKey);
    if (ahead === true) setRoute(json, id, false, true); // (a tab made before it is shown: location stays the shown page's)
    else show(id);
  };
  // native: a push or pop showed another screen. `traverse`: forward (history.forward(), go(n), router.forward()) opened
  // the page a back left: a traversal, as a pop (popstate, Next's "traverse"; the app's pushState wrapper is not told)
  onNative("route", (e) => {
    if (e.op) return documentEntry(e);
    const old = entry()?.url;
    screenFor(e.screen, e.route, undefined, e.urls, e.index, e.historyKey, e.historyKeys);
    show(e.screen);
    const traverse = e.pop || e.traverse;
    const replace = !traverse && shownDepth !== 0 && e.depth === shownDepth;
    // (not for the launch page: the first screen shown, at depth 1; Next's hook fires for navigations only)
    if ((shownDepth !== 0 || e.depth > 1 || traverse) && e.events !== false) transitionStart(traverse ? "traverse" : replace ? "replace" : "push");
    if (traverse && e.events !== false) fragmentEvents(arrived(old ?? entry().url), entry().url, entry().state);
    else if (!traverse) {
      goFrom = null;
      tell(replace);
    }
    shownDepth = e.depth;
  });
  // Startup imports run while the entry evaluates. Use the same route state as a mount, including
  // document history, without emitting a navigation event for this first URL.
  const startup = g.__nnHost?.native?.startupRoute;
  if (startup) g.__nnSetRoute(startup);
  observe("route");
  Object.assign(g, { location, history: new History(), PopStateEvent, HashChangeEvent });
  Object.defineProperty(g, "__nnCanGoBack", { value: canGoBack, configurable: true });
}
