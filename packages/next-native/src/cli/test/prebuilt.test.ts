import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { pkgDir } from '../project.ts';
import { log } from '../util/log.ts';
import { cachedDir, fetchPrebuilt, lockedAndroid, LOCK_FORMAT, readLock, verifyAndroidDir, type LockedPackage } from '../prebuilt.ts';
import { macOnly } from './host.ts';

const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');
const core = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
const version: string = core.version;

function env(t: TestContext, values: NodeJS.ProcessEnv) {
  for (const [k, v] of Object.entries(values)) {
    const old = process.env[k];
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
    t.after(() => { if (old === undefined) delete process.env[k]; else process.env[k] = old; });
  }
}

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nn prebuilt-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cache = path.join(root, 'cache');
  const android = path.join(root, 'android');
  fs.mkdirSync(android);
  const files = [{ file: 'libnn.so' }, { file: 'inspector.so', flavour: 'debug' },
    { file: 'dev.jar', flavour: 'debug' }, { file: 'release.jar', flavour: 'release' }];
  const artifacts = files.map(a => ({ ...a, sha256: sha(a.file) }));
  for (const a of artifacts) fs.writeFileSync(path.join(android, a.file), a.file);
  const manifest = JSON.stringify({ format: 'prebuilt-1', nextNative: version, built: { ndk: 'n', kotlin: 'k' }, artifacts });
  fs.writeFileSync(path.join(android, 'manifest.json'), manifest);
  const releases = path.join(root, 'releases');
  const tag = 'v' + version;
  const asset = 'android-runtime-release.tgz';
  const file = path.join(releases, tag, asset);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  execFileSync('tar', ['-czf', file, '-C', root, 'android']);
  const bytes = fs.readFileSync(file);
  const pkg: LockedPackage = { asset, version, size: bytes.length, sha256: sha(bytes), manifestSha256: sha(manifest) };
  const get = (pin = pkg) => fetchPrebuilt(pin, { platform: 'android', what: 'Android runtime', cache, verify: verifyAndroidDir });
  const dir = cachedDir(pkg, cache);
  const lines: string[] = [];
  for (const key of ['step', 'info', 'warn'] as const) t.mock.method(log, key, (line: string) => lines.push(line));
  env(t, { NN_PREBUILT_BASE_URL: pathToFileURL(releases).href, NN_PREBUILT_OFFLINE: undefined, npm_config_offline: undefined,
    NN_PREBUILT_TIMEOUT_MS: undefined, NN_PREBUILT_STALL_MS: undefined, no_proxy: '*', NO_PROXY: '*' });
  return { root, cache, file, bytes, pkg, get, dir, lines, url: `/${tag}/${asset}` };
}

