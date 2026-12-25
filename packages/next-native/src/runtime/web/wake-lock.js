// navigator.wakeLock (the Screen Wake Lock API) as the spec's steps and Chrome 158 runs
// them (wake_lock.cc, wake_lock_sentinel.cc; the report's Chrome oracle): the screen stays on while the page holds a sentinel.
//   * request(type = "screen"): a type other than "screen" is a TypeError (WebIDL's enum); a hidden page is a
//     NotAllowedError (Chrome's answer; the editor's draft now says InvalidStateError), checked when called and
//     again in the task that resolves (a page hidden in between). The permission is always granted (no prompt, as Chrome). The first sentinel takes the platform's lock, later ones share it.
//   * WakeLockSentinel: `released`, `type`, `release()` (the "release" event fires inside the call, before its promise
//     settles; a second call does nothing), `onrelease`. The last sentinel released lets the platform's lock go.
//   * The page hidden (visibilitychange to "hidden": the app in the background, the system sign-in's sheet): every
//     sentinel is released, their "release" events before the visibilitychange event (HTML's "page visibility change
//     steps"). Coming back takes nothing again: apps request anew on "visible", as on the web.
// Native (__nnWeb.wakeLock(on)): iOS JS/Web/iOS/NNWakeLock.swift (UIApplication.isIdleTimerDisabled, counted over
// islands contexts), Android js/NNWebBridge.kt + app/NNWakeLock.kt (FLAG_KEEP_SCREEN_ON on the activity's window).
import { DOMException, EventTarget, defineEventHandlers, platformEvent } from "./events.js";
import { observe, visibilityListeners, visibilityState } from "./window.js";

const g = globalThis;
const KEY = Symbol("internal");
const active = []; // the document's [[ActiveLocks]]["screen"]
let held = false; // the platform's lock as last asked

const platform = (on) => {
  if (held === on) return;
  held = on;
  g.__nnWeb.wakeLock(on);
};

/** "release a wake lock": out of the list, the platform's lock goes with the last one, [[Released]], then the event. */
function releaseLock(lock) {
  const i = active.indexOf(lock);
  if (i < 0) return;
  active.splice(i, 1);
  if (!active.length) platform(false);
  lock[KEY].released = true;
  lock.dispatchEvent(platformEvent("release"));
}

export class WakeLockSentinel extends EventTarget {
  constructor(key, type) {
    if (key !== KEY) throw new TypeError("Failed to construct 'WakeLockSentinel': Illegal constructor");
    super();
    Object.defineProperty(this, KEY, { value: { released: false, type } });
  }
  get released() { return this[KEY].released; }
  get type() { return this[KEY].type; }
  release() {
    releaseLock(this);
    return Promise.resolve(undefined);
  }
  get [Symbol.toStringTag]() { return "WakeLockSentinel"; }
}
defineEventHandlers(WakeLockSentinel.prototype, ["release"]);

const hidden = () => visibilityState() === "hidden";
const notVisible = () => new DOMException("Failed to execute 'request' on 'WakeLock': The requesting page is not visible", "NotAllowedError");

export class WakeLock {
  constructor(key) { if (key !== KEY) throw new TypeError("Failed to construct 'WakeLock': Illegal constructor"); }
  request(type = "screen") {
    const t = String(type);
    if (t !== "screen")
      return Promise.reject(new TypeError(`Failed to execute 'request' on 'WakeLock': The provided value '${t}' is not a valid enum value of type WakeLockType.`));
    if (hidden()) return Promise.reject(notVisible());
    // (the permission, granted, then a task: the page may have gone hidden meanwhile)
    return new Promise((resolve, reject) => g.setTimeout(() => {
      if (hidden()) return reject(notVisible());
      const lock = new WakeLockSentinel(KEY, t);
      active.push(lock);
      platform(true);
      resolve(lock);
    }, 0));
  }
  get [Symbol.toStringTag]() { return "WakeLock"; }
}

let wakeLockObject = null;
/** navigator.wakeLock ([SameObject]); the app's visibility is followed from the first use on. */
export function wakeLock() {
  if (!wakeLockObject) {
    wakeLockObject = new WakeLock(KEY);
    observe("lifecycle");
    // HTML's page visibility change steps: before the visibilitychange event (window.js)
    visibilityListeners.add((state) => { if (state === "hidden") for (const lock of active.slice()) releaseLock(lock); });
  }
  return wakeLockObject;
}
