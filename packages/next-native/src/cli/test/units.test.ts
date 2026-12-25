import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { agentSkillCheck, xcodeCheck } from '../commands/doctor.ts';
import { formatTree } from '../dev/agent-client.ts';
import { islandsConfigNote, isNativeInput } from '../dev/native-watch.ts';
import { DevStyles, publicFonts, rewriteFontUrl } from '../dev/styles.ts';
import { LogBuffer, plainText } from '../dev/logs.ts';
import { DeviceHub } from '../dev/hub.ts';
import type { WebSocketConnection } from '../dev/ws.ts';
import { pickRuntime } from '../ios/simctl.ts';
import { signingFix } from '../ios/signing.ts';
import { fillPlist } from '../ios/xcodebuild.ts';
import { pbxproj } from '../ios/xcodeproj.ts';
import { DIAGNOSTICS_SOURCE, diagnosticsSources, keepsDiagnostics } from '../../../android/scripts/build-direct.mjs';
import { loadProject } from '../project.ts';
import { allowBare } from '../util/args.ts';
import { log } from '../util/log.ts';
import { pruneCache } from '../util/cache.ts';
import { hashInputs, listFiles } from '../util/hash.ts';
import { macOnly } from './host.ts';

test('hashInputs: content and relative paths matter, absolute location does not', () => {
  const mk = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-hash-'));
    fs.mkdirSync(path.join(dir, 'Runtime/.git'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Runtime/A.swift'), 'struct A {}');
    fs.writeFileSync(path.join(dir, 'Runtime/.git/x'), 'ignored');
    return dir;
  };
  const [a, b] = [mk(), mk()];
  const hash = (dir: string, extra: string[] = []) => hashInputs(listFiles(path.join(dir, 'Runtime')), dir, extra);
  assert.equal(listFiles(path.join(a, 'Runtime')).length, 1, 'dot-dirs are skipped');
  assert.equal(hash(a), hash(b));
  assert.notEqual(hash(a), hash(a, ['release']));
  fs.writeFileSync(path.join(b, 'Runtime/A.swift'), 'struct A { var x = 1 }');
  assert.notEqual(hash(a), hash(b));
});

test('pruneCache: least recently used entries go until the cache fits, never one used today, once a day', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-cache-'));
  const now = Date.now();
  const entry = (name: string, kb: number, daysAgo: number) => {
    const f = path.join(dir, name.endsWith('.d') ? `${name}/classes.dex` : name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, Buffer.alloc(kb * 1000));
    const t = new Date(now - daysAgo * 86_400_000);
    fs.utimesSync(f, t, t);
    fs.utimesSync(path.join(dir, name), t, t);
  };
  entry('bin-old', 400, 9);
  entry('r8-mid.dex.d', 400, 5); // a directory: its newest file or itself is its last use
  entry('bin-new', 400, 2);
  entry('kt-today.jar', 400, 0);
  assert.deepEqual(pruneCache(dir, 900_000, now), ['bin-old', 'r8-mid.dex.d']);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['.pruned', 'bin-new', 'kt-today.jar']);
  assert.deepEqual(pruneCache(dir, 0, now), [], 'at most once a day');
  fs.rmSync(path.join(dir, '.pruned'));
  assert.deepEqual(pruneCache(dir, 0, now), ['bin-new'], 'never an entry used within the last day');
  entry('bin-old', 400, 9);
  const env = process.env.NN_CACHE_MAX_MB;
  for (const bad of ['1G', '-1', ' ']) {
    fs.rmSync(path.join(dir, '.pruned'));
    process.env.NN_CACHE_MAX_MB = bad;
    assert.deepEqual(pruneCache(dir, undefined, now), [], `NN_CACHE_MAX_MB=${JSON.stringify(bad)}: the default cap, not an empty cache`);
  }
  if (env === undefined) delete process.env.NN_CACHE_MAX_MB;
  else process.env.NN_CACHE_MAX_MB = env;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('isNativeInput: Swift, config and native build inputs only', () => {
  assert.ok(isNativeInput('app/components/platform-badge.ios.swift'));
  assert.ok(isNativeInput('packages/next-native/ios/Runtime/DOM/NNBox.swift'));
  assert.ok(isNativeInput('packages/next-native/ios/Templates/Info.plist.in'));
  assert.ok(isNativeInput('next-native.config.json'));
  assert.ok(!isNativeInput('app/page.tsx'));
  assert.ok(!isNativeInput('node_modules/x/ios/Foo.swift'));
  assert.ok(!isNativeInput('.next-native/ios/generated/NNGenerated.swift'));
});

test('rewriteFontUrl maps Next media URLs to the bundle fonts dir', () => {
  assert.equal(rewriteFontUrl('/_next/static/media/geist.p.woff2'), 'fonts/geist.p.woff2');
  assert.equal(rewriteFontUrl('../media/geist.woff2?v=1'), 'fonts/geist.woff2');
  assert.equal(rewriteFontUrl('/next.svg'), '/next.svg');
  // a public/ font (racketshop-trial: url("/fonts/ApexSansBook.ttf") stopped the dev bundle on a 404): served from next dev
  assert.equal(rewriteFontUrl('/fonts/ApexSansBook.ttf'), 'fonts/ApexSansBook.ttf');
  assert.equal(publicFonts.get('ApexSansBook.ttf'), '/fonts/ApexSansBook.ttf');
  assert.equal(rewriteFontUrl('/assets/type/Brand%20Sans.woff2?v=2'), 'fonts/Brand Sans.woff2');
  assert.equal(publicFonts.get('Brand Sans.woff2'), '/assets/type/Brand%20Sans.woff2');
  assert.equal(rewriteFontUrl('/img/hero.png'), '/img/hero.png');
});

test('allowBare lets --device appear without a value', () => {
  assert.deepEqual(allowBare(['ios', '--device'], '--device'), ['ios', '--device', '']);
  assert.deepEqual(allowBare(['ios', '--device', '--release'], '--device'), ['ios', '--device', '', '--release']);
  assert.deepEqual(allowBare(['ios', '--device', 'iPhone dev'], '--device'), ['ios', '--device', 'iPhone dev']);
});

test('formatTree prints an indented outline from the flat node table', () => {
  const out = formatTree([
    { id: 1, tag: 'main', frame: [0, 0, 402, 874], children: [2, 3, 4] },
    { id: 2, tag: 'h1', text: 'To get started, edit page.tsx', frame: [24, 100.4, 354, 40] },
    { id: 3, tag: 'button', text: 'Open camera', events: ['press'], island: '[project]/app/components/camera-card.tsx', frame: [24, 640, 354, 48] },
    { id: 4, tag: 'header', frame: [0, 0, 402, 49], native: { '--native-presentation': 'sheet', material: 'glass (auto: backdrop-blur + translucent background)' } },
  ], '/');
  assert.equal(out, [
    'route /',
    '@1 main [0,0 402×874]',
    '  @2 h1 "To get started, edit page.tsx" [24,100 354×40]',
    '  @3 button "Open camera" [24,640 354×48] (press) ⟨client component [project]/app/components/camera-card.tsx⟩',
    '  @4 header [0,0 402×49] {--native-presentation: sheet; material: glass (auto: backdrop-blur + translucent background)}',
  ].join('\n'));
});

test('device Info.plist values are XML-escaped like build-direct.sh does', { skip: macOnly }, () => {
  const template = fs.readFileSync(new URL('../../../ios/Templates/Info.plist.in', import.meta.url), 'utf8')
    .replace('__LAUNCH_SCREEN__', '<key>UILaunchScreen</key><dict/>').replace('__ORIENTATIONS__', '<string>UIInterfaceOrientationPortrait</string>').replace('__PERMISSIONS__', ''); // as xcodebuild.ts fills it
  const plist = fillPlist(template, { EXEC: 'App', BUNDLE_ID: 'dev.x', APP_NAME: 'Tom & Jerry <3>', PLATFORM: 'iPhoneOS', MIN_IOS: '17.0', NATIVE_HASH: 'h', LOCAL_NETWORKING: 'true' });
  assert.match(plist, /<string>Tom &amp; Jerry &lt;3&gt;<\/string>/);
  const file = path.join(os.tmpdir(), `nn-plist-${process.pid}.plist`);
  fs.writeFileSync(file, plist);
  try { execFileSync('plutil', ['-lint', file]); } finally { fs.rmSync(file, { force: true }); }
});

test('Info.plist: iOS 27.1\'s vertical bar adopted; every orientation on iPad, the manifest\'s on iPhone', { skip: macOnly }, () => {
  // The app lays out beside the iPhone Duo's vertical bar: no UISupportsVerticalBar =
  // false (toolchain-27-fix's stopgap). iPadOS multitasking (Split View, Slide Over, Stage Manager) needs all four.
  const template = fs.readFileSync(new URL('../../../ios/Templates/Info.plist.in', import.meta.url), 'utf8')
    .replace('__LAUNCH_SCREEN__', '<key>UILaunchScreen</key><dict/>').replace('__ORIENTATIONS__', '<string>UIInterfaceOrientationPortrait</string>').replace('__PERMISSIONS__', '');
  const plist = fillPlist(template, { EXEC: 'App', BUNDLE_ID: 'dev.x', APP_NAME: 'App', PLATFORM: 'iPhoneOS', MIN_IOS: '17.0', NATIVE_HASH: 'h', LOCAL_NETWORKING: 'true' });
  const file = path.join(os.tmpdir(), `nn-plist-vbar-${process.pid}.plist`);
  fs.writeFileSync(file, plist);
  const read = (key: string) => {
    try { return execFileSync('plutil', ['-extract', key, 'json', '-o', '-', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; }
  };
  try {
    assert.equal(read('UISupportsVerticalBar'), null);
    assert.equal(read('UIRequiresFullScreen'), null);
    assert.deepEqual(JSON.parse(read('UISupportedInterfaceOrientations') ?? 'null'), ['UIInterfaceOrientationPortrait']);
    assert.deepEqual(JSON.parse(read('UISupportedInterfaceOrientations~ipad') ?? 'null'), ['UIInterfaceOrientationPortrait',
      'UIInterfaceOrientationPortraitUpsideDown', 'UIInterfaceOrientationLandscapeLeft', 'UIInterfaceOrientationLandscapeRight']);
  } finally { fs.rmSync(file, { force: true }); }
});

test('logs: device text loses terminal escapes; the since cursor pages forward without gaps', () => {
  assert.equal(plainText('a\x1b]0;pwned\x07b\x1b]52;c;ZXZpbA==\x1b\\c\x1b[31md\x1b[0m\x9b2Je\x07\tf\ng'), 'abcde\tf\ng');
  const logs = new LogBuffer();
  for (let i = 1; i <= 600; i++) logs.push({ source: 'next', level: 'info', msg: `line ${i}` });
  assert.deepEqual(logs.since(0, 3).map((e) => e.seq), [598, 599, 600], 'no cursor: the newest lines');
  assert.deepEqual(logs.since(100, 3).map((e) => e.seq), [101, 102, 103], 'a cursor: the next lines after it');
});

test('pbxproj references runtime, Yoga, extra sources and the nn folder', () => {
  const text = pbxproj({
    name: 'NextNative', bundleId: 'dev.nextnative.demo', teamId: 'FGHIJ67890', minIOS: '17.0',
    runtimeDir: '/p/ios/Runtime', yogaRoot: '/p/ios/Vendor/yoga', extraSwift: ['/p/.next-native/ios/generated/NNGenerated.swift'],
    bundleDir: '/p/.next-native/ios/xcode/nn', infoPlist: '/p/.next-native/ios/xcode/Info.plist',
  });
  for (const needle of ['objectVersion = 77', 'path = "/p/ios/Runtime"', 'path = "/p/ios/Vendor/yoga/yoga"', 'name = "NNGenerated.swift"',
    'lastKnownFileType = folder; name = nn;', 'DEVELOPMENT_TEAM = FGHIJ67890;', 'PRODUCT_BUNDLE_IDENTIFIER = dev.nextnative.demo;']) {
    assert.ok(text.includes(needle), needle);
  }
  const ids = [...text.matchAll(/\b(NN[0-9A-F]{22})\b/g)].map((m) => m[1]);
  assert.ok(ids.every((id) => text.includes(`${id} `)), 'every referenced object id is defined');
  assert.ok(text.includes('OTHER_LDFLAGS = ("-lc++", "-force_load", "$(NN_RUNTIME_DIR_$(DEPLOYMENT_LOCATION))/NNRuntime.framework/NNRuntime");'), 'no identity section without a file');
  const release = text.slice(text.indexOf('VALIDATE_PRODUCT') - 400, text.indexOf('VALIDATE_PRODUCT'));
  assert.ok(release.includes('LD_EXPORT_SYMBOLS = NO;'), 'release builds have no exports trie');
  assert.equal(text.match(/LD_EXPORT_SYMBOLS/g)?.length, 1, 'debug builds keep their exports');
});

test('pbxproj links the app identity into the executable (a unique LC_UUID per app)', () => {
  const text = pbxproj({
    name: 'Shop', bundleId: 'dev.x.shop', teamId: null, minIOS: '17.0', runtimeDir: '/p/ios/Runtime', yogaRoot: '/p/yoga',
    extraSwift: [], bundleDir: null, infoPlist: '/p/Info.plist', appIdentity: '/p/xcode/app-identity-dev.x.shop',
  });
  assert.ok(text.includes('OTHER_LDFLAGS = ("-lc++", "-force_load", "$(NN_RUNTIME_DIR_$(DEPLOYMENT_LOCATION))/NNRuntime.framework/NNRuntime", "-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__nn_app", '
    + '"-Xlinker", "/p/xcode/app-identity-dev.x.shop");'), text.match(/OTHER_LDFLAGS[^;]*;/)?.[0]);
});

test('plain release builds strip the bench / trace probes (release-diagnostics-size); NN_DIAGNOSTICS / test builds keep them', () => {
  const spec = { name: 'Shop', bundleId: 'dev.x.shop', teamId: null, minIOS: '17.0', runtimeDir: '/p/ios/Runtime', yogaRoot: '/p/yoga',
    extraSwift: [], bundleDir: null, infoPlist: '/p/Info.plist' };
  const strip = 'SWIFT_ACTIVE_COMPILATION_CONDITIONS = "NN_STRIP_DIAGNOSTICS $(inherited)";';
  assert.equal(pbxproj(spec).split(strip).length, 2, 'the Release configuration only');
  assert.ok(!pbxproj({ ...spec, diagnostics: true }).includes('NN_STRIP_DIAGNOSTICS'));
  const sh = fs.readFileSync(new URL('../../../ios/scripts/build-direct.sh', import.meta.url), 'utf8');
  assert.match(sh, /"\$CONFIG" = release \] && \[ "\$\{NN_DIAGNOSTICS:-\}" != 1 \] && \[ "\$\{NN_TEST_HOOKS:-\}" != 1 \]; then OPT\+=\(-DNN_STRIP_DIAGNOSTICS\)/);
  // Android: a copy of app/NNDiagnostics.kt with ON = false replaces it in plain release builds only
  assert.equal(keepsDiagnostics('debug', {}), true);
  assert.equal(keepsDiagnostics('release', {}), false);
  for (const k of ['NN_DIAGNOSTICS', 'NN_TEST_HOOKS', 'NN_DEBUGGABLE']) assert.equal(keepsDiagnostics('release', { [k]: '1' }), true, k);
  assert.match(fs.readFileSync(DIAGNOSTICS_SOURCE, 'utf8'), /const val ON = true/);
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-diag-'));
  try {
    const files = ['/p/A.kt', DIAGNOSTICS_SOURCE];
    assert.deepEqual(diagnosticsSources(files, 'release', { NN_DIAGNOSTICS: '1' }, cache), files);
    const off = diagnosticsSources(files, 'release', {}, cache);
    assert.equal(off[0], '/p/A.kt');
    assert.equal(path.basename(off[1]), 'NNDiagnostics.kt');
    assert.match(fs.readFileSync(off[1], 'utf8'), /const val ON = false/);
  } finally {
    fs.rmSync(cache, { recursive: true, force: true });
  }
});

test('signingFix recognises the xcodebuild failures that need the user', () => {
  assert.match(signingFix('error: No Accounts: Add a new account', 'FGHIJ67890', 'x')!, /Settings… \(⌘,\) ▸ Accounts/);
  assert.match(signingFix('Your team has no devices from which to generate a provisioning profile.', 'T', 'x')!, /allowProvisioningDeviceRegistration/);
  assert.equal(signingFix('error: cannot find type Foo in scope', 'T', 'x'), null);
});

test('doctor: the agent skill is optional, with the link command as its fix', () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-skill-'));
  try {
    const missing = agentSkillCheck(app, '/pkg/skill/next-native');
    assert.equal(missing.status, 'info');
    assert.match(missing.fix!, /ln -s \/pkg\/skill\/next-native \.claude\/skills\/next-native/);
    assert.match(missing.fix!, /ln -s \/pkg\/skill\/next-native \.agents\/skills\/next-native/);
    for (const dir of ['.claude', '.agents']) {
      fs.mkdirSync(path.join(app, dir, 'skills', 'next-native'), { recursive: true });
      fs.writeFileSync(path.join(app, dir, 'skills', 'next-native', 'SKILL.md'), '---\nname: next-native\n---\n');
      const c = agentSkillCheck(app);
      // one link: the row names it and the one still missing; both: ok, each with the agents it serves
      if (dir === '.claude') {
        assert.equal(c.status, 'info');
        assert.match(c.detail, /\.claude\/skills\/next-native \(Claude Code\); not linked: \.agents\/skills\/next-native/);
        assert.doesNotMatch(c.fix!, /ln -s \S+ \.claude/);
      } else {
        assert.equal(c.status, 'ok');
        assert.match(c.detail, /\.claude\/skills\/next-native \(Claude Code\), \.agents\/skills\/next-native \(Codex, GitHub Copilot, Cursor, Gemini CLI/);
      }
    }
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

test('doctor: Xcode 26 and 27 are verified, older fails, newer warns', () => {
  const swift = 'swift-driver version: 1.168.6 Apple Swift version 6.4 (swiftlang-6.4.0.34.1 clang-2100.3.34.1)';
  const x27 = xcodeCheck('Xcode 27.1\nBuild version 27A9275\n', swift, '27.1', '/Applications/Xcode-27.1.app/Contents/Developer');
  assert.equal(x27.status, 'ok');
  assert.equal(x27.detail, 'Xcode 27.1 (27A9275), Swift 6.4, iOS SDK 27.1 (/Applications/Xcode-27.1.app/Contents/Developer)');
  assert.equal(xcodeCheck('Xcode 26.4.1\nBuild version 17E202\n', 'Apple Swift version 6.3.1', '26.4', '/x').status, 'ok');
  assert.equal(xcodeCheck('Xcode 16.4\nBuild version 16F6\n', 'Apple Swift version 6.1.2', '18.5', '/x').status, 'fail');
  const x28 = xcodeCheck('Xcode 28.0\nBuild version 28A1\n', '', '', '/x');
  assert.equal(x28.status, 'warn');
  assert.match(x28.fix!, /xcode-select/);
});

test('pickRuntime: the newest runtime that runs the preferred device type (iOS 27.1 is iPhone Duo only)', () => {
  const rt = (version: string, types?: string[]) => ({
    identifier: `com.apple.CoreSimulator.SimRuntime.iOS-${version.replace('.', '-')}`, platform: 'iOS', isAvailable: true, version,
    supportedDeviceTypes: types?.map((name) => ({ name, identifier: `com.apple.CoreSimulator.SimDeviceType.${name.replace(/ /g, '-')}` })),
  });
  const runtimes = [rt('26.4', ['iPhone 17 Pro', 'iPhone 16 Pro']), rt('27.1', ['iPhone Duo']), rt('27.0', ['iPhone 18 Pro', 'iPhone 17 Pro']),
    { ...rt('28.0', ['iPhone 17 Pro']), isAvailable: false }];
  const pick = pickRuntime(runtimes, ['iPhone 17 Pro', 'iPhone 16 Pro']);
  assert.deepEqual([pick.runtime.version, pick.deviceType], ['27.0', 'iPhone 17 Pro']);
  assert.equal(pickRuntime(runtimes, ['com.apple.CoreSimulator.SimDeviceType.iPhone-Duo']).runtime.version, '27.1');
  const older = pickRuntime([rt('26.4', ['iPhone 16 Pro'])], ['iPhone 17 Pro', 'iPhone 16 Pro']);
  assert.deepEqual([older.runtime.version, older.deviceType], ['26.4', 'iPhone 16 Pro']);
  assert.equal(pickRuntime([rt('25.0')], ['iPhone 17 Pro']).runtime.version, '25.0'); // no device list: taken to support all
  assert.throws(() => pickRuntime([rt('27.1', ['iPhone Duo'])], ['iPhone 17 Pro']), /no installed iOS simulator runtime supports iPhone 17 Pro/);
  assert.throws(() => pickRuntime([], ['iPhone 17 Pro']), /no iOS simulator runtime installed/);
});

test('loadProject merges next-native.config.json over defaults', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-proj-'));
  fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ name: 'Next Native', ios: { bundleId: 'dev.x' } }));
  fs.mkdirSync(path.join(dir, 'app'));
  const p = loadProject(path.join(dir, 'app'));
  assert.equal(p.dir, dir);
  assert.equal(p.appName, 'NextNative');
  assert.deepEqual(p.config.ios, { bundleId: 'dev.x', teamId: null, minIOS: '17.0' });
});

test('loadProject: the nearest next.config, or the workspace app from a workspace root', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-ws-'));
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  write('package.json', JSON.stringify({ private: true, workspaces: ['apps/*', 'packages/*'] }));
  write('apps/demo/next.config.ts', 'export default {};\n');
  write('apps/demo/next-native.config.json', JSON.stringify({ name: 'Demo' }));
  write('apps/demo/app/blog/page.tsx', 'export default function Page() { return null; }\n');
  write('apps/site/next.config.mjs', 'export default {};\n'); // a Next app that is not native
  write('packages/ui/package.json', '{}');
  write('bench/scripts/x.mjs', '');
  const demo = path.join(root, 'apps/demo');
  for (const from of ['', 'apps/demo', 'apps/demo/app/blog', 'packages/ui', 'bench/scripts']) assert.equal(loadProject(path.join(root, from)).dir, demo, from || 'root');
  assert.equal(loadProject(path.join(root, 'apps/site')).dir, path.join(root, 'apps/site'), 'inside an app, that app');
  assert.equal(loadProject(demo).appName, 'Demo');
  write('apps/other/next-native.config.json', '{}');
  assert.throws(() => loadProject(root), /several apps \(apps\/demo, apps\/other\)/);
});

