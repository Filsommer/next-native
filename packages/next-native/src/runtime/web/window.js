// The global object as `window`: platform events (resize, online/offline, focus/blur, visibilitychange,
// pageshow/pagehide), viewport metrics, alert/confirm/prompt, and the native event plumbing media.js, navigator.js and
// location.js use. Native observers start on first use (a listener, a matchMedia listener, navigator.onLine).
//
// Natives (__nnWeb): env() → JSON {width, height, dark, canHover, reduceMotion, contrastMore, scale, screenWidth,
// screenHeight, segments?, posture?, keyboard?, pan?} (keyboard: CSS px of the viewport the keyboard covers; pan: how far
// native panned the visual viewport down to show a focused field, both for window.visualViewport) (segments: a foldable's viewport segments [[x, y, w, h], …] in CSS px when its fold
// splits the viewport, as Chromium computes them; posture "continuous" | "folded"); observe(kind) for "env" | "network"
// | "lifecycle" | "route" | "scroll", unobserve(kind) for "scroll" (its reports stop). Native calls back
// __nnWebEvent(kind, json) and __nnWebResolve(callbackId, errorName|null, value); kind "module" ({type, detail}, never
// observed: native modules send it when they like) fires a CustomEvent on window; kinds "island" and "storage" (never
// observed) are a web island page's window event and localStorage write (window-events.js), and windowEvent(json) sends
// this context's window events to the pages.
import { geometryChanged, stylesChanged } from "./style-epoch.js";
import { incoming, outgoing } from "../window-events.js";
import { CustomEvent, DOMException, ErrorEvent, Event, EventTarget, StorageEvent, PageTransitionEvent, PromiseRejectionEvent, claimHandler, defineEventHandlers, hasListeners, onListen, onUnlisten, platformEvent } from "./events.js";
import { beforeNextFrame } from "./timing.js";

const g = globalThis;
const native = () => g.__nnWeb;

// ---- native events ----------------------------------------------------------------------------------------------

const observing = new Set();
const handlers = {};
export function observe(kind) {
  if (observing.has(kind)) return;
  observing.add(kind);
  native().observe(kind);
}
function unobserve(kind) {
  if (observing.delete(kind)) native().unobserve(kind);
}

/** Native: something the app observes changed (`kind` as passed to observe). */
g.__nnWebEvent = (kind, json) => { geometryChanged(); return handlers[kind]?.(JSON.parse(json)); };
export const onNative = (kind, handler) => { handlers[kind] = handler; };

const callbacks = new Map();
let nextCallback = 1;
/** A promise settled by native through __nnWebResolve. */
export function nativeAsync(start) {
  return new Promise((resolve, reject) => {
    const id = nextCallback++;
    callbacks.set(id, { resolve, reject });
    start(id);
  });
}
g.__nnWebResolve = (id, error, value) => {
  const p = callbacks.get(id);
  callbacks.delete(id);
  if (p) error ? p.reject(new DOMException(String(value ?? error), error)) : p.resolve(value);
};

// a native module's event (iOS NNModuleEvents.emit, Android NNModuleEvents.emit): a CustomEvent on window
// (the runtime's own: it stays in this context)
const dispatchHere = (e) => EventTarget.prototype.dispatchEvent.call(g, e);
handlers.module = ({ type, detail }) => dispatchHere(new CustomEvent(type, { detail }));

// a web island page's window event / localStorage write (window-events.js): what another window of the page would get
handlers.island = (m) => dispatchHere(incoming(m, Event, CustomEvent));
handlers.storage = ({ key, oldValue, newValue, area }) => {
  // a page's sessionStorage write: the app's one tab, the same document in Chrome: the value, no event (edge-logged-in)
  if (area === "session") return void require("./storage.js").written(g.sessionStorage, key, newValue);
  const storageArea = g.localStorage;
  require("./storage.js").written(storageArea, key, newValue);
  dispatchHere(new StorageEvent("storage", { key, oldValue, newValue, url: g.location?.href ?? "", storageArea }));
};
/** window.dispatchEvent: an app's Event / CustomEvent also goes to the web island pages (window-events.js). */
function dispatchEvent(e) {
  const m = (this ?? g) === g ? outgoing(e, Event, CustomEvent, (w) => console.warn(w)) : null;
  if (m) native().windowEvent?.(m);
  return EventTarget.prototype.dispatchEvent.call(this ?? g, e);
}

