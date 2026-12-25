// The Origin Private File System (File System Standard): navigator.storage.getDirectory() and its handles, as a window
// has them in Chrome 157 (WPT fs/ is the measure). Files are real files in the app's
// storage next to IndexedDB's (iOS Application Support/next-native/opfs, Android filesDir/next-native/opfs).
//   * Handles are locators (kind + path from the root); `move()` changes the handle it is called on, as Chrome.
//   * createWritable() writes into a swap file (copied from the file with keepExistingData) that close() renames over
//     the file: other readers see the old contents until then, abort() or an error drops it. A writable holds a lock
//     on its file (shared between 'siloed' writables, alone for mode 'exclusive'): removing or moving the file, or a
//     directory above it, fails with NoModificationAllowedError meanwhile.
//   * getFile() is a snapshot: its bytes are read on first use, NotFoundError if the file went, NotReadableError if it
//     changed since.
//   * Names on disk: every byte but [a-z0-9._ -] percent-encoded, so names are case- and normalization-sensitive as in
//     Chrome on any file system (APFS is neither). Names of any length, as Chrome: one longer than 48 bytes once
//     encoded is stored as "~" + a 106-bit hash of it, and its name in the directory's index file "~" (one JSON line
//     per name, appended when the entry is made, read only to list a directory holding such names). Every component
//     then fits NAME_MAX and a path stays far below iOS's 1024-byte PATH_MAX (12 levels of 100-character names: 600 B).
//   * No createSyncAccessHandle (dedicated workers only; the runtime has none), no getUniqueId (not in Chrome).
// Native (__nnWeb.opfs(op, path, path2, number, bytes)), paths relative to the storage directory ("opfs/…" or
// "opfs-swap/…"): "stat" → "" | "d" | "f <size> <mtime ms>"; "list" → JSON [[name, "f" | "d"], …] | ""; "mkdir",
// "touch" (an empty file unless it exists), "remove" (number 1: recursive), "move" (rename, replacing a file),
// "copy", "write" (bytes at offset number), "truncate" (to number) → "" or an error ("NotFound", "NotEmpty", or a
// message); "read" → bytes | null; "usage" → the bytes under opfs/ as a string. iOS NNWebFileSystem.swift, Android
// js/NNFileSystem.kt.
import { DOMException } from "./events.js";
import { decodeUTF8, encodeUTF8, bytesOf } from "./encoding.js";
import { blobBytes, lazyBlob } from "./blob.js";
import { WritableStream } from "./streams.js";

const g = globalThis;
const KEY = Symbol("internal");
const illegal = () => new TypeError("Illegal constructor");
const native = (op, a = "", b = "", n = 0, bytes = null) => g.__nnWeb.opfs(op, a, b, n, bytes);

const MESSAGES = {
  NotFoundError: "A requested file or directory could not be found at the time an operation was processed.",
  TypeMismatchError: "The path supplied exists, but was not an entry of requested type.",
  InvalidModificationError: "The object can not be modified in this way.",
  NoModificationAllowedError: "An attempt was made to write to a file or directory which could not be modified due to the state of the underlying filesystem.",
  NotReadableError: "The requested file could not be read, typically due to permission problems that have occurred after a reference to a file was acquired.",
  InvalidStateError: "An operation that depends on state cached in an interface object was made but the state had changed since it was read from disk.",
};
const error = (name) => new DOMException(MESSAGES[name], name);

// ---- paths ---------------------------------------------------------------------------------------------------------

const SAFE = /^[a-z0-9._ -]$/;
function encodeName(name) {
  let out = "";
  for (const ch of name) {
    if (SAFE.test(ch)) { out += ch; continue; }
    for (const b of encodeUTF8(ch)) out += "%" + (b < 16 ? "0" : "") + b.toString(16).toUpperCase();
  }
  return out;
}
function decodeName(disk) {
  if (!disk.includes("%")) return disk;
  const bytes = [];
  for (let i = 0; i < disk.length; i++) {
    if (disk[i] === "%") { bytes.push(parseInt(disk.slice(i + 1, i + 3), 16)); i += 2; } else bytes.push(disk.charCodeAt(i));
  }
  return decodeUTF8(new Uint8Array(bytes));
}
/** cyrb53 (a 53-bit string hash), twice with other seeds: 106 bits, a collision far beyond any app's names. */
function hash53(s, seed) {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}
const LONG = 48; // encoded bytes; "~" is never in an encoded name, so "~…" cannot collide with one
function diskName(name) {
  const encoded = encodeName(name);
  return encoded.length <= LONG ? encoded : "~" + hash53(name, 1) + hash53(name, 2);
}
const diskPath = (path) => path.length ? "opfs/" + path.map(diskName).join("/") : "opfs";