async function serve(t: TestContext, handler: http.RequestListener) {
  const server = http.createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

test('without a mirror curl requests the pinned asset from the public GitHub release', { skip: process.platform === 'win32' }, async t => {
  const f = fixture(t);
  const args = path.join(f.root, 'args');
  fs.writeFileSync(path.join(f.root, 'curl'), '#!/bin/sh\nprintf "%s\\n" "$@" > "$CURL_ARGS"\necho 404\nexit 22\n', { mode: 0o755 });
  env(t, { PATH: f.root + path.delimiter + process.env.PATH, CURL_ARGS: args });
  delete process.env.NN_PREBUILT_BASE_URL;
  assert.match(JSON.stringify(await f.get()), /HTTP 404/);
  assert.equal(fs.readFileSync(args, 'utf8').trim().split('\n').at(-1),
    'https://github.com/Filsommer/next-native/releases/download' + f.url);
});

test('release URL includes the version and variant, retries a 503, follows redirects and reuses a verified cache offline', async t => {
  const f = fixture(t);
  const calls: string[] = [];
  process.env.NN_PREBUILT_BASE_URL = await serve(t, (req, res) => {
    calls.push(req.url!);
    if (calls.length === 1) res.writeHead(503).end();
    else if (req.url === f.url) res.writeHead(302, { Location: '/asset' }).end();
    else res.end(f.bytes);
  });
  const first = await f.get();
  assert.ok('dir' in first && first.downloaded, JSON.stringify(first));
  assert.equal(first.dir, f.dir);
  assert.equal(path.dirname(first.dir), path.join(f.cache, version));
  assert.ok(f.lines.some(l => l.includes('retrying once')));
  assert.ok(f.lines.some(l => l.includes('verifying and unpacking')));
  process.env.NN_PREBUILT_OFFLINE = '1';
  const again = await f.get();
  assert.ok('dir' in again && !again.downloaded);
  assert.deepEqual(calls, [f.url, f.url, '/asset']);
  fs.writeFileSync(path.join(f.dir, 'android/dev.jar'), 'changed');
  assert.match(JSON.stringify(await f.get()), /does not match its sha256/);
  assert.match(JSON.stringify(await f.get()), /offline/);
  assert.deepEqual(calls, [f.url, f.url, '/asset']);
});

test('file mirror works offline, even for concurrent builds. Replacing the cached file list cannot authorize new bytes', async t => {
  const f = fixture(t);
  process.env.NN_PREBUILT_OFFLINE = '1';
  for (const r of await Promise.all([f.get(), f.get()])) assert.ok('dir' in r && r.dir === f.dir, JSON.stringify(r));
  assert.deepEqual(fs.readdirSync(path.dirname(f.dir)), [path.basename(f.dir)]);
  fs.writeFileSync(path.join(f.dir, 'android/manifest.json'), '{"artifacts":[]}');
  assert.match(JSON.stringify(await f.get()), /manifest checksum mismatch/);
  assert.ok(!fs.existsSync(f.dir));
  assert.ok('dir' in await f.get());
});

test('a directory in place of the cached manifest is evicted so the next build can recover', async t => {
  const f = fixture(t);
  assert.ok('dir' in await f.get());
  const manifest = path.join(f.dir, 'android/manifest.json');
  fs.unlinkSync(manifest);
  fs.mkdirSync(manifest);
  assert.match(JSON.stringify(await f.get()), /damaged cached runtime/);
  assert.ok(!fs.existsSync(f.dir));
  assert.ok('dir' in await f.get());
});

test('wrong checksum, truncated file, bad tar, absent host, malformed URL and unwritable cache all return source reasons', async t => {
  const f = fixture(t);
  assert.match(JSON.stringify(await f.get({ ...f.pkg, sha256: '0'.repeat(64) })), /SHA-256 mismatch/);
  fs.writeFileSync(f.file, 'x');
  assert.match(JSON.stringify(await f.get()), /size mismatch/);
  assert.match(JSON.stringify(await f.get({ ...f.pkg, sha256: sha('x'), size: 1 })), /could not unpack/);
  process.env.NN_PREBUILT_BASE_URL = 'not a URL';
  assert.match(JSON.stringify(await f.get()), /Invalid URL/);
  process.env.NN_PREBUILT_BASE_URL = 'https://placeholder.invalid/releases/download';
  assert.match(JSON.stringify(await f.get()), /host not configured/);
  assert.deepEqual(fs.readdirSync(path.dirname(f.dir)), []);
  fs.rmSync(f.cache, { recursive: true });
  fs.writeFileSync(f.cache, 'file');
  assert.ok('reason' in await f.get());
});

test('curl uses the configured proxy, honours no_proxy and does not retry a 404', async t => {
  const f = fixture(t);
  const calls: string[] = [];
  const proxy = await serve(t, (req, res) => { calls.push(req.url!); res.end(f.bytes); });
  const origin = await serve(t, (req, res) => { calls.push(req.url!); res.writeHead(404).end(); });
  env(t, { http_proxy: proxy, no_proxy: '', NO_PROXY: '', NN_PREBUILT_BASE_URL: origin });
  assert.ok('dir' in await f.get());
  fs.rmSync(f.dir, { recursive: true });
  process.env.no_proxy = '127.0.0.1';
  assert.match(JSON.stringify(await f.get()), /HTTP 404/);
  assert.deepEqual(calls, [origin + f.url, f.url]);
});

test('a stalled response or body has a bounded wait and leaves no partial runtime', { timeout: 20_000 }, async t => {
  const f = fixture(t);
  for (const body of [false, true]) {
    process.env.NN_PREBUILT_BASE_URL = await serve(t, (_, res) => { if (body) res.write(f.bytes.subarray(0, 5)); });
    process.env.NN_PREBUILT_TIMEOUT_MS = '800';
    assert.match(JSON.stringify(await f.get()), /timed out/);
    assert.deepEqual(fs.readdirSync(path.dirname(f.dir)), []);
  }
});

test('only use valid, matching core pins and the requested Android flavour. Explicit overrides skip the fetch', t => {
  const f = fixture(t);
  const file = path.join(f.root, 'prebuilt.json');
  const packages = ['debug', 'release', 'release-diagnostics'].map(flavour => ({ ...f.pkg, flavour }));
  const lock = { format: LOCK_FORMAT, nextNative: version, android: { packages } };
  for (const invalid of [{ ...lock, format: 1 }, { ...lock, nextNative: version + '-old' }, { ...lock, android: {} },
    { ...lock, android: { packages: [{ ...f.pkg, asset: '../runtime.tgz' }] } }, ...['0', '../1.0.0', '1.0.0/..'].map(v => ({ ...lock, android: { packages: [{ ...f.pkg, version: v }] } }))]) {
    fs.writeFileSync(file, JSON.stringify(invalid));
    assert.equal(readLock(f.root), null);
  }
  fs.writeFileSync(file, JSON.stringify(lock));
  const pins = readLock(f.root);
  for (const p of packages) assert.equal(lockedAndroid(p.flavour === 'debug' ? 'debug' : 'release', p.flavour.endsWith('diagnostics'), {}, pins)?.pkg.flavour, p.flavour);
  // a release without native changes keeps the files of an earlier one
  fs.writeFileSync(file, JSON.stringify({ ...lock, android: { packages: [{ ...packages[1], version: '0.9.0' }] } }));
  assert.equal(lockedAndroid('release', false, {}, readLock(f.root))?.pkg.version, '0.9.0');
  for (const override of [{ NN_PREBUILT: '0' }, { NN_PREBUILT_DIR: '/x' }, { NN_SHELL: 'stub' }]) {
    assert.equal(lockedAndroid('release', false, override, pins), null);
  }
});

test('release packer splits debug simulator and Android inspector assets, pins bytes and skips incompatible iOS builds', { skip: macOnly }, async t => {
  const { lockedRuntime, runtimeSourceKey, toolchainIdentity, chooseRuntime } = await import('../ios/runtime.ts');
  const f = fixture(t);
  env(t, { TOOLCHAINS: undefined, NN_PREBUILT: undefined });
  const xc = path.join(f.root, 'ios/NNRuntime-debug.xcframework');
  const id = 'ios-arm64-simulator';
  fs.mkdirSync(path.join(xc, id), { recursive: true });
  const info = JSON.stringify({ AvailableLibraries: [{ LibraryIdentifier: id }] });
  fs.writeFileSync(path.join(xc, 'Info.plist'), info);
  fs.writeFileSync(path.join(xc, id, 'fixture'), 'swift');
  const tc = await toolchainIdentity();
  fs.writeFileSync(path.join(f.root, 'ios/manifest.json'), JSON.stringify({ format: 1, ...tc, minIOS: '17.0', sources: runtimeSourceKey(), variants: [{
    xcframework: path.basename(xc), config: 'debug', diagnostics: true, noCamera: false, testHooks: false,
    files: { 'Info.plist': sha(info), [`${id}/fixture`]: sha('swift') }, slices: ['sim'],
  }] }));
  const out = path.join(f.root, 'packed');
  execFileSync(process.execPath, ['--experimental-strip-types', path.join(pkgDir, 'bin/prebuilt-pack.ts'),
    '--from', f.root, '--out', out, '--lock', path.join(f.root, 'prebuilt.json')]);
  const lock = readLock(f.root)!;
  const tag = path.join(out, 'v' + version);
  assert.deepEqual(fs.readdirSync(tag).sort(), ['android-runtime-debug.tgz', 'android-runtime-release.tgz', 'ios-runtime-debug-sim.tgz']);
  process.env.NN_PREBUILT_BASE_URL = pathToFileURL(out).href;
  for (const p of lock.android!.packages) {
    const r = await f.get(p);
    assert.ok('dir' in r, JSON.stringify(r));
    assert.deepEqual(fs.readFileSync(path.join(r.dir, 'android/THIRD_PARTY_NOTICES.txt')),
      fs.readFileSync(path.join(pkgDir, 'THIRD_PARTY_NOTICES.txt')));
    assert.equal(fs.existsSync(path.join(r.dir, 'android/inspector.so')), p.flavour === 'debug');
    assert.equal(fs.existsSync(path.join(r.dir, 'android/release.jar')), p.flavour === 'release');
  }
  const want = { config: 'debug' as const, platform: 'sim' as const, minIOS: '17.0', noCamera: false, diagnostics: true, testHooks: false };
  const ios = lock.ios!;
  const calls = f.lines.length;
  for (const different of [{ sources: 'other' }, { xcode: '1A1' }, { minIOS: '19.0' }]) {
    assert.ok('reason' in await lockedRuntime(want, { ...lock, ios: { ...ios, ...different } }, f.cache));
  }
  assert.ok('reason' in await lockedRuntime({ ...want, platform: 'device' }, lock, f.cache));
  assert.ok('reason' in await lockedRuntime({ ...want, noCamera: true }, lock, f.cache));
  assert.equal(f.lines.length, calls);
  const r = await lockedRuntime(want, lock, f.cache);
  assert.ok('dir' in r, JSON.stringify(r));
  assert.equal((await chooseRuntime(want, r)).kind, 'prebuilt');
});
