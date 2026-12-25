// IndexedDB values: StructuredSerialize to text and back (HTML Standard §2.7), what a record stores. The text is JSON
// in which every non-primitive is a tagged array, so it is always well-formed Unicode (lone surrogates are escaped)
// and crosses the native bridges and SQLite unchanged:
//   ["u"] undefined   ["n","NaN"|"Infinity"|"-Infinity"|"-0"]   ["i","123"] BigInt   ["x",prim] Boolean/Number/String/
//   BigInt object   ["d",time] Date   ["r",source,flags] RegExp   ["b",base64] ArrayBuffer   ["v",ctor,buffer,offset,
//   length] views   ["m",k,v,…] Map   ["s",v,…] Set   ["e",name,message|null,stack|null,cause?] Error   ["X",name,message]
//   DOMException   ["B",type,base64] Blob   ["F",name,type,lastModified,base64] File   ["A",v,…] dense array
//   ["h",kind,name,…] FileSystemHandle (opfs.js: kind and the names from the root)   ["a",length,k,v,…] other arrays   ["o",k,v,…] objects   ["R",n] the n-th object again (cycles, shared references)
import { DOMException } from "../events.js";
import { atob, btoa } from "../encoding.js";
import { blobBytes } from "../blob.js";

const toString = Object.prototype.toString;
const ERRORS = { Error, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError };
const VIEWS = { Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array,
  BigInt64Array: globalThis.BigInt64Array, BigUint64Array: globalThis.BigUint64Array, DataView };
const UNCLONEABLE = new Set(["Promise", "WeakMap", "WeakSet", "WeakRef", "FinalizationRegistry", "Generator", "AsyncGenerator",
  "URL", "URLSearchParams", "Headers", "Request", "Response", "ReadableStream", "WritableStream", "AbortSignal", "AbortController",
  "Event", "CustomEvent", "EventTarget", "TextEncoder", "TextDecoder", "Storage", "MediaQueryList", "FormData", "SharedArrayBuffer",
  "IDBDatabase", "IDBTransaction", "IDBObjectStore", "IDBIndex", "IDBCursor", "IDBCursorWithValue", "IDBRequest", "IDBOpenDBRequest",
  "IDBFactory", "IDBKeyRange", "Symbol", "Window", "global", "Proxy"]);
const fail = (what) => new DOMException(`${what} could not be cloned.`, "DataCloneError");

