// EventSource (HTML Standard, "Server-sent events") over fetch's streamed body: the event-stream parser (UTF-8 with
// its BOM dropped, CR / LF / CRLF line ends, data / event / id / retry fields, comments), open / message / named events
// / error, readyState, and reconnection after the stream ends or a network error, sending Last-Event-ID, after the
// `retry` delay (3 s until the server sets one, as Chrome). A response that is not 200 text/event-stream fails the
// connection without a retry. Cookies and headers go as fetch sends them (withCredentials: credentials "include").
// The request has no idle timeout, as no fetch() has (fetch-idle-timeout), as in a browser.
import { AbortController, DOMException, EventTarget, defineEventHandlers, platformEvent } from "./events.js";
import { messageEvent } from "./message-channel.js";
import { fetch } from "./fetch.js";
import { TextDecoder } from "./encoding.js";
import { URL } from "./url.js";

const g = globalThis;
const CONNECTING = 0, OPEN = 1, CLOSED = 2;
const LINE = /\r\n|\r|\n/g;

export class EventSource extends EventTarget {
  #url;
  #withCredentials;
  #readyState = CONNECTING;
  #lastEventId = "";
  #retry = 3000;
  #controller = null;
  #timer = 0;
  // the parser's state (one per connection)
  #origin = "";
  #rest = "";
  #cr = false;
  #data = "";
  #type = "";
  #id = "";

  constructor(url, init) {
    super();
    if (arguments.length === 0) throw new TypeError("Failed to construct 'EventSource': 1 argument required, but only 0 present.");
    const parsed = URL.parse(String(url), g.location?.href);
    if (!parsed) throw new DOMException(`Failed to construct 'EventSource': Cannot open an EventSource to '${url}'. The URL is invalid.`, "SyntaxError");
    this.#url = parsed.href;
    this.#withCredentials = !!init?.withCredentials;
    this.#connect();
  }

  get url() { return this.#url; }
  get withCredentials() { return this.#withCredentials; }
  get readyState() { return this.#readyState; }

  close() {
    this.#readyState = CLOSED;
    clearTimeout(this.#timer);
    this.#controller?.abort();
    this.#controller = null;
  }

  async #connect() {
    const controller = (this.#controller = new AbortController());
    const headers = { accept: "text/event-stream", "cache-control": "no-cache" };
    if (this.#lastEventId) headers["last-event-id"] = this.#lastEventId;
    let response;
    try {
      response = await fetch(this.#url, { headers, cache: "no-store", credentials: this.#withCredentials ? "include" : "same-origin", signal: controller.signal });
    } catch {
      if (this.#controller === controller) this.#reconnect();
      return;
    }
    if (this.#controller !== controller) return;
    const type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (response.status !== 200 || type !== "text/event-stream") {
      controller.abort();
      return this.#fail();
    }
    this.#origin = new URL(response.url || this.#url).origin;
    this.#rest = this.#data = this.#type = "";
    this.#cr = false;
    this.#id = this.#lastEventId; // as Chrome's parser: an event without an id keeps the last one
    this.#readyState = OPEN;
    this.dispatchEvent(platformEvent("open"));
    const reader = response.body.getReader();
    const decoder = new TextDecoder(); // drops a leading BOM
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (this.#controller !== controller) return;
        if (done) break;
        this.#parse(decoder.decode(value, { stream: true }));
        if (this.#controller !== controller) return;
      }
    } catch {
      if (this.#controller !== controller) return;
    }
    this.#reconnect(); // an incomplete event at the end of the stream is dropped
  }

  #parse(text) {
    if (this.#cr && text[0] === "\n") text = text.slice(1); // a CRLF split across chunks
    this.#cr = false;
    const buffer = this.#rest + text;
    let start = 0;
    LINE.lastIndex = 0;
    for (let m; (m = LINE.exec(buffer)); ) {
      if (m[0] === "\r" && m.index === buffer.length - 1) { this.#cr = true; }
      this.#line(buffer.slice(start, m.index));
      start = LINE.lastIndex;
      if (this.#readyState === CLOSED) return;
    }
    this.#rest = buffer.slice(start);
  }

  #line(line) {
    if (line === "") return this.#dispatch();
    if (line[0] === ":") return; // a comment
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? "" : line.slice(colon + 1);
    if (value[0] === " ") value = value.slice(1);
    if (field === "data") this.#data += value + "\n";
    else if (field === "event") this.#type = value;
    else if (field === "id") { if (!value.includes("\0")) this.#id = value; }
    else if (field === "retry") { if (/^[0-9]+$/.test(value)) this.#retry = Number(value); }
  }

  #dispatch() {
    this.#lastEventId = this.#id;
    const data = this.#data, type = this.#type;
    this.#data = this.#type = "";
    if (data === "") return;
    this.dispatchEvent(messageEvent(type || "message", { data: data.slice(0, -1), origin: this.#origin, lastEventId: this.#lastEventId }));
  }

  /** The stream ended or the request failed: CONNECTING + error, then a new request after the reconnection time. */
  #reconnect() {
    if (this.#readyState === CLOSED) return;
    this.#controller = null;
    this.#readyState = CONNECTING;
    this.dispatchEvent(platformEvent("error"));
    if (this.#readyState !== CONNECTING) return;
    this.#timer = setTimeout(() => { if (this.#readyState === CONNECTING && !this.#controller) this.#connect(); }, this.#retry);
  }

  #fail() {
    if (this.#readyState === CLOSED) return;
    this.#controller = null;
    this.#readyState = CLOSED;
    this.dispatchEvent(platformEvent("error"));
  }

  get [Symbol.toStringTag]() { return "EventSource"; }
}
defineEventHandlers(EventSource.prototype, ["open", "message", "error"]);
for (const [k, v] of Object.entries({ CONNECTING, OPEN, CLOSED })) {
  Object.defineProperty(EventSource, k, { value: v, enumerable: true });
  Object.defineProperty(EventSource.prototype, k, { value: v, enumerable: true });
}
