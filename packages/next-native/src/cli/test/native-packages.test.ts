// Packages with native code (SPEC §4.9.1; src/compiler/native-packages.ts, src/cli/native-packages.ts): the app's direct
// dependencies' "next-native" field, checked, merged into each shell's inputs, and listed by `check` / `doctor`.
// Run: node --experimental-strip-types --no-warnings --test src/cli/test/native-packages.test.ts
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { addPackageLibs, renderManifest, stage } from '../../../android/scripts/build-direct.mjs';
import { discoverNative, discoverNativeAndroid, generateAndroidRegistration, generateRegistration } from '../../compiler/native.ts';
import { manifestFragment, mergeManifests, nativeDevDependencies, nativePackages, parseNativeField, xmlChildren } from '../../compiler/native-packages.ts';
import { fetchArtifacts } from '../android/artifacts.ts';
import { LOTTIE_ARTIFACTS } from '../android/lottie.ts';
import { fillPlist } from '../ios/xcodebuild.ts';
import { nativeCodeCheck, signingProbeProject } from '../commands/doctor.ts';
import { nativeCode, nativeCodeLines } from '../native-code.ts';
import { androidPackageArtifacts, androidPackageInputs, androidPackageManifest, iosEntitlements, iosExtraPlist, iosPackageBuild, iosPackageKeys } from '../native-packages.ts';
import type { NNConfig, Project } from '../project.ts';
import { macOnly } from './host.ts';

const FIXTURE = path.resolve(import.meta.dirname, '../../../test/fixtures/native-pkg');

/** A temporary app (package.json `dependencies`), cleaned up after `body`. */
async function withApp(deps: Record<string, string>, body: (dir: string, write: (rel: string, text: string) => void) => Promise<void> | void, extra: object = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-native-pkg-')));
  const dir = path.join(root, 'apps', 'web');
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  write('apps/web/package.json', JSON.stringify({ name: 'web', dependencies: deps, ...extra }));
  try { await body(dir, write); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

const pkgJson = (name: string, field: unknown) => JSON.stringify({ name, version: '1.2.3', 'next-native': field });
const project = (dir: string, config: object = {}): Project => ({ dir, appName: 'App', out: path.join(dir, '.next-native'),
  config: { name: 'App', ios: { bundleId: 'dev.x', teamId: null, minIOS: '17.0' }, serverUrl: null, initialRoute: '/', ...config } as NNConfig });

test('direct dependencies only, resolved as Node does: the app\'s node_modules, a hoisted one, a pnpm link; devDependencies are not built in', async () => {
  await withApp({ a: '1', b: '1', plain: '1', missing: '1' }, (dir, write) => {
    write('apps/web/node_modules/a/package.json', pkgJson('a', { ios: {} }));
    write('node_modules/b/package.json', pkgJson('b', { android: {} })); // hoisted to the workspace root (npm, yarn, bun)
    write('node_modules/plain/package.json', JSON.stringify({ name: 'plain' })); // no field: not a native package
    write('node_modules/transitive/package.json', pkgJson('transitive', {})); // a dependency of a dependency: never read
    write('node_modules/.pnpm/d@1/node_modules/d/package.json', pkgJson('d', {}));
    write('node_modules/devonly/package.json', pkgJson('devonly', {}));
    fs.symlinkSync(path.join(dir, '../../node_modules/.pnpm/d@1/node_modules/d'), path.join(dir, 'node_modules/d')); // pnpm's link
    const pj = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ ...pj, dependencies: { ...pj.dependencies, d: '1' }, devDependencies: { devonly: '1' } }));
    const pkgs = nativePackages(dir);
    assert.deepEqual(pkgs.map((k) => k.name), ['a', 'b', 'd']);
    assert.equal(pkgs[2].dir, fs.realpathSync(path.join(dir, 'node_modules/d')));
    assert.deepEqual(nativeDevDependencies(dir), ['devonly']);
  });
});

test('doctor names the shortest path to a missing native dependency, without linking it', async () => {
  await withApp({ first: '1', second: '1' }, async (dir, write) => {
    const pkg = (name: string, dependencies: object) => write(`node_modules/${name}/package.json`, JSON.stringify({ name, dependencies }));
    pkg('first', { middle: '1' });
    pkg('middle', { '@sdk/maps': '1', first: '1' }); // cycle
    pkg('second', { '@sdk/maps': '1' });
    write('node_modules/@sdk/maps/package.json', pkgJson('@sdk/maps', { ios: { infoPlist: { Maps: 'yes' } } }));
    const result = await nativeCodeCheck(dir);
    assert.equal(result.status, 'warn');
    assert.match(result.fix!, /second → @sdk\/maps.*add @sdk\/maps.*"dependencies"/);
    assert.doesNotMatch(result.fix!, /first|middle/);
    assert.deepEqual(nativePackages(dir), []);
    write('apps/web/package.json', JSON.stringify({ dependencies: { first: '1', second: '1', '@sdk/maps': '1' } }));
    assert.equal((await nativeCodeCheck(dir)).status, 'ok');
    assert.deepEqual(nativePackages(dir).map(p => p.name), ['@sdk/maps']);
  });
});

test('doctor follows real package links, ignores unreferenced and optional modules, and does not evaluate package code', async () => {
  await withApp({ wrapper: '1', missing: '1' }, async (dir, write) => {
    const wrapper = 'node_modules/.pnpm/wrapper@1/node_modules/wrapper';
    write(`${wrapper}/package.json`, JSON.stringify({ dependencies: { maps: '1', opt: '1', corrupt: '1', '../rogue': '1' },
      devDependencies: { tool: '1' }, optionalDependencies: { opt: '1' } }));
    write('apps/web/node_modules/.keep', '');
    fs.symlinkSync(path.resolve(dir, '../..', wrapper), path.join(dir, 'node_modules/wrapper'), 'junction');
    write(`${wrapper}/node_modules/maps/package.json`, pkgJson('maps', { ios: { sources: 'never-read' } }));
    write(`${wrapper}/node_modules/maps/index.js`, 'throw Error("never execute me")');
    write(`${wrapper}/rogue/package.json`, pkgJson('rogue', {}));
    for (const name of ['opt', 'tool', 'other']) write(`node_modules/${name}/package.json`, pkgJson(name, {}));
    write('node_modules/corrupt/package.json', '{');
    const result = await nativeCodeCheck(dir);
    assert.equal(result.status, 'warn');
    assert.match(result.fix!, /wrapper → maps/);
    assert.doesNotMatch(result.fix!, /other|opt|tool|rogue|corrupt|missing/);
    assert.deepEqual(nativePackages(dir), []);
  });
});

test('doctor distinguishes a second version from a second copy, including an alias in the app', async () => {
  await withApp({ wrapper: '1', sdkAlias: 'npm:maps@1.2.3' }, async (dir, write) => {
    write('node_modules/wrapper/package.json', JSON.stringify({ dependencies: { maps: '*' } }));
    write('node_modules/sdkAlias/package.json', pkgJson('maps', {}));
    const nested = 'node_modules/wrapper/node_modules/maps/package.json';
    write(nested, pkgJson('maps', {}));
    assert.equal((await nativeCodeCheck(dir)).status, 'ok');
    write(nested, JSON.stringify({ name: 'maps', version: '2', 'next-native': {} }));
    const result = await nativeCodeCheck(dir);
    assert.equal(result.status, 'warn');
    assert.match(result.fix!, /wrapper → maps.*version/);
    assert.doesNotMatch(result.fix!, /add maps/);
  });
});

