// navigator.share / canShare (Web Share Level 2: title, text, url and files) as Chrome on Android runs them
// (third_party/blink/renderer/modules/webshare/navigator_share.cc, components/browser_ui/webshare/…/ShareServiceImpl.java;
//). Loaded on first use (navigator.js).
//   * ShareData converts as WebIDL: `files` a sequence of File (a Blob that is no File, a non-iterable: TypeError, from
//     canShare too); title / text / url USVStrings.
//   * canShare: true when title, text or url is there, or a non-empty `files`; a url must resolve to http(s) or the page's
//     own scheme. It does not look at the files' types (Chrome: share() does).
//   * share, in Chrome's order: no tap / click / key press in the last 5 s → NotAllowedError (the activation is consumed
//     either way); canShare's checks → TypeError; a title / url over 16 KiB, text over 120 KiB (Chrome on Android), a
//     name "..", more than 10 files or over 50 MiB → NotAllowedError; then Chrome's allow-list:
//     a file is shared under its base name (Chrome's SafeBaseName: "../a.png" as "a.png");
//     a name without a permitted extension or a type not exactly a permitted one ("" too: `new File([b], "a.png")`
//     needs `{ type: "image/png" }`) → NotAllowedError "Permission denied"; one share at a time (InvalidStateError);
//     dismissed → AbortError.
// Native (__nnWeb.share(json, callbackId)): json {title, text, url, files: [{url, name, type}]}, each file an object URL
// (URL.createObjectURL: a picked file / clip is linked, a Blob's bytes written), revoked once the share settles. iOS
// NNWebHost + NNShareFiles.swift (UIActivityViewController over files named by File.name), Android NNWebBridge +
// model/NNShareFiles.kt (ACTION_SEND / ACTION_SEND_MULTIPLE through NNFileProvider).
import { DOMException } from "./events.js";
import { nativeAsync } from "./window.js";
import { userActivation } from "../dom-element.js";

const g = globalThis;
// FILE_TYPES.md (Chromium): the extensions and the exact types Chrome lets a page share
const EXTENSIONS = new Set(("avif bmp css csv ehtml flac gif htm html ico jfif jpeg jpg m4a m4v mp3 mp4 mpeg mpg oga ogg " +
  "ogm ogv opus pdf pjp pjpeg png shtm shtml svg svgz text tif tiff txt wav weba webm webp xbm").split(" "));
const TYPES = new Set(("application/pdf audio/flac audio/mp3 audio/mpeg audio/ogg audio/wav audio/webm audio/x-m4a " +
  "image/avif image/bmp image/gif image/jpeg image/png image/svg+xml image/tiff image/webp image/x-icon image/x-ms-bmp " +
  "image/x-xbitmap text/comma-separated-values text/css text/csv text/html text/plain video/mp4 video/mpeg video/ogg " +
  "video/webm").split(" "));
const MAX_FILES = 10, MAX_BYTES = 50 * 1024 * 1024, MAX_TITLE = 16 * 1024, MAX_TEXT = 120 * 1024, MAX_URL = 16 * 1024;
let sharing = false;

const fail = (method, msg) => `Failed to execute '${method}' on 'Navigator': ${msg}`;
const str = (v) => (v === undefined ? undefined : String(v));

/** ShareData as WebIDL converts it (members in order: files, text, title, url). */
function shareData(data, method) {
  if (data === undefined || data === null) return {};
  if (typeof data !== "object" && typeof data !== "function") throw new TypeError(fail(method, "The provided value is not of type 'ShareData'."));
  const out = {};
  const files = data.files;
  if (files !== undefined) {
    const member = "Failed to read the 'files' property from 'ShareData': ";
    if (files === null || typeof files !== "object" || typeof files[Symbol.iterator] !== "function")
      throw new TypeError(fail(method, member + "The provided value cannot be converted to a sequence."));
    out.files = Array.from(files);
    if (out.files.some((f) => !(g.File && f instanceof g.File))) throw new TypeError(fail(method, member + "Failed to convert value to 'File'."));
  }
  out.text = str(data.text);
  out.title = str(data.title);
  out.url = str(data.url);
  return out;
}

/** Chrome's CanShareInternal: the reason it is false (TypeError's message), else null; `resolved` gets the url. */
function invalid(d, resolved) {
  if (d.title === undefined && d.text === undefined && d.url === undefined && !d.files?.length)
    return "No known share data fields supplied. If using only new fields (other than title, text and url), you must feature-detect them first.";
  if (d.url !== undefined) {
    let url = null;
    try { url = new g.URL(d.url, g.location.href); } catch {}
    if (!url || !(/^https?:$/.test(url.protocol) || url.protocol === g.location.protocol)) return "Invalid URL";
    resolved.url = url.href;
  }
  return null;
}

/** The name Chrome shares a file under: its base name (SafeBaseName::Create keeps FilePath::BaseName: "../a.png" is
 *  "a.png"; ".." stays and is refused). */
const baseName = (n) => { const t = n.replace(/(.)\/+$/, "$1"); return t.slice(t.lastIndexOf("/") + 1); };
/** Chrome on Android's ShareServiceImpl.java: a name with a permitted extension (no "..", separator, space or dot at
 *  either end, Java's trim: U+0000-U+0020), of a permitted type. */
function permitted(name, type) {
  if (!name || name.includes("..") || name === "." || /[/\\]/.test(name) || /^[\0- ]|[\0- ]$/.test(name) || name.endsWith(".")) return false;
  const dot = name.lastIndexOf(".");
  return dot > 0 && EXTENSIONS.has(name.slice(dot + 1).toLowerCase()) && TYPES.has(type);
}

export function canShare(data) {
  const d = shareData(data, "canShare");
  return invalid(d, {}) === null;
}

export function share(data) {
  try {
    const d = shareData(data, "share");
    // a tap, click or key press in the last 5 s (HTML's transient activation, Chrome's 5 s), consumed by this call
    const active = g.performance.now() - userActivation.at <= 5000;
    userActivation.at = -Infinity;
    if (!active) throw new DOMException(fail("share", "Must be handling a user gesture to perform a share request."), "NotAllowedError");
    const resolved = {};
    const why = invalid(d, resolved);
    if (why) throw new TypeError(fail("share", why));
    const denied = () => new DOMException(fail("share", "Permission denied"), "NotAllowedError");
    if ((d.title?.length ?? 0) > MAX_TITLE || (d.text?.length ?? 0) > MAX_TEXT || (d.url?.length ?? 0) > MAX_URL) throw denied();
    const files = d.files ?? [];
    const names = files.map((f) => baseName(f.name));
    if (names.includes("..")) throw denied();
    if (files.length > MAX_FILES || files.reduce((n, f) => n + f.size, 0) > MAX_BYTES) throw denied();
    if (!files.every((f, i) => permitted(names[i], f.type))) return Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
    if (sharing) return Promise.reject(new DOMException("An earlier share has not yet completed.", "InvalidStateError"));
    sharing = true;
    const urls = files.map((f) => g.URL.createObjectURL(f));
    const payload = { title: d.title, text: d.text, url: resolved.url };
    if (files.length) payload.files = files.map((f, i) => ({ url: urls[i], name: names[i], type: f.type }));
    const done = () => { sharing = false; for (const u of urls) g.URL.revokeObjectURL(u); };
    return nativeAsync((id) => g.__nnWeb.share(JSON.stringify(payload), id)).then(
      () => { done(); },
      (e) => { done(); throw e; });
  } catch (e) {
    return Promise.reject(e);
  }
}
