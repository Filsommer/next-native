// XMLHttpRequest (XHR Standard) over this runtime's fetch (fetch.js: URLSession / HttpURLConnection natively): what
// socket.io-client's default long-polling transport, papaparse's remote files, upload forms with progress bars and older
// SDKs call. Asynchronous only (a synchronous open() throws InvalidAccessError: native cannot block the JS thread on the
// network). Events in Chrome 157's order: readystatechange 1 at open; loadstart (and the upload's loadstart) at send;
// headers → readystatechange 2; each body chunk → readystatechange 3 + progress (at most every 50 ms); the end →
// readystatechange 4, load, loadend; the upload's progress as native sends the body (at most every 50 ms: fetch.js'
// upload hook), its last progress, load and loadend once all of it is sent (at the latest at the headers); errors →
// readystatechange 4, error | abort | timeout, loadend.
// responseType "", "text", "json", "arraybuffer", "blob" ("document": null, no DOM).
import { DOMException, EventTarget, defineEventHandlers, hasListeners } from "./events.js";
import { ProgressEvent } from "./file-reader.js";

const g = globalThis;
const UNSENT = 0, OPENED = 1, HEADERS_RECEIVED = 2, LOADING = 3, DONE = 4;
const STATES = { UNSENT, OPENED, HEADERS_RECEIVED, LOADING, DONE };
const HANDLERS = ["loadstart", "progress", "abort", "error", "load", "timeout", "loadend"];
const FORBIDDEN_RESPONSE = new Set(["set-cookie", "set-cookie2"]);
const S = Symbol("xhr");

export class XMLHttpRequestEventTarget extends EventTarget {
  get [Symbol.toStringTag]() { return "XMLHttpRequestEventTarget"; }
}
defineEventHandlers(XMLHttpRequestEventTarget.prototype, HANDLERS);
export class XMLHttpRequestUpload extends XMLHttpRequestEventTarget {
  get [Symbol.toStringTag]() { return "XMLHttpRequestUpload"; }
}

const fire = (target, type, loaded = 0, total = 0, computable = false) =>
  target.dispatchEvent(new ProgressEvent(type, { lengthComputable: computable, loaded, total }));

export class XMLHttpRequest extends XMLHttpRequestEventTarget {
  constructor() {
    super();
    this[S] = { state: UNSENT, method: "GET", url: "", headers: [], sent: false, run: 0, response: null, bytes: null, text: "",
      responseType: "", mime: null, timeout: 0, credentials: false, upload: new XMLHttpRequestUpload(), status: 0, statusText: "", url2: "" };
  }
  get readyState() { return this[S].state; }
  get upload() { return this[S].upload; }
  get status() { return this[S].status; }
  get statusText() { return this[S].statusText; }
  get responseURL() { return this[S].url2; }
  get timeout() { return this[S].timeout; }
  set timeout(v) { this[S].timeout = Math.max(0, Number(v) || 0); }
  get withCredentials() { return this[S].credentials; }
  set withCredentials(v) {
    if (this[S].sent || this[S].state > OPENED) throw new DOMException("Failed to set the 'withCredentials' property on 'XMLHttpRequest': The value may only be set if the object's state is UNSENT or OPENED.", "InvalidStateError");
    this[S].credentials = !!v;
  }
  get responseType() { return this[S].responseType; }
  set responseType(v) {
    if (this[S].state >= LOADING) throw new DOMException("Failed to set the 'responseType' property on 'XMLHttpRequest': The response type cannot be set if the object's state is LOADING or DONE.", "InvalidStateError");
    if (["", "text", "json", "arraybuffer", "blob", "document"].includes(String(v))) this[S].responseType = String(v);
  }
  overrideMimeType(mime) {
    if (this[S].state >= LOADING) throw new DOMException("Failed to execute 'overrideMimeType' on 'XMLHttpRequest': MimeType cannot be overridden when the state is LOADING or DONE.", "InvalidStateError");
    this[S].mime = String(mime);
  }