test('DeviceHub: calls resolve, time out, and fail when the device goes away', async () => {
  class FakeWs extends EventEmitter {
    sent: { reqId: string; method: string }[] = [];
    send(m: { reqId: string; method: string }) { this.sent.push(m); }
    close() { this.emit('close'); }
  }
  const hub = new DeviceHub();
  const ws = new FakeWs();
  hub.attach('d1', ws as unknown as WebSocketConnection);
  const ok = hub.call('tree', {});
  ws.emit('message', JSON.stringify({ type: 'agent-result', reqId: ws.sent[0].reqId, ok: true, result: { nodes: [] } }));
  assert.deepEqual(await ok, { nodes: [] });
  await assert.rejects(hub.call('tap', {}, undefined, 20), (e: Error & { status: number }) => e.status === 504);
  const pending = hub.call('tap', {});
  ws.close();
  await assert.rejects(pending, (e: Error & { status: number }) => e.status === 502);
  await assert.rejects(hub.call('tap', {}), (e: Error & { status: number }) => e.status === 404);
});

test('bench report: SPEC targets on the simulator, 90 % of Expo on a phone', async () => {
  const { report } = await import('../commands/bench.ts');
  const p = loadProject(os.tmpdir());
  p.config.ios.bundleId = 'nn';
  const stats = (median: number) => ({ processStartToContentMs: { n: 3, median, p90: median, min: median, max: median }, footprintMB: null });
  const size = (mb: number) => ({ deviceLike: { apparentMB: mb, zippedMB: mb / 2 } });
  const r = { date: '2026-10-06T00:00:00Z', platform: 'device' as const, target: 'iPhone', size: size(1), expoSize: size(20), launch: { byBundle: { nn: stats(80), expo: stats(200) } } };
  const device = report(p, r, 3, 'expo');
  assert.match(device, /\| Cold launch, process start → content with JS \(median\)¹ \| 200 ms \| 80 ms \| -60.0 % \| ≤ 180 ms \|/);
  assert.match(device, /\| App size, deviceLike unzipped \| 20 MB \| 1 MB \| -95.0 % \| ≤ 18 MB \|/);
  assert.doesNotMatch(device, /Memory after launch/);
  assert.match(report(p, { ...r, platform: 'sim' }, 3, 'expo'), /\| 200 ms \| 80 ms \| -60.0 % \| ≤ 428 ms \|[\s\S]*Memory after launch/);
  // the simulator measures islands-ready: the headline compares it, content-ready is its own row
  const withIslands = { ...r, platform: 'sim' as const, launch: { byBundle: { nn: { ...stats(80), processStartToIslandsMs: stats(110).processStartToContentMs }, expo: stats(200) } } };
  const sim = report(p, withIslands, 3, 'expo');
  assert.match(sim, /content with JS \(median\)¹ \| 200 ms \| 110 ms \| -45.0 % \| ≤ 428 ms \|/);
  assert.match(sim, /server content, before JS \(median\) \| 200 ms \| 80 ms \| -60.0 % \|  \|/);
});

