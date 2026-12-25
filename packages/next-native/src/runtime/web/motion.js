// Device motion and orientation (W3C DeviceOrientation Event): `devicemotion`, `deviceorientation` and
// `deviceorientationabsolute` (Android only: Safari has neither it nor window.ondeviceorientationabsolute; window.js) on window as Chrome 157 fires them: events while a
// listener (or an on… property) is there, sensors off when the last one goes and while the app is in the background
// (natives pause them).
//   * devicemotion every 16 ms: acceleration (without gravity) and accelerationIncludingGravity in m/s², rotationRate
//     in deg/s, interval 16 (iOS: 1000 / 60, Core Motion's period); a field is null when the device has no such sensor.
//   * deviceorientation (absolute false: the game rotation vector, no compass) and deviceorientationabsolute
//     (absolute true: the rotation vector against magnetic north; Chrome fires it, Safari does not) from a quaternion,
//     converted to alpha / beta / gamma as Chromium does; fired when an angle moved by 0.1° or more.
//   * Readings rounded as Chrome rounds them (privacy): acceleration to 0.1 m/s², rotation rate to 0.1 deg/s, angles
//     to 0.1°. Values are in the device's own frame, whatever the screen's rotation (as both browsers).
//   * iOS as Safari: DeviceMotionEvent.requestPermission() / DeviceOrientationEvent.requestPermission() must be called
//     from a user gesture (else NotAllowedError) and answer "granted" or "denied"; no events before "granted". Core
//     Motion's sensors show no system prompt: "granted" when the app declares the use (next-native.config.json
//     `permissions.motion` → NSMotionUsageDescription), else "denied" with a log line. Android as Chrome 156:
//     requestPermission() answers "granted" at once (no gesture needed), events right away without it.
// Native (__nnWeb.motion): motion("info") → JSON {gate: bool (iOS: Safari's permission flow), declared: bool, sensors: "agrqQ" (a = linear
// acceleration, g = with gravity, r = gyroscope, q = relative orientation, Q = absolute), interval: ms}; motion("start", kinds)
// with kinds ⊆ "mo" + "O" (motion, relative, absolute orientation); motion("stop"). Samples every 16 ms through
// __nnWebEvent("motion", {a: [x, y, z], g: [x, y, z], r: [x, y, z] (deg/s), q: [x, y, z, w], Q: [x, y, z, w]}),
// each field only when its sensor runs. iOS JS/Web/iOS/NNMotion.swift (Core Motion, loaded on first use), Android
// js/NNMotion.kt (SensorManager).
import { DOMException, Event, hasListeners } from "./events.js";
import { onNative } from "./window.js";
import { userActivation } from "../dom-element.js";

const g = globalThis;
const native = (...args) => g.__nnWeb.motion?.(...args);
const KEY = Symbol("internal");
let info = null;
const nativeInfo = () => (info ??= JSON.parse(native("info") || '{"gate":false,"declared":false,"sensors":"","interval":16}'));
const num = (v) => (v === undefined || v === null ? null : Number(v));