let online = true;
export const isOnline = () => online;
handlers.network = (e) => {
  if (e.online === online) return;
  online = e.online;
  g.dispatchEvent(platformEvent(online ? "online" : "offline"));
};
let visibility = "visible"; // the app's, once "lifecycle" is observed (document.visibilityState)
export const visibilityState = () => visibility;
let focusedApp = true; // the app is active (focus / blur), once "lifecycle" is observed (document.hasFocus)
export const appFocused = () => focusedApp;
/** HTML's "page visibility change steps" (the new state): after the state changes, before the visibilitychange event
 *  (wake-lock.js releases its sentinels there). */
export const visibilityListeners = new Set();
// Refresh live permissions before app code reads them in visibilitychange / focus. iOS notifications
// are asynchronous: queue subsequent lifecycle events in order, without blocking UIKit or the JS thread.
export const foregroundListeners = new Set();
export const hasPush = () => g.__nnHost?.native?.features?.includes("push") && !!g.__nnModules;
let pendingLifecycle = null;
handlers.lifecycle = (e) => {
  if (pendingLifecycle) return pendingLifecycle.push(e);
  if (e.state === "visible" && visibility === "hidden" && hasPush() && g.__nnHost.native.runtime?.platform === "ios") {
    const queue = pendingLifecycle = [];
    const resume = () => {
      if (pendingLifecycle !== queue) return;
      g.clearTimeout(timer);
      pendingLifecycle = null;
      lifecycle(e);
      for (const next of queue) handlers.lifecycle(next);
    };
    const timer = g.setTimeout(resume, 1000); // a stalled module must not swallow lifecycle events
    g.__nnModules.call("Push", "queryPermission").then(resume, resume);
  } else lifecycle(e);
};
function lifecycle({ event, persisted, state }) {
  if (event === "visibilitychange" && state && state === visibility) return; // fires on a change only (the system sign-in's sheet, then the app backgrounded)
  if (state) visibility = state;
  if (state === "visible" || event === "focus") foregroundListeners.forEach((l) => l());
  if (event === "visibilitychange" && state) visibilityListeners.forEach((l) => l(state));
  if (event === "focus" || event === "blur") focusedApp = event === "focus";
  const transition = event === "pageshow" || event === "pagehide";
  g.dispatchEvent(platformEvent(event, transition ? { persisted } : null, transition ? PageTransitionEvent : undefined));
}

// ---- viewport ---------------------------------------------------------------------------------------------------

let env = null; // kept current by "env" events once observed
// what native reports while the bundle evaluates off the main thread, until the first "env" event
const PROVISIONAL = { width: 0, height: 0, dark: false, canHover: false, reduceMotion: false, contrastMore: false, scale: 1, screenWidth: 0, screenHeight: 0 };
const readEnv = () => ({ ...PROVISIONAL, ...JSON.parse(native().env()) });
/** Called after every environment change (matchMedia lists re-evaluate). */
export const envListeners = new Set();

export function currentEnv() {
  return observing.has("env") ? env : readEnv();
}

export function startEnv() {
  if (observing.has("env")) return;
  env = readEnv();
  shown = orientationOf(env); // (screen.orientation's change compares against it)
  observe("env");
}

/** Called when the device posture changes (navigator.devicePosture's change event). */
export const postureListeners = new Set();

handlers.env = (next) => {
  const resized = next.width !== env.width || next.height !== env.height;
  const posture = (next.posture ?? "continuous") !== (env.posture ?? "continuous");
  const before = visualRect(env);
  env = { ...PROVISIONAL, ...next };
  orientationChanged(); // screen.orientation's change, then orientationchange, before resize
  if (resized) g.dispatchEvent(platformEvent("resize"));
  const after = visualRect(env); // visualViewport: resize (its size), then scroll (its offset), as Blink dispatches them
  if (after.width !== before.width || after.height !== before.height) visualViewport.dispatchEvent(platformEvent("resize"));
  if (after.top !== before.top) visualViewport.dispatchEvent(platformEvent("scroll"));
  if (posture) postureListeners.forEach((l) => l());
  envListeners.forEach((l) => l());
};

/** The viewport's segments (Viewport Segments API, Chromium 138+): one per area a fold or hinge separates, else the
 *  whole viewport, in whole CSS px rounded up as Chromium's view size (std::ceil: 851.69 → 852, 443.08 → 444). */