/** A long name's line in its directory's index, before its entry is made (a crash between leaves a harmless line). */
function remember(path) {
  const name = path[path.length - 1], disk = diskName(name);
  if (disk[0] !== "~") return;
  const index = diskPath(path.slice(0, -1)) + "/~";
  if (readIndex(index).has(disk)) return;
  const s = native("stat", index);
  check(native("write", index, "", s ? Number(s.split(" ")[1]) : 0, encodeUTF8(JSON.stringify([disk, name]) + "\n")));
}
/** disk name → name, from a directory's index (lines a crash cut short are skipped). */
function readIndex(index) {
  const names = new Map();
  const bytes = native("read", index);
  if (bytes) for (const line of decodeUTF8(bytes).split("\n")) {
    try { const [disk, name] = JSON.parse(line); names.set(disk, name); } catch {}
  }
  return names;
}

function validName(name, method, iface) {
  name = String(name);
  if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\"))
    throw new TypeError(`Failed to execute '${method}' on '${iface}': Name is not allowed.`);
  return name;
}

/** "f" | "d" | null, and the file's size and modification time. */
function stat(path) {
  const s = native("stat", diskPath(path));
  if (!s) return null;
  if (s === "d") return { kind: "d" };
  const [, size, mtime] = s.split(" ");
  return { kind: "f", size: Number(size), mtime: Number(mtime) };
}
function check(result) {
  if (!result) return;
  if (result === "NotFound") throw error("NotFoundError");
  if (result === "NotEmpty") throw error("InvalidModificationError");
  throw new DOMException(result, "InvalidModificationError");
}
function ensureRoot() { if (!native("stat", "opfs")) check(native("mkdir", "opfs")); }
let swapsCleared = false;

// ---- locks ---------------------------------------------------------------------------------------------------------

const locks = new Map(); // disk path → { exclusive, count }
function lock(path, exclusive) {
  const key = diskPath(path);
  const held = locks.get(key);
  if (held && (held.exclusive || exclusive)) throw error("NoModificationAllowedError");
  if (held) held.count++; else locks.set(key, { exclusive, count: 1 });
  return () => {
    const l = locks.get(key);
    if (l && --l.count === 0) locks.delete(key);
  };
}
/** Is the entry at `path`, or one below it, locked? */
function locked(path) {
  const key = diskPath(path);
  for (const k of locks.keys()) if (k === key || k.startsWith(key + "/")) return true;
  return false;
}

// ---- handles -------------------------------------------------------------------------------------------------------

const PATH = Symbol("path");
const run = (fn) => new Promise((resolve) => resolve(fn())); // a promise, rejected by what fn throws

export class FileSystemHandle {
  constructor(key, path) {
    if (key !== KEY) throw illegal();
    this[PATH] = path;
  }
  get kind() { return this instanceof FileSystemDirectoryHandle ? "directory" : "file"; }
  get name() { return this[PATH].length ? this[PATH][this[PATH].length - 1] : ""; }
  isSameEntry(other) {
    return run(() => {
      if (!(other instanceof FileSystemHandle)) throw new TypeError("Failed to execute 'isSameEntry' on 'FileSystemHandle': parameter 1 is not of type 'FileSystemHandle'.");
      return other.kind === this.kind && other[PATH].length === this[PATH].length && other[PATH].every((n, i) => n === this[PATH][i]);
    });
  }
  /** remove({recursive}): the entry itself (Chrome; the root empties, recursive or not). */
  remove(options = {}) {
    return run(() => removeAt(this[PATH], this.kind, !!options?.recursive));
  }
  get [Symbol.toStringTag]() { return "FileSystemHandle"; }
}

function removeAt(path, kind, recursive) {
  if (!path.length) { // the root: its contents go (a fresh, empty file system for the next getDirectory)
    if (locked(path)) throw error("NoModificationAllowedError");
    ensureRoot();
    for (const [n] of JSON.parse(native("list", "opfs") || "[]")) check(native("remove", "opfs/" + n, "", 1));
    return;
  }
  const s = stat(path);
  if (!s || (kind && (s.kind === "d") !== (kind === "directory"))) throw error("NotFoundError");
  if (locked(path)) throw error("NoModificationAllowedError");
  // a directory holding only its long-name index ("~") is empty
  const empty = s.kind === "d" && !recursive && JSON.parse(native("list", diskPath(path)) || "[]").every(([n]) => n === "~");
  check(native("remove", diskPath(path), "", s.kind === "d" && (recursive || empty) ? 1 : 0));
}

