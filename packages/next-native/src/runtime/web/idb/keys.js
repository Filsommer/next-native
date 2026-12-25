// IndexedDB keys, key ranges and key paths (https://w3c.github.io/IndexedDB/#key-construct).
//
// A key is kept as its *encoding*: a string whose code-point order is the spec's key order (number < date < string <
// binary < array), so SQLite's BINARY collation (memcmp over UTF-8) sorts records exactly as IndexedDB does, and JS
// compares two encodings with `<`. Every character is below U+D800 (no surrogates), so UTF-16, code-point and UTF-8
// order agree and the string survives every bridge.
//   number "a" + 16 hex digits of the order-preserving IEEE bits   date "b" + the same for its time value
//   string "c" + each UTF-16 unit u: u < 0xD7FD → u+2; else 0xD7FF, u-0xD7FD+2 … then "\x01"
//   binary "d" + each byte + 2 … "\x01"                              array "e" + its items' encodings … "\x01"
import { DOMException } from "../events.js";

const dataError = (m) => new DOMException(m, "DataError");
const toString = Object.prototype.toString;

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer); // little-endian: [low, high]
const hex8 = (n) => (n >>> 0).toString(16).padStart(8, "0");

function encodeNumber(tag, n) {
  f64[0] = n === 0 ? 0 : n; // -0 is 0
  let hi = u32[1], lo = u32[0];
  if (hi & 0x80000000) { hi = ~hi; lo = ~lo; } else hi |= 0x80000000;
  return tag + hex8(hi) + hex8(lo);
}

function encodeUnits(out, s) {
  for (let i = 0; i < s.length; i++) {
    const u = s.charCodeAt(i);
    out.push(u < 0xd7fd ? String.fromCharCode(u + 2) : "퟿" + String.fromCharCode(u - 0xd7fd + 2));
  }
}

/** The bytes of an ArrayBuffer or a view (a copy), or null for anything else. */
export function binaryBytes(v) {
  if (v instanceof ArrayBuffer || toString.call(v) === "[object ArrayBuffer]") {
    if (v.detached) return null;
    return new Uint8Array(v.slice(0));
  }
  if (ArrayBuffer.isView(v)) {
    if (v.buffer.detached) return null;
    return new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
  }
  return null;
}

/** Converts a value to a key's encoding; null when it is not a valid key. Getters may throw (rethrown). */
export function encodeKey(v, seen) {
  if (typeof v === "number") return Number.isNaN(v) ? null : encodeNumber("a", v);
  if (typeof v === "string") { const out = ["c"]; encodeUnits(out, v); out.push("\x01"); return out.join(""); }
  if (typeof v !== "object" || v === null) return null;
  const tag = toString.call(v);
  if (tag === "[object Date]") { const t = Date.prototype.getTime.call(v); return Number.isNaN(t) ? null : encodeNumber("b", t); }
  if (tag === "[object ArrayBuffer]" || ArrayBuffer.isView(v)) {
    if ((ArrayBuffer.isView(v) ? v.buffer : v).detached) return null;
    const bytes = binaryBytes(v);
    if (!bytes) return null;
    let s = "d";
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i] + 2);
    return s + "\x01";
  }
  if (Array.isArray(v)) {
    seen = seen || new Set();
    if (seen.has(v)) return null;
    seen.add(v);
    const len = v.length;
    let s = "e";
    for (let i = 0; i < len; i++) {
      if (!Object.prototype.hasOwnProperty.call(v, i)) return null;
      const k = encodeKey(v[i], seen);
      if (k === null) return null;
      s += k;
    }
    seen.delete(v);
    return s + "\x01";
  }
  return null;
}

/** encodeKey or a DataError. */
export function requireKey(v) {
  const k = encodeKey(v);
  if (k === null) throw dataError("The parameter is not a valid key.");
  return k;
}

function decodeNumber(s, i) {
  let hi = parseInt(s.slice(i, i + 8), 16) >>> 0, lo = parseInt(s.slice(i + 8, i + 16), 16) >>> 0;
  if (hi & 0x80000000) hi &= 0x7fffffff; else { hi = ~hi >>> 0; lo = ~lo >>> 0; }
  u32[1] = hi; u32[0] = lo;
  return f64[0];
}

/** The JS value of an encoded key (a fresh object for dates, buffers and arrays). */
export function decodeKey(s) { return decodeAt(s, 0)[0]; }