test('devicectl failures become actionable errors', async () => {
  const { explain, NotInstalledError } = await import('../ios/devicectl.ts');
  // Excerpts of real devicectl 518.27 output (iOS 26.6.1).
  const locked = 'ERROR: The application failed to launch. (com.apple.dt.CoreDeviceError error 10002 (0x2712))\n           BSErrorCodeDescription = Locked\n';
  const missing = 'ERROR: The application failed to launch.\n       NSLocalizedFailureReason = The requested application dev.x is not installed.\n';
  assert.match(explain(locked)!.message, /iPhone is locked/);
  assert.ok(explain(missing) instanceof NotInstalledError);
  assert.equal(explain('ERROR: Something new\n')!.message, 'devicectl: Something new');
  assert.equal(explain('no error lines'), null);
});

test('resolveDevice opens a paired phone\'s tunnel when devicectl lists it disconnected (mock devicectl)', async () => {
  const { resolveDevice, listDevices, listDevicesWoken, wakeTunnel, explain } = await import('../ios/devicectl.ts');
  const mock = fileURLToPath(new URL('../../../../../packages/next-native/src/cli/test/mock-bin', import.meta.url));
  const saved = { ...process.env };
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-wake-'));
  const calls = () => fs.readFileSync(path.join(state, 'calls.log'), 'utf8');
  const fresh = (env: Record<string, string>) => {
    fs.rmSync(state, { recursive: true, force: true });
    for (const k of Object.keys(process.env)) if (k.startsWith('MOCK_IPHONE_')) delete process.env[k];
    Object.assign(process.env, { PATH: `${mock}:${saved.PATH}`, MOCK_STATE: state, MOCK_IPHONE_TUNNEL: 'down', ...env });
  };
  try {
    // the lead's case (2026-11-30): wired, paired, tunnelState disconnected -> one `device info details`, then connected
    fresh({});
    const d = await resolveDevice();
    assert.equal(d.connected, true);
    assert.equal(d.transport, 'wired');
    assert.match(calls(), /device info details --device 1A2B3C4D/);
    fresh({});
    assert.equal((await resolveDevice('iPhone')).udid, '00008150-000A0B0C0D0E0F10');
    // a connected phone is not woken again
    fresh({ MOCK_IPHONE_TUNNEL: 'up' });
    await resolveDevice();
    assert.doesNotMatch(calls(), /info details/);
    // the reasons it cannot connect, each with its fix
    fresh({ MOCK_IPHONE_WAKE: 'locked' });
    await assert.rejects(resolveDevice(), /iPhone is locked: unlock it/);
    fresh({ MOCK_IPHONE_WAKE: 'untrusted' });
    await assert.rejects(resolveDevice(), /does not trust this Mac: .*tap Trust/);
    fresh({ MOCK_IPHONE_PAIRING: 'unpaired' });
    await assert.rejects(resolveDevice(), /does not trust this Mac/);
    assert.doesNotMatch(calls(), /info details/);
    fresh({ MOCK_IPHONE_WAKE: 'silent', MOCK_IPHONE_DEVMODE_OFF: '1' });
    await assert.rejects(resolveDevice(), /Developer Mode is off: Settings/);
    fresh({ MOCK_IPHONE_WAKE: 'silent' });
    await assert.rejects(resolveDevice(), /paired but devicectl could not connect to it \(the tunnel stayed down\)/);
    // bounded: a hanging devicectl is killed after the timeout
    fresh({ MOCK_IPHONE_WAKE: 'hang' });
    const [phone] = await listDevices();
    const t0 = Date.now();
    await assert.rejects(wakeTunnel(phone!, 500), /no answer within 1 s/);
    assert.ok(Date.now() - t0 < 10_000);
    // Wi-Fi only: woken when it is the only paired phone, or named
    fresh({ MOCK_IPHONE_TRANSPORT: 'localNetwork' });
    assert.equal((await resolveDevice()).connected, true);
    // the doctor wakes cabled phones only
    fresh({});
    assert.equal((await listDevicesWoken())[0]!.connected, true);
    fresh({ MOCK_IPHONE_TRANSPORT: 'localNetwork' });
    assert.equal((await listDevicesWoken())[0]!.connected, false);
    assert.equal(explain('ERROR: The device is not paired with this host.\n')!.message.startsWith('the iPhone does not trust this Mac'), true);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fs.rmSync(state, { recursive: true, force: true });
  }
});

