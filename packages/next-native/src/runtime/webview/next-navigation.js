// next/navigation in web islands (web-islands.ts aliases it; Next's own module throws without its app router): the
// route and the router are native's. The island's proxy (src/runtime/web-proxy.js) sends the screen's route
// ({pathname, search, params, segments below the island's layout}) and a function calling the native router's methods
// (`nav("push", href, options)`) with the props; island.js hands them to setRoute() before each render.
import { createContext, useMemo, useSyncExternalStore } from "react";
import { withBasePath, withoutBasePath } from "../base-path.js";

const listeners = new Set();
let route = { pathname: "/", search: "", params: {}, segments: [] };
let nav = null;

/** island.js: the props' `$nnRoute` and `$nnNav` (absent: unchanged). */
export function setRoute(next, navigate) {
  if (navigate) nav = navigate;
  if (!next) return;
  const changed = JSON.stringify(next) !== JSON.stringify(route);
  route = next;
  showScreenURL();
  if (changed) listeners.forEach((l) => l());
}

// The page's `location` (pathname, search, href) and `document.URL` read the screen's URL, as in Chrome, where the island
// is part of the screen's page: the islands page (`/__nn/web/index.html`) takes the screen's path and query in its own
// history entry (replaceState: same document, nothing loads, its origin and fragment stay; next.config basePath and
// trailingSlash as Next's URLs have them). Read-only: navigations still go through the native router (`router`, links),
// and native loads the page by its own URL when it loads it again (NNWebIslands, both twins). Before, `location` read
// the islands page's URL (vela-eap-revamp-ios #12; refresh-after-replace).
function showScreenURL() {
  if (typeof history === "undefined" || typeof location === "undefined") return;
  const url = withBasePath(route.pathname + route.search);
  if (location.pathname + location.search === url) return;
  try { history.replaceState(history.state, "", url + location.hash); } catch {}
}

const subscribe = (l) => (listeners.add(l), () => listeners.delete(l));
const useRoute = () => useSyncExternalStore(subscribe, () => route, () => route);
const call = (...args) => { if (nav) nav(...args).catch(() => {}); };
// The page's origin is the islands page's (iOS nn-web://app, Android appassets), not the server's as in Chrome: an
// absolute href built from `location` (`router.push(new URL("?x=1", location.href).href)`) names a URL of that origin,
// which means the app's own URL there: its route (basePath off, as Next's router takes it). An href naming the islands
// page itself (built from `location` before showScreenURL ran: Vela EAP's landing opened `/__nn/web/index.html?lang=en`,
// its middleware sent it back to `/`, a reload loop, vela-eap-revamp-ios #12) is the screen's route with its query and
// hash. Relative hrefs go as they are (native resolves them against the screen's URL).
const PAGE = "/__nn/web/index.html";
function screenHref(href) {
  href = String(href);
  if (typeof location === "undefined" || (!href.includes(PAGE) && !/^[a-z][a-z\d+.-]*:/i.test(href))) return href;
  try {
    const u = new URL(href, location.href);
    if (u.protocol !== location.protocol || u.host !== location.host) return href;
    return (u.pathname === PAGE ? route.pathname : withoutBasePath(u.pathname)) + u.search + u.hash;
  } catch { return href; }
}
// options cross as JSON: `scroll` and a prefetch's `kind` are all the native router reads
const router = {
  push: (href, options) => call("push", screenHref(href), options),
  replace: (href, options) => call("replace", screenHref(href), options),
  back: () => call("back"),
  forward: () => call("forward"),
  refresh: () => call("refresh"),
  prefetch: (href, options) => call("prefetch", screenHref(href), options),
};

export function useRouter() { return router; }
export function usePathname() { return useRoute().pathname; }
export function useSearchParams() {
  const { search } = useRoute();
  return useMemo(() => new ReadonlyURLSearchParams(search), [search]);
}
export function useParams() { return useRoute().params; }
/** Segments below the layout that renders the island: `children`'s and each parallel slot's (`slots`), as native
 *  islands' hooks answer them (web-proxy.js). */
export function useSelectedLayoutSegments(parallelRouteKey = "children") {
  const r = useRoute();
  return (parallelRouteKey === "children" ? r.segments : r.slots && r.slots[parallelRouteKey]) || [];
}
/** Next's computeSelectedLayoutSegment: `children`'s first segment, another slot's last; null for the slot's default. */
export function useSelectedLayoutSegment(parallelRouteKey = "children") {
  const segments = useSelectedLayoutSegments(parallelRouteKey);
  if (!segments.length) return null;
  const segment = parallelRouteKey === "children" ? segments[0] : segments[segments.length - 1];
  return segment === "__DEFAULT__" ? null : segment;
}

// thrown with Next's digests: native (NNWebIslandView reportError) shows no error for a redirect the router already
// followed, and an HTTP fallback's not-found.tsx / default page, never global-error.js
export const RedirectType = { push: "push", replace: "replace" };
const redirectTo = (url, type, status) => {
  call(type === RedirectType.replace ? "replace" : "push", String(url));
  throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;${type};${url};${status};` });
};
export function redirect(url, type = RedirectType.replace) { redirectTo(url, type, 307); }
export function permanentRedirect(url, type = RedirectType.replace) { redirectTo(url, type, 308); }
const fallback = (status) => { const digest = "NEXT_HTTP_ERROR_FALLBACK;" + status; throw Object.assign(new Error(digest), { digest }); };
export function notFound() { fallback(404); }
export function forbidden() { fallback(403); }
export function unauthorized() { fallback(401); }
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

const readonly = () => { throw new Error("ReadonlyURLSearchParams cannot be modified"); };
export class ReadonlyURLSearchParams extends URLSearchParams {
  append() { readonly(); }
  delete() { readonly(); }
  set() { readonly(); }
  sort() { readonly(); }
}
