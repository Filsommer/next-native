// security-review: host-verifiable hardening of the CLI.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { releaseProblem } from '../../../android/scripts/build-direct.mjs';
import { atsWarning } from '../ios/shell-build.ts';
import { localNetworking } from '../ios/native-inputs.ts';
import { fillPlist } from '../ios/xcodebuild.ts';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { macOnly } from './host.ts';

test('iOS release builds warn about a plain-HTTP serverUrl (ATS refuses domains; IPs / .local load unencrypted)', () => {
  assert.equal(atsWarning('https://shop.example.com', 'release'), null);
  assert.equal(atsWarning('http://192.168.1.5:3000', 'debug'), null, 'dev builds reach the Mac over the LAN');
  assert.equal(atsWarning(null, 'release'), null);
  assert.match(atsWarning('http://shop.example.com', 'release')!, /cannot reach it \(App Transport Security refuses plain HTTP to shop\.example\.com/);
  for (const url of ['http://192.168.1.5:3000', 'http://[fd00::1]:3000', 'http://macbook.local:3000', 'http://devbox:3000']) {
    assert.match(atsWarning(url, 'release')!, /unencrypted/, url);
  }
});

test('Android release builds refuse the Hermes debugger variant unless debuggable (any app could reach CDP on loopback)', () => {
  assert.match(releaseProblem('release', { NN_HERMES_VARIANT: 'debugOptimized' })!, /any app on the phone could open its JS debugger/);
  assert.equal(releaseProblem('release', { NN_HERMES_VARIANT: 'debugOptimized', NN_DEBUGGABLE: '1' }), null);
  assert.equal(releaseProblem('debug', { NN_HERMES_VARIANT: 'debugOptimized' }), null);
  assert.equal(releaseProblem('release', {}), null);
});

test('F9: NSAllowsLocalNetworking only in dev / test-hook builds and for a plain-HTTP serverUrl; false for an https release app', { skip: macOnly }, () => {
  const hooks = process.env.NN_TEST_HOOKS;
  delete process.env.NN_TEST_HOOKS;
  try {
    assert.equal(localNetworking('https://shop.example.com', 'debug'), true, 'a phone reaches next dev over the LAN');
    assert.equal(localNetworking('https://shop.example.com', 'release'), false);
    assert.equal(localNetworking(null, 'release'), false);
    assert.equal(localNetworking('http://localhost:3030', 'release'), true, 'next-native preview');
    process.env.NN_TEST_HOOKS = '1';
    assert.equal(localNetworking('https://shop.example.com', 'release'), true, 'test-hook builds take -NNServerUrl');
  } finally {
    if (hooks === undefined) delete process.env.NN_TEST_HOOKS; else process.env.NN_TEST_HOOKS = hooks;
  }
  // the template takes it as a value (iOS allows local plain HTTP when the key is absent: only false refuses it)
  const template = fs.readFileSync(new URL('../../../ios/Templates/Info.plist.in', import.meta.url), 'utf8')
    .replace('__LAUNCH_SCREEN__', '').replace('__ORIENTATIONS__', '').replace('__PERMISSIONS__', '');
  const file = path.join(os.tmpdir(), `nn-plist-ats-${process.pid}.plist`);
  try {
    for (const v of ['true', 'false']) {
      fs.writeFileSync(file, fillPlist(template, { EXEC: 'App', BUNDLE_ID: 'dev.x', APP_NAME: 'App', PLATFORM: 'iPhoneOS', MIN_IOS: '17.0', NATIVE_HASH: 'h', LOCAL_NETWORKING: v }));
      assert.equal(execFileSync('plutil', ['-extract', 'NSAppTransportSecurity.NSAllowsLocalNetworking', 'raw', '-o', '-', file], { encoding: 'utf8' }).trim(), v);
    }
  } finally { fs.rmSync(file, { force: true }); }
});

// The fast check: the source's shape. The behaviour (a release build's real log, secret markers through every console
// level of a native and a web island) is scripts/release-logging-check.sh (merge-checks ios-release-logs; Android by hand).
test('F4 / F5: release builds keep the islands\' console and sign-in codes out of the system log', () => {
  const src = (f: string) => fs.readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8');
  // iOS: public text only in DEBUG / NN_TEST_HOOKS builds, <private> in release
  const engine = src('ios/Runtime/JS/NNJSEngine.swift');
  const release = engine.split('#if DEBUG || NN_TEST_HOOKS\n        switch level')[1]?.split('#else')[1]?.split('#endif')[0] ?? '';
  assert.match(release, /logger\.notice\("\\\(message, privacy: \.private\)"\)/);
  assert.doesNotMatch(release, /\.public/);
  // Android: log / info / debug only when debuggable or log.tag.next-native-js is set (adb only)
  const islands = src('android/runtime/kotlin/dev/nextnative/js/NNIslands.kt');
  assert.match(islands, /else -> if \(verbose\) Log\.println/);
  assert.match(islands, /FLAG_DEBUGGABLE != 0 \|\| Log\.isLoggable\(TAG, Log\.DEBUG\)/);
  // web islands' console (NNWebIslandView "log" message): warn / error always, log / info / debug behind the same check
  // (skeptic of security-release-hygiene: Android logged them at INFO in release; iOS logs only under #if DEBUG)
  const webLog = src('android/runtime/kotlin/dev/nextnative/web/NNWebIslandView.kt').split('"log" -> {')[1]?.split('\n            }')[0] ?? '';
  assert.match(webLog, /if \(level >= 2\) Log\.w\("next-native", message\) else if \(NNIslands\.verbose\) Log\.i\(/);
  assert.match(islands, /\n    internal val verbose get\(\) =/);
  const iosWebLog = src('ios/Runtime/WebIslands/NNWebIslandView.swift').split('case "log":')[1]?.split('case "error":')[0] ?? '';
  assert.match(iosWebLog, /#if DEBUG\n\s*NSLog\("%@", message\)\n\s*#endif/);
  // a web island's error without a dev client (reportError): <private> in release, never NSLog (antigravity-security M17)
  const iosWebError = src('ios/Runtime/WebIslands/NNWebIslandView.swift').split('private func reportError(')[1]?.split('\n    }\n')[0] ?? '';
  assert.doesNotMatch(iosWebError, /NSLog/);
  assert.match(iosWebError, /#else\n\s*Self\.logger\.error\("next-native: web island \\\(line, privacy: \.private\)"\)\n\s*#endif/);
  // the auth sheets log paths, never a URL's query (the one-time code)
  assert.doesNotMatch(src('ios/Runtime/Navigation/NNAuthSheet.swift'), /NSLog\(.*url\.absoluteString/);
  assert.doesNotMatch(src('android/runtime/kotlin/dev/nextnative/app/NNAuthSheet.kt'), /Log\.w\(.*\$url\b/);
});

// release-hardening (security-review-1201 MEDIUM "iOS release shell can be built with plain-HTTP serverUrl"): the store
// artifacts (`build ios --archive`, `build android --aab`) stop before any build when the app would talk plain HTTP;
// plain HTTP stays for dev builds, `next-native preview` and a release build installed by hand (a warning).
async function storeBuild(config: Record<string, unknown>, argv: string[], env: Record<string, string> = {}): Promise<string> {
  const { build } = await import('../commands/build.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-store-http-'));
  const cwd = process.cwd(), saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ name: 'App', ios: { bundleId: 'dev.x' }, ...config }));
  process.chdir(dir);
  Object.assign(process.env, env);
  try {
    await build(argv);
    return 'built';
  } catch (e) {
    return (e as Error).message;
  } finally {
    process.chdir(cwd);
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('store artifacts refuse a plain-HTTP serverUrl and cleartext exceptions before building', async () => {
  for (const url of ['http://192.168.1.5:3000', 'http://macbook.local:3000', 'http://shop.example.com']) {
    assert.match(await storeBuild({ serverUrl: url }, ['ios', '--archive']), /App Store build needs an https serverUrl/, url);
    assert.match(await storeBuild({ serverUrl: url }, ['android', '--aab']), /Play build needs an https serverUrl/, url);
  }
  // the environment's override (NEXT_NATIVE_SERVER_URL: device benches) counts too
  assert.match(await storeBuild({ serverUrl: 'https://shop.example.com' }, ['ios', '--archive'], { NEXT_NATIVE_SERVER_URL: 'http://10.0.0.2:3000' }), /https serverUrl/);
  // Android's cleartext exceptions never reach a store bundle, even beside an https server
  assert.match(await storeBuild({ serverUrl: 'https://shop.example.com', android: { cleartextHosts: ['10.0.0.2'] } }, ['android', '--aab']),
    /android\.cleartextHosts.*never in a Play build/);
  // test-hook builds take a server URL from launch arguments and allow local plain HTTP: never an archive
  assert.match(await storeBuild({ serverUrl: 'https://shop.example.com' }, ['ios', '--archive'], { NN_TEST_HOOKS: '1' }), /NN_TEST_HOOKS/);
  // antigravity-security M1: what a test / bench / debuggable build compiles in never reaches a store artifact, on either
  // platform (Android: NNTestScript runs JS from any app's launch extra, debuggable lets run-as read the app's files,
  // debugOptimized opens Hermes's CDP; both: the bench / trace probes)
  const https = { serverUrl: 'https://shop.example.com' };
  for (const store of [['ios', '--archive'], ['android', '--aab']]) {
    for (const [env, re] of [[{ NN_TEST_HOOKS: '1' }, /NN_TEST_HOOKS/], [{ NN_DIAGNOSTICS: '1' }, /NN_DIAGNOSTICS/]] as const) {
      assert.match(await storeBuild(https, store, env), re, `${store[0]} ${JSON.stringify(env)}`);
    }
    assert.match(await storeBuild({ ...https, bench: { screens: {} } }, store), /"bench"/, `${store[0]} bench`);
  }
  assert.match(await storeBuild(https, ['android', '--aab'], { NN_DEBUGGABLE: '1' }), /NN_DEBUGGABLE/);
  assert.match(await storeBuild(https, ['android', '--aab'], { NN_HERMES_VARIANT: 'debugOptimized', NN_DEBUGGABLE: '1' }), /debugOptimized|NN_DEBUGGABLE/);
  assert.match(await storeBuild(https, ['android', '--aab'], { NN_HERMES_VARIANT: 'debugOptimized' }), /debugOptimized/);
  // an https app passes the check (and fails later here: no Next app in the folder)
  assert.doesNotMatch(await storeBuild({ serverUrl: 'https://shop.example.com' }, ['ios', '--archive']), /https serverUrl|NN_TEST_HOOKS/);
  assert.doesNotMatch(await storeBuild({ serverUrl: null }, ['android', '--aab']), /https serverUrl|cleartext|NN_|bench/);
  assert.doesNotMatch(await storeBuild(https, ['ios', '--archive'], { NN_DEBUGGABLE: '1', NN_HERMES_VARIANT: 'debugOptimized' }), /NN_DEBUGGABLE|debugOptimized/, 'Android-only variables do not stop an iOS archive');
});

test('an https Play build has no network security config: Android\'s default (no cleartext, minSdk 29) applies', async () => {
  const { cleartextHosts } = await import('../../../android/scripts/build-direct.mjs');
  assert.deepEqual(cleartextHosts({ config: 'release', cleartextHosts: [] }), []);
  assert.ok(cleartextHosts({ config: 'debug', cleartextHosts: [] }).includes('localhost'), 'debug builds reach the dev servers');
});