export function viewportSegments(e = currentEnv()) {
  const up = (v) => Math.ceil(v - 1e-4);
  const list = e.segments?.length ? e.segments : [[0, 0, up(e.width), up(e.height)]];
  return list.map(([x, y, width, height]) => ({ x, y, width, height, top: y, left: x, right: x + width, bottom: y + height }));
}

// ---- the visual viewport ------------------------------------------------------------------------------------------
// window.visualViewport (CSSOM View §4): the layout viewport (innerWidth × innerHeight, which the keyboard does not
// resize: Chrome for Android's `resizes-visual`, Safari) less what the keyboard covers, panned down by `offsetTop`
// where native shows a focused field in a fixed box or the top layer by panning (SPEC §10.5). `resize` when its size
// changes (the keyboard shows or hides, a rotation), `scroll` when its offset does (as Chrome, the page's own scroll is
// the window's `scroll`, not this one's). Listeners start native's "env" reports.
const visualRect = (e) => ({ width: e.width, height: Math.max(0, e.height - (e.keyboard || 0)), top: e.pan || 0 });
class VisualViewport extends EventTarget {
  get offsetLeft() { return 0; }
  get offsetTop() { return visualRect(currentEnv()).top; }
  get pageLeft() { return pageScroll().x; }
  get pageTop() { return pageScroll().y + visualRect(currentEnv()).top; }
  get width() { return visualRect(currentEnv()).width; }
  get height() { return visualRect(currentEnv()).height; }
  get scale() { return 1; }
  get [Symbol.toStringTag]() { return "VisualViewport"; }
}
defineEventHandlers(VisualViewport.prototype, ["resize", "scroll", "scrollend"]); // a listener, so setting one starts "env"
export const visualViewport = new VisualViewport();
onListen(visualViewport, () => startEnv());

const viewport = Object.freeze({
  get segments() { return viewportSegments(); },
  [Symbol.toStringTag]: "Viewport",
});

/** The shell reports folds (Android: `posture` in env(), with Chromium's foldable APIs); iOS does not, as Safari has
 *  neither window.viewport nor navigator.devicePosture. */
export const hasFoldApis = () => "posture" in JSON.parse(native().env());

