// FileReader (File API §6) and object URLs (§8: URL.createObjectURL / revokeObjectURL) for picked files and Blobs: an
// upload form's preview (`reader.readAsDataURL(file)` → `<img src>`, or `URL.createObjectURL(file)`). Native resolves a
// `blob:` URL to a file of its own in the app's caches until revoked (ios/Runtime/JS/Web/NNBlobURLs.swift, android
// …/js/NNBlobURLs.kt): a link to a picked file's copy, or the Blob's bytes written there once. JS keeps the Blob too
// (blob.js objectURLs), which fetch() and XMLHttpRequest of the URL read (fetch.js).
import { DOMException, Event, EventTarget, defineEventHandlers } from "./events.js";
import { blobBytes, blobPath, objectURLs } from "./blob.js";
import { decodeUTF8 } from "./encoding.js";

const g = globalThis;
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function base64(u) {
  let out = "";
  for (let i = 0; i < u.length; i += 3) {
    const n = (u[i] << 16) | ((u[i + 1] ?? 0) << 8) | (u[i + 2] ?? 0);
    out += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < u.length ? B64[(n >> 6) & 63] : "=") + (i + 2 < u.length ? B64[n & 63] : "=");
  }
  return out;
}
const latin1 = (u) => { let s = ""; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return s; };

export class ProgressEvent extends Event {
  constructor(type, init = {}) {
    if (arguments.length === 0) throw new TypeError("Failed to construct 'ProgressEvent': 1 argument required, but only 0 present.");
    super(type, init);
    this.lengthComputable = !!init.lengthComputable;
    this.loaded = init.loaded ?? 0;
    this.total = init.total ?? 0;
  }
  get [Symbol.toStringTag]() { return "ProgressEvent"; }
}

const EMPTY = 0, LOADING = 1, DONE = 2;
export class FileReader extends EventTarget {
  #run = 0;
  constructor() { super(); this.readyState = EMPTY; this.result = null; this.error = null; }
  readAsArrayBuffer(blob) { this.#read(blob, (u) => u.slice().buffer); }
  readAsBinaryString(blob) { this.#read(blob, latin1); }
  readAsText(blob) { this.#read(blob, (u) => decodeUTF8(u)); } // UTF-8 (the encoding argument's other labels: not yet)
  readAsDataURL(blob) { this.#read(blob, (u) => `data:${blob.type || "application/octet-stream"};base64,${base64(u)}`); }
  abort() {
    if (this.readyState !== LOADING) return;
    this.#run++;
    this.readyState = DONE;
    this.result = null;
    this.#fire("abort");
    this.#fire("loadend");
  }
  #read(blob, convert) {
    if (!(blob instanceof g.Blob)) throw new TypeError("FileReader: the argument is not a Blob");
    if (this.readyState === LOADING) throw new DOMException("The object is already busy reading Blobs.", "InvalidStateError");
    this.readyState = LOADING;
    this.result = null;
    this.error = null;
    const run = ++this.#run, total = blob.size;
    // Chrome's events (as the spec's read operation): loadstart and progress while LOADING with no result, then DONE,
    // the result, load and loadend; each with the Blob's size as total (lengthComputable)
    queueMicrotask(() => run === this.#run && this.#fire("loadstart", 0, total));
    blob.bytes().then((u) => {
      if (run !== this.#run) return;
      setTimeout(() => { // a task, as the spec's reads: after loadstart's handlers
        if (run !== this.#run) return;
        this.#fire("progress", u.length, total);
        if (run !== this.#run) return; // aborted by a progress handler
        this.readyState = DONE;
        try { this.result = convert(u); } catch (e) { this.error = e; this.#fire("error", u.length, total); this.#fire("loadend", u.length, total); return; }
        this.#fire("load", u.length, total);
        this.#fire("loadend", u.length, total);
      }, 0);
    }, (e) => {
      if (run !== this.#run) return;
      this.readyState = DONE;
      this.error = new DOMException(String(e?.message ?? e), "NotReadableError");
      this.#fire("error", 0, total);
      this.#fire("loadend", 0, total);
    });
  }
  #fire(type, loaded = 0, total) {
    this.dispatchEvent(new ProgressEvent(type, { lengthComputable: total !== undefined, loaded, total: total ?? 0 }));
  }
}
FileReader.EMPTY = EMPTY; FileReader.LOADING = LOADING; FileReader.DONE = DONE;
defineEventHandlers(FileReader.prototype, ["loadstart", "progress", "load", "abort", "error", "loadend"]);

/** URL.createObjectURL: `blob:<origin>/<uuid>`, which native reads from the picked file / recorded clip or the Blob's
 *  bytes (iOS names the file by the Blob's type: AVPlayer plays no file without an extension). */
export function createObjectURL(obj) {
  if (!(obj instanceof g.Blob)) throw new TypeError("URL.createObjectURL: the argument is not a Blob");
  const origin = g.location?.origin && g.location.origin !== "null" ? g.location.origin : "null";
  const url = `blob:${origin}/${g.__nnWeb.randomUUID()}`;
  const path = blobPath(obj);
  g.__nnWeb.blobURL(url, path ?? "", path ? new Uint8Array(0) : blobBytes(obj) ?? new Uint8Array(0), obj.type);
  objectURLs.set(url, obj);
  return url;
}
export function revokeObjectURL(url) {
  url = String(url);
  objectURLs.delete(url);
  g.__nnWeb.revokeBlobURL(url);
}
