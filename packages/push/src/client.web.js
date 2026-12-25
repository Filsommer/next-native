// @next-native/push/client on the web (Next's server and browser builds; the export condition `default`). The
// browser's own Notification permission and Badging API where they exist. Web Push subscriptions (a service worker +
// VAPID on most browsers) are not in this version: subscribe() rejects NotSupportedError, so one code path serves the
// app and the site. Inside a next-native web island (`window.__nnModules`) the calls go to the app's Push module.
import { MODULE, PACKAGE } from './name.js';

const win = () => (typeof window === 'undefined' ? undefined : window);
const bridge = () => win()?.__nnModules;
const browserNotification = () => (typeof win()?.Notification === 'function' ? win().Notification : undefined);

function error(message, name) {
  if (typeof DOMException === 'function') return new DOMException(message, name);
  const e = new Error(message);
  e.name = name;
  return e;
}

/** Whether push subscriptions work here: in a browser no (not in this version), in a web island when the app has the module. */
export const isSupported = () => bridge() !== undefined;

export class Notification {
  constructor() {
    throw new TypeError(`${PACKAGE}: local notifications (new Notification()) are not in this version`);
  }
  static get permission() {
    return browserNotification()?.permission ?? 'denied';
  }
  static requestPermission(options) {
    const b = bridge();
    if (b) return b.call(MODULE, 'requestPermission', { provisional: !!(options && options.provisional) });
    const N = browserNotification();
    return N ? Promise.resolve(N.requestPermission()) : Promise.resolve('denied');
  }
}

const wrap = (json) => json && { ...json, expirationTime: null, toJSON: () => ({ endpoint: json.endpoint, expirationTime: null, platform: json.platform, environment: json.environment }),
  unsubscribe: () => bridge().call(MODULE, 'unsubscribe') };

export const pushManager = {
  async subscribe() {
    const b = bridge();
    if (b) return wrap(await b.call(MODULE, 'subscribe', { origin: win().location.origin }));
    throw error(`${PACKAGE}: web push subscriptions are not in this version (only the app's)`, 'NotSupportedError');
  },
  async getSubscription() {
    const b = bridge();
    return b ? wrap(await b.call(MODULE, 'getSubscription')) : null;
  },
  async permissionState() {
    const state = Notification.permission;
    return state === 'default' ? 'prompt' : state;
  },
};

const nav = () => (typeof navigator === 'undefined' ? undefined : navigator);
export const setAppBadge = async (count = 0) => {
  const b = bridge();
  if (b) return b.call(MODULE, 'setBadge', Math.max(0, Math.floor(Number(count) || 0)));
  if (typeof nav()?.setAppBadge === 'function') return nav().setAppBadge(count);
};
export const clearAppBadge = async () => {
  const b = bridge();
  if (b) return b.call(MODULE, 'setBadge', 0);
  if (typeof nav()?.clearAppBadge === 'function') return nav().clearAppBadge();
};

const none = () => () => {};
export const push = {
  isSupported,
  onNotification: none,
  onNotificationClick: none,
  onSubscriptionChange: none,
  setForeground: async () => {},
  getLastNotification: async () => ({ received: null, clicked: null }),
  setAppBadge,
  clearAppBadge,
};

export default push;