// ---- screen, screen.orientation ----------------------------------------------------------------------------------
// window.screen and the Screen Orientation API: `type` / `angle` from the angle native reports in env() (the interface's
// rotation from the device's natural one: 0, 90 = turned counter-clockwise, 180, 270) as Chromium computes them
// (ScreenOrientationController: a tall screen at 0 is portrait-primary, at 90 landscape-primary…), `change` (and
// window's legacy `orientationchange`) when the type or angle changes; listeners start native's "env" reports.
// lock(type) asks native to lock the page shown (__nnWeb.orientationLock(type, callbackId): the lock belongs to that page:
// another page shown takes its own, or the app's Web App Manifest default; shown again it applies again; SPEC §4.12
// "Orientation") and resolves once the screen is in an orientation the lock allows (at once where native ignores locks:
// iPads, tablets, Android split screen: "ignored"); a later lock() or unlock() rejects a pending one with AbortError.
// unlock() (__nnWeb.orientationLock("", 0)) gives the page shown the default again. An unlock() from a page that left
// (its effect's cleanup, run while another page is shown: islands.js `__nnLeaving`, a park or an unmount) is that page's:
// it changes neither the page shown nor its pending lock (a pushed page's cleanup on back, a replaced page's after the
// next one locked); a parked page keeps its lock for when it is shown again, where its effect runs again.
// (A lock() there is the page shown's: in a commit that both parks and shows pages, effects run after cleanups.)
const LOCKS = ["any", "natural", "landscape", "portrait", "portrait-primary", "portrait-secondary", "landscape-primary", "landscape-secondary"];
function orientationOf(e) {
  const angle = ((e.angle ?? (e.height > e.width ? 0 : 90)) % 360 + 360) % 360;
  const w = e.screenWidth || e.width, h = e.screenHeight || e.height;
  const tall = angle % 180 ? h < w : h >= w;
  const type = tall ? ["portrait-primary", "landscape-primary", "portrait-secondary", "landscape-secondary"][angle / 90]
    : ["landscape-primary", "portrait-secondary", "landscape-secondary", "portrait-primary"][angle / 90];
  return { type: type ?? "portrait-primary", angle };
}
const allows = (lock, type) => lock === "any" || lock === type || lock === "natural" && type === "portrait-primary" || type.startsWith(lock + "-");
let pendingLock = null; // { type, resolve, reject } until the screen turns
let shown = null; // the orientation the last change event was for (startEnv sets it)
function orientationChanged() {
  const o = orientationOf(env);
  if (shown && (o.type !== shown.type || o.angle !== shown.angle)) {
    shown = o;
    screenOrientation.dispatchEvent(platformEvent("change"));
    if (hasListeners(g, "orientationchange")) g.dispatchEvent(platformEvent("orientationchange"));
  }
  shown = o;
  if (pendingLock && allows(pendingLock.type, o.type)) { const p = pendingLock; pendingLock = null; p.resolve(); }
}
function abortLock() {
  const p = pendingLock;
  pendingLock = null;
  p?.reject(new DOMException("A call to screen.orientation.lock() or unlock() canceled this call.", "AbortError"));
}
class ScreenOrientation extends EventTarget {
  constructor(key) { if (key !== LOCKS) throw new TypeError("Illegal constructor"); super(); }
  get type() { return orientationOf(currentEnv()).type; }
  get angle() { return orientationOf(currentEnv()).angle; }
  lock(type) {
    type = String(type);
    if (!LOCKS.includes(type)) return Promise.reject(new TypeError(`Failed to execute 'lock' on 'ScreenOrientation': The provided value '${type}' is not a valid enum value of type OrientationLockType.`));
    if (typeof native()?.orientationLock !== "function") return Promise.reject(new DOMException("screen.orientation.lock() is not available on this device.", "NotSupportedError"));
    abortLock();
    startEnv();
    return new Promise((resolve, reject) => {
      const mine = { type, resolve, reject };
      pendingLock = mine;
      nativeAsync((id) => native().orientationLock(type, id)).then((answer) => {
        if (pendingLock !== mine) return;
        if (answer === "ignored" || allows(type, orientationOf(currentEnv()).type)) { pendingLock = null; resolve(); }
      }, (error) => { if (pendingLock === mine) { pendingLock = null; reject(error); } });
    });
  }
  unlock() {
    if (g.__nnLeaving) return;
    abortLock();
    native()?.orientationLock?.("", 0);
  }
  get [Symbol.toStringTag]() { return "ScreenOrientation"; }
}
defineEventHandlers(ScreenOrientation.prototype, ["change"]);
const screenOrientation = new ScreenOrientation(LOCKS);
onListen(screenOrientation, () => startEnv());
class Screen {
  constructor(key) { if (key !== LOCKS) throw new TypeError("Illegal constructor"); }
  get width() { return currentEnv().screenWidth; }
  get height() { return currentEnv().screenHeight; }
  get availWidth() { return currentEnv().screenWidth; }
  get availHeight() { return currentEnv().screenHeight; }
  get colorDepth() { return 24; }
  get pixelDepth() { return 24; }
  get orientation() { return screenOrientation; }
  get [Symbol.toStringTag]() { return "Screen"; }
}
const screen = new Screen(LOCKS);

