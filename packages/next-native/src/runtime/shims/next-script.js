// next/script natively: Next 16.4's client script loader (next/dist/client/script.js, the app router's), with the
// browser's part (a `<script>` appended to <body>) done in the islands' JS context. A client component's `<Script>`
// imports this (islands.ts alias); a server component's afterInteractive / lazyOnload `<Script>` is an island of it
// (FlightTreeBuilder nextScript: its inline code as `children` text). As Next runs it in Chrome:
// - `afterInteractive` (the default) loads in the mount effect, `lazyOnload` once the window loaded (natively: the
//   task after the first screen's mount and the script loads it started) at idle; `worker` never runs (it needs Partytown); `beforeInteractive` rendered by a client
//   component loads at mount (a server component's runs before the first island: islands.js beforeInteractive).
// - de-duplication: `LoadCache` by `id || src` (a later mount neither loads nor calls onLoad; onReady runs again),
//   `ScriptCache` by src (another id of a loading or loaded src waits for it: onLoad without an event, even after a
//   failed load, whose onError ran: Next's caught promise).
// - inline code (`dangerouslySetInnerHTML.__html`, children text): onReady first, then the code runs (no load event);
//   a src: fetched from the app's server or its URL, `integrity` checked, run, then onLoad(event) with `this` the
//   element, then onReady; an HTTP / network failure or an integrity mismatch calls onError(event). A src that throws
//   while it runs still loaded (Chrome fires `load`; the error is logged). A type the browser does not run as a classic
//   script (text/plain, application/ld+json) or `noModule`: not run, and a src then fires nothing; `type="module"`: not
//   run natively (a warning; a src calls onError).
// - scripts run as classic scripts in the global scope (indirect eval: var / function declarations are globals) with
//   `document` bound to the islands' document-lite (web/document.js: cookie, title, head queries, visibilityState,
//   documentElement's classes and attributes) and `document.currentScript` the element while it runs (plausible reads
//   its data-domain there). The islands' global has no `document` (library DOM checks keep their no-DOM paths), so the
//   code's own `document` identifiers name it instead; what document-lite lacks (createElement other than "a",
//   appendChild into the head, layout) throws, logged once per script.
// - attributes as Next's setAttributesFromProps sets them; `stylesheets` are not loaded (a warning).
import { useEffect, useRef } from "react";

const g = globalThis;
const ScriptCache = new Map();
const LoadCache = new Set();
const pending = new Set(); // the src loads in flight (the window's load waits for them: loadLazyScript)

export const JS_TYPES = /^(?:|(?:text|application)\/(?:x-)?(?:java|ecma)script|text\/javascript1\.[0-5]|text\/(?:jscript|livescript))$/;
const b64 = (buf) => btoa(String.fromCharCode.apply(null, new Uint8Array(buf)));
/** Subresource Integrity: the strongest listed sha256/384/512 digests; none listed (or none known) passes. */
export function integrityOk(meta, buf) {
  const want = {};
  for (const token of String(meta).trim().split(/\s+/)) {
    const m = /^sha(256|384|512)-([A-Za-z0-9+/_-]+={0,2})(?:\?.*)?$/i.exec(token);
    if (m) (want[m[1]] = want[m[1]] || []).push(m[2].replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, ""));
  }
  const bits = ["512", "384", "256"].find((b) => want[b]);
  if (!bits) return true;
  return g.crypto.subtle.digest("SHA-" + bits, buf).then((d) => want[bits].includes(b64(d).replace(/=+$/, "")));
}

/** A src's code: fetched (an HTTP error or a network failure rejects), its integrity checked. As a browser on the app's
 *  page refuses them: no file: script, no http: one from an https app (mixed content: the code gets the native bridge,
 *  so a network attacker must not supply it), the URL a redirect ended at too (antigravity-security H5). Another
 *  origin's https src loads, as Next's Script loads it. */
