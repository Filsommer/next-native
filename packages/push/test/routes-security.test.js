// The routes against cross-site requests (CSRF: a page of another site registering its device token for the signed-in
// user) and the cross-app topic (a token of another app of the team stored, then sent this server's notifications).
// security-review-2-1201 MEDIUM.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { createPush, memoryStore } from '../src/server/index.js';

const token = 'ab'.repeat(32);
const apns = (topic) => ({ endpoint: `apns://${token}?topic=${topic}&env=production` });
const fcm = (app) => ({ endpoint: `fcm://proj-1/${'x'.repeat(40)}?app=${app}` });
const withEnv = async (vars, fn) => {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return await fn(); } finally { for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
};
const setup = (opts = {}) => withEnv({ NEXT_NATIVE_IOS_BUNDLE_ID: 'dev.example.app', NEXT_NATIVE_ANDROID_APPLICATION_ID: 'dev.example.app' }, () => {
  const store = memoryStore();
  // the session cookie identifies the user, as Auth.js's does
  const push = createPush({ store, identify: (r) => (/session=u1/.test(r.headers.get('cookie') ?? '') ? 'u1' : null), ...opts });
  return { store, push, ...push.routes() };
});
const req = (method, headers, body = JSON.stringify(apns('dev.example.app')), url = 'https://app.example/api/push') =>
  new Request(url, { method, headers: { cookie: 'session=u1', ...headers }, body });

test('malformed percent encoding in an FCM endpoint is a client error for both routes', async () => {
  const routes = await setup();
  const body = JSON.stringify({ endpoint: 'fcm://proj-1/%ZZ?app=dev.example.app' });
  const statuses = await Promise.all(['POST', 'DELETE'].map(async method =>
    (await routes[method](req(method, { 'content-type': 'application/json' }, body))).status));
  assert.deepEqual(statuses, [400, 400]);
  assert.equal(routes.store.rows.size, 0);
});

