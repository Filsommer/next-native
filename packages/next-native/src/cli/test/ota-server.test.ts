// ota-signing-no-surprises: a store app
// built against a production server whose deployment is unsigned never updates over the air, silently. `doctor` checks
// the production server's deployment ("Updates over the air"), `build ios|android` (release) stops before next build
// with the fix unless --allow-unsigned-server, the keygen note names the next step. Against a fake server (the apps'
// latest check: an RSC request naming the deployment, then /_next/static/nn/<key>/<platform>.json). MAIN: doctor had
// no such check, the builds went on, the note did not say to put the key on the host.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { generateKeyPair, parsePrivateKey, signManifest, storePrivateKey } from '../../compiler/ota-signing.ts';
import { build, checkReleaseServer } from '../commands/build.ts';
import { otaUpdatesCheck } from '../commands/doctor.ts';
import { ensureSigningKey } from '../commands/ota.ts';
import { localPrivateKeys, releaseServerCheck, serverSigning, signingFix } from '../ota-server.ts';
import { loadProject } from '../project.ts';
import { UserError } from '../util/log.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-ota-server-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
// the key store of these tests (never ~/.next-native/keys)
process.env.NN_OTA_KEYS_DIR = path.join(tmp, 'keys');
delete process.env.CI; // local build unless explicitly testing CI
delete process.env.NN_OTA_SIGNING_KEY;
delete process.env.NN_OTA_NO_KEYGEN;
delete process.env.NEXT_NATIVE_SERVER_URL;

const ours = generateKeyPair(), theirs = generateKeyPair();
const ourFile = storePrivateKey(ours.privateText);

function app(name: string, config: object): string {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), `{"name":"${name}"}`);
  fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify(config, null, 2) + '\n');
  return dir;
}

/** What the fake host serves: the deployment its RSC answers name, and each platform's manifest file (absent: 404). */
interface Host { deployment: string; files: Partial<Record<'ios' | 'android', string>>; asked: string[] }
const handler = (h: Host) => (req: http.IncomingMessage, res: http.ServerResponse) => {
  h.asked.push(req.url!);
  const m = /^\/_next\/static\/nn\/([^/]+)\/(ios|android)\.json$/.exec(req.url!);
  if (m) {
    const file = m[1] === h.deployment ? h.files[m[2] as 'ios' | 'android'] : undefined;
    return void (file ? res.writeHead(200, { 'content-type': 'application/json' }).end(file) : res.writeHead(404).end());
  }
  if (req.headers.rsc === '1') return void res.writeHead(200, { 'content-type': 'text/x-component', 'x-nextjs-deployment-id': h.deployment }).end('0:{"b":"x","f":[]}\n');
  res.writeHead(404).end();
};
/** A deployment's manifest file as `next build` writes it, signed with these private keys (none: unsigned). */
const manifest = (deployment: string, seq: number, keys: string[]) =>
  signManifest(JSON.stringify({ v: 2, seq, deployment, mode: 'release' }), keys.map(parsePrivateKey));

async function listen(h: Host): Promise<{ url: string; close: () => void }> {
  const server = http.createServer(handler(h));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}
const closedPort = async () => {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise((r) => s.close(r));
  return port;
};
const always = () => true;

test('the server\'s deployment: signed, unsigned, signed by another key, unpublished, next dev, unreachable', async () => {
  const h: Host = { deployment: 'dpl_1', files: {}, asked: [] };
  const s = await listen(h);
  const dir = app('states', { serverUrl: s.url });
  const o = { projectDir: dir, serverUrl: s.url, initialRoute: '/', platform: 'ios' as const, publicKeys: [ours.publicKey] };
  try {
    h.files.ios = manifest('dpl_1', 1764633600000, [ours.privateText]);
    assert.deepEqual(await serverSigning(o), { state: 'signed', key: 'dpl_1', by: [ours.id], seq: 1764633600000, next: null });
    assert.deepEqual(h.asked.slice(-1), ['/_next/static/nn/dpl_1/ios.json'], 'the manifest of the deployment the server names');
    h.files.ios = manifest('dpl_1', 1, []);
    assert.deepEqual(await serverSigning(o), { state: 'unsigned', key: 'dpl_1', others: [], next: null });
    h.files.ios = manifest('dpl_1', 1, [theirs.privateText]);
    assert.deepEqual(await serverSigning(o), { state: 'unsigned', key: 'dpl_1', others: [theirs.id], next: null });
    h.files.ios = manifest('dpl_1', 1, [ours.privateText]).replace('"seq":1', '"seq":2'); // changed after signing
    assert.equal((await serverSigning(o)).state, 'unsigned', 'a manifest changed after signing is not signed');
    delete h.files.ios;
    assert.deepEqual(await serverSigning(o), { state: 'unpublished', key: 'dpl_1' });
    h.deployment = 'development';
    assert.deepEqual(await serverSigning(o), { state: 'development' });
    assert.equal((await serverSigning({ ...o, serverUrl: `http://127.0.0.1:${await closedPort()}` })).state, 'unknown');
  } finally {
    s.close();
  }
});