test('withNextNative: NN_DEV_ORIGINS (dev ios --device) joins allowedDevOrigins, nothing without it', async () => {
  const { withNextNative } = (await import('../../next.cjs')).default;
  const saved = process.env.NN_DEV_ORIGINS;
  try {
    delete process.env.NN_DEV_ORIGINS;
    assert.equal('allowedDevOrigins' in withNextNative({}), false);
    process.env.NN_DEV_ORIGINS = '192.168.1.20';
    assert.deepEqual(withNextNative({ allowedDevOrigins: ['dev.local', '192.168.1.20'] }).allowedDevOrigins, ['dev.local', '192.168.1.20']);
    assert.deepEqual(withNextNative({}).allowedDevOrigins, ['192.168.1.20']);
  } finally {
    if (saved === undefined) delete process.env.NN_DEV_ORIGINS;
    else process.env.NN_DEV_ORIGINS = saved;
  }
});

test('slow styles mark only the first successful compile per route and keep the breakdown for --verbose', async (t) => {
  const lines: string[] = [];
  let now = 0, status = 200;
  t.mock.method(log, 'step', (msg: string) => lines.push(msg));
  t.mock.method(log, 'warn', () => {});
  t.mock.method(performance, 'now', () => now);
  const next = http.createServer((req, res) => {
    now += req.url?.startsWith('/fast?') ? 100 : 6800;
    res.writeHead(status).end('0:{}\n');
  });
  await new Promise<void>((r) => next.listen(0, '127.0.0.1', r));
  t.after(() => { next.close(); });
  const styles = (verbose = false) => new DevStyles(`http://127.0.0.1:${(next.address() as AddressInfo).port}`, {
    convertStyles: () => { now += 2900; return { table: {}, warnings: [] }; },
    cssHrefs: () => [], webIslandsCss: () => '',
  }, undefined, null, verbose);
  const s = styles();
  await s.json('/');
  await s.json('/fast');
  s.edited();
  await s.json('/');
  status = 500;
  s.edited();
  await s.json('/');
  await s.json('/other');
  status = 200;
  await s.json('/other');
  await styles(true).json('/');
  assert.deepEqual(lines, [
    'Styles for / ready in 9.7 s (first compile).',
    'Styles for / ready in 6.8 s.',
    'Styles for /other ready in 6.8 s (first compile).',
    "style table for / in 9.7 s (next dev's payload 6.8 s, CSS chunks 0.0 s, converted in 2.9 s) (first compile)",
  ]);
});

