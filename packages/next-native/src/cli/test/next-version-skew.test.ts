// next-version-skew-guard: a store binary never adopts a deployment built with
// a Next it does not read (next.json, which the Swift and Kotlin twins run too); store builds record what their binary
// reads in next-native.config.json `storeNext`; the publish step and `build` warn on a deployment outside it; doctor
// shows the server's Next, the store builds' range and whether they match. MAIN: a binary adopted any Next, nothing
// recorded, nothing said.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { binaryNext, NEXT_VERIFIED, nextMinor, readsNext } from '../../compiler/next-version.ts';
import { storeNextCheck } from '../commands/doctor.ts';
import { recordStoreNext, storeNextOf, storeSkewWarning, withStoreNext } from '../store-next.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-skew-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const vectors = JSON.parse(fs.readFileSync(new URL('../../compiler/test-fixtures/ota/next.json', import.meta.url), 'utf8')) as
  { cases: { supported: string[] | null; version: string | null; reads: boolean; why: string }[] };
const minors = NEXT_VERIFIED.map((v) => nextMinor(v)!);

function app(name: string, configText: string): string {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'next-native.config.json'), configText);
  return dir;
}
const config = (dir: string) => fs.readFileSync(path.join(dir, 'next-native.config.json'), 'utf8');

test('readsNext: the vectors the twins run (next.json)', () => {
  for (const c of vectors.cases) assert.equal(readsNext(c.supported, c.version), c.reads, `${c.version} with ${c.supported}: ${c.why}`);
});

test('binaryNext: the supported minors, plus the binary\'s own Next when outside them', () => {
  assert.deepEqual(binaryNext('16.5.0'), minors);
  assert.deepEqual(binaryNext(null), minors);
  assert.deepEqual(binaryNext(`${minors[0]}.99`), minors, 'a patch inside');
  assert.deepEqual(binaryNext('16.9.1'), [...minors, '16.9'], '--allow-unsupported-next on a later minor: its patches too');
  assert.deepEqual(binaryNext('16.9.0-canary.4'), [...minors, '16.9.0-canary.4'], 'a prerelease: only that build');
  assert.deepEqual(binaryNext('15.5.9'), [...minors, '15.5'], 'the corpus apps below the window');
  for (const own of ['16.9.1', '16.9.0-canary.4', '15.5.9']) assert.ok(readsNext(binaryNext(own), own), `a binary reads its own deployment (${own})`);
});

test('withStoreNext: one member of next-native.config.json changes, the rest as written', () => {
  const text = '{\n  "name": "Shop",\n  "updates": { "publicKeys": ["k"] }\n}\n';
  const once = withStoreNext(text, 'ios', ['16.4', '16.5']);
  assert.equal(once, '{\n  "name": "Shop",\n  "updates": { "publicKeys": ["k"] },\n  "storeNext": { "ios": ["16.4", "16.5"] }\n}\n');
  const twice = withStoreNext(once, 'android', ['16.5', '16.6']);
  assert.equal(twice, '{\n  "name": "Shop",\n  "updates": { "publicKeys": ["k"] },\n  "storeNext": { "ios": ["16.4", "16.5"], "android": ["16.5", "16.6"] }\n}\n');
  assert.deepEqual(JSON.parse(withStoreNext(twice, 'ios', ['16.5', '16.6'])).storeNext, { ios: ['16.5', '16.6'], android: ['16.5', '16.6'] });
  assert.deepEqual(JSON.parse(withStoreNext('{}', 'ios', ['16.5'])), { storeNext: { ios: ['16.5'] } });
});

