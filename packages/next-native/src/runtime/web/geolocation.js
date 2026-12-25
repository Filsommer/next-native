// navigator.geolocation (W3C Geolocation API) over the platform's location service: CoreLocation when-in-use on iOS
// (ios/Runtime/JS/Web/iOS/NNGeolocation.swift), the framework LocationManager on Android (js/NNGeolocation.kt). The
// spec's request logic lives here, as Chrome behaves (Chrome 157): the permission is asked
// on the first request; `timeout` runs from the moment it is granted and, for a watch, only until its first position;
// `maximumAge` answers from the last position this app got; `timeout: 0` without a cached answer fails at once; a
// denial fails every waiting request and ends the watches. Callbacks run as tasks, never inside the call.
// Native (__nnWeb.geo): geo("state") → "granted" | "denied" | "prompt"; geo("start", highAccuracy) asks for the
// permission when it was never asked, then reports positions; geo("stop"). Native calls back
// __nnWebEvent("geo", {permission} | {position: {latitude, longitude, accuracy, altitude, altitudeAccuracy, heading,
// speed, timestamp}} | {error: 1 | 2, message}).
import { foregroundListeners, observe, onNative } from "./window.js";

const g = globalThis;
const geo = (...args) => g.__nnWeb.geo?.(...args);
const KEY = Symbol("internal");
const illegal = (name) => new TypeError(`Failed to construct '${name}': Illegal constructor`);
const MAX = 0xffffffff;

