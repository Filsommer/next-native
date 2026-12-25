// FormData and File for the islands' JavaScriptCore context. `new FormData(form, submitter)` reads the form's
// fields from native through the collector forms.js registers.
//
// Blob, TextEncoder and TextDecoder are web/index.js's (native UTF-8): File extends that Blob, so the context has one
// Blob class, and fetch (web/fetch.js) and Server Actions (actions.js) read its bytes without copying. Like the other
// web APIs, File is defined on first access and nothing here touches Blob until a Blob is used, so its module stays
// unloaded at launch. An existing FormData or File is kept.
const g = globalThis;

let FileClass = null;
function fileClass() {
  return (FileClass ??= class File extends g.Blob {
    constructor(parts, name, options = {}) {
      super(parts, options);
      this.name = String(name);
      this.lastModified = options.lastModified ?? Date.now();
    }
    get [Symbol.toStringTag]() { return "File"; }
  });
}

// ---- FormData ---------------------------------------------------------------------------------------------------

let collect = null;
/** forms.js: `(form, submitter) -> [[name, value], …]` for `new FormData(form, submitter)`. */
export function setFormCollector(fn) { collect = fn; }

function entryValue(value, filename) {
  if (value === null || typeof value !== "object" || !(value instanceof g.Blob)) return String(value);
  if (value instanceof g.File && filename === undefined) return value;
  return new g.File([value], filename ?? (value instanceof g.File ? value.name : "blob"), { type: value.type });
}

class FormData {
  constructor(form, submitter) {
    this.list = [];
    if (form === undefined) return;
    if (!collect) throw new TypeError("FormData: forms are not available");
    for (const [name, value] of collect(form, submitter)) this.list.push([name, entryOf(value)]);
  }
  append(name, value, filename) { this.list.push([String(name), entryValue(value, filename)]); }
  set(name, value, filename) {
    name = String(name);
    const i = this.list.findIndex((e) => e[0] === name);
    const entry = [name, entryValue(value, filename)];
    if (i < 0) { this.list.push(entry); return; }
    this.list[i] = entry;
    this.list = this.list.filter((e, j) => j <= i || e[0] !== name);
  }
  get(name) { const e = this.list.find((x) => x[0] === String(name)); return e ? e[1] : null; }
  getAll(name) { return this.list.filter((x) => x[0] === String(name)).map((x) => x[1]); }
  has(name) { return this.list.some((x) => x[0] === String(name)); }
  delete(name) { this.list = this.list.filter((x) => x[0] !== String(name)); }
  forEach(fn, thisArg) { for (const [k, v] of this.list) fn.call(thisArg, v, k, this); }
  *entries() { yield* this.list.map((e) => [e[0], e[1]]); }
  *keys() { for (const e of this.list) yield e[0]; }
  *values() { for (const e of this.list) yield e[1]; }
  [Symbol.iterator]() { return this.entries(); }
  get [Symbol.toStringTag]() { return "FormData"; }
}

/** A file input's `files` (File API §5.2): its files by index, `length`, `item(i)`, iterable; not an Array, as in Chrome
 *  (`files instanceof FileList`: react-hook-form's file values, @mantine/hooks' useFileDialog). Not constructible from
 *  JS (Chrome: "Illegal constructor"). */
const OWN = Symbol("FileList");
export class FileList {
  constructor(files, key) {
    if (key !== OWN) throw new TypeError("Illegal constructor");
    files.forEach((f, i) => { this[i] = f; });
    Object.defineProperty(this, "length", { value: files.length, enumerable: false });
  }
  item(i) { return this[i] ?? null; }
  *[Symbol.iterator]() { for (let i = 0; i < this.length; i++) yield this[i]; }
  get [Symbol.toStringTag]() { return "FileList"; }
}
export const fileList = (files) => new FileList(files, OWN);

/** A file a native file input picked (`{path, name, type, size, lastModified}`; path "": none chosen, an empty file),
 *  its bytes read from the app's caches on first use (__nnWeb.readFile). */
export function nativeFile({ path, name, type, size, lastModified }) {
  const file = new g.File([], name, { type, lastModified });
  return path ? require("./blob.js").lazyBlob(file, size, () => g.__nnWeb.readFile(path), path) : file;
}
/** An entry from native: a string, or `{$file}`. */
export const entryOf = (v) => (v !== null && typeof v === "object" && v.$file ? nativeFile(v.$file) : v);

/** The bytes of a Blob (for the native transport), without copying; null for a Blob that is not web/blob.js's. */
export const blobBytes = (blob) => require("./blob.js").blobBytes(blob);

const define = (name, value) => Object.defineProperty(g, name, { value, writable: true, configurable: true });
if (!("FormData" in g)) define("FormData", FormData);
if (!("File" in g)) {
  Object.defineProperty(g, "File", {
    configurable: true,
    get() { const value = fileClass(); define("File", value); return value; },
    set(value) { define("File", value); },
  });
}