test('doctor keeps the existing advice for a development dependency without a second warning', async () => {
  await withApp({ wrapper: '1' }, async (dir, write) => {
    write('node_modules/wrapper/package.json', JSON.stringify({ dependencies: { maps: '1' } }));
    write('node_modules/maps/package.json', pkgJson('maps', {}));
    const result = await nativeCodeCheck(dir);
    assert.equal(result.status, 'warn');
    assert.match(result.fix!, /move maps/);
    assert.doesNotMatch(result.fix!, /wrapper/);
  }, { devDependencies: { maps: '1' } });
});

test('the field is checked: unknown fields, missing files, paths outside the package, a newer abi, bad artifacts', () => {
  const dir = FIXTURE;
  const bad = (field: unknown, re: RegExp) => assert.throws(() => parseNativeField('pkg-x', '1', dir, field), (e: Error) => re.test(e.message) && e.message.startsWith('pkg-x: '));
  bad([], /must be an object/);
  bad({ ios: { source: 'native/ios' } }, /unknown field "ios.source" \(known: sources, infoPlist, entitlements, frameworks, resources\)/);
  bad({ windows: {} }, /unknown field "windows"/);
  bad({ abi: 2 }, /abi 2 needs a newer next-native/);
  bad({ ios: { sources: 'native/nope' } }, /"ios.sources": native\/nope does not exist/);
  bad({ ios: { sources: '../..' } }, /outside the package/);
  bad({ android: { manifest: 'native/android' } }, /must be a file/);
  bad({ ios: { infoPlist: { K: null } } }, /only strings, numbers/);
  bad({ android: { maven: [{ url: 'https://x/y.jar' }] } }, /"sha256" must be/);
  bad({ android: { maven: [{ url: 'http://x/y.jar', sha256: 'a'.repeat(64) }] } }, /https URL/);
  bad({ android: { maven: [{ sha256: 'a'.repeat(64) }] } }, /give "url" or "file"/);
  const ok = parseNativeField('pkg-x', '1', dir, JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))['next-native']);
  assert.equal(ok.ios.sources, path.join(dir, 'native/ios'));
  assert.deepEqual(ok.android.maven, [{ name: 'javax.inject-1.jar', sha256: '91c77044a50c481636c32d916fd89c9118a72195390452c81065080f957de7ff',
    url: 'https://repo1.maven.org/maven2/javax/inject/javax.inject/1/javax.inject-1.jar' }]);
});

test('iOS: Info.plist keys after the usage texts, entitlements file; conflicts name both sides', { skip: macOnly }, async () => {
  await withApp({ a: '1', b: '1' }, (dir, write) => {
    write('node_modules/a/package.json', pkgJson('a', { ios: { infoPlist: { AKey: 'x & y', Shared: [1, true] }, entitlements: { 'aps-environment': 'development' } } }));
    write('node_modules/b/package.json', pkgJson('b', { ios: { infoPlist: { Shared: [1, true], BDict: { n: 2.5 } } } }));
    const p = project(dir, { permissions: { location: 'Stores' } });
    const plist = iosExtraPlist(p);
    assert.equal(plist, '<key>NSLocationWhenInUseUsageDescription</key><string>Stores</string><key>NSCameraUsageDescription</key><string>Take a photo to show in the app.</string><key>NSPhotoLibraryUsageDescription</key><string>Pick a photo to show in the app.</string><key>NSPhotoLibraryAddUsageDescription</key><string>Save the images you share to your photos.</string><key>ITSAppUsesNonExemptEncryption</key><false/><key>AKey</key><string>x &amp; y</string>' +
      '<key>Shared</key><array><integer>1</integer><true/></array><key>BDict</key><dict><key>n</key><real>2.5</real></dict>');
    // the filled template is a valid plist with the keys
    const template = fs.readFileSync(new URL('../../../ios/Templates/Info.plist.in', import.meta.url), 'utf8')
      .replace('__LAUNCH_SCREEN__', '<key>UILaunchScreen</key><dict/>').replace('__ORIENTATIONS__', '').replace('__PERMISSIONS__', plist);
    const file = path.join(dir, 'Info.plist');
    fs.writeFileSync(file, fillPlist(template, { EXEC: 'App', BUNDLE_ID: 'dev.x', APP_NAME: 'App', PLATFORM: 'iPhoneOS', MIN_IOS: '17.0', NATIVE_HASH: 'h', LOCAL_NETWORKING: 'true' }));
    assert.equal(execFileSync('plutil', ['-extract', 'BDict', 'json', '-o', '-', file], { encoding: 'utf8' }).trim(), '{"n":2.5}');
    const ent = iosEntitlements(p)!;
    assert.equal(execFileSync('plutil', ['-extract', 'aps-environment', 'raw', '-o', '-', ent], { encoding: 'utf8' }).trim(), 'development');
    // doctor's signing probe signs with the same entitlements (else a cached wildcard profile passes it, ios-on-mac-and-vision)
    const probe = signingProbeProject(path.join(dir, 'probe'), p, 'ABCDE12345');
    assert.ok(fs.readFileSync(path.join(probe, 'project.pbxproj'), 'utf8').includes(`CODE_SIGN_ENTITLEMENTS = "${ent}"`));

    write('node_modules/b/package.json', pkgJson('b', { ios: { infoPlist: { Shared: 'other' } } }));
    assert.throws(() => iosExtraPlist(p), /Info\.plist key "Shared": a sets \[1,true\], b sets "other"/);
    write('node_modules/b/package.json', pkgJson('b', { ios: { infoPlist: { CFBundleIdentifier: 'evil' } } }));
    assert.throws(() => iosExtraPlist(p), /^Error: b: Info\.plist key "CFBundleIdentifier" is already set by next-native/);
    write('node_modules/b/package.json', pkgJson('b', { ios: { infoPlist: { NSLocationWhenInUseUsageDescription: 'x' } } }));
    assert.throws(() => iosExtraPlist(p), /already set by next-native\.config\.json "permissions"/);
    // motion too (NSMotionUsageDescription): before, the package's copy was written as a second key
    write('node_modules/b/package.json', pkgJson('b', { ios: { infoPlist: { NSMotionUsageDescription: 'x' } } }));
    assert.throws(() => iosExtraPlist(project(dir, { permissions: { motion: 'Tilt' } })), /b: Info\.plist key "NSMotionUsageDescription" is already set by next-native\.config\.json "permissions"/);
    // a package's own Save Image text replaces next-native's (web-share-files)
    write('node_modules/b/package.json', pkgJson('b', { ios: { infoPlist: { NSPhotoLibraryAddUsageDescription: 'Keep your scans.' } } }));
    assert.equal(iosExtraPlist(p).match(/NSPhotoLibraryAddUsageDescription<\/key><string>[^<]*/g)?.join(), 'NSPhotoLibraryAddUsageDescription</key><string>Keep your scans.');
    write('node_modules/b/package.json', pkgJson('b', { ios: { entitlements: { 'aps-environment': 'production' } } }));
    assert.throws(() => iosPackageKeys(p), /entitlements key "aps-environment": a sets "development", b sets "production"/);
  });
});