test('slow styles never report ready for a missing chunk, even with other sheets loaded', async (t) => {
  const { loadCompiler } = await import('../compiler.ts');
  const compiler = await loadCompiler();
  const lines: string[] = [], warnings: string[] = [];
  let now = 0, missing = true;
  t.mock.method(log, 'step', (msg: string) => lines.push(msg));
  t.mock.method(log, 'warn', (msg: string) => warnings.push(msg));
  t.mock.method(performance, 'now', () => now);
  const href = '/_next/static/chunks/app.css';
  const next = http.createServer((req, res) => {
    if (req.url === href) {
      now += 5200;
      return res.writeHead(missing ? 404 : 200).end(missing ? '' : '.app { color: red }');
    }
    if (req.url === '/base.css') return res.end('.base { color: blue }');
    const base = req.url!.startsWith('/partial?') ? ':HL["/base.css","style"]\n' : '';
    res.setHeader('content-type', 'text/x-component');
    res.end(base + `:HL["${href}","style"]\n0:{}\n`);
  });
  await new Promise<void>((r) => next.listen(0, '127.0.0.1', r));
  t.after(() => { next.close(); });
  const styles = new DevStyles(`http://127.0.0.1:${(next.address() as AddressInfo).port}`, compiler);
  await styles.json('/');
  assert.deepEqual(styles.sheets(), []);
  await styles.json('/partial');
  assert.deepEqual(styles.sheets().map((s) => s.href), ['/base.css']);
  assert.deepEqual(warnings, Array(2).fill(`GET ${href} → 404`));
  assert.deepEqual(lines, []);
  missing = false;
  await styles.json('/');
  assert.deepEqual(styles.sheets().map((s) => s.href), ['/base.css', href]);
  assert.deepEqual(lines, ['Styles for / ready in 5.2 s (first compile).']);
});

// dev-save-overhead: a Fast Refresh patch waits for its CSS when it uses a class the table lacks (cli/dev/companion.ts)
test('DevStyles.newClasses: class-like words of a patch the table lacks, once', async () => {
  const next = http.createServer((_req, res) => res.end('0:{}\n')); // a route payload with no stylesheet
  await new Promise<void>((r) => next.listen(0, '127.0.0.1', r));
  after(() => next.close());
  const s = new DevStyles(`http://127.0.0.1:${(next.address() as AddressInfo).port}`, {
    convertStyles: () => ({ table: { classes: { 'p-2': [] }, children: { 'space-y-2': [] } }, warnings: [] }),
    cssHrefs: () => [], webIslandsCss: () => '',
  });
  assert.deepEqual(s.newClasses('x("bg-new")'), [], 'no table yet: nothing to wait for');
  await s.json('/');
  const code = 'jsx("div", { className: "p-2 space-y-2 bg-black/50 w-1/2 bg-white/[0.08] hover:underline", "aria-label": `x ${y}`, src: "application/octet-stream", id: "[project]/components/a-b.tsx", href: "https://a.b/c-d", children: "plain text" })';
  assert.deepEqual(s.newClasses(code), ['bg-black/50', 'w-1/2', 'bg-white/[0.08]', 'hover:underline', 'aria-label']);
  s.judge(['aria-label']);
  assert.ok(!s.newClasses(code).includes('aria-label'), 'judged: no class');
});

