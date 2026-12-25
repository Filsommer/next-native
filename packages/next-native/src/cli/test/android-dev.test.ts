// `next-native dev android` pieces that need no device: the companion's Android mode
// (TTF fonts, applicationId, android islands), the app-Kotlin discovery and NNGenerated.kt, the native watch filter,
// the dev shell's hash, and the persistent compile JVM's protocol (when a JDK and kotlinc are installed).
// Run: node --experimental-strip-types --no-warnings --test src/cli/test/android-dev.test.ts
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { buildServerRun, startBuildServer } from '../../../android/scripts/buildserver.mjs';
import { run } from '../../../android/scripts/build-direct.mjs';
import { findToolchain } from '../../../android/scripts/toolchain.mjs';
import { androidHash } from '../android/build.ts';
import { androidLaunchExtras } from '../android/dev.ts';
import { androidNativeFiles, generateAndroidRegistration } from '../android/native-inputs.ts';
import type { Compiler } from '../compiler.ts';
import { startCompanion, type Companion } from '../dev/companion.ts';
import { isAndroidNativeInput } from '../dev/native-watch.ts';
import { parseDevArgs } from '../dev/session.ts';
import { rewriteFontUrl } from '../dev/styles.ts';
import { loadProject } from '../project.ts';
process.env.NN_REMOTE_ALLOW_PRIVATE = '1'; // (review-2 #12: this test's local server stands in for a font service)

// a fake `next dev` serving one font, and a stub compiler that records what the companion asks of it
const next = http.createServer((req, res) => {
  if (req.url === '/_next/static/media/f.woff2') return res.writeHead(200, { 'content-type': 'font/woff2' }).end('WOFF2');
  if (req.url === '/s/poppins/v24/latin.woff2') return res.writeHead(200).end('wOF2remote'); // a font service's file (remote-css.ts)
  res.writeHead(404).end();
});
const conversions: string[] = [];
let islandsPlatform: string | undefined;
const compiler: Parameters<typeof startCompanion>[0]['compiler'] = {
  convertStyles: () => ({ table: {}, warnings: [] }),
  cssHrefs: () => [],
  buildIslands: async (o) => {
    islandsPlatform = o.platform;
    fs.mkdirSync(path.dirname(o.outFile), { recursive: true });
    fs.writeFileSync(o.outFile, 'globalThis.islands = 1;');
    return { ok: true, bytes: 23, ms: 1, modules: ['[project]/app/x.tsx'] };
  },
  buildModuleMap: async () => ({}),
  buildRouting: () => ({ pages: [] }),
  readServerReferences: () => ({}),
  webIslandsCss: () => '',
  watchWebIslands: () => ({ close: async () => {} }),
  woff2ToTtf: async (data: Buffer) => {
    conversions.push(data.toString());
    return Buffer.concat([Buffer.from('TTF:'), data]);
  },
} satisfies Pick<Compiler, 'woff2ToTtf'> & Parameters<typeof startCompanion>[0]['compiler'];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-android-dev-'));
fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ name: 'Test', ios: { bundleId: 'dev.test.ios' }, android: { applicationId: 'dev.test.android' } }));
let companion: Companion;

before(async () => {
  await new Promise<void>((r) => next.listen(0, '127.0.0.1', r));
  companion = await startCompanion({
    project: loadProject(dir),
    nextOrigin: `http://127.0.0.1:${(next.address() as AddressInfo).port}`,
    compiler,
    port: 0,
    islandsFile: path.join(dir, '.next-native/dev/android/islands.js'),
    platform: 'android',
  });
});

after(async () => {
  await companion.close();
  next.close();
});

test('Android asks for the first page’s styles using --route, the configured initialRoute or /', () => {
  const project = loadProject(dir);
  const env = { NN_DEV_SERVER: 'http://localhost:3000', NN_COMPANION: companion.origin };
  const route = (...flags: string[]) => {
    const [target] = parseDevArgs(['android', ...flags]).targets;
    const extras = androidLaunchExtras(project, target, env, false);
    const i = extras.indexOf('NN_INITIAL_ROUTE');
    assert.ok(i > 0, 'the cold shell needs the initial route before it can read the manifest');
    assert.equal(extras[i - 1], '-e');
    return extras[i + 1];
  };
  assert.equal(route(), '/');
  project.config.initialRoute = '/login';
  assert.equal(route(), '/login');
  assert.equal(route('--route', '/search?q=foo&sort=recent'), '/search?q=foo&sort=recent');
  assert.equal(route('--route=/'), '/');
});

