// @next-native/push/client inside the app (export condition `next-native`: the islands bundle of both platforms).
// The Push module: iOS native/ios/PushModule.swift (APNs), Android native/android/PushModule.kt (FCM); one contract.
// The shape borrows the web's names (README "The client API"): Notification.permission / requestPermission(),
// pushManager.subscribe() / getSubscription() / permissionState(), navigator-style setAppBadge() / clearAppBadge().
import { callNative, callNativeSync, hasNative, platform } from '@next-native/core/platform';
import { EVENTS, MODULE, PACKAGE } from './name.js';

const supported = () => (platform === 'ios' || platform === 'android') && hasNative(MODULE);

const unsupported = () => DOMExceptionLike(`${PACKAGE}: this app binary has no ${MODULE} module (rebuild the app after installing the package)`, 'NotSupportedError');

// DOMException exists in the islands runtime; a plain Error with the same name otherwise
function DOMExceptionLike(message, name) {
  if (typeof DOMException === 'function') return new DOMException(message, name);
  const e = new Error(message);
  e.name = name;
  return e;
}

// native rejections carry a code (NotAllowedError, E_REGISTER): the web's DOMException names where one applies
const rethrow = (e) => {
  const code = e && e.code;
  throw code === 'NotAllowedError' ? DOMExceptionLike(e.message, 'NotAllowedError') : e;
};

const call = (method, ...args) => (supported() ? callNative(MODULE, method, ...args).catch(rethrow) : Promise.reject(unsupported()));

/** Whether push works in this app binary (an iOS or Android build with the module). */
export const isSupported = () => supported();

/** The web's Notification permission API (a notification is shown by the system from a push; `new Notification()`
 *  for local notifications is not in this version). */
export class Notification {
  constructor() {
    throw new TypeError(`${PACKAGE}: local notifications (new Notification()) are not in this version`);
  }
  /** 'granted' | 'denied' | 'default' (synchronous, as on the web; 'denied' where push is unsupported). */
  static get permission() {
    if (!supported()) return 'denied';
    try { return callNativeSync(MODULE, 'permission'); } catch { return 'default'; }
  }
  /** Asks once (iOS shows its prompt only the first time); resolves the resulting state. `{ provisional: true }`:
   *  iOS's quiet authorization without a prompt (notifications go to Notification Center only). */
  static requestPermission(options) {
    return call('requestPermission', { provisional: !!(options && options.provisional) });
  }
}

class PushSubscription {
  constructor(json) {
    this.endpoint = json.endpoint;
    this.platform = json.platform;
    this.environment = json.environment;
    this.token = json.token;
    this.topic = json.topic;
    this.expirationTime = null;
    this.options = { userVisibleOnly: true, applicationServerKey: null };
  }
  /** What the app POSTs to its server (the sender's routes take it as is). */
  toJSON() {
    return { endpoint: this.endpoint, expirationTime: null, platform: this.platform, environment: this.environment };
  }
  /** Stops pushes to this app install (iOS unregisters; tell your server too: the route's DELETE). */
  unsubscribe() {
    return call('unsubscribe');
  }
}

const origin = () => (typeof location !== 'undefined' && location.origin && location.origin !== 'null' ? location.origin : undefined);

export const pushManager = {
  /** Asks for the permission if not yet decided, then registers with APNs (iOS) / FCM (Android); resolves the
   *  subscription (its endpoint carries the device token). Rejects NotAllowedError when notifications are denied,
   *  E_CONFIG on Android when the build has no Firebase configuration. Call it at each launch (Apple asks apps to
   *  register every launch; FCM tokens change too) and POST the result: the server's store keeps one row per token. */
  async subscribe() {
    return new PushSubscription(await call('subscribe', { origin: origin() }));
  },
  /** The current subscription, or null when the app never subscribed (or unsubscribed). */
  async getSubscription() {
    if (!supported()) return null;
    const json = await call('getSubscription');
    return json ? new PushSubscription(json) : null;
  },
  /** The web's PushManager.permissionState(): 'granted' | 'denied' | 'prompt'. */
  async permissionState() {
    if (!supported()) return 'denied';
    const state = await call('queryPermission');
    return state === 'default' ? 'prompt' : state;
  },
};

// The Badging API's names (navigator.setAppBadge / clearAppBadge on the web). Android has no app badge count
// (launchers show a dot per notification): resolves false there.
export const setAppBadge = (count = 0) => call('setBadge', Math.max(0, Math.floor(Number(count) || 0)));
export const clearAppBadge = () => call('setBadge', 0);

let lastLiveClick = null;

function listen(kind, callback) {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
  const type = `${EVENTS}:${kind}`;
  const handler = (e) => callback(e.detail);
  window.addEventListener(type, handler);
  return () => window.removeEventListener(type, handler);
}

export const push = {
  isSupported,
  /** A notification arrived while the app is open: `{ id, title, body, subtitle?, badge?, navigate?, data?,
   *  timestamp }`. Shown as a banner too (iOS) / a notification in the app's channel (Android) unless
   *  `setForeground('hide')`. Returns the unsubscribe function. */
  onNotification: (callback) => listen('notification', callback),
  /** The user tapped a notification: the same shape + `action`, `opened` (whether its `navigate` route opened). The
   *  route opens by itself; this is for counting / state. A tap no listener received (a cold launch's) is replayed
   *  to the first listener added later. */
  onNotificationClick(callback) {
    const off = listen('click', (click) => {
      // a tap a listener got live is taken: a listener added later does not get it again (one event's detail is one
      // object for all its listeners; native calls run in order, so a later registration's takeClick finds nothing)
      if (click !== lastLiveClick && supported()) { lastLiveClick = click; void callNative(MODULE, 'takeClick').catch(() => {}); }
      callback(click);
    });
    if (supported()) void callNative(MODULE, 'takeClick').then((click) => { if (click) callback(click); }, () => {});
    return off;
  },
  /** The token changed while the app runs (rare): POST the new subscription. */
  onSubscriptionChange: (callback) => listen('subscriptionchange', (json) => callback(new PushSubscription(json))),
  /** 'show' (the default: banner, list, sound, badge while the app is open) or 'hide' (only onNotification). */
  setForeground: (mode) => call('setForeground', mode === 'hide' ? 'hide' : 'show'),
  /** The last notification received in the foreground and the last one tapped in this run (or null). */
  getLastNotification: () => (supported() ? call('last') : Promise.resolve({ received: null, clicked: null })),
  setAppBadge,
  clearAppBadge,
};

export default push;