// style-table-navigation: Edge's landing and /login have their own root layouts (Chrome: a full load between them, the
// landing never has /login's sheets); dev's table was every route's sheets for every page, so the landing shown again
// after /login took /login's later rules. The table scopes them as release does, from next dev's page manifests.
test('DevStyles: sheets scoped as release from next dev\'s manifests (another root layout\'s are `root`, a page\'s `route`)', async () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-dev-scopes-'));
  after(() => fs.rmSync(proj, { recursive: true, force: true }));
  const manifest = (page: string, css: Record<string, string[]>) => {
    const f = path.join(proj, '.next/dev/server/app', page + '_client-reference-manifest.js');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const entries = Object.fromEntries(Object.entries(css).map(([k, v]) => [`[project]/app${k}`, v.map((p) => ({ path: p, inlined: false }))]));
    fs.writeFileSync(f, `globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/${page}"] = ${JSON.stringify({ clientModules: {}, entryCSSFiles: entries })};\n`);
  };
  const home = 'static/chunks/home.css', x = 'static/chunks/x.css', auth = 'static/chunks/auth.css';
  manifest('(home)/page', { '/(home)/layout': [home], '/(home)/page': [home] });
  manifest('(home)/x/page', { '/(home)/layout': [home], '/(home)/x/page': [home, x] });
  const links: Record<string, string[]> = { '/': [home], '/x': [home, x], '/login': [auth] };
  const next = http.createServer((req, res) => {
    if (req.url!.startsWith('/_next/')) return res.end(`.${path.basename(req.url!, '.css')}{color:red}`);
    res.end(links[req.url!.split('?')[0]].map((h) => `:HL["/_next/${h}","style"]\n`).join('') + '0:{}\n');
  });
  await new Promise<void>((r) => next.listen(0, '127.0.0.1', r));
  after(() => next.close());
  const s = new DevStyles(`http://127.0.0.1:${(next.address() as AddressInfo).port}`, {
    convertStyles: (inputs: { href: string; scope?: string }[]) => ({ table: { scopes: inputs.map((i) => `${path.basename(i.href)} ${i.scope ?? 'global'}`) }, warnings: [] }),
    cssHrefs: (payload: string) => [...payload.matchAll(/:HL\["([^"]+)"/g)].map((m) => m[1]), webIslandsCss: () => '',
  } as never, undefined, proj);
  await s.json('/');
  assert.deepEqual(JSON.parse(await s.json('/x')).scopes, ['home.css global', 'x.css route'],
    'one root layout: its sheet global, a page\'s route (MAIN: x.css global: /y\'s rules on /x before /y was visited)');
  manifest('(auth)/login/page', { '/(auth)/layout': [auth], '/(auth)/login/page': [auth] }); // next dev compiled /login
  assert.deepEqual(JSON.parse(await s.json('/login')).scopes, ['home.css root', 'x.css route', 'auth.css root'],
    'another root layout\'s sheets `root`, a page\'s still `route`');
});

// tailwind3-style-table: Vela's locale middleware answered next-native's payload request with a 500 (Node fetch's
// `Accept-Language: *`); the error page names no stylesheet, and MAIN kept that empty table as the route's until an edit
test('DevStyles: a route whose payload fails is asked again (with a warning), not taken for a route without CSS', async () => {
  let fail = true;
  const next = http.createServer((req, res) => {
    if (req.url!.startsWith('/_next/static/')) return res.end('.h-screen');
    if (fail) { fail = false; res.statusCode = 500; return res.end('Internal Server Error'); }
    res.end(':HL["/_next/static/chunks/app.css","style"]\n0:{}\n');
  });
  await new Promise<void>((r) => next.listen(0, '127.0.0.1', r));
  after(() => next.close());
  const s = new DevStyles(`http://127.0.0.1:${(next.address() as AddressInfo).port}`, {
    convertStyles: (inputs: { css: string }[]) => ({ table: { classes: Object.fromEntries(inputs.map((i) => [i.css.slice(1), []])) }, warnings: [] }),
    cssHrefs: (payload: string) => [...payload.matchAll(/:HL\["([^"]+)"/g)].map((m) => m[1]), webIslandsCss: () => '',
  } as never);
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (m: string) => warnings.push(m);
  try {
    assert.deepEqual(JSON.parse(await s.json('/')).classes, {});
    assert.match(warnings.join('\n'), /styles: GET \/ → HTTP 500 .*not in the style table/);
    assert.deepEqual(Object.keys(JSON.parse(await s.json('/')).classes), ['h-screen'], 'MAIN: {} (the failed answer kept)');
  } finally { console.warn = warn; }
});

// island-page-white-flash: next dev serves every root layout's CSS, and the dev table applied all of it to every route:
// Edge's (landing) `html { background-color: var(--color-ink) }` painted /login's canvas white under (product), whose
// `--color-ink` is the text color. As in release (bundle.ts sheetScopes), a root layout's sheets another root layout
// lacks are `root`-scoped, by next dev's client reference manifests of the routes compiled so far.
test('DevStyles: the sheets of one root layout of several are root-scoped (dev manifests); with one root layout none', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-devroots-'));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const manifest = (route: string, root: string, css: string) => {
    const file = path.join(dir, '.next/dev/server/app', route, 'page_client-reference-manifest.js');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/${route}/page"] = ${JSON.stringify({
      clientModules: {}, entryCSSFiles: { [`[project]/app/${root}/layout`]: [{ path: `static/chunks/${css}`, inlined: false }],
        [`[project]/app/${route}/page`]: [{ path: `static/chunks/${css}`, inlined: false }] } })};`);
  };
  const next = http.createServer((req, res) => {
    if (req.url!.startsWith('/_next/static/')) return res.end(`.${path.basename(req.url!.split('?')[0], '.css')}`);
    res.end(req.url!.startsWith('/login') ? ':HL["/_next/static/chunks/product.css?v=1","style"]\n0:{}\n' : ':HL["/_next/static/chunks/landing.css?v=1","style"]\n0:{}\n');
  });
  await new Promise<void>((r) => next.listen(0, '127.0.0.1', r));
  after(() => next.close());
  const scopes: Record<string, string>[] = [];
  const s = new DevStyles(`http://127.0.0.1:${(next.address() as AddressInfo).port}`, {
    convertStyles: (inputs: { href: string; css: string; scope?: string }[]) => {
      scopes.push(Object.fromEntries(inputs.map((i) => [i.css, i.scope ?? 'global'])));
      return { table: {}, warnings: [] };
    },
    cssHrefs: (payload: string) => [...payload.matchAll(/:HL\["([^"]+)"/g)].map((m) => m[1]), webIslandsCss: () => '',
  } as never, Promise.resolve(null), dir);
  manifest('(landing)/landing', '(landing)', 'landing.css');
  await s.json('/');
  manifest('(product)/login', '(product)', 'product.css');
  await s.json('/login');
  assert.deepEqual(scopes, [{ '.landing': 'global' }, { '.landing': 'root', '.product': 'root' }],
    'MAIN: [{ .landing: global }, { .landing: global, .product: global }] (the landing\'s html rule on /login)');
});

