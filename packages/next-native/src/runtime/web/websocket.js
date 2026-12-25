// WebSocket and CloseEvent (WHATWG WebSockets Standard) over one native socket per object: iOS URLSessionWebSocketTask
// (ios/Runtime/JS/Web/NNWebSockets.swift), Android a framework-only RFC 6455 client (js/NNWebSocket.kt). The handshake
// carries the app's cookies for the URL (the jar fetch uses) and the page's origin, as Chrome's does. Sockets belong
// to the JS runtime: kept across in-app navigations, closed by native when the runtime goes (dev reload, relaunch).
//
// Natives (__nnWeb): wsOpen(id, url, protocols "a, b", origin), wsSend(id, string | Uint8Array), wsClose(id, code, reason)
// (code -1: abort, no event; -2: a close frame without a status code). Native calls back __nnWebSocket(id, kind, a, b, c):
// "open" (protocol, extensions), "text" (string), "binary" (bytes), "sent" (bytes now written: bufferedAmount),
// "close" (code, reason, wasClean | "error": the connection failed, an error event first).
import { DOMException, Event, EventTarget, defineEventHandlers, platformEvent } from "./events.js";
import { messageEvent } from "./message-channel.js";
import { blobBytes } from "./blob.js";
import { bytesOf, encodeUTF8 } from "./encoding.js";
import { URL } from "./url.js";

const g = globalThis;
const native = () => g.__nnWeb;
const CONNECTING = 0, OPEN = 1, CLOSING = 2, CLOSED = 3;
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const sockets = new Map(); // id -> WebSocket
let nextId = 1;

/** USVString: lone surrogates become U+FFFD (Hermes has no toWellFormed). */
function usv(s) {
  if (!/[\uD800-\uDFFF]/.test(s)) return s;
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) out += s[i] + s[++i];
    else out += c >= 0xd800 && c <= 0xdfff ? "\uFFFD" : s[i];
  }
  return out;
}
const isBlob = (v) => v != null && typeof v === "object" && /^(Blob|File)$/.test(v[Symbol.toStringTag]);

