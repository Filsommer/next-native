// BarcodeDetector (the Shape Detection API, WICG) on still images, as Chrome 158 runs it:
// `new BarcodeDetector({ formats })`, `BarcodeDetector.getSupportedFormats()`, `detect(source)` → DetectedBarcode
// dictionaries ({ boundingBox: DOMRectReadOnly, cornerPoints: [{x, y}] clockwise from the top left, format, rawValue }),
// in the source's pixels (an <img>'s natural size, EXIF orientation applied). Sources: an <img> element or `new Image()`
// (its src, read again by native), an ImageBitmap (below), and a Blob / File (a picked photo, `fetch(photo.uri)`'s
// blob): Chrome rejects a Blob ("Unsupported source."), so code that runs in both detects `await createImageBitmap(file)`.
// No live video, canvas or ImageData (no pixels in islands).
// `createImageBitmap(blob | img | bitmap [, sx, sy, sw, sh] [, { resizeWidth, resizeHeight }])` gives the minimal
// ImageBitmap this needs: its width / height (the picture's header, read by __nnWeb.imageSize) and close(); the crop and
// the resize apply to the detected coordinates. There is nothing else to draw it on.
// Native (__nnWeb.barcode): barcode("formats") → the supported formats, comma-separated ("" where the shell has no
// decoder: an Android release build whose code never named BarcodeDetector, then detect() rejects as Chrome without its
// detection service); barcode("detect", json {url | path, formats, crop}, bytes | null, callbackId) resolves a JSON
// array of {v: rawValue, f: format, b: [x, y, width, height], c: [x1, y1 … x4, y4]} or rejects with a DOMException name.
// iOS ios/Runtime/JS/Web/iOS/NNBarcodeDetector.swift (Vision), Android android/barcode/NNBarcodeDetector.kt (ZXing).
import { DOMException } from "./events.js";
import { nativeAsync } from "./window.js";
import { blobBytes, blobPath } from "./blob.js";

const g = globalThis;
const KEY = Symbol("internal");
// the BarcodeFormat enum
const FORMATS = ["aztec", "code_128", "code_39", "code_93", "codabar", "data_matrix", "ean_13", "ean_8", "itf", "pdf417", "qr_code", "unknown", "upc_a", "upc_e"];
const SOURCES = "(Blob or HTMLCanvasElement or HTMLImageElement or HTMLVideoElement or ImageBitmap or ImageData or OffscreenCanvas or SVGImageElement or VideoFrame)";
const UNAVAILABLE = "Barcode detection service unavailable.";
const native = (...args) => g.__nnWeb.barcode(...args);
const supported = () => String(native("formats") ?? "").split(",").filter(Boolean);

const construct = (msg) => `Failed to construct 'BarcodeDetector': ${msg}`;
const detectFail = (msg) => `Failed to execute 'detect' on 'BarcodeDetector': ${msg}`;
const bitmapFail = (msg) => `Failed to execute 'createImageBitmap' on 'Window': ${msg}`;

/** What native reads a source from: {url} (an <img>'s src: the server's own files root-relative, as image.js sends
 *  them), {path} (a picked file) or {bytes}; with the crop and the scale an ImageBitmap adds. */
function imageSource(img) {
  const raw = img.currentSrc || img.getAttribute?.("src");
  if (!raw) return null;
  let url;
  try { url = new URL(raw, g.location && g.location.href).href; } catch { return null; }
  const origin = g.location && g.location.origin;
  return { url: origin && url.startsWith(origin + "/") ? url.slice(origin.length) : url };
}
const blobSource = (blob) => { const path = blobPath(blob); return path ? { path } : { bytes: blobBytes(blob) ?? new Uint8Array(0) }; };
const isImage = (x) => x != null && typeof x === "object" && x.localName === "img";
const isOtherSource = (x) => x != null && typeof x === "object" && /^(canvas|video|image)$/.test(x.localName ?? "");

