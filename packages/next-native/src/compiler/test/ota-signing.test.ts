// OTA integrity (compiler/ota-signing.ts, review-2 #4): signed manifests, full-length blob hashes, rollback protection
// with a signed rollback, key rotation. The device side runs signing.json in ios/Tests/OTA and android/tests (OTATests.kt).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ota, withPublicKey } from '../../cli/commands/ota.ts';
import { publishPrerenders } from '../ota.ts';
import { generateKeyPair, keyId, MESSAGE_PREFIX, parsePrivateKey, signingKeys, signManifest, splitSigned, storePrivateKey, verifyManifest } from '../ota-signing.ts';
import { signingVectors } from '../test-fixtures/ota/make-signing-vectors.ts';

const VECTORS = fileURLToPath(new URL('../test-fixtures/ota/signing.json', import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nn-ota-sign-'));
/** Runs `f` with these env values (restored after). */
async function withEnv<T>(env: Record<string, string | undefined>, f: () => Promise<T> | T): Promise<T> {
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return await f(); } finally { for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}

test('signing.json is what make-signing-vectors.ts writes (the Swift and Kotlin tests run it)', () => {
  assert.deepEqual(JSON.parse(fs.readFileSync(VECTORS, 'utf8')), signingVectors());
});

test("the compiler's verifier agrees with every vector the devices run (signed by a trusted key or not)", () => {
  const v = JSON.parse(fs.readFileSync(VECTORS, 'utf8'));
  for (const c of v.manifests) {
    if (c.unsigned) continue;
    const signed = !['signature', 'unsigned'].includes(c.outcome);
    assert.equal(verifyManifest(c.file, c.trust.map((k: string) => v.keys[k])).length > 0, signed, c.name);
  }
  for (const [name, file] of Object.entries(v.prepare.manifests as Record<string, string>)) {
    assert.equal(verifyManifest(file, [v.keys.A]).length > 0, name !== 'EVIL', name);
  }
});

test('a signed manifest is valid JSON, its payload the exact bytes signed; tampering anywhere fails', () => {
  const k = parsePrivateKey(generateKeyPair().privateText);
  const payload = JSON.stringify({ v: 2, seq: 5, deployment: 'd', files: { 'islands.js': 'a'.repeat(64) + '.js' } });
  const file = signManifest(payload, [k]);
  assert.deepEqual(JSON.parse(file).signature.map((s: { key: string }) => s.key), [k.id]);
  assert.equal(splitSigned(file).payload, payload);
  assert.deepEqual(verifyManifest(file, [k.publicKey]), [k.id]);
  assert.ok(Buffer.from(MESSAGE_PREFIX).length > 0);
  for (let i = 1; i < payload.length - 1; i += 7) { // every 7th byte of the payload changed
    const t = file.slice(0, i) + (file[i] === 'x' ? 'y' : 'x') + file.slice(i + 1);
    assert.deepEqual(verifyManifest(t, [k.publicKey]), [], `byte ${i}`);
  }
  assert.equal(signManifest(payload, []), payload, 'no key: unsigned');
  assert.deepEqual(verifyManifest(payload, [k.publicKey]), []);
});

test('keys: generated into the key store (0600), found by the public key the config lists; NN_OTA_SIGNING_KEY too; rotation', async () => {
  const dir = tmp();
  await withEnv({ NN_OTA_KEYS_DIR: path.join(dir, 'keys'), NN_OTA_SIGNING_KEY: undefined }, () => {
    const a = generateKeyPair(), b = generateKeyPair();
    const file = storePrivateKey(a.privateText);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
    assert.equal(path.basename(file), `${keyId(a.publicKey)}.key`);
    assert.throws(() => storePrivateKey(a.privateText), /EEXIST/, 'never overwrites a key');
    // rotation: the config lists A and B, only A's private key is here
    const r = signingKeys([a.publicKey, b.publicKey]);
    assert.deepEqual(r.keys.map((k) => k.id), [a.id]);
    assert.deepEqual(r.missing, [b.publicKey]);
    // CI: B in the environment (with a key no config lists: it signs too)
    const c = generateKeyPair();
    const both = signingKeys([a.publicKey, b.publicKey], { NN_OTA_SIGNING_KEY: `${b.privateText}, ${c.privateText}` });
    assert.deepEqual(both.keys.map((k) => k.id).sort(), [a.id, b.id, c.id].sort());
    assert.deepEqual(both.missing, []);
    const file2 = signManifest('{"v":2}', both.keys);
    assert.deepEqual(verifyManifest(file2, [a.publicKey]), [a.id], 'an old binary (A)');
    assert.deepEqual(verifyManifest(file2, [b.publicKey]), [b.id], 'a new binary (B)');
    assert.throws(() => parsePrivateKey('MCowBQYDK2VwAyEA' + 'A'.repeat(43) + '='), 'a public key is no private key');
  });
});

/** A project whose `next build` published deployment `key` (a fake .next: BUILD_ID, one prerendered page). */
function project(key: string, config: Record<string, unknown>): { dir: string; file: string } {
  const dir = tmp(), next = path.join(dir, '.next');
  fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ name: 'T', ...config }));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"t"}');
  fs.symlinkSync(fileURLToPath(new URL('../../../../../node_modules', import.meta.url)), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(next, 'server/app'), { recursive: true });
  fs.writeFileSync(path.join(next, 'server/app/index.rsc'), `#1:"home"\n0:{"b":"${key}"}\n`);
  fs.mkdirSync(path.join(next, 'static/nn', key), { recursive: true });
  fs.mkdirSync(path.join(next, 'static/nn/b'), { recursive: true });
  fs.writeFileSync(path.join(next, 'BUILD_ID'), key);
  fs.writeFileSync(path.join(next, 'prerender-manifest.json'), JSON.stringify({ routes: { '/': { dataRoute: '/index.rsc', srcRoute: '/' } }, dynamicRoutes: {} }));
  fs.writeFileSync(path.join(next, 'routes-manifest.json'), JSON.stringify({ redirects: [], rewrites: { beforeFiles: [], afterFiles: [], fallback: [] } }));
  return { dir, file: path.join(next, 'static/nn', key, 'ios.json') };
}