export class GeolocationCoordinates {
  #c;
  constructor(key, c) {
    if (key !== KEY) throw illegal("GeolocationCoordinates");
    this.#c = c;
  }
  get latitude() { return this.#c.latitude; }
  get longitude() { return this.#c.longitude; }
  get altitude() { return this.#c.altitude ?? null; }
  get accuracy() { return this.#c.accuracy; }
  get altitudeAccuracy() { return this.#c.altitudeAccuracy ?? null; }
  get heading() { return this.#c.heading ?? null; }
  get speed() { return this.#c.speed ?? null; }
  toJSON() {
    return { accuracy: this.accuracy, latitude: this.latitude, longitude: this.longitude, altitude: this.altitude,
      altitudeAccuracy: this.altitudeAccuracy, heading: this.heading, speed: this.speed };
  }
  get [Symbol.toStringTag]() { return "GeolocationCoordinates"; }
}

export class GeolocationPosition {
  #coords; #timestamp;
  constructor(key, c) {
    if (key !== KEY) throw illegal("GeolocationPosition");
    this.#coords = new GeolocationCoordinates(KEY, c);
    this.#timestamp = Math.floor(c.timestamp);
  }
  get coords() { return this.#coords; }
  get timestamp() { return this.#timestamp; }
  toJSON() { return { timestamp: this.timestamp, coords: this.coords.toJSON() }; }
  get [Symbol.toStringTag]() { return "GeolocationPosition"; }
}

const CODES = { PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 };
const MESSAGES = { 1: "User denied Geolocation", 2: "Position update is unavailable", 3: "Timeout expired" };

export class GeolocationPositionError {
  #code; #message;
  constructor(key, code, message) {
    if (key !== KEY) throw illegal("GeolocationPositionError");
    this.#code = code;
    this.#message = message ?? MESSAGES[code];
  }
  get code() { return this.#code; }
  get message() { return this.#message; }
  get [Symbol.toStringTag]() { return "GeolocationPositionError"; }
}
for (const [k, v] of Object.entries(CODES)) {
  Object.defineProperty(GeolocationPositionError, k, { value: v, enumerable: true });
  Object.defineProperty(GeolocationPositionError.prototype, k, { value: v, enumerable: true });
}

// ---- the permission (shared with permissions.js) -------------------------------------------------------------------

let state = null; // last known: "granted" | "denied" | "prompt"
const stateListeners = new Set();
/** The permission's state now (native's answer; "denied" without the native, e.g. a test harness). */
export function permissionState() {
  if (state === null) {
    observe("lifecycle");
    foregroundListeners.add(permissionState);
  }
  const s = geo("state");
  setState(s === "granted" || s === "prompt" ? s : "denied");
  return state;
}
/** `fn(state)` after every change (permissions.js: PermissionStatus change events). */
export const onPermissionChange = (fn) => stateListeners.add(fn);
function setState(s) {
  if (s === state) return;
  const was = state;
  state = s;
  if (s !== "granted") cached = null;
  if (was !== null) for (const fn of stateListeners) fn(s);
  // A foreground read can beat the authorization delegate. Settle pending requests from either source.
  if (s === "granted") for (const req of [...awaiting]) { awaiting.delete(req); acquire(req); }
  else if (s === "denied") for (const req of [...awaiting, ...active]) fail(req, 1);
}

// ---- requests ------------------------------------------------------------------------------------------------------

let cached = null; // the last position, for maximumAge
const watches = new Map(); // id → request
let nextWatch = 1;
const awaiting = new Set(); // requests waiting for the permission prompt's answer
const active = new Set(); // requests waiting for a position (one-shots until their first, watches until cleared)
let running = null; // null: native stopped, else the accuracy it runs at

const task = (fn) => g.setTimeout(fn, 0);
function call(fn, arg) {
  try { fn?.call(undefined, arg); } catch (e) { g.reportError ? g.reportError(e) : task(() => { throw e; }); }
}
const live = (req) => !req.watch || watches.get(req.watch) === req;
function finish(req) {
  g.clearTimeout(req.timer);
  req.timer = 0;
  awaiting.delete(req);
  active.delete(req);
  if (req.watch && watches.get(req.watch) === req) watches.delete(req.watch);
}
function fail(req, code, message) {
  if (!live(req)) return;
  if (!req.watch || code === 1) finish(req);
  else { g.clearTimeout(req.timer); req.timer = 0; }
  call(req.error, new GeolocationPositionError(KEY, code, message));
  update();
}

/** Native runs while a request waits, at high accuracy when one of them asked for it. */
function update() {
  const want = active.size || awaiting.size ? [...active, ...awaiting].some((r) => r.options.enableHighAccuracy) : null;
  if (want === running) return;
  running = want;
  if (want === null) geo("stop"); else geo("start", want);
}

function request(req) {
  const s = permissionState();
  if (s === "denied") return task(() => fail(req, 1));
  if (s === "prompt") {
    awaiting.add(req);
    return update();
  }
  acquire(req);
}

function acquire(req) {
  const { timeout, maximumAge } = req.options;
  if (cached && maximumAge > 0 && cached.timestamp >= Date.now() - maximumAge) {
    const position = cached;
    task(() => { if (live(req)) { if (!req.watch) finish(req); call(req.success, position); } });
    if (!req.watch) return;
  } else if (timeout === 0) {
    task(() => fail(req, 3));
    if (!req.watch) return;
  } else if (timeout < 2 ** 31) {
    req.timer = g.setTimeout(() => fail(req, 3), timeout);
  }
  active.add(req);
  update();
}

onNative("geo", (e) => {
  if (e.permission) {
    setState(e.permission);
  } else if (e.position && state === "granted" && active.size) {
    const position = (cached = new GeolocationPosition(KEY, e.position));
    for (const req of [...active]) {
      if (!live(req)) continue;
      g.clearTimeout(req.timer);
      req.timer = 0;
      if (!req.watch) finish(req);
      call(req.success, position);
    }
  } else if (e.error) {
    for (const req of [...active]) fail(req, e.error, e.message || undefined);
  }
  update();
});

// ---- the API -------------------------------------------------------------------------------------------------------

const where = (method) => `Failed to execute '${method}' on 'Geolocation': `;
const clamp = (v, d) => {
  if (v === undefined) return d;
  const n = Number(v);
  return Number.isNaN(n) ? 0 : Math.min(Math.max(Math.round(n), 0), MAX);
};
function parse(method, args) {
  if (args.length === 0) throw new TypeError(where(method) + "1 argument required, but only 0 present.");
  const [success, error, options] = args;
  if (typeof success !== "function") throw new TypeError(where(method) + "parameter 1 is not of type 'Function'.");
  if (error != null && typeof error !== "function") throw new TypeError(where(method) + "parameter 2 is not of type 'Function'.");
  if (options != null && typeof options !== "object" && typeof options !== "function") throw new TypeError(where(method) + "The provided value is not of type 'PositionOptions'.");
  const o = options ?? {};
  return { success, error: error ?? null, timer: 0, watch: 0,
    options: { enableHighAccuracy: !!o.enableHighAccuracy, timeout: clamp(o.timeout, MAX), maximumAge: clamp(o.maximumAge, 0) } };
}

export class Geolocation {
  constructor(key) { if (key !== KEY) throw illegal("Geolocation"); }
  getCurrentPosition(success, error, options) {
    request(parse("getCurrentPosition", arguments));
  }
  watchPosition(success, error, options) {
    const req = parse("watchPosition", arguments);
    req.watch = nextWatch++;
    watches.set(req.watch, req);
    request(req);
    return req.watch;
  }
  clearWatch(id) {
    if (arguments.length === 0) throw new TypeError(where("clearWatch") + "1 argument required, but only 0 present.");
    const req = watches.get(id | 0);
    if (req) { finish(req); update(); }
  }
  get [Symbol.toStringTag]() { return "Geolocation"; }
}

let instance = null;
export const geolocation = () => (instance ??= new Geolocation(KEY));
