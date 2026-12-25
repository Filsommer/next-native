import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { androidConfig, check, parseDotenv } from '../src/cli.js';
import { startMockApns } from './mock-apns.js';

const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.js');

function app(t, { deps = { '@next-native/push': '*' }, bundleId = 'dev.example.app', dotenv } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnpush-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'a', dependencies: deps }));
  fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ ios: { bundleId } }));
  if (dotenv) fs.writeFileSync(path.join(dir, '.env.local'), dotenv);
  return dir;
}
const env = { APNS_TEAM_ID: 'ABCDE12345', APNS_KEY_ID: 'KEY1234567', APNS_KEY: key };

test('dotenv: plain, quoted, multi-line quoted (a PEM), \\n escapes', () => {
  assert.deepEqual(parseDotenv('A=1\nexport B="two words"\nC=\'x\'\nD="-----BEGIN\nabc\n-----END"\nE="a\\nb" # c\n'),
    { A: '1', B: 'two words', C: 'x', D: '-----BEGIN\nabc\n-----END', E: 'a\nb' });
});

test('check: a good configuration passes and nothing is sent', async (t) => {
  const r = await check({ app: app(t), env });
  assert.equal(r.ok, true, JSON.stringify(r.lines));
  assert.ok(r.lines.some((l) => /signs and verifies/.test(l.text)));
  assert.ok(r.lines.some((l) => /topic dev.example.app \(the app's bundle id\)/.test(l.text)));
});

test('check: the key from .env.local (a multi-line PEM) and APNS_KEY_FILE', async (t) => {
  const dir = app(t, { dotenv: `APNS_TEAM_ID=ABCDE12345\nAPNS_KEY_ID=KEY1234567\nAPNS_KEY="${key.trim()}"\n` });
  assert.equal((await check({ app: dir, env: {} })).ok, true);
  const dir2 = app(t);
  fs.writeFileSync(path.join(dir2, 'AuthKey_KEY1234567.p8'), key);
  assert.equal((await check({ app: dir2, env: { APNS_TEAM_ID: 'ABCDE12345', APNS_KEY_ID: 'KEY1234567', APNS_KEY_FILE: 'AuthKey_KEY1234567.p8' } })).ok, true);
  const r = await check({ app: dir2, env: { APNS_TEAM_ID: 'ABCDE12345', APNS_KEY_ID: 'OTHER12345', APNS_KEY_FILE: 'AuthKey_KEY1234567.p8' } });
  assert.ok(r.lines.some((l) => !l.ok && /is the key KEY1234567 \(its file name\) but APNS_KEY_ID is OTHER12345/.test(l.text)));
});

test('check: each mistake is one ✗ line naming the fix', async (t) => {
  const cases = [
    [{ env: { ...env, APNS_TEAM_ID: undefined } }, /APNS_TEAM_ID is not set/],
    [{ env: { ...env, APNS_TEAM_ID: 'abc' } }, /not a Team ID/],
    [{ env: { ...env, APNS_KEY_ID: 'x' } }, /not a Key ID/],
    [{ env: { ...env, APNS_KEY: 'garbage' } }, /APNS_KEY is not a readable private key/],
    [{ env: { ...env, APNS_KEY: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) } }, /rsa key; an APNs auth key is EC P-256/],
    [{ env: { ...env, APNS_TOPIC: 'dev.other.app' } }, /not the app's bundle id dev.example.app/],
    [{ deps: {} }, /not in package.json "dependencies"/],
  ];
  for (const [c, re] of cases) {
    const r = await check({ app: app(t, { deps: c.deps }), env: Object.fromEntries(Object.entries(c.env ?? env).filter(([, v]) => v !== undefined)) });
    assert.equal(r.ok, false, String(re));
    assert.ok(r.lines.some((l) => !l.ok && re.test(l.text)), `${re}: ${JSON.stringify(r.lines)}`);
  }
});

test('check --probe: 400 BadDeviceToken for a made-up token = the key works; 403 = it does not (local mock)', async (t) => {
  const zero = '0'.repeat(64);
  const good = await startMockApns({ key, teamId: 'ABCDE12345', keyId: 'KEY1234567', script: { [zero]: [[400, 'BadDeviceToken']] } });
  const other = await startMockApns({ key, teamId: 'ZZZZZ12345', keyId: 'KEY1234567' });
  t.after(async () => { await good.close(); await other.close(); });
  const a = await check({ app: app(t), env, probe: 'sandbox', origin: good.origin });
  assert.ok(a.ok && a.lines.some((l) => /APNs accepted the key and topic/.test(l.text)), JSON.stringify(a.lines));
  const b = await check({ app: app(t), env, probe: 'sandbox', origin: other.origin });
  assert.ok(!b.ok && b.lines.some((l) => /refused the key \(403 InvalidProviderToken\)/.test(l.text)));
  assert.equal(good.requests.length, 1);
});

test('the bin: exit 0 / 1 and ✓ / ✗ lines', (t) => {
  const run = (e) => { try { return [0, execFileSync(process.execPath, [cli, 'check', '--app', app(t)], { env: { PATH: process.env.PATH, ...e }, encoding: 'utf8' })]; } catch (err) { return [err.status, err.stdout]; } };
  const [code, out] = run(env);
  assert.equal(code, 0, out);
  assert.match(out, /✓ APNS_TEAM_ID ABCDE12345/);
  assert.match(out, /ok: nothing was sent/);
  const [code2, out2] = run({ APNS_TEAM_ID: 'ABCDE12345' });
  assert.equal(code2, 1);
  assert.match(out2, /✗ APNS_KEY_ID is not set/);
});

// Android: google-services.json → the plugin's string resources; the service account; --probe fcm (local stand-in)
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const gs = (pkgName = 'dev.example.app', project = 'nn-push-test') => ({
  project_info: { project_number: '123456789012', project_id: project, storage_bucket: `${project}.firebasestorage.app` },
  client: [
    { client_info: { mobilesdk_app_id: '1:123456789012:android:other', android_client_info: { package_name: 'dev.other.app' } }, api_key: [{ current_key: 'AIzaOther' }] },
    { client_info: { mobilesdk_app_id: '1:123456789012:android:abc123', android_client_info: { package_name: pkgName } }, api_key: [{ current_key: "AIza'Key&1" }] },
  ],
  configuration_version: '1',
});
const sa = (project = 'nn-push-test', tokenUri = 'https://oauth2.googleapis.com/token') => JSON.stringify({ type: 'service_account', project_id: project, private_key_id: 'k1', client_email: `push@${project}.iam.gserviceaccount.com`, private_key: rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: tokenUri });

test('Android push guide supplies the Firebase application ID before generating resources', (t) => {
  const guide = fs.readFileSync(new URL('../../../docs/pages/push.md', import.meta.url), 'utf8');
  const setup = guide.split('npx next-native push android')[0];
  const config = JSON.parse(setup.match(/```json\n([\s\S]*?)```/)?.[1] ?? '{}');
  const dir = app(t);
  fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(dir, 'google-services.json'), JSON.stringify(gs(config.android?.applicationId)));
  androidConfig({ app: dir });
  assert.match(fs.readFileSync(path.join(dir, 'native/android/res/values/google-services.xml'), 'utf8'), /nn_push_app_id/);
});

test('android: google-services.json → native/android/res/values/google-services.xml, the app\'s resources field added once', async (t) => {
  const dir = app(t);
  fs.writeFileSync(path.join(dir, 'google-services.json'), JSON.stringify(gs()));
  const lines = androidConfig({ app: dir });
  assert.match(lines[0], /wrote native\/android\/res\/values\/google-services.xml \(Firebase project nn-push-test, app dev.example.app\)/);
  const xml = fs.readFileSync(path.join(dir, 'native/android/res/values/google-services.xml'), 'utf8');
  for (const s of ['<string name="nn_push_app_id" translatable="false">1:123456789012:android:abc123</string>', '<string name="nn_push_sender_id" translatable="false">123456789012</string>',
    '<string name="nn_push_api_key" translatable="false">AIza\\\'Key&amp;1</string>', '<string name="nn_push_project_id" translatable="false">nn-push-test</string>',
    '<string name="nn_push_storage_bucket" translatable="false">nn-push-test.firebasestorage.app</string>']) assert.ok(xml.includes(s), `${s}\n${xml}`);
  assert.doesNotMatch(xml, /"google_app_id"/, 'not the plugin\'s names: FirebaseInitProvider must not initialize Firebase at launch');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))['next-native'], { android: { resources: 'native/android/res' } });
  assert.equal(androidConfig({ app: dir }).length, 2, 'the field is not added twice');
  // another app id in the file: the error lists what it has
  fs.writeFileSync(path.join(dir, 'google-services.json'), JSON.stringify(gs('dev.third.app')));
  assert.throws(() => androidConfig({ app: dir }), /has no Android app dev.example.app \(it has dev.other.app, dev.third.app\)/);
  assert.throws(() => androidConfig({ app: app(t) }), /google-services.json not found/);
});

