// `@vercel/analytics` in the islands bundle (its `.`, `/react` and, through vercel-analytics-next.js, `/next` entries).
// On the web <Analytics /> / inject() add Vercel's <script src="/_vercel/insights/script.js"> to <head> (a web island
// natively: an invisible WebView on every screen); that script POSTs JSON beacons to the app's origin. Here the shim
// is that script (va.vercel-scripts.com/v1/script.js, script version 0.1.3, read 2026-11-13) over fetch: the same
// endpoints (`/_vercel/insights/view` and `/event`, or the props' endpoint / basePath / viewEndpoint / eventEndpoint),
// the same body ({o, sv, sdkn, sdkv, dp?, r?, en?, ed?, f}), relative to the app's server origin as on the web (fetch.js).
// Development mode (NODE_ENV development, or `mode="development"`) logs what it would send, as script.debug.js, and
// sends nothing. Page views: the script tracks pushState / popstate (or the Next component's route effect); natively
// every screen has its own tree, so one tracker follows the visible screen's route (route.js) and sends a view when
// its pathname changes (a push, a pop, a shallow pushState), as Chrome sends one per path; not while an interactive
// back swipe is in flight (route.js routeHeld): a completed one sends the view, a cancelled one nothing, as Chrome.
// Not done: identify / group / reset (window.va only, not exported by the package).
import { useEffect } from "react";
import { getRoute, routeHeld, subscribeRoute } from "../route.js";

const g = globalThis;
const NAME = "@vercel/analytics", VERSION = "2.0.1", SCRIPT = "0.1.3";
// process.env.X as written: the islands build defines them (Next's NEXT_PUBLIC_ values)
export const read = (f) => { try { return f(); } catch { return undefined; } };
const env = () => read(() => process.env.NODE_ENV);
let config = null; // set by the first inject(): the script tag's dataset
let beforeSend = (e) => e;
let queue = [];
let lastPath = null, routeOf = null, withReferrer = true, unsubscribe = null;

const mode = () => g.vam || (env() === "development" || env() === "test" ? "development" : "production");
const isDevelopment = () => mode() === "development";
const absolute = (url) => (/^(https?:\/\/|\/)/.test(url) ? url : `/${url}`);
const log = (msg, ...rest) => config?.debug !== false && console.log(`[Vercel Web Analytics] ${msg}`, ...rest);

/** The script's URL: `path` replaces location's pathname (dropping the query) when it differs, else location.href. */
function pageUrl(path) {
  const href = String(g.location?.href ?? "");
  if (!path) return href;
  try {
    const u = new URL(href);
    if (u.pathname !== path) { u.pathname = path; u.search = ""; return u.href; }
  } catch {}
  return href;
}

// /_vercel/insights/flags/script.js gather(), as if the app emitted surface first. Explicit values replace
// emitted flags. A list of names selects keys (k) from the plain (p) and encrypted (e) values.
function gather(flags) {
  let p = { surface: "app" };
  if (flags && !Array.isArray(flags)) return { p: { ...p, ...flags } };
  const e = [];
  if (flags === null) return { p, e };
  for (const node of g.__nnDocument?.querySelectorAll("[data-flag-values]") ?? []) {
    try {
      // Client scripts rendered with dangerouslySetInnerHTML have no host text child.
      const value = JSON.parse(node.textContent || node.props?.dangerouslySetInnerHTML?.__html);
      if (typeof value === "string") e.push(value);
      else p = { ...p, ...value };
    } catch {} // ignore a malformed emission, as the script does
  }
  if (!flags) return { p, e };
  // Even an empty list selects the native surface, including an app's override.
  const k = [...new Set([...flags.filter((key) => typeof key === "string"), "surface"])];
  return { k, p, e: [...new Set(e)] };
}