test('release build check: signed goes on with a line; unsigned stops with the fix (the key never printed); --allow-unsigned-server warns; unreachable warns', async () => {
  const h: Host = { deployment: 'dpl_2', files: { android: manifest('dpl_2', 5, [ours.privateText]) }, asked: [] };
  const s = await listen(h);
  const dir = app('release', { serverUrl: s.url });
  const o = { projectDir: dir, serverUrl: s.url, initialRoute: '/', platform: 'android' as const, publicKeys: [ours.publicKey], production: always };
  try {
    const ok = await releaseServerCheck(o);
    assert.equal(ok?.level, 'info');
    assert.match(ok!.text, new RegExp(`runs dpl_2: android signed by ${ours.id} \\(seq 5\\)`));

    h.files.android = manifest('dpl_2', 5, []);
    const err = await releaseServerCheck(o).then(() => null, (e: Error) => e);
    assert.ok(err instanceof UserError, 'stops');
    assert.match(err.message, /runs dpl_2, android not signed: release apps \(store builds\) never adopt it/);
    assert.ok(err.message.includes(`pbcopy < ${ourFile}`) || err.message.includes(`< ${ourFile.replace(os.homedir(), '~')}`), err.message);
    assert.match(err.message, /NN_OTA_SIGNING_KEY = the clipboard, Sensitive, Production only/);
    assert.match(err.message, /Redeploy production/);
    assert.match(err.message, /--allow-unsigned-server/);
    assert.ok(!err.message.includes(ours.privateText), 'never the private key');

    const allowed = await releaseServerCheck({ ...o, allow: true });
    assert.equal(allowed?.level, 'warn');
    assert.match(allowed!.text, new RegExp(`--allow-unsigned-server: this app will not update over the air until ${s.url} serves a deployment signed with ${ours.id}`));

    h.files.android = manifest('dpl_2', 5, [theirs.privateText]);
    await assert.rejects(releaseServerCheck(o), new RegExp(`signed by ${theirs.id}: none of updates.publicKeys \\(${ours.id}\\)`));
    delete h.files.android;
    await assert.rejects(releaseServerCheck(o), /publishes no android manifest: .*withNextNative/);

    const down = await releaseServerCheck({ ...o, serverUrl: `http://127.0.0.1:${await closedPort()}` });
    assert.equal(down?.level, 'warn', 'an unreachable server: a warning, not a stop');
    assert.match(down!.text, /could not check .*: whether its deployment is signed is not known\. Check it before shipping: npx next-native doctor/);

    // not checked: a LAN / localhost server (http), no server, no public key (the bundle warns about that itself)
    assert.equal(await releaseServerCheck({ ...o, production: undefined }), null, 'http: not the production server');
    assert.equal(await releaseServerCheck({ ...o, serverUrl: null }), null);
    assert.equal(await releaseServerCheck({ ...o, publicKeys: [] }), null);
  } finally {
    s.close();
  }
});

test('the fix: the key file copied, never printed; a key missing here says where it goes and what losing it means', () => {
  const fix = signingFix([ours.publicKey], { platform: 'darwin' });
  assert.match(fix, /^Fix: give the host the private key, then redeploy/);
  assert.ok(fix.includes(`pbcopy < ${ourFile.replace(os.homedir(), '~')}`), fix);
  assert.ok(!fix.includes(ours.privateText));
  const linux = signingFix([ours.publicKey], { platform: 'linux' });
  assert.match(linux, /xclip -selection clipboard </);
  const missing = signingFix([theirs.publicKey], { platform: 'darwin' });
  assert.match(missing, new RegExp(`the private key of ${theirs.id} is not on this machine: put it back at .*${theirs.id}\\.key`));
  assert.match(missing, /Lost: `next-native ota keygen` makes a new one, and apps already in the stores\n\s+trust only the old one: they need a store update/);
  // NN_OTA_SIGNING_KEY counts as here; a malformed one is reported without its text
  assert.deepEqual([...localPrivateKeys([theirs.publicKey], { NN_OTA_SIGNING_KEY: theirs.privateText }).found], [[theirs.id, 'NN_OTA_SIGNING_KEY']]);
  const bad = localPrivateKeys([ours.publicKey], { NN_OTA_SIGNING_KEY: 'c2VjcmV0LW5vdC1hLWtleQ==' });
  assert.match(bad.envProblem ?? '', /NN_OTA_SIGNING_KEY is set but one of its entries is not an Ed25519 private key/);
  assert.ok(!bad.envProblem!.includes('c2VjcmV0'));
});