export class FileSystemDirectoryHandle extends FileSystemHandle {
  getFileHandle(name, options = {}) {
    return run(() => {
      name = validName(name, "getFileHandle", "FileSystemDirectoryHandle");
      const path = [...this[PATH], name];
      if (stat(this[PATH])?.kind !== "d") throw error("NotFoundError");
      const s = stat(path);
      if (s?.kind === "d") throw error("TypeMismatchError");
      if (!s) {
        if (!options?.create) throw error("NotFoundError");
        remember(path);
        check(native("touch", diskPath(path)));
      }
      return new FileSystemFileHandle(KEY, path);
    });
  }
  getDirectoryHandle(name, options = {}) {
    return run(() => {
      name = validName(name, "getDirectoryHandle", "FileSystemDirectoryHandle");
      const path = [...this[PATH], name];
      if (stat(this[PATH])?.kind !== "d") throw error("NotFoundError");
      const s = stat(path);
      if (s?.kind === "f") throw error("TypeMismatchError");
      if (!s) {
        if (!options?.create) throw error("NotFoundError");
        remember(path);
        check(native("mkdir", diskPath(path)));
      }
      return new FileSystemDirectoryHandle(KEY, path);
    });
  }
  removeEntry(name, options = {}) {
    return run(() => {
      name = validName(name, "removeEntry", "FileSystemDirectoryHandle");
      if (stat(this[PATH])?.kind !== "d") throw error("NotFoundError");
      removeAt([...this[PATH], name], null, !!options?.recursive);
    });
  }
  /** The names from this directory down to `possibleDescendant`, or null when it is not below it. */
  resolve(possibleDescendant) {
    return run(() => {
      if (!(possibleDescendant instanceof FileSystemHandle)) throw new TypeError("Failed to execute 'resolve' on 'FileSystemDirectoryHandle': parameter 1 is not of type 'FileSystemHandle'.");
      const mine = this[PATH], theirs = possibleDescendant[PATH];
      if (theirs.length < mine.length || !mine.every((n, i) => n === theirs[i])) return null;
      return theirs.slice(mine.length);
    });
  }
  entries() { return iterate(this, (name, handle) => [name, handle]); }
  keys() { return iterate(this, (name) => name); }
  values() { return iterate(this, (name, handle) => handle); }
  [Symbol.asyncIterator]() { return this.entries(); }
  get [Symbol.toStringTag]() { return "FileSystemDirectoryHandle"; }
}

const DirectoryIteratorPrototype = {
  [Symbol.asyncIterator]() { return this; },
  get [Symbol.toStringTag]() { return "FileSystemDirectoryHandle AsyncIterator"; },
};
/** The directory's entries, listed on the first next() (the snapshot Chrome's iteration gives within one batch). */
function iterate(dir, shape) {
  let list = null;
  let at = 0;
  const it = Object.create(DirectoryIteratorPrototype);
  it.next = () => run(() => {
    if (!list) {
      const where = diskPath(dir[PATH]);
      const text = native("list", where);
      if (!text) throw error("NotFoundError");
      let index = null; // long names: read once, only when there are some ("~" itself is the index)
      list = [];
      for (const [disk, kind] of JSON.parse(text)) {
        const name = disk[0] !== "~" ? decodeName(disk) : disk.length > 1 ? (index ??= readIndex(where + "/~")).get(disk) : undefined;
        if (name !== undefined) list.push([name, kind]);
      }
    }
    if (at >= list.length) return { value: undefined, done: true };
    const [name, kind] = list[at++];
    const path = [...dir[PATH], name];
    const handle = kind === "d" ? new FileSystemDirectoryHandle(KEY, path) : new FileSystemFileHandle(KEY, path);
    return { value: shape(name, handle), done: false };
  });
  it.return = (value) => { list = []; return Promise.resolve({ value, done: true }); };
  return it;
}

