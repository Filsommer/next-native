// next/link in web islands (web-islands.ts aliases it): the `a` Next's Link renders, without Next's router (the page
// has none): a tap on a link to another path of the app navigates the app on the native router, as a native island's
// link does; the user's onClick and preventDefault() still decide first. Like Next's Link in production, a link to an
// app path prefetches its route once it enters the page's viewport (`prefetch={false}`: never; `true`: the full page,
// otherwise the App Shell), through the native prefetcher a native island's link uses (glimm-island-profile: island
// links never prefetched, each tap waited for the server).
import { createElement } from "react";
import { useRouter } from "./next-navigation.js";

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

const status = { pending: false };
export function useLinkStatus() { return status; }

// the page's own URLs: scheme and host compared (`nn-web://app`'s origin is opaque, "null" as mailto:, tel:, javascript:
// and data: URLs' are, as bodies.js compares)
const parse = (href) => { try { return new URL(href, location.href); } catch { return null; } };
function local(href) {
  const u = parse(href);
  return !!u && u.protocol === location.protocol && u.host === location.host;
}

// As Next's Link (client/app-dir/link.js linkClicked): a plain click on a link to another path of the app runs
// `onNavigate` (preventDefault() keeps the page) and navigates with the native router, so `replace`, `scroll={false}`
// and `transitionTypes` hold; a modified click, `target`, `download` and another origin stay the browser's (the shell's
// navigation policies).
export default function Link({ href, as, replace, scroll, prefetch, onNavigate, transitionTypes, legacyBehavior, passHref, shallow, locale, onClick, ref, ...rest }) {
  const url = formatHref(as || href);
  const router = useRouter();
  // a callback ref (React 19: its cleanup runs when the `a` goes): no hooks, so Link stays a plain function
  const setRef = (el) => {
    let stop;
    if (prefetch !== false && local(url)) {
      // Next 16.5's per-link kinds: "prefetch" is true, "navigation" its own (the native side: NNLinkPrefetch(kind:)),
      // "shell" / "auto" the App Shell
      // (`$nnLink`: a link's, which the app can turn off: next-native.config.json `prefetch.links`)
      const go = () => router.prefetch(url, { kind: prefetch === true ? "full" : prefetch === "prefetch" || prefetch === "navigation" ? prefetch : "auto", $nnLink: true });
      const Seen = globalThis.IntersectionObserver;
      if (typeof Seen !== "function") go();
      else {
        const seen = new Seen((entries) => { if (entries.some((x) => x.isIntersecting)) { seen.disconnect(); go(); } });
        seen.observe(el);
        stop = () => seen.disconnect();
      }
    }
    const theirs = typeof ref === "function" ? ref(el) : (ref && (ref.current = el), undefined);
    return () => {
      if (stop) stop();
      if (typeof theirs === "function") theirs();
      else if (typeof ref === "function") ref(null);
      else if (ref) ref.current = null;
    };
  };
  const handleClick = (e) => {
    if (onClick) onClick(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    // (as a browser: Chrome blocks a top-level data: navigation, React's href of a javascript: URL throws)
    if (/^(?:javascript|data):$/.test(parse(url)?.protocol)) return e.preventDefault();
    if ((rest.target && rest.target !== "_self") || (rest.download != null && rest.download !== false) || !local(url)) return;
    let prevented = false;
    if (onNavigate) onNavigate({ preventDefault() { prevented = true; } });
    e.preventDefault();
    if (prevented) return;
    router[replace ? "replace" : "push"](url, { scroll: scroll !== false, transitionTypes });
  };
  return createElement("a", { ...rest, ref: setRef, href: url, onClick: handleClick });
}
