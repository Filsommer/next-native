// next/link for islands: renders an `a` host element. Taps run in JS so user onClick/onNavigate and preventDefault()
// behave as on the web, then hand off to the native router (__nn.navigate fetches the target's RSC payload).
import { Children, cloneElement, createContext, createElement, startTransition, useContext, useOptimistic, useSyncExternalStore } from "react";
import { MountContext, withBasePath } from "../route.js";
import { blockJavascriptURL, nativeNavigation, useRouter } from "./next-navigation.js";

function formatHref(href) {
  if (typeof href === "string") return href;
  if (!href) return "";
  let s = href.pathname || "";
  const q = href.query;
  if (q && typeof q === "object") {
    const parts = [];
    for (const k in q) for (const x of [].concat(q[k])) parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(String(x)));
    if (parts.length) s += "?" + parts.join("&");
  } else if (href.search) s += href.search;
  if (href.hash) s += href.hash.charAt(0) === "#" ? href.hash : "#" + href.hash;
  return s;
}

const downloads = (v) => v != null && v !== false;

// never handed to the OS: a browser blocks a page's top-level data: navigation and a file: one, and has no vbscript:
const BLOCKED = /^(?:data|file|vbscript):$/;
const scheme = (url) => { try { return new URL(url, globalThis.location && globalThis.location.href).protocol; } catch { return ""; } };

function local(url) {
  const origin = globalThis.location && globalThis.location.origin;
  if (!origin || origin === "null") return false;
  try { return new URL(url).origin === origin; } catch { return false; }
}

// useLinkStatus: as Next's Link, an optimistic `pending` set inside the navigation's transition, which the router keeps
// pending until native commits the destination (next-navigation.js `__nnNavigationDone`); idle again after it
const IDLE = { pending: false }, PENDING = { pending: true };
const LinkStatus = createContext(null);
// a client component inside a server-rendered <Link> (no Link of its own above it): native reports a tap on that link
// with the islands mounted inside it (__nnLinkNavigation), and the navigation's end as a client Link's
const linkPending = new Map(); // island key (route.js MountContext) -> its link's navigation id
const statusListeners = new Set();
const subscribeStatus = (l) => (statusListeners.add(l), () => statusListeners.delete(l));
globalThis.__nnLinkNavigation = (handles) => {
  if (typeof handles === "string") handles = JSON.parse(handles);
  const id = nativeNavigation(() => {
    for (const [h, n] of linkPending) if (n === id) linkPending.delete(h);
    statusListeners.forEach((l) => l());
  });
  for (const h of handles) linkPending.set(h, id);
  statusListeners.forEach((l) => l());
  return id;
};
export function useLinkStatus() {
  const own = useContext(LinkStatus);
  const mount = useContext(MountContext); // (an island nested in a provider's server children too: its own key)
  const server = useSyncExternalStore(subscribeStatus, () => !!mount && mount.keys.some((k) => linkPending.has(k)));
  return own || (server ? PENDING : IDLE);
}

export default function Link(props) {
  const { href, as, replace, scroll, prefetch, onNavigate, onClick, transitionTypes, legacyBehavior, passHref, shallow, locale,
    children, ...rest } = props;
  const url = formatHref(as || href);
  const nn = globalThis.__nn;
  const router = useRouter();
  const [status, setStatus] = useOptimistic(IDLE); // (provided below: a Link inside the server <Link> answers for its own)
  // legacyBehavior: Next clones its one child with href (an `a`, or passHref) and the click handler; the child's own
  // onClick runs first (natively the shim wrapped it in a second `a`: `a > a`, the child's props never reached)
  const child = legacyBehavior ? Children.only(children) : null;
  const handleClick = (e) => {
    if (child && child.props.onClick) child.props.onClick(e);
    if (onClick) onClick(e);
    if (e.isDefaultPrevented()) return;
    e.preventDefault();
    blockJavascriptURL(url); // (as Next's: React's href sanitizing or the router throws for one)
    // a download link downloads (Next's Link leaves it to the browser): the file to the share sheet, as document-lite's
    // <a download> (web/document.js), the URL absolute
    // (`download={false}` / `{null}`: React renders no attribute, the browser navigates)
    if (downloads(rest.download) || (child && downloads(child.props.download))) {
      const name = String((child ? child.props.download : rest.download) ?? "");
      let file = withBasePath(url);
      try { file = new URL(file, globalThis.location && globalThis.location.href).href; } catch {}
      // (no file: download, as a browser on an https page: an app sandbox file to the share sheet; antigravity-security H7)
      if (/^(?:file|vbscript):$/.test(scheme(file))) return console.error(`next-native: <Link download> blocked a ${scheme(file)} URL as a security precaution.`);
      return globalThis.__nnWeb && globalThis.__nnWeb.share && globalThis.__nnWeb.share(JSON.stringify({ file, name: name === "true" ? "" : name }), 0);
    }
    // another origin (or a scheme such as mailto:) leaves the app; an absolute URL of the app's own origin is an
    // in-app navigation, as Next's Link makes one for any local URL (`isLocalURL`)
    if (BLOCKED.test(scheme(url))) return console.error(`next-native: <Link> blocked a ${scheme(url)} URL as a security precaution.`);
    if (rest.target === "_blank" || (/^[a-z][a-z0-9+.-]*:/i.test(url) && !local(url))) return nn.openURL && nn.openURL(url);
    let prevented = false;
    if (onNavigate) onNavigate({ preventDefault() { prevented = true; } });
    if (prevented) return;
    startTransition(() => {
      setStatus(PENDING);
      router[replace ? "replace" : "push"](url, { scroll: scroll !== false, transitionTypes });
    });
  };
  // `prefetch` and `$nnLink` let the native shell prefetch the link when it comes into view, as next/link does; the href
  // with next.config basePath, as next/link renders it (the navigation above takes the route)
  const host = child && typeof child.type !== "string" && !passHref ? { onClick: handleClick }
    : { href: withBasePath(url), onClick: handleClick, ...(child && typeof child.type !== "string" ? {} : { prefetch: prefetch ?? null, $nnLink: true }) };
  return createElement(LinkStatus.Provider, { value: status },
    child ? cloneElement(child, host) : createElement("a", { ...rest, ...host }, children));
}

// given to a web island (web-proxy.js): the `a` it renders there, where a tap on a link to an app path navigates the app
Link.$nnWebHost = ({ href, as, replace, scroll, prefetch, onNavigate, transitionTypes, legacyBehavior, passHref, shallow, locale, ...rest }) =>
  ({ tag: "a", props: { ...rest, href: formatHref(as || href) } });
