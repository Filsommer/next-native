// @next-native/push/server: the sender for the app's own Next.js backend (Node runtime: Route Handlers, Server Actions,
// cron routes). createPush({ apns, fcm, store, identify }) → { routes(), send(), subscribe(), unsubscribe(), check(), close() }.
// iOS: APNs over node:http2 with a .p8 provider token; Android: FCM HTTP v1 with a service account (fetch). No dependency.
import { ApnsSession, APNS_ORIGINS } from './apns.js';
import { formatEndpoint, parseEndpoint } from './endpoint.js';
import { ID, loadKey, providerToken, verifyProviderToken } from './jwt.js';
import { FcmClient, fcmError, verifyServiceAccountJwt, serviceAccountJwt } from './fcm.js';
import { apnsRequest, fcmMessage } from './payload.js';

export { apnsRequest, fcmMessage } from './payload.js';
export { loadServiceAccount, serviceAccountJwt, verifyServiceAccountJwt } from './fcm.js';
export { parseEndpoint, formatEndpoint } from './endpoint.js';
export { providerToken, verifyProviderToken, loadKey } from './jwt.js';
export { sqliteStore } from './sqlite.js'; // node:sqlite loads only when sqliteStore(path) is called

/** Provider tokens are refreshed after 50 minutes: Apple asks for "no more than once every 20 minutes and no less than
 *  once every 60 minutes". */
const TOKEN_REFRESH_MS = 50 * 60_000;

/** A store kept in memory (demos, tests; one process). Production: sqliteStore(path) on a server with a disk, or PushStore
 *  on your database. */
export function memoryStore() {
  const rows = new Map();
  const key = (kind, token) => `${kind}:${token}`;
  return {
    rows,
    async upsert(sub) {
      const old = rows.get(key(sub.kind, sub.token));
      // lastSeenAt doubles as the registration revision. Break ties per token, including on a frozen clock.
      const seen = sub.lastSeenAt ?? new Date();
      const lastSeenAt = old && old.lastSeenAt >= seen ? new Date(+old.lastSeenAt + 1) : seen;
      rows.set(key(sub.kind, sub.token), { ...sub, createdAt: old?.createdAt ?? sub.createdAt ?? new Date(), lastSeenAt });
    },
    async list({ userId }) {
      return [...rows.values()].filter((r) => r.userId === userId);
    },
    async invalidate(kind, token, at, userId) {
      const row = rows.get(key(kind, token));
      // a token registered again after APNs saw it unregistered stays (Apple: 410's timestamp)
      if (row && (userId == null || row.userId === userId) && row.lastSeenAt <= at) rows.delete(key(kind, token));
    },
    async remove(kind, token, userId) {
      const row = rows.get(key(kind, token));
      if (row && (userId == null || row.userId === userId)) rows.delete(key(kind, token));
    },
  };
}

const json = (status, value) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
/** A subscription's JSON is an endpoint (an FCM token: up to 4 KB) and a few keys: what the routes read at most. */
const MAX_BODY = 16 * 1024;