export class FileSystemFileHandle extends FileSystemHandle {
  getFile() {
    return run(() => {
      const path = this[PATH];
      const s = stat(path);
      if (s?.kind !== "f") throw error("NotFoundError");
      const file = new g.File([], this.name, { type: typeOf(this.name), lastModified: s.mtime });
      const disk = diskPath(path);
      return lazyBlob(file, s.size, () => {
        const now = stat(path);
        if (now?.kind !== "f") throw error("NotFoundError");
        if (now.size !== s.size || now.mtime !== s.mtime) throw error("NotReadableError");
        const bytes = native("read", disk);
        if (!bytes) throw error("NotFoundError");
        return bytes;
      });
    });
  }
  /** move(name) | move(directory) | move(directory, name): renames or moves the file; this handle follows it (Chrome:
   *  files only). */
  move(destination, newName) {
    return run(() => {
      let dir = this[PATH].slice(0, -1);
      let name = this.name;
      if (destination instanceof FileSystemDirectoryHandle) {
        dir = destination[PATH];
        if (newName !== undefined) name = validName(newName, "move", "FileSystemFileHandle");
      } else name = validName(destination, "move", "FileSystemFileHandle");
      const from = this[PATH];
      const to = [...dir, name];
      if (stat(from)?.kind !== "f") throw error("NotFoundError");
      if (stat(dir)?.kind !== "d") throw error("NotFoundError");
      if (to.length === from.length && to.every((n, i) => n === from[i])) return;
      if (locked(from) || locked(to)) throw error("NoModificationAllowedError");
      if (stat(to)?.kind === "d") throw error("InvalidModificationError");
      remember(to);
      check(native("move", diskPath(from), diskPath(to)));
      this[PATH] = to;
    });
  }
  createWritable(options = {}) {
    return run(() => {
      const path = this[PATH];
      const mode = options?.mode === undefined ? "siloed" : String(options.mode);
      if (mode !== "siloed" && mode !== "exclusive")
        throw new TypeError(`Failed to execute 'createWritable' on 'FileSystemFileHandle': Failed to read the 'mode' property from 'FileSystemCreateWritableOptions': The provided value '${mode}' is not a valid enum value of type FileSystemWritableFileStreamMode.`);
      if (stat(path)?.kind !== "f") throw error("NotFoundError");
      const release = lock(path, mode === "exclusive");
      try {
        if (!swapsCleared) { swapsCleared = true; native("remove", "opfs-swap", "", 1); } // a killed app's leftovers
        if (!native("stat", "opfs-swap")) check(native("mkdir", "opfs-swap"));
        const swap = "opfs-swap/" + g.crypto.randomUUID();
        check(options?.keepExistingData ? native("copy", diskPath(path), swap) : native("touch", swap));
        return new FileSystemWritableFileStream(KEY, sink(path, swap, release));
      } catch (e) {
        release();
        throw e;
      }
    });
  }
  get [Symbol.toStringTag]() { return "FileSystemFileHandle"; }
}

// File.type from the extension, as Chrome 157 answers (net's well-known types and the platform's for md / bin)
const TYPES = {};
for (const [type, exts] of Object.entries({
  "text/plain": "txt text", "text/html": "html htm shtml shtm", "text/css": "css", "text/javascript": "js mjs", "text/csv": "csv",
  "text/xml": "xml", "text/markdown": "md", "application/json": "json", "application/pdf": "pdf", "application/zip": "zip",
  "application/gzip": "gz tgz", "application/wasm": "wasm", "application/xhtml+xml": "xhtml xht xhtm", "application/octet-stream": "bin",
  "application/epub+zip": "epub", "application/rtf": "rtf", "image/png": "png", "image/jpeg": "jpg jpeg jfif pjpeg pjp",
  "image/gif": "gif", "image/webp": "webp", "image/avif": "avif", "image/svg+xml": "svg svgz", "image/bmp": "bmp",
  "image/x-icon": "ico", "image/tiff": "tif tiff", "image/apng": "apng", "audio/mpeg": "mp3", "audio/wav": "wav",
  "audio/ogg": "ogg oga opus", "audio/flac": "flac", "audio/x-m4a": "m4a", "video/mp4": "mp4 m4v", "video/webm": "webm",
  "video/ogg": "ogv ogm", "video/mpeg": "mpeg mpg", "multipart/related": "mht mhtml", "font/woff": "woff",
})) for (const ext of exts.split(" ")) TYPES[ext] = type;
const typeOf = (name) => { const dot = name.lastIndexOf("."); return dot > 0 ? TYPES[name.slice(dot + 1).toLowerCase()] ?? "" : ""; };

// ---- writable streams ----------------------------------------------------------------------------------------------