// ---- the page's scroll position ----------------------------------------------------------------------------------
// window.scrollX/scrollY (pageXOffset/pageYOffset), the root's scrollTop/scrollLeft/scrollHeight/clientHeight
// (document.documentElement, document.scrollingElement) and window.scrollTo/scroll/scrollBy: the shown page's scroll
// view, through the forms bridge (op "page" → {x, y, maxX, maxY, below}: its offsets and scroll range in CSS px, and what shows
// below the viewport of a page that rests in the bottom bar's band and does not scroll (SPEC §10.5); the root's
// client size is the viewport's, innerWidth × innerHeight, its scroll size that plus the range; "pageScrollTo" {x?, y?, behavior}: clamped by native, smooth for behavior "smooth" or, with "auto", when
// the root has `scroll-behavior: smooth`, as Chrome). Events: once a "scroll" or "scrollend" listener is on the window
// (or the document: its listeners are the window's), native reports each page scroll and the end of one (the gesture
// and its momentum, or a programmatic scroll; NNScreenController / NNScreen); the window's scroll event is dispatched
// at the start of the next frame, before its rAF callbacks, as Chrome runs the scroll steps of "update the rendering"
// (at most one per frame), and scrollend after it. Nothing is reported while nobody listens: the last scroll/scrollend
// listener removed stops the reports (native's observer is cleared) and a report already on its way is dropped.
const formOp = (op, arg = "") => (g.__nn && g.__nn.formOp ? g.__nn.formOp(op, 0, arg) : "");
const NO_PAGE = { x: 0, y: 0, maxX: 0, maxY: 0 };
/** The shown page's scroll offsets and range (CSS px). */
export function pageScroll() {
  const s = formOp("page");
  const p = s ? JSON.parse(s) : { ...NO_PAGE };
  if (shift) { p.x -= shift.x; p.y -= shift.y; }
  return p;
}
// A back swipe's page (islands.js): a browser's traversal runs the effects of the page it shows again while the
// document still has the scroll of the page left, and restores the page's own scroll after them (Chrome 158: the
// effects of a hidden <Activity> made visible read scrollY 0 after a back from a product page, then 0 → 938). Natively
// the swipe slid the page in at its own offsets and its effects wait for the swipe's end: while they run, the window's
// offsets and the viewport's rects (getBoundingClientRect) read as at `at` (the page left's, clamped to the range: what
// the effects of a programmatic back read, before NNRouter restores the scroll), a scroll they make moves only those
// (the browser's restore after them wins: Racketshop's launch hero scrollBy()s past its panels), and the page's own
// offsets come after them as a window scroll. `shift`: native's offsets minus the ones JS sees.
let shift = null;
export const viewportShift = () => shift;
export function scrollFrom(at, fn) {
  const real = at ? pageScroll() : null;
  const s = real && { x: real.x - Math.min(Math.max(at.x, 0), real.maxX), y: real.y - Math.min(Math.max(at.y, 0), real.maxY) };
  if (!s || (!s.x && !s.y)) return fn();
  shift = s;
  try { return fn(); } finally { shift = null; handlers.scroll?.({}); }
}
const finite = (v) => (Number.isFinite(+v) ? +v : 0); // CSSOM View: non-finite coordinates are 0
/** window.scrollTo(x, y) / scrollTo({left, top, behavior}); `by`: scrollBy (from where the page is). */
function scrollPage(a, b, by) {
  const o = typeof a === "object" && a !== null ? a : a === undefined ? {} : { left: a, top: b };
  const behavior = typeof a === "object" && a !== null && o.behavior !== undefined ? String(o.behavior) : "auto";
  if (!/^(auto|instant|smooth)$/.test(behavior)) throw new TypeError(`The provided value '${behavior}' is not a valid enum value of type ScrollBehavior.`);
  const at = by ? pageScroll() : null;
  const arg = by ? { behavior, by: true } : { behavior }; // by: it stops at scroll-snap-stop: always, a scroll to a place does not
  if (o.left !== undefined) arg.x = finite(o.left) + (at ? at.x : 0);
  if (o.top !== undefined) arg.y = finite(o.top) + (at ? at.y : 0);
  if (arg.x !== undefined || arg.y !== undefined) writeScroll(arg);
}
/** Native's page to `arg` ({x?, y?} in the offsets JS sees), or, while they are shifted, only those offsets. */
function writeScroll(arg) {
  geometryChanged();
  if (!shift) return formOp("pageScrollTo", JSON.stringify(arg));
  const s = formOp("page"), real = s ? JSON.parse(s) : NO_PAGE;
  if (arg.x !== undefined) shift.x = real.x - Math.min(Math.max(arg.x, 0), real.maxX);
  if (arg.y !== undefined) shift.y = real.y - Math.min(Math.max(arg.y, 0), real.maxY);
}
/** The root's scroll members (document.documentElement, document.scrollingElement; web/document.js). */
export const rootScroll = {
  get scrollTop() { return pageScroll().y; },
  set scrollTop(v) { writeScroll({ behavior: "auto", y: finite(v) }); },
  get scrollLeft() { return pageScroll().x; },
  set scrollLeft(v) { writeScroll({ behavior: "auto", x: finite(v) }); },
  get scrollHeight() { return Math.round(pageScroll().maxY) + g.innerHeight; },
  get scrollWidth() { return Math.round(pageScroll().maxX) + g.innerWidth; },
  get clientHeight() { return g.innerHeight; },
  get clientWidth() { return g.innerWidth; },
  scrollTo(a, b) { scrollPage(a, b, false); },
  scroll(a, b) { scrollPage(a, b, false); },
  scrollBy(a, b) { scrollPage(a, b, true); },
};