function decodeAt(s, i) {
  const tag = s[i++];
  if (tag === "a") return [decodeNumber(s, i), i + 16];
  if (tag === "b") return [new Date(decodeNumber(s, i)), i + 16];
  if (tag === "c") {
    let out = "";
    for (;;) {
      const c = s.charCodeAt(i++);
      if (c === 1) return [out, i];
      out += String.fromCharCode(c === 0xd7ff ? s.charCodeAt(i++) - 2 + 0xd7fd : c - 2);
    }
  }
  if (tag === "d") {
    const end = s.indexOf("\x01", i);
    const bytes = new Uint8Array(end - i);
    for (let j = 0; j < bytes.length; j++) bytes[j] = s.charCodeAt(i + j) - 2;
    return [bytes.buffer, end + 1];
  }
  const out = [];
  while (s.charCodeAt(i) !== 1) {
    const [v, next] = decodeAt(s, i);
    out.push(v);
    i = next;
  }
  return [out, i + 1];
}

export const compareEncoded = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ---- key ranges ---------------------------------------------------------------------------------------------------

const RANGE = Symbol("range");

export class IDBKeyRange {
  constructor() { throw new TypeError("Illegal constructor"); }
  get lower() { return this[RANGE].lower === null ? undefined : decodeKey(this[RANGE].lower); }
  get upper() { return this[RANGE].upper === null ? undefined : decodeKey(this[RANGE].upper); }
  get lowerOpen() { return this[RANGE].lowerOpen; }
  get upperOpen() { return this[RANGE].upperOpen; }
  includes(key) {
    if (arguments.length === 0) throw new TypeError("IDBKeyRange.includes: 1 argument required");
    return inRange(this[RANGE], requireKey(key));
  }
  static only(value) {
    if (arguments.length === 0) throw new TypeError("IDBKeyRange.only: 1 argument required");
    const k = requireKey(value);
    return makeRange(k, k, false, false);
  }
  static lowerBound(lower, open = false) {
    if (arguments.length === 0) throw new TypeError("IDBKeyRange.lowerBound: 1 argument required");
    return makeRange(requireKey(lower), null, !!open, true);
  }
  static upperBound(upper, open = false) {
    if (arguments.length === 0) throw new TypeError("IDBKeyRange.upperBound: 1 argument required");
    return makeRange(null, requireKey(upper), true, !!open);
  }
  static bound(lower, upper, lowerOpen = false, upperOpen = false) {
    if (arguments.length < 2) throw new TypeError("IDBKeyRange.bound: 2 arguments required");
    const l = requireKey(lower), u = requireKey(upper);
    if (l > u || (l === u && (lowerOpen || upperOpen))) throw dataError("The lower key is greater than the upper key.");
    return makeRange(l, u, !!lowerOpen, !!upperOpen);
  }
  get [Symbol.toStringTag]() { return "IDBKeyRange"; }
}

function makeRange(lower, upper, lowerOpen, upperOpen) {
  const r = Object.create(IDBKeyRange.prototype);
  Object.defineProperty(r, RANGE, { value: { lower, upper, lowerOpen, upperOpen } });
  return r;
}

/** The internal range {lower, upper, lowerOpen, upperOpen} (encodings, null = unbounded) of an IDBKeyRange. */
export const rangeOf = (r) => (r && r[RANGE]) || null;
export const isKeyRange = (v) => !!(v && typeof v === "object" && v[RANGE]);

export function inRange(r, k) {
  if (r.lower !== null && (k < r.lower || (r.lowerOpen && k === r.lower))) return false;
  if (r.upper !== null && (k > r.upper || (r.upperOpen && k === r.upper))) return false;
  return true;
}

/** "Convert a value to a key range" (null/undefined → unbounded unless `nullDisallowed`). */
export function toRange(v, nullDisallowed) {
  if (isKeyRange(v)) return v[RANGE];
  if (v === undefined || v === null) {
    if (nullDisallowed) throw dataError("No key or key range specified.");
    return { lower: null, upper: null, lowerOpen: false, upperOpen: false };
  }
  const k = requireKey(v);
  return { lower: k, upper: k, lowerOpen: false, upperOpen: false };
}