test('check (Android): the generated file current, the service account, its project = google-services.json\'s', async (t) => {
  const dir = app(t);
  fs.writeFileSync(path.join(dir, 'google-services.json'), JSON.stringify(gs()));
  const before = await check({ app: dir, env: { FCM_SERVICE_ACCOUNT: sa() } });
  assert.ok(before.lines.some((l) => !l.ok && /not in the build yet: run npx next-native-push android/.test(l.text)), JSON.stringify(before.lines));
  androidConfig({ app: dir });
  const good = await check({ app: dir, env: { FCM_SERVICE_ACCOUNT: Buffer.from(sa()).toString('base64') } });
  assert.equal(good.ok, true, JSON.stringify(good.lines));
  assert.ok(good.lines.some((l) => /Android: Firebase project nn-push-test, app dev.example.app/.test(l.text)));
  assert.ok(good.lines.some((l) => /push@nn-push-test.iam.gserviceaccount.com \(project nn-push-test\) signs an RS256 JWT/.test(l.text)));
  assert.ok(good.lines.some((l) => l.warn && /APNs: not configured/.test(l.text)));
  fs.writeFileSync(path.join(dir, 'google-services.json'), JSON.stringify({ ...gs(), project_info: { ...gs().project_info, project_number: '999' } }));
  assert.ok((await check({ app: dir, env: { FCM_SERVICE_ACCOUNT: sa() } })).lines.some((l) => !l.ok && /is older than google-services.json/.test(l.text)));
  androidConfig({ app: dir });
  const other = await check({ app: dir, env: { FCM_SERVICE_ACCOUNT: sa('other-project') } });
  assert.ok(other.lines.some((l) => !l.ok && /of the Firebase project other-project, google-services.json of nn-push-test: FCM answers SENDER_ID_MISMATCH/.test(l.text)));
  for (const [v, re] of [['{"type":"authorized_user"}', /"authorized_user" credential/], ['nope', /key file's JSON/]]) {
    const r = await check({ app: dir, env: { FCM_SERVICE_ACCOUNT: v } });
    assert.ok(r.lines.some((l) => !l.ok && re.test(l.text)), `${re} ${JSON.stringify(r.lines)}`);
  }
  const none = await check({ app: dir, env: {} });
  assert.ok(none.lines.some((l) => !l.ok && /no sender is configured/.test(l.text)));
});

test('check --probe fcm: an access token, then validate_only to a made-up token: 400 INVALID_ARGUMENT = ok, 403 = not (local stand-in)', async (t) => {
  const { startMockFcm } = await import('./mock-fcm.js');
  const good = await startMockFcm({ publicKey: rsa.publicKey, clientEmail: 'push@nn-push-test.iam.gserviceaccount.com', projectId: 'nn-push-test', script: { [`nn-check-${'0'.repeat(140)}`]: [[400, 'INVALID_ARGUMENT', { fieldToken: true }]] } });
  const denied = await startMockFcm({ publicKey: rsa.publicKey, clientEmail: 'push@nn-push-test.iam.gserviceaccount.com', projectId: 'another' });
  t.after(async () => { await good.close(); await denied.close(); });
  const dir = app(t);
  const a = await check({ app: dir, env: { FCM_SERVICE_ACCOUNT: sa('nn-push-test', good.tokenUri) }, probe: 'fcm', fcmOrigin: good.origin });
  assert.ok(a.lines.some((l) => l.ok && /FCM accepted the service account/.test(l.text)), JSON.stringify(a.lines));
  assert.equal(good.requests[0].body.validate_only, true);
  const b = await check({ app: dir, env: { FCM_SERVICE_ACCOUNT: sa('nn-push-test', denied.tokenUri) }, probe: 'fcm', fcmOrigin: denied.origin });
  assert.ok(b.lines.some((l) => !l.ok && /FCM refused the account \(403 PERMISSION_DENIED\)/.test(l.text)), JSON.stringify(b.lines));
});