test('an app without native packages: no extra Info.plist entries, no entitlements file, no manifest additions', async () => {
  await withApp({}, (dir) => {
    const p = project(dir);
    assert.equal(iosExtraPlist(p), '<key>NSCameraUsageDescription</key><string>Take a photo to show in the app.</string><key>NSPhotoLibraryUsageDescription</key><string>Pick a photo to show in the app.</string><key>NSPhotoLibraryAddUsageDescription</key><string>Save the images you share to your photos.</string><key>ITSAppUsesNonExemptEncryption</key><false/>');
    // a release build whose code opens no camera: the export-compliance answer only (ios/store.ts)
    assert.equal(iosExtraPlist({ ...p, nativeUse: { calls: () => false, camera: false, barcode: false, review: false } }), '<key>NSPhotoLibraryAddUsageDescription</key><string>Save the images you share to your photos.</string><key>ITSAppUsesNonExemptEncryption</key><false/>');
    assert.equal(iosEntitlements(p), null);
    assert.equal(fs.existsSync(path.join(dir, '.next-native')), false);
    assert.deepEqual(androidPackageManifest(p, 'dev.x'), { top: '', application: '' });
  });
});

test('Android: manifest fragments (placeholders, the shell\'s permissions dropped, duplicates once, conflicts), res, rules, artifacts', async () => {
  assert.deepEqual(xmlChildren('<a x="1"/><!-- c --><b><c/></b>').map((e) => [e.tag, e.text]), [['a', '<a x="1"/>'], ['b', '<b><c/></b>']]);
  await withApp({ a: '1', b: '1' }, async (dir, write) => {
    write('node_modules/a/package.json', pkgJson('a', { android: { manifest: 'm.xml', resources: 'res', proguard: 'r.pro' } }));
    write('node_modules/a/m.xml', '<?xml version="1.0"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n' +
      '  <uses-permission android:name="android.permission.INTERNET" />\n  <uses-permission android:name="android.permission.POST_NOTIFICATIONS"/>\n' +
      '  <application>\n    <meta-data android:name="a.id" android:value="${applicationId}" />\n' +
      '    <service android:name="a.S" android:exported="false"><intent-filter><action android:name="x" /></intent-filter></service>\n  </application>\n</manifest>\n');
    write('node_modules/a/res/values/a.xml', '<resources><string name="a">A</string></resources>');
    write('node_modules/a/r.pro', '-keep class a.** { *; }\n');
    write('node_modules/b/package.json', pkgJson('b', { android: { manifest: 'm.xml' } }));
    write('node_modules/b/m.xml', '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><uses-permission android:name="android.permission.POST_NOTIFICATIONS" /></manifest>');
    const p = project(dir);
    const m = androidPackageManifest(p, 'dev.app');
    assert.equal(m.top, '\n  <uses-permission android:name="android.permission.POST_NOTIFICATIONS"/>'); // INTERNET is the shell's; b's is the same
    assert.match(m.application, /^ {4}<meta-data android:name="a.id" android:value="dev.app" \/>\n {4}<service android:name="a.S"/);
    const manifest = renderManifest({ applicationId: 'dev.app', label: 'X', activity: 'A', config: 'release', profileable: true, permissions: [], manifestTop: m.top, manifestApplication: m.application });
    assert.match(manifest, /navigator\.geolocation -->\n  <uses-permission android:name="android.permission.POST_NOTIFICATIONS"\/>\n/);
    assert.match(manifest, /<profileable android:shell="true" \/>\n {4}<meta-data android:name="a.id"/);

    const pkgs = nativePackages(dir);
    const inputs = await androidPackageInputs(pkgs, path.join(dir, 'cache'));
    assert.deepEqual(inputs, { resDirs: [path.join(pkgs[0].dir, 'res')], rules: [path.join(pkgs[0].dir, 'r.pro')], jars: [], jni: [], assets: [], rPackages: [], manifests: [] });

    write('node_modules/b/m.xml', '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application><meta-data android:name="a.id" android:value="other" /></application></manifest>');
    assert.throws(() => androidPackageManifest(p, 'dev.app'), /<meta-data android:name="a.id">: a and b declare it differently/);
    write('node_modules/b/m.xml', '<manifest><application android:name="x.App" /></manifest>');
    assert.throws(() => androidPackageManifest(p, 'dev.app'), /^Error: b: "android\.manifest" m\.xml: attributes on <application> are not supported/);
    // not well-formed: doctor and the builds name the package and field (aapt2 named neither: push-package-hooks-skeptic)
    const ns = 'xmlns:android="http://schemas.android.com/apk/res/android"';
    for (const [body, error] of [
      ['<application><meta-data android:name="x"></application>', 'line 2: </application> closes <meta-data>'],
      ['<application><meta-data android:name="x" android:value="1"></service></application>', 'line 2: </service> closes <meta-data>'],
      ['<application><meta-data android:name="x" android:value="a&b" /></application>', 'line 2: a raw "&" (write &amp;)'],
      ['<application><meta-data android:name="x" android:value="a<b" /></application>', 'line 2: a raw "<" (write &lt;)'],
      ['<application>a & b</application>', 'line 2: a raw "&" (write &amp;)'],
      ['<application><meta-data android:name=x android:value="1" /></application>', 'line 2: <meta-data>: "android:name=x" is not an attribute (name="value")'],
      ['<application><meta-data android:name="x" android:name="y" /></application>', 'line 2: <meta-data> has android:name twice'],
      ['<application><meta-data android:name="x" />', 'line 2: </manifest> closes <application>'],
    ]) {
      write('node_modules/b/m.xml', `<?xml version="1.0"?>\n<manifest ${ns}>${body}</manifest>`);
      const want = new RegExp(`^Error: b: "android\\.manifest" m\\.xml: ${error.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
      assert.throws(() => androidPackageManifest(p, 'dev.app'), want, body);
      await assert.rejects(nativeCode(dir), want, body); // doctor too
    }
    write('node_modules/b/m.xml', `<manifest ${ns}><application>`);
    assert.throws(() => androidPackageManifest(p, 'dev.app'), /^Error: b: "android\.manifest" m\.xml: an element is not closed \(<application>\)$/);
    write('node_modules/b/m.xml', `<manifest ${ns}><application><meta-data android:name="x" android:value="a&amp;b&#38;c&#x26;" /></application></manifest>`);
    assert.match(androidPackageManifest(p, 'dev.app').application, /android:value="a&amp;b&#38;c&#x26;"/); // escaped: as written
    write('node_modules/b/m.xml', '<manifest><activity android:name="x" /></manifest>');
    assert.throws(() => manifestFragment('b', path.join(dir, '../../node_modules/b/m.xml'), 'dev.app'), /<activity> is not supported here/);
    assert.deepEqual(mergeManifests([]), { top: '', application: '' });
  });
});

test('mergeManifests joins two declarations of one element as Gradle\'s merger does (Firebase\'s ComponentDiscoveryService)', () => {
  const el = (text: string) => xmlChildren(text)[0];
  const svc = (attrs: string, ...metas: string[]) => el(`<service android:name="c.Discovery" android:exported="false"${attrs}>${metas.map((m) => `<meta-data android:name="${m}" android:value="c.Registrar" />`).join('')}</service>`);
  const merged = mergeManifests([
    { pkg: 'common.aar', top: [], application: [svc(' android:directBootAware="true"', 'r:Common')] },
    { pkg: 'messaging.aar', top: [], application: [svc('', 'r:Messaging', 'r:Messaging2'), el('<receiver android:name="c.R" />')] },
    { pkg: 'installations.aar', top: [], application: [svc('', 'r:Installations', 'r:Common')] },
  ]).application;
  assert.equal((merged.match(/<service /g) ?? []).length, 1);
  assert.deepEqual([...merged.matchAll(/<meta-data android:name="([^"]+)"/g)].map((m) => m[1]), ['r:Common', 'r:Messaging', 'r:Messaging2', 'r:Installations']);
  assert.match(merged, /<service android:name="c.Discovery" android:exported="false" android:directBootAware="true">/);
  assert.match(merged, /<receiver android:name="c.R" \/>/);
  // an attribute with two values, at any depth, is still a conflict naming both
  assert.throws(() => mergeManifests([
    { pkg: 'a', top: [], application: [svc('', 'r:X')] },
    { pkg: 'b', top: [], application: [el('<service android:name="c.Discovery" android:exported="true" />')] },
  ]), /<service android:name="c.Discovery">: a and b declare it differently/);
  assert.throws(() => mergeManifests([
    { pkg: 'a', top: [], application: [svc('', 'r:X')] },
    { pkg: 'b', top: [], application: [el('<service android:name="c.Discovery" android:exported="false"><meta-data android:name="r:X" android:value="other" /></service>')] },
  ]), /a and b declare it differently/);
});

test('Maven artifacts: fetched once by checksum (a package\'s own file here), a mismatch names the package; an .aar gives its classes.jar', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-artifacts-'));
  try {
    const jar = path.join(dir, 'x-1.jar');
    fs.writeFileSync(jar, 'not really a jar');
    const sha = createHash('sha256').update('not really a jar').digest('hex');
    const [out] = await fetchArtifacts([{ name: 'x-1.jar', file: jar, sha256: sha }], path.join(dir, 'cache'), 'pkg-x');
    assert.equal(fs.readFileSync(out, 'utf8'), 'not really a jar');
    fs.rmSync(jar);
    assert.deepEqual(await fetchArtifacts([{ name: 'x-1.jar', file: jar, sha256: sha }], path.join(dir, 'cache'), 'pkg-x'), [out]); // cached: not read again
    fs.writeFileSync(path.join(dir, 'y.jar'), 'other');
    await assert.rejects(fetchArtifacts([{ name: 'y.jar', file: path.join(dir, 'y.jar'), sha256: sha }], path.join(dir, 'cache'), 'pkg-x'), /^Error: pkg-x: y\.jar: checksum mismatch/);
    execFileSync('zip', ['-q', '-j', path.join(dir, 'z.aar'), jar.replace('x-1.jar', 'y.jar')]);
    fs.copyFileSync(path.join(dir, 'y.jar'), path.join(dir, 'classes.jar'));
    execFileSync('zip', ['-q', '-j', path.join(dir, 'z.aar'), path.join(dir, 'classes.jar')]);
    const aar = createHash('sha256').update(fs.readFileSync(path.join(dir, 'z.aar'))).digest('hex');
    const [classes] = await fetchArtifacts([{ name: 'z.aar', file: path.join(dir, 'z.aar'), sha256: aar }], path.join(dir, 'cache'), 'pkg-x');
    assert.equal(path.basename(classes), 'z.classes.jar');
    assert.equal(fs.readFileSync(classes, 'utf8'), 'other');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Maven artifacts of several packages: one SHA-256 linked once (also the Lottie splash\'s), one file name at two SHA-256 values an error naming both', async () => {
  await withApp({ a: '1', b: '1' }, async (dir, write) => {
    const sha = (t: string) => createHash('sha256').update(t).digest('hex');
    const okio = 'okio-1.17.6.jar';
    for (const k of ['a', 'b']) {
      write(`apps/web/node_modules/${k}/x-1.jar`, 'x one');
      write(`apps/web/node_modules/${k}/package.json`, pkgJson(k, { android: { maven: [{ file: 'x-1.jar', sha256: sha('x one') }] } }));
    }
    const cache = path.join(dir, 'cache');
    const one = await androidPackageInputs(nativePackages(dir), cache);
    assert.equal(one.jars.length, 1); // R8 stopped on "defined multiple times" when both copies were linked
    assert.deepEqual(androidPackageArtifacts(nativePackages(dir)).map((o) => o.owner), ['a']);
    await nativeCode(dir); // doctor: fine

    // b pins the splash's okio (same SHA-256): linked by the splash only; a Lottie-less app links b's
    write('apps/web/node_modules/b/package.json', pkgJson('b', { android: { maven: [{ url: `https://repo1.maven.org/maven2/com/squareup/okio/okio/1.17.6/${okio}`, sha256: LOTTIE_ARTIFACTS[okio][1] }] } }));
    assert.deepEqual(androidPackageArtifacts(nativePackages(dir), true).map((o) => o.artifact.name), ['x-1.jar']);
    assert.deepEqual(androidPackageArtifacts(nativePackages(dir)).map((o) => o.artifact.name), ['x-1.jar', okio]);
    // another okio-1.17.6.jar than the splash's
    write('apps/web/node_modules/b/package.json', pkgJson('b', { android: { maven: [{ url: `https://example.com/${okio}`, sha256: sha('other okio') }] } }));
    assert.throws(() => androidPackageArtifacts(nativePackages(dir), true), new RegExp(`^Error: Maven artifact ${okio}: next-native \\(Lottie\\) pins SHA-256 ${LOTTIE_ARTIFACTS[okio][1]}, b pins ${sha('other okio')}`));

    // two builds of x-1.jar
    write('apps/web/node_modules/b/x-1.jar', 'x two');
    write('apps/web/node_modules/b/package.json', pkgJson('b', { android: { maven: [{ file: 'x-1.jar', sha256: sha('x two') }] } }));
    const msg = new RegExp(`^Error: Maven artifact x-1\\.jar: a pins SHA-256 ${sha('x one')}, b pins ${sha('x two')}`);
    await assert.rejects(androidPackageInputs(nativePackages(dir), cache), msg);
    await assert.rejects(nativeCode(dir), msg); // doctor fails with the build's message
  });
});

test('modules: a package\'s Swift and Kotlin register as the app\'s; companions with NNAppHooks listed; one name twice is an error', async () => {
  await withApp({ 'nn-test-native-pkg': '1', other: '1' }, async (dir, write) => {
    fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
    fs.symlinkSync(FIXTURE, path.join(dir, 'node_modules/nn-test-native-pkg')); // a file: dependency (npm links it)
    write('node_modules/other/package.json', pkgJson('other', {}));
    const ios = await discoverNative(dir);
    assert.ok(ios.modules.some((m) => m.name === 'TestPkg' && m.swiftType === 'TestPkgModule'));
    assert.match(generateRegistration(ios), /TestPkgModule\.self/);
    const android = await discoverNativeAndroid(dir);
    assert.ok(android.modules.some((m) => m.name === 'TestPkg' && m.kotlinType === 'nn.testpkg.TestPkgModule'));
    assert.deepEqual(android.appHooks, ['nn.testpkg.TestPkgModule']);
    const kt = generateAndroidRegistration(android);
    assert.match(kt, /"TestPkg" to \{ c -> nn\.testpkg\.TestPkgModule\(c\) \}/);
    assert.match(kt, /object NNGeneratedHooks \{\n {4}val appHooks: List<dev\.nextnative\.modules\.NNAppHooks> = listOf\(nn\.testpkg\.TestPkgModule\)\n\}/);

    const n = await nativeCode(dir);
    assert.deepEqual(n.ios.modules, []); // the package's, not the app's own
    assert.deepEqual(nativeCodeLines(n)!.slice(2), ['package nn-test-native-pkg@0.0.1: iOS modules TestPkg; Info.plist NNTestPkgGreeting; entitlements aps-environment · ' +
      'Android modules TestPkg; manifest fragment; resources; R8 rules; 1 Maven artifact (javax.inject-1.jar)', 'package other@1.2.3: iOS nothing · Android nothing']);

    write('node_modules/other/package.json', pkgJson('other', { ios: { sources: 'ios' }, android: { sources: 'android' } }));
    write('node_modules/other/ios/Dup.swift', 'final class DupModule: NSObject, NNModule {\n  static let moduleName = "testpkg"\n}\n');
    write('node_modules/other/android/Dup.kt', 'package o\nclass DupModule(c: NNModuleContext) : NNModule {\n  companion object { const val moduleName = "TestPkg" }\n}\n');
    await assert.rejects(discoverNative(dir), /native module "testpkg" is declared twice: by nn-test-native-pkg \(.*TestPkgModule\.swift\) and by other \(.*Dup\.swift\)/);
    // Kotlin discovery sorts absolute source paths. The symlink target can be on either side of the temp app.
    const first = `nn-test-native-pkg (${fs.realpathSync(path.join(FIXTURE, 'native/android/TestPkgModule.kt'))})`;
    const second = `other (${path.resolve(dir, '../../node_modules/other/android/Dup.kt')})`;
    await assert.rejects(discoverNativeAndroid(dir), (error: Error) => {
      const prefix = 'native module "TestPkg" is declared twice: by ';
      assert.ok(error.message.startsWith(prefix), error.message);
      assert.deepEqual(error.message.slice(prefix.length).split(' and by ').sort(), [first, second].sort());
      return true;
    });
  });
});

test('an app without hooks: NNGenerated.kt as before (no NNGeneratedHooks)', async () => {
  await withApp({}, async (dir) => {
    const kt = generateAndroidRegistration(await discoverNativeAndroid(dir));
    assert.doesNotMatch(kt, /NNGeneratedHooks|appHooks/);
  });
});

// ---- prebuilt binaries and resources ------------------------------------------

/** A fake .xcframework (its Info.plist and Mach-O headers only): `slices` like [['ios-arm64', 'ios', undefined, 'dynamic']]. */
function fakeXcframework(dir: string, name: string, slices: [id: string, platform: string, variant: string | undefined, linkage: 'dynamic' | 'static'][], extra: (fw: string) => void = () => {}) {
  const xc = path.join(dir, `${name}.xcframework`);
  for (const [id, , , linkage] of slices) {
    const fw = path.join(xc, id, `${name}.framework`);
    fs.mkdirSync(path.join(fw, 'Headers'), { recursive: true });
    fs.mkdirSync(path.join(fw, 'Modules'), { recursive: true });
    fs.writeFileSync(path.join(fw, 'Headers', `${name}.h`), '// h');
    fs.writeFileSync(path.join(fw, 'Info.plist'), '<plist/>');
    const head = Buffer.alloc(32);
    if (linkage === 'static') head.write('!<arch>\n', 'latin1');
    else { head.writeUInt32LE(0xfeedfacf, 0); head.writeUInt32LE(0x0100000c, 4); head.writeUInt32LE(6, 12); }
    fs.writeFileSync(path.join(fw, name), head);
    extra(fw);
  }
  const info = { AvailableLibraries: slices.map(([id, platform, variant]) => ({ LibraryIdentifier: id, LibraryPath: `${name}.framework`, SupportedPlatform: platform,
    ...(variant ? { SupportedPlatformVariant: variant } : {}), SupportedArchitectures: ['arm64'] })), CFBundlePackageType: 'XFWK', XCFrameworkFormatVersion: '1.0' };
  fs.writeFileSync(path.join(xc, 'Info.plist'), JSON.stringify(info));
  execFileSync('plutil', ['-convert', 'xml1', path.join(xc, 'Info.plist')]);
  return xc;
}

test('ios.frameworks / ios.resources and the app\'s own field are checked; plistXml writes 1e21 as a real', { skip: macOnly }, async () => {
  const { plistXml } = await import('../../compiler/native-packages.ts');
  assert.equal(plistXml(1e21), '<real>1e+21</real>');
  assert.equal(plistXml(7), '<integer>7</integer>');
  const bad = (field: unknown, re: RegExp) => assert.throws(() => parseNativeField('pkg-x', '1', FIXTURE, field), (e: Error) => re.test(e.message) && e.message.startsWith('pkg-x: '));
  bad({ ios: { frameworks: [{ url: 'https://x/K.xcframework.zip' }] } }, /"ios.frameworks"\[0\]: "sha256" must be/);
  bad({ ios: { frameworks: [{ url: 'https://x/K.tar', sha256: 'a'.repeat(64) }] } }, /https URL of an .xcframework \(zipped\)/);
  bad({ ios: { frameworks: [{ file: 'package.json', sha256: 'a'.repeat(64) }] } }, /"file" must be an .xcframework/);
  bad({ ios: { resources: ['native/nope.bundle'] } }, /"ios.resources\[0\]": native\/nope.bundle does not exist/);
  bad({ ios: { resources: ['native/ios', 'native/ios/'] } }, /"ios.resources": native\/ios and native\/ios\/ have one name in the app/);
  await withApp({}, (dir, write) => {
    write('apps/web/package.json', JSON.stringify({ name: 'web', 'next-native': { ios: { resources: 'R.bundle' } } }));
    write('apps/web/R.bundle/x.txt', 'x');
    const [own] = nativePackages(dir);
    assert.equal(own.name, 'web (the app)');
    assert.equal(own.app, true);
    assert.deepEqual(own.ios.resources, [path.join(dir, 'R.bundle')]);
    assert.equal(nativePackages(dir), nativePackages(dir)); // kept while no package.json changes
    write('apps/web/package.json', JSON.stringify({ name: 'web', 'next-native': { ios: { sources: 'native/ios' } } }));
    assert.throws(() => nativePackages(dir), /web \(the app\): package.json "next-native": no "sources" in the app's own field/);
  });
});

test('iOS frameworks: bad SHA-256, a missing slice, one name from two packages, linkage, embedding, privacy bundles', { skip: macOnly }, async () => {
  const { packageFrameworks, embeddableFrameworks, frameworkLinkArgs, packageResources } = await import('../ios/package-binaries.ts');
  const { treeSha256 } = await import('../../compiler/native-packages.ts');
  await withApp({ a: '1', b: '1' }, async (dir, write) => {
    const nm = path.join(dir, '../../node_modules');
    const kxc = fakeXcframework(path.join(nm, 'a'), 'Kit', [['ios-arm64', 'ios', undefined, 'dynamic'], ['ios-arm64_x86_64-simulator', 'ios', 'simulator', 'dynamic']]);
    const sxc = fakeXcframework(path.join(nm, 'b'), 'Stat', [['ios-arm64', 'ios', undefined, 'static']], (fw) => fs.writeFileSync(path.join(fw, 'PrivacyInfo.xcprivacy'), '<plist/>'));
    write('node_modules/a/package.json', pkgJson('a', { ios: { frameworks: [{ file: 'Kit.xcframework', sha256: treeSha256(kxc) }] } }));
    write('node_modules/b/package.json', pkgJson('b', { ios: { frameworks: [{ file: 'Stat.xcframework', sha256: treeSha256(sxc) }] } }));
    const cache = path.join(dir, 'cache');
    // a missing slice: Stat has no simulator one
    await assert.rejects(packageFrameworks(nativePackages(dir), 'sim', cache), /^Error: b: Stat\.xcframework has no iOS simulator arm64 slice \(it has: ios arm64\)/);
    const dev = await packageFrameworks(nativePackages(dir), 'device', cache);
    assert.deepEqual(dev.map((s) => [s.owner, s.name, s.linkage]), [['a', 'Kit', 'dynamic'], ['b', 'Stat', 'static']]);
    assert.deepEqual(frameworkLinkArgs(dev).filter((a) => !a.startsWith('/')), ['-F', '-framework', 'Kit', '-F', '-framework', 'Stat']);
    // dynamic: embedded without headers / modules; static: linked only, its privacy manifest kept as a bundle
    const [embed] = embeddableFrameworks(dev);
    assert.deepEqual(fs.readdirSync(embed).sort(), ['Info.plist', 'Kit']);
    assert.equal(embeddableFrameworks(dev).length, 1);
    const res = packageResources(nativePackages(dir), dev, 'App');
    assert.deepEqual(res.copies.map((c) => [c.owner, path.basename(c.path), fs.readdirSync(c.path)]), [['b', 'Stat_Privacy.bundle', ['PrivacyInfo.xcprivacy']]]);
    // a bad SHA-256 names the package (checked before anything is unpacked)
    write('node_modules/a/package.json', pkgJson('a', { ios: { frameworks: [{ file: 'Kit.xcframework', sha256: 'b'.repeat(64) }] } }));
    await assert.rejects(packageFrameworks(nativePackages(dir), 'device', path.join(dir, 'cache2')), new RegExp(`^Error: a: Kit\\.xcframework: checksum mismatch .*pinned ${'b'.repeat(64)}, got ${treeSha256(kxc)}`));
    // the same framework from both packages: once; another build of it: an error naming both
    write('node_modules/a/package.json', pkgJson('a', { ios: { frameworks: [{ file: 'Kit.xcframework', sha256: treeSha256(kxc) }] } }));
    fs.cpSync(kxc, path.join(nm, 'b/Kit.xcframework'), { recursive: true });
    write('node_modules/b/package.json', pkgJson('b', { ios: { frameworks: [{ file: 'Kit.xcframework', sha256: treeSha256(kxc) }] } }));
    assert.equal((await packageFrameworks(nativePackages(dir), 'device', cache)).length, 1);
    fs.writeFileSync(path.join(nm, 'b/Kit.xcframework/ios-arm64/Kit.framework/Headers/Kit.h'), '// another build');
    write('node_modules/b/package.json', pkgJson('b', { ios: { frameworks: [{ file: 'Kit.xcframework', sha256: treeSha256(path.join(nm, 'b/Kit.xcframework')) }] } }));
    await assert.rejects(packageFrameworks(nativePackages(dir), 'device', cache), /^Error: framework Kit: a pins Kit\.xcframework \(SHA-256 \w+\), b pins another/);
  });
});

test('iOS resources: a name two packages (or the shell) put in the app is an error naming both; asset catalogs by asset name', async () => {
  const { packageResources, catalogAssets } = await import('../ios/package-binaries.ts');
  await withApp({ a: '1', b: '1' }, async (dir, write) => {
    const cat = (pkg: string, assets: string[]) => { for (const a of assets) write(`node_modules/${pkg}/${pkg}.xcassets/${a}/Contents.json`, '{}'); };
    cat('a', ['Logo.imageset', 'Brand/Tint.colorset']);
    write('node_modules/a/a.xcassets/Brand/Contents.json', '{"properties": {"provides-namespace": true}}');
    cat('b', ['Logo.imageset']);
    write('node_modules/a/Acme.bundle/s.strings', '"k" = "v";');
    write('node_modules/b/Acme.bundle/s.strings', '"k" = "w";');
    write('node_modules/a/package.json', pkgJson('a', { ios: { resources: ['a.xcassets', 'Acme.bundle'] } }));
    write('node_modules/b/package.json', pkgJson('b', { ios: { resources: ['b.xcassets'] } }));
    assert.deepEqual(catalogAssets(path.join(dir, '../../node_modules/a/a.xcassets')), ['Brand/Tint', 'Logo']);
    assert.throws(() => packageResources(nativePackages(dir), [], 'App'), /^Error: iOS asset "Logo" \(b\.xcassets\): a and b both have it/);
    write('node_modules/b/package.json', pkgJson('b', { ios: { resources: ['Acme.bundle'] } }));
    assert.throws(() => packageResources(nativePackages(dir), [], 'App'), /^Error: iOS resource Acme\.bundle: a and b both put it in the app/);
    cat('b', ['NNSplashImage.imageset']);
    write('node_modules/b/package.json', pkgJson('b', { ios: { resources: ['b.xcassets'] } }));
    fs.rmSync(path.join(dir, '../../node_modules/b/b.xcassets/Logo.imageset'), { recursive: true });
    assert.throws(() => packageResources(nativePackages(dir), [], 'App'), /^Error: iOS asset "NNSplashImage" \(b\.xcassets\): next-native \(the shell's asset catalog\) and b both have it/);
    write('node_modules/b/nn/x', 'x');
    write('node_modules/b/package.json', pkgJson('b', { ios: { resources: ['nn'] } }));
    assert.throws(() => packageResources(nativePackages(dir), [], 'App'), /^Error: iOS resource nn: next-native \(the app's own files\) and b both put it in the app/);
    write('node_modules/b/package.json', pkgJson('b', {}));
    const ok = packageResources(nativePackages(dir), [], 'App');
    assert.deepEqual([ok.copies.map((c) => path.basename(c.path)), ok.catalogs.map((c) => path.basename(c.path))], [['Acme.bundle'], ['a.xcassets']]);
  });
});

test('a dynamic framework the app loads but does not embed is found (otool -L of the executable and its frameworks)', async (t) => {
  const { missingEmbeds, machoLinkage } = await import('../ios/package-binaries.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-embed-'));
  try {
    const app = path.join(dir, 'App.app');
    const fw = path.join(dir, 'Dep.framework');
    fs.mkdirSync(fw, { recursive: true });
    fs.mkdirSync(app, { recursive: true });
    fs.writeFileSync(path.join(dir, 'dep.c'), 'int dep(void) { return 1; }\n');
    fs.writeFileSync(path.join(dir, 'main.c'), 'int dep(void);\nint main(void) { return dep(); }\n');
    const cc = (args: string[]) => execFileSync('xcrun', ['clang', '-arch', 'arm64', ...args], { stdio: 'pipe' });
    try { cc(['-dynamiclib', '-o', path.join(fw, 'Dep'), path.join(dir, 'dep.c'), '-install_name', '@rpath/Dep.framework/Dep']); } catch { t.skip('no clang'); return; }
    cc(['-o', path.join(app, 'App'), path.join(dir, 'main.c'), '-F', dir, '-framework', 'Dep']);
    assert.equal(machoLinkage(path.join(fw, 'Dep')), 'dynamic');
    assert.deepEqual(missingEmbeds(app, 'App'), [{ framework: 'Dep.framework', by: 'App' }]);
    fs.mkdirSync(path.join(app, 'Frameworks'));
    fs.cpSync(fw, path.join(app, 'Frameworks/Dep.framework'), { recursive: true });
    assert.deepEqual(missingEmbeds(app, 'App'), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Android .aar: classes and libs, res with its library R package, manifest (relative names, tools:, uses-sdk), proguard.txt, jni, assets', async () => {
  await withApp({ a: '1' }, async (dir, write) => {
    const aarDir = path.join(dir, '../../node_modules/a/aar');
    const put = (rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(aarDir, rel)), { recursive: true }); fs.writeFileSync(path.join(aarDir, rel), text); };
    put('classes.jar', 'jar');
    put('libs/extra.jar', 'jar2');
    put('res/values/values.xml', '<resources><bool name="lib_on">true</bool></resources>');
    put('proguard.txt', '-keep class lib.** { *; }\n');
    put('jni/arm64-v8a/libx.so', 'elf');
    put('assets/lib.txt', 'asset');
    put('AndroidManifest.xml', '<?xml version="1.0"?>\n<!-- © lib -->\n<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools="http://schemas.android.com/tools" package="org.lib">\n' +
      '  <uses-sdk android:minSdkVersion="21" />\n  <uses-permission android:name="android.permission.CAMERA" />\n  <supports-screens android:anyDensity="true" />\n' +
      '  <application android:label="lib">\n    <service android:name=".Sync" android:enabled="@bool/lib_on" android:exported="false" tools:ignore="X" />\n' +
      '    <provider android:name="org.lib.Files" android:authorities="${applicationId}.lib" android:exported="false" tools:replace="android:authorities" />\n' +
      '    <meta-data android:name="lib_key" android:value="v" />\n    <receiver android:name="Gone" tools:node="remove" />\n  </application>\n</manifest>\n');
    execFileSync('zip', ['-q', '-r', path.join(dir, '../../node_modules/a/lib-1.aar'), '.'], { cwd: aarDir });
    const sha = createHash('sha256').update(fs.readFileSync(path.join(dir, '../../node_modules/a/lib-1.aar'))).digest('hex');
    write('node_modules/a/package.json', pkgJson('a', { android: { maven: [{ file: 'lib-1.aar', sha256: sha }] } }));
    const inputs = await androidPackageInputs(nativePackages(dir), path.join(dir, 'cache'), { app: { applicationId: 'dev.app', minSdk: 29 } });
    assert.deepEqual(inputs.jars.map((j) => path.basename(j)), ['classes.jar', 'extra.jar']);
    assert.deepEqual([inputs.resDirs.length, inputs.rPackages, inputs.rules.map((r) => path.basename(r))], [1, ['org.lib'], ['proguard.txt']]);
    assert.deepEqual(inputs.jni.map((j) => [path.basename(j.dir), j.owner]), [['jni', 'a (lib-1.aar)']]);
    assert.deepEqual(inputs.assets.map((j) => fs.readdirSync(j.dir)), [['lib.txt']]);
    const m = androidPackageManifest(project(dir), 'dev.app', nativePackages(dir), inputs.manifests);
    assert.equal(m.top, '\n  <uses-permission android:name="android.permission.CAMERA" />');
    assert.equal(m.application, '    <service android:name="org.lib.Sync" android:enabled="@bool/lib_on" android:exported="false" />\n' +
      '    <provider android:name="org.lib.Files" android:authorities="dev.app.lib" android:exported="false" />\n    <meta-data android:name="lib_key" android:value="v" />\n');
    // a library that needs a newer Android than the app's
    await assert.rejects(androidPackageInputs(nativePackages(dir), path.join(dir, 'cache'), { app: { applicationId: 'dev.app', minSdk: 19 } }), /needs minSdk 21, the app's is 19/);
  });
});

test('manifest fragments: a single-quoted android:name is checked for conflicts too', async () => {
  await withApp({ a: '1', b: '1' }, (dir, write) => {
    write('node_modules/a/package.json', pkgJson('a', { android: { manifest: 'm.xml' } }));
    write('node_modules/a/m.xml', `<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application><meta-data android:name='k' android:value='1' /></application></manifest>`);
    write('node_modules/b/package.json', pkgJson('b', { android: { manifest: 'm.xml' } }));
    write('node_modules/b/m.xml', '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application><meta-data android:name="k" android:value="2" /></application></manifest>');
    assert.throws(() => androidPackageManifest(project(dir), 'dev.app'), /<meta-data android:name="k">: a and b declare it differently/);
  });
});

test('Kotlin hooks: a qualified NNAppHooks companion is listed; a class without hooks is not given the next class\'s companion', async () => {
  await withApp({}, async (dir, write) => {
    write('apps/web/native/android/Mods.kt', 'package m\n\nclass PlainModule(c: NNModuleContext) : NNModule {\n  override fun call() {}\n}\n\n' +
      'class Helper {\n  companion object : dev.nextnative.modules.NNAppHooks {\n    override fun onLaunch() {}\n  }\n}\n\n' +
      'class HookedModule(c: NNModuleContext) : dev.nextnative.modules.NNModule {\n  companion object Hooks : dev.nextnative.modules.NNAppHooks {\n    const val moduleName = "Hooked"\n  }\n}\n');
    const d = await discoverNativeAndroid(dir);
    assert.deepEqual(d.modules.map((m) => m.name).filter((n) => ['Plain', 'Hooked'].includes(n)), ['Plain', 'Hooked']);
    assert.deepEqual(d.appHooks, ['m.HookedModule']);
  });
});

test('a package\'s component overrides (<name>.ios.swift / .android.kt beside its component) are found as the app\'s; no DEP0187 for an Android-only package', async () => {
  await withApp({ a: '1', b: '1' }, async (dir, write) => {
    write('apps/web/node_modules/a/package.json', pkgJson('a', {}));
    write('apps/web/node_modules/a/dist/badge.js', '"use client";\nexport function Badge() { return null; }\n');
    write('apps/web/node_modules/a/dist/badge.ios.swift', 'struct PkgBadge: NNSwiftUIComponent {\n  init(props: NNProps) {}\n  var body: some View { Text("x") }\n}\n');
    write('apps/web/node_modules/a/dist/badge.android.kt', 'package a\nclass PkgBadge(context: Context, props: NNProps) : TextView(context), NNViewComponent {\n}\n');
    write('apps/web/node_modules/b/package.json', pkgJson('b', { android: { sources: 'kt' } }));
    write('apps/web/node_modules/b/kt/B.kt', 'package b\nclass BModule(c: NNModuleContext) : NNModule {}\n');
    const warnings: string[] = [];
    const onWarning = (w: Error) => warnings.push(w.name + ': ' + w.message);
    process.on('warning', onWarning);
    try {
      const ios = await discoverNative(dir);
      assert.deepEqual(ios.overrides.map((o) => [o.swiftType, o.modulePath.endsWith('node_modules/a/dist/badge.js')]), [['PkgBadge', true]]);
      assert.ok(ios.swiftFiles.some((f) => f.endsWith('badge.ios.swift')));
      const android = await discoverNativeAndroid(dir);
      assert.deepEqual(android.overrides.map((o) => o.kotlinType), ['a.PkgBadge']);
      await new Promise((r) => setImmediate(r));
    } finally { process.off('warning', onWarning); }
    assert.deepEqual(warnings.filter((w) => /DEP0187/.test(w) || /DeprecationWarning/.test(w)), []);
  });
});

test('nativePackages is kept per app until the app\'s package.json, a dependency\'s, a list file it reads or a path it names changes', async () => {
  await withApp({ a: '1' }, (dir, write) => {
    const sha = 'a'.repeat(64);
    const pins = (file: string) => JSON.stringify([{ file, sha256: sha }]);
    write('node_modules/a/x.jar', 'x');
    write('node_modules/a/yy.jar', 'yy');
    write('node_modules/a/pins.json', pins('x.jar'));
    write('node_modules/a/package.json', pkgJson('a', { android: { maven: 'pins.json' } }));
    const jars = () => nativePackages(dir).flatMap((k) => k.android.maven.map((m) => m.name));
    assert.deepEqual(jars(), ['x.jar']);
    assert.equal(nativePackages(dir), nativePackages(dir)); // kept while nothing changes
    write('node_modules/a/pins.json', pins('yy.jar')); // the list file (a documented form of android.maven)
    assert.deepEqual(jars(), ['yy.jar']);
    write('node_modules/a/package.json', pkgJson('a', { android: { maven: [{ file: 'x.jar', sha256: sha }] } })); // the dependency's package.json
    assert.deepEqual(jars(), ['x.jar']);
    write('node_modules/b/package.json', pkgJson('b', { ios: {} }));
    write('apps/web/package.json', JSON.stringify({ name: 'web', dependencies: { a: '1', b: '1' } })); // the app's package.json
    assert.deepEqual(nativePackages(dir).map((k) => k.name), ['a', 'b']);
    fs.rmSync(path.join(dir, '../../node_modules/a/x.jar')); // a named file gone
    assert.throws(() => nativePackages(dir), /^Error: a: package.json "next-native": ""android.maven"\[0\].file": x.jar does not exist/);
  });
});

/** An .aar (zipped) in node_modules/<pkg>/<name> with `files`, pinned by that package's package.json. */
function writeAar(dir: string, write: (rel: string, text: string) => void, pkg: string, name: string, files: Record<string, string>) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-aar-'));
  try {
    for (const [rel, text] of Object.entries({ 'classes.jar': 'jar', 'AndroidManifest.xml': `<manifest package="org.${pkg}" />`, ...files })) {
      fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
      fs.writeFileSync(path.join(tmp, rel), text);
    }
    const aar = path.join(dir, '../../node_modules', pkg, name);
    fs.mkdirSync(path.dirname(aar), { recursive: true });
    execFileSync('zip', ['-q', '-r', aar, '.'], { cwd: tmp });
    write(`node_modules/${pkg}/package.json`, pkgJson(pkg, { android: { maven: [{ file: name, sha256: createHash('sha256').update(fs.readFileSync(aar)).digest('hex') }] } }));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

test('Android packaging of .aars (build-direct): jni/ for every ABI built, one lib/<abi> name and one asset name per app, errors naming both owners', async () => {
  await withApp({ a: '1', b: '1' }, async (dir, write) => {
    const inputs = async () => androidPackageInputs(nativePackages(dir), path.join(dir, 'cache'), { app: { applicationId: 'dev.app', minSdk: 29 } });
    const shell = () => ({ 'arm64-v8a': { 'libnn.so': '/shell/libnn.so' } }); // next-native's own lib/<abi>
    writeAar(dir, write, 'a', 'a-1.aar', { 'jni/arm64-v8a/libjnidispatch.so': 'elf a', 'assets/a.txt': 'a' });
    writeAar(dir, write, 'b', 'b-1.aar', { 'jni/arm64-v8a/libb.so': 'elf b', 'assets/b.txt': 'b' });
    let { jni, assets } = await inputs();
    // fine: each package's libraries and assets join next-native's
    assert.deepEqual(Object.keys(addPackageLibs(shell(), jni, ['arm64-v8a'])['arm64-v8a']), ['libnn.so', 'libjnidispatch.so', 'libb.so']);
    const out = path.join(dir, 'stage'), bundle = path.join(dir, 'bundle');
    fs.mkdirSync(bundle);
    stage(out, { dexDirs: [], libs: {}, bundleDir: bundle, extraAssets: assets });
    assert.deepEqual(fs.readdirSync(path.join(out, 'assets')).sort(), ['a.txt', 'b.txt', 'nn']);
    // (a) an ABI the app builds that a package's jni/ lacks
    assert.throws(() => addPackageLibs(shell(), jni, ['arm64-v8a', 'x86_64']),
      /^Error: a \(a-1.aar\): jni\/ has no x86_64 libraries \(it has: arm64-v8a\): the app is built for arm64-v8a, x86_64$/);
    // (b) a library name next-native or another package has in lib/<abi>/ already
    writeAar(dir, write, 'b', 'b-2.aar', { 'jni/arm64-v8a/libjnidispatch.so': 'elf b', 'assets/b.txt': 'b' });
    ({ jni, assets } = await inputs());
    assert.throws(() => addPackageLibs(shell(), jni, ['arm64-v8a']),
      /^Error: b \(b-2.aar\): jni\/arm64-v8a\/libjnidispatch.so: a \(a-1.aar\) has lib\/arm64-v8a\/libjnidispatch.so already$/);
    writeAar(dir, write, 'b', 'b-3.aar', { 'jni/arm64-v8a/libnn.so': 'elf b', 'assets/b.txt': 'b' });
    ({ jni, assets } = await inputs());
    assert.throws(() => addPackageLibs(shell(), jni, ['arm64-v8a']), /^Error: b \(b-3.aar\): jni\/arm64-v8a\/libnn.so: next-native has lib\/arm64-v8a\/libnn.so already$/);
    // (c) an asset name next-native (assets/nn) or another package uses
    writeAar(dir, write, 'b', 'b-4.aar', { 'jni/arm64-v8a/libb.so': 'elf b', 'assets/nn/x.txt': 'b' });
    ({ assets } = await inputs());
    assert.throws(() => stage(out, { dexDirs: [], libs: {}, bundleDir: bundle, extraAssets: assets }), /^Error: b \(b-4.aar\): assets\/nn: next-native has assets\/nn already$/);
    writeAar(dir, write, 'b', 'b-5.aar', { 'jni/arm64-v8a/libb.so': 'elf b', 'assets/a.txt': 'b' });
    ({ assets } = await inputs());
    assert.throws(() => stage(out, { dexDirs: [], libs: {}, bundleDir: bundle, extraAssets: assets }), /^Error: b \(b-5.aar\): assets\/a.txt: a \(a-1.aar\) has assets\/a.txt already$/);
  });
});

test('iOS: a package framework named Lottie with the app\'s Lottie splash is an error naming the package (one module named Lottie per app)', { skip: macOnly }, async () => {
  const { treeSha256 } = await import('../../compiler/native-packages.ts');
  await withApp({ a: '1' }, async (dir, write) => {
    const xc = fakeXcframework(path.join(dir, '../../node_modules/a'), 'Lottie', [['ios-arm64', 'ios', undefined, 'static']]);
    write('node_modules/a/package.json', pkgJson('a', { ios: { frameworks: [{ file: 'Lottie.xcframework', sha256: treeSha256(xc) }] } }));
    const cache = path.join(dir, 'cache');
    await assert.rejects(iosPackageBuild(project(dir), 'device', cache, { lottie: true }),
      /^Error: a: framework Lottie: the app's Lottie \(its splash, a Lottie engine it depends on\) links next-native's own Lottie \(one module named Lottie per app\): drop the framework \(lottie-web \/ dotlottie-web draw on it\), or use a still splash$/);
    assert.deepEqual((await iosPackageBuild(project(dir), 'device', cache, { lottie: false }))?.frameworks.map((f) => [f.owner, f.name]), [['a', 'Lottie']]);
  });
});
