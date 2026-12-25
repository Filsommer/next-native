// fetch, Headers, Request, Response (Fetch Standard) on URLSession. A native app is not a browser: CORS is not enforced
// and response headers are not filtered (except Set-Cookie: cookies live in the shared native cookie store, which the
// RSC route fetches use too). Relative URLs resolve against `location`, i.e. the app's server origin.
//
// Natives (__nnWeb): fetch(id, method, url, headers[name, value, …], body Uint8Array|null, optionsJSON),
// fetchRead(id, all) asks for the next body bytes (all: everything, once complete), fetchAbort(id).
// Native calls back __nnWebFetchHead(id, status, url, redirected, headers[…]), __nnWebFetchFail(id, message, cause) before a
// head, __nnWebFetchData(id, Uint8Array|null, done, error|null) once per fetchRead, and __nnWebFetchSent(id, sent, total)
// while it sends a body whose options asked for `progress`.
import { AbortController } from "./events.js";
import { bytesOf, decodeUTF8, encodeUTF8 } from "./encoding.js";
import { blobBytes, objectURLs } from "./blob.js";
import { isDisturbed, readAllBytes, ReadableStream } from "./streams.js";
import { URL, URLSearchParams } from "./url.js";

const g = globalThis;
const native = () => g.__nnWeb;

// ---- Headers ----------------------------------------------------------------------------------------------------

const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const immutable = new WeakSet();
// A Request's headers (guard "request"): the forbidden request header names a script cannot set are dropped silently,
// as in a browser; the native HTTP stack sets them (Accept-Encoding: Android's HttpURLConnection decodes gzip only when
// it asked for it itself; Cookie: the shared cookie store).
const requestGuard = new WeakSet();
const FORBIDDEN_REQUEST = new Set(["accept-charset", "accept-encoding", "access-control-request-headers", "access-control-request-method",
  "connection", "content-length", "cookie", "cookie2", "date", "dnt", "expect", "host", "keep-alive", "origin", "referer", "set-cookie", "te",
  "trailer", "transfer-encoding", "upgrade", "via"]);
const forbiddenRequest = (name, value) => FORBIDDEN_REQUEST.has(name) || name.startsWith("proxy-") || name.startsWith("sec-") ||
  (/^x-(http-method|http-method-override|method-override)$/.test(name) && value.split(",").some((m) => FORBIDDEN_METHODS.has(m.trim().toUpperCase())));

function checkName(name) {
  if (!TOKEN.test(name)) throw new TypeError(`Invalid header name: "${name}"`);
  return name.toLowerCase();
}
function checkValue(name, value) {
  value = String(value).replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, "");
  if (/[\0\r\n]/.test(value)) throw new TypeError(`Invalid header value for "${name}"`);
  return value;
}

export class Headers {
  #list = []; // [lowercased name, value], in insertion order