let scrolled = false, ended = false, at = null; // the offsets the last scroll event was dispatched at
function scrollSteps() {
  if (!observing.has("scroll")) { scrolled = ended = false; at = null; return; } // the last listener went before the frame
  if (scrolled) {
    scrolled = false;
    // a report racing the frame that already read its offset: no event without a change, as Chrome
    const p = pageScroll();
    if (!at || p.x !== at.x || p.y !== at.y) { at = p; g.dispatchEvent(platformEvent("scroll")); }
  }
  if (ended) { ended = false; g.dispatchEvent(platformEvent("scrollend")); }
}
handlers.scroll = (e) => {
  if (!observing.has("scroll")) return; // a report on its way when the last listener went
  if (e.end) ended = true; else scrolled = true;
  beforeNextFrame(scrollSteps);
};

// ---- install ----------------------------------------------------------------------------------------------------

const MOTION_EVENTS = ["devicemotion", "deviceorientation", "deviceorientationabsolute"]; // motion.js: sensors while listened
const EVENT_SOURCES = { online: "network", offline: "network", focus: "lifecycle", blur: "lifecycle", visibilitychange: "lifecycle", pageshow: "lifecycle", pagehide: "lifecycle" };

export function installWindow(syncDocumentEvents) {
  // Share the existing environment observer. Hinge changes need not resize the viewport.
  g.__nnDevice = {
    read() {
      startEnv();
      return currentEnv().device;
    },
    subscribe(listener) {
      startEnv();
      envListeners.add(listener);
      return () => envListeners.delete(listener);
    },
  };
  const proto = EventTarget.prototype;
  Object.assign(g, { window: g, self: g, addEventListener: proto.addEventListener, removeEventListener: proto.removeEventListener, dispatchEvent });
  onListen(g, (type) => {
    syncDocumentEvents(type); // taps, keys and focus reach document / window listeners (dom-element.js)
    if (type === "resize" || type === "orientationchange") startEnv();
    else if (type === "scroll" || type === "scrollend") observe("scroll");
    else if (EVENT_SOURCES[type]) observe(EVENT_SOURCES[type]);
    else if (MOTION_EVENTS.includes(type)) require("./motion.js").update();
  });
  onUnlisten(g, (type) => {
    syncDocumentEvents(type);
    if ((type === "scroll" || type === "scrollend") && !hasListeners(g, "scroll") && !hasListeners(g, "scrollend")) unobserve("scroll");
    else if (MOTION_EVENTS.includes(type)) require("./motion.js").update();
  });
  // Touch Events' handler attributes (Chrome on Android; `"ontouchstart" in window` is how libraries tell a touch
  // screen, and native sends a finger's touch events to islands' elements: dom-element.js)
  defineEventHandlers(g, ["touchstart", "touchmove", "touchend", "touchcancel"]);
  for (const type of MOTION_EVENTS) { // ondevicemotion…: dispatchEvent calls it; setting it starts or stops the sensors
    // deviceorientationabsolute is Chrome's (Android); Safari has neither the event nor its property, so a compass
    // feature test (`'ondeviceorientationabsolute' in window`) must not pick it on iOS
    if (type === "deviceorientationabsolute" && typeof g.__nnWeb?.motionAbsolute !== "function") continue;
    let fn = null;
    Object.defineProperty(g, "on" + type, { configurable: true, enumerable: true, get: () => fn, set(v) {
      fn = typeof v === "function" ? v : null;
      require("./motion.js").update();
    } });
  }
  const define = (name, get) => Object.defineProperty(g, name, { get, configurable: true });
  // whole CSS px as Blink computes them (LocalDOMWindow::innerWidth: AdjustForAbsoluteZoom::AdjustInt of the device px,
  // int((px + 0.5) / zoom + 0.01) when zoom > 1): at a fractional density the viewport is fractional and media queries
  // see that, innerWidth neither its floor nor its rounding: 2076 px at 2.4375 = 851.69 CSS px → 851, 2152 px = 882.87
  // → 883, as Chrome 145 answers on a Pixel 9 Pro Fold (22/22 values)
  const whole = (css) => {
    const z = currentEnv().scale || 1;
    const px = Math.round(css * z);
    return z === 1 ? px : Math.trunc((z > 1 ? px + 0.5 : px) / z + 0.01);
  };
  define("innerWidth", () => whole(currentEnv().width));
  define("innerHeight", () => whole(currentEnv().height));
  define("outerWidth", () => whole(currentEnv().width));
  define("outerHeight", () => whole(currentEnv().height));
  define("devicePixelRatio", () => currentEnv().scale);
  define("viewport", () => (hasFoldApis() ? viewport : undefined));
  define("visualViewport", () => visualViewport);
  define("screen", () => screen);
  g.Screen = Screen;
  g.ScreenOrientation = ScreenOrientation;
  define("scrollX", () => pageScroll().x);
  define("scrollY", () => pageScroll().y);
  define("pageXOffset", () => pageScroll().x);
  define("pageYOffset", () => pageScroll().y);
  for (const name of ["scrollTo", "scroll", "scrollBy"]) Object.defineProperty(g, name, { value: rootScroll[name], writable: true, configurable: true });
  for (const [k, v] of Object.entries({ isSecureContext: true, closed: false, name: "" })) g[k] = v;
  // a top-level browsing context with no frames: parent, top and frames are the window itself, no opener or frame
  // element (`window.parent !== window` means "I am in an iframe": Sentry's, assistant-ui's embed checks)
  for (const name of ["parent", "top", "frames"]) define(name, () => g);
  for (const name of ["opener", "frameElement"]) define(name, () => null);
  define("length", () => 0);
  define("origin", () => g.location.origin);
  // a message to this window (a script's to itself: DataDome's tags.js posts "dd_captcha_passed" once its challenge
  // passed, then replays the request): a `message` event as a task, the data a structured clone, from this origin; a
  // targetOrigin other than "*", "/" or this origin drops it, as Chrome does for another window's
  Object.defineProperty(g, "postMessage", { writable: true, configurable: true, value: function postMessage(message, options = "/") {
    const target = String(options !== null && typeof options === "object" ? options.targetOrigin ?? "/" : options);
    let to = null;
    if (target !== "*" && target !== "/") {
      try { to = new URL(target).origin; } catch { throw new g.DOMException(`Failed to execute 'postMessage' on 'Window': Invalid target origin '${target}' in a call to 'postMessage'.`, "SyntaxError"); }
    }
    const data = g.structuredClone(message), origin = g.location.origin;
    if (to !== null && to !== origin) return;
    setTimeout(() => { const e = new g.MessageEvent("message", { data, origin, source: g }); e.isTrusted = true; g.dispatchEvent(e); }, 0);
  } });
  installDialogs();
  installReportError();
}