/** The boundingBox's DOMRectReadOnly (Geometry Interfaces; no global of its own here: nothing else makes one). */
class DOMRectReadOnly {
  #x; #y; #w; #h;
  constructor(x = 0, y = 0, width = 0, height = 0) { this.#x = +x; this.#y = +y; this.#w = +width; this.#h = +height; }
  get x() { return this.#x; }
  get y() { return this.#y; }
  get width() { return this.#w; }
  get height() { return this.#h; }
  get top() { return Math.min(this.#y, this.#y + this.#h); }
  get right() { return Math.max(this.#x, this.#x + this.#w); }
  get bottom() { return Math.max(this.#y, this.#y + this.#h); }
  get left() { return Math.min(this.#x, this.#x + this.#w); }
  toJSON() { return { x: this.x, y: this.y, width: this.width, height: this.height, top: this.top, right: this.right, bottom: this.bottom, left: this.left }; }
  get [Symbol.toStringTag]() { return "DOMRectReadOnly"; }
}

function detectIn(source, formats) {
  const { bytes, scale = [1, 1], ...where } = source;
  return nativeAsync((id) => native("detect", JSON.stringify({ ...where, formats }), bytes ?? null, id)).then((json) => JSON.parse(json).map((r) => {
    const [x, y, w, h] = r.b, [sx, sy] = scale;
    const box = new DOMRectReadOnly(x * sx, y * sy, w * sx, h * sy);
    const cornerPoints = [];
    for (let i = 0; i + 1 < r.c.length; i += 2) cornerPoints.push({ x: r.c[i] * sx, y: r.c[i + 1] * sy });
    return { boundingBox: box, cornerPoints, format: r.f, rawValue: r.v };
  }));
}

export class BarcodeDetector {
  #formats;
  constructor(options = undefined) { // (length 0, as Chrome's: the dictionary is optional)
    if (options !== undefined && options !== null && typeof options !== "object" && typeof options !== "function")
      throw new TypeError(construct("The provided value is not of type 'BarcodeDetectorOptions'."));
    const raw = options?.formats;
    if (raw === undefined) { this.#formats = []; return; }
    const read = (msg) => new TypeError(construct(`Failed to read the 'formats' property from 'BarcodeDetectorOptions': ${msg}`));
    if (raw === null || typeof raw !== "object" || typeof raw[Symbol.iterator] !== "function") throw read("The provided value cannot be converted to a sequence.");
    const formats = Array.from(raw, String);
    const bad = formats.find((f) => !FORMATS.includes(f));
    if (bad !== undefined) throw read(`The provided value '${bad}' is not a valid enum value of type BarcodeFormat.`);
    // (Chrome's words for both)
    if (!formats.length || formats.includes("unknown")) throw new TypeError(construct("Hint option provided, but is empty."));
    this.#formats = [...new Set(formats)];
  }
  static getSupportedFormats() {
    try { return Promise.resolve(supported()); } catch (e) { return Promise.reject(e); }
  }
  detect(image) {
    try {
      if (arguments.length === 0) throw new TypeError(detectFail("1 argument required, but only 0 present."));
      let source;
      if (image instanceof ImageBitmap) {
        source = bitmaps.get(image).source;
        if (!source) throw new DOMException(detectFail("The image source is detached."), "InvalidStateError");
      } else if (image instanceof g.Blob) source = blobSource(image);
      else if (isImage(image)) {
        source = imageSource(image);
        if (!source) throw new DOMException(detectFail("Failed to load or decode HTMLImageElement."), "InvalidStateError");
      } else if (isOtherSource(image)) throw new DOMException(detectFail("Unsupported source."), "NotSupportedError");
      else throw new TypeError(detectFail(`The provided value is not of type '${SOURCES}'.`));
      if (!supported().length) throw new DOMException(UNAVAILABLE, "NotSupportedError");
      return detectIn(source, this.#formats).catch((e) => {
        if (e?.name === "NotSupportedError") throw new DOMException(UNAVAILABLE, "NotSupportedError");
        throw new DOMException(detectFail(source.url !== undefined && !source.crop ? "Failed to load or decode HTMLImageElement." : "The source image could not be decoded."), "InvalidStateError");
      });
    } catch (e) {
      return Promise.reject(e);
    }
  }
  get [Symbol.toStringTag]() { return "BarcodeDetector"; }
}

const bitmaps = new WeakMap(); // ImageBitmap -> {source, width, height} (source null once closed)

export class ImageBitmap {
  constructor(key, state) {
    if (key !== KEY) throw new TypeError("Failed to construct 'ImageBitmap': Illegal constructor");
    bitmaps.set(this, state);
  }
  get width() { const s = bitmaps.get(this); return s.source ? s.width : 0; }
  get height() { const s = bitmaps.get(this); return s.source ? s.height : 0; }
  close() { bitmaps.get(this).source = null; }
  get [Symbol.toStringTag]() { return "ImageBitmap"; }
}

/** The picture's size in its pixels, EXIF orientation applied (__nnWeb.imageSize: an object URL for a Blob's bytes). */
function naturalSize(source) {
  if (source.url !== undefined) return nativeAsync((id) => g.__nnWeb.imageSize(source.url, id));
  const url = g.URL.createObjectURL(source.blob);
  return nativeAsync((id) => g.__nnWeb.imageSize(url, id)).finally(() => g.URL.revokeObjectURL(url));
}

export function createImageBitmap(image, ...rest) {
  try {
    if (arguments.length === 0) throw new TypeError(bitmapFail("1 argument required, but only 0 present."));
    const crop = rest.length >= 4 ? rest.slice(0, 4).map((n) => Math.trunc(Number(n)) || 0) : null;
    if (rest.length > 0 && rest.length < 4 && rest.length !== 1) throw new TypeError(bitmapFail(`Valid arities are: [1, 2, 5, 6], but ${arguments.length} arguments provided.`));
    const options = (crop ? rest[4] : rest[0]) ?? {};
    if (crop && crop[2] === 0) throw new RangeError(bitmapFail("The crop rect width is 0."));
    if (crop && crop[3] === 0) throw new RangeError(bitmapFail("The crop rect height is 0."));
    let base, size;
    if (image instanceof ImageBitmap) {
      const s = bitmaps.get(image);
      if (!s.source) throw new DOMException(bitmapFail("The image source is detached."), "InvalidStateError");
      base = s.source;
      size = Promise.resolve([s.width, s.height]);
    } else if (image instanceof g.Blob) {
      base = blobSource(image);
      size = naturalSize({ blob: image }).then((a) => String(a).split(" ").map(Number), () => {
        throw new DOMException(bitmapFail("The source image could not be decoded."), "InvalidStateError");
      });
    } else if (isImage(image)) {
      base = imageSource(image);
      if (!base) throw new DOMException(bitmapFail("The image element contains no source."), "InvalidStateError");
      size = naturalSize(base).then((a) => String(a).split(" ").map(Number), () => {
        throw new DOMException(bitmapFail("The image element is broken."), "InvalidStateError");
      });
    } else if (isOtherSource(image)) throw new DOMException(bitmapFail("Unsupported source."), "NotSupportedError");
    else throw new TypeError(bitmapFail(`The provided value is not of type '${SOURCES}'.`));
    const resizeWidth = options.resizeWidth, resizeHeight = options.resizeHeight;
    for (const [n, v] of [["width", resizeWidth], ["height", resizeHeight]]) {
      if (v !== undefined && !(Number(v) > 0)) throw new DOMException(bitmapFail(`The resize ${n} is 0.`), "InvalidStateError");
    }
    return size.then(([w, h]) => {
      // the crop in the source's pixels (a negative size counts back from x / y, as the spec's "the rectangle")
      let [x, y, cw, ch] = crop ?? [0, 0, w, h];
      if (cw < 0) { x += cw; cw = -cw; }
      if (ch < 0) { y += ch; ch = -ch; }
      const [sx0, sy0] = base.scale ?? [1, 1];
      // (in the source's own pixels: a bitmap of a resized / cropped bitmap composes)
      const own = crop || base.crop ? [(base.crop?.[0] ?? 0) + x / sx0, (base.crop?.[1] ?? 0) + y / sy0, cw / sx0, ch / sy0] : null;
      const outW = resizeWidth !== undefined ? Math.trunc(resizeWidth) : resizeHeight !== undefined ? Math.round(cw * resizeHeight / ch) : cw;
      const outH = resizeHeight !== undefined ? Math.trunc(resizeHeight) : resizeWidth !== undefined ? Math.round(ch * resizeWidth / cw) : ch;
      const scale = [sx0 * outW / cw, sy0 * outH / ch];
      const source = { ...base, ...(own ? { crop: own } : {}), ...(scale[0] !== 1 || scale[1] !== 1 ? { scale } : {}) };
      return new ImageBitmap(KEY, { source, width: outW, height: outH });
    });
  } catch (e) {
    return Promise.reject(e);
  }
}

/** For index.js: the class wherever the shell has the native half (an older binary: undefined, as a browser without it). */
export const barcodeSupported = () => typeof g.__nnWeb.barcode === "function";
// what an Android release links its decoder (ZXing) by (native-use.ts BARCODE_MARK): this chunk is also kept for
// ImageBitmap alone (Dexie reads globalThis.ImageBitmap among its cloneable types), and then web-apis.ts turns the mark off
export const decoderMark = "nn-barcode:decoder";