  constructor(init) {
    if (init == null) return;
    if (init instanceof Headers) this.#list = init.#list.map(([k, v]) => [k, v]);
    else if (typeof init[Symbol.iterator] === "function") {
      for (const pair of init) {
        const p = [...pair];
        if (p.length !== 2) throw new TypeError("Headers: each header must be a [name, value] pair");
        this.append(p[0], p[1]);
      }
    } else if (typeof init === "object") for (const k of Object.keys(init)) this.append(k, init[k]);
    else throw new TypeError("Headers: invalid init");
  }
  append(name, value) {
    const k = checkName(String(name));
    value = checkValue(name, value);
    this.#mutable();
    if (requestGuard.has(this) && forbiddenRequest(k, value)) return;
    this.#list.push([k, value]);
  }
  delete(name) {
    const k = checkName(String(name));
    this.#mutable();
    this.#list = this.#list.filter(([n]) => n !== k);
  }
  get(name) {
    const k = checkName(String(name));
    const values = this.#list.filter(([n]) => n === k).map(([, v]) => v);
    return values.length ? values.join(", ") : null;
  }
  getSetCookie() { return this.#list.filter(([n]) => n === "set-cookie").map(([, v]) => v); }
  has(name) { const k = checkName(String(name)); return this.#list.some(([n]) => n === k); }
  set(name, value) {
    const k = checkName(String(name));
    value = checkValue(name, value);
    this.#mutable();
    if (requestGuard.has(this) && forbiddenRequest(k, value)) return;
    const i = this.#list.findIndex(([n]) => n === k);
    if (i < 0) this.#list.push([k, value]);
    else this.#list = [...this.#list.slice(0, i), [k, value], ...this.#list.slice(i + 1).filter(([n]) => n !== k)];
  }
  forEach(cb, thisArg) { for (const [k, v] of this) cb.call(thisArg, v, k, this); }
  *entries() {
    const names = [...new Set(this.#list.map(([n]) => n))].sort();
    for (const n of names) {
      if (n === "set-cookie") for (const v of this.getSetCookie()) yield [n, v];
      else yield [n, this.get(n)];
    }
  }
  *keys() { for (const [k] of this.entries()) yield k; }
  *values() { for (const [, v] of this.entries()) yield v; }
  [Symbol.iterator]() { return this.entries(); }
  get [Symbol.toStringTag]() { return "Headers"; }

  #mutable() { if (immutable.has(this)) throw new TypeError("Headers are immutable"); }
}

// ---- bodies -----------------------------------------------------------------------------------------------------

const BODY = Symbol("body"); // { bytes: Uint8Array } | { stream } | { native: id }, plus used/stream fields
const isBlob = (v) => v != null && typeof v === "object" && /^(Blob|File)$/.test(v[Symbol.toStringTag]);
const isFormData = (v) => v != null && typeof v === "object" && v[Symbol.toStringTag] === "FormData";

/** Body init → [body state, default Content-Type]. */
function extractBody(object) {
  if (typeof object === "string") return [{ bytes: encodeUTF8(object) }, "text/plain;charset=UTF-8"];
  if (object instanceof URLSearchParams) return [{ bytes: encodeUTF8(object.toString()) }, "application/x-www-form-urlencoded;charset=UTF-8"];
  if (object instanceof ArrayBuffer || ArrayBuffer.isView(object)) return [{ bytes: bytesOf(object).slice() }, null];
  if (isBlob(object)) {
    const bytes = blobBytes(object);
    return [bytes ? { bytes } : { stream: ReadableStream.from([object.arrayBuffer().then((b) => new Uint8Array(b))]) }, object.type || null];
  }
  if (isFormData(object)) return multipart(object);
  if (object instanceof ReadableStream) return [{ stream: object }, null];
  return [{ bytes: encodeUTF8(String(object)) }, "text/plain;charset=UTF-8"];
}

function multipart(form) {
  const boundary = "----NextNativeFormBoundary" + Array.from(g.crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
  const quote = (s) => String(s).replace(/\n/g, "%0A").replace(/\r/g, "%0D").replace(/"/g, "%22");
  async function* parts() {
    for (const [name, value] of form) {
      let head = `--${boundary}\r\nContent-Disposition: form-data; name="${quote(name)}"`;
      if (isBlob(value)) {
        // (a type outside the Blob constructor's printable ASCII, CR/LF included, is none: web/blob.js's `type` is writable)
        const type = /^[\x20-\x7e]+$/.test(value.type) ? value.type : "application/octet-stream";
        yield encodeUTF8(`${head}; filename="${quote(value.name ?? "blob")}"\r\nContent-Type: ${type}\r\n\r\n`);
        // not `yield a ?? await b`: Hermes (260318099) rejects an `await` inside a yield operand's binary expression
        // (and the minifier folds a single-use const back into the yield)
        let bytes = blobBytes(value);
        if (bytes == null) bytes = new Uint8Array(await value.arrayBuffer());
        yield bytes;
        yield encodeUTF8("\r\n");
      } else yield encodeUTF8(`${head}\r\n\r\n${String(value).replace(/\r?\n|\r/g, "\r\n")}\r\n`);
    }
    yield encodeUTF8(`--${boundary}--\r\n`);
  }
  return [{ stream: ReadableStream.from(parts()) }, `multipart/form-data; boundary=${boundary}`];
}

const reads = new Map(); // native request id -> callback for the pending fetchRead
// a Response collected with its body unread: native drops the request and its buffered bytes, JS its entry (in-flight
// entries hold their body weakly for this)
const unread = new FinalizationRegistry((id) => { native().fetchAbort(id); done(id); });

function readNative(body, all) {
  if (body.error) return Promise.reject(body.error);
  return new Promise((resolve, reject) => {
    reads.set(body.native, (chunk, done, error) => (error ? reject(error) : resolve({ chunk, done })));
    native().fetchRead(body.native, all);
  });
}

function nativeStream(body) {
  return new ReadableStream({
    pull: (c) => readNative(body, false).then(({ chunk, done }) => {
      if (chunk && chunk.byteLength) c.enqueue(chunk);
      if (done) c.close();
    }),
    cancel: () => native().fetchAbort(body.native),
  }, { highWaterMark: 0 });
}

async function consume(target) {
  const body = target[BODY];
  if (!body) return new Uint8Array(0);
  if (body.used || (body.stream && (body.stream.locked || isDisturbed(body.stream)))) throw new TypeError("Body is unusable: Body has already been read");
  body.used = true;
  if (body.stream) return readAllBytes(body.stream);
  if (body.native !== undefined) return (await readNative(body, true)).chunk ?? new Uint8Array(0);
  return body.bytes.slice(); // clones share the bytes
}

class Body {
  get body() {
    const body = this[BODY];
    if (!body) return null;
    if (!body.stream) {
      if (body.native !== undefined) body.stream = nativeStream(body);
      else {
        const bytes = body.bytes;
        body.stream = new ReadableStream({ start(c) { if (bytes.byteLength) c.enqueue(bytes); c.close(); } });
      }
    }
    return body.stream;
  }
  get bodyUsed() {
    const body = this[BODY];
    return !!body && (body.used || (!!body.stream && isDisturbed(body.stream)));
  }
  async arrayBuffer() { return (await consume(this)).buffer; }
  async bytes() { return consume(this); }
  async text() { return decodeUTF8(await consume(this)); }
  async json() { return JSON.parse(await this.text()); }
  async blob() { return new g.Blob([await consume(this)], { type: this.headers.get("content-type") ?? "" }); }
}

/** Splits a body for clone(): the original keeps one branch, the copy gets the other. */
function cloneBody(source) {
  const body = source[BODY];
  if (!body) return null;
  if (source.bodyUsed) throw new TypeError("Response.clone: Body has already been consumed.");
  if (body.bytes) return { bytes: body.bytes };
  const [a, b] = source.body.tee();
  body.stream = a;
  return { stream: b };
}

function setBody(target, init, headers) {
  const [body, type] = extractBody(init);
  if (type && !headers.has("content-type")) headers.set("content-type", type);
  target[BODY] = body;
}

// ---- Request ----------------------------------------------------------------------------------------------------

const METHODS = new Set(["DELETE", "GET", "HEAD", "OPTIONS", "POST", "PUT"]);
const FORBIDDEN_METHODS = new Set(["CONNECT", "TRACE", "TRACK"]);

function requestHeaders(init) {
  const headers = new Headers();
  requestGuard.add(headers);
  for (const [k, v] of new Headers(init)) headers.append(k, v);
  return headers;
}

export class Request extends Body {
  constructor(input, init = {}) {
    super();
    const from = input instanceof Request ? input : null;
    if (from) this.url = from.url;
    else {
      const url = URL.parse(String(input), g.location?.href);
      if (!url) throw new TypeError(`Failed to parse URL from ${input}`);
      if (url.username || url.password) throw new TypeError(`Request cannot be constructed from a URL that includes credentials: ${input}`);
      this.url = url.href;
    }
    let method = String(init.method ?? from?.method ?? "GET");
    if (!TOKEN.test(method) || FORBIDDEN_METHODS.has(method.toUpperCase())) throw new TypeError(`'${method}' is not a valid HTTP method.`);
    if (METHODS.has(method.toUpperCase())) method = method.toUpperCase();
    this.method = method;
    this.headers = requestHeaders(init.headers ?? from?.headers);
    this.credentials = init.credentials ?? from?.credentials ?? "same-origin";
    this.redirect = init.redirect ?? from?.redirect ?? "follow";
    this.cache = init.cache ?? from?.cache ?? "default";
    this.mode = init.mode ?? from?.mode ?? "cors";
    this.referrer = from?.referrer ?? "about:client";
    this.referrerPolicy = init.referrerPolicy ?? from?.referrerPolicy ?? "";
    this.integrity = init.integrity ?? from?.integrity ?? "";
    this.keepalive = !!(init.keepalive ?? from?.keepalive);
    this.destination = "";
    this.signal = init.signal ?? from?.signal ?? new AbortController().signal;
    if (init.body != null) {
      if (method === "GET" || method === "HEAD") throw new TypeError("Request with GET/HEAD method cannot have body.");
      setBody(this, init.body, this.headers);
    } else if (from?.[BODY]) {
      if (from.bodyUsed) throw new TypeError("Cannot construct a Request with a Request object that has already been used.");
      this[BODY] = from[BODY];
      from[BODY] = { ...from[BODY], used: true };
    } else this[BODY] = null;
  }
  clone() {
    const copy = Object.assign(Object.create(Request.prototype), this, { headers: requestHeaders(this.headers) });
    copy[BODY] = cloneBody(this);
    return copy;
  }
  get [Symbol.toStringTag]() { return "Request"; }
}

// ---- Response ---------------------------------------------------------------------------------------------------

const NULL_BODY = new Set([101, 103, 204, 205, 304]);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
// reason phrases for the common codes (HTTP/2 has none; URLSession does not expose HTTP/1.1's)
const STATUS_TEXT = {
  200: "OK", 201: "Created", 202: "Accepted", 204: "No Content", 206: "Partial Content", 301: "Moved Permanently", 302: "Found",
  303: "See Other", 304: "Not Modified", 307: "Temporary Redirect", 308: "Permanent Redirect", 400: "Bad Request",
  401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 409: "Conflict", 410: "Gone",
  413: "Payload Too Large", 415: "Unsupported Media Type", 422: "Unprocessable Entity", 429: "Too Many Requests",
  500: "Internal Server Error", 501: "Not Implemented", 502: "Bad Gateway", 503: "Service Unavailable", 504: "Gateway Timeout",
};

export class Response extends Body {
  constructor(body = null, init = {}) {
    super();
    const status = init.status ?? 200;
    if (status < 200 || status > 599) throw new RangeError(`Failed to construct 'Response': The status provided (${status}) is outside the range [200, 599].`);
    Object.assign(this, { status, statusText: String(init.statusText ?? ""), headers: new Headers(init.headers), type: "default", url: "", redirected: false });
    this[BODY] = null;
    if (body != null) {
      if (NULL_BODY.has(status)) throw new TypeError("Response with null body status cannot have body");
      setBody(this, body, this.headers);
    }
  }
  get ok() { return this.status >= 200 && this.status <= 299; }
  clone() {
    const copy = Object.create(Response.prototype);
    Object.assign(copy, { status: this.status, statusText: this.statusText, headers: new Headers(this.headers), type: this.type, url: this.url, redirected: this.redirected });
    copy[BODY] = cloneBody(this);
    return copy;
  }
  get [Symbol.toStringTag]() { return "Response"; }

  static json(data, init = {}) {
    const text = JSON.stringify(data);
    if (text === undefined) throw new TypeError("Value is not JSON serializable");
    const headers = new Headers(init.headers);
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    return new Response(text, { ...init, headers });
  }
  static error() {
    const r = Object.create(Response.prototype);
    Object.assign(r, { status: 0, statusText: "", headers: new Headers(), type: "error", url: "", redirected: false });
    r[BODY] = null;
    immutable.add(r.headers);
    return r;
  }
  static redirect(url, status = 302) {
    if (!REDIRECTS.has(status)) throw new RangeError(`Invalid status code ${status}`);
    const location = URL.parse(String(url), g.location?.href);
    if (!location) throw new TypeError(`Failed to parse URL from ${url}`);
    const r = new Response(null, { status, headers: { location: location.href } });
    immutable.add(r.headers);
    return r;
  }
}

// ---- fetch ------------------------------------------------------------------------------------------------------

const inflight = new Map(); // id -> { resolve, reject, request, body (WeakRef), sameOrigin, onAbort, sent }
let nextId = 1;
// XMLHttpRequest's upload progress (xhr.js): `init[SENT](sent, total)` as native sends the request body (at most every
// 50 ms, and at the end: __nnWebFetchSent)
const SENT = Symbol.for("next-native.uploadProgress");

export function fetch(input, init) {
  let request;
  try { request = new Request(input, init); } catch (e) { return Promise.reject(e); }
  if (pages.size) { const answer = pageRequestOf(request); if (answer) return answer; }
  return new Promise((resolve, reject) => {
    const { signal } = request;
    if (signal.aborted) return reject(signal.reason);
    const url = new URL(request.url);
    if (url.protocol === "blob:") return blobURL(request, url, resolve, reject);
    if (!/^(https?|data|file):$/.test(url.protocol)) return reject(new TypeError(`Fetch API cannot load ${url.href}. URL scheme "${url.protocol.slice(0, -1)}" is not supported.`));
    if (url.protocol === "data:") return dataURL(url.href, resolve, reject); // in JS: Android's HttpURLConnection has no data: URLs
    const sameOrigin = url.origin === g.location?.origin;
    if (request.mode === "same-origin" && !sameOrigin) return reject(new TypeError(`Fetch API cannot load ${url.href}: mode is "same-origin"`));
    const id = nextId++;
    const sent = typeof init?.[SENT] === "function" ? init[SENT] : null;
    const entry = { resolve, reject, request, body: null, sameOrigin, onAbort: () => abort(id, signal.reason), sent };
    inflight.set(id, entry);
    signal.addEventListener("abort", entry.onAbort);
    consume(request).then((bytes) => {
      if (!inflight.has(id)) return;
      const headers = [];
      for (const [k, v] of request.headers) if (k !== "origin") headers.push(k, v);
      // as a browser's: the page's origin on every request but GET/HEAD, and on cross-origin ones (CSRF checks such as
      // better-auth's and Next's Server Actions read it; scripts cannot set it)
      const origin = g.location?.origin;
      if (origin && origin !== "null" && (!sameOrigin || !/^(GET|HEAD)$/.test(request.method))) headers.push("origin", origin);
      // `cookies` for the first hop; natives that know `credentials` + `origin` decide again at each redirect (Fetch:
      // "same-origin" sends none once the chain left the page's origin; review-2 cross-origin redirects)
      const cookies = request.credentials === "include" || (request.credentials === "same-origin" && sameOrigin);
      const options = { cookies, credentials: request.credentials, origin: g.location?.origin, redirect: request.redirect, cache: request.cache, ...(sent && request[BODY] && { progress: true }) };
      native().fetch(id, request.method, url.href, headers, request[BODY] ? bytes : null, JSON.stringify(options));
    }).catch((e) => done(id, e)); // the body failed, or the native call threw: rejected (else fetch() waited forever)
  });
}

// ---- the runtime's own requests through the page's fetch -------------------------------------------------------
// In Chrome, Next's router loads route payloads (navigations, prefetches, refreshes) and posts Server Actions with the
// window's fetch (next/dist/client/components/segment-cache/fetch.js, server-action-reducer.js), so a page script that
// replaced window.fetch (DataDome's tags.js: `x-datadome-clientid`; a tracing SDK: `traceparent`) decorates them too.
// Natively the runtime sends them (iOS NNRouteStream / NNPrefetch / NNServerActions; Android the same names). Once a
// script replaced fetch (index.js → `replaced` → __nnWeb.pageFetch(true)), native first calls __nnPageRequest(id,
// method, url, headers[name, value, …]): that request goes through the page's fetch down to this runtime's, which
// does not send it but hands native its final headers (__nnWeb.pageRequest(id, headers[…]); null: send it as it was,
// the page's fetch threw or settled without calling through). Native sends it with them and passes its answer's head
// back (__nnPageResponse(id, status, url, headers[…]); status 0: it failed), which the page's fetch receives as its
// response without the body (native reads that; a wrapper reading it gets ""). The page's fetch never sees a body.
// Native's request is known by its URL's fragment or its header (PAGE_HEADER, never sent): a wrapper that passes on
// another URL or other headers keeps one of them. Native's request is sent once: a later call of the runtime's fetch
// with its mark (a wrapper's retry, a call after native stopped waiting) is never sent from JS but gets the same answer
// head (a failure when native sent it as it was). Native keeps its own URL, method and body (edge-datadome-native-fetch;
// skeptic: such calls went out a second time from JS, a Server Action as a body-less POST).
const PAGE = "#nn-page-request-";
const PAGE_MARK = /#nn-page-request-(\d+)/;
const PAGE_HEADER = "x-nn-page-request";
const PAGES_KEPT = 64; // marked requests remembered for repeats (a wrapper that never settles keeps its entry until then)
const pages = new Map(); // id -> { handed, settle(head), head: Promise<head> } of each request native asked about
let pageReported = false;
/** index.js: a script assigned window.fetch (`value`; this runtime's own again: false). */
export function replaced(value) {
  const wrapped = value !== fetch;
  if (wrapped !== pageReported && typeof native()?.pageFetch === "function") native().pageFetch(wrapped);
  pageReported = wrapped;
}
function pageRequestOf(request) {
  const mark = PAGE_MARK.exec(request.url)?.[1] ?? request.headers.get(PAGE_HEADER);
  if (mark === null || mark === undefined) return null;
  const p = pages.get(Number(mark));
  if (!p) return Promise.reject(new TypeError("Failed to fetch")); // (long gone: still never sent twice)
  if (!p.handed) {
    p.handed = true;
    const headers = [];
    for (const [k, v] of request.headers) if (k !== PAGE_HEADER) headers.push(k, v);
    native().pageRequest(Number(mark), headers); // (iOS may answer before this returns: `head` is already there)
  }
  return p.head.then(pageResponse);
}
function pageResponse({ status, url, headers }) {
  if (!status) throw new TypeError("Failed to fetch");
  const h = new Headers();
  for (let i = 0; i < headers.length; i += 2) if (headers[i].toLowerCase() !== "set-cookie") h.append(headers[i], headers[i + 1]);
  immutable.add(h);
  const response = Object.create(Response.prototype);
  Object.assign(response, { status, statusText: STATUS_TEXT[status] ?? "", headers: h, type: "basic", url, redirected: false });
  response[BODY] = null;
  return response;
}
const pageUnanswered = (id) => {
  const p = pages.get(id);
  if (!p || p.handed) return;
  pages.delete(id);
  p.settle({ status: 0 });
  native().pageRequest(id, null);
};
g.__nnPageRequest = (id, method, url, headers) => {
  let settle;
  const head = new Promise((resolve) => { settle = resolve; });
  pages.set(id, { handed: false, settle, head });
  if (pages.size > PAGES_KEPT) pages.delete(pages.keys().next().value);
  const init = { method, headers: new Headers() };
  for (let i = 0; i < headers.length; i += 2) init.headers.append(headers[i], headers[i + 1]);
  init.headers.set(PAGE_HEADER, String(id));
  // Next's server-action-reducer passes a record to fetch. Middleware often writes
  // init.headers[name] directly, which would add an ignored property on a Headers instance.
  if (method === "POST" && init.headers.has("next-action")) init.headers = Object.fromEntries(init.headers);
  let answer;
  try { answer = g.fetch(url.split("#")[0] + PAGE + id, init); } catch { return pageUnanswered(id); }
  Promise.resolve(answer).then(() => pageUnanswered(id), () => pageUnanswered(id));
};
g.__nnPageResponse = (id, status, url, headers) => { pages.get(id)?.settle({ status, url, headers }); };

/** Fetch's data: URL processor: `data:[type][;base64],data` (the fragment dropped) → a 200 response with that
 *  Content-Type, serialized as a MIME type (text/plain;charset=US-ASCII without a valid one), or a network error. The
 *  URL is ASCII here (the URL parser percent-encodes the rest). */
function dataURL(href, resolve, reject) {
  const hash = href.indexOf("#");
  if (hash >= 0) href = href.slice(0, hash);
  const comma = href.indexOf(",");
  if (comma < 0) return reject(new TypeError("Failed to fetch"));
  let type = href.slice(5, comma).trim();
  let body = href.slice(comma + 1);
  const base64 = /;\s*base64$/i.test(type);
  if (base64) type = type.replace(/;\s*base64$/i, "");
  if (body.includes("%")) body = body.replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  let bytes;
  if (base64) {
    bytes = require("./encoding.js").base64Bytes(body);
    if (!bytes) return reject(new TypeError("Failed to fetch"));
  } else {
    bytes = new Uint8Array(body.length);
    for (let i = 0; i < body.length; i++) bytes[i] = body.charCodeAt(i);
  }
  if (type.startsWith(";")) type = "text/plain" + type;
  const response = new Response(bytes, { status: 200, statusText: "OK", headers: { "content-type": mimeType(type) ?? "text/plain;charset=US-ASCII" } });
  response.url = href;
  resolve(response);
}

/** Fetch's blob: scheme fetch from the object URLs alive (blob.js objectURLs): GET only, a revoked or unknown URL is a
 *  network error (Chrome's TypeError "Failed to fetch"); else 200 with the Blob's bytes, Content-Length and Content-Type
 *  (its type, "" too), or one Range `bytes=a-b` / `a-` / `-n` as a 206 with Content-Range (a bad one: network error). */
function blobURL(request, url, resolve, reject) {
  const blob = request.method === "GET" ? objectURLs.get(url.href.split("#")[0]) : undefined;
  if (!blob) return reject(new TypeError("Failed to fetch"));
  const range = request.headers.get("range"), full = blob.size;
  let start = 0, end = full - 1;
  if (range !== null) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m || (!m[1] && !m[2]) || (m[1] && m[2] && +m[1] > +m[2]) || (m[1] && +m[1] >= full)) return reject(new TypeError("Failed to fetch"));
    if (m[1]) { start = +m[1]; if (m[2] && +m[2] < full) end = +m[2]; } else start = Math.max(0, full - +m[2]);
  }
  blob.slice(start, end + 1).bytes().then((bytes) => {
    if (request.signal.aborted) return reject(request.signal.reason);
    const headers = { "content-length": String(bytes.byteLength), "content-type": blob.type, ...(range !== null && { "content-range": `bytes ${start}-${end}/${full}` }) };
    const response = new Response(bytes, { status: range === null ? 200 : 206, statusText: "OK", headers }); // a 206 too: Chrome 158
    immutable.add(response.headers);
    Object.assign(response, { type: "basic", url: url.href.split("#")[0] });
    resolve(response);
  }, () => reject(new TypeError("Failed to fetch")));
}

/** MIME Sniffing's parse + serialize, short: type / subtype and parameter names lowercased, invalid parameters
 *  dropped; null when the essence is not type/subtype. */
function mimeType(text) {
  const [essence, ...params] = text.split(";");
  const [t, sub, extra] = essence.trim().split("/");
  if (extra !== undefined || !TOKEN.test(t ?? "") || !TOKEN.test(sub ?? "")) return null;
  let out = `${t}/${sub}`.toLowerCase();
  const seen = new Set();
  for (const p of params) {
    const eq = p.indexOf("=");
    if (eq < 0) continue;
    const name = p.slice(0, eq).trim().toLowerCase(), value = p.slice(eq + 1).trimEnd();
    if (!TOKEN.test(name) || seen.has(name) || !value) continue;
    seen.add(name);
    out += `;${name}=${value}`;
  }
  return out;
}

function done(id, error) {
  const entry = inflight.get(id);
  if (!entry) return;
  inflight.delete(id);
  entry.request.signal.removeEventListener("abort", entry.onAbort);
  if (error && !entry.body) entry.reject(error);
}

function abort(id, reason) {
  const entry = inflight.get(id);
  if (!entry) return;
  native().fetchAbort(id);
  const body = entry.body?.deref();
  if (body) body.error = reason;
  const read = reads.get(id);
  reads.delete(id);
  done(id, reason);
  read?.(null, true, reason); // a body being read fails with the abort reason
}

g.__nnWebFetchHead = (id, status, url, redirected, headers) => {
  const entry = inflight.get(id);
  if (!entry) return;
  const h = new Headers();
  // never Set-Cookie (a forbidden response header name); not the x-android-* bookkeeping headers HttpURLConnection adds
  for (let i = 0; i < headers.length; i += 2) {
    const name = headers[i].toLowerCase();
    if (name !== "set-cookie" && !name.startsWith("x-android-")) h.append(headers[i], headers[i + 1]);
  }
  immutable.add(h);
  const response = Object.create(Response.prototype);
  Object.assign(response, { status, statusText: STATUS_TEXT[status] ?? "", headers: h, type: entry.sameOrigin ? "basic" : "cors", url, redirected });
  if (entry.request.method === "HEAD" || NULL_BODY.has(status)) {
    response[BODY] = null;
    native().fetchAbort(id);
    done(id);
  } else {
    const body = { native: id, used: false, stream: null };
    response[BODY] = body;
    entry.body = new WeakRef(body);
    unread.register(body, id, body);
  }
  entry.resolve(response);
  entry.resolve = entry.reject = null; // they hold the promise, which holds the response and its body
};

g.__nnWebFetchSent = (id, sent, total) => inflight.get(id)?.sent?.(sent, total);
g.__nnWebFetchFail = (id, message, cause) => done(id, new TypeError(message, { cause }));

g.__nnWebFetchData = (id, chunk, isDone, error) => {
  const read = reads.get(id);
  reads.delete(id);
  if (isDone || error) {
    const body = inflight.get(id)?.body?.deref();
    if (body) unread.unregister(body);
    done(id);
  }
  // a body that fails part way (the connection dropped or reset) is Chrome's TypeError "network error" (Fetch: a network
  // error terminates the body's stream), the native reason its cause: the AI SDK's useChat (and other code) tells a
  // network disconnect from other errors by that message (ai-sdk-chat-video; Android's message was "java.io.EOFException")
  read?.(chunk, isDone, error ? new TypeError("network error", { cause: error }) : null);
};

// A response's headers can be inspected before anyone reads the lazy global Headers.
// Keep the Fetch API's observable names at module evaluation, including minified builds.
for (const [ctor, name] of [[Headers, "Headers"], [Request, "Request"], [Response, "Response"], [fetch, "fetch"]]) {
  if (ctor.name !== name) Object.defineProperty(ctor, "name", { value: name, configurable: true });
}
