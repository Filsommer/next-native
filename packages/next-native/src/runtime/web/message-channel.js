// MessageChannel / MessagePort and MessageEvent (HTML Standard, "Channel messaging"), in JS: native client components
// share one JS context, so a channel's two ports live in the same realm. postMessage clones the message (clone.js),
// moves transferred ArrayBuffers and ports, and queues a task at the entangled port; a port delivers its queue once
// started (start(), or setting onmessage; addEventListener alone does not start it). MessageEvent is also the event of
// WebSocket, EventSource and BroadcastChannel.
import { DOMException, Event, EventTarget, defineEventHandlers } from "./events.js";
import { structuredClone } from "./clone.js";

export class MessageEvent extends Event {
  #data; #origin; #lastEventId; #source; #ports;
  constructor(type, init = {}) {
    super(type, init);
    this.#data = init.data === undefined ? null : init.data;
    this.#origin = String(init.origin ?? "");
    this.#lastEventId = String(init.lastEventId ?? "");
    this.#source = init.source ?? null;
    this.#ports = Object.freeze([...(init.ports ?? [])]);
  }
  get data() { return this.#data; }
  get origin() { return this.#origin; }
  get lastEventId() { return this.#lastEventId; }
  get source() { return this.#source; }
  get ports() { return this.#ports; }
  initMessageEvent(type, bubbles = false, cancelable = false, data = null, origin = "", lastEventId = "", source = null, ports = []) {
    if (this.eventPhase !== 0) return;
    Object.assign(this, { type: String(type), bubbles: !!bubbles, cancelable: !!cancelable });
    this.#data = data; this.#origin = String(origin); this.#lastEventId = String(lastEventId); this.#source = source;
    this.#ports = Object.freeze([...ports]);
  }
  get [Symbol.toStringTag]() { return "MessageEvent"; }
}

/** A trusted MessageEvent fired by the platform. */
export function messageEvent(type, init) {
  const e = new MessageEvent(type, init);
  e.isTrusted = true;
  return e;
}

const KEY = Symbol("port");

export class MessagePort extends EventTarget {
  #state; // { other: state | null, queue: [], started, closed, owner: MessagePort } shared by the transferred copies
  constructor(key) {
    super();
    if (key !== KEY) throw new TypeError("Illegal constructor");
  }
  static _create(state) {
    const port = new MessagePort(KEY);
    port.#state = state;
    state.owner = port;
    return port;
  }
  postMessage(message, options) {
    const transfer = Array.isArray(options) ? options : options?.transfer ?? [];
    const state = this.#state;
    const ports = [], buffers = [];
    for (const t of transfer) {
      if (t instanceof MessagePort) {
        if (t === this) throw new DOMException("Failed to execute 'postMessage' on 'MessagePort': Port at index 0 contains the source port.", "DataCloneError");
        if (ports.includes(t)) throw new DOMException("Failed to execute 'postMessage' on 'MessagePort': Port at index 0 is a duplicate of an earlier port.", "DataCloneError");
        // a shipped or closed port is detached
        if (!t.#state || t.#state.owner !== t || t.#state.closed) throw new DOMException("Failed to execute 'postMessage' on 'MessagePort': Port at index 0 is already neutered.", "DataCloneError");
        ports.push(t);
      } else buffers.push(t);
    }
    const data = structuredClone(message, { transfer: buffers });
    // a transferred port's object is detached; the receiver gets a new object over the same entanglement
    const moved = ports.map((p) => { const s = p.#state; p.#state = null; s.started = false; return s; });
    const target = state?.other;
    if (!target || state.closed) return;
    target.queue.push({ data, ports: moved });
    if (target.started) deliver(target);
  }
  start() {
    const state = this.#state;
    if (!state || state.started) return;
    state.started = true;
    if (state.queue.length) deliver(state);
  }
  close() {
    const state = this.#state;
    if (!state) return;
    state.closed = true;
    if (state.other) state.other.other = null;
    state.other = null;
  }
  get [Symbol.toStringTag]() { return "MessagePort"; }
}

defineEventHandlers(MessagePort.prototype, ["message", "messageerror"]);
{ // setting onmessage starts the port (addEventListener does not)
  const { get, set } = Object.getOwnPropertyDescriptor(MessagePort.prototype, "onmessage");
  Object.defineProperty(MessagePort.prototype, "onmessage", { configurable: true, enumerable: true, get, set(fn) { set.call(this, fn); this.start(); } });
}

/** Each message is a task of its own (as a browser's port message queue). */
function deliver(state) {
  if (state.scheduled) return;
  state.scheduled = true;
  setTimeout(function next() {
    state.scheduled = false;
    const port = state.owner;
    if (!state.started || !state.queue.length || !port) return;
    const { data, ports } = state.queue.shift();
    if (state.queue.length) { state.scheduled = true; setTimeout(next, 0); }
    port.dispatchEvent(messageEvent("message", { data, ports: ports.map((s) => MessagePort._create(s)) }));
  }, 0);
}

export class MessageChannel {
  #port1; #port2;
  constructor() {
    const a = { other: null, queue: [], started: false, closed: false, owner: null };
    const b = { other: a, queue: [], started: false, closed: false, owner: null };
    a.other = b;
    this.#port1 = MessagePort._create(a);
    this.#port2 = MessagePort._create(b);
  }
  get port1() { return this.#port1; }
  get port2() { return this.#port2; }
  get [Symbol.toStringTag]() { return "MessageChannel"; }
}