test('companion (android): islands built for android, manifest names the applicationId', async () => {
  await companion.islands;
  assert.equal(islandsPlatform, 'android');
  const manifest = (await (await fetch(`${companion.origin}/__nn/manifest.json`)).json()) as { app: { bundleId: string } };
  assert.equal(manifest.app.bundleId, 'dev.test.android');
});

test('companion (android): fonts as TTF on request, converted once per file; WOFF2 otherwise', async () => {
  const ttf = await fetch(`${companion.origin}/__nn/fonts/f.woff2?format=ttf`);
  assert.equal(ttf.status, 200);
  assert.equal(ttf.headers.get('content-type'), 'font/ttf');
  assert.equal(await ttf.text(), 'TTF:WOFF2');
  assert.equal(await (await fetch(`${companion.origin}/__nn/fonts/f.woff2?format=ttf`)).text(), 'TTF:WOFF2');
  assert.deepEqual(conversions, ['WOFF2']);
  assert.equal(await (await fetch(`${companion.origin}/__nn/fonts/f.woff2`)).text(), 'WOFF2');
  assert.equal((await fetch(`${companion.origin}/__nn/fonts/missing.woff2?format=ttf`)).status, 500);
});

test('companion (android): a remote @import\'s font (fonts/r-<hash>.woff2 in the dev table) from its site, TTF by its bytes', async () => {
  const url = `http://127.0.0.1:${(next.address() as AddressInfo).port}/s/poppins/v24/latin.woff2`;
  const file = rewriteFontUrl(url);
  assert.match(file, /^fonts\/r-[0-9a-f]{16}\.woff2$/);
  const name = file.slice('fonts/'.length);
  assert.equal(await (await fetch(`${companion.origin}/__nn/fonts/${name}?format=ttf`)).text(), 'TTF:wOF2remote');
  assert.equal(await (await fetch(`${companion.origin}/__nn/fonts/${name}`)).text(), 'wOF2remote');
});

test('app Kotlin: modules, overrides beside client components, NNGenerated.kt with their hash', async () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-android-native-'));
  fs.writeFileSync(path.join(app, 'next-native.config.json'), JSON.stringify({ name: 'A', ios: { bundleId: 'a' } }));
  fs.mkdirSync(path.join(app, 'native/android/deep'), { recursive: true });
  fs.mkdirSync(path.join(app, 'app/components'), { recursive: true });
  fs.mkdirSync(path.join(app, 'node_modules/x'), { recursive: true });
  fs.writeFileSync(path.join(app, 'native/android/deep/Haptics.kt'), 'object Haptics');
  fs.writeFileSync(path.join(app, 'app/components/badge.tsx'), '"use client"');
  fs.writeFileSync(path.join(app, 'app/components/badge.android.kt'), 'object Badge');
  fs.writeFileSync(path.join(app, 'node_modules/x/y.android.kt'), 'object Ignored');
  const p = loadProject(app);
  const own = androidNativeFiles(p).filter((f) => f.startsWith(fs.realpathSync(app)) || f.startsWith(app));
  assert.deepEqual(own.map((f) => path.relative(app, f)).sort(), ['app/components/badge.android.kt', 'native/android/deep/Haptics.kt']);
  const [generated, ...files] = await generateAndroidRegistration(p);
  assert.equal(generated, path.join(p.out, 'android/generated/NNGenerated.kt'));
  assert.ok(files.length >= 2);
  const first = fs.readFileSync(generated, 'utf8');
  assert.match(first, /^package dev\.nextnative\.generated$/m);
  assert.match(first, /"native\/android\/deep\/Haptics\.kt"/);
  assert.match(first, /"app\/components\/badge\.android\.kt"/);
  const hash = /NATIVE_HASH = "([0-9a-f]{16})"/.exec(first)![1];
  const mtime = fs.statSync(generated).mtimeMs;
  await generateAndroidRegistration(p);
  assert.equal(fs.statSync(generated).mtimeMs, mtime, 'unchanged inputs do not rewrite it');
  fs.writeFileSync(path.join(app, 'native/android/deep/Haptics.kt'), 'object Haptics { const val V = 2 }');
  await generateAndroidRegistration(p);
  assert.notEqual(/NATIVE_HASH = "([0-9a-f]{16})"/.exec(fs.readFileSync(generated, 'utf8'))![1], hash, 'an edit changes the hash');
});