export function fetchScript(src, integrity) {
  let bytes;
  const blocked = (url) => {
    let protocol = "";
    try { protocol = new g.URL(url, g.location?.href).protocol; } catch {} // (fetch rejects a URL that does not parse)
    return protocol === "file:" || (protocol === "http:" && g.location?.protocol === "https:") ? new Error(`blocked a ${protocol} script (${url})`) : null;
  };
  const refused = blocked(src);
  if (refused) return Promise.reject(refused);
  return g.fetch(src)
    .then((r) => { const e = r.url && blocked(r.url); if (e) throw e; if (!r.ok) throw new Error("HTTP " + r.status); return r.arrayBuffer(); })
    .then((buf) => { bytes = buf; return integrity === undefined || integrity === null || integrityOk(integrity, buf); })
    .then((ok) => { if (!ok) throw new Error("integrity mismatch (" + integrity + ")"); return new TextDecoder().decode(bytes); });
}

function startsStrict(code) {
  const trivia = /\s+|\/\/[^\n\r]*|\/\*[\s\S]*?\*\//y;
  let start = 0;
  while (trivia.test(code)) start = trivia.lastIndex;
  return /^(?:"use strict"|'use strict')(?:[ \t]*[;\r\n]|\s*$)/.test(code.slice(start));
}

/** A simple catch parameter, unlike a block const, may be redeclared with var
 *  in a classic script. Callbacks retain it while the script's other non-strict
 *  var and function declarations still land in the global variable environment. */
export function evaluate(code, el, what) {
  const doc = g.__nnDocument;
  const outer = doc.currentScript;
  const hadDocument = Object.hasOwn(g, "document");
  doc.currentScript = el || null;
  try {
    // Hermes evaluates even a nested direct eval globally, outside the catch binding.
    // Both Hermes wrappers give the source its own block for let/const document.
    // The newline ends a trailing // comment.
    if (g.HermesInternal && startsStrict(code)) {
      // Only a function keeps strict vars private on Hermes. Its directive
      // must precede the inner block, where the script's own directive is inert.
      (0, eval)('(function(document) { "use strict"; {\n' + code + "\n} }).call(globalThis, __nnDocument)");
    } else if (g.HermesInternal) {
      (0, eval)("try { throw __nnDocument } catch (document) { {\n" + code + "\n} }");
    } else {
      (0, eval)("try { throw __nnDocument } catch (document) { eval(" + JSON.stringify(code) + "); }");
    }
    return true;
  } catch (e) { console.warn(what + " threw:", e); } finally {
    doc.currentScript = outer;
    // Eval can also create an empty global var slot. Keep later DOM probes clean.
    const slot = !hadDocument && Object.getOwnPropertyDescriptor(g, "document");
    if (slot && "value" in slot && slot.value === undefined) Reflect.deleteProperty(g, "document");
  }
}

/** How the browser treats a script element of these attributes: "classic" runs, "module" (not natively), else not run. */
export function scriptKind(attrs) {
  const type = (attrs.type || "").trim().toLowerCase();
  if (type === "module") return "module";
  return JS_TYPES.test(type) && !("nomodule" in attrs) ? "classic" : "none";
}

const NAMES = { acceptCharset: "accept-charset", className: "class", htmlFor: "for", httpEquiv: "http-equiv", noModule: "nomodule" };
const IGNORED = new Set(["onLoad", "onReady", "dangerouslySetInnerHTML", "children", "onError", "strategy", "stylesheets"]);
const BOOLEAN = new Set(["async", "defer", "nomodule"]);
/** The element Next appends, as the islands' document has its inert ones (web/document.js). */
function element(props, strategy, text) {
  const attrs = {};
  for (const [p, value] of Object.entries(props)) {
    if (IGNORED.has(p) || value === undefined) continue;
    const attr = NAMES[p] || p.toLowerCase();
    if (BOOLEAN.has(attr) ? !value || value === "false" : value === false) continue;
    attrs[attr] = BOOLEAN.has(attr) ? "" : String(value);
  }
  attrs["data-nscript"] = strategy;
  return scriptElement(attrs, text);
}
/** A `<script>` element object as the islands' document has its inert ones (web/document.js: getAttribute, src…). */
export const scriptElement = (attrs, text) => g.__nnDocument.$nnScript(attrs, text);