// ---- reportError, uncaught errors ------------------------------------------------------------------------------
// HTML's "report an exception" for reportError() (React 19's default for an uncaught render or effect error): window.onerror
// (message, source, line, column, error; `true` handles it), then an ErrorEvent "error" on window (error trackers' and the
// app's own listeners: Sentry, PostHog), logged as before (prelude.js) unless a listener canceled it.
// Native reports what no JS caught through __nnUncaught(error, kind, promise), true when a listener canceled it (native
// then does not log it): "error", an exception thrown out of a task (a timer callback, a fetch / socket / native event
// handler: iOS NNUncaught via JSContext.exceptionHandler, Android nn_js_call_global); "rejection", a promise rejected with
// no handler (iOS: JavaScriptCore's rejection callback at the end of the task; Android: Hermes's tracker, 0.1-2 s later
// and without the promise) as a PromiseRejectionEvent "unhandledrejection"; "handled", one of those handled later
// ("rejectionhandled": Hermes's tracker; on JavaScriptCore the promise's own `then`, below).
function installReportError() {
  const log = g.reportError;
  let reporting = false;
  // onerror: an event handler attribute (run in its listener's place, as Chrome) with the error's five arguments; `true`
  // cancels the event
  let onerror = null, registered = false;
  claimHandler(g, "error");
  Object.defineProperty(g, "onerror", { configurable: true, enumerable: true, get: () => onerror, set(fn) {
    onerror = typeof fn === "function" ? fn : null;
    if (registered || !onerror) return;
    registered = true;
    g.addEventListener("error", (e) => {
      if (!onerror) return;
      const handled = e instanceof ErrorEvent ? onerror.call(g, e.message, e.filename, e.lineno, e.colno, e.error) : onerror.call(g, e);
      if (handled === true) e.preventDefault();
    });
  } });
  g.onunhandledrejection = g.onrejectionhandled = null;
  // false when a listener threw while an error was being reported (logged, not dispatched again)
  const report = (error) => {
    if (reporting) return false;
    const message = `Uncaught ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`;
    const e = new ErrorEvent("error", { cancelable: true, message, error, ...where(error) });
    e.isTrusted = true;
    reporting = true;
    try { g.dispatchEvent(e); } finally { reporting = false; }
    return e.defaultPrevented;
  };
  Object.defineProperty(g, "reportError", { configurable: true, writable: true, value: function reportError(error) {
    if (arguments.length === 0) throw new TypeError("Failed to execute 'reportError' on 'Window': 1 argument required, but only 0 present.");
    if (!report(error)) log(error);
  } });
  g.__nnUncaught = (error, kind, promise) => {
    // thrown under an effect guard (effect-guard.js: a guarded provider's listener or promise callback): skipped, as Chrome
    // would not have thrown it
    if (g.__nnGuardedThrow && g.__nnGuardedThrow(error)) return true;
    if (kind === "error") return report(error);
    const rejection = kind === "rejection";
    const e = new PromiseRejectionEvent(rejection ? "unhandledrejection" : "rejectionhandled", { cancelable: rejection, promise, reason: error });
    e.isTrusted = true;
    g.dispatchEvent(e);
    if (rejection && promise instanceof Promise && !g.HermesInternal) laterHandled(promise, error);
    return e.defaultPrevented;
  };
}

