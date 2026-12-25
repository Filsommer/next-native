// Web platform APIs for islands, installed before any client module evaluates (the islands entry imports this right
// after the prelude), so libraries see a browser without a DOM: `window` exists, `document` does not (see
// for why). Natives come from ios/Runtime/JS/Web (`__nnWeb`).
//
// Only the global object's events, location/history and timers are set up here. Every other API's module evaluates on
// first access of its global: Rolldown turns `require()` of an ES module into a lazy initializer. Evaluating all of
// them up front costs ~1 MiB of JavaScriptCore heap at launch; an app pays for the ones it (or a library) touches.
// Globals that already exist are kept, so another module providing e.g. Blob or FormData wins.
import { AbortController, AbortSignal, CustomEvent, DOMException, Event, EventTarget, UI_EVENTS } from "./events.js";
import { PerformanceObserver, cancelAnimationFrame, cancelIdleCallback, installUserTiming, requestAnimationFrame, requestIdleCallback } from "./timing.js";
import { installWindow } from "./window.js";
import { NodeFilter, syncDocumentEvents } from "../dom-element.js";
import { History, installLocation, Location } from "./location.js";
import { MutationObserver, MutationRecord } from "./mutation-observer.js";

const g = globalThis;
const WEB_AUDIO = ["AudioContext", "BaseAudioContext", "AudioNode", "AnalyserNode", "MediaStreamAudioSourceNode", "AudioDestinationNode"];
if (!g.__nnWeb) throw new Error("next-native: __nnWeb missing (the native shell predates the web APIs; rebuild it)");

// (the same list as compiler/dom.ts DOM_INTERFACES)
const DOM_INTERFACES = ["Node", "Element", "Text", "Document", "HTMLElement", "SVGElement", "SVGSVGElement", "HTMLHtmlElement", "HTMLBodyElement",
  "HTMLDivElement", "HTMLAnchorElement", "HTMLButtonElement", "HTMLInputElement", "HTMLTextAreaElement", "HTMLSelectElement", "HTMLImageElement",
  "HTMLIFrameElement"];
/** window.next.router in an app that never loads next/navigation (or next/link): Next's router methods over the natives. */
const nativesRouter = {
  push: (href, o) => g.__nn.navigate(href, JSON.stringify({ replace: false, scroll: !o || o.scroll !== false })),
  replace: (href, o) => g.__nn.navigate(href, JSON.stringify({ replace: true, scroll: !o || o.scroll !== false })),
  back: () => g.__nn.back(0), forward: () => g.__nn.forward(0), refresh: () => g.__nn.refresh(),
  prefetch: (href, o) => g.__nn.prefetch && g.__nn.prefetch(href, o && typeof o.kind === "string" ? o.kind : "auto"),
};
const define = (name, value) => Object.defineProperty(g, name, { value, writable: true, configurable: true });

// JavaScriptCore's global has an immutable prototype. Keep the host object and its own
// methods intact. document.defaultView inherits from it (document.js).
class Window extends EventTarget {
  constructor() { throw new TypeError("Illegal constructor"); }
  static [Symbol.hasInstance](value) {
    return (this === Window && (value === g || Object.prototype.isPrototypeOf.call(g, value))) || super[Symbol.hasInstance](value);
  }
}

const eager = { Window, DOMException, Event, CustomEvent, EventTarget, AbortController, AbortSignal, requestAnimationFrame, cancelAnimationFrame,
  requestIdleCallback, cancelIdleCallback, Location, History };
