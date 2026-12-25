// structuredClone (HTML Standard, StructuredSerialize/Deserialize in one pass): primitives, wrappers, Date, RegExp,
// ArrayBuffer and views, Map, Set, Error types, arrays and plain objects, with cycles and shared references.
// `transfer` moves ArrayBuffers (ArrayBuffer.prototype.transfer where JSC has it, iOS 17.4+; else a copy).
import { DOMException } from "./events.js";

const ERRORS = Object.assign(Object.create(null), { Error, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError });
const toString = Object.prototype.toString;
const fail = (what) => new DOMException(`${what} could not be cloned.`, "DataCloneError");
// objects with internal state a copy of their own properties would lose (platform objects, promises, weak refs)
const UNCLONEABLE = new Set(["Promise", "WeakMap", "WeakSet", "WeakRef", "FinalizationRegistry", "Generator", "AsyncGenerator",
  "URL", "URLSearchParams", "Headers", "Request", "Response", "ReadableStream", "AbortSignal", "AbortController", "Event",
  "CustomEvent", "EventTarget", "TextEncoder", "TextDecoder", "Storage", "MediaQueryList", "FormData"]);

// an own "__proto__" key (JSON.parse's) stays an own property, as V8's and WebKit's clones define it: `out.__proto__ = x`
// would set the clone's prototype instead
const put = (out, k, x) => (k === "__proto__" ? Object.defineProperty(out, k, { value: x, writable: true, enumerable: true, configurable: true }) : (out[k] = x));

export function structuredClone(value, options) {
  if (arguments.length === 0) throw new TypeError("structuredClone: 1 argument required");
  const memory = new Map();
  for (const buffer of options?.transfer ?? []) {
    if (!(buffer instanceof ArrayBuffer)) throw fail("Value in the transfer list");
    if (memory.has(buffer)) throw new DOMException("ArrayBuffer is duplicated in the transfer list.", "DataCloneError");
    memory.set(buffer, null);
  }
  for (const buffer of memory.keys()) memory.set(buffer, typeof buffer.transfer === "function" ? buffer.transfer() : buffer.slice(0));
  return clone(value, memory);
}

function clone(v, memory) {
  const type = typeof v;
  if (type === "symbol" || type === "function") throw fail(type === "symbol" ? "Symbol()" : String(v.name || "function"));
  if (type !== "object" || v === null) return v;
  if (memory.has(v)) return memory.get(v);
  let out;
  switch (toString.call(v)) {
    case "[object Boolean]": case "[object Number]": case "[object String]": case "[object BigInt]":
      out = Object(v.valueOf());
      break;
    case "[object Date]": out = new Date(v.getTime()); break;
    case "[object RegExp]": out = new RegExp(v.source, v.flags); break;
    case "[object ArrayBuffer]": out = v.slice(0); break;
    case "[object DataView]": out = new DataView(clone(v.buffer, memory), v.byteOffset, v.byteLength); break;
    case "[object Map]":
      memory.set(v, (out = new Map()));
      for (const [k, x] of v) out.set(clone(k, memory), clone(x, memory));
      return out;
    case "[object Set]":
      memory.set(v, (out = new Set()));
      for (const x of v) out.add(clone(x, memory));
      return out;
    case "[object Error]": {
      const Ctor = (typeof v.name === "string" && ERRORS[v.name]) || Error;
      out = Object.hasOwn(v, "message") ? new Ctor(String(v.message)) : new Ctor();
      if (Ctor === Error && v.name !== "Error") out.name = "Error";
      memory.set(v, out);
      if ("cause" in v) out.cause = clone(v.cause, memory);
      if (typeof v.stack === "string") out.stack = v.stack;
      return out;
    }
    case "[object DOMException]": out = new DOMException(v.message, v.name); break;
    case "[object FileSystemFileHandle]": case "[object FileSystemDirectoryHandle]": { const o = require("./opfs.js"); out = o.handleFrom(o.handleRecord(v)); break; }
    case "[object Blob]": out = v.slice(0, v.size, v.type); break;
    case "[object File]": out = new File([v], v.name, { type: v.type, lastModified: v.lastModified }); break;
    case "[object Array]":
      memory.set(v, (out = new Array(v.length)));
      for (const k of Object.keys(v)) put(out, k, clone(v[k], memory));
      return out;
    default: {
      if (ArrayBuffer.isView(v)) {
        out = new v.constructor(clone(v.buffer, memory), v.byteOffset, v.length);
        break;
      }
      const tag = toString.call(v).slice(8, -1);
      if (UNCLONEABLE.has(tag)) throw fail(tag);
      // ordinary objects (any class, any toStringTag) become plain objects
      memory.set(v, (out = {}));
      for (const k of Object.keys(v)) put(out, k, clone(v[k], memory));
      return out;
    }
  }
  memory.set(v, out);
  return out;
}