/** "Is a potentially valid key range" (the getAll() overloads tell a query from an options dictionary by it). */
export function potentiallyRange(v) {
  if (isKeyRange(v)) return true;
  if (typeof v === "number" || typeof v === "string") return true;
  if (typeof v !== "object" || v === null) return false;
  const tag = toString.call(v);
  return tag === "[object Date]" || tag === "[object ArrayBuffer]" || ArrayBuffer.isView(v) || Array.isArray(v);
}

// ---- key paths ----------------------------------------------------------------------------------------------------

let IDENT;
try { IDENT = new RegExp("^[\\p{ID_Start}$_][\\p{ID_Continue}$\\u200C\\u200D]*$", "u"); } catch { IDENT = /^[A-Za-z$_À-￿][\w$À-￿‌‍]*$/; }

function validPathString(p) {
  return p === "" || p.split(".").every((part) => IDENT.test(part));
}

/** A valid key path: a string ("" or dotted identifiers) or a non-empty array of such strings. */
export function validKeyPath(p) {
  if (typeof p === "string") return validPathString(p);
  return Array.isArray(p) && p.length > 0 && p.every((x) => typeof x === "string" && validPathString(x));
}

/** The key path as IDL gives it back: a string, or a fresh array of strings. */
export const keyPathValue = (p) => (Array.isArray(p) ? p.slice() : p);

/** createObjectStore's / createIndex's keyPath argument: sequences become string arrays, anything else a string. */
export function normalizeKeyPath(p) {
  if (p === null || p === undefined) return p ?? null;
  if (typeof p === "object" && typeof p[Symbol.iterator] === "function" && typeof p !== "string") return Array.from(p, String);
  return String(p);
}

const NONE = Symbol("no value");

function evaluatePart(value, path) {
  if (path === "") return value;
  for (const id of path.split(".")) {
    if (typeof value === "string" && id === "length") value = value.length;
    else if (Array.isArray(value) && id === "length") value = value.length;
    else if (isBlobLike(value) && (id === "size" || id === "type")) value = value[id];
    else if (isFileLike(value) && (id === "name" || id === "lastModified")) value = value[id];
    else {
      if (typeof value !== "object" || value === null) return NONE;
      if (!Object.prototype.hasOwnProperty.call(value, id)) return NONE;
      value = value[id];
    }
  }
  return value;
}

const isBlobLike = (v) => typeof v === "object" && v !== null && (toString.call(v) === "[object Blob]" || toString.call(v) === "[object File]");
const isFileLike = (v) => typeof v === "object" && v !== null && toString.call(v) === "[object File]";

/** "Extract a key from a value using a key path": an encoding, null (invalid), or NONE (no value). */
export function extractKey(value, path) {
  if (Array.isArray(path)) {
    let s = "e";
    for (const p of path) {
      const v = evaluatePart(value, p);
      if (v === NONE) return null;
      const k = encodeKey(v);
      if (k === null) return null;
      s += k;
    }
    return s + "\x01";
  }
  const v = evaluatePart(value, path);
  if (v === NONE) return NONE;
  return encodeKey(v);
}
export { NONE as NO_VALUE };

/** An index's keys for a record value: [] when it has none (multiEntry: each distinct valid item of an array). */
export function indexKeys(value, path, multiEntry) {
  if (!multiEntry || Array.isArray(path)) {
    const k = extractKey(value, path);
    return typeof k === "string" ? [k] : [];
  }
  const v = evaluatePart(value, path);
  if (v === NONE) return [];
  if (!Array.isArray(v)) { const k = encodeKey(v); return k === null ? [] : [k]; }
  const out = new Set();
  for (let i = 0; i < v.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(v, i)) continue;
    const k = encodeKey(v[i]);
    if (k !== null) out.add(k);
  }
  return [...out];
}

/** "Check that a key could be injected into a value". */
export function canInject(value, path) {
  const ids = path.split(".");
  ids.pop();
  for (const id of ids) {
    if (typeof value !== "object" || value === null) return false;
    if (!Object.prototype.hasOwnProperty.call(value, id)) return true;
    value = value[id];
  }
  return typeof value === "object" && value !== null;
}

/** "Inject a key into a value using a key path" (canInject held). */
export function injectKey(value, key, path) {
  const ids = path.split(".");
  const last = ids.pop();
  for (const id of ids) {
    if (!Object.prototype.hasOwnProperty.call(value, id)) value[id] = {};
    value = value[id];
  }
  Object.defineProperty(value, last, { value: key, writable: true, enumerable: true, configurable: true });
}