const lazy = {
  NodeFilter: () => NodeFilter, // document.createTreeWalker's constants (dom-element.js is loaded with forms.js)
  // the Navigation API's navigate event for traversals (an edit page asks before back leaves it: navigation.js)
  navigation: () => require("./navigation.js").navigation,
  Navigation: () => require("./navigation.js").Navigation,
  NavigateEvent: () => require("./navigation.js").NavigateEvent,
  NavigationDestination: () => require("./navigation.js").NavigationDestination,
  URL: () => require("./url.js").URL,
  URLSearchParams: () => require("./url.js").URLSearchParams,
  TextEncoder: () => require("./encoding.js").TextEncoder,
  TextDecoder: () => require("./encoding.js").TextDecoder,
  atob: () => require("./encoding.js").atob,
  btoa: () => require("./encoding.js").btoa,
  structuredClone: () => require("./clone.js").structuredClone,
  Crypto: () => require("./crypto.js").Crypto,
  SubtleCrypto: () => require("./crypto.js").SubtleCrypto,
  crypto: () => new g.Crypto(),
  Blob: () => require("./blob.js").Blob,
  FileReader: () => require("./file-reader.js").FileReader,
  ProgressEvent: () => require("./file-reader.js").ProgressEvent,
  ReadableStream: () => require("./streams.js").ReadableStream,
  WritableStream: () => require("./streams.js").WritableStream,
  TransformStream: () => require("./streams.js").TransformStream,
  TextDecoderStream: () => require("./streams.js").TextDecoderStream,
  TextEncoderStream: () => require("./streams.js").TextEncoderStream,
  CompressionStream: () => require("./compression.js").CompressionStream,
  DecompressionStream: () => require("./compression.js").DecompressionStream,
  BroadcastChannel: () => require("./broadcast.js").BroadcastChannel,
  MessageChannel: () => require("./message-channel.js").MessageChannel,
  MessagePort: () => require("./message-channel.js").MessagePort,
  MessageEvent: () => require("./message-channel.js").MessageEvent,
  EventSource: () => require("./event-source.js").EventSource,
  WebSocket: () => require("./websocket.js").WebSocket,
  CloseEvent: () => require("./websocket.js").CloseEvent,
  Headers: () => require("./fetch.js").Headers,
  Request: () => require("./fetch.js").Request,
  Response: () => require("./fetch.js").Response,
  Storage: () => require("./storage.js").Storage,
  localStorage: () => require("./storage.js").createStorage("local", true),
  sessionStorage: () => require("./storage.js").createStorage("session", true),
  StorageManager: () => require("./storage-manager.js").StorageManager,
  FileSystemHandle: () => require("./opfs.js").FileSystemHandle, // the Origin Private File System
  FileSystemFileHandle: () => require("./opfs.js").FileSystemFileHandle,
  FileSystemDirectoryHandle: () => require("./opfs.js").FileSystemDirectoryHandle,
  FileSystemWritableFileStream: () => require("./opfs.js").FileSystemWritableFileStream,
  MediaQueryList: () => require("./media.js").MediaQueryList,
  matchMedia: () => require("./media.js").matchMedia,
  Navigator: () => require("./navigator.js").Navigator,
  navigator: () => new g.Navigator(),
  Geolocation: () => require("./geolocation.js").Geolocation,
  GeolocationPosition: () => require("./geolocation.js").GeolocationPosition,
  GeolocationCoordinates: () => require("./geolocation.js").GeolocationCoordinates,
  GeolocationPositionError: () => require("./geolocation.js").GeolocationPositionError,
  DeviceMotionEvent: () => { const m = require("./motion.js"); m.installPermission(); return m.DeviceMotionEvent; },
  DeviceOrientationEvent: () => { const m = require("./motion.js"); m.installPermission(); return m.DeviceOrientationEvent; },
  DeviceMotionEventAcceleration: () => require("./motion.js").DeviceMotionEventAcceleration,
  DeviceMotionEventRotationRate: () => require("./motion.js").DeviceMotionEventRotationRate,
  ContactsManager: () => require("./contacts.js").ContactsManager, // (only where the shell has the picker: below)
  // the Shape Detection API's BarcodeDetector on still images, and the minimal ImageBitmap it reads (barcode.js; only
  // where the shell has the native half: below)
  BarcodeDetector: () => require("./barcode.js").BarcodeDetector,
  ImageBitmap: () => require("./barcode.js").ImageBitmap,
  createImageBitmap: () => require("./barcode.js").createImageBitmap,
  // WebAuthn (passkeys): undefined where the shell has no authenticator (an older shell, Android below 14), as a browser without it
  Credential: () => require("./credentials.js").Credential,
  CredentialsContainer: () => require("./credentials.js").CredentialsContainer,
  PublicKeyCredential: () => { const m = require("./credentials.js"); return m.webauthnSupported() ? m.PublicKeyCredential : undefined; },
  AuthenticatorResponse: () => { const m = require("./credentials.js"); return m.webauthnSupported() ? m.AuthenticatorResponse : undefined; },
  AuthenticatorAttestationResponse: () => { const m = require("./credentials.js"); return m.webauthnSupported() ? m.AuthenticatorAttestationResponse : undefined; },
  AuthenticatorAssertionResponse: () => { const m = require("./credentials.js"); return m.webauthnSupported() ? m.AuthenticatorAssertionResponse : undefined; },
  // the Screen Wake Lock API's interfaces (wake-lock.js; only where the shell keeps the screen on: below)
  WakeLock: () => require("./wake-lock.js").WakeLock,
  WakeLockSentinel: () => require("./wake-lock.js").WakeLockSentinel,
  MediaRecorder: () => require("./media-recorder.js").MediaRecorder, // (the five: only where the shell records, below)
  MediaStream: () => require("./media-recorder.js").MediaStream,
  MediaStreamTrack: () => require("./media-recorder.js").MediaStreamTrack,
  MediaDevices: () => require("./media-recorder.js").MediaDevices,
  BlobEvent: () => require("./media-recorder.js").BlobEvent,
  // Web Audio's level-meter subset over a native capture (web-audio.js; the six: only where the shell captures and the
  // app meters, below)
  AudioContext: () => require("./web-audio.js").AudioContext,
  BaseAudioContext: () => require("./web-audio.js").BaseAudioContext,
  AudioNode: () => require("./web-audio.js").AudioNode,
  AnalyserNode: () => require("./web-audio.js").AnalyserNode,
  MediaStreamAudioSourceNode: () => require("./web-audio.js").MediaStreamAudioSourceNode,
  AudioDestinationNode: () => require("./web-audio.js").AudioDestinationNode,
  Permissions: () => require("./permissions.js").Permissions,
  PermissionStatus: () => require("./permissions.js").PermissionStatus,
  PerformanceObserver: () => PerformanceObserver, // (no entry types; timing.js is a startup module: a require() of it would split it into a chunk of its own)
  __nnDocument: () => require("./document.js").document,
  // instrumentation-client's modules' `window` / `document` (compiler/instrumentation.ts)
  __nnBrowserWindow: () => require("./browser.js").browserWindow,
  __nnBrowserDocument: () => require("./browser.js").browserDocument,
  getComputedStyle: () => require("./computed-style.js").getComputedStyle,
  Image: () => require("./image.js").Image,
  indexedDB: () => require("./indexeddb.js").indexedDB,
  IDBFactory: () => require("./indexeddb.js").IDBFactory,
  IDBDatabase: () => require("./indexeddb.js").IDBDatabase,
  IDBTransaction: () => require("./indexeddb.js").IDBTransaction,
  IDBObjectStore: () => require("./indexeddb.js").IDBObjectStore,
  IDBIndex: () => require("./indexeddb.js").IDBIndex,
  IDBCursor: () => require("./indexeddb.js").IDBCursor,
  IDBCursorWithValue: () => require("./indexeddb.js").IDBCursorWithValue,
  IDBKeyRange: () => require("./indexeddb.js").IDBKeyRange,
  IDBRequest: () => require("./indexeddb.js").IDBRequest,
  IDBOpenDBRequest: () => require("./indexeddb.js").IDBOpenDBRequest,
  IDBVersionChangeEvent: () => require("./indexeddb.js").IDBVersionChangeEvent,
  IDBRecord: () => require("./indexeddb.js").IDBRecord,
  DOMStringList: () => require("./indexeddb.js").DOMStringList,
  ResizeObserver: () => require("./observers.js").ResizeObserver,
  // the islands build's name for a bare DOMParser (compiler dom.ts STAND_INS: no DOMParser global, so feature tests find
  // none): constructs (a library's module-scope parser); a parse throws the "needs a DOM" error (dom-parser.js)
  __nnDOMParser: () => require("./dom-parser.js").DOMParser,
  CSS:() => require("./css.js").CSS,
  // the DOM interface objects `instanceof` tests through a window (`x instanceof getWindow(x).Node`: floating-ui, whose
  // getWindow falls back to the global): forms.js's classes, which the islands' elements are instances of. The islands
  // build folds `typeof Node` & co. to "undefined" (compiler dom.ts DOM_INTERFACES), so a feature test keeps its no-DOM path.
  ...Object.fromEntries(DOM_INTERFACES.map((name) => [name, () => require("../forms.js").domClass(name)])),
  IntersectionObserver: () => require("./observers.js").IntersectionObserver,
  // the islands' element trees (mutation-observer.js: host-config.js and the element members feed it, so it is loaded)
  MutationObserver: () => MutationObserver,
  MutationRecord: () => MutationRecord,
  // the DOM's other event interfaces (events.js: dom-element.js builds native events with them, so they evaluate at launch)
  ...Object.fromEntries(Object.entries(UI_EVENTS).map(([name, C]) => [name, () => C])),
  FileList: () => require("../forms.js").FileList, // (form-data.js is forms.js' import: no chunk of its own)
  XMLHttpRequest: () => require("./xhr.js").XMLHttpRequest,
  XMLHttpRequestEventTarget: () => require("./xhr.js").XMLHttpRequestEventTarget,
  XMLHttpRequestUpload: () => require("./xhr.js").XMLHttpRequestUpload,
  // Next's client global (app-bootstrap.js: version, appDir; app-router-instance.js: the app router, "for debugging",
  // which specs and devtools call): the native router (next-conformance-10)
  // (no import of the shim here: a split build would load it at launch; it registers its router when an app's module loads it,
  // else the natives directly)
  next: () => ({ version: typeof __NN_NEXT_VERSION__ !== "undefined" ? __NN_NEXT_VERSION__ : "", appDir: true,
    get router() { return g.__nnNativeRouter || nativesRouter; } }),
};