test('publishPrerenders signs the manifest again (what the first step signed changed), keeping its seq', async () => {
  const keys = tmp();
  await withEnv({ NN_OTA_KEYS_DIR: keys, NN_OTA_SIGNING_KEY: undefined }, async () => {
    const a = generateKeyPair();
    storePrivateKey(a.privateText);
    const p = project('key_a', { updates: { publicKeys: [a.publicKey] } });
    const k = parsePrivateKey(a.privateText);
    fs.writeFileSync(p.file, signManifest(JSON.stringify({ v: 2, seq: 1234, deployment: 'key_a', files: {}, routes: {}, routing: { pages: [] } }), [k]));
    await publishPrerenders({ projectDir: p.dir, platform: 'ios', key: 'key_a' });
    const file = fs.readFileSync(p.file, 'utf8');
    assert.deepEqual(verifyManifest(file, [a.publicKey]), [a.id]);
    const m = JSON.parse(splitSigned(file).payload);
    assert.equal(m.seq, 1234);
    assert.deepEqual(Object.keys(m.prerenders), ['/']);
  });
});

test('ota sign --rollback signs an older deployment again, later; ota verify names the keys; keygen adds a public key', async () => {
  const keys = tmp();
  await withEnv({ NN_OTA_KEYS_DIR: keys, NN_OTA_SIGNING_KEY: undefined, NN_DIST_DIR: undefined }, async () => {
    const p = project('key_old', {});
    await withEnv({ NN_APP: p.dir }, () => ota(['keygen']));
    const config = JSON.parse(fs.readFileSync(path.join(p.dir, 'next-native.config.json'), 'utf8'));
    assert.equal(config.updates.publicKeys.length, 1);
    assert.equal(config.name, 'T', 'the rest of the config kept');
    const [pub] = config.updates.publicKeys as string[];
    assert.ok(fs.existsSync(path.join(keys, `${keyId(pub)}.key`)));
    fs.writeFileSync(p.file, JSON.stringify({ v: 2, seq: 1000, deployment: 'key_old', files: {} })); // published before the key
    process.exitCode = undefined;
    await withEnv({ NN_APP: p.dir }, () => ota(['verify', 'ios']));
    assert.equal(process.exitCode, 1, 'unsigned: verify fails');
    process.exitCode = undefined;
    await withEnv({ NN_APP: p.dir }, () => ota(['sign', 'ios']));
    assert.equal(JSON.parse(splitSigned(fs.readFileSync(p.file)).payload).seq, 1000, 'signing keeps the seq');
    const t0 = Date.now();
    await withEnv({ NN_APP: p.dir }, () => ota(['sign', 'ios', '--rollback']));
    const m = JSON.parse(splitSigned(fs.readFileSync(p.file)).payload);
    assert.ok(m.seq >= t0 && m.rollback === true, 'a rollback: a fresh seq, marked');
    assert.deepEqual(verifyManifest(fs.readFileSync(p.file), [pub]), [keyId(pub)]);
    await withEnv({ NN_APP: p.dir }, () => ota(['verify', 'ios']));
    assert.equal(process.exitCode, undefined);
    // a second keygen: rotation, both listed
    await withEnv({ NN_APP: p.dir }, () => ota(['keygen']));
    assert.equal(JSON.parse(fs.readFileSync(path.join(p.dir, 'next-native.config.json'), 'utf8')).updates.publicKeys.length, 2);
  });
});

test('keygen changes one line of next-native.config.json (a list, an updates object, none)', () => {
  const k = 'A'.repeat(43) + '=';
  assert.equal(withPublicKey('{\n  "name": "a",\n  "updates": { "publicKeys": ["x"] }\n}\n', k), `{\n  "name": "a",\n  "updates": { "publicKeys": ["x", "${k}"] }\n}\n`);
  assert.equal(withPublicKey('{\n  "updates": {\n    "graceWeeks": 2\n  }\n}\n', k), `{\n  "updates": {\n    "publicKeys": ["${k}"],\n    "graceWeeks": 2\n  }\n}\n`);
  assert.equal(withPublicKey('{\n  "name": "a",\n  "ios": { "x": [1] }\n}\n', k), `{\n  "name": "a",\n  "ios": { "x": [1] },\n  "updates": { "publicKeys": ["${k}"] }\n}\n`);
  assert.deepEqual(JSON.parse(withPublicKey('{}', k)), { updates: { publicKeys: [k] } });
  assert.deepEqual(JSON.parse(withPublicKey('{"updates":{}}', k)), { updates: { publicKeys: [k] } });
});