test('doctor "Updates over the air": ok when production is signed, fail with the fix when not, the key states', async () => {
  const h: Host = { deployment: 'dpl_3', files: { ios: manifest('dpl_3', 7, [ours.privateText]), android: manifest('dpl_3', 7, [ours.privateText]) }, asked: [] };
  const s = await listen(h);
  const env = { NN_OTA_KEYS_DIR: process.env.NN_OTA_KEYS_DIR };
  const project = (dir: string) => loadProject(dir, dir);
  try {
    const dir = app('doctor', { serverUrl: s.url, updates: { publicKeys: [ours.publicKey] } });
    let c = await otaUpdatesCheck(project(dir), { production: always, env });
    assert.equal(c.name, 'Updates over the air');
    assert.equal(c.status, 'ok', c.detail);
    assert.match(c.detail, new RegExp(`runs dpl_3: signed by ${ours.id} \\(seq 7\\) \\(iOS and Android\\); key ${ours.id}, private key here`));

    h.files.android = manifest('dpl_3', 7, []);
    c = await otaUpdatesCheck(project(dir), { production: always, env });
    assert.equal(c.status, 'fail');
    assert.match(c.detail, /runs dpl_3, android not signed/);
    assert.match(c.fix ?? '', /NN_OTA_SIGNING_KEY = the clipboard/);
    assert.ok(!`${c.detail}${c.fix}`.includes(ours.privateText));

    // the private key not on this machine, server unsigned: the fix says where it goes
    const elsewhere = app('doctor-elsewhere', { serverUrl: s.url, updates: { publicKeys: [theirs.publicKey] } });
    c = await otaUpdatesCheck(project(elsewhere), { production: always, env });
    assert.equal(c.status, 'fail');
    assert.match(c.fix ?? '', /is not on this machine: put it back at/);

    // unreachable: a warning
    const down = app('doctor-down', { serverUrl: `http://127.0.0.1:${await closedPort()}`, updates: { publicKeys: [ours.publicKey] } });
    assert.equal((await otaUpdatesCheck(project(down), { production: always, env })).status, 'warn');
    // a LAN server: keys only, and how to check production
    c = await otaUpdatesCheck(project(dir), { env });
    assert.equal(c.status, 'ok');
    assert.match(c.detail, /is not https: the production server is checked when serverUrl \(or NEXT_NATIVE_SERVER_URL\) is its https URL/);
    c = await otaUpdatesCheck(project(elsewhere), { env });
    assert.equal(c.status, 'warn', 'no private key here and nothing verified');
    assert.match(c.fix ?? '', /apps already in the stores trust only the old key and need a store update/);
    // no key yet
    c = await otaUpdatesCheck(project(app('doctor-nokey', { serverUrl: 'https://example.invalid' })), { env });
    assert.equal(c.status, 'warn');
    assert.match(c.detail, /no updates.publicKeys: .*the first release build generates a key, and the server needs it before store apps can update/);
    assert.match(c.fix ?? '', /npx next-native ota keygen/);
    assert.equal((await otaUpdatesCheck(project(app('doctor-noserver', {})), { env })).status, 'info');
    // a malformed NN_OTA_SIGNING_KEY: fails, without its text
    c = await otaUpdatesCheck(project(dir), { env: { ...env, NN_OTA_SIGNING_KEY: 'bm90LWEta2V5' } });
    assert.equal(c.status, 'fail');
    assert.ok(!`${c.detail}${c.fix}`.includes('bm90LWEta2V5'));
  } finally {
    s.close();
  }
});

