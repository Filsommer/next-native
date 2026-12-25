// The FCM sender against a local stand-in of Google's token endpoint and FCM's HTTP v1 API (test/mock-fcm.js): the
// service account JWT, the access token's cache and refresh, the message's shape, status codes, dead-token cleanup,
// retries, the routes with Android subscriptions, and one user with an iPhone and an Android phone.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { createPush, fcmMessage, loadServiceAccount, memoryStore, parseEndpoint, serviceAccountJwt, verifyServiceAccountJwt } from '../src/server/index.js';
import { startMockFcm } from './mock-fcm.js';
import { startMockApns } from './mock-apns.js';

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const projectId = 'nn-push-test';
const clientEmail = 'firebase-adminsdk-x@nn-push-test.iam.gserviceaccount.com';
const serviceAccount = (tokenUri) => ({
  type: 'service_account', project_id: projectId, private_key_id: 'abc123', client_email: clientEmail,
  private_key: rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: tokenUri,
});
const app = 'dev.example.app';
// the app's ids, as withNextNative passes them from next-native.config.json (the server stores only its own app's subscriptions)
process.env.NEXT_NATIVE_IOS_BUNDLE_ID = 'dev.example.app';
process.env.NEXT_NATIVE_ANDROID_APPLICATION_ID = 'dev.example.app';
const tok = (n) => `fT${n}x_Zq:APA91b${'Ab-_9'.repeat(30)}${n}`;
const sub = (n) => ({ endpoint: `fcm://${projectId}/${tok(n)}?app=${app}`, expirationTime: null, platform: 'android', environment: 'production' });
const note = { title: 'Hello', body: 'World', navigate: '/inbox', data: { id: 7, tags: ['a'] } };

async function setup(t, { script, tokenScript, clock, expiresIn, ...opts } = {}) {
  const mock = await startMockFcm({ publicKey: rsa.publicKey, clientEmail, projectId, script, tokenScript, expiresIn });
  const store = memoryStore();
  const push = createPush({
    fcm: { serviceAccount: JSON.stringify(serviceAccount(mock.tokenUri)), origin: mock.origin },
    store, identify: async (req) => req.headers.get('x-user'), retry: { retries: 2, baseMs: 5, maxMs: 2000 }, now: clock, ...opts,
  });
  t.after(async () => { push.close(); await mock.close(); });
  return { mock, store, push };
}

