// next.config basePath (`process.env.__NEXT_ROUTER_BASEPATH`, as Next's client build defines it: compiler
// next-config.ts clientEnv): Next serves the app's routes below it, while next/link's and the router's calls, `redirect()`
// and usePathname() speak routes without it. The two conversions of the native routers (NNBasePath, both twins).
// route.js re-exports them; the web islands page imports this module alone (route.js registers native globals).
const BASE = process.env.__NEXT_ROUTER_BASEPATH || "";
const TRAILING_SLASH = process.env.__NEXT_TRAILING_SLASH === true;
/** A route's path as the app's URLs have it (usePathname(), location): with next.config trailingSlash Next's client
 *  adds the slash (normalizePathTrailingSlash: `/about/`) unless the last segment has a dot (`/messages/4.2`); routes
 *  have none (the native routers). NNBasePath.pathname, both twins. */
export const slashed = (path) => (!TRAILING_SLASH || path.endsWith("/") || /\.[^/]+$/.test(path) ? path : path + "/");
/** A route (`/x?q#h`) → its server path, as Next's addBasePath: `/` → `/docs`, `/x` → `/docs/x`; with trailingSlash
 *  `/docs/`, `/docs/x/` (`slashed`). */
export function withBasePath(route) {
  if ((!BASE && !TRAILING_SLASH) || typeof route !== "string" || route[0] !== "/" || route[1] === "/") return route;
  const cut = route.search(/[?#]/), i = cut < 0 ? route.length : cut;
  const path = slashed(route.slice(0, i));
  return (!BASE ? path : path === "/" ? BASE + (TRAILING_SLASH ? "/" : "") : BASE + path) + route.slice(i);
}
/** A server path → its route (`/docs/x?q` → `/x?q`); a path outside the basePath as it is (Next's client:
 *  hasBasePath ? removeBasePath : as is). */
export function withoutBasePath(path) {
  if (!BASE || typeof path !== "string" || !path.startsWith(BASE)) return path;
  const rest = path.slice(BASE.length);
  if (rest === "" || rest === "/") return "/";
  if (rest[0] === "?" || rest[0] === "#") return "/" + rest;
  return rest[0] === "/" ? rest : path;
}
/** Whether a server path is below the basePath (the app's: a page of this app). */
export const belowBasePath = (path) => !BASE || withoutBasePath(path) !== path || path === BASE;