test('routes: another site\'s requests are refused (Sec-Fetch-Site, Origin), the app\'s and its pages\' are not', async () => {
  const { store, POST, DELETE } = await setup();
  const json = { 'content-type': 'application/json' };
  const refused = [
    [{ ...json, 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' }, 403],
    [{ ...json, 'sec-fetch-site': 'same-site', origin: 'https://evil.app.example' }, 403], // a sibling subdomain
    [{ ...json, origin: 'https://evil.example' }, 403], // a browser without Sec-Fetch-Site (Safari < 16.4)
    [{ ...json, origin: 'null' }, 403], // a sandboxed frame / data: page
    [{ 'content-type': 'text/plain', origin: 'https://evil.example' }, 403], // a form with enctype=text/plain
    [{ 'content-type': 'text/plain' }, 415], // no Origin: still not a JSON request (README's old fetch without a type)
    [{ 'content-type': 'application/x-www-form-urlencoded' }, 415],
    [{ 'content-type': 'multipart/form-data; boundary=x' }, 415],
    [{}, 415],
  ];
  for (const [headers, status] of refused) {
    assert.equal((await POST(req('POST', headers))).status, status, JSON.stringify(headers));
    assert.equal((await DELETE(req('DELETE', headers))).status, status, JSON.stringify(headers));
  }
  assert.equal(store.rows.size, 0);
  const allowed = [
    { ...json }, // the native runtime with no Origin (none on a same-origin GET; its POSTs send the server's)
    { ...json, origin: 'https://app.example' }, // the app's runtime / its pages
    { 'content-type': 'application/json; charset=utf-8', origin: 'https://app.example', 'sec-fetch-site': 'same-origin' },
    { ...json, 'sec-fetch-site': 'none' },
  ];
  for (const headers of allowed) assert.equal((await POST(req('POST', headers))).status, 200, JSON.stringify(headers));
  assert.equal(store.rows.size, 1);
  // behind a proxy: the Origin is the public host (Host / X-Forwarded-Host), not the URL Next was handed
  assert.equal((await POST(req('POST', { ...json, origin: 'https://public.example', 'x-forwarded-host': 'public.example' }, undefined, 'http://10.0.0.5:3000/api/push'))).status, 200);
  assert.equal((await POST(req('POST', { ...json, origin: 'https://public.example', host: 'public.example' }, undefined, 'http://10.0.0.5:3000/api/push'))).status, 200);
});

test('routes: allowedOrigins lets a web app on another origin post', async () => {
  const { store, POST } = await setup({ allowedOrigins: ['https://web.example'] });
  assert.equal((await POST(req('POST', { 'content-type': 'application/json', origin: 'https://web.example', 'sec-fetch-site': 'cross-site' }))).status, 200);
  assert.equal((await POST(req('POST', { 'content-type': 'application/json', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }))).status, 403);
  assert.equal(store.rows.size, 1);
});

test('topic: only the app\'s own subscriptions are stored and sent to (apns.topic, else withNextNative\'s ids)', async () => {
  const { store, push, POST } = await setup();
  const post = (body) => POST(req('POST', { 'content-type': 'application/json' }, JSON.stringify(body)));
  const other = await post(apns('com.other.app'));
  assert.equal(other.status, 400);
  assert.match((await other.json()).error, /sends for dev\.example\.app, not com\.other\.app/);
  assert.equal((await post(fcm('com.other.app'))).status, 400);
  assert.equal((await post(apns('dev.example.app'))).status, 200);
  // a row stored before this check (another app's topic): not sent to
  await store.upsert({ userId: 'u1', platform: 'ios', kind: 'apns', token: 'cd'.repeat(32), topic: 'com.other.app', environment: 'production' });
  const results = await push.send({ userId: 'u1' }, { title: 't' });
  const mismatch = results.find((r) => r.endpoint.includes('com.other.app'));
  assert.deepEqual([mismatch.ok, mismatch.reason], [false, 'TopicMismatch']);
  // several bundle ids (a dev variant): apns.topic takes a list, and wins over withNextNative's id
  const key = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const two = await withEnv({ NEXT_NATIVE_IOS_BUNDLE_ID: 'dev.example.app' }, () => createPush({ identify: () => 'u1', apns: { teamId: 'ABCDE12345', keyId: 'KEY1234567', key, topic: ['dev.example.app.dev', 'dev.example.app.beta'] } }));
  await two.subscribe('u1', apns('dev.example.app.beta'));
  await assert.rejects(two.subscribe('u1', apns('dev.example.app')), /sends for dev\.example\.app\.dev, dev\.example\.app\.beta, not dev\.example\.app$/);
  two.close();
});

test('topic: without apns.topic and without withNextNative, apns subscriptions are refused (naming the fix)', async () => {
  await withEnv({ NEXT_NATIVE_IOS_BUNDLE_ID: undefined, NEXT_NATIVE_ANDROID_APPLICATION_ID: undefined }, async () => {
    const push = createPush({ identify: () => 'u1' });
    const res = await push.routes().POST(req('POST', { 'content-type': 'application/json' }));
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /set apns\.topic .* withNextNative/);
    await assert.rejects(push.subscribe('u1', fcm('dev.example.app')), /set fcm\.applicationId/);
  });
});

// antigravity-security H11 / M16
test('H11 routes: the user is identified before the body is read; bodies past 16 KB are refused (413)', async () => {
  const { POST } = await setup();
  let pulled = false;
  // 1 MB in 64 KB chunks (an endless one: the base read it forever)
  const body = () => { let n = 0; return new ReadableStream({ pull(c) { pulled = true; if (n++ < 16) c.enqueue(new TextEncoder().encode(' '.repeat(64 * 1024))); else c.close(); } }, { highWaterMark: 0 }); }; // (0: nothing pulled until a read)
  const big = (cookie) => new Request('https://app.example/api/push', { method: 'POST', duplex: 'half', headers: { 'content-type': 'application/json', cookie }, body: body() });
  assert.equal((await POST(big(''))).status, 401);
  assert.equal(pulled, false, 'an anonymous request\'s body was read');
  assert.equal((await POST(big('session=u1'))).status, 413);
  assert.equal((await POST(req('POST', { 'content-type': 'application/json', 'content-length': String(1 << 20) }))).status, 413, 'an announced size past the limit');
});

test('H11 routes: a user keeps at most maxSubscriptionsPerUser subscriptions (the oldest go); a store failure is not echoed', async () => {
  const { store, POST } = await setup({ maxSubscriptionsPerUser: 3 });
  const tok = (i) => i.toString(16).padStart(2, '0').repeat(32);
  for (let i = 1; i <= 5; i++) {
    const r = await POST(req('POST', { 'content-type': 'application/json' }, JSON.stringify({ endpoint: `apns://${tok(i)}?topic=dev.example.app&env=production` })));
    assert.equal(r.status, 200);
    await new Promise((res) => setTimeout(res, 2));
  }
  assert.deepEqual([...store.rows.values()].filter((r) => r.userId === 'u1').map((r) => r.token).sort(), [tok(3), tok(4), tok(5)]);
  const broken = await setup({ store: { ...memoryStore(), upsert: async () => { throw new Error('SQLITE_FULL: database or disk is full (/var/lib/app/push.db)'); } } });
  const r = await broken.POST(req('POST', { 'content-type': 'application/json' }));
  assert.equal(r.status, 500);
  assert.doesNotMatch(await r.text(), /SQLITE|\/var\/lib/);
  // a validation error still says what is wrong (400)
  const bad = await (await setup()).POST(req('POST', { 'content-type': 'application/json' }, JSON.stringify(apns('dev.other.app'))));
  assert.equal(bad.status, 400);
  assert.match(await bad.text(), /dev\.other\.app/);
});

test('M16 routes: an allowed origin still sends JSON (415 otherwise)', async () => {
  const { POST } = await setup({ allowedOrigins: ['https://web.example'] });
  assert.equal((await POST(req('POST', { 'content-type': 'text/plain', origin: 'https://web.example', 'sec-fetch-site': 'cross-site' }))).status, 415);
});

test('M16 send: a stored row whose token or environment is not an APNs one is not sent', async () => {
  const { push } = await setup({ retry: { retries: 0 } });
  for (const row of [{ token: `${token}/../../3/device/x`, environment: 'production' }, { token, environment: '__proto__' }]) {
    const [r] = await push.send({ kind: 'apns', topic: 'dev.example.app', userId: 'u1', ...row }, { title: 'x' });
    assert.equal(r.reason, 'BadDeviceToken', JSON.stringify(row));
  }
});