  open(method, url, async = true) {
    if (arguments.length < 2) throw new TypeError(`Failed to execute 'open' on 'XMLHttpRequest': 2 arguments required, but only ${arguments.length} present.`);
    if (async === false) throw new DOMException("Synchronous XMLHttpRequest is not supported in native client components (use async, or fetch).", "InvalidAccessError");
    const s = this[S];
    const parsed = URL.parse(String(url), g.location?.href);
    if (!parsed) throw new DOMException(`Failed to execute 'open' on 'XMLHttpRequest': Invalid URL`, "SyntaxError");
    s.run++; // a request in flight is forgotten (its events stop)
    s.controller?.abort();
    const m = String(method);
    Object.assign(s, { method: /^(delete|get|head|options|post|put|patch)$/i.test(m) ? m.toUpperCase() : m, url: parsed.href, headers: [], sent: false,
      response: null, bytes: null, text: "", status: 0, statusText: "", url2: "", controller: null, headerList: null });
    this.#state(OPENED);
  }
  setRequestHeader(name, value) {
    const s = this[S];
    if (s.state !== OPENED || s.sent) throw new DOMException("Failed to execute 'setRequestHeader' on 'XMLHttpRequest': The object's state must be OPENED.", "InvalidStateError");
    const n = String(name), v = String(value).trim(), at = s.headers.find((h) => h[0].toLowerCase() === n.toLowerCase());
    if (at) at[1] += ", " + v; else s.headers.push([n, v]);
  }
  getResponseHeader(name) {
    const s = this[S];
    if (!s.headerList || FORBIDDEN_RESPONSE.has(String(name).toLowerCase())) return null;
    return s.headerList.get(String(name));
  }
  getAllResponseHeaders() {
    const s = this[S];
    if (!s.headerList) return "";
    return [...s.headerList].filter(([k]) => !FORBIDDEN_RESPONSE.has(k)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}: ${v}\r\n`).join("");
  }
  get responseText() {
    const s = this[S];
    if (s.responseType !== "" && s.responseType !== "text") throw new DOMException(`Failed to read the 'responseText' property from 'XMLHttpRequest': The value is only accessible if the object's 'responseType' is '' or 'text' (was '${s.responseType}').`, "InvalidStateError");
    return s.state === LOADING || s.state === DONE ? s.text : "";
  }
  get response() {
    const s = this[S];
    if (s.responseType === "" || s.responseType === "text") return this.responseText;
    if (s.state !== DONE || s.status === 0) return null;
    if (s.response === null && s.bytes) {
      const t = s.responseType;
      if (t === "json") { try { s.response = JSON.parse(s.text); } catch { s.response = null; } }
      else if (t === "arraybuffer") s.response = s.bytes.buffer.slice(s.bytes.byteOffset, s.bytes.byteOffset + s.bytes.byteLength);
      // the MIME type's essence, as Chrome ("text/plain" for "text/plain; charset=utf-8")
      else if (t === "blob") s.response = new g.Blob([s.bytes], { type: (s.mime ?? s.headerList.get("content-type") ?? "").split(";")[0].trim().toLowerCase() });
    }
    return s.response;
  }