function fire(el, type) {
  const e = new g.Event(type);
  Object.defineProperties(e, { target: { value: el }, currentTarget: { value: el }, srcElement: { value: el } });
  return e;
}

function loadScript(props) {
  const { src, id, onLoad = () => {}, onReady = null, dangerouslySetInnerHTML, children = "", strategy = "afterInteractive", onError, stylesheets } = props;
  const cacheKey = id || src;
  if (cacheKey && LoadCache.has(cacheKey)) return;
  if (ScriptCache.has(src)) {
    LoadCache.add(cacheKey);
    ScriptCache.get(src).then(onLoad, onError);
    return;
  }
  const afterLoad = () => {
    if (onReady) onReady();
    LoadCache.add(cacheKey);
  };
  let loaded, failed;
  const loadPromise = new Promise((resolve, reject) => {
    loaded = (el) => {
      resolve();
      if (onLoad) onLoad.call(el, fire(el, "load"));
      afterLoad();
    };
    failed = (el) => reject(fire(el, "error"));
  }).catch((e) => {
    if (onError) onError(e);
  });
  let text = null;
  if (dangerouslySetInnerHTML) {
    text = dangerouslySetInnerHTML.__html || "";
    afterLoad();
  } else if (children) {
    text = typeof children === "string" ? children : Array.isArray(children) ? children.join("") : "";
    afterLoad();
  } else if (src) {
    ScriptCache.set(src, loadPromise);
  }
  const el = element(props, strategy, text || "");
  const what = "next-native: next/script " + (id || src || "inline") + " (" + strategy + ")";
  if (stylesheets) console.warn(what + ": its stylesheets are not loaded natively");
  const kind = scriptKind(el.attrs);
  if (kind === "module") console.warn(what + ": module scripts do not run natively");
  if (text !== null) {
    if (kind === "classic") evaluate(text, el, what);
  } else if (src) {
    if (kind === "module") return failed(el);
    if (kind !== "classic") return;
    const loading = fetchScript(el.src || src, props.integrity).then(
      (code) => { evaluate(code, el, what); loaded(el); },
      (e) => { console.warn(what + " did not load:", e); failed(el); });
    pending.add(loading);
    loading.finally(() => pending.delete(loading));
  }
}

const idle = (cb) => (g.requestIdleCallback ? g.requestIdleCallback(cb) : setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 50 }), 1));
// the window's load event: natively once the first screen mounted (a task after its effects) and the scripts its
// islands started loading settled, as a document's load waits for its pending scripts; later (readyState "complete")
// at once
let windowLoad = null;
const quiet = () => new Promise((resolve) => setTimeout(resolve, 0)).then(() => (pending.size ? Promise.all(pending).then(quiet) : undefined));
function loadLazyScript(props) {
  windowLoad ??= quiet();
  windowLoad.then(() => idle(() => loadScript(props)));
}

export function handleClientScriptLoad(props) {
  if ((props.strategy || "afterInteractive") === "lazyOnload") loadLazyScript(props);
  else loadScript(props);
}

export function initScriptLoader(scriptLoaderItems) {
  scriptLoaderItems.forEach(handleClientScriptLoad);
}

export default function Script(props) {
  const { id, src = "", onReady = null, strategy = "afterInteractive" } = props;
  const hasOnReadyEffectCalled = useRef(false);
  useEffect(() => {
    const cacheKey = id || src;
    if (!hasOnReadyEffectCalled.current) {
      if (onReady && cacheKey && LoadCache.has(cacheKey)) onReady();
      hasOnReadyEffectCalled.current = true;
    }
  }, [onReady, id, src]);
  const hasLoadScriptEffectCalled = useRef(false);
  useEffect(() => {
    if (!hasLoadScriptEffectCalled.current) {
      if (strategy === "afterInteractive" || strategy === "beforeInteractive") loadScript(props);
      else if (strategy === "lazyOnload") loadLazyScript(props);
      hasLoadScriptEffectCalled.current = true;
    }
  }, [props, strategy]);
  return null;
}
Object.defineProperty(Script, "__nextScript", { value: true });