// navigator.contacts' interface only where the shell has the picker (JS can come over the air to an older one)
if (typeof g.__nnWeb.contacts !== "function") delete lazy.ContactsManager;
// BarcodeDetector (and its ImageBitmap) likewise only where the shell has __nnWeb.barcode
if (typeof g.__nnWeb.barcode !== "function") for (const n of ["BarcodeDetector", "ImageBitmap", "createImageBitmap"]) delete lazy[n];
// navigator.credentials' interfaces only where the shell has the native (JS can come over the air to an older one)
if (typeof g.__nnWeb.webauthn !== "function") for (const k of ["Credential", "CredentialsContainer", "PublicKeyCredential", "AuthenticatorResponse", "AuthenticatorAttestationResponse", "AuthenticatorAssertionResponse"]) delete lazy[k];
// navigator.wakeLock's likewise only where the shell has __nnWeb.wakeLock
if (typeof g.__nnWeb.wakeLock !== "function") for (const n of ["WakeLock", "WakeLockSentinel"]) delete lazy[n];
// the recorder's (getUserMedia, MediaRecorder…) likewise only where the shell has __nnWeb.mic
if (typeof g.__nnWeb.mic !== "function") for (const n of ["MediaRecorder", "MediaStream", "MediaStreamTrack", "MediaDevices", "BlobEvent"]) delete lazy[n];
// Web Audio's level-meter subset where the shell captures (__nnWeb.audio) and the app feeds a microphone stream into a
// graph: the islands build turns this mark to "none" when no bundled code names createMediaStreamSource (compiler
// web-apis.ts webAudioMark), so a playback library's `typeof AudioContext` test (howler, use-sound) still finds none
// (the global read keeps the minifier from folding the comparison)
const webAudioMark = g.__nnWebAudioMark ?? "nn-web-audio:keep";
if (typeof g.__nnWeb.audio !== "function" || typeof g.__nnWeb.mic !== "function" || webAudioMark === "nn-web-audio:none") for (const n of WEB_AUDIO) delete lazy[n];
for (const [name, value] of Object.entries(eager)) if (g[name] === undefined) define(name, value);
for (const [name, load] of Object.entries(lazy)) {
  if (name in g) continue;
  Object.defineProperty(g, name, {
    configurable: true,
    get() { const value = load(); define(name, value); return value; },
    set(value) { define(name, value); },
  });
}
// window.fetch as an accessor: a script that replaces it (a bot-protection or tracing SDK's wrapper) is reported to
// fetch.js, which then has the runtime's own requests go through it as Next's router's do in Chrome (fetch.js "the
// runtime's own requests through the page's fetch")
if (!("fetch" in g)) {
  let current;
  Object.defineProperty(g, "fetch", {
    configurable: true,
    get: () => (current ??= require("./fetch.js").fetch),
    set(value) { current = value; require("./fetch.js").replaced(value); },
  });
}
installUserTiming(g.performance);
installWindow(syncDocumentEvents);
installLocation();
// Native holds back calls into JS (events, responses) until JS runs on the main thread: at launch the bundle evaluates
// on another thread, and timers only fire once the engine has started on main.
setTimeout(() => g.__nnWeb.ready(), 0);
