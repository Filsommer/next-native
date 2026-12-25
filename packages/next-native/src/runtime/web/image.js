// window.Image for islands: the loading half of an <img> outside a document. Radix Avatar, sidebars and galleries
// preload a picture with `new Image()` and render their <img> once it loaded. Setting `src` asks native for the
// picture's natural size (__nnWeb.imageSize(src, callback): the runtime's image loader, which takes a root-relative
// source from the bundle's public/ files like an <img>, and answers "<width> <height>" in image pixels or an error);
// then `load`, or `error` when it is no picture, fire as a task, as in a browser, with `complete` and
// `naturalWidth`/`naturalHeight` as an HTMLImageElement has them. A picture loaded once is complete as soon as its
// `src` is set again (the document's list of available images). There are no pixels: nothing draws it (a canvas is
// a DOM use, compiler/dom.ts).
import { DOMException, Event, EventTarget, defineEventHandlers } from "./events.js";
import { nativeAsync } from "./window.js";

const g = globalThis;
const available = new Map(); // absolute URL -> [width, height]
const states = new WeakMap(); // image -> {url, state: "empty" | "loading" | "loaded" | "broken", width, height, request, attributes, waiting}
const REFLECTED = ["alt", "decoding", "loading", "referrerPolicy", "sizes", "srcset", "fetchPriority", "useMap"];

const internal = (img) => states.get(img);

function fire(img, type) {
  const e = new Event(type);
  e.isTrusted = true;
  img.dispatchEvent(e);
}

function settle(img, s, request, size) {
  if (s.request !== request) return; // another src since
  s.state = size ? "loaded" : "broken";
  s.width = size ? size[0] : 0;
  s.height = size ? size[1] : 0;
  for (const w of s.waiting.splice(0)) size ? w.resolve() : w.reject(new DOMException("The source image cannot be decoded.", "EncodingError"));
  fire(img, size ? "load" : "error");
}

// HTML's "update the image data": an empty src fails, an available picture completes now (its load event still a
// task), any other is asked for
function update(img) {
  const s = internal(img);
  const request = ++s.request;
  const raw = s.attributes.src;
  s.width = s.height = 0;
  if (raw == null || raw === "") {
    s.url = "";
    s.state = raw == null ? "empty" : "broken";
    if (raw != null) setTimeout(() => settle(img, s, request, null), 0);
    return;
  }
  let url;
  try { url = new URL(raw, g.location && g.location.href).href; } catch { url = ""; }
  s.url = url;
  const known = url && available.get(url);
  if (known) {
    s.state = "loaded";
    [s.width, s.height] = known;
    setTimeout(() => settle(img, s, request, known), 0);
    return;
  }
  s.state = "loading";
  if (!url) return void setTimeout(() => settle(img, s, request, null), 0);
  // the server's own files go as root-relative paths: native resolves them like an <img> (bundled public/ files)
  const origin = g.location && g.location.origin;
  const src = origin && url.startsWith(origin + "/") ? url.slice(origin.length) : url;
  nativeAsync((id) => g.__nnWeb.imageSize(src, id)).then(
    (answer) => {
      const size = String(answer).split(" ").map(Number);
      available.set(url, size);
      settle(img, s, request, size);
    },
    () => settle(img, s, request, null),
  );
}

export class HTMLImageElement extends EventTarget {
  constructor() {
    super();
    states.set(this, { url: "", state: "empty", width: 0, height: 0, request: 0, attributes: {}, waiting: [] });
  }
  get src() { return internal(this).url ? internal(this).url : internal(this).attributes.src ?? ""; }
  set src(v) { this.setAttribute("src", v); }
  get currentSrc() { const s = internal(this); return s.state === "empty" ? "" : s.url; }
  get complete() { const s = internal(this); return s.state !== "loading"; }
  get naturalWidth() { return internal(this).width; }
  get naturalHeight() { return internal(this).height; }
  // not rendered: the attribute, else the natural size
  get width() { const a = internal(this).attributes.width; return a != null ? Number.parseInt(a, 10) || 0 : this.naturalWidth; }
  set width(v) { this.setAttribute("width", String(v >>> 0)); }
  get height() { const a = internal(this).attributes.height; return a != null ? Number.parseInt(a, 10) || 0 : this.naturalHeight; }
  set height(v) { this.setAttribute("height", String(v >>> 0)); }
  get crossOrigin() { const a = internal(this).attributes.crossorigin; return a == null ? null : a === "use-credentials" ? a : "anonymous"; }
  set crossOrigin(v) { v == null ? this.removeAttribute("crossorigin") : this.setAttribute("crossorigin", v); }
  get tagName() { return "IMG"; }
  get nodeName() { return "IMG"; }
  get localName() { return "img"; }
  get nodeType() { return 1; }
  get isConnected() { return false; }
  getAttribute(name) { const v = internal(this).attributes[String(name).toLowerCase()]; return v == null ? null : v; }
  hasAttribute(name) { return this.getAttribute(name) !== null; }
  setAttribute(name, value) {
    const n = String(name).toLowerCase();
    internal(this).attributes[n] = String(value);
    if (n === "src") update(this);
  }
  removeAttribute(name) {
    const n = String(name).toLowerCase();
    delete internal(this).attributes[n];
    if (n === "src") update(this);
  }
  decode() {
    const s = internal(this);
    if (s.state === "loaded") return Promise.resolve();
    if (s.state !== "loading") return Promise.reject(new DOMException("The source image cannot be decoded.", "EncodingError"));
    return new Promise((resolve, reject) => s.waiting.push({ resolve, reject }));
  }
  get [Symbol.toStringTag]() { return "HTMLImageElement"; }
}
for (const name of REFLECTED) {
  const attr = name.toLowerCase();
  Object.defineProperty(HTMLImageElement.prototype, name, {
    configurable: true,
    enumerable: true,
    get() { return this.getAttribute(attr) ?? ""; },
    set(v) { this.setAttribute(attr, v); },
  });
}
defineEventHandlers(HTMLImageElement.prototype, ["load", "error"]);

/** `new Image(width?, height?)`: an HTMLImageElement, as the HTML named constructor makes it. */
export function Image(width, height) {
  if (!new.target) throw new TypeError("Failed to construct 'Image': Please use the 'new' operator");
  const img = new HTMLImageElement();
  if (width !== undefined) img.width = width;
  if (height !== undefined) img.height = height;
  return img;
}
Image.prototype = HTMLImageElement.prototype;