export class CloseEvent extends Event {
  #wasClean; #code; #reason;
  constructor(type, init = {}) {
    super(type, init);
    this.#wasClean = !!init.wasClean;
    this.#code = (Number(init.code) || 0) & 0xffff;
    this.#reason = String(init.reason ?? "");
  }
  get wasClean() { return this.#wasClean; }
  get code() { return this.#code; }
  get reason() { return this.#reason; }
  get [Symbol.toStringTag]() { return "CloseEvent"; }
}

export class WebSocket extends EventTarget {
  #id;
  #url;
  #origin;
  #readyState = CONNECTING;
  #protocol = "";
  #extensions = "";
  #binaryType = "blob";
  #buffered = 0;
  #pending = null; // sends waiting behind a Blob's bytes, in order

  constructor(url, protocols) {
    super();
    if (arguments.length === 0) throw new TypeError("Failed to construct 'WebSocket': 1 argument required, but only 0 present.");
    let parsed = URL.parse(String(url), g.location?.href);
    if (!parsed) throw new DOMException(`Failed to construct 'WebSocket': The URL '${url}' is invalid.`, "SyntaxError");
    if (parsed.protocol === "http:" || parsed.protocol === "https:") parsed = new URL("ws" + parsed.href.slice(4));
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
      throw new DOMException(`Failed to construct 'WebSocket': The URL's scheme must be either 'http', 'https', 'ws', or 'wss'. '${parsed.protocol.slice(0, -1)}' is not allowed.`, "SyntaxError");
    }
    if (parsed.href.includes("#")) {
      throw new DOMException("Failed to construct 'WebSocket': The URL contains a fragment identifier ('" + parsed.hash + "'). Fragment identifiers are not allowed in WebSocket URLs.", "SyntaxError");
    }
    const list = protocols === undefined ? [] : typeof protocols === "string" || typeof protocols?.[Symbol.iterator] !== "function" ? [String(protocols)] : [...protocols].map(String);
    for (let i = 0; i < list.length; i++) {
      if (!TOKEN.test(list[i])) throw new DOMException(`Failed to construct 'WebSocket': The subprotocol '${list[i]}' is invalid.`, "SyntaxError");
      if (list.indexOf(list[i]) < i) throw new DOMException(`Failed to construct 'WebSocket': The subprotocol '${list[i]}' is duplicated.`, "SyntaxError");
    }
    this.#url = parsed.href;
    this.#origin = parsed.origin;
    this.#id = nextId++;
    sockets.set(this.#id, this);
    const n = native();
    if (typeof n.wsOpen !== "function") { // a native shell older than this file (an OTA bundle on an old binary)
      setTimeout(() => this.#closed(1006, "", false, true), 0);
      return;
    }
    n.wsOpen(this.#id, this.#url, list.join(", "), g.location?.origin ?? "");
  }

  get url() { return this.#url; }
  get readyState() { return this.#readyState; }
  get bufferedAmount() { return this.#buffered; }
  get protocol() { return this.#protocol; }
  get extensions() { return this.#extensions; }
  get binaryType() { return this.#binaryType; }
  set binaryType(value) { if (value === "blob" || value === "arraybuffer") this.#binaryType = value; }

  send(data) {
    if (arguments.length === 0) throw new TypeError("Failed to execute 'send' on 'WebSocket': 1 argument required, but only 0 present.");
    if (this.#readyState === CONNECTING) throw new DOMException("Failed to execute 'send' on 'WebSocket': Still in CONNECTING state.", "InvalidStateError");
    let message, size;
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) { message = bytesOf(data).slice(); size = message.byteLength; }
    else if (isBlob(data)) { message = blobBytes(data)?.slice() ?? data; size = data.size; }
    else { message = usv(String(data)); size = encodeUTF8(message).byteLength; }
    // CLOSING / CLOSED: not sent, but counted (as Chrome)
    this.#buffered += size;
    if (this.#readyState !== OPEN) return;
    if (this.#pending || !(typeof message === "string" || message instanceof Uint8Array)) return this.#queue(message);
    native().wsSend(this.#id, message);
  }

  /** A Blob whose bytes are not in memory: read it, then send it and whatever was sent after it, in order. One that
   *  cannot be read fails the connection (error, close 1006), as in Chrome (WebSocketChannelImpl::BlobDidFail). */
  #queue(message) {
    if (this.#pending) return void this.#pending.push(message);
    this.#pending = [message];
    const drain = async () => {
      while (this.#pending.length) {
        let m = this.#pending[0];
        if (typeof m !== "string" && !(m instanceof Uint8Array)) m = new Uint8Array(await m.arrayBuffer());
        this.#pending.shift();
        if (this.#readyState === OPEN) native().wsSend(this.#id, m);
      }
      this.#pending = null;
    };
    drain().catch(() => {
      this.#pending = null;
      if (this.#readyState === CLOSED) return;
      native().wsClose?.(this.#id, -1, "");
      this.#closed(1006, "", false, true);
    });
  }

  close(code, reason) {
    if (code !== undefined) {
      code = Math.min(65535, Math.max(0, Math.round(Number(code) || 0))); // [Clamp] unsigned short
      if (code !== 1000 && !(code >= 3000 && code <= 4999)) {
        throw new DOMException(`Failed to execute 'close' on 'WebSocket': The close code must be either 1000, or between 3000 and 4999. ${code} is neither.`, "InvalidAccessError");
      }
    }
    reason = reason === undefined ? "" : usv(String(reason));
    if (encodeUTF8(reason).byteLength > 123) throw new DOMException("Failed to execute 'close' on 'WebSocket': The close reason must not be greater than 123 UTF-8 bytes.", "SyntaxError");
    if (this.#readyState === CLOSING || this.#readyState === CLOSED) return;
    if (this.#readyState === CONNECTING) { // fail the connection: error + close 1006
      this.#readyState = CLOSING;
      native().wsClose?.(this.#id, -1, "");
      setTimeout(() => this.#closed(1006, "", false, true), 0);
      return;
    }
    this.#readyState = CLOSING;
    native().wsClose(this.#id, code ?? (reason ? 1000 : -2), reason);
  }

  #closed(code, reason, wasClean, failed) {
    if (this.#readyState === CLOSED) return;
    sockets.delete(this.#id);
    this.#readyState = CLOSED;
    if (failed) this.dispatchEvent(platformEvent("error"));
    const e = new CloseEvent("close", { wasClean, code, reason });
    e.isTrusted = true;
    this.dispatchEvent(e);
  }

  /** Native → JS (`__nnWebSocket`). */
  static _event(id, kind, a, b, c) {
    const ws = sockets.get(id);
    if (!ws) return;
    if (kind === "open") {
      if (ws.#readyState !== CONNECTING) return;
      ws.#readyState = OPEN;
      ws.#protocol = String(a ?? "");
      ws.#extensions = String(b ?? "");
      ws.dispatchEvent(platformEvent("open"));
    } else if (kind === "text" || kind === "binary") {
      if (ws.#readyState !== OPEN) return; // dropped once close() started (as Chrome)
      let data = a;
      if (kind === "binary") {
        const bytes = a instanceof Uint8Array ? a : new Uint8Array(0);
        data = ws.#binaryType === "arraybuffer"
          ? (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer)
          : new g.Blob([bytes]);
      }
      ws.dispatchEvent(messageEvent("message", { data, origin: ws.#origin }));
    } else if (kind === "sent") ws.#buffered = Math.max(0, ws.#buffered - Number(a));
    else if (kind === "close") ws.#closed(Number(a), String(b ?? ""), c === true, c === "error");
  }

  get [Symbol.toStringTag]() { return "WebSocket"; }
}
defineEventHandlers(WebSocket.prototype, ["open", "message", "error", "close"]);
for (const [k, v] of Object.entries({ CONNECTING, OPEN, CLOSING, CLOSED })) {
  Object.defineProperty(WebSocket, k, { value: v, enumerable: true });
  Object.defineProperty(WebSocket.prototype, k, { value: v, enumerable: true });
}

g.__nnWebSocket = (id, kind, a, b, c) => WebSocket._event(id, kind, a, b, c);