test('doctor matches release key setup when publicKeys is explicitly empty', async () => {
  const dir = app('doctor-empty', { serverUrl: 'http://127.0.0.1', updates: { publicKeys: [] } });
  const project = loadProject(dir, dir);
  const before = fs.readdirSync(process.env.NN_OTA_KEYS_DIR!);
  assert.equal(await ensureSigningKey(project), null);
  assert.deepEqual(fs.readdirSync(process.env.NN_OTA_KEYS_DIR!), before);
  const result = await otaUpdatesCheck(project, { env: {} });
  assert.equal(result.status, 'warn');
  assert.match(result.detail, /updates\.publicKeys.*empty.*skip.*automatic key/);
  assert.doesNotMatch(result.detail, /generates a key/);
  assert.match(result.fix!, /next-native ota keygen/);
  const omitted = loadProject(app('doctor-omitted', { serverUrl: 'http://127.0.0.1' }), '');
  const disabled = await otaUpdatesCheck(omitted, { env: { NN_OTA_NO_KEYGEN: '1' } });
  assert.match(disabled.detail, /NN_OTA_NO_KEYGEN.*adopt nothing/);
  const ci = await otaUpdatesCheck(omitted, { env: { CI: 'true' } });
  assert.match(ci.detail, /CI release builds require a valid NN_OTA_SIGNING_KEY/);
  const supplied = await otaUpdatesCheck(omitted, { env: { NN_OTA_SIGNING_KEY: ours.privateText } });
  assert.match(supplied.detail, /uses valid keys from NN_OTA_SIGNING_KEY/);
  assert.ok(!supplied.detail.includes(ours.privateText));
});

test('the release build\'s keygen note names the next step (the key on the host) and that a lost key means a store update', async () => {
  const dir = app('keygen', { name: 'K', serverUrl: 'https://example.invalid' });
  const note = await ensureSigningKey(loadProject(dir, dir));
  assert.ok(note);
  const id = (JSON.parse(fs.readFileSync(path.join(dir, 'next-native.config.json'), 'utf8')) as { updates: { publicKeys: string[] } }).updates.publicKeys.length;
  assert.equal(id, 1);
  assert.equal(note.split('\n').length, 1, 'one line');
  assert.match(note, /Next step, before you ship: put it on the host as NN_OTA_SIGNING_KEY \((pbcopy|xclip -selection clipboard) < .*\.key; Vercel: Sensitive, Production only\) and redeploy, or store apps never update over the air/);
  assert.match(note, /a lost key means a store update/);
  assert.equal(await ensureSigningKey(loadProject(dir, dir)), null, 'once');
});

test('CI release builds refuse automatic key generation on both platforms without writing anything', async () => {
  const dir = app('ci-keygen', { serverUrl: 'http://127.0.0.1' });
  const file = path.join(dir, 'next-native.config.json');
  const config = fs.readFileSync(file, 'utf8');
  const keys = fs.readdirSync(process.env.NN_OTA_KEYS_DIR!);
  process.env.CI = 'true';
  try {
    for (const platform of ['ios', 'android'] as const) {
      if (platform === 'android') process.env.NN_OTA_SIGNING_KEY = 'invalid';
      await assert.rejects(checkReleaseServer(loadProject(dir, dir), platform, true),
        (e: Error) => e instanceof UserError && /CI.*npx next-native ota keygen.*commit next-native.config.json.*NN_OTA_SIGNING_KEY/.test(e.message));
      assert.equal(fs.readFileSync(file, 'utf8'), config);
      assert.deepEqual(fs.readdirSync(process.env.NN_OTA_KEYS_DIR!), keys);
    }
    process.env.NN_OTA_SIGNING_KEY = ours.privateText;
    assert.match(await ensureSigningKey(loadProject(dir, dir)) ?? '', /trusts NN_OTA_SIGNING_KEY/);
  } finally {
    delete process.env.CI;
    delete process.env.NN_OTA_SIGNING_KEY;
  }
});

test('offline release skips both signing passes, even with a CI key, and explains once per build', async (t) => {
  const dir = app('offline', {});
  const config = path.join(dir, 'next-native.config.json');
  const original = fs.readFileSync(config, 'utf8');
  const before = fs.readdirSync(process.env.NN_OTA_KEYS_DIR!);
  const lines: string[] = [];
  t.mock.method(console, 'log', (line: string) => lines.push(line));
  try {
    for (const platform of ['ios', 'android'] as const) {
      if (platform === 'android') process.env.NN_OTA_SIGNING_KEY = theirs.privateText;
      const p = loadProject(dir, dir);
      await checkReleaseServer(p, platform, false);
      assert.equal(await ensureSigningKey(p), null);
      assert.equal(fs.readFileSync(config, 'utf8'), original);
      assert.deepEqual(fs.readdirSync(process.env.NN_OTA_KEYS_DIR!), before);
    }
    assert.equal(lines.length, 2);
    for (const line of lines) assert.match(line, /^No serverUrl .*skips OTA updates\.$/);
  } finally {
    delete process.env.NN_OTA_SIGNING_KEY;
  }
});