// tailwind3-style-table skeptic: next dev answers an unmatched URL's payload request with 404 + text/x-component and
// the not-found page's Flight payload; b1fd3920 dropped every non-2xx answer (2 classes, a false warning, a refetch each time)
test('DevStyles: a 404 Flight payload (not-found page) is the route\'s answer: its CSS is in the table, no warning', async () => {
  let payloads = 0;
  const next = http.createServer((req, res) => {
    if (req.url!.startsWith('/_next/static/')) return res.end('.min-h-[70dvh]');
    payloads++;
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/x-component');
    res.end(':HL["/_next/static/chunks/not-found.css","style"]\n0:{}\n');
  });
  await new Promise<void>((r) => next.listen(0, '127.0.0.1', r));
  after(() => next.close());
  const s = new DevStyles(`http://127.0.0.1:${(next.address() as AddressInfo).port}`, {
    convertStyles: (inputs: { css: string }[]) => ({ table: { classes: Object.fromEntries(inputs.map((i) => [i.css.slice(1), []])) }, warnings: [] }),
    cssHrefs: (payload: string) => [...payload.matchAll(/:HL\["([^"]+)"/g)].map((m) => m[1]), webIslandsCss: () => '',
  } as never);
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (m: string) => warnings.push(m);
  try {
    assert.deepEqual(Object.keys(JSON.parse(await s.json('/nope-missing')).classes), ['min-h-[70dvh]'], 'b1fd3920: {}');
    await s.json('/nope-missing');
    assert.equal(payloads, 1, 'b1fd3920: the 404 payload refetched on each styles request');
    assert.deepEqual(warnings, []);
  } finally { console.warn = warn; }
});

test('DevStyles: discover:false (a styles push after refresh) serves the rebuilt table without re-fetching the route', async () => {
  let payloads = 0, css = '.bg-red-300', extraChunk = false;
  const next = http.createServer((req, res) => {
    if (req.url === '/_next/static/chunks/app.css') return res.end(css);
    if (req.url === '/_next/static/chunks/extra.css') return res.end('.text-amber-500');
    payloads++;
    res.setHeader('Content-Type', 'text/x-component');
    res.end(`:HL["/_next/static/chunks/app.css","style"]\n${extraChunk ? ':HL["/_next/static/chunks/extra.css","style"]\n' : ''}0:{}\n`);
  });
  await new Promise<void>((r) => next.listen(0, '127.0.0.1', r));
  after(() => next.close());
  const s = new DevStyles(`http://127.0.0.1:${(next.address() as AddressInfo).port}`, {
    convertStyles: (inputs: { css: string }[]) => ({ table: { classes: Object.fromEntries(inputs.map((i) => [i.css.slice(1), []])) }, warnings: [] }),
    cssHrefs: (payload: string) => [...payload.matchAll(/:HL\["([^"]+)"/g)].map((m) => m[1]), webIslandsCss: () => '',
  } as never);
  assert.deepEqual(Object.keys(JSON.parse(await s.json('/same-layout')).classes), ['bg-red-300']);
  assert.equal(payloads, 1);
  // Edit + Turbopack CSS chunk refresh: push=1 (discover:false) must NOT re-fetch /same-layout
  s.edited();
  css = '.bg-rose-300';
  assert.equal(await s.refresh({ pages: false }), true);
  assert.deepEqual(Object.keys(JSON.parse(await s.json('/same-layout', { discover: false })).classes), ['bg-rose-300']);
  assert.equal(payloads, 1, 'styles push should not re-fetch the stale route');
  // A default json(route) call (e.g. shell noticed a new CSS href in a Flight payload) still discovers new chunks
  extraChunk = true;
  assert.deepEqual(Object.keys(JSON.parse(await s.json('/same-layout')).classes), ['bg-rose-300', 'text-amber-500']);
  assert.equal(payloads, 2);
});

// init-node-and-skills (5), one-production-secret: with a serverUrl, doctor's 'Production secrets' row. A Server Actions
// key set in the shell or an .env file next build reads: ok (it wins). Else NN_OTA_SIGNING_KEY (env, .env file, key store
// for updates.publicKeys) covers both: ok. Neither: '!' with the fix for any host. No serverUrl: no row.
test('doctor: the Production secrets row', async () => {
  const { productionSecretsCheck } = await import('../commands/doctor.ts');
  const { generateKeyPair } = await import('../../compiler/ota-signing.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-sakey-'));
  const keys = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-sakeys-'));
  try {
    const p = { dir, config: { serverUrl: 'https://example.com' } } as Parameters<typeof productionSecretsCheck>[0];
    const none = { NN_OTA_KEYS_DIR: keys };
    assert.equal(productionSecretsCheck({ ...p, config: { ...p.config, serverUrl: null } }, none), null);
    const unset = productionSecretsCheck(p, none)!;
    assert.equal(unset.name, 'Production secrets');
    assert.equal(unset.status, 'warn');
    assert.match(unset.fix!, /ota keygen, then NN_OTA_SIGNING_KEY in your host's environment: it signs every deploy, and next-native derives the Server Actions key from it/);
    assert.match(unset.fix!, /any 32-byte base64: openssl rand -base64 32\) works too and wins/);
    assert.match(unset.fix!, /--server-deployment/);
    assert.doesNotMatch(unset.fix! + unset.detail, /Vercel|never change/i);
    const k = generateKeyPair();
    const signed = productionSecretsCheck(p, { ...none, NN_OTA_SIGNING_KEY: k.privateText })!;
    assert.equal(signed.status, 'ok');
    assert.match(signed.detail, /NN_OTA_SIGNING_KEY covers both \(here: NN_OTA_SIGNING_KEY\)/);
    assert.ok(!signed.detail.includes(k.privateText));
    const bad = productionSecretsCheck(p, { ...none, NN_OTA_SIGNING_KEY: 'bm90IGEga2V5' })!;
    assert.equal(bad.status, 'warn');
    assert.match(bad.detail, /NN_OTA_SIGNING_KEY is not an Ed25519 private key/);
    // the key store's key for updates.publicKeys (a local release build)
    fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ updates: { publicKeys: [k.publicKey] } }));
    fs.writeFileSync(path.join(keys, `${k.id}.key`), k.privateText + '\n');
    assert.match(productionSecretsCheck(p, none)!.detail, new RegExp(`covers both \\(here: key store \\(${k.id}\\)\\)`));
    fs.rmSync(path.join(keys, `${k.id}.key`));
    fs.writeFileSync(path.join(dir, '.env.production.local'), `NN_OTA_SIGNING_KEY=${k.privateText}\n`);
    assert.match(productionSecretsCheck(p, none)!.detail, /covers both \(here: \.env\.production\.local\)/);
    fs.rmSync(path.join(dir, '.env.production.local'));
    assert.equal(productionSecretsCheck(p, { ...none, NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: 'k' })!.status, 'ok');
    assert.match(productionSecretsCheck(p, { ...none, NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: 'k', NN_OTA_SIGNING_KEY: k.privateText })!.detail, /set for builds here \(environment\): it wins/);
    fs.writeFileSync(path.join(dir, '.env.production.local'), '# key\nNEXT_SERVER_ACTIONS_ENCRYPTION_KEY=""\n');
    assert.equal(productionSecretsCheck(p, none)!.status, 'warn', 'an empty value is not a key');
    // An empty value followed by another line: the regex must not run on past the line break (Next's loader reads "").
    fs.writeFileSync(path.join(dir, '.env'), 'NEXT_SERVER_ACTIONS_ENCRYPTION_KEY=\nDATABASE_URL=postgres://x\n');
    assert.equal(productionSecretsCheck(p, none)!.status, 'warn', 'an empty value before another line is not a key');
    fs.writeFileSync(path.join(dir, '.env'), 'NEXT_SERVER_ACTIONS_ENCRYPTION_KEY = \t\r\n\nX=1\n');
    assert.equal(productionSecretsCheck(p, none)!.status, 'warn', 'blanks then a line break are not a key');
    fs.writeFileSync(path.join(dir, '.env'), 'NEXT_SERVER_ACTIONS_ENCRYPTION_KEY = abc=\n');
    assert.match(productionSecretsCheck(p, none)!.detail, /set for builds here \(\.env\)/, 'blanks around = on one line still count');
    fs.rmSync(path.join(dir, '.env'));
    fs.writeFileSync(path.join(dir, '.env.production.local'), 'export NEXT_SERVER_ACTIONS_ENCRYPTION_KEY="abc="\n');
    assert.match(productionSecretsCheck(p, none)!.detail, /set for builds here \(\.env\.production\.local\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(keys, { recursive: true, force: true });
  }
});