const syntax = (what) => new DOMException(`Invalid params passed. ${what}`, "SyntaxError");
/** The bytes of a chunk: a string (UTF-8), a BufferSource or a Blob. */
async function chunkBytes(data) {
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) return bytesOf(data);
  if (data instanceof g.Blob) return blobBytes(data) ?? new Uint8Array(await data.arrayBuffer());
  if (data === null || data === undefined) throw new TypeError("Failed to execute 'write' on 'FileSystemWritableFileStream': The provided value is not of type '(ArrayBuffer or ArrayBufferView or Blob or USVString or WriteParams)'.");
  return encodeUTF8(String(data));
}

/** The underlying sink: writes go to `swap`, close() renames it over the file. */
function sink(path, swap, release) {
  let position = 0;
  let size = Number(native("stat", swap).split(" ")[1]) || 0;
  let done = false;
  const drop = () => {
    if (done) return;
    done = true;
    native("remove", swap, "", 0);
    release();
  };
  const position64 = (v) => { const n = Number(v); if (!Number.isFinite(n) || n < 0) throw new TypeError("Invalid position."); return Math.floor(n); };
  return {
    async write(chunk) {
      try {
        let data = chunk;
        if (chunk !== null && typeof chunk === "object" && !(chunk instanceof ArrayBuffer) && !ArrayBuffer.isView(chunk) && !(chunk instanceof g.Blob)) {
          const type = String(chunk.type);
          if (type === "seek") {
            if (chunk.position === undefined || chunk.position === null) throw syntax("seek requires a position.");
            position = position64(chunk.position);
            return;
          }
          if (type === "truncate") {
            if (chunk.size === undefined || chunk.size === null) throw syntax("truncate requires a size.");
            const n = position64(chunk.size);
            check(native("truncate", swap, "", n));
            size = n;
            if (position > size) position = size;
            return;
          }
          if (type !== "write") throw new TypeError(`Failed to execute 'write' on 'FileSystemWritableFileStream': The provided value '${type}' is not a valid enum value of type WriteCommandType.`);
          if (!("data" in chunk) || chunk.data === undefined) throw syntax("write requires data.");
          if (chunk.position !== undefined && chunk.position !== null) position = position64(chunk.position);
          data = chunk.data;
        }
        const bytes = await chunkBytes(data);
        if (bytes.byteLength) check(native("write", swap, "", position, bytes));
        else if (position > size) check(native("truncate", swap, "", position)); // an empty write past the end still extends it
        position += bytes.byteLength;
        if (position > size) size = position;
      } catch (e) {
        drop();
        throw e;
      }
    },
    close() {
      if (done) throw new TypeError("Cannot close a stream that has errored.");
      try {
        if (stat(path)?.kind !== "f") throw error("NotFoundError");
        check(native("move", swap, diskPath(path)));
        done = true;
        release();
      } catch (e) {
        drop();
        throw e;
      }
    },
    abort() { drop(); },
  };
}

function withWriter(stream, op) {
  if (stream.locked) return Promise.reject(new TypeError("Cannot write to a locked stream"));
  const writer = stream.getWriter();
  try { return op(writer); } finally { writer.releaseLock(); }
}

export class FileSystemWritableFileStream extends WritableStream {
  constructor(key, underlying) {
    if (key !== KEY) throw illegal();
    super(underlying);
  }
  write(data) { return withWriter(this, (w) => w.write(data)); }
  seek(position) { return withWriter(this, (w) => w.write({ type: "seek", position })); }
  truncate(size) { return withWriter(this, (w) => w.write({ type: "truncate", size })); }
  get [Symbol.toStringTag]() { return "FileSystemWritableFileStream"; }
}

// ---- entry points --------------------------------------------------------------------------------------------------

/** navigator.storage.getDirectory(). */
export function getDirectory() {
  return run(() => {
    if (!g.__nnWeb.opfs) throw new DOMException("The operation is not supported.", "SecurityError");
    ensureRoot();
    return new FileSystemDirectoryHandle(KEY, []);
  });
}

/** The bytes under the root (StorageManager.estimate); 0 without a file system (nothing is created). */
export const usage = () => (g.__nnWeb.opfs ? Number(native("usage", "opfs")) || 0 : 0);

/** Structured serialization (idb/value.js, clone.js): a handle as [kind, ...names] and back. */
export const handleRecord = (h) => [h.kind, ...h[PATH]];
export const handleFrom = ([kind, ...path]) =>
  kind === "directory" ? new FileSystemDirectoryHandle(KEY, path) : new FileSystemFileHandle(KEY, path);