test('with NN_OTA_SIGNING_KEY set, a release build of an app without updates.publicKeys trusts that key (no new one)', async () => {
  const dir = app('keygen-env', { name: 'E', serverUrl: 'https://example.invalid' });
  process.env.NN_OTA_SIGNING_KEY = theirs.privateText;
  try {
    const before = fs.readdirSync(process.env.NN_OTA_KEYS_DIR!).length;
    const note = await ensureSigningKey(loadProject(dir, dir));
    assert.match(note ?? '', new RegExp(`trusts NN_OTA_SIGNING_KEY's key ${theirs.id}`));
    const keys = (JSON.parse(fs.readFileSync(path.join(dir, 'next-native.config.json'), 'utf8')) as { updates: { publicKeys: string[] } }).updates.publicKeys;
    assert.deepEqual(keys, [theirs.publicKey]);
    assert.equal(fs.readdirSync(process.env.NN_OTA_KEYS_DIR!).length, before, 'no key generated');
  } finally {
    delete process.env.NN_OTA_SIGNING_KEY;
  }
});

// The commands themselves: an https production server (a self-signed one here) whose deployment is unsigned stops
// `build ios` and `build android` before next build (the app dir has no Next app: getting past the check would fail
// otherwise), with --allow-unsigned-server they go on to the next step; --debug is not checked.
test('build ios / build android (release) stop on an unsigned https production server before next build', async (t) => {
  const certDir = path.join(tmp, 'tls');
  fs.mkdirSync(certDir);
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', path.join(certDir, 'k.pem'),
      '-out', path.join(certDir, 'c.pem'), '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  } catch {
    return t.skip('no openssl');
  }
  const h: Host = { deployment: 'dpl_4', files: { ios: manifest('dpl_4', 1, []), android: manifest('dpl_4', 1, []) }, asked: [] };
  const server = https.createServer({ key: fs.readFileSync(path.join(certDir, 'k.pem')), cert: fs.readFileSync(path.join(certDir, 'c.pem')) }, handler(h));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const saved = { app: process.env.NN_APP, tls: process.env.NODE_TLS_REJECT_UNAUTHORIZED };
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // (the self-signed test server)
  const dir = app('build-cmd', { name: 'B', serverUrl: url, updates: { publicKeys: [ours.publicKey] } });
  process.env.NN_APP = dir;
  try {
    for (const argv of [['ios', '--bundle-only'], ['ios', '--archive'], ['android', '--bundle-only'], ['android', '--aab']]) {
      h.asked.length = 0;
      await assert.rejects(build(argv), (e: Error) => e instanceof UserError && /runs dpl_4, (ios|android) not signed/.test(e.message) && /--allow-unsigned-server/.test(e.message), argv.join(' '));
      assert.ok(h.asked.some((u) => u.endsWith(`/${argv[0]}.json`)), `${argv.join(' ')}: asked for the ${argv[0]} manifest`);
    }
    // --allow-unsigned-server: past the check (it then needs a Next app: a different error)
    const past = await build(['ios', '--bundle-only', '--allow-unsigned-server']).then(() => null, (e: Error) => e);
    assert.ok(past && !/not signed/.test(past.message), past?.message);
    const pastAndroid = await build(['android', '--bundle-only', '--allow-unsigned-server']).then(() => null, (e: Error) => e);
    assert.ok(pastAndroid && !/not signed/.test(pastAndroid.message), pastAndroid?.message);
    // a debug build is not checked
    h.asked.length = 0;
    await build(['ios', '--bundle-only', '--debug']).catch(() => {});
    assert.ok(!h.asked.some((u) => u.includes('/_next/static/nn/')), 'debug: no check');
    // signed: the build goes on (and says so)
    h.files.ios = manifest('dpl_4', 2, [ours.privateText]);
    const signed = await build(['ios', '--bundle-only']).then(() => null, (e: Error) => e);
    assert.ok(signed && !/not signed/.test(signed.message), signed?.message);
  } finally {
    server.close();
    if (saved.app === undefined) delete process.env.NN_APP; else process.env.NN_APP = saved.app;
    if (saved.tls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; else process.env.NODE_TLS_REJECT_UNAUTHORIZED = saved.tls;
  }
});
