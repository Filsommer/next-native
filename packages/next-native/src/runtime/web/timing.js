// requestAnimationFrame on the native display link (CADisplayLink; it only runs while callbacks are queued) and the
// User Timing part of `performance` (mark, measure, entries). `performance.now()` comes from the prelude and shares
// the display link's clock, so rAF timestamps compare with it.
import { geometryChanged } from "./style-epoch.js";
import { DOMException } from "./events.js";

const g = globalThis;

let frame = new Map(); // id -> callback, for the next frame
let running = null; // the callbacks of the frame being run (cancelAnimationFrame can still skip those not run yet)
let nextId = 1;
let requested = false;
let moveFrames = 0;
let eventType;
export function setFrameEventType(resolve) { eventType = resolve; }
const request = () => { if (!requested) { requested = true; g.__nnWeb.requestFrame(); } };
// the frame's steps before its rAF callbacks (window.js: the page's scroll and scrollend events, as Chrome runs the
// scroll steps of "update the rendering" before the animation frame callbacks)
const steps = new Set();

/** Runs `step` at the start of the next frame, before its rAF callbacks (once, however often it is asked). */
export function beforeNextFrame(step) {
  steps.add(step);
  request();
}

export function requestAnimationFrame(callback) {
  if (typeof callback !== "function") throw new TypeError("requestAnimationFrame: argument is not a function");
  const type = eventType?.();
  if (type === "pointermove" || type === "touchmove") moveFrames = 2;
  request();
  frame.set(nextId, callback);
  return nextId++;
}

// requestIdleCallback (Cooperative Scheduling of Background Tasks): no idle-period signal natively, so a callback runs as a
// timer task after the next frame, with a 50 ms budget (the spec's cap) and `didTimeout` false, as when the page is idle
// (Chrome's answer in an idle tab); one whose `timeout` passes first runs then with `didTimeout` true and no time left.
let idleId = 0;
const idle = new Map();
export function requestIdleCallback(callback, options) {
  if (typeof callback !== "function") throw new TypeError("Failed to execute 'requestIdleCallback' on 'Window': parameter 1 is not of type 'Function'.");
  const id = ++idleId;
  idle.set(id, callback);
  const run = (didTimeout) => {
    if (!idle.delete(id)) return;
    const end = performance.now() + 50;
    callback({ didTimeout, timeRemaining: () => (didTimeout ? 0 : Math.max(0, end - performance.now())) });
  };
  requestAnimationFrame(() => setTimeout(run, 0, false));
  if (options && options.timeout > 0) setTimeout(run, options.timeout, true);
  return id;
}
export function cancelIdleCallback(id) { idle.delete(id); }
export function cancelAnimationFrame(id) {
  if (frame.delete(id) && !frame.size) moveFrames = 0;
  running?.delete(id);
}

/** Native, once per requested display-link frame: `timestamp` is the frame's start in performance.now() ms. */
g.__nnWebFrame = (timestamp) => {
  geometryChanged();
  requested = false;
  // UIKit can queue a move and a display tick together. By the time the
  // move runs in JS it's too late to request that tick. Reserve the next
  // tick to avoid half-rate drags, plus one in case a slow drag skips a sample.
  if (moveFrames) {
    moveFrames--;
    request();
  }
  if (steps.size) {
    const run = [...steps];
    steps.clear();
    for (const step of run) try { step(timestamp); } catch (e) { g.reportError(e); }
  }
  running = frame;
  frame = new Map();
  for (const [id, callback] of running) {
    running.delete(id);
    try { callback(timestamp); } catch (e) { g.reportError(e); }
  }
  running = null;
};

class PerformanceEntry {
  constructor(name, entryType, startTime, duration, detail) {
    Object.assign(this, { name, entryType, startTime, duration, detail: detail ?? null });
  }
  toJSON() { return { ...this }; }
}

/** PerformanceObserver: native screens have no paint, navigation, resource or event timings, so it supports no entry
 *  type and observes nothing (instrumentation-browser-globals: Datadog RUM and Sentry's browser tracing read
 *  `PerformanceObserver.supportedEntryTypes` unguarded; next/image's LCP check observes nothing, as in a browser
 *  without the type). */
export class PerformanceObserver {
  static get supportedEntryTypes() { return []; }
  constructor(callback) { if (typeof callback !== "function") throw new TypeError("Failed to construct 'PerformanceObserver': The callback provided as parameter 1 is not a function."); }
  observe() {}
  disconnect() {}
  takeRecords() { return []; }
}

export function installUserTiming(performance) {
  let entries = [];
  const find = (name) => {
    for (let i = entries.length - 1; i >= 0; i--) if (entries[i].entryType === "mark" && entries[i].name === name) return entries[i].startTime;
    throw new DOMException(`The mark '${name}' does not exist.`, "SyntaxError");
  };
  const time = (t) => (typeof t === "string" ? find(t) : t);
  const clear = (type) => (name) => { entries = entries.filter((e) => e.entryType !== type || (name !== undefined && e.name !== name)); };
  Object.assign(performance, {
    mark(name, options = {}) {
      const e = new PerformanceEntry(String(name), "mark", options.startTime ?? performance.now(), 0, options.detail);
      entries.push(e);
      return e;
    },
    measure(name, start, end) {
      let s = 0, e = performance.now(), detail;
      if (typeof start === "object" && start !== null) {
        detail = start.detail;
        if (start.start !== undefined) s = time(start.start);
        if (start.end !== undefined) e = time(start.end);
        if (start.duration !== undefined) start.start !== undefined ? (e = s + start.duration) : (s = e - start.duration);
      } else {
        if (start !== undefined) s = time(start);
        if (end !== undefined) e = time(end);
      }
      const entry = new PerformanceEntry(String(name), "measure", s, e - s, detail);
      entries.push(entry);
      return entry;
    },
    getEntries: () => [...entries],
    getEntriesByType: (type) => entries.filter((e) => e.entryType === type),
    getEntriesByName: (name, type) => entries.filter((e) => e.name === name && (type === undefined || e.entryType === type)),
    clearMarks: clear("mark"),
    clearMeasures: clear("measure"),
    toJSON: () => ({ timeOrigin: performance.timeOrigin }),
  });
}
