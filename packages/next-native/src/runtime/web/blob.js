// A minimal in-memory Blob (File API) for Response.blob() and Blob request bodies. Installed only when no Blob exists,
// so a fuller implementation (forms: File, FormData) can take over; fetch reads foreign Blobs via arrayBuffer().
import { bytesOf, concatBytes, decodeUTF8, encodeUTF8 } from "./encoding.js";
import { ReadableStream } from "./streams.js";

const BYTES = Symbol("bytes");

export class Blob {
  constructor(parts = [], options = {}) {
    const chunks = [];
    for (const part of parts) {
      if (part instanceof Blob) chunks.push(part[BYTES]);
      else if (part instanceof ArrayBuffer || ArrayBuffer.isView(part)) chunks.push(bytesOf(part).slice());
      else chunks.push(encodeUTF8(part));
    }
    this[BYTES] = chunks.length ? concatBytes(chunks) : new Uint8Array(0);
    const type = String(options.type ?? "");
    this.type = /^[\x20-\x7e]*$/.test(type) ? type.toLowerCase() : "";
  }
  get size() { return this[BYTES].byteLength; }
  slice(start = 0, end = this.size, contentType = "") {
    const blob = new Blob([], { type: contentType });
    blob[BYTES] = this[BYTES].slice(start, end);
    return blob;
  }
  async arrayBuffer() { return this[BYTES].slice().buffer; }
  async bytes() { return this[BYTES].slice(); }
  async text() { return decodeUTF8(this[BYTES]); }
  stream() {
    const bytes = this[BYTES];
    return new ReadableStream({ start(c) { if (bytes.byteLength) c.enqueue(bytes.slice()); c.close(); } });
  }
  get [Symbol.toStringTag]() { return "Blob"; }
}

const PATH = Symbol("path");

/** A Blob whose `size` bytes are read by `load()` on first use (a picked file: forms.js `input.files`); `path`: the
 *  file it is read from (an object URL points native at it: file-reader.js). */
export function lazyBlob(blob, size, load, path) {
  Object.defineProperty(blob, "size", { value: size, configurable: true });
  if (path) Object.defineProperty(blob, PATH, { value: path });
  Object.defineProperty(blob, BYTES, {
    configurable: true,
    get() { const bytes = load() || new Uint8Array(0); Object.defineProperty(this, BYTES, { value: bytes, writable: true }); return bytes; },
  });
  return blob;
}

/** The bytes of one of our Blobs without copying, or null for any other object. */
export const blobBytes = (blob) => blob?.[BYTES] ?? null;

/** The native file a picked file's bytes come from (lazyBlob), or null. */
export const blobPath = (blob) => blob?.[PATH] ?? null;

/** The object URLs alive (URL.createObjectURL until revokeObjectURL: file-reader.js), the File API's blob URL store:
 *  `blob:…` without its fragment → its Blob, which fetch() reads (fetch.js). Holds the Blob until revoked, as a browser. */
export const objectURLs = new Map();
