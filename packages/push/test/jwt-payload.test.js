import assert from 'node:assert/strict';
import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { formatEndpoint, parseEndpoint } from '../src/server/endpoint.js';
import { loadKey, providerToken, verifyProviderToken } from '../src/server/jwt.js';
import { apnsRequest } from '../src/server/payload.js';

const p8 = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });

test('provider token: ES256 JWT with kid, iss, iat; signature in JOSE r‖s form, verified by the public half', () => {
  const key = p8();
  const t = providerToken({ teamId: 'ABCDE12345', keyId: 'KEY1234567', key }, 1_800_000_000);
  const [h, c, s] = t.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'ES256', kid: 'KEY1234567' });
  assert.deepEqual(JSON.parse(Buffer.from(c, 'base64url')), { iss: 'ABCDE12345', iat: 1_800_000_000 });
  assert.equal(Buffer.from(s, 'base64url').length, 64); // r ‖ s, 32 bytes each (not DER)
  assert.equal(verifyProviderToken(t, key).claims.iat, 1_800_000_000);
  // another key's public half refuses it
  assert.throws(() => verifyProviderToken(t, p8()), /does not verify/);
  // a changed claim refuses it
  const forged = `${h}.${Buffer.from(JSON.stringify({ iss: 'ZZZZZ12345', iat: 1 })).toString('base64url')}.${s}`;
  assert.throws(() => verifyProviderToken(forged, key), /does not verify/);
});

test('loadKey: the .p8 text, its base64 body alone, escaped newlines (env vars); refuses other key types', () => {
  const pem = p8();
  const body = pem.split('\n').filter((l) => l && !l.startsWith('-----')).join('');
  for (const form of [pem, body, pem.replace(/\n/g, '\\n'), createPrivateKey(pem)]) assert.equal(loadKey(form).asymmetricKeyDetails.namedCurve, 'prime256v1');
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.throws(() => loadKey(rsa), /rsa key; an APNs auth key is EC P-256/);
  const p384 = generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.throws(() => loadKey(p384), /ec secp384r1 key/);
  assert.throws(() => loadKey('not a key'), /not a readable private key/);
  assert.throws(() => loadKey(''), /the .p8 file's text/);
});

test('payload: a notification → aps.alert / badge / sound + navigate and data at the top level; headers', () => {
  const { body, headers } = apnsRequest({ title: 'Order shipped', body: '#42 is on its way', navigate: '/orders/42', badge: 3, data: { order: 42 } }, 'dev.example.app');
  assert.deepEqual(JSON.parse(body), { aps: { alert: { title: 'Order shipped', body: '#42 is on its way' }, badge: 3, sound: 'default' }, navigate: '/orders/42', data: { order: 42 } });
  assert.deepEqual(headers, { 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-topic': 'dev.example.app' });
  // Declarative Web Push's names: app_badge, silent; the web's tag → apns-collapse-id; ttl → apns-expiration; urgency
  const r = apnsRequest({ title: 'x', app_badge: 0, silent: true, tag: 'chat-7', ttl: 0, urgency: 'low', subtitle: 's', threadId: 't' }, 'a.b');
  assert.deepEqual(JSON.parse(r.body), { aps: { alert: { title: 'x', subtitle: 's' }, badge: 0, 'thread-id': 't' } });
  assert.equal(r.headers['apns-collapse-id'], 'chat-7');
  assert.equal(r.headers['apns-expiration'], '0');
  assert.equal(r.headers['apns-priority'], '5');
  const ttl = Number(apnsRequest({ body: 'x', ttl: 3600 }, 'a.b').headers['apns-expiration']);
  assert.ok(Math.abs(ttl - (Date.now() / 1000 + 3600)) < 5);
});

test('payload: refuses what APNs would (size over 4096 bytes, bad badge / navigate / tag) before sending', () => {
  assert.throws(() => apnsRequest({ title: 'x', data: 'y'.repeat(4100) }, 'a.b'), (e) => e.reason === 'PayloadTooLarge' && /4096/.test(e.message));
  assert.doesNotThrow(() => apnsRequest({ title: 'x', data: 'y'.repeat(3900) }, 'a.b'));
  assert.throws(() => apnsRequest({ title: 'x', badge: -1 }, 'a.b'), /badge/);
  assert.throws(() => apnsRequest({ title: 'x', badge: 1.5 }, 'a.b'), /badge/);
  assert.throws(() => apnsRequest({ title: 'x', navigate: 42 }, 'a.b'), /navigate/);
  assert.throws(() => apnsRequest({ title: 'x', tag: 'x'.repeat(65) }, 'a.b'), /64 bytes/);
  assert.throws(() => apnsRequest({}, 'a.b'), /title or a body/);
});

test('endpoint: apns://<hex>?topic=&env= round-trips; other schemes and malformed ones are refused', () => {
  const token = 'ab'.repeat(32);
  const e = `apns://${token}?topic=dev.example.app&env=sandbox`;
  assert.deepEqual(parseEndpoint(e), { kind: 'apns', token, topic: 'dev.example.app', environment: 'sandbox' });
  assert.equal(formatEndpoint(parseEndpoint(e)), e);
  assert.equal(parseEndpoint(`apns://${'CD'.repeat(80)}?topic=a.b&env=production`).token, 'cd'.repeat(80)); // 80-byte simulator tokens
  assert.throws(() => parseEndpoint('fcm://x?project=p'), /an fcm endpoint names its Firebase project/);
  assert.throws(() => parseEndpoint('web://x'), /web: are not supported/);
  assert.throws(() => parseEndpoint('https://web.push.apple.com/abc'), /https: are not supported/);
  assert.throws(() => parseEndpoint(`apns://xyz?topic=a.b&env=sandbox`), /hex device token/);
  assert.throws(() => parseEndpoint(`apns://${token}?env=sandbox`), /topic/);
  assert.throws(() => parseEndpoint(`apns://${token}?topic=a.b&env=dev`), /env=sandbox or env=production/);
  assert.throws(() => parseEndpoint(undefined), /endpoint string/);
});