  send(body = null) {
    const s = this[S];
    if (s.state !== OPENED || s.sent) throw new DOMException("Failed to execute 'send' on 'XMLHttpRequest': The object's state must be OPENED.", "InvalidStateError");
    if (s.method === "GET" || s.method === "HEAD") body = null;
    s.sent = true;
    s.timedOut = s.aborted = false;
    const run = s.run;
    const live = () => s.run === run;
    const controller = (s.controller = new AbortController());
    const headers = new g.Headers(s.headers);
    // a string body is text/plain;charset=UTF-8 unless the request set a type (fetch: "text/plain;charset=UTF-8" too)
    const total = body == null ? 0 : typeof body === "string" ? new TextEncoder().encode(body).length : body.byteLength ?? body.size ?? 0;
    // the upload's events fire only for a request with upload listeners (the spec's "upload listener flag")
    const upload = body != null && HANDLERS.some((t) => hasListeners(s.upload, t));
    fire(this, "loadstart");
    if (upload) fire(s.upload, "loadstart", 0, total, true);
    let timer = null, uploaded = !upload;
    if (s.timeout > 0) timer = setTimeout(() => { if (live()) { s.timedOut = true; controller.abort(); } }, s.timeout);
    const fail = (kind) => {
      if (!live()) return;
      clearTimeout(timer);
      Object.assign(s, { status: 0, statusText: "", headerList: null, response: null, bytes: null, text: "" });
      s.run++;
      this.#state(DONE);
      if (!uploaded) { uploaded = true; fire(s.upload, kind); fire(s.upload, "loadend"); }
      fire(this, kind);
      fire(this, "loadend");
    };
    s.fail = fail;
    const sent = (n) => {
      if (uploaded || !live()) return;
      if (n < total) return fire(s.upload, "progress", n, total, true);
      uploaded = true;
      for (const t of ["progress", "load", "loadend"]) fire(s.upload, t, total, total, true);
    };
    // this runtime's fetch, not the window's: a page script that replaced window.fetch does not see XHRs, as in Chrome
    // (edge-datadome-native-fetch: DataDome hooks XHR on its own)
    require("./fetch.js").fetch(s.url, { method: s.method, headers, body, signal: controller.signal, credentials: s.credentials ? "include" : "same-origin", redirect: "follow",
      ...(upload && { [Symbol.for("next-native.uploadProgress")]: sent }) })
      .then(async (res) => {
        if (!live()) return;
        Object.assign(s, { status: res.status, statusText: res.statusText, headerList: res.headers, url2: res.url || s.url });
        sent(total);
        this.#state(HEADERS_RECEIVED);
        const length = Number(res.headers.get("content-length")) || 0;
        const chunks = [];
        let loaded = 0, last = 0;
        const decoder = new TextDecoder();
        const textual = s.responseType === "" || s.responseType === "text" || s.responseType === "json";
        if (res.body) {
          const reader = res.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (!live()) { reader.cancel().catch(() => {}); return; }
            if (done) break;
            chunks.push(value);
            loaded += value.byteLength;
            if (textual) s.text += decoder.decode(value, { stream: true });
            this.#state(LOADING, true);
            const now = performance.now();
            if (now - last >= 50) { last = now; fire(this, "progress", loaded, length, length > 0); }
          }
        }
        if (textual) s.text += decoder.decode();
        clearTimeout(timer);
        const bytes = new Uint8Array(loaded);
        let at = 0;
        for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
        s.bytes = bytes;
        s.run++;
        fire(this, "progress", loaded, length, length > 0);
        this.#state(DONE);
        fire(this, "load", loaded, length, length > 0);
        fire(this, "loadend", loaded, length, length > 0);
      })
      .catch(() => fail(s.timedOut ? "timeout" : s.aborted ? "abort" : "error"));
  }
  abort() {
    const s = this[S];
    if ((s.state === OPENED && s.sent) || s.state === HEADERS_RECEIVED || s.state === LOADING) {
      s.aborted = true;
      s.controller?.abort();
      s.fail?.("abort");
    }
    if (s.state === DONE) { s.state = UNSENT; s.status = 0; s.statusText = ""; }
    s.aborted = false;
  }
  #state(state, always = false) {
    const s = this[S];
    if (s.state === state && !always) return;
    s.state = state;
    this.dispatchEvent(new g.Event("readystatechange"));
  }
  get [Symbol.toStringTag]() { return "XMLHttpRequest"; }
}
defineEventHandlers(XMLHttpRequest.prototype, ["readystatechange"]);
Object.assign(XMLHttpRequest, STATES);
Object.assign(XMLHttpRequest.prototype, STATES);
