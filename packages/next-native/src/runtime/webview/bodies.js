// Request bodies from web islands (SPEC §12). An island page's requests to
// its own origin reach the app's server through the shell: android.webkit's shouldInterceptRequest
// (android/runtime/kotlin/dev/nextnative/web/NNWebIslands.kt), which gets every request without its body, and iOS's
// WKURLSchemeHandler (ios/Runtime/WebIslands/NNWebIslands.swift), which gets no Blob, File or stream body and an empty
// one for FormData with files. So before the page's modules run, fetch(), XMLHttpRequest#send and form POSTs to the
// page's origin hand their body (its bytes, as the browser would send them, and its content type) to the shell over
// the bridge with a key, and the request carries `x-nn-body: <key>` (a form's navigation, which carries no header of
// the page's: `__nnBody=<key>` in its URL while it is submitted, which the shell takes out); the shell sends the
// request to the server with that body. Every other method's request to the page's origin carries a key, an empty body
// too: the shell knows the page's own requests by it where WebKit's Origin does not say (a frame's requests reach the
// server without the user's cookies). Requests elsewhere, and GET/HEAD, are untouched; navigator.sendBeacon to the
// page's origin becomes a keepalive fetch (WebKit sends beacons over HTTP(S) only).
import { cookiesPending } from "./cookies.js";

const g = globalThis;
let post = null;
const queue = [];
const send = (m) => (post ? post(m) : queue.push(m));

/** island.js's bridge, once it exists: bodies stashed before (a module's request at load) go first. */
export function connectBodies(p) {
  post = p;
  for (const m of queue.splice(0)) p(m);
}

// the page's own origin (`nn-web://app`'s origin is opaque: "null" for every such URL, so scheme and host are compared)
const local = (url) => { try { const u = new URL(url, location.href); return u.protocol === location.protocol && u.host === location.host; } catch { return false; } };
// (randomUUID needs a secure context; getRandomValues does not: never Math.random)
const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(""));

function base64(buffer) {
  const bytes = new Uint8Array(buffer);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** The body under `key`; `type`: the Content-Type it goes with (the shell sends this one: a form navigation's own
 *  header names another multipart boundary), null for the request's own. */
function stash(key, buffer, type) {
  send({ type: "body", key, body: base64(buffer), contentType: type || null });
}

/** A body the browser encodes synchronously (XHR's string, URLSearchParams, bytes), with its default content type. */
function syncBody(body) {
  if (typeof body === "string") return { buffer: new TextEncoder().encode(body), type: "text/plain;charset=UTF-8" };
  if (body instanceof URLSearchParams) return { buffer: new TextEncoder().encode(body.toString()), type: "application/x-www-form-urlencoded;charset=UTF-8" };
  if (body instanceof ArrayBuffer) return { buffer: body, type: null };
  if (ArrayBuffer.isView(body)) return { buffer: body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength), type: null };
  return null;
}

// A GET/HEAD to the page's origin right after a `document.cookie = …` native has not answered (cookies.js): on Android
// it carries a key too, whose empty body follows the write on the bridge; the shell sends the request once that came,
// so the server sees the write, as in a browser (Android's page is https://appassets…; iOS takes both in order)
function barrier(method, url) {
  if ((method !== "GET" && method !== "HEAD") || location.protocol !== "https:" || !cookiesPending() || !local(url)) return null;
  const key = newKey();
  stash(key, new ArrayBuffer(0), null);
  return key;
}

// fetch(): the Request's bytes (FormData with its multipart boundary, Blob, streams) and headers
const realFetch = g.fetch;
if (realFetch) {
  g.fetch = function fetch(input, init) {
    let req;
    try { req = new Request(input, init); } catch { return realFetch.apply(this, arguments); }
    const wait = barrier(req.method, req.url);
    if (wait) { const headers = new Headers(req.headers); headers.set("x-nn-body", wait); return realFetch.call(g, new Request(req, { headers })); }
    // (a Request given as `input` has handed its body to `req`: `req` goes on; WebKit has no Request#body to test)
    if (req.method === "GET" || req.method === "HEAD" || !local(req.url)) return realFetch.call(g, req);
    return req.arrayBuffer().then((buffer) => {
      const key = newKey();
      stash(key, buffer, req.headers.get("content-type"));
      const headers = new Headers(req.headers);
      headers.set("x-nn-body", key);
      return realFetch.call(g, req.url, { method: req.method, headers, body: buffer, signal: req.signal, redirect: req.redirect,
        credentials: req.credentials, cache: req.cache, mode: req.mode === "no-cors" ? "same-origin" : req.mode, integrity: req.integrity,
        keepalive: req.keepalive, referrer: req.referrer, referrerPolicy: req.referrerPolicy });
    });
  };
}

