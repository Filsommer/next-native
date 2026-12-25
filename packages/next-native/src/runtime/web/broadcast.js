// BroadcastChannel (HTML): a message posted on a channel reaches the other channels of that name, asynchronously and
// not the sender. Native islands share one JS context per app, so that is every BroadcastChannel of the app's
// islands (next-auth's SessionProvider keeps its tabs in step through one: here, its providers).
import { Event, EventTarget } from "./events.js";

const channels = new Map(); // name -> Set of open channels

export class BroadcastChannel extends EventTarget {
  #name;
  #closed = false;
  onmessage = null;
  onmessageerror = null;
  constructor(name) {
    super();
    if (arguments.length === 0) throw new TypeError("Failed to construct 'BroadcastChannel': 1 argument required, but only 0 present.");
    this.#name = String(name);
    if (!channels.has(this.#name)) channels.set(this.#name, new Set());
    channels.get(this.#name).add(this);
  }
  get name() { return this.#name; }
  postMessage(message) {
    if (this.#closed) throw new DOMException("Failed to execute 'postMessage' on 'BroadcastChannel': Channel is closed", "InvalidStateError");
    const data = structuredClone(message);
    for (const other of channels.get(this.#name)) {
      if (other === this) continue;
      setTimeout(() => {
        if (other.#closed) return;
        const event = new Event("message");
        Object.defineProperty(event, "data", { value: data });
        other.dispatchEvent(event);
      }, 0);
    }
  }
  close() {
    this.#closed = true;
    channels.get(this.#name)?.delete(this);
  }
}
