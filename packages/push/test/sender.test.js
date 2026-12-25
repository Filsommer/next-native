// The sender against a local HTTP/2 mock of APNs (test/mock-apns.js): status codes, dead-token cleanup, retries,
// provider-token refresh by a simulated clock, connection reuse, the routes.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import http2 from 'node:http2';
import test from 'node:test';
import { createPush, memoryStore } from '../src/server/index.js';
import { startMockApns } from './mock-apns.js';

const teamId = 'ABCDE12345';
const keyId = 'KEY1234567';
const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const topic = 'dev.example.app';
// the app's ids, as withNextNative passes them from next-native.config.json (the server stores only its own app's subscriptions)
process.env.NEXT_NATIVE_IOS_BUNDLE_ID = 'dev.example.app';
process.env.NEXT_NATIVE_ANDROID_APPLICATION_ID = 'dev.example.app';
const tok = (n) => n.toString(16).padStart(2, '0').repeat(32);
const sub = (n, env = 'sandbox') => ({ endpoint: `apns://${tok(n)}?topic=${topic}&env=${env}`, expirationTime: null, platform: 'ios', environment: env });
const note = { title: 'Hello', body: 'World', navigate: '/inbox' };

async function setup(t, { script, delayMs, clock, ...opts } = {}) {
  const mock = await startMockApns({ key, teamId, keyId, script, delayMs });
  const store = memoryStore();
  const push = createPush({
    apns: { teamId, keyId, key, origins: { sandbox: mock.origin, production: mock.origin } },
    store, identify: async (req) => req.headers.get('x-user'), retry: { retries: 2, baseMs: 5 }, now: clock, ...opts,
  });
  t.after(async () => { push.close(); await mock.close(); });
  return { mock, store, push };
}

test('200: delivered; the request is APNs-shaped (path, topic, push type, bearer token, JSON body)', async (t) => {
  const { mock, push } = await setup(t);
  const [r] = await push.send(sub(1), note);
  assert.equal(r.ok, true);
  assert.equal(r.status, 200);
  assert.equal(r.attempts, 1);
  assert.match(r.apnsId, /^id-/);
  const q = mock.requests[0];
  assert.equal(q.path, `/3/device/${tok(1)}`);
  assert.equal(q.headers['apns-topic'], topic);
  assert.equal(q.headers['apns-push-type'], 'alert');
  assert.equal(q.headers[':method'], 'POST');
  assert.deepEqual(JSON.parse(q.body).navigate, '/inbox');
});

test('400 BadDeviceToken and 410 Unregistered: the token is removed from the store; no retry', async (t) => {
  const { mock, store, push } = await setup(t, { script: { [tok(2)]: [[400, 'BadDeviceToken']], [tok(3)]: [[410, 'Unregistered', { timestamp: Date.now() + 60_000 }]] } });
  for (const n of [1, 2, 3]) await push.subscribe('u1', sub(n));
  const results = await push.send({ userId: 'u1' }, note);
  assert.deepEqual(results.map((r) => [r.ok, r.status ?? null, r.reason ?? null, !!r.invalid, r.attempts]),
    [[true, 200, null, false, 1], [false, 400, 'BadDeviceToken', true, 1], [false, 410, 'Unregistered', true, 1]]);
  assert.deepEqual((await store.list({ userId: 'u1' })).map((s) => s.token), [tok(1)]);
  assert.equal(mock.requests.length, 3);
});

test('410 with a timestamp older than the token\'s last registration: the token stays (Apple\'s rule)', async (t) => {
  const { store, push } = await setup(t, { script: { [tok(4)]: [[410, 'Unregistered', { timestamp: Date.now() - 3_600_000 }]] } });
  await push.subscribe('u1', sub(4)); // registered now, after the timestamp
  const [r] = await push.send(sub(4), note);
  assert.equal(r.invalid, true);
  assert.equal((await store.list({ userId: 'u1' })).length, 1);
});

test('403 InvalidProviderToken: a configuration error, not retried, the token kept', async (t) => {
  const mock = await startMockApns({ key, teamId: 'OTHER12345', keyId });
  const store = memoryStore();
  const push = createPush({ apns: { teamId, keyId, key, origins: { sandbox: mock.origin } }, store, retry: { retries: 2, baseMs: 5 } });
  t.after(async () => { push.close(); await mock.close(); });
  await push.subscribe('u', sub(5));
  const [r] = await push.send({ userId: 'u' }, note);
  assert.deepEqual([r.ok, r.status, r.reason, r.attempts, !!r.retry, !!r.invalid], [false, 403, 'InvalidProviderToken', 1, false, false]);
  assert.equal((await store.list({ userId: 'u' })).length, 1);
});

