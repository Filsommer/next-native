// navigator: user agent and languages from native, onLine from the path monitor, clipboard (UIPasteboard), share
// (share.js: UIActivityViewController / ACTION_SEND, files too), sendBeacon (a keepalive fetch), vibrate (haptics: SPEC §10.8), geolocation and
// permissions (geolocation.js, permissions.js: loaded on first use), contacts (contacts.js: the system's contact picker;
// absent under a shell without its native, so `'contacts' in navigator` answers no there), credentials (credentials.js:
// WebAuthn's passkeys over the platform's authenticator), mediaDevices (media-recorder.js: the platform's recorder;
// both likewise absent under a shell without their native), wakeLock (wake-lock.js: the screen kept on; likewise).
// Natives (__nnWeb): navigatorInfo() → JSON {userAgent, platform, languages, hardwareConcurrency},
// clipboardWrite(text), clipboardRead(callbackId), share(json, callbackId), haptic(kind).
import { EventTarget, onListen, platformEvent } from "./events.js";
import { currentEnv, hasFoldApis, isOnline, nativeAsync, observe, postureListeners, startEnv } from "./window.js";

const g = globalThis;
const native = () => g.__nnWeb;
let info = null;
const navInfo = () => (info ??= JSON.parse(native().navigatorInfo()));

const clipboard = {
  writeText: (text) => Promise.resolve().then(() => { native().clipboardWrite(String(text)); }),
  readText: () => nativeAsync((id) => native().clipboardRead(id)),
  [Symbol.toStringTag]: "Clipboard",
};

/** navigator.devicePosture (Device Posture API, Chromium 132+): "folded" while a foldable is half opened (book, tabletop),
 *  else "continuous"; `change` events follow the native posture. */
class DevicePosture extends EventTarget {
  #handler = null;
  constructor() {
    super();
    onListen(this, (type) => { if (type === "change") startEnv(); });
    postureListeners.add(() => this.dispatchEvent(platformEvent("change")));
  }
  get type() { return currentEnv().posture ?? "continuous"; }
  get onchange() { return this.#handler; }
  set onchange(fn) {
    if (this.#handler) this.removeEventListener("change", this.#handler);
    this.#handler = typeof fn === "function" ? fn : null;
    if (this.#handler) this.addEventListener("change", this.#handler);
  }
  get [Symbol.toStringTag]() { return "DevicePosture"; }
}
let posture = null;
let storageManager = null;

/** navigator.vibrate (Vibration API) as haptics: each vibration of the pattern an impact by its length (< 15 ms light,
 *  < 35 ms medium, else heavy: a feedback generator has no duration), at its start; 0 or [] cancels the pattern's rest,
 *  as a new call does. Durations convert as WebIDL unsigned long like browsers (NaN / 'abc' 0, -1 wraps to 2^32 - 1;
 *  only a BigInt or Symbol throws), then clamp to 10 s as Chrome does. */
let vibrations = [];
const ms = (v) => {
  const n = Math.trunc(+v);
  return Number.isFinite(n) ? Math.min(((n % 2 ** 32) + 2 ** 32) % 2 ** 32, 10000) : 0;
};
function vibrate(pattern) {
  const seq = pattern !== null && typeof pattern === "object" && typeof pattern[Symbol.iterator] === "function";
  const list = (seq ? Array.from(pattern) : [pattern]).slice(0, 32).map(ms);
  for (const t of vibrations) g.clearTimeout(t); // a call replaces the pattern playing
  vibrations = [];
  let at = 0;
  for (let i = 0; i < list.length; i += 2) {
    const d = list[i];
    if (d > 0) {
      const kind = d < 15 ? "light" : d < 35 ? "medium" : "heavy";
      if (at === 0) native().haptic(kind);
      else vibrations.push(g.setTimeout(() => native().haptic(kind), at));
    }
    at += d + (list[i + 1] ?? 0);
  }
  return true;
}

export class Navigator {
  get devicePosture() { return hasFoldApis() ? (posture ??= new DevicePosture()) : undefined; }
  get userAgent() { return navInfo().userAgent; }
  get appVersion() { return navInfo().userAgent.replace(/^Mozilla\//, ""); }
  get appName() { return "Netscape"; }
  get appCodeName() { return "Mozilla"; }
  get product() { return "Gecko"; }
  // Safari's on iOS, Chrome's on Android (the Android twin's platform is "Linux armv8l"): libraries sniff it for Safari
  get vendor() { return /^Linux/.test(navInfo().platform) ? "Google Inc." : "Apple Computer, Inc."; }
  get platform() { return navInfo().platform; }
  get language() { return navInfo().languages[0]; }
  get languages() { return navInfo().languages; }
  get hardwareConcurrency() { return navInfo().hardwareConcurrency; }
  get maxTouchPoints() { return 5; }
  get cookieEnabled() { return true; }
  get webdriver() { return false; }
  get onLine() {
    observe("network");
    return isOnline();
  }
  get clipboard() { return clipboard; }
  get geolocation() { return require("./geolocation.js").geolocation(); } // CoreLocation / LocationManager
  get permissions() { return require("./permissions.js").permissions(); }
  get storage() { return (storageManager ??= new g.StorageManager()); } // web/storage-manager.js
  // Web Share (title, text, url, files): web/share.js, loaded on first use
  canShare(data) { return require("./share.js").canShare(data); }
  share(data) { return require("./share.js").share(data); }
  vibrate(pattern) {
    if (arguments.length === 0) throw new TypeError("navigator.vibrate: 1 argument required, but only 0 present");
    return vibrate(pattern);
  }
  sendBeacon(url, data) {
    // (this runtime's fetch: a beacon never goes through a page script's window.fetch, as in Chrome)
    require("./fetch.js").fetch(url, { method: "POST", body: data ?? null, keepalive: true, credentials: "include" }).catch(() => {});
    return true;
  }
  get [Symbol.toStringTag]() { return "Navigator"; }
}
// (a getter on the prototype as Chrome's, only where the shell has the picker: JS can come over the air to an older one)
if (typeof g.__nnWeb?.contacts === "function")
  Object.defineProperty(Navigator.prototype, "contacts", { get() { return require("./contacts.js").contacts(); }, enumerable: true, configurable: true });
// (navigator.credentials: a getter on the prototype as Chrome's, only where the shell has WebAuthn's native)
if (typeof g.__nnWeb?.webauthn === "function")
  Object.defineProperty(Navigator.prototype, "credentials", { get() { return require("./credentials.js").credentials(); }, enumerable: true, configurable: true });
// (navigator.wakeLock: the Screen Wake Lock API, wake-lock.js; only where the shell keeps the screen on)
if (typeof g.__nnWeb?.wakeLock === "function")
  Object.defineProperty(Navigator.prototype, "wakeLock", { get() { return require("./wake-lock.js").wakeLock(); }, enumerable: true, configurable: true });
if (typeof g.__nnWeb?.mic === "function")
  Object.defineProperty(Navigator.prototype, "mediaDevices", { get() { return require("./media-recorder.js").mediaDevices(); }, enumerable: true, configurable: true });
