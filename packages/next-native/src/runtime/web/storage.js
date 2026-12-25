// localStorage / sessionStorage. Reads are plain Map lookups in JS; each area loads its entries from native on first
// use and sends every write back. localStorage: native persists it per app (debounced, and when the app goes to the
// background). sessionStorage: native keeps it for the app process, the native app's "tab" (a JS reload, a Fast
// Refresh or an update applied in place keeps it; a cold launch starts empty). The `storage` event reports changes
// made by *other* documents: here a web island page's localStorage writes, which native also stores (`written`, from
// window.js); native's writes reach the pages' storage the same way (the shells: NNWebIslands).
// Named properties work like the web's (`localStorage.key = "v"`, `localStorage.key`) through a Proxy.
import { DOMException } from "./events.js";

const QUOTA = 5 * 1024 * 1024; // UTF-16 code units of keys + values, like browsers' 5 MB per origin
const areas = new WeakMap(); // proxy -> { name, map, used }

function state(storage) {
  const s = areas.get(storage);
  if (!s) throw new TypeError("Illegal invocation");
  if (!s.map) {
    s.map = new Map();
    const w = globalThis.__nnWeb;
    // [[key, value], …] in the order native kept; a binary from before storageEntries answers an object (key order as
    // JSON.parse gives it). storageLoad stays an object: runtime JS built before this reads it (content is OTA)
    const saved = !s.persist ? "" : w.storageEntries ? w.storageEntries(s.name) : w.storageLoad(s.name);
    if (saved) { const all = JSON.parse(saved); for (const [k, v] of Array.isArray(all) ? all : Object.entries(all)) s.map.set(k, v); }
    s.used = 0;
    for (const [k, v] of s.map) s.used += k.length + v.length;
  }
  return s;
}

export class Storage {
  constructor() { throw new TypeError("Illegal constructor"); }
  get length() { return state(this).map.size; }
  key(index) { const keys = [...state(this).map.keys()]; return keys[index >>> 0] ?? null; }
  getItem(key) { return state(this).map.get(String(key)) ?? null; }
  setItem(key, value) {
    const s = state(this);
    key = String(key);
    value = String(value);
    const old = s.map.get(key);
    const used = s.used - (old === undefined ? 0 : key.length + old.length) + key.length + value.length;
    if (used > QUOTA) throw new DOMException(`Setting the value of '${key}' exceeded the quota.`, "QuotaExceededError");
    if (old === value) return;
    s.map.set(key, value);
    s.used = used;
    if (s.persist) globalThis.__nnWeb.storageSet(s.name, key, value);
  }
  removeItem(key) {
    const s = state(this);
    key = String(key);
    const old = s.map.get(key);
    if (old === undefined) return;
    s.map.delete(key);
    s.used -= key.length + old.length;
    if (s.persist) globalThis.__nnWeb.storageSet(s.name, key, null);
  }
  clear() {
    const s = state(this);
    if (s.map.size === 0) return;
    s.map.clear();
    s.used = 0;
    if (s.persist) globalThis.__nnWeb.storageClear(s.name);
  }
  get [Symbol.toStringTag]() { return "Storage"; }
}

/** A web island page's write (key null: clear()), already in native's store: this context's entries take it. */
export function written(storage, key, value) {
  const s = areas.get(storage);
  if (!s?.map) return; // not loaded yet: it loads with the write
  if (key === null) s.map.clear();
  else if (value === null) s.map.delete(key);
  else s.map.set(key, value);
  s.used = 0;
  for (const [k, v] of s.map) s.used += k.length + v.length;
}

const own = (p) => typeof p === "symbol" || p in Storage.prototype;

export function createStorage(name, persist) {
  const target = Object.create(Storage.prototype);
  const proxy = new Proxy(target, {
    get: (t, p) => (own(p) ? Reflect.get(t, p, proxy) : proxy.getItem(p) ?? undefined),
    set: (t, p, v) => (own(p) ? Reflect.set(t, p, v, proxy) : (proxy.setItem(p, v), true)),
    has: (t, p) => own(p) || state(proxy).map.has(p),
    deleteProperty: (t, p) => (own(p) || proxy.removeItem(p), true),
    ownKeys: () => [...state(proxy).map.keys()],
    getOwnPropertyDescriptor: (t, p) => {
      const v = own(p) ? undefined : state(proxy).map.get(p);
      return v === undefined ? undefined : { value: v, writable: true, enumerable: true, configurable: true };
    },
  });
  areas.set(proxy, { name, persist, map: null, used: 0 });
  return proxy;
}