test('403 ExpiredProviderToken: a new provider token at once, the send retried once', async (t) => {
  const { mock, push } = await setup(t, { script: { [tok(6)]: [[403, 'ExpiredProviderToken'], [200]] } });
  const [r] = await push.send(sub(6), note);
  assert.equal(r.ok, true);
  assert.equal(r.attempts, 2);
  assert.notEqual(mock.requests[0].auth, mock.requests[1].auth);
});

test('429 TooManyRequests and 5xx: retried with backoff; after the retries, retry: true for the caller', async (t) => {
  const { mock, push } = await setup(t, { script: { [tok(7)]: [[429, 'TooManyRequests'], [503, 'ServiceUnavailable'], [200]], [tok(8)]: [[500, 'InternalServerError']] } });
  const [a, b] = await push.send([sub(7), sub(8)], note);
  assert.deepEqual([a.ok, a.attempts], [true, 3]);
  assert.deepEqual([b.ok, b.status, b.reason, b.attempts, b.retry], [false, 500, 'InternalServerError', 3, true]);
  assert.equal(mock.requests.filter((q) => q.token === tok(8)).length, 3);
});

test('a request APNs does not answer: timed out, the dead session replaced, retried on a new connection', async (t) => {
  const { mock, push } = await setup(t, { script: { [tok(9)]: ['hang', [200]] }, timeoutMs: 300 });
  const [r] = await push.send(sub(9), note);
  assert.equal(r.ok, true);
  assert.equal(r.attempts, 2);
  assert.equal(mock.connections, 2);
});