async function send(type, data, options) {
  let url = pageUrl(config.path);
  // document.referrer: "" natively (an app opens no page from another one), and no `document` read: in dev its getter
  // throws once the islands run (dev/dom-trap.js), which made every page view an unhandled rejection (vela-trial-gaps)
  const referrer = "";
  const out = beforeSend({ type, url, payload: data });
  if (out === false || out === null) {
    if (config.dev) log(type === "pageview" ? "Page view would be ignored by `beforeSend` because null was returned." : `${data?.name} would be ignored by \`beforeSend\` because null was returned.`);
    return;
  }
  if (out) { url = out.url; data = out.payload ?? data; }
  const host = String(g.location?.host ?? "");
  const body = {
    o: url, sv: SCRIPT, sdkn: config.sdkn, sdkv: config.sdkv, ...(config.route && { dp: config.route }),
    ...(options?.withReferrer && !(host && referrer.includes(host)) ? { r: referrer } : {}),
    ...(type === "event" && data && { en: data.name, ed: data.data }),
    f: gather(options?.flags),
  };
  const endpoint = type === "pageview" ? config.view : config.event;
  if (config.dev) return log(type === "pageview" ? `[view] ${body.o}` : `[event] ${data.name}`, body, endpoint);
  try {
    await fetch(endpoint, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch {}
}

function view() {
  send("pageview", undefined, { withReferrer });
  withReferrer = false;
}

/** The script's `window.va(command, payload)`. */
function va(command, payload) {
  if (!config) return void queue.push([command, payload]);
  if (command === "beforeSend") beforeSend = payload;
  else if (command === "event") payload && send("event", { name: payload.name, data: payload.data }, { ...payload.options, withReferrer: true });
  else if (command === "pageview" && payload) {
    if (payload.route) config.route = payload.route;
    if (payload.path) config.path = payload.path;
    lastPath = payload.path ?? lastPath;
    view();
  }
}

/** The script's own page views (no `disableAutoTrack`, or the Next component's): the visible screen's pathname. */
function follow(route) {
  routeOf = route;
  const check = () => {
    if (g.va !== va || routeHeld()) return; // another copy of the script took over (one script per page); a back swipe in flight
    const r = getRoute(), path = String(g.location?.pathname ?? r.pathname);
    if (path === lastPath) return;
    lastPath = path;
    if (routeOf) { config.route = routeOf(r); config.path = path; }
    view();
  };
  if (!unsubscribe) unsubscribe = subscribeRoute(() => setTimeout(check, 0)); // after a push's route + visible screen
  check();
}

export function inject(props = { debug: true }, confString) {
  if (config) return;
  if (confString) { try { props = { ...JSON.parse(confString)?.analytics, ...props }; } catch {} }
  g.vam = props.mode && props.mode !== "auto" ? props.mode : (env() === "development" || env() === "test" ? "development" : "production");
  if (props.beforeSend) beforeSend = props.beforeSend;
  const base = props.endpoint ?? (props.basePath ? absolute(`${props.basePath}/insights`) : props.scriptSrc?.includes("/va/") ? "/va" : "/_vercel/insights");
  config = {
    sdkn: NAME + (props.framework ? `/${props.framework}` : ""), sdkv: VERSION, dev: isDevelopment(), debug: props.debug,
    view: props.viewEndpoint ? absolute(props.viewEndpoint) : `${base}/view`, event: props.eventEndpoint ? absolute(props.eventEndpoint) : `${base}/event`,
    route: null, path: null,
  };
  if (config.dev) log("Debug mode is enabled by default in development. No requests will be sent to the server.");
  g.va = va;
  const queued = queue.concat((g.vaq || []).map((q) => [q[0], q[1]]));
  queue = [];
  queued.forEach(([c, p]) => va(c, p));
  if (!props.disableAutoTrack) follow(props.routes);
}

export function pageview({ route, path }) { va("pageview", { route, path }); }

function parseProperties(properties, strip) {
  let props = properties;
  const errors = [];
  for (const [key, value] of Object.entries(properties)) {
    if (typeof value === "object" && value !== null) {
      if (strip) { const { [key]: _, ...rest } = props; props = rest; } else errors.push(key);
    }
  }
  if (errors.length && !strip) throw Error(`The following properties are not valid: ${errors.join(", ")}. Only strings, numbers, booleans, and null are allowed.`);
  return props;
}

export function track(name, properties, options) {
  if (!properties) return va("event", { name, options });
  try {
    va("event", { name, data: parseProperties(properties, mode() === "production"), options });
  } catch (err) {
    if (err instanceof Error && isDevelopment()) console.error(err);
  }
}

export function computeRoute(pathname, pathParams) {
  if (!pathname || !pathParams) return pathname;
  let result = pathname;
  const matcher = (v) => new RegExp(`/${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[/?#]|$)`);
  try {
    const entries = Object.entries(pathParams);
    for (const [key, value] of entries) if (!Array.isArray(value) && matcher(value).test(result)) result = result.replace(matcher(value), `/[${key}]`);
    for (const [key, value] of entries) if (Array.isArray(value) && matcher(value.join("/")).test(result)) result = result.replace(matcher(value.join("/")), `/[...${key}]`);
    return result;
  } catch {
    return pathname;
  }
}

/** `<Analytics />` of `@vercel/analytics/react`: renders nothing; `route` + `path` props send the views themselves. */
export function Analytics(props) {
  useEffect(() => { if (props.beforeSend) va("beforeSend", props.beforeSend); }, [props.beforeSend]);
  useEffect(() => {
    const basePath = props.basePath ?? read(() => process.env.REACT_APP_VERCEL_OBSERVABILITY_BASEPATH);
    const conf = props.configString ?? read(() => process.env.REACT_APP_VERCEL_OBSERVABILITY_CLIENT_CONFIG);
    inject({ framework: props.framework || "react", basePath, ...(props.route !== undefined && { disableAutoTrack: true }), ...props }, conf);
  }, []);
  useEffect(() => { if (props.route && props.path) pageview({ route: props.route, path: props.path }); }, [props.route, props.path]);
  return null;
}

export default { inject, track, computeRoute };

/** Next's route pattern of a route (route.js): `/blog/[slug]`, from its params, else its search params (as useRoute). */
export function nextRoute(r) {
  const params = r.params || {};
  const finalParams = Object.keys(params).length ? params : Object.fromEntries(new URLSearchParams(r.search || "").entries());
  return computeRoute(r.pathname, finalParams);
}