function base64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function unbase64(text) {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** The serialization of `value` (throws DataCloneError, or what a getter throws). */
export function serialize(value) {
  const memory = new Map();
  const enc = (v) => {
    switch (typeof v) {
      case "string": case "boolean": return v;
      case "undefined": return ["u"];
      case "number":
        if (Number.isFinite(v) && !Object.is(v, -0)) return v;
        return ["n", Object.is(v, -0) ? "-0" : String(v)];
      case "bigint": return ["i", v.toString()];
      case "symbol": throw fail("Symbol()");
      case "function": throw fail(String(v.name || "function"));
    }
    if (v === null) return null;
    if (memory.has(v)) return ["R", memory.get(v)];
    memory.set(v, memory.size);
    const tag = toString.call(v).slice(8, -1);
    switch (tag) {
      case "Boolean": case "Number": case "String": case "BigInt": return ["x", enc(v.valueOf())];
      case "Date": return ["d", enc(Date.prototype.getTime.call(v))];
      case "RegExp": return ["r", v.source, v.flags];
      case "ArrayBuffer":
        if (v.detached) throw fail("An ArrayBuffer is detached and");
        return ["b", base64(new Uint8Array(v))];
      case "Map": {
        const out = ["m"];
        for (const [k, x] of v) out.push(enc(k), enc(x));
        return out;
      }
      case "Set": {
        const out = ["s"];
        for (const x of v) out.push(enc(x));
        return out;
      }
      case "Error": {
        const name = ERRORS[v.name] ? v.name : "Error";
        const desc = Object.getOwnPropertyDescriptor(v, "message");
        const out = ["e", name, desc && "value" in desc ? String(desc.value) : null, typeof v.stack === "string" ? v.stack : null];
        if ("cause" in v) out.push(enc(v.cause));
        return out;
      }
      case "DOMException": return ["X", String(v.name), String(v.message)];
      case "FileSystemFileHandle": case "FileSystemDirectoryHandle": return ["h", ...require("../opfs.js").handleRecord(v)];
      case "Blob": return ["B", v.type, base64(bytesOfBlob(v))];
      case "File": return ["F", v.name, v.type, v.lastModified, base64(bytesOfBlob(v))];
      case "Array": {
        const keys = Object.keys(v);
        if (keys.length === v.length) {
          const out = ["A"];
          for (let i = 0; i < v.length; i++) out.push(enc(v[i]));
          return out;
        }
        const out = ["a", v.length];
        for (const k of keys) out.push(k, enc(v[k]));
        return out;
      }
    }
    if (ArrayBuffer.isView(v)) {
      const ctor = tag === "DataView" ? "DataView" : v.constructor && VIEWS[v.constructor.name] === v.constructor ? v.constructor.name : tag;
      if (!VIEWS[ctor]) throw fail(tag);
      return ["v", ctor, enc(v.buffer), v.byteOffset, tag === "DataView" ? v.byteLength : v.length];
    }
    if (UNCLONEABLE.has(tag) || typeof v[Symbol.iterator] === "function" && tag.endsWith("Iterator")) throw fail(tag);
    const out = ["o"];
    for (const k of Object.keys(v)) out.push(k, enc(v[k]));
    return out;
  };
  const text = JSON.stringify(enc(value));
  return typeof text.isWellFormed !== "function" || text.isWellFormed() ? text : text.replace(/\p{Surrogate}/gu, (c) => "\\u" + c.charCodeAt(0).toString(16));
}

function bytesOfBlob(blob) {
  const bytes = blobBytes(blob);
  if (!bytes) throw fail("This Blob");
  return bytes;
}

/** The value a serialization describes (a fresh copy every time). */
export function deserialize(text) {
  const refs = [];
  const dec = (v) => {
    if (!Array.isArray(v)) return v;
    const tag = v[0];
    if (tag === "u") return undefined;
    if (tag === "n") return v[1] === "-0" ? -0 : Number(v[1]);
    if (tag === "i") return BigInt(v[1]);
    if (tag === "R") return refs[v[1]];
    const slot = refs.length;
    refs.push(undefined);
    let out;
    switch (tag) {
      case "x": out = Object(dec(v[1])); break;
      case "d": out = new Date(dec(v[1])); break;
      case "r": out = new RegExp(v[1], v[2]); break;
      case "b": out = unbase64(v[1]).buffer; break;
      case "v": {
        const buffer = dec(v[2]);
        out = new VIEWS[v[1]](buffer, v[3], v[4]);
        break;
      }
      case "m": refs[slot] = out = new Map(); for (let i = 1; i < v.length; i += 2) out.set(dec(v[i]), dec(v[i + 1])); return out;
      case "s": refs[slot] = out = new Set(); for (let i = 1; i < v.length; i++) out.add(dec(v[i])); return out;
      case "e": {
        const Ctor = ERRORS[v[1]] || Error;
        out = v[2] === null ? new Ctor() : new Ctor(v[2]);
        if (v[3] !== null) Object.defineProperty(out, "stack", { value: v[3], writable: true, configurable: true });
        else delete out.stack;
        refs[slot] = out;
        if (v.length > 4) Object.defineProperty(out, "cause", { value: dec(v[4]), writable: true, configurable: true });
        return out;
      }
      case "X": out = new DOMException(v[2], v[1]); break;
      case "h": out = require("../opfs.js").handleFrom(v.slice(1)); break;
      case "B": out = new globalThis.Blob([unbase64(v[2])], { type: v[1] }); break;
      case "F": out = new globalThis.File([unbase64(v[4])], v[1], { type: v[2], lastModified: v[3] }); break;
      case "A": refs[slot] = out = new Array(v.length - 1); for (let i = 1; i < v.length; i++) out[i - 1] = dec(v[i]); return out;
      case "a": refs[slot] = out = new Array(v[1]); for (let i = 2; i < v.length; i += 2) out[v[i]] = dec(v[i + 1]); return out;
      case "o": refs[slot] = out = {}; for (let i = 1; i < v.length; i += 2) defineValue(out, v[i], dec(v[i + 1])); return out;
    }
    refs[slot] = out;
    return out;
  };
  return dec(JSON.parse(text));
}

// "__proto__" and friends as own data properties, as StructuredDeserialize creates them
function defineValue(o, k, v) {
  if (k === "__proto__") Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });
  else o[k] = v;
}