export class DeviceMotionEventAcceleration {
  #x; #y; #z;
  constructor(key, x, y, z) {
    if (key !== KEY) throw new TypeError("Illegal constructor");
    this.#x = x; this.#y = y; this.#z = z;
  }
  get x() { return this.#x; }
  get y() { return this.#y; }
  get z() { return this.#z; }
  get [Symbol.toStringTag]() { return "DeviceMotionEventAcceleration"; }
}

export class DeviceMotionEventRotationRate {
  #alpha; #beta; #gamma;
  constructor(key, alpha, beta, gamma) {
    if (key !== KEY) throw new TypeError("Illegal constructor");
    this.#alpha = alpha; this.#beta = beta; this.#gamma = gamma;
  }
  get alpha() { return this.#alpha; }
  get beta() { return this.#beta; }
  get gamma() { return this.#gamma; }
  get [Symbol.toStringTag]() { return "DeviceMotionEventRotationRate"; }
}

const acceleration = (a) => (a ? new DeviceMotionEventAcceleration(KEY, num(a.x), num(a.y), num(a.z)) : null);

/** The permission flow (iOS; Chrome has none: `requestPermission` is not defined there). */
let permission = "prompt";
function requestPermission() {
  if (permission !== "prompt") return Promise.resolve(permission);
  // transient activation: a tap, click or key press in the last 5 s (HTML's user activation, WebKit's duration)
  if (!(g.performance.now() - userActivation.at <= 5000))
    return Promise.reject(new DOMException("Requesting device orientation or motion access requires a user gesture to prompt", "NotAllowedError"));
  permission = nativeInfo().declared ? "granted" : "denied";
  if (permission === "denied") g.console?.warn?.('next-native: DeviceMotionEvent / DeviceOrientationEvent need "permissions": {"motion": "<why the app needs it>"} in next-native.config.json (NSMotionUsageDescription); answering "denied"');
  update();
  return Promise.resolve(permission);
}

export class DeviceMotionEvent extends Event {
  #acceleration; #withGravity; #rotationRate; #interval;
  constructor(type, init = {}) {
    if (arguments.length === 0) throw new TypeError("Failed to construct 'DeviceMotionEvent': 1 argument required, but only 0 present.");
    super(type, init);
    this.#acceleration = acceleration(init?.acceleration);
    this.#withGravity = acceleration(init?.accelerationIncludingGravity);
    const r = init?.rotationRate;
    this.#rotationRate = r ? new DeviceMotionEventRotationRate(KEY, num(r.alpha), num(r.beta), num(r.gamma)) : null;
    this.#interval = Number(init?.interval ?? 0);
  }
  get acceleration() { return this.#acceleration; }
  get accelerationIncludingGravity() { return this.#withGravity; }
  get rotationRate() { return this.#rotationRate; }
  get interval() { return this.#interval; }
  get [Symbol.toStringTag]() { return "DeviceMotionEvent"; }
}

export class DeviceOrientationEvent extends Event {
  #alpha; #beta; #gamma; #absolute;
  constructor(type, init = {}) {
    if (arguments.length === 0) throw new TypeError("Failed to construct 'DeviceOrientationEvent': 1 argument required, but only 0 present.");
    super(type, init);
    this.#alpha = num(init?.alpha);
    this.#beta = num(init?.beta);
    this.#gamma = num(init?.gamma);
    this.#absolute = !!init?.absolute;
  }
  get alpha() { return this.#alpha; }
  get beta() { return this.#beta; }
  get gamma() { return this.#gamma; }
  get absolute() { return this.#absolute; }
  get [Symbol.toStringTag]() { return "DeviceOrientationEvent"; }
}

/** The static requestPermission(): Safari's flow on iOS; Chrome's on Android ("granted" at once, no gesture needed:
 *  Chrome 156 on Android, measured). */
export function installPermission() {
  const gate = nativeInfo().gate;
  for (const C of [DeviceMotionEvent, DeviceOrientationEvent])
    Object.defineProperty(C, "requestPermission", { value: { requestPermission() { return gate ? requestPermission() : Promise.resolve("granted"); } }.requestPermission, writable: true, configurable: true });
}

// ---- math (Chromium's: services/device/generic_sensor) -------------------------------------------------------------

const DEG = 180 / Math.PI;
/** Chromium's RoundToMultiple: half away from zero. */
const round = (v, m) => (v < 0 ? -m * Math.floor(-v / m + 0.5) : m * Math.floor(v / m + 0.5));
const ROTATION = 0.1 / DEG; // gyroscope readings round to 0.1° per second, in radians

/** alpha, beta, gamma (degrees) of a quaternion [x, y, z, w]: Android's getRotationMatrixFromVector, then Chromium's
 *  ComputeOrientationEulerAnglesFromRotationMatrix (the spec's ranges: alpha [0, 360), beta [-180, 180), gamma [-90, 90)). */
export function eulerAngles([x, y, z, w]) {
  const sq1 = 2 * x * x, sq2 = 2 * y * y, sq3 = 2 * z * z;
  const r = [1 - sq2 - sq3, 2 * x * y - 2 * z * w, 2 * x * z + 2 * y * w,
    2 * x * y + 2 * z * w, 1 - sq1 - sq3, 2 * y * z - 2 * x * w,
    2 * x * z - 2 * y * w, 2 * y * z + 2 * x * w, 1 - sq1 - sq2];
  let alpha, beta, gamma;
  if (r[8] > 0) {
    alpha = Math.atan2(-r[1], r[4]); beta = Math.asin(r[7]); gamma = Math.atan2(-r[6], r[8]);
  } else if (r[8] < 0) {
    alpha = Math.atan2(r[1], -r[4]); beta = -Math.asin(r[7]); beta += beta >= 0 ? -Math.PI : Math.PI; gamma = Math.atan2(r[6], -r[8]);
  } else if (r[6] > 0) {
    alpha = Math.atan2(-r[1], r[4]); beta = Math.asin(r[7]); gamma = -Math.PI / 2;
  } else if (r[6] < 0) {
    alpha = Math.atan2(r[1], -r[4]); beta = -Math.asin(r[7]); beta += beta >= 0 ? -Math.PI : Math.PI; gamma = -Math.PI / 2;
  } else {
    alpha = Math.atan2(r[3], r[0]); beta = r[7] > 0 ? Math.PI / 2 : -Math.PI / 2; gamma = 0;
  }
  if (alpha < 0) alpha += 2 * Math.PI;
  return [alpha * DEG, beta * DEG, gamma * DEG];
}

// ---- events --------------------------------------------------------------------------------------------------------

const TYPES = { devicemotion: "m", deviceorientation: "o", deviceorientationabsolute: "O" };
let running = ""; // the kinds native runs (native pauses them itself while the app is in the background)
const last = { o: null, O: null }; // the angles each orientation event fired last (Chrome's 0.1° threshold)

function wanted() {
  if (nativeInfo().gate && permission !== "granted") return "";
  let kinds = "";
  for (const [type, kind] of Object.entries(TYPES)) if (hasListeners(g, type)) kinds += kind;
  return kinds;
}

/** Starts, changes or stops native as the listeners, the permission and visibility say. */
export function update() {
  const kinds = wanted();
  if (kinds === running) return;
  for (const k of "oO") if (!kinds.includes(k)) last[k] = null;
  const first = [...kinds].filter((k) => !running.includes(k)).join("");
  running = kinds;
  if (!kinds) return native("stop");
  native("start", kinds);
  // a sensor the device lacks: one event with null values, as Chrome sends
  const sensors = nativeInfo().sensors;
  g.setTimeout(() => {
    if (first.includes("m") && !/[agr]/.test(sensors) && running.includes("m")) fire(new DeviceMotionEvent("devicemotion", { interval: nativeInfo().interval }));
    if (first.includes("o") && !sensors.includes("q") && running.includes("o")) fire(new DeviceOrientationEvent("deviceorientation", { absolute: false }));
    // (iOS: none, as Safari has no deviceorientationabsolute)
    if (first.includes("O") && !sensors.includes("Q") && !nativeInfo().gate && running.includes("O")) fire(new DeviceOrientationEvent("deviceorientationabsolute", { absolute: true }));
  }, 0);
}

function fire(e) {
  e.isTrusted = true;
  g.dispatchEvent(e);
}

const vector = (v, m) => (v ? { x: round(v[0], m), y: round(v[1], m), z: round(v[2], m) } : null);

function orientation(kind, q) {
  const angles = eulerAngles(q).map((v) => round(v, 0.1));
  if (angles[0] >= 360) angles[0] -= 360;
  const prev = last[kind];
  // Chromium's rule on the rounded angles, its doubles included (0.3 - 0.2 = 0.0999…: no event, as in Chrome)
  if (prev && angles.every((v, i) => Math.abs(v - prev[i]) < 0.1)) return;
  last[kind] = angles;
  const [alpha, beta, gamma] = angles;
  fire(new DeviceOrientationEvent(kind === "o" ? "deviceorientation" : "deviceorientationabsolute", { alpha, beta, gamma, absolute: kind === "O" }));
}

onNative("motion", (s) => {
  if (running.includes("m") && (s.a || s.g || s.r)) {
    const r = s.r ? { alpha: round(s.r[0] / DEG, ROTATION) * DEG, beta: round(s.r[1] / DEG, ROTATION) * DEG, gamma: round(s.r[2] / DEG, ROTATION) * DEG } : null;
    fire(new DeviceMotionEvent("devicemotion", { acceleration: vector(s.a, 0.1), accelerationIncludingGravity: vector(s.g, 0.1), rotationRate: r, interval: nativeInfo().interval }));
  }
  if (running.includes("o") && s.q) orientation("o", s.q);
  if (running.includes("O") && s.Q) orientation("O", s.Q);
});