test('the connection drops with sends in flight: each one retried on a new connection; dropped every time: retry: true', async (t) => {
  // a stream that ends without response headers is a network error, not a result (skeptic probes P / S)
  const delayMs = {}; for (let i = 1; i <= 4; i++) delayMs[tok(i)] = 300;
  const { mock, push } = await setup(t, { delayMs });
  const p = push.send([1, 2, 3, 4].map((n) => sub(n)), note);
  setTimeout(() => mock.dropAll(), 100);
  const rs = await p;
  assert.deepEqual(rs.map((r) => [r.ok, r.status, r.attempts]), Array(4).fill([true, 200, 2]));
  assert.equal(mock.connections, 2);

  const server = http2.createServer(); // drops every connection once a request arrives
  server.on('stream', (stream) => { stream.on('data', () => {}); stream.on('end', () => stream.session.destroy()); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dropping = createPush({ apns: { teamId, keyId, key, origins: { sandbox: `http://127.0.0.1:${server.address().port}` } }, retry: { retries: 2, baseMs: 5 } });
  t.after(() => { dropping.close(); server.close(); });
  const [r] = await dropping.send(sub(5), note);
  assert.deepEqual([r.ok, r.retry, r.reason, r.attempts, r.status], [false, true, 'ECONNRESET', 3, undefined]);
});

test('GOAWAY with unanswered sends in flight: they are retried on a new connection (skeptic probe Q)', async (t) => {
  const server = http2.createServer();
  let n = 0;
  server.on('stream', (stream) => {
    stream.on('data', () => {});
    stream.on('end', () => {
      if (++n <= 4) { if (n === 4) stream.session.goaway(0, 0); return; }
      stream.respond({ ':status': 200 }); stream.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const push = createPush({ apns: { teamId, keyId, key, origins: { sandbox: `http://127.0.0.1:${server.address().port}` } }, retry: { retries: 2, baseMs: 5 }, timeoutMs: 600 });
  t.after(() => { push.close(); server.close(); });
  const rs = await push.send([1, 2, 3, 4].map((n) => sub(n)), note);
  assert.ok(rs.every((r) => r.ok), JSON.stringify(rs.map((r) => [r.ok, r.status, r.reason, r.attempts])));
});

test('one send times out: the other sends in flight on the session it replaces are retried, not lost (probes A / A2)', async (t) => {
  // token 1 hangs (timeout 1 s, then the session is destroyed); tokens 2-5 start 500 ms later and answer after 750 ms
  // (in flight at the timeout, answered within it on the retry: 250 ms margins either way)
  const delayMs = {}; for (let i = 2; i <= 5; i++) delayMs[tok(i)] = 750;
  const { mock, push } = await setup(t, { script: { [tok(1)]: ['hang', [200]] }, delayMs, timeoutMs: 1000 });
  const p1 = push.send(sub(1), note);
  await new Promise((r) => setTimeout(r, 500));
  const rs = (await Promise.all([p1, push.send([2, 3, 4, 5].map((n) => sub(n)), note)])).flat();
  assert.deepEqual(rs.map((r) => [r.ok, r.attempts]), Array(5).fill([true, 2]), JSON.stringify(rs.map((r) => [r.ok, r.status, r.reason, r.attempts])));
  assert.equal(mock.connections, 2);
});

test('provider token: reused for 20+ minutes, refreshed after 50 (simulated clock), never more than needed', async (t) => {
  let now = Date.UTC(2026, 10, 18, 12, 0, 0);
  const { mock, push } = await setup(t, { clock: () => now });
  const iat = async () => { await push.send(sub(1), note); return mock.requests.at(-1).iat; };
  const t0 = await iat();
  assert.equal(t0, Math.floor(now / 1000));
  now += 19 * 60_000; assert.equal(await iat(), t0);
  now += 2 * 60_000; assert.equal(await iat(), t0, 'after 21 min: still the same token (Apple: refresh at most every 20 min)');
  now += 28 * 60_000; assert.equal(await iat(), t0, 'after 49 min: same');
  now += 2 * 60_000; const t1 = await iat();
  assert.equal(t1, Math.floor(now / 1000), 'after 51 min: a new token (Apple: at least every 60 min)');
  now += 10 * 60_000; assert.equal(await iat(), t1);
  assert.equal(mock.tokensSeen.size, 2);
});

test('connection reuse: 50 sends to 25 subscriptions over one HTTP/2 connection; per environment one', async (t) => {
  const { mock, push } = await setup(t);
  const subs = Array.from({ length: 25 }, (_, i) => sub(i + 10));
  await push.send(subs, note);
  await push.send(subs, note);
  assert.equal(mock.requests.length, 50);
  assert.equal(mock.connections, 1);
  await push.send(sub(1, 'production'), note); // the other environment: its own session (Apple: no mixing on one connection)
  assert.equal(mock.connections, 2);
  assert.deepEqual(push.stats(), { sandbox: { connects: 1 }, production: { connects: 1 } });
});

test('an idle session answers a PING before reuse; a dropped one is replaced (a paused serverless instance)', async (t) => {
  let now = 1_000_000;
  const { mock, push } = await setup(t, { clock: () => now, pingIdleMs: 60_000 });
  await push.send(sub(1), note);
  now += 120_000; // idle: PING, the connection is alive, reused
  await push.send(sub(1), note);
  assert.equal(mock.connections, 1);
  mock.dropAll(); // the server side went away
  await new Promise((r) => setTimeout(r, 50));
  now += 120_000;
  const [r] = await push.send(sub(1), note);
  assert.equal(r.ok, true);
  assert.equal(mock.connections, 2);
});

test('several subscriptions per user (devices), one result each; a bad notification fails every one without a request', async (t) => {
  const { mock, push } = await setup(t);
  await push.subscribe('u', sub(1));
  await push.subscribe('u', sub(2, 'production'));
  await push.subscribe('v', sub(3));
  assert.equal((await push.send({ userId: 'u' }, note)).length, 2);
  const bad = await push.send({ userId: 'u' }, { title: 'x', data: 'y'.repeat(5000) });
  assert.deepEqual(bad.map((r) => [r.ok, r.reason]), [[false, 'PayloadTooLarge'], [false, 'PayloadTooLarge']]);
  assert.equal(mock.requests.length, 2);
  assert.deepEqual(await push.send({ userId: 'nobody' }, note), []);
});

test('single-environment keys (apns.keys): a subscription of an environment without a key fails clearly', async (t) => {
  const mock = await startMockApns({ key, teamId, keyId });
  const push = createPush({ apns: { teamId, keys: { production: { keyId, key } }, origins: { production: mock.origin } } });
  t.after(async () => { push.close(); await mock.close(); });
  const [a, b] = await push.send([sub(1, 'production'), sub(2, 'sandbox')], note);
  assert.equal(a.ok, true);
  assert.deepEqual([b.ok, b.reason], [false, 'NoKeyForEnvironment']);
});

test('createPush refuses a bad configuration at once (ids, key)', () => {
  assert.throws(() => createPush({ apns: 'x' }), /apns: \{ teamId, keyId, key \}/);
  assert.throws(() => createPush({ apns: { teamId: 'abc', keyId, key } }), /Team ID/);
  assert.throws(() => createPush({ apns: { teamId, keyId: 'x', key } }), /Key ID/);
  assert.throws(() => createPush({ apns: { teamId, keyId, key: 'garbage' } }), /not a readable private key/);
  const opts = { teamId, keyId, key };
  createPush({ apns: opts });
  assert.equal(opts.key, key, 'the caller\'s options are not changed');
});

test('routes: POST stores the client\'s subscription for identify()\'s user, DELETE removes it; 401 / 400', async (t) => {
  const { store, push } = await setup(t);
  const { POST, DELETE } = push.routes();
  const req = (method, body, user) => new Request('http://app.test/api/push', { method, body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json', ...(user ? { 'x-user': user } : {}) } });
  assert.equal((await POST(req('POST', sub(1)))).status, 401);
  assert.equal((await POST(req('POST', '{nope', 'u'))).status, 400);
  const bad = await POST(req('POST', { endpoint: 'https://fcm.googleapis.com/x' }, 'u'));
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /not supported/);
  assert.equal((await POST(req('POST', sub(1), 'u'))).status, 200);
  assert.equal((await POST(req('POST', sub(1), 'u'))).status, 200); // again at the next launch: one row, lastSeenAt moves
  const rows = await store.list({ userId: 'u' });
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].kind, rows[0].token, rows[0].topic, rows[0].environment, rows[0].platform], ['apns', tok(1), topic, 'sandbox', 'ios']);
  assert.equal((await DELETE(req('DELETE', sub(1), 'someone-else'))).status, 200);
  assert.equal((await store.list({ userId: 'u' })).length, 1, 'another user cannot remove it');
  assert.equal((await DELETE(req('DELETE', sub(1), 'u'))).status, 200);
  assert.equal((await store.list({ userId: 'u' })).length, 0);
});

test('no apns yet: the routes store subscriptions, sends answer NoKeyForEnvironment', async (t) => {
  const push = createPush({ identify: async () => 'u' });
  t.after(() => push.close());
  assert.equal((await push.routes().POST(new Request('http://x/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sub(1)) }))).status, 200);
  const [r] = await push.send({ userId: 'u' }, note);
  assert.deepEqual([r.ok, r.reason], [false, 'NoKeyForEnvironment']);
  assert.match(r.error, /no APNs key configured/);
});

test('apns.topic: the routes refuse subscriptions of another app', async (t) => {
  const push = createPush({ apns: { teamId, keyId, key, topic: 'dev.other.app' }, identify: async () => 'u' });
  t.after(() => push.close());
  const res = await push.routes().POST(new Request('http://x/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sub(1)) }));
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /sends for dev.other.app/);
});

test('check(): signs and verifies a provider token per environment, sends nothing', async (t) => {
  const { mock, push } = await setup(t);
  const lines = push.check();
  assert.deepEqual(lines.map((l) => [l.env, l.ok]), [['sandbox', true], ['production', true], ['fcm', true]]);
  assert.match(lines[2].text, /fcm: no service account/);
  assert.match(lines[0].text, new RegExp(`key ${keyId} of team ${teamId}`));
  assert.equal(mock.requests.length, 0);
});

test('a runtime without http2.connect (Cloudflare Workers): UnsupportedRuntime at once, not retried', async (t) => {
  const push = createPush({ apns: { teamId, keyId, key }, store: memoryStore(), retry: { retries: 2, baseMs: 5 } });
  t.after(() => push.close());
  t.mock.method(http2, 'connect', () => { throw Object.assign(new Error('The http2.connect method is not implemented'), { code: 'ERR_METHOD_NOT_IMPLEMENTED' }); });
  const [r] = await push.send(sub(1), note);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'UnsupportedRuntime');
  assert.equal(r.attempts, 1);
  assert.equal(r.retry, undefined);
  assert.match(r.error, /Node\.js server/);
});