test('a store build records what its binary reads (the bundle\'s nextSupported); unchanged: nothing written', () => {
  const dir = app('record', '{\n  "name": "Shop"\n}\n');
  const bundle = path.join(dir, 'bundle');
  fs.mkdirSync(bundle);
  fs.writeFileSync(path.join(bundle, 'manifest.json'), JSON.stringify({ v: 2, next: '16.5.0', nextSupported: ['16.4', '16.5'] }));
  assert.match(recordStoreNext(dir, 'ios', bundle)!, /iOS store build reads Next 16\.4 and 16\.5: recorded in next-native\.config\.json storeNext \(commit it/);
  assert.deepEqual(storeNextOf(dir), { ios: ['16.4', '16.5'] });
  const before = config(dir);
  assert.equal(recordStoreNext(dir, 'ios', bundle), null, 'the same range: no change');
  assert.equal(config(dir), before);
  fs.writeFileSync(path.join(bundle, 'manifest.json'), JSON.stringify({ v: 2, next: '16.5.0' }));
  assert.equal(recordStoreNext(dir, 'android', bundle), null, 'a bundle without nextSupported (dev): nothing recorded');
  assert.deepEqual(storeNextOf(dir), { ios: ['16.4', '16.5'] });
});

test('the deploy warning: a Next the store build does not read, one sentence with the fix; patches and no record: silent', () => {
  const none = app('warn-none', '{}');
  assert.equal(storeSkewWarning(none, '16.6.0'), null, 'no store build recorded: nothing known, nothing said');
  const dir = app('warn', JSON.stringify({ storeNext: { ios: ['16.4', '16.5'], android: ['16.5', '16.6'] } }));
  assert.equal(storeSkewWarning(dir, '16.5.7'), null, 'a patch of a minor both read');
  assert.equal(storeSkewWarning(dir, null), null, 'the deployment\'s Next not known');
  assert.equal(storeSkewWarning(dir, '16.6.0'),
    'this deployment is Next 16.6.0, the iOS store build reads Next 16.4 and 16.5 (next-native.config.json storeNext): ship a store build first, or older installs will see the update prompt');
  assert.equal(storeSkewWarning(dir, '16.6.0', 'android'), null, 'Android\'s store build reads 16.6');
  assert.match(storeSkewWarning(dir, '16.7.1')!, /the iOS store build reads Next 16\.4 and 16\.5, the Android store build reads Next 16\.5 and 16\.6/);
  assert.match(storeSkewWarning(dir, '16.6.0-canary.2', 'android')!, /Next 16\.6\.0-canary\.2/, 'a prerelease is outside');
});

/** A host whose latest check names `dpl_1` and whose manifests say `next` (null: 404). */
async function host(next: () => string | null): Promise<{ url: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    if (/^\/_next\/static\/nn\/dpl_1\/(ios|android)\.json$/.test(req.url!)) {
      const n = next();
      return void (n === null ? res.writeHead(404).end() : res.writeHead(200).end(JSON.stringify({ v: 2, seq: 1, deployment: 'dpl_1', mode: 'release', next: n })));
    }
    if (req.headers.rsc === '1') return void res.writeHead(200, { 'content-type': 'text/x-component', 'x-nextjs-deployment-id': 'dpl_1' }).end('0:{"b":"x","f":[]}\n');
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

test('doctor "Next vs store build": the server\'s Next, the store builds\' range, whether they match', async () => {
  let next: string | null = '16.6.0';
  const s = await host(() => next);
  const always = () => true;
  const project = (dir: string) => ({ dir, config: { serverUrl: s.url, initialRoute: '/' } }) as never;
  try {
    const dir = app('doctor', JSON.stringify({ serverUrl: s.url, storeNext: { ios: ['16.4', '16.5'], android: ['16.4', '16.5'] } }));
    let c = await storeNextCheck(project(dir), { production: always });
    assert.equal(c.status, 'warn');
    assert.match(c.detail, /runs Next 16\.6\.0; iOS store build reads Next 16\.4 and 16\.5, Android store build reads Next 16\.4 and 16\.5: installed iOS and Android apps do not adopt it/);
    assert.match(c.fix!, /Ship a store build made with this next-native/);
    next = '16.5.3';
    c = await storeNextCheck(project(dir), { production: always });
    assert.equal(c.status, 'ok');
    assert.match(c.detail, /runs Next 16\.5\.3; .*: they match/);
    const unrecorded = app('doctor-none', JSON.stringify({ serverUrl: s.url }));
    c = await storeNextCheck(project(unrecorded), { production: always });
    assert.equal(c.status, 'info');
    assert.match(c.detail, /runs Next 16\.5\.3; no store build recorded \(build ios --archive \/ build android --aab record/);
    next = null;
    c = await storeNextCheck(project(dir), { production: always });
    assert.equal(c.status, 'warn');
    assert.match(c.detail, /the Next of .* deployment is not known \(dpl_1 publishes no manifest\)/);
    c = await storeNextCheck(project(dir));
    assert.equal(c.status, 'info', 'http: not the production server');
    assert.match(c.detail, /is not https: the production server is not asked/);
  } finally {
    s.close();
  }
});