// XMLHttpRequest: string/URLSearchParams/bytes at once (synchronous requests too); Blob and FormData once encoded
const X = g.XMLHttpRequest && g.XMLHttpRequest.prototype;
if (X) {
  const open = X.open, xsend = X.send, setHeader = X.setRequestHeader;
  const requests = new WeakMap();
  X.open = function (method, url, async) {
    requests.set(this, { method: String(method).toUpperCase(), url: String(url), async: arguments.length < 3 || !!async, typed: false });
    return open.apply(this, arguments);
  };
  X.setRequestHeader = function (name) {
    const r = requests.get(this);
    if (r && String(name).toLowerCase() === "content-type") r.typed = true;
    return setHeader.apply(this, arguments);
  };
  X.send = function (body) {
    const r = requests.get(this);
    const wait = r && barrier(r.method, r.url);
    if (wait) setHeader.call(this, "x-nn-body", wait);
    if (!r || r.method === "GET" || r.method === "HEAD" || !local(r.url)) return xsend.apply(this, arguments);
    const xhr = this;
    const go = (buffer, type) => {
      const key = newKey();
      stash(key, buffer, r.typed ? null : type); // the page's own Content-Type wins, as the browser sends it
      setHeader.call(xhr, "x-nn-body", key);
      return xsend.call(xhr, buffer);
    };
    const now = body == null ? { buffer: new ArrayBuffer(0), type: null } : syncBody(body);
    if (now) return go(now.buffer, now.type);
    if (!r.async) {
      console.warn("next-native: a synchronous XMLHttpRequest with a Blob or FormData body reaches the server without it on Android");
      return xsend.apply(this, arguments);
    }
    const encoded = new Request(location.href, { method: "POST", body });
    // a body that cannot be read or stashed: sent as the WebView sends it (as a synchronous request is; an unreadable
    // Blob fails there as in Safari), else the request never went out: no load, no error
    const asIs = () => { try { xsend.call(xhr, body); } catch {} };
    encoded.arrayBuffer().then((buffer) => { try { go(buffer, encoded.headers.get("content-type")); } catch { asIs(); } }, asIs);
  };
}

if (g.navigator && navigator.sendBeacon) {
  const beacon = navigator.sendBeacon.bind(navigator);
  navigator.sendBeacon = function sendBeacon(url, data) {
    if (!local(url)) return beacon(url, data);
    g.fetch(url, { method: "POST", body: data == null ? undefined : data, keepalive: true, credentials: "include" }).catch(() => {});
    return true;
  };
}

// <form method="post"> navigations (the submit event after the page's own listeners, form.submit() too), into the page
// or a frame of it: the body as the browser encodes the form (urlencoded, multipart, text/plain), its key in the
// action's URL until the submission has read it
function formBody(form, submitter) {
  const owner = submitter && submitter.hasAttribute("formaction") ? submitter : form;
  const attr = (name, fallback) => (submitter && submitter.hasAttribute("form" + name) ? submitter.getAttribute("form" + name) : form.getAttribute(name)) || fallback;
  const method = String(attr("method", "get")).toUpperCase();
  if (method !== "POST") return;
  const raw = owner.getAttribute(owner === form ? "action" : "formaction");
  const url = new URL(raw || location.href, location.href);
  if (!local(url.href)) return;
  const enctype = String(attr("enctype", "application/x-www-form-urlencoded")).toLowerCase();
  const data = new FormData(form, submitter || undefined);
  const key = newKey();
  url.searchParams.append("__nnBody", key);
  owner.setAttribute(owner === form ? "action" : "formaction", url.href);
  setTimeout(() => (raw === null ? owner.removeAttribute(owner === form ? "action" : "formaction") : owner.setAttribute(owner === form ? "action" : "formaction", raw)), 0);
  if (enctype === "multipart/form-data") {
    const encoded = new Request(location.href, { method: "POST", body: data });
    encoded.arrayBuffer().then((buffer) => stash(key, buffer, encoded.headers.get("content-type")), () => {});
  } else if (enctype === "text/plain") {
    let text = "";
    for (const [name, value] of data) text += `${name}=${typeof value === "string" ? value : value.name}\r\n`;
    stash(key, new TextEncoder().encode(text), "text/plain");
  } else {
    const params = new URLSearchParams();
    for (const [name, value] of data) params.append(name, typeof value === "string" ? value : value.name);
    stash(key, new TextEncoder().encode(params.toString()), "application/x-www-form-urlencoded");
  }
}
if (g.HTMLFormElement) {
  g.addEventListener("submit", (e) => { if (!e.defaultPrevented && e.target instanceof HTMLFormElement) formBody(e.target, e.submitter); });
  const submit = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function () { formBody(this, null); return submit.call(this); };
}