// JavaScriptCore tells nothing when a reported promise gets a handler: its own `then` (and a `constructor` that makes
// `await` and Promise.resolve look `then` up) fires "rejectionhandled" as a task on first use, as Chrome does
function laterHandled(promise, reason) {
  const own = (value) => ({ value, configurable: true, writable: true });
  Object.defineProperties(promise, { constructor: own(undefined), then: own(function then(...args) {
    delete promise.then;
    delete promise.constructor;
    g.setTimeout(() => g.__nnUncaught(reason, "handled", promise));
    return promise.then(...args);
  }) });
}

// ErrorEvent's filename / lineno / colno: where the error was thrown (JavaScriptCore's sourceURL / line / column, else
// the stack's first frame, as Hermes writes it)
function where(error) {
  if (error == null || typeof error !== "object") return {};
  if (typeof error.line === "number") return { filename: String(error.sourceURL ?? ""), lineno: error.line, colno: error.column ?? 0 };
  const m = /\n\s+at .*?\(?(?:address at )?([^\s()]+):(\d+):(\d+)\)?\s*(?:\n|$)/.exec(String(error.stack ?? ""));
  return m ? { filename: m[1], lineno: +m[2], colno: +m[3] } : {};
}

// ---- alert / confirm / prompt -------------------------------------------------------------------------------------
// Native dialogs (UIAlertController) that block like the browser's: the call returns once the user answered, and no
// timer, fetch callback or event runs in between (native holds them; NNJSEngine.runModal). Arguments convert as
// WebIDL says: `alert()` shows nothing, `alert(undefined)` shows "undefined", confirm/prompt treat undefined as "".
// Natives: __nnWeb.dialog(kind, message, defaultValue) → undefined | boolean | string | null.

function installDialogs() {
  // A modal can run a nested UI loop before the current JS turn returns.
  function dialog(kind, message, value) {
    try { return native().dialog(kind, message, value); }
    finally { stylesChanged(); }
  }
  const str = (v) => `${v}`; // WebIDL DOMString: Symbols throw a TypeError, as in browsers
  const opt = (v) => (v === undefined ? "" : str(v));
  const define = (name, fn) => { if (typeof g[name] !== "function") Object.defineProperty(g, name, { value: fn, writable: true, configurable: true }); };
  define("alert", function alert(message) {
    dialog("alert", arguments.length === 0 ? "" : str(message), "");
  });
  define("confirm", function confirm(message) {
    return dialog("confirm", opt(message), "") === true;
  });
  define("prompt", function prompt(message, defaultValue) {
    const answer = dialog("prompt", opt(message), opt(defaultValue));
    return answer == null ? null : String(answer);
  });
  // window.open(url): there is no second window. Another origin opens as a link to it does (the system browser, or the
  // auth sheet for a sign-in flow that returns to the app: NNAuthSheet); the app's own URL navigates the app. Returns
  // null, as a browser does for a `noopener` window.
  define("open", function open(url) {
    const u = url === undefined ? "" : str(url);
    if (u && u !== "about:blank") g.location.assign(u);
    return null;
  });
}
