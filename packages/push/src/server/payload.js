// A notification (Declarative Web Push's names where it has one: title, body, navigate, app_badge, silent) → an APNs
// request: its JSON body and headers (Apple: "Sending notification requests to APNs", "Generating a remote
// notification"). The client reads `navigate` and `data` at the payload's top level (native/ios/PushModule.swift).

export const APNS_MAX_BYTES = 4096;

/**
 * @param {import('./index.d.ts').PushNotification} n
 * @returns {{ body: string, headers: Record<string, string> }}
 */
export function apnsRequest(n, topic) {
  if (!n || typeof n !== 'object') throw new TypeError('push: a notification is an object ({ title, body, navigate, … })');
  if (typeof n.title !== 'string' && typeof n.body !== 'string') throw new TypeError('push: a notification needs a title or a body');
  const alert = {};
  if (n.title != null) alert.title = String(n.title);
  if (n.subtitle != null) alert.subtitle = String(n.subtitle);
  if (n.body != null) alert.body = String(n.body);
  const aps = { alert };
  const badge = n.badge ?? n.app_badge;
  if (badge != null) {
    if (!Number.isInteger(badge) || badge < 0) throw new TypeError('push: badge must be a whole number ≥ 0 (0 clears it)');
    aps.badge = badge;
  }
  if (!n.silent) aps.sound = typeof n.sound === 'string' ? n.sound : 'default';
  if (n.threadId != null) aps['thread-id'] = String(n.threadId);
  if (n.category != null) aps.category = String(n.category);
  const payload = { aps };
  if (n.navigate != null) {
    if (typeof n.navigate !== 'string' || !n.navigate) throw new TypeError('push: navigate is a URL string (a path like /orders/42, or an absolute URL)');
    payload.navigate = n.navigate;
  }
  if (n.data !== undefined) payload.data = n.data;
  const body = JSON.stringify(payload);
  const size = Buffer.byteLength(body);
  if (size > APNS_MAX_BYTES) {
    const e = new RangeError(`push: the payload is ${size} bytes; APNs takes at most ${APNS_MAX_BYTES}`);
    e.reason = 'PayloadTooLarge';
    throw e;
  }
  const headers = {
    'apns-push-type': 'alert',
    'apns-priority': n.urgency === 'low' || n.urgency === 'very-low' ? '5' : '10',
    'apns-topic': topic,
  };
  if (n.ttl != null) {
    if (!(n.ttl >= 0)) throw new TypeError('push: ttl is seconds ≥ 0');
    // 0: deliver now or never (Apple: "attempts to deliver the notification only once and doesn't store it")
    headers['apns-expiration'] = n.ttl === 0 ? '0' : String(Math.floor(Date.now() / 1000) + Math.floor(n.ttl));
  }
  if (n.tag != null) {
    // the web's `tag` replaces an earlier notification with the same tag: APNs' collapse id (≤ 64 bytes)
    if (Buffer.byteLength(String(n.tag)) > 64) throw new TypeError('push: tag is at most 64 bytes (apns-collapse-id)');
    headers['apns-collapse-id'] = String(n.tag);
  }
  if (n.id != null) headers['apns-id'] = String(n.id);
  return { body, headers };
}

/** FCM keeps a message's `notification` + `data` under 4096 bytes (Firebase: "Maximum payload for both message types"). */
export const FCM_MAX_BYTES = 4096;

/**
 * A notification → an FCM HTTP v1 `message` for one registration token. FCM shows `notification` itself while the app is
 * in the background (channel and icon: the module's manifest meta-data) and a tap starts the app with `data` as intent
 * extras; `data` values are strings: `navigate`, the app's `data` as JSON text, and `title` / `body` again so a tap's
 * click event carries them (native/android/PushModule.kt).
 * @param {import('./index.d.ts').PushNotification} n
 */
export function fcmMessage(n, token) {
  if (!n || typeof n !== 'object') throw new TypeError('push: a notification is an object ({ title, body, navigate, … })');
  if (typeof n.title !== 'string' && typeof n.body !== 'string') throw new TypeError('push: a notification needs a title or a body');
  const notification = {};
  if (n.title != null) notification.title = String(n.title);
  if (n.body != null) notification.body = String(n.body);
  const data = { ...notification };
  if (n.navigate != null) {
    if (typeof n.navigate !== 'string' || !n.navigate) throw new TypeError('push: navigate is a URL string (a path like /orders/42, or an absolute URL)');
    data.navigate = n.navigate;
  }
  if (n.data !== undefined) data.data = JSON.stringify(n.data);
  const android = { priority: n.urgency === 'low' || n.urgency === 'very-low' ? 'normal' : 'high' };
  const shown = {};
  const badge = n.badge ?? n.app_badge;
  if (badge != null) {
    if (!Number.isInteger(badge) || badge < 0) throw new TypeError('push: badge must be a whole number ≥ 0 (0 clears it)');
    if (badge > 0) shown.notification_count = badge; // the launcher's count where it shows one
  }
  if (n.tag != null) {
    // the web's `tag`: a later notification with the same tag replaces the shown one, and FCM keeps only the last
    // undelivered message of a collapse key
    shown.tag = String(n.tag);
    android.collapse_key = String(n.tag);
  }
  if (Object.keys(shown).length) android.notification = shown;
  if (n.ttl != null) {
    if (!(n.ttl >= 0)) throw new TypeError('push: ttl is seconds ≥ 0');
    android.ttl = `${Math.floor(n.ttl)}s`; // 0s: now or never
  }
  const message = { token, notification, data, android };
  const size = Buffer.byteLength(JSON.stringify({ notification, data }));
  if (size > FCM_MAX_BYTES) {
    const e = new RangeError(`push: the payload is ${size} bytes; FCM takes at most ${FCM_MAX_BYTES}`);
    e.reason = 'PayloadTooLarge';
    throw e;
  }
  return message;
}