/** The request's JSON, at most `limit` bytes read (an error with status 413 past it, 400 for no JSON). */
async function readJson(request, limit = MAX_BODY) {
  const tooLarge = () => Object.assign(new Error(`push: the body is over ${limit / 1024} KB`), { status: 413 });
  if (Number(request.headers.get('content-length')) > limit) throw tooLarge();
  const chunks = [];
  let size = 0;
  if (request.body) {
    for await (const chunk of request.body) {
      if ((size += chunk.byteLength) > limit) throw tooLarge();
      chunks.push(chunk);
    }
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { throw Object.assign(new Error('the body is the subscription\'s JSON'), { status: 400 }); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @param {import('./index.d.ts').PushOptions} options */
export function createPush(options = {}) {
  const { apns, fcm: fcmOptions, store = memoryStore(), identify, now = Date.now } = options;
  // without apns the routes still store subscriptions (an app set up before its key exists); sends answer NoKeyForEnvironment
  if (apns != null && typeof apns !== 'object') throw new TypeError('push: createPush({ apns: { teamId, keyId, key } }) (the APNs auth key)');
  const retry = { retries: 2, baseMs: 1000, maxMs: 15_000, ...options.retry };
  const concurrency = Math.max(1, options.concurrency ?? 8);
  // one user's devices (and reinstalls): past it, the subscriptions seen longest ago go
  const maxPerUser = Math.max(1, options.maxSubscriptionsPerUser ?? 25);
  const keys = {};
  if (apns) {
    if (!ID.test(apns.teamId ?? '')) throw new TypeError('push: apns.teamId is the 10-character Team ID (developer.apple.com → Membership)');
    // one key for both environments ("Sandbox & Production") or apns.keys: { sandbox, production } (single-environment keys)
    for (const env of ['sandbox', 'production']) {
      const k = apns.keys ? apns.keys[env] : apns;
      if (!k) continue;
      if (!ID.test(k.keyId ?? '')) throw new TypeError(`push: apns${apns.keys ? `.keys.${env}` : ''}.keyId is the key's 10-character Key ID`);
      keys[env] = { keyId: k.keyId, key: loadKey(k.key) }; // a bad key fails here, not at the first send
    }
    if (!keys.sandbox && !keys.production) throw new TypeError('push: apns.keys names no key');
  }
  if (fcmOptions != null && (typeof fcmOptions !== 'object' || fcmOptions.serviceAccount == null)) throw new TypeError('push: createPush({ fcm: { serviceAccount } }) (the Firebase service account key\'s JSON)');
  // a bad key fails here, not at the first send
  const fcm = fcmOptions ? new FcmClient({ ...fcmOptions, timeoutMs: options.timeoutMs, now }) : null;
  // the apps this server sends for: apns.topic / fcm.applicationId, else the ids withNextNative read from
  // next-native.config.json. A .p8 key sends for every app of its team (and a Firebase project holds several apps): a
  // subscription of another app is refused, so a user cannot route this server's notifications to it.
  const list = (v) => (v == null ? [] : [].concat(v)).filter(Boolean);
  const apps = {
    apns: list(apns?.topic ?? process.env.NEXT_NATIVE_IOS_BUNDLE_ID),
    fcm: list(fcmOptions?.applicationId ?? process.env.NEXT_NATIVE_ANDROID_APPLICATION_ID),
  };
  const otherApp = (kind, topic) => {
    if (!apps[kind].length) {
      return kind === 'apns'
        ? 'push: set apns.topic (the app\'s bundle id), or wrap next.config in withNextNative (it passes ios.bundleId): the server stores only its own app\'s subscriptions'
        : 'push: set fcm.applicationId (the app\'s application id), or wrap next.config in withNextNative (it passes android.applicationId): the server stores only its own app\'s subscriptions';
    }
    return apps[kind].includes(topic) ? null : `push: this server sends for ${apps[kind].join(', ')}, not ${topic}`;
  };
  const allowedOrigins = list(options.allowedOrigins);
  const sessions = {};
  const session = (env) => (sessions[env] ??= new ApnsSession({
    origin: apns?.origins?.[env] ?? APNS_ORIGINS[env], timeoutMs: options.timeoutMs, pingIdleMs: options.pingIdleMs, now,
  }));
  const tokens = {}; // env → { value, issuedAt }: one provider token per key, shared by its sessions
  const keyFor = (env) => {
    const k = keys[env];
    if (!k) throw Object.assign(new Error(apns ? `push: no APNs key for ${env} (apns.keys.${env})` : 'push: no APNs key configured (createPush({ apns }))'), { reason: 'NoKeyForEnvironment' });
    return k;
  };
  const bearer = (env, force = false) => {
    const k = keyFor(env);
    const id = k.keyId;
    const t = tokens[id];
    const age = t ? now() - t.issuedAt : Infinity;
    // forced: APNs called this very token expired (clock skew); concurrent sends that saw it refresh once
    if (!t || age >= TOKEN_REFRESH_MS || (force && t.value === force)) {
      const issuedAt = now();
      tokens[id] = { value: providerToken({ teamId: apns.teamId, keyId: id, key: k.key }, Math.floor(issuedAt / 1000)), issuedAt };
    }
    return tokens[id].value;
  };

  // A refusal applies at most to the registration we read. With only an endpoint, keep ambiguous same-ms rows.
  function refused(sub, at) {
    const cutoff = sub.lastSeenAt == null ? +at - 1 : Math.min(+at, +new Date(sub.lastSeenAt));
    return store.invalidate(sub.kind, sub.token, new Date(cutoff), sub.userId);
  }

  /** One FCM subscription: { endpoint, ok, status?, reason?, invalid?, retry?, messageId?, attempts }. */
  async function sendFcm(sub, notification) {
    const result = { endpoint: formatEndpoint({ ...sub, project: fcm?.projectId }), userId: sub.userId, ok: false, attempts: 0 };
    if (!fcm) return { ...result, reason: 'NoServiceAccount', error: 'push: no FCM service account configured (createPush({ fcm: { serviceAccount } }))' };
    const other = otherApp('fcm', sub.topic);
    if (other) return { ...result, reason: 'TopicMismatch', error: other };
    let message;
    try { message = fcmMessage(notification, sub.token); } catch (e) { return { ...result, reason: e.reason ?? 'BadNotification', error: e.message }; }
    let refreshed = false;
    for (let attempt = 0; attempt <= retry.retries; attempt++) {
      result.attempts++;
      const sentAt = new Date(now()); // the answer is about the token as it was then: one registered again since stays
      let res;
      try { res = await fcm.send(message); } catch (e) {
        if (e.reason === 'InvalidServiceAccount') return { ...result, status: e.status, reason: e.reason, error: e.message };
        if (attempt < retry.retries) { await sleep(backoff(attempt)); continue; }
        return { ...result, retry: true, ...(e.status ? { status: e.status } : {}), reason: e.reason ?? (e.name === 'TimeoutError' ? 'ETIMEDOUT' : (e.cause?.code ?? e.code ?? 'NetworkError')), error: e.message };
      }
      if (res.status === 200) return { ...result, ok: true, status: 200, messageId: res.body.name };
      const { reason, tokenInvalid, message: text } = fcmError(res.status, res.body);
      if (res.status === 401 && !refreshed) {
        // the access token expired early or was revoked: a new one at once, the send retried once
        refreshed = true;
        await fcm.accessToken(res.token).catch(() => {});
        attempt--;
        continue;
      }
      if (tokenInvalid) {
        await refused(sub, sentAt);
        return { ...result, status: res.status, reason, invalid: true, error: text };
      }
      const transient = res.status === 429 || res.status >= 500;
      if (transient && attempt < retry.retries) {
        // FCM: 429 → "retry after waiting for the duration set in the retry-after header"; 5xx → exponential backoff
        const after = Number(res.headers.get('retry-after'));
        const wait = after > 0 ? after * 1000 : backoff(attempt);
        if (wait <= retry.maxMs) { await sleep(wait); continue; }
        return { ...result, status: res.status, reason, retry: true, retryAfter: after, error: text };
      }
      return { ...result, status: res.status, reason, error: text, ...(transient ? { retry: true } : {}) };
    }
    return result;
  }

  /** One subscription: { endpoint, ok, status?, reason?, invalid?, retry?, apnsId?, attempts }. */
  async function sendOne(sub, notification) {
    if (sub.kind === 'fcm') return sendFcm(sub, notification);
    const result = { endpoint: formatEndpoint(sub), userId: sub.userId, ok: false, attempts: 0 };
    // a row changed outside subscribe() (its token goes into the request path, its environment picks the key)
    if (!/^[0-9a-f]{32,400}$/i.test(sub.token ?? '') || (sub.environment !== 'sandbox' && sub.environment !== 'production')) {
      return { ...result, reason: 'BadDeviceToken', error: 'push: not an APNs device token and environment (sandbox | production)' };
    }
    const other = otherApp('apns', sub.topic);
    if (other) return { ...result, reason: 'TopicMismatch', error: other };
    let request;
    try { request = apnsRequest(notification, sub.topic); } catch (e) { return { ...result, reason: e.reason ?? 'BadNotification', error: e.message }; }
    let refreshed = false;
    for (let attempt = 0; attempt <= retry.retries; attempt++) {
      result.attempts++;
      const sentAt = new Date(now()); // as in sendFcm
      let res;
      try {
        const token = bearer(sub.environment);
        res = await session(sub.environment).request(`/3/device/${sub.token}`, { ...request.headers, authorization: `bearer ${token}` }, request.body);
        res.token = token;
      } catch (e) {
        if (e.reason === 'NoKeyForEnvironment') return { ...result, reason: e.reason, error: e.message };
        // workerd (Cloudflare Workers) has node:http2 without connect(): APNs is HTTP/2 only
        if (e.code === 'ERR_METHOD_NOT_IMPLEMENTED') return { ...result, reason: 'UnsupportedRuntime', error: `push: APNs needs node:http2's connect(), which this runtime does not implement (${e.message}): send iOS notifications from a Node.js server` };
        if (attempt < retry.retries) { await sleep(backoff(attempt)); continue; }
        return { ...result, retry: true, reason: e.code ?? 'NetworkError', error: e.message };
      }
      let reason;
      try { reason = res.body ? JSON.parse(res.body).reason : undefined; } catch {}
      const apnsId = res.headers['apns-id'];
      if (res.status === 200) return { ...result, ok: true, status: 200, apnsId };
      if (res.status === 403 && reason === 'ExpiredProviderToken' && !refreshed) {
        refreshed = true;
        bearer(sub.environment, res.token); // a new token now, whatever its age
        attempt--;
        continue;
      }
      if (res.status === 410 || (res.status === 400 && reason === 'BadDeviceToken')) {
        // Apple: 410's `timestamp` is when the token stopped being valid; BadDeviceToken: a token of the other environment or garbage
        let at = sentAt;
        try { const ts = JSON.parse(res.body).timestamp; if (ts) at = new Date(Number(ts)); } catch {}
        await refused(sub, at);
        return { ...result, status: res.status, reason, invalid: true, apnsId };
      }
      if ((res.status === 429 || res.status >= 500) && attempt < retry.retries) { await sleep(backoff(attempt)); continue; }
      return { ...result, status: res.status, reason, apnsId, ...(res.status === 429 || res.status >= 500 ? { retry: true } : {}) };
    }
    return result;
  }
  const backoff = (attempt) => Math.min(retry.maxMs, retry.baseMs * 2 ** attempt) * (0.75 + Math.random() * 0.5);

  /** A request the routes refuse, or null. A browser marks another site's request (Sec-Fetch-Site; Origin in those
   *  without it) and cannot send application/json to another origin without CORS: both are checked. The app's own
   *  runtime sends its server's Origin and no Sec-Fetch-Site. */
  function crossSite(request) {
    const origin = request.headers.get('origin');
    const site = request.headers.get('sec-fetch-site');
    const type = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    // (an allowed origin skips the site checks, not the JSON one)
    if (origin && allowedOrigins.includes(origin)) return type === 'application/json' ? null : json(415, { error: 'push: send the subscription as JSON (content-type: application/json)' });
    if (site && site !== 'same-origin' && site !== 'none') return json(403, { error: `push: a ${site} request (createPush({ allowedOrigins }) lists other origins that may post)` });
    if (origin) {
      const url = new URL(request.url);
      const hosts = [url.host, request.headers.get('host'), request.headers.get('x-forwarded-host')?.split(',')[0].trim()];
      let host = null;
      try { host = new URL(origin).host; } catch {}
      if (!host || !hosts.includes(host)) return json(403, { error: `push: requests from ${origin} are not accepted (createPush({ allowedOrigins }) lists other origins that may post)` });
    }
    if (type !== 'application/json') return json(415, { error: 'push: send the subscription as JSON (content-type: application/json)' });
    return null;
  }

  /** The subscriptions a target names: { userId }, an endpoint, a subscription's JSON, a stored row, or a list of them. */
  async function resolve(target) {
    if (Array.isArray(target)) return (await Promise.all(target.map(resolve))).flat();
    if (typeof target === 'string') return [parseEndpoint(target)];
    if (target && typeof target === 'object') {
      if (typeof target.endpoint === 'string') return [{ ...parseEndpoint(target.endpoint), userId: target.userId }];
      if (target.kind && target.token) return [target];
      if (target.userId != null) return (await store.list({ userId: target.userId })).filter((s) => s.kind === 'apns' || s.kind === 'fcm');
    }
    throw new TypeError('push: send(target, …): target is { userId }, a subscription (its endpoint) or a list of them');
  }

  return {
    store,
    /** Sends `notification` to every subscription of `target`; resolves one result per subscription (never throws for
     *  a delivery: dead tokens are already removed from the store, `retry: true` marks ones worth sending again later). */
    async send(target, notification) {
      const subs = await resolve(target);
      const results = new Array(subs.length);
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(concurrency, subs.length) }, async () => {
        while (next < subs.length) { const i = next++; results[i] = await sendOne(subs[i], notification); }
      }));
      return results;
    },
    /** Stores a subscription (the client's toJSON()) for a user; what the POST route does. */
    async subscribe(userId, subscription) {
      const s = parseEndpoint(subscription?.endpoint);
      // a token of another Firebase project would only get SENDER_ID_MISMATCH
      if (s.kind === 'fcm' && fcm && s.project !== fcm.projectId) throw new TypeError(`push: this server sends for the Firebase project ${fcm.projectId}, not ${s.project}`);
      const other = otherApp(s.kind, s.topic);
      if (other) throw new TypeError(other);
      const t = new Date(now());
      await store.upsert({ userId: String(userId), platform: s.kind === 'fcm' ? 'android' : 'ios', kind: s.kind, token: s.token, topic: s.topic, environment: s.environment, createdAt: t, lastSeenAt: t });
      const rows = await store.list({ userId: String(userId) });
      if (rows.length > maxPerUser) {
        const seen = (r) => new Date(r.lastSeenAt ?? r.createdAt ?? 0).getTime();
        for (const r of [...rows].sort((a, b) => seen(a) - seen(b)).slice(0, rows.length - maxPerUser)) {
          // unless it registered again since the list (invalidate's rule); a store whose rows lack lastSeenAt: as before
          if (r.lastSeenAt) await store.invalidate(r.kind, r.token, new Date(r.lastSeenAt), String(userId));
          else await store.remove(r.kind, r.token, String(userId));
        }
      }
    },
    async unsubscribe(userId, subscription) {
      const s = parseEndpoint(subscription?.endpoint);
      await store.remove(s.kind, s.token, userId == null ? undefined : String(userId));
    },
    /** Route Handlers for app/api/push/route.ts: `export const { POST, DELETE } = push.routes()`. POST stores the
     *  client's subscription for `identify(request)`'s user (null → 401), DELETE removes it. Only JSON bodies (415), and
     *  no other site's pages (403): no cross-site form or fetch can register a token for a signed-in user. */
    routes() {
      if (typeof identify !== 'function') throw new TypeError('push: routes() needs createPush({ identify: async (request) => userId | null })');
      const handle = (fn) => async (request) => {
        const refused = crossSite(request);
        if (refused) return refused;
        // who first (identify reads the headers: cookies, a bearer token), then at most MAX_BODY of the body
        const userId = await identify(request);
        if (userId == null) return json(401, { error: 'not signed in' });
        let body;
        try { body = await readJson(request); } catch (e) { return json(e.status ?? 400, { error: e.message }); }
        try { await fn(userId, body); } catch (e) {
          // a subscription the server refuses says why; the store's own errors (paths, SQL) stay in the server's log
          if (e instanceof TypeError) return json(400, { error: e.message });
          console.error('push: storing a subscription failed:', e);
          return json(500, { error: 'push: the subscription could not be stored' });
        }
        return json(200, { ok: true });
      };
      return { POST: handle((u, b) => this.subscribe(u, b)), DELETE: handle((u, b) => this.unsubscribe(u, b)) };
    },
    /** The configuration's sanity, nothing sent: the key reads, a provider token signs and verifies per environment. */
    check() {
      const lines = [];
      for (const env of ['sandbox', 'production']) {
        const k = keys[env];
        if (!k) { lines.push({ ok: true, env, text: `${env}: no key (subscriptions of ${env} builds get NoKeyForEnvironment)` }); continue; }
        const { header, claims } = verifyProviderToken(providerToken({ teamId: apns.teamId, keyId: k.keyId, key: k.key }, Math.floor(now() / 1000)), k.key);
        lines.push({ ok: true, env, text: `${env}: key ${header.kid} of team ${claims.iss} signs an ES256 provider token (verified with its public half)` });
      }
      if (!fcm) lines.push({ ok: true, env: 'fcm', text: 'fcm: no service account (subscriptions of Android apps get NoServiceAccount)' });
      else {
        const { claims } = verifyServiceAccountJwt(serviceAccountJwt(fcm.sa, Math.floor(now() / 1000)), fcm.sa.key);
        lines.push({ ok: true, env: 'fcm', text: `fcm: ${claims.iss} of project ${fcm.projectId} signs an RS256 JWT (verified with its public half)` });
      }
      return lines;
    },
    /** Closes the HTTP/2 sessions (scripts; a server keeps them). */
    close() { Object.values(sessions).forEach((s) => s.close()); },
    /** Connections opened so far per environment (tests, logs). */
    stats: () => ({ ...Object.fromEntries(Object.entries(sessions).map(([env, s]) => [env, { connects: s.connects }])), ...(fcm ? { fcm: { tokenRequests: fcm.tokenRequests } } : {}) }),
  };
}
