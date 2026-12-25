// next/navigation for islands: the router lives in native; route state arrives through __nnSetRoute (route.js): per
// screen through RouteContext, with the depth of the island's segment for useSelectedLayoutSegment(s).
import * as React from "react";
import { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import { op } from "../forms.js";
import { getRoute, IslandContext, MountContext, NavigationWaitContext, RouteContext, SegmentDepthContext, SegmentSlotContext, subscribeRoute } from "../route.js";

const nn = () => globalThis.__nn;

// A navigation inside the caller's transition (`startTransition(() => router.push(href))`, either body form) keeps that
// transition pending until native reports its destination committed (`__nnNavigationDone`), as Next's router
// transition does: the destination's first frame with its content or its own loading state, its islands committed (a
// page that suspends outside every Suspense boundary never commits; a later navigation supersedes it). As Next, whose
// router state update suspends on the navigation: a state update of the caller's React root, in the caller's transition
// (its lane), whose render `use()`s the navigation's promise (islands.js NavigationWait), so only that transition (and
// those React entangles with it) waits; other transitions of the app commit meanwhile. (React's async-action hook would
// hold every transition of the JS context.)
const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
let lastNavigation = 0;
const navigations = new Map(); // id -> resolve
function transitionNavigation(wait) {
  if (!wait || !internals || !internals.T) return undefined;
  const id = ++lastNavigation;
  wait(new Promise((resolve) => navigations.set(id, resolve)));
  return id;
}
/** Native: navigation `id` and every earlier one ended (committed, superseded by a later one that committed, failed,
 *  or nothing to do). */
globalThis.__nnNavigationDone = (id) => {
  for (const [k, resolve] of navigations) if (k <= id) { navigations.delete(k); resolve(); }
};
/** The navigations started inside a transition after `since` (navigationCount()): a promise that settles once the
 *  latest of them ended (as above), or null when none started (glimm's sweep waits for its route under the band). */
export const navigationCount = () => lastNavigation;
export function navigationSettled(since) {
  const id = lastNavigation, prev = navigations.get(id);
  if (id <= since || !prev) return null;
  return new Promise((resolve) => navigations.set(id, () => { prev(); resolve(); }));
}
/** A navigation native started (a tap on a server-rendered <Link>, next-link.js): its id, `done` called once it ends. */
export function nativeNavigation(done) {
  const id = ++lastNavigation;
  navigations.set(id, done);
  return id;
}
// router.prefetch's onInvalidate: each called once, when native drops its prefetches (a Server Action's revalidation,
// router.refresh(), another deployment: NNPrefetch.invalidate), as Next's prefetch cache invalidation calls them
let invalidations = [];
if (process.env.NODE_ENV !== "production") (globalThis.__nnSizes ||= {}).navigation = () => ({ invalidations: invalidations.length }); // (leaks.test.ts)
globalThis.__nnPrefetchInvalidated = () => {
  const calls = invalidations;
  invalidations = [];
  for (const f of calls) { try { f(); } catch (e) { (globalThis.reportError || console.error)(e); } }
};
/** Calls native with the navigation's id (`nav`; `done`: called when it ended), or ends it when native has no router. */
function withNavigation(from, call, done) {
  const wait = transitionNavigation(from.wait), nav = done ? nativeNavigation(done) : wait; // (the later id ends both)
  if (!call(nav) && nav) globalThis.__nnNavigationDone(nav);
}
// `from`: the calling island (its handle, `island`) and its screen root (`screen`): a page's own call while its
// navigation has not committed (a guard's effect, a client redirect()) commits that page first natively, a call from
// another page (the one below it) supersedes it (NNRouter.navigationFrom, NNNavigator.open)
// as Next's router (and Link): a javascript: URL throws instead of navigating
const JAVASCRIPT_URL = /^[\u0000-\u001F ]*j[\r\n\t]*a[\r\n\t]*v[\r\n\t]*a[\r\n\t]*s[\r\n\t]*c[\r\n\t]*r[\r\n\t]*i[\r\n\t]*p[\r\n\t]*t[\r\n\t]*:/i;
export function blockJavascriptURL(href) {
  if (JAVASCRIPT_URL.test(String(href))) throw new Error("Next.js has blocked a javascript: URL as a security precaution.");
}
const navigate = (from, href, replace, options, done) => (blockJavascriptURL(href), withNavigation(from, (nav) => nn().navigate &&
  (nn().navigate(href, JSON.stringify({ replace, scroll: !options || options.scroll !== false, transitionTypes: options && options.transitionTypes, nav,
    gesture: (options && options.gesture) || undefined,
    island: from.island || undefined, screen: from.screen ?? undefined })), true), done));
function makeRouter(from) {
  return {
    push: (href, options) => navigate(from, href, false, options),
    replace: (href, options) => navigate(from, href, true, options),
    back: () => withNavigation(from, (nav) => nn().back && (nn().back(nav ?? 0), true)),
    forward: () => withNavigation(from, (nav) => nn().forward && (nn().forward(nav ?? 0), true)),
    refresh: () => nn().refresh && nn().refresh(),
    // Next's experimental_gesturePush (app-router-instance.ts, `experimental.gestureTransition`): the target shown from
    // what the cache holds, no dynamic request (FreshnessPolicy.Gesture); the gesture's own router.push of the URL then
    // asks for its data (a push of the URL shown). Natively the push is a history entry at once: a gesture the app
    // abandons does not revert it (Next's useOptimistic fork does)
    experimental_gesturePush: (href, options) => navigate(from, href, false, { ...options, gesture: true }),
    // `{kind: "full"}` (PrefetchKind.FULL; Next 16.5: "prefetch", "navigation") asks for the per-link prefetch, otherwise
    // ("auto", "shell") the App Shell: the native side maps the kind (NNLinkPrefetch(kind:))
    prefetch: (href, options) => {
      blockJavascriptURL(href);
      if (options && typeof options.onInvalidate === "function") invalidations.push(options.onInvalidate);
      // (`$nnLink`: a web island's next/link in view, webview/next-link.js: off with the app's links, `prefetch.links`)
      return nn().prefetch && nn().prefetch(href, options && typeof options.kind === "string" ? options.kind : "auto", !!(options && options.$nnLink));
    },
  };
}
/** The router outside an island's render (web islands' calls: web-proxy.js): no caller, no transition to keep. */
export const nativeRouter = makeRouter({});
// Next's global handle `window.next` (web/index.js: {version, appDir, router}, a lazy global every app has, as Next's
// app-bootstrap.js sets it) gives this router once the app loads next/navigation (tests and scripts call
// window.next.router.refresh() / push())
globalThis.__nnNativeRouter = nativeRouter;
/** What a render knows of its caller (`use` reads context in a plain function called while rendering: redirect()). */
function caller() {
  try {
    if (!internals || !internals.H) return {};
    const route = React.use(RouteContext);
    return { island: React.use(IslandContext), screen: route && route.screen, wait: React.use(NavigationWaitContext) };
  } catch { return {}; }
}

function useRoute() {
  const latest = useSyncExternalStore(subscribeRoute, getRoute);
  return useContext(RouteContext) ?? latest;
}

/** The router of the calling component (Next's is one per app: here one per hook, stable while it stays mounted, as
 *  Next's; a navigation to the same page keeps it when the island moves to the new screen). Its calls name the caller
 *  as of the last commit (`from`: island, screen, transition wait). */
export function useRouter() {
  const route = useContext(RouteContext);
  const from = { island: useContext(IslandContext), screen: route ? route.screen : undefined, wait: useContext(NavigationWaitContext) };
  const latest = React.useRef(from);
  React.useInsertionEffect(() => { latest.current = from; });
  const router = React.useState(() => makeRouter({
    get island() { return latest.current.island; }, get screen() { return latest.current.screen; }, get wait() { return latest.current.wait; },
  }))[0];
  // bfcacheId: the island mount's (islands.js FrozenRoute: the nearest, a client component nested in a provider's
  // server children has its own), in Next's format (`_b_<n>_`)
  const mount = useContext(MountContext);
  const bfcache = mount ? mount.bfcache : 0;
  return useMemo(() => ({ ...router, bfcacheId: "_b_" + bfcache + "_" }), [router, bfcache]);
}
export function usePathname() { return useRoute().pathname; }
export function useSearchParams() {
  const { search } = useRoute();
  return useMemo(() => new ReadonlyURLSearchParams(search), [search]);
}
export function useParams() { return useRoute().params; }

/** Segments below the layout that renders the island, as Next's getSelectedLayoutSegmentPath walks its tree: `children`
 *  from the route state; another parallel slot (`modal`, `team`) from the segment boundaries the island's screen shows
 *  (native "slotSegments": `["(__SLOT__)", "(.)photos", "3"]`, `["__DEFAULT__"]`, `[]` without such a slot), asked once
 *  per route state. An island in a parallel slot's subtree (a modal's page, the slot's own layout): `children` is that
 *  slot's chain below the island's segment, not the page's. */
export function useSelectedLayoutSegments(parallelRouteKey = "children") {
  return selectedLayoutSegments(useRoute(), useContext(SegmentDepthContext), useContext(SegmentSlotContext), parallelRouteKey);
}

/** The hook's answer for an island at `depth` (in slot `inSlot`) of a screen with route state `route`; web-proxy.js
 *  sends a web island the answers for `children` and every slot of the app (webview/next-navigation.js). */
export function selectedLayoutSegments(route, depth, inSlot, parallelRouteKey = "children") {
  if (parallelRouteKey === "children") {
    if (!inSlot) return (route.segments || []).slice(depth);
    return slotSegments(route, inSlot[1] - 1, inSlot[0]).slice(depth - inSlot[1] + 1);
  }
  return slotSegments(route, depth, String(parallelRouteKey)).slice();
}

/** The `slot` chain of the layout at `depth` (its boundary's segment first), asked once per route state. */
function slotSegments(route, depth, slot) {
  const asked = route.$slots || (route.$slots = new Map());
  const key = depth + " " + slot;
  if (!asked.has(key)) asked.set(key, op("slotSegments", route.screen || 0, { depth, slot }) || []);
  return asked.get(key);
}

/** Next's computeSelectedLayoutSegment: `children`'s first segment, another slot's last; null for none or the slot's
 *  default (`__DEFAULT__`). */
export function useSelectedLayoutSegment(parallelRouteKey = "children") {
  const segments = useSelectedLayoutSegments(parallelRouteKey);
  if (!segments.length) return null;
  const segment = parallelRouteKey === "children" ? segments[0] : segments[segments.length - 1];
  return segment === "__DEFAULT__" ? null : segment;
}

export const RedirectType = { push: "push", replace: "replace" };

// In a client component these act on the native router, then stop rendering with Next's error (its digest; no error.tsx
// takes it): the island's boundary shows its server children until the navigation ended (`$nnDone`), and renders the
// segment anew when it is still there (islands.js `redirected`).
export function redirect(url, type = RedirectType.replace, status = 307) {
  const e = Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;${type};${url};${status};` });
  let done;
  e.$nnDone = new Promise((resolve) => { done = resolve; });
  navigate(caller(), url, type === RedirectType.replace, undefined, done);
  throw e;
}
export function permanentRedirect(url, type = RedirectType.replace) { redirect(url, type, 308); }
// (Next's errors: the digest says what they are; islands.js routes them to the segment's fallback)
const httpError = (status) => Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;" + status), { digest: "NEXT_HTTP_ERROR_FALLBACK;" + status });
export function notFound() { throw httpError(404); }
export function forbidden() { throw httpError(403); }
export function unauthorized() { throw httpError(401); }
/** A Server Action call failed because the server does not know the action (another deployment answered: actions.js). */
/** Rethrows Next's navigation errors (redirect(), notFound()…) that a try/catch around them caught. */
export function unstable_rethrow(error) {
  if (error instanceof Error && /^NEXT_(REDIRECT|HTTP_ERROR_FALLBACK)/.test(error.message)) throw error;
}
// CSS-in-JS registries (styled-components, Emotion) insert their styles during server rendering only: nothing here
export const ServerInsertedHTMLContext = createContext(null);
export function useServerInsertedHTML() {}
export function unstable_isUnrecognizedActionError(error) {
  return !!(error && typeof error === "object" && error.name === "UnrecognizedActionError");
}

// Next's read-only URLSearchParams, without loading web/url.js before a component asks for one: a stand-in whose
// prototype chain reaches URLSearchParams on first use (`instanceof URLSearchParams`), mutators throwing as Next's
class ReadonlyURLSearchParamsError extends Error {
  constructor() { super("Method unavailable on `ReadonlyURLSearchParams`. Read more: https://nextjs.org/docs/app/api-reference/functions/use-search-params#updating-searchparams"); }
}
let chained = false;
export class ReadonlyURLSearchParams {
  constructor(search) {
    // WHATWG parsing (web/url.js): a stray `%` stays as it is instead of throwing URIError during render
    this.list = [...new globalThis.URLSearchParams(search || "")];
    if (!chained) { chained = true; Object.setPrototypeOf(ReadonlyURLSearchParams.prototype, globalThis.URLSearchParams.prototype); }
  }
  get size() { return this.list.length; }
  get(k) { const e = this.list.find((x) => x[0] === k); return e ? e[1] : null; }
  getAll(k) { return this.list.filter((x) => x[0] === k).map((x) => x[1]); }
  has(k, v) { return this.list.some((x) => x[0] === k && (v === undefined || x[1] === String(v))); }
  append() { throw new ReadonlyURLSearchParamsError(); }
  delete() { throw new ReadonlyURLSearchParamsError(); }
  set() { throw new ReadonlyURLSearchParamsError(); }
  sort() { throw new ReadonlyURLSearchParamsError(); }
  keys() { return this.list.map((x) => x[0])[Symbol.iterator](); }
  values() { return this.list.map((x) => x[1])[Symbol.iterator](); }
  entries() { return this.list.map((x) => [x[0], x[1]])[Symbol.iterator](); }
  forEach(fn, thisArg) { this.list.forEach((x) => fn.call(thisArg, x[1], x[0], this)); }
  [Symbol.iterator]() { return this.entries(); }
  toString() {
    const encode = (s) => encodeURIComponent(s).replace(/[!'()~]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase()).replace(/%20/g, "+");
    return this.list.map((x) => encode(x[0]) + "=" + encode(x[1])).join("&");
  }
}