test('native watch (android): Kotlin, config and the framework\'s Android sources; not builds or node_modules', () => {
  for (const f of ['native/android/A.kt', 'app/x.android.kt', 'next-native.config.json', 'packages/next-native/android/runtime/jni/nn_yoga.cpp',
    'android/scripts/build-direct.mjs', 'android/runtime/js/nn_js_host.c', 'ios/Vendor/yoga/yoga/Yoga.cpp',
    'native/android/targets/widget/target.json', 'native/android/targets/widget/res/layout/w.xml']) assert.ok(isAndroidNativeInput(f), f);
  for (const f of ['app/page.tsx', 'node_modules/x/A.kt', '.next-native/android/generated/NNGenerated.kt', 'ios/Runtime/App/NNBundle.swift'])
    assert.ok(!isAndroidNativeInput(f), f);
});

test('dev shell hash: app Kotlin and the engine variant count, the embedded bundle does not', () => {
  const p = loadProject(dir);
  const bundle = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-android-bundle-'));
  fs.writeFileSync(path.join(bundle, 'manifest.json'), '{}');
  const kt = path.join(dir, 'A.kt');
  fs.writeFileSync(kt, 'object A');
  const base = { config: 'debug' as const, bundleDir: bundle, aab: false, hashBundle: false, extraKotlin: [kt], env: { NN_HERMES_VARIANT: 'debugOptimized' } };
  const h = androidHash(p, base);
  fs.writeFileSync(path.join(bundle, 'manifest.json'), '{"changed":true}');
  assert.equal(androidHash(p, base), h, 'a new release bundle keeps the dev shell');
  assert.notEqual(androidHash(p, { ...base, hashBundle: true }), h);
  assert.notEqual(androidHash(p, { ...base, env: { NN_HERMES_VARIANT: 'release' } }), h);
  fs.writeFileSync(kt, 'object A { val b = 1 }');
  assert.notEqual(androidHash(p, base), h, 'an app-Kotlin edit rebuilds');
});

const tc = findToolchain();
test('compile JVM: kotlinc and d8 in process, errors returned', { skip: !(tc.java && tc.kotlinc && tc.d8jar && tc.platform) && 'no JDK/kotlinc/build-tools' }, async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-buildserver-'));
  const server = await startBuildServer(tc, { cacheDir, run, heap: '768m', warm: false });
  try {
    assert.equal((await buildServerRun(server.address, 'ping', [])).code, 0);
    // a burst (a cold build dexes every jar of a package's Maven closure at once): none reset at connect
    const burst = await Promise.allSettled(Array.from({ length: 48 }, () => buildServerRun(server.address, 'ping', [])));
    assert.deepEqual(burst.filter((r) => r.status !== 'fulfilled' || r.value.code !== 0).map((r) => r.status === 'rejected' ? String(r.reason) : r.value.code), []);
    const src = path.join(cacheDir, 'A.kt');
    fs.writeFileSync(src, 'package t\nobject A { fun f() = 1 }\n');
    const jar = path.join(cacheDir, 'a.jar');
    const ok = await buildServerRun(server.address, 'kotlinc', [src, '-d', jar, '-no-reflect', '-jvm-target', '11', '-nowarn']);
    assert.equal(ok.code, 0, ok.output);
    assert.ok(execFileSync('unzip', ['-l', jar]).toString().includes('t/A.class'));
    const out = path.join(cacheDir, 'dex');
    fs.mkdirSync(out);
    const dex = await buildServerRun(server.address, 'd8', ['--min-api', '29', '--lib', tc.platform!, '--classpath', tc.stdlib!, '--output', out, jar]);
    assert.equal(dex.code, 0, dex.output);
    assert.ok(fs.existsSync(path.join(out, 'classes.dex')));
    fs.writeFileSync(src, 'package t\nobject A { fun f(): Int = "no" }\n');
    const bad = await buildServerRun(server.address, 'kotlinc', [src, '-d', jar, '-nowarn']);
    assert.equal(bad.code, 1);
    assert.match(bad.output, /error: /);
  } finally {
    server.stop();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test('remoteAdbServer: ADB_SERVER_SOCKET naming another machine (adb reverse lands there), not this one', async () => {
  const { remoteAdbServer } = await import('../android/adb.ts');
  assert.equal(remoteAdbServer({}), null);
  for (const v of ['tcp:localhost:5037', 'tcp:127.0.0.1:5037', 'tcp:[::1]:5037', 'tcp:LOCALHOST:5038']) assert.equal(remoteAdbServer({ ADB_SERVER_SOCKET: v }), null, v);
  assert.equal(remoteAdbServer({ ADB_SERVER_SOCKET: 'tcp:10.0.2.2:5037' }), '10.0.2.2');
  assert.equal(remoteAdbServer({ ADB_SERVER_SOCKET: 'tcp:host.lima.internal:5037' }), 'host.lima.internal');
  assert.equal(remoteAdbServer({ ADB_SERVER_SOCKET: 'tcp:[fd00::2]:5037' }), 'fd00::2');
});
