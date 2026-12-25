// A subscription's endpoint (the client's PushSubscription.endpoint):
//   iOS      `apns://<hex token>?topic=<bundle id>&env=sandbox|production`
//   Android  `fcm://<Firebase project id>/<FCM registration token>?app=<application id>`
// Web push endpoints (https://…) later.

/** @returns {{ kind: 'apns', token: string, topic: string, environment: 'sandbox' | 'production' } |
 *            { kind: 'fcm', token: string, topic: string, project: string, environment: 'production' }} */
export function parseEndpoint(endpoint) {
  if (typeof endpoint !== 'string') throw new TypeError('push: a subscription has an endpoint string');
  let url;
  try { url = new URL(endpoint); } catch { throw new TypeError(`push: not an endpoint: ${endpoint.slice(0, 80)}`); }
  if (url.protocol === 'fcm:') {
    const project = url.hostname.toLowerCase();
    let token;
    try { token = decodeURIComponent(url.pathname.slice(1)); }
    catch { throw new TypeError('push: invalid percent encoding in the FCM registration token'); }
    // Firebase project ids: 6-30 lowercase letters, digits, hyphens; FCM tokens: base64url-ish with ':' (no fixed size)
    if (!/^[a-z0-9-]{4,40}$/.test(project)) throw new TypeError('push: an fcm endpoint names its Firebase project (fcm://<project id>/<token>)');
    if (!/^[A-Za-z0-9_:.-]{20,4096}$/.test(token)) throw new TypeError('push: an fcm endpoint carries an FCM registration token');
    const topic = url.searchParams.get('app') ?? '';
    if (!/^[A-Za-z0-9._]+$/.test(topic)) throw new TypeError('push: an fcm endpoint names its app (?app=<application id>)');
    return { kind: 'fcm', token, topic, project, environment: 'production' };
  }
  if (url.protocol !== 'apns:') throw new TypeError(`push: endpoints of ${url.protocol} are not supported in this version (apns: and fcm: only)`);
  const token = url.hostname.toLowerCase();
  // APNs device tokens: 32 bytes on devices, 80 on simulators so far; Apple says not to rely on a size
  if (!/^[0-9a-f]+$/.test(token) || token.length % 2 || token.length < 32 || token.length > 400) throw new TypeError('push: an apns endpoint carries a hex device token');
  const topic = url.searchParams.get('topic') ?? '';
  if (!/^[A-Za-z0-9.-]+$/.test(topic)) throw new TypeError('push: an apns endpoint names its topic (the app\'s bundle id)');
  const environment = url.searchParams.get('env');
  if (environment !== 'sandbox' && environment !== 'production') throw new TypeError('push: an apns endpoint says env=sandbox or env=production');
  return { kind: 'apns', token, topic, environment };
}

/** A stored subscription's endpoint (`project`: an fcm row's Firebase project, the sender's). */
export const formatEndpoint = ({ kind = 'apns', token, topic, environment, project }) =>
  kind === 'fcm' ? `fcm://${project ?? 'project'}/${token}?app=${topic}` : `apns://${token}?topic=${topic}&env=${environment}`;
