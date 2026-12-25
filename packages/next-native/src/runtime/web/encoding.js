// TextEncoder / TextDecoder (UTF-8; decoding and encoding run natively, JSC has no JIT for JS loops on iOS),
// atob / btoa (forgiving-base64, HTML Standard) and the byte helpers fetch and Blob share.
import { DOMException } from "./events.js";

const native = () => globalThis.__nnWeb;

/** Any BufferSource as a Uint8Array view over the same memory. */
export function bytesOf(source) {
  if (source instanceof Uint8Array) return source;
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  if (ArrayBuffer.isView(source)) return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  throw new TypeError("The provided value is not of type '(ArrayBuffer or ArrayBufferView)'");
}

export function concatBytes(chunks) {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}

export const encodeUTF8 = (s) => native().utf8Encode(String(s));
export const decodeUTF8 = (bytes) => native().utf8Decode(bytes, false, false);

export class TextEncoder {
  get encoding() { return "utf-8"; }
  encode(input = "") { return encodeUTF8(input); }
  encodeInto(source, destination) {
    const bytes = encodeUTF8(source);
    // whole code points only: never split a multi-byte sequence at the end
    let written = Math.min(bytes.length, destination.length);
    while (written > 0 && written < bytes.length && (bytes[written] & 0xc0) === 0x80) written--;
    destination.set(bytes.subarray(0, written));
    let read = 0;
    for (let i = 0; i < written; ) {
      const b = bytes[i];
      const n = b < 0x80 ? 1 : b < 0xe0 ? 2 : b < 0xf0 ? 3 : 4;
      read += n === 4 ? 2 : 1; // UTF-16 code units
      i += n;
    }
    return { read, written };
  }
  get [Symbol.toStringTag]() { return "TextEncoder"; }
}

const LABELS = new Set(["utf-8", "utf8", "unicode-1-1-utf-8", "unicode11utf8", "unicode20utf8", "x-unicode20utf8"]);

export class TextDecoder {
  #fatal;
  #ignoreBOM;
  #pending = null; // the bytes of a code point split across stream chunks
  #started = false;

  constructor(label = "utf-8", options = {}) {
    if (!LABELS.has(String(label).trim().toLowerCase())) throw new RangeError(`The encoding label provided ('${label}') is not supported.`);
    this.#fatal = !!options.fatal;
    this.#ignoreBOM = !!options.ignoreBOM;
  }
  get encoding() { return "utf-8"; }
  get fatal() { return this.#fatal; }
  get ignoreBOM() { return this.#ignoreBOM; }

  decode(input, options = {}) {
    let bytes = input === undefined ? new Uint8Array(0) : bytesOf(input);
    if (this.#pending) {
      bytes = concatBytes([this.#pending, bytes]);
      this.#pending = null;
    }
    if (options.stream) {
      const keep = incompleteTail(bytes);
      if (keep) {
        this.#pending = bytes.slice(bytes.length - keep);
        bytes = bytes.subarray(0, bytes.length - keep);
      }
    }
    const text = native().utf8Decode(bytes, this.#fatal, this.#ignoreBOM || this.#started);
    // a BOM is only stripped at the start of a stream
    this.#started = !!options.stream && (this.#started || bytes.length > 0);
    if (text === null) throw new TypeError("The encoded data was not valid for encoding utf-8");
    return text;
  }
  get [Symbol.toStringTag]() { return "TextDecoder"; }
}

/** Number of trailing bytes that start a multi-byte sequence the chunk does not complete. */
function incompleteTail(bytes) {
  for (let back = 1; back <= Math.min(3, bytes.length); back++) {
    const b = bytes[bytes.length - back];
    if ((b & 0xc0) === 0x80) continue; // continuation byte: keep looking for the lead
    const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
    return need > back ? back : 0;
  }
  return 0;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_INDEX = new Map(Array.from(B64, (c, i) => [c, i]));
const B64_CODES = new Uint8Array(128);
for (let i = 0; i < 64; i++) B64_CODES[B64.charCodeAt(i)] = i;

export function btoa(data) {
  if (arguments.length === 0) throw new TypeError("btoa: 1 argument required");
  const s = String(data);
  let out = "";
  for (let i = 0; i < s.length; i += 3) {
    const a = s.charCodeAt(i), b = s.charCodeAt(i + 1), c = s.charCodeAt(i + 2);
    if (a > 255 || b > 255 || c > 255) throw new DOMException("The string contains characters outside of the Latin1 range.", "InvalidCharacterError");
    const n = (a << 16) | ((b || 0) << 8) | (c || 0);
    out += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < s.length ? B64[(n >> 6) & 63] : "=") + (i + 2 < s.length ? B64[n & 63] : "=");
  }
  return out;
}

/** Forgiving-base64 decode to bytes (data: URLs; megabytes without a string per byte), null when not base64. */
export function base64Bytes(data) {
  let s = String(data).replace(/[\t\n\f\r ]/g, "");
  if (s.length % 4 === 0) s = s.replace(/==?$/, "");
  if (s.length % 4 === 1 || /[^A-Za-z0-9+/]/.test(s)) return null;
  const out = new Uint8Array((s.length * 3) >> 2);
  let buffer = 0, bits = 0, at = 0;
  for (let i = 0; i < s.length; i++) {
    buffer = ((buffer << 6) | B64_CODES[s.charCodeAt(i)]) & 0xffffff;
    bits += 6;
    if (bits >= 8) { bits -= 8; out[at++] = (buffer >> bits) & 255; }
  }
  return out;
}

export function atob(data) {
  if (arguments.length === 0) throw new TypeError("atob: 1 argument required");
  let s = String(data).replace(/[\t\n\f\r ]/g, "");
  if (s.length % 4 === 0) s = s.replace(/==?$/, "");
  if (s.length % 4 === 1 || /[^A-Za-z0-9+/]/.test(s)) throw new DOMException("The string is not correctly encoded.", "InvalidCharacterError");
  let out = "", buffer = 0, bits = 0;
  for (const ch of s) {
    buffer = (buffer << 6) | B64_INDEX.get(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((buffer >> bits) & 255);
    }
  }
  return out;
}
