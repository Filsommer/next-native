// Geolocation and, in binaries with @next-native/push, notifications and push are live.
// Other names use Chrome's fresh profile defaults, except for the microphone where supported.
import { DOMException, EventTarget, defineEventHandlers, hasListeners, onListen, onUnlisten, platformEvent } from "./events.js";
import { foregroundListeners, hasPush, observe } from "./window.js";

const g = globalThis;
const KEY = Symbol("internal");
const FIXED = {
  notifications: "prompt", midi: "prompt", camera: "prompt", microphone: "prompt", "background-fetch": "granted",
  "background-sync": "granted", "persistent-storage": "prompt", accelerometer: "granted", gyroscope: "granted",
  magnetometer: "granted", "screen-wake-lock": "granted", "display-capture": "prompt", "clipboard-read": "prompt",
  "clipboard-write": "granted", "payment-handler": "granted", "idle-detection": "prompt", "periodic-background-sync": "denied",
  "storage-access": "granted", "window-management": "prompt", "local-fonts": "prompt", "captured-surface-control": "prompt",
  "keyboard-lock": "granted", "pointer-lock": "granted", "local-network-access": "prompt",
};

const watching = new Set();
const notification = (name) => name === "notifications" || name === "push";
function notificationState() {
  try {
    const value = g.__nnModules.callSync("Push", "permission");
    if (value === "granted" || value === "denied") return value;
  } catch {}
  return "prompt"; // Notification.permission's "default"
}
function refreshNotifications() {
  const state = notificationState();
  for (const s of watching) if (notification(s.name)) s._changed(state);
}
let observingPush = false;
function watchNotifications() {
  if (observingPush) return;
  observingPush = true;
  observe("lifecycle");
  foregroundListeners.add(refreshNotifications);
  g.addEventListener("nn-push:permissionchange", refreshNotifications);
}

// Keep geolocation lazy: release builds may omit it.
let geo;
const permissionState = () => {
  if (!geo) {
    geo = require("./geolocation.js");
    geo.onPermissionChange((state) => { for (const s of watching) if (s.name === "geolocation") s._changed(state); });
  }
  return geo.permissionState();
};

export class PermissionStatus extends EventTarget {
  #name; #state;
  constructor(key, name, state) {
    if (key !== KEY) throw new TypeError("Failed to construct 'PermissionStatus': Illegal constructor");
    super();
    this.#name = name;
    this.#state = state;
    if (name === "geolocation" || (notification(name) && hasPush())) {
      onListen(this, (type) => {
        if (type !== "change" || watching.has(this)) return;
        this.#state = this.state;
        watching.add(this);
      });
      onUnlisten(this, () => { if (!hasListeners(this, "change")) watching.delete(this); });
    }
  }
  get name() { return this.#name; }
  get state() {
    // A caller can keep a status without ever registering a listener.
    if (!watching.has(this)) {
      if (this.#name === "geolocation") return permissionState();
      if (notification(this.#name) && hasPush()) return notificationState();
    }
    return this.#state;
  }
  _changed(state) {
    if (state === this.#state) return;
    this.#state = state;
    this.dispatchEvent(platformEvent("change"));
  }
  get [Symbol.toStringTag]() { return "PermissionStatus"; }
}
defineEventHandlers(PermissionStatus.prototype, ["change"]);

const where = "Failed to execute 'query' on 'Permissions': ";
export class Permissions {
  constructor(key) { if (key !== KEY) throw new TypeError("Failed to construct 'Permissions': Illegal constructor"); }
  query(descriptor) {
    try {
      if (arguments.length === 0) throw new TypeError(where + "1 argument required, but only 0 present.");
      if (descriptor === null || (typeof descriptor !== "object" && typeof descriptor !== "function")) throw new TypeError(where + "parameter 1 is not of type 'object'.");
      const name = descriptor.name;
      if (name === undefined) throw new TypeError(where + "Failed to read the 'name' property from 'PermissionDescriptor': Required member is undefined.");
      const n = String(name);
      if (n === "geolocation") return Promise.resolve(new PermissionStatus(KEY, n, permissionState()));
      if (n === "microphone" && typeof g.__nnWeb?.mic === "function") return Promise.resolve(new PermissionStatus(KEY, n, g.__nnWeb.mic("state", "", 0)));
      if (n === "push" && !descriptor.userVisibleOnly) throw new DOMException(where + "Push Permission without userVisibleOnly:true isn't supported yet.", "NotSupportedError");
      if (notification(n) && hasPush()) {
        watchNotifications();
        return Promise.resolve(new PermissionStatus(KEY, n, notificationState()));
      }
      if (n === "push") return Promise.resolve(new PermissionStatus(KEY, n, "prompt"));
      if (n === "fullscreen" && !descriptor.allowWithoutGesture) throw new TypeError(where + "Fullscreen Permission only supports allowWithoutGesture:true.");
      const state = n === "fullscreen" ? "granted" : FIXED[n];
      if (!state) throw new TypeError(where + `Failed to read the 'name' property from 'PermissionDescriptor': The provided value '${n}' is not a valid enum value of type PermissionName.`);
      return Promise.resolve(new PermissionStatus(KEY, n, state));
    } catch (e) {
      return Promise.reject(e);
    }
  }
  get [Symbol.toStringTag]() { return "Permissions"; }
}

let instance = null;
export const permissions = () => (instance ??= new Permissions(KEY));