test('service account: JSON text, object, base64; a JWT for Google\'s token endpoint (RS256, scope, aud, an hour)', () => {
  const sa = serviceAccount('https://oauth2.googleapis.com/token');
  for (const v of [sa, JSON.stringify(sa), Buffer.from(JSON.stringify(sa)).toString('base64')]) assert.equal(loadServiceAccount(v).projectId, projectId);
  const jwt = serviceAccountJwt(loadServiceAccount(sa), 1_800_000_000);
  const { header, claims } = verifyServiceAccountJwt(jwt, rsa.privateKey);
  assert.deepEqual(header, { alg: 'RS256', typ: 'JWT', kid: 'abc123' });
  assert.deepEqual(claims, { iss: clientEmail, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: 1_800_000_000, exp: 1_800_003_600 });
  assert.throws(() => loadServiceAccount('{"type":"authorized_user"}'), /"authorized_user" credential/);
  assert.throws(() => loadServiceAccount({ ...sa, private_key: undefined }), /no "private_key"/);
  assert.throws(() => loadServiceAccount('not json'), /key file's JSON/);
  const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.throws(() => loadServiceAccount({ ...sa, private_key: ec }), /is a ec key; a service account key is RSA/);
});

test('endpoints: fcm://<project>/<token>?app=<id> round trip; malformed ones refused', () => {
  const e = parseEndpoint(sub(1).endpoint);
  assert.deepEqual(e, { kind: 'fcm', token: tok(1), topic: app, project: projectId, environment: 'production' });
  for (const bad of [`fcm://${projectId}/short?app=${app}`, `fcm://${projectId}/${tok(1)}`, `fcm://UPPER_case!/${tok(1)}?app=${app}`, 'web://x'])
    assert.throws(() => parseEndpoint(bad), TypeError, bad);
});

test('the message: notification + string data (navigate, data as JSON, title/body for the tap), android options', () => {
  const m = fcmMessage({ ...note, badge: 3, tag: 'chat-1', ttl: 0, urgency: 'low' }, tok(1));
  assert.deepEqual(m, {
    token: tok(1), notification: { title: 'Hello', body: 'World' },
    data: { title: 'Hello', body: 'World', navigate: '/inbox', data: '{"id":7,"tags":["a"]}' },
    android: { priority: 'normal', collapse_key: 'chat-1', notification: { notification_count: 3, tag: 'chat-1' }, ttl: '0s' },
  });
  assert.equal(fcmMessage({ title: 'x' }, tok(1)).android.priority, 'high');
  assert.throws(() => fcmMessage({ title: 'x', data: 'y'.repeat(5000) }, tok(1)), /at most 4096/);
  assert.throws(() => fcmMessage({ data: 1 }, tok(1)), /a title or a body/);
});

test('200: delivered; one access token for many sends; the request is FCM-shaped', async (t) => {
  const { mock, push } = await setup(t);
  const results = await push.send([sub(1), sub(2), sub(3)], note);
  assert.deepEqual(results.map((r) => [r.ok, r.status, r.attempts]), [[true, 200, 1], [true, 200, 1], [true, 200, 1]]);
  assert.match(results[0].messageId, /^projects\/nn-push-test\/messages\//);
  assert.equal(mock.tokenRequests.length, 1, 'the access token is shared');
  const q = mock.requests[0];
  assert.equal(q.project, projectId);
  assert.equal(q.headers['content-type'], 'application/json');
  assert.equal(q.body.message.token, tok(1));
  assert.equal(q.body.message.data.navigate, '/inbox');
  assert.equal(results[0].endpoint, sub(1).endpoint);
});

test('UNREGISTERED (404) and an invalid token (400 INVALID_ARGUMENT on message.token): removed from the store, no retry', async (t) => {
  const { mock, store, push } = await setup(t, { script: { [tok(2)]: [[404, 'UNREGISTERED']], [tok(3)]: [[400, 'INVALID_ARGUMENT', { fieldToken: true }]] } });
  for (const n of [1, 2, 3]) await push.subscribe('u1', sub(n));
  const results = await push.send({ userId: 'u1' }, note);
  assert.deepEqual(results.map((r) => [r.ok, r.status, r.reason ?? null, !!r.invalid, r.attempts]),
    [[true, 200, null, false, 1], [false, 404, 'UNREGISTERED', true, 1], [false, 400, 'INVALID_ARGUMENT', true, 1]]);
  assert.deepEqual((await store.list({ userId: 'u1' })).map((s) => s.token), [tok(1)]);
  assert.equal(mock.requests.length, 3);
});

test('400 INVALID_ARGUMENT about the message (not the token) and 403 SENDER_ID_MISMATCH: kept, not retried', async (t) => {
  const { store, push } = await setup(t, { script: { [tok(1)]: [[400, 'INVALID_ARGUMENT']], [tok(2)]: [[403, 'SENDER_ID_MISMATCH']] } });
  for (const n of [1, 2]) await push.subscribe('u1', sub(n));
  const results = await push.send({ userId: 'u1' }, note);
  assert.deepEqual(results.map((r) => [r.status, r.reason, !!r.invalid, !!r.retry, r.attempts]), [[400, 'INVALID_ARGUMENT', false, false, 1], [403, 'SENDER_ID_MISMATCH', false, false, 1]]);
  assert.equal((await store.list({ userId: 'u1' })).length, 2);
});

test('429 with Retry-After and 5xx: retried (backoff); after the retries retry: true; a Retry-After beyond maxMs is left to the caller', async (t) => {
  const { mock, push } = await setup(t, { script: {
    [tok(1)]: [[429, 'QUOTA_EXCEEDED', { retryAfter: 0 }], [503, 'UNAVAILABLE']],
    [tok(2)]: [[500, 'INTERNAL'], [500, 'INTERNAL'], [500, 'INTERNAL']],
    [tok(3)]: [[429, 'QUOTA_EXCEEDED', { retryAfter: 60 }]],
  } });
  const [a, b, c] = await push.send([sub(1), sub(2), sub(3)], note);
  assert.deepEqual([a.ok, a.attempts], [true, 3]);
  assert.deepEqual([b.ok, b.status, b.reason, b.retry, b.attempts], [false, 500, 'INTERNAL', true, 3]);
  assert.deepEqual([c.ok, c.status, c.retry, c.retryAfter, c.attempts], [false, 429, true, 60, 1]);
  assert.equal(mock.requests.length, 7);
});

test('a dropped connection: retried; FCM 401 (a revoked access token): a new token at once, the send retried once', async (t) => {
  const { mock, push } = await setup(t, { script: { [tok(1)]: [['drop']] } });
  const [a] = await push.send(sub(1), note);
  assert.deepEqual([a.ok, a.attempts], [true, 2]);
  mock.revoke();
  const [b] = await push.send(sub(2), note);
  assert.deepEqual([b.ok, b.attempts], [true, 2]); // the refused request and the retry
  assert.equal(mock.tokenRequests.length, 2);
});

test('the access token: reused within its hour, a new one 5 minutes before it ends (simulated clock)', async (t) => {
  let now = Date.now();
  const { mock, push } = await setup(t, { clock: () => now });
  await push.send(sub(1), note);
  now += 50 * 60_000;
  await push.send(sub(1), note);
  assert.equal(mock.tokenRequests.length, 1);
  now += 6 * 60_000; // 56 min
  await push.send(sub(1), note);
  assert.equal(mock.tokenRequests.length, 2);
});

test('Google refuses the service account (invalid_grant): one result per device naming the fix, no retry storm', async (t) => {
  const { mock, push } = await setup(t, { tokenScript: [[400, 'invalid_grant', 'Invalid JWT Signature.'], [400, 'invalid_grant', 'Invalid JWT Signature.']] });
  const results = await push.send([sub(1), sub(2)], note);
  assert.deepEqual(results.map((r) => [r.ok, r.reason, r.status]), [[false, 'InvalidServiceAccount', 400], [false, 'InvalidServiceAccount', 400]]);
  assert.match(results[0].error, /Google refused the service account \(400 invalid_grant: Invalid JWT Signature\.\)/);
  assert.equal(mock.requests.length, 0);
});

test('the token endpoint answers 503 / 429 (Google\'s outage, not a refused account): retried with the backoff; still down → retry: true', async (t) => {
  const { mock, push } = await setup(t, { tokenScript: [[503, 'internal_failure', 'backend error'], [429, 'rate_limit_exceeded']] });
  const [a] = await push.send(sub(1), note);
  assert.deepEqual([a.ok, a.attempts], [true, 3]);
  assert.equal(mock.tokenRequests.length, 3);
  assert.equal(mock.requests.length, 1);
  const down = await setup(t, { tokenScript: [[500, 'internal_failure'], [502, ''], [503, 'internal_failure']] });
  const [b] = await down.push.send(sub(1), note);
  assert.deepEqual([b.ok, b.reason, b.status, b.retry, b.attempts], [false, 'TokenEndpointUnavailable', 503, true, 3]);
  assert.doesNotMatch(b.error, /refused|deleted|wrong file/);
  assert.equal(down.mock.requests.length, 0);
  // 401 invalid_client (a deleted key's account) stays a refused account, at once
  const refused = await setup(t, { tokenScript: [[401, 'invalid_client', 'The OAuth client was not found.']] });
  const [c] = await refused.push.send(sub(1), note);
  assert.deepEqual([c.reason, c.status, c.attempts, c.retry], ['InvalidServiceAccount', 401, 1, undefined]);
});

test('routes: an Android subscription is stored for the user; another project\'s / app\'s is refused', async (t) => {
  const { store, push } = await setup(t);
  const { POST, DELETE } = push.routes();
  const req = (method, body, user = 'u1') => new Request('http://x/api/push', { method, headers: { 'x-user': user, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await POST(req('POST', sub(1)))).status, 200);
  const [row] = await store.list({ userId: 'u1' });
  assert.deepEqual([row.platform, row.kind, row.token, row.topic], ['android', 'fcm', tok(1), app]);
  const other = await POST(req('POST', { endpoint: `fcm://other-project/${tok(2)}?app=${app}` }));
  assert.equal(other.status, 400);
  assert.match((await other.json()).error, /sends for the Firebase project nn-push-test, not other-project/);
  assert.equal((await DELETE(req('DELETE', sub(1)))).status, 200);
  assert.equal((await store.list({ userId: 'u1' })).length, 0);
});

test('one user, an iPhone and an Android phone: each through its service; without a service account Android answers NoServiceAccount', async (t) => {
  const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const apnsMock = await startMockApns({ key: ec, teamId: 'ABCDE12345', keyId: 'KEY1234567' });
  const fcmMock = await startMockFcm({ publicKey: rsa.publicKey, clientEmail, projectId });
  const apns = { teamId: 'ABCDE12345', keyId: 'KEY1234567', key: ec, origins: { sandbox: apnsMock.origin, production: apnsMock.origin } };
  const both = createPush({ apns, fcm: { serviceAccount: serviceAccount(fcmMock.tokenUri), origin: fcmMock.origin } });
  const iosOnly = createPush({ apns, store: both.store });
  t.after(async () => { both.close(); iosOnly.close(); await apnsMock.close(); await fcmMock.close(); });
  await both.subscribe('u', { endpoint: `apns://${'ab'.repeat(32)}?topic=${app}&env=sandbox` });
  await both.subscribe('u', sub(1));
  const r = await both.send({ userId: 'u' }, note);
  assert.deepEqual(r.map((x) => [x.endpoint.split(':')[0], x.ok]), [['apns', true], ['fcm', true]]);
  assert.equal(apnsMock.requests.length, 1);
  assert.equal(fcmMock.requests.length, 1);
  const r2 = await iosOnly.send({ userId: 'u' }, note);
  assert.deepEqual(r2.map((x) => [x.ok, x.reason ?? null]), [[true, null], [false, 'NoServiceAccount']]);
  assert.ok(both.check().some((l) => /fcm: firebase-adminsdk-x@nn-push-test.iam.gserviceaccount.com of project nn-push-test signs an RS256 JWT/.test(l.text)));
});