// one-production-secret: withNextNative derives NEXT_SERVER_ACTIONS_ENCRYPTION_KEY from the OTA signing key. HKDF-SHA256
// over the parsed 32-byte seed (base64 PKCS#8 and PEM give the same key); the first of NN_OTA_SIGNING_KEY (rotation:
// adding a second key keeps it, finishing the rotation changes it once); the key store's for updates.publicKeys without
// the env; an explicit key wins; nothing without a signing key; the signing key never appears in the derived one.
test('withNextNative: the Server Actions key derived from NN_OTA_SIGNING_KEY', async () => {
  const crypto = await import('node:crypto');
  const { serverActionsKey, withNextNative } = (await import('../../next.cjs')).default;
  const { generateKeyPair } = await import('../../compiler/ota-signing.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-sakey-'));
  const keys = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-sakeys-'));
  const saved = { ...process.env };
  try {
    const [a, b] = [generateKeyPair(), generateKeyPair()];
    const none = { NN_OTA_KEYS_DIR: keys };
    const seed = Buffer.from(a.privateText, 'base64').subarray(16);
    const expected = Buffer.from(crypto.hkdfSync('sha256', seed, Buffer.alloc(0), 'next-native:server-actions-encryption-key:v1', 32)).toString('base64');
    const one = serverActionsKey(dir, { ...none, NN_OTA_SIGNING_KEY: a.privateText });
    assert.deepEqual(one, { key: expected, source: 'NN_OTA_SIGNING_KEY' });
    assert.equal(Buffer.from(one.key, 'base64').length, 32);
    // PEM, surrounding blanks: the same key
    const pem = crypto.createPrivateKey({ key: Buffer.from(a.privateText, 'base64'), format: 'der', type: 'pkcs8' }).export({ format: 'pem', type: 'pkcs8' }).toString();
    fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ updates: { publicKeys: [a.publicKey, b.publicKey] } }));
    fs.writeFileSync(path.join(keys, `${a.id}.key`), pem);
    fs.writeFileSync(path.join(keys, `${b.id}.key`), b.privateText + '\n');
    assert.deepEqual(serverActionsKey(dir, none), { key: expected, source: `key store (${a.id})` }, 'the key store, the first listed public key, PEM');
    assert.equal(serverActionsKey(dir, { ...none, NN_OTA_SIGNING_KEY: `  ${a.privateText}\n` })!.key, expected);
    // rotation: old,new keeps the key; new alone (rotation finished) changes it once
    assert.equal(serverActionsKey(dir, { ...none, NN_OTA_SIGNING_KEY: `${a.privateText},${b.privateText}` })!.key, expected);
    assert.notEqual(serverActionsKey(dir, { ...none, NN_OTA_SIGNING_KEY: b.privateText })!.key, expected);
    // an explicit key wins; no signing key: nothing
    assert.equal(serverActionsKey(dir, { ...none, NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: 'mine', NN_OTA_SIGNING_KEY: a.privateText }), null);
    fs.rmSync(path.join(dir, 'next-native.config.json'));
    assert.equal(serverActionsKey(dir, none), null);
    assert.deepEqual(serverActionsKey(dir, { ...none, NN_OTA_SIGNING_KEY: 'bm90IGEga2V5' }), { key: null, source: 'NN_OTA_SIGNING_KEY' });
    assert.ok(!expected.includes(a.privateText) && !a.privateText.includes(expected));
    // withNextNative sets it in its process (next build / next start read it after loading next.config), not over an explicit one
    delete process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY;
    Object.assign(process.env, none, { NN_OTA_SIGNING_KEY: a.privateText });
    withNextNative({}, {}, dir);
    assert.equal(process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY, expected);
    process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY = 'mine';
    withNextNative({}, {}, dir);
    assert.equal(process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY, 'mine');
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(keys, { recursive: true, force: true });
  }
});

test('config saves warn only about changes that need a fresh dev session', () => {
  const said: string[] = [];
  const say = (m: string) => said.push(m);
  let c: Record<string, unknown> = { name: 'Shop' };
  c = islandsConfigNote(c, { name: 'Shop', ios: { bundleId: 'x' } }, say);
  assert.deepEqual(said, []);
  c = islandsConfigNote(c, { ...c, dom: { native: ['lib/google/ads.ts'] } }, say);
  assert.equal(said.length, 1);
  assert.match(said[0], /^next-native\.config\.json dom changed.*Ctrl-C.*rerun the same command/);
  assert.doesNotMatch(said[0], /next-native dev/);
  islandsConfigNote(c, { ...c, dom: { native: [] }, aliases: { a: 'b' } }, say);
  assert.match(said[1], /dom \/ aliases changed.*rerun the same command/);
  const routes = { '/filters': { presentation: 'formSheet' } };
  c = islandsConfigNote(c, { ...c, routes }, say);
  assert.match(said[2], /^next-native\.config\.json routes changed.*rerun the same command/);
  c = islandsConfigNote(c, { ...c, initialRoute: '/filters', presentation: 'system' }, say);
  assert.match(said[3], /presentation \/ initialRoute changed.*rerun the same command/);
  islandsConfigNote(c, JSON.parse(JSON.stringify(c)), say);
  assert.equal(said.length, 4);
});
