// CLI Android pieces that need no device: config defaults, output paths, the build hash, the bench report.
// Run: node --experimental-strip-types --no-warnings --test src/cli/test/android.test.ts
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { exportKey, signApkV2 } from '../../../android/scripts/apk-sign.mjs';
import { BASELINE_RULES, compileKotlin, expandProfile, kotlinCacheKeys, prebuiltArtifact, profgen, releaseDex, renderManifest } from '../../../android/scripts/build-direct.mjs';
import { bootBytecode } from '../../../android/scripts/js-engines.mjs';
import { checkJar, classProblem, expectedClasses } from '../../../android/scripts/jar-check.mjs';
import { findToolchain } from '../../../android/scripts/toolchain.mjs';
import { androidConfig, androidHash, androidPaths, buildAndroidShell } from '../android/build.ts';
import { report } from '../android/commands.ts';
import { loadProject } from '../project.ts';

function project(config: object) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-android-cli-'));
  fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify(config));
  return loadProject(dir);
}

test('Android platform discovery prefers an exact SDK, then .0, then the newest installed numeric minor', (t) => {
  const sdk = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-platforms-'));
  t.after(() => fs.rmSync(sdk, { recursive: true, force: true }));
  const install = (version: string) => {
    const dir = path.join(sdk, 'platforms', 'android-' + version);
    fs.mkdirSync(dir, { recursive: true });
    const jar = path.join(dir, 'android.jar');
    fs.writeFileSync(jar, version);
    return jar;
  };
  const env = { ANDROID_HOME: sdk, NN_TARGET_SDK: '37' };
  const platform = (version: number) => findToolchain(env, version).platform;
  for (const other of ['36', '38.0', '370.0', '37-ext22', '37.3-preview']) install(other);
  assert.equal(platform(37), null);
  const two = install('37.2');
  const zero = install('37.0');
  assert.equal(platform(37), zero);
  assert.equal(findToolchain(env).platform, zero);
  assert.equal(findToolchain({ ...env, NN_COMPILE_SDK: '37.2' }).platform, two);
  assert.equal(platform(37.1), null);
  fs.rmSync(zero);
  assert.equal(platform(37), two);
  const ten = install('37.10');
  assert.equal(platform(37), ten);
  assert.equal(findToolchain({ ...env, NN_COMPILE_SDK: '37.10' }).platform, ten);
  assert.equal(findToolchain({ ...env, NN_COMPILE_SDK: '37.0' }).platform, null);
  const exact = install('37');
  assert.equal(platform(37), exact);
});

test('release APK cache distinguishes test hooks and debuggable even with diagnostics enabled', (t) => {
  const p = project({ name: 'A', ios: { bundleId: 'a.b' } });
  t.after(() => fs.rmSync(p.dir, { recursive: true, force: true }));
  const hash = (hooks: string, debuggable: string) => androidHash(p, {
    config: 'release', bundleDir: null, aab: false,
    env: { NN_DIAGNOSTICS: '1', NN_TEST_HOOKS: hooks, NN_DEBUGGABLE: debuggable },
  });
  assert.equal(new Set([hash('0', '0'), hash('1', '0'), hash('0', '1'), hash('1', '1')]).size, 4);
});

test('android hash covers target SDK and platform contents even when the path stays the same', (t) => {
  const p = project({ name: 'A', ios: { bundleId: 'a.b' } });
  t.after(() => fs.rmSync(p.dir, { recursive: true, force: true }));
  const platform = path.join(p.dir, 'android.jar');
  const toolchain = { ...findToolchain(), platform };
  const hash = (target: string) => androidHash(p, { config: 'release', bundleDir: null, aab: false, toolchain, env: { NN_TARGET_SDK: target } });
  fs.writeFileSync(platform, 'a');
  const h = hash('36');
  assert.notEqual(hash('37'), h);
  fs.writeFileSync(platform, 'b');
  assert.notEqual(hash('36'), h);
});

test('Kotlin local and prebuilt keys follow the contents of android.jar across SDK installs and updates', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-kotlin-keys-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'Probe.kt');
  fs.writeFileSync(source, 'class Probe');
  const keys = (folder: string, contents: string) => {
    fs.mkdirSync(path.join(dir, folder), { recursive: true });
    const platform = path.join(dir, folder, 'android.jar');
    fs.writeFileSync(platform, contents);
    return kotlinCacheKeys({ platform, kotlinVersion: '2.2.20' }, { sources: [source] });
  };
  const a = keys('first', 'a');
  assert.deepEqual(keys('second', 'a'), a);
  const b = keys('first', 'b');
  assert.notEqual(a.key, b.key);
  assert.notEqual(a.pkey, b.pkey);
});

test('Kotlin rejects an SDK 37-only reference on 36 after a warm 37 build', async (t) => {
  const tc = findToolchain(process.env, 36);
  // Locate the second jar independently so the cache regression runs even if major SDK discovery fails.
  const sdk = tc.sdk;
  const newer = sdk && ['37.0', '37', '37.2'].map((v) => path.join(sdk, 'platforms', 'android-' + v, 'android.jar')).find(fs.existsSync);
  if (!tc.platform || !newer || !tc.javaHome || !tc.kotlinc || !tc.stdlib) return t.skip('needs SDK 36 and 37, JDK and kotlinc');
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-kotlin-sdk-'));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const source = path.join(cacheDir, 'Probe.kt');
  const options = { sources: [source], classpath: [tc.stdlib], cacheDir, name: 'kt-runtime' };
  const progress = process.env.NN_BUILD_PROGRESS;
  t.after(() => { if (progress === undefined) delete process.env.NN_BUILD_PROGRESS; else process.env.NN_BUILD_PROGRESS = progress; });
  process.env.NN_BUILD_PROGRESS = '1';
  const messages = t.mock.method(console, 'error', () => {});
  const sdk37 = { ...tc, platform: newer };
  fs.writeFileSync(source, 'class Probe { fun sdk() = android.os.Build.VERSION_CODES.CINNAMON_BUN }');
  await compileKotlin(sdk37, options);
  assert.equal((await compileKotlin(sdk37, options))?.cached, true);
  assert.deepEqual(messages.mock.calls.map((c) => c.arguments[0]), ['NN_RUNTIME_COMPILE']);
  await assert.rejects(compileKotlin(tc, options), /unresolved reference.*CINNAMON_BUN/i);
  assert.equal(messages.mock.callCount(), 2, 'the other SDK misses despite a warm runtime for 37');
});

test('android config: applicationId falls back to ios.bundleId; paths under .next-native/android', () => {
  const p = project({ name: 'Shop', ios: { bundleId: 'dev.nextnative.shop' } });
  assert.deepEqual(androidConfig(p), { applicationId: 'dev.nextnative.shop', minSdk: 29, versionCode: 1, versionName: '1.0', cleartextHosts: [] });
  assert.equal(androidPaths(p).apk('release'), path.join(p.dir, '.next-native/android/build/release/Shop-arm64-v8a.apk'));
  assert.equal(androidPaths(p).aab('debug'), path.join(p.dir, '.next-native/android/build/debug/Shop.aab'));
  const q = project({ name: 'Shop', ios: { bundleId: 'dev.nextnative.shop' }, android: { applicationId: 'com.example.shop', versionCode: 7 } });
  assert.equal(androidConfig(q).applicationId, 'com.example.shop');
  assert.equal(androidConfig(q).versionCode, 7);
});

test('android hash: changes with the config and the bundle, not with the project location', () => {
  const p = project({ name: 'A', ios: { bundleId: 'a.b' } });
  const bundle = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-android-bundle-'));
  fs.writeFileSync(path.join(bundle, 'manifest.json'), '{}');
  const h = androidHash(p, { config: 'release', bundleDir: bundle, aab: false });
  assert.equal(h, androidHash(p, { config: 'release', bundleDir: bundle, aab: false }));
  assert.notEqual(h, androidHash(p, { config: 'debug', bundleDir: bundle, aab: false }));
  fs.writeFileSync(path.join(bundle, 'manifest.json'), '{"v":1}');
  const h2 = androidHash(p, { config: 'release', bundleDir: bundle, aab: false });
  assert.notEqual(h, h2);
  // a prebuilt runtime directory (NN_PREBUILT_DIR) counts by its manifest unless this toolchain built it (same bytes)
  const pre = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-android-prebuilt-'));
  const tc = findToolchain();
  fs.mkdirSync(path.join(pre, 'android'));
  const manifest = (ndk: string | null) => fs.writeFileSync(path.join(pre, 'android/manifest.json'), JSON.stringify({ format: 'prebuilt-1', built: { ndk, kotlin: tc.kotlinVersion }, artifacts: [] }));
  manifest('0.0.1');
  assert.notEqual(h2, androidHash(p, { config: 'release', bundleDir: bundle, aab: false, env: { NN_PREBUILT_DIR: pre } }));
  manifest(tc.ndkVersion);
  assert.equal(h2, androidHash(p, { config: 'release', bundleDir: bundle, aab: false, env: { NN_PREBUILT_DIR: pre } }));
  assert.equal(h2, androidHash(p, { config: 'release', bundleDir: bundle, aab: false, env: { NN_PREBUILT_DIR: path.join(pre, 'none') } }));
});

test('android hash: changes with the baseline profile switch and whether profgen is found (release only)', () => {
  const p = project({ name: 'A', ios: { bundleId: 'a.b' } });
  const tc = findToolchain();
  const withProfgen = { ...tc, profgenJar: '/x/android.jar', profgenJavaHome: '/x/jbr' };
  const noProfgen = { ...tc, profgenJar: null, profgenJavaHome: null };
  const o = { config: 'release' as const, bundleDir: null, aab: false };
  const h = androidHash(p, { ...o, toolchain: withProfgen, env: { NN_BASELINE_PROFILE: '' } });
  assert.notEqual(h, androidHash(p, { ...o, toolchain: withProfgen, env: { NN_BASELINE_PROFILE: '0' } }), 'NN_BASELINE_PROFILE=0');
  assert.notEqual(h, androidHash(p, { ...o, toolchain: noProfgen, env: { NN_BASELINE_PROFILE: '' } }), 'no profgen');
  assert.equal(androidHash(p, { ...o, toolchain: withProfgen, env: { NN_BASELINE_PROFILE: '0' } }),
    androidHash(p, { ...o, toolchain: noProfgen, env: { NN_BASELINE_PROFILE: '' } }), 'both build without the profile');
  const d = { ...o, config: 'debug' as const };
  assert.equal(androidHash(p, { ...d, toolchain: withProfgen, env: { NN_BASELINE_PROFILE: '' } }),
    androidHash(p, { ...d, toolchain: noProfgen, env: { NN_BASELINE_PROFILE: '0' } }), 'debug has no profile either way');
});

test('manifest template: debug is debuggable with the cleartext config; release is profileable only for bench / test builds, cleartext only to listed hosts', () => {
  const o = { applicationId: 'dev.x', label: 'A & B', activity: 'dev.nextnative.runtime.MainActivity' };
  const debug = renderManifest({ ...o, config: 'debug' });
  const release = renderManifest({ ...o, config: 'release' });
  assert.match(debug, /package="dev\.x"/);
  assert.match(debug, /android:label="A &amp; B"/);
  assert.match(debug, /android:debuggable="true"/);
  assert.match(debug, /android:networkSecurityConfig="@xml\/nn_network_security"/);
  assert.match(debug, /android:scheme="nn-dev\.x"/);
  assert.doesNotMatch(release, /android:debuggable|android:networkSecurityConfig/);
  assert.doesNotMatch(release, /<profileable/, "an app's release build is not profileable (review-2)");
  assert.match(renderManifest({ ...o, config: 'release', profileable: true }), /<profileable android:shell="true" \/>/, "bench / test builds");
  assert.match(renderManifest({ ...o, config: 'release', cleartextHosts: ['192.168.1.5'] }), /android:networkSecurityConfig="@xml\/nn_network_security"/);
  // no backup and no Android 12+ device-to-device transfer (allowBackup="false" alone leaves the transfer on; review-2)
  for (const m of [debug, release]) {
    assert.match(m, /android:allowBackup="false"/);
    assert.match(m, /android:dataExtractionRules="@xml\/nn_data_extraction_rules"/);
  }
});

test("manifest template: one home screen icon; Go's shell starts NNGoLauncher with it (a start of the singleTask main activity closed the project above it)", async () => {
  const o = { applicationId: 'dev.x', label: 'X', activity: 'dev.nextnative.runtime.MainActivity', config: 'debug' };
  const icon = (m: string) => [...m.matchAll(/<activity\b[^>]*android:name="([^"]+)"(?:(?!<\/activity>)[\s\S])*?android\.intent\.category\.LAUNCHER/g)].map((x) => x[1]);
  assert.deepEqual(icon(renderManifest(o)), ['dev.nextnative.runtime.MainActivity']);
  const go = renderManifest({ ...o, launcher: 'dev.nextnative.dev.NNGoLauncher' });
  assert.deepEqual(icon(go), ['dev.nextnative.dev.NNGoLauncher']);
  assert.match(go, /android:name="dev\.nextnative\.runtime\.MainActivity"[\s\S]*?android:launchMode="singleTask"[\s\S]*?android:scheme="nn-dev\.x"/, 'Go\'s home keeps its links');
  assert.throws(() => renderManifest({ ...o, launcher: 'a b' }), /launcher "a b" is not a class name/);
  // the shell's env (go/shell/build.ts NN_GO_SHELL)
  const { androidManifestEnv } = await import('../android/build.ts');
  const p = loadProject(path.join(import.meta.dirname, '../../../go/shell'));
  const saved = process.env.NN_GO_SHELL;
  try {
    delete process.env.NN_GO_SHELL;
    assert.equal(androidManifestEnv(p).NN_LAUNCHER, undefined);
    process.env.NN_GO_SHELL = '1';
    assert.equal(androidManifestEnv(p).NN_LAUNCHER, 'dev.nextnative.dev.NNGoLauncher');
    assert.match(androidManifestEnv(p).NN_MANIFEST_APPLICATION ?? '', /dev\.nextnative\.dev\.NNGoProject/);
  } finally {
    if (saved === undefined) delete process.env.NN_GO_SHELL; else process.env.NN_GO_SHELL = saved;
  }
});

test('APK Signature Scheme v2 in Node: apksigner verifies it', (t) => {
  const tc = findToolchain();
  if (!tc.java || !tc.apksignerJar || !fs.existsSync(tc.keystore) || !tc.zipalign || !tc.platform) return t.skip('no JDK, build-tools or debug keystore');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-sign-'));
  // a minimal APK (aapt2's manifest and a 2.5 MiB entry: more than one 1 MiB digest chunk), aligned
  fs.writeFileSync(path.join(dir, 'm.xml'), '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="dev.nextnative.signtest"><application /></manifest>');
  execFileSync(tc.aapt2, ['link', '-o', path.join(dir, 'u.zip'), '-I', tc.platform, '--manifest', path.join(dir, 'm.xml'), '--min-sdk-version', '29', '--target-sdk-version', '36']);
  fs.writeFileSync(path.join(dir, 'b.bin'), Buffer.alloc(2.5 * 1024 * 1024, 7));
  execFileSync('zip', ['-q', '-X', '-0', path.join(dir, 'u.zip'), 'b.bin'], { cwd: dir });
  execFileSync(tc.zipalign, ['-f', '4', path.join(dir, 'u.zip'), path.join(dir, 'aligned.zip')]);
  const key = exportKey(tc.java, dir, { ks: tc.keystore, pass: 'android', alias: 'androiddebugkey', keyPass: 'android' });
  signApkV2(path.join(dir, 'aligned.zip'), path.join(dir, 'signed.apk'), key);
  assert.equal((fs.statSync(path.join(dir, `signing-${fs.readdirSync(dir).find((d) => d.startsWith('signing-'))!.slice(8)}`, 'key.p8.pem')).mode & 0o777), 0o600); // (encrypted: build-scripts-security.test.ts)
  const out = execFileSync(tc.java, ['-jar', tc.apksignerJar, 'verify', '-v', '--min-sdk-version', '29', path.join(dir, 'signed.apk')], { encoding: 'utf8' });
  assert.match(out, /Verified using v2 scheme \(APK Signature Scheme v2\): true/);
  assert.throws(() => signApkV2(path.join(dir, 'signed.apk'), path.join(dir, 'again.apk'), key), /already signed/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('bench report: EMULATOR label, gaps to the floor, sizes', () => {
  const s = (median: number) => ({ n: 30, median, p90: median + 10, stdev: 5 });
  const pkg = (ttfd: number, pss: number) => ({ art: { after: 'speed-profile' }, fullyDrawnMs: s(ttfd), totalTime: s(ttfd), requestedToContentMs: s(ttfd - 5), totalPssMiB: s(pss), islandsReadyMs: null });
  const md = report({
    date: '2026-10-08T10:00:00.000Z', device: { model: 'sdk_gphone16k_arm64', sdk: '37', emulator: true }, pkg: 'dev.nextnative.demo',
    size: { fileMB: 4.2, allDeflated9MB: 2.1, bundle: { downloadMB: 2.0 } }, expoSizes: { 'expo.apk': { fileMB: 22.7, allDeflated9MB: 10.6, bundle: { downloadMB: 10.4 } } },
    launch: { byPkg: { 'dev.nextnative.bench.floor': pkg(95, 20), 'dev.nextnative.demo': pkg(110, 28) }, host: { loadavgStart: [3], loadavgEnd: [4] },
      device: { model: 'x', sdk: '37', emulator: true }, config: { compile: 'speed-profile' } },
  });
  assert.match(md, /EMULATOR/);
  assert.match(md, /TTFD 15 ms/);
  assert.match(md, /PSS 8 MiB/);
  assert.match(md, /\| dev\.nextnative\.demo \(next-native\) \| 4\.2 \| 2\.1 \| 2 \|/);
});

test('baseline profile rules: valid lines, each naming a runtime package that exists', () => {
  const kotlin = path.join(path.dirname(BASELINE_RULES), 'kotlin');
  const lines = fs.readFileSync(BASELINE_RULES, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  assert.ok(lines.length > 10);
  for (const l of lines) {
    const m = /^(?:[HSP]+)?L([\w/*]+?)(?:\/\*\*)?;(?:->\*\*\(\*\*\)\*\*)?$/.exec(l);
    assert.ok(m, `rule ${l}: [HSP]L<package>/**; or with ->**(**)**`);
    if (m[1].startsWith('dev/nextnative/')) assert.ok(fs.existsSync(path.join(kotlin, m[1])), `rule ${l}: no runtime/kotlin/${m[1]}`);
  }
});

test('NNProfgen compiles and parses two dex files with either Studio API (JDK only)', (t) => {
  const home = findToolchain().javaHome;
  if (!home) return t.skip('no JDK');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-profgen-api-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const driver = path.resolve(path.dirname(BASELINE_RULES), '../scripts/profgen/NNProfgen.java');
  for (const name of ['classes.dex', 'classes2.dex']) fs.writeFileSync(path.join(dir, name), '');
  fs.writeFileSync(path.join(dir, 'Probe.java'), `class Probe {
    public static void main(String[] args) throws Exception {
      var dex = NNProfgen.dexes(args, 0);
      if (dex.size() != 2 || dex.get(0).getDexChecksum() != 0 || dex.get(1).getDexChecksum() != 1) throw new AssertionError();
    }
  }`);
  for (const modern of [false, true]) {
    const stubs = [
      'interface Diagnostics { void error(String message); }',
      'class ProfgenUtilsKt { public static void expandWildcards(String a, String b, Collection<String> c, Diagnostics d) {} }',
      'class HumanReadableProfile {}',
      'class HumanReadableProfileKt { public static HumanReadableProfile HumanReadableProfile(File f, Diagnostics d) { return null; } }',
      'class ObfuscationMap { public static ObfuscationMap Companion; public ObfuscationMap getEmpty() { return null; } }',
      'interface ArtProfile { Map<DexFile, DexFileData> getProfileData(); }',
      'interface DexFileData { Set<Integer> getTypeIndexes(); Set<Integer> getClassIndexes(); Map<Integer, Object> getMethods(); }',
      'interface ArtProfileDexMetadata { ArtProfile getProfile(); Map<Integer, File> getDexMetadata(); }',
      'enum ArtProfileSerializer { V0_1_0_P, METADATA_0_0_2, V0_1_5_S }',
      `class ArtProfileKt {
        public static ArtProfileDexMetadata buildArtProfileWithDexMetadata(HumanReadableProfile h, ObfuscationMap m, List<DexFile> d, String s, File f) { return null; }
        public static ArtProfile ArtProfile(HumanReadableProfile h, ObfuscationMap m, List<DexFile> d, String s) { return null; }
        public static ArtProfile ArtProfile(File f) { return null; }
        public static void save(ArtProfile p, File f, ArtProfileSerializer s) {}
      }`,
      `record DexFile(long getDexChecksum) { ${modern ? 'public int getDexIndex() { return 0; }' : 'public String getName() { return ""; }'} }`,
      modern ? 'class DexFileParserKt { public static List<DexFile> parseDexFiles(byte[] b, int i) { return List.of(new DexFile(i)); } }'
        : 'class DexFileParserKt { public static DexFile parseDexFile(byte[] b, String s) { return new DexFile(List.of("classes.dex","classes2.dex").indexOf(s)); } }',
    ].map((source) => {
      const file = source.split(/[ (]/)[1] + '.java';
      fs.writeFileSync(path.join(dir, file), 'package com.android.tools.profgen; import java.io.*; import java.util.*; public ' + source);
      return file;
    });
    execFileSync(path.join(home, 'bin/javac'), ['-sourcepath', '', '-d', '.', ...stubs, driver, 'Probe.java'], { cwd: dir });
    execFileSync(path.join(home, 'bin/java'), ['-cp', '.', 'Probe', 'classes.dex', 'classes2.dex'], { cwd: dir });
  }
});

test('release APK cache rejects an empty .dm even with a matching stamp', async (t) => {
  const p = project({ name: 'Profgen', ios: { bundleId: 'dev.nextnative.kit.profgen' } });
  t.after(() => fs.rmSync(p.dir, { recursive: true, force: true }));
  p.nativeUse = { calls: () => false, barcode: false, camera: false, review: false };
  const apk = path.join(p.dir, 'app.apk');
  const dm = path.join(p.dir, 'app.dm');
  // Satisfy toolchain discovery without Studio. Stop at buildEnv on a cache miss.
  fs.mkdirSync(path.join(p.dir, 'bin'));
  fs.writeFileSync(path.join(p.dir, 'bin', process.platform === 'win32' ? 'javac.exe' : 'javac'), '');
  fs.writeFileSync(path.join(p.dir, 'release'), 'JAVA_VERSION="21"');
  fs.writeFileSync(apk, 'apk');
  const env = { NN_PREBUILT: '0', NN_SHELL: 'runtime', NN_BASELINE_PROFILE: '1', NN_PROFGEN_JAR: apk, NN_PROFGEN_JAVA_HOME: p.dir };
  const options = { config: 'release' as const, bundleDir: null, aab: false, verbose: false, apk, env, extraKotlin: [],
    buildEnv: async () => { throw new Error('rebuilding'); } };
  fs.writeFileSync(apk + '.nnhash', androidHash(p, options));
  fs.writeFileSync(dm, 'metadata');
  assert.equal((await buildAndroidShell(p, options)).cached, true);
  fs.truncateSync(dm);
  await assert.rejects(buildAndroidShell(p, options), /rebuilding/);
  env.NN_BASELINE_PROFILE = '0';
  fs.writeFileSync(apk + '.nnhash', androidHash(p, options));
  await assert.rejects(buildAndroidShell(p, options), /rebuilding/);
  fs.rmSync(dm);
  assert.equal((await buildAndroidShell(p, options)).cached, true);
});

test('profgen driver picks up restored and replaced ASM jars', { skip: process.platform === 'win32' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-profgen-asm-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tc = { profgenJar: path.join(dir, 'android.jar'), profgenJavaHome: dir };
  fs.mkdirSync(path.join(dir, 'com/android/tools/profgen'), { recursive: true });
  execFileSync('zip', ['-q', tc.profgenJar, 'com/android/tools/profgen/'], { cwd: dir });
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.writeFileSync(path.join(dir, 'bin/javac'), '#!/bin/sh\ntouch "$5/NNProfgen.class"', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'bin/java'), '#!/bin/sh\ncat "${4%%:*}/org/objectweb/asm/probe" 2>/dev/null || echo missing', { mode: 0o755 });
  const probe = 'org/objectweb/asm/probe';
  fs.mkdirSync(path.dirname(path.join(dir, probe)), { recursive: true });
  const read = () => profgen(tc, dir, []);
  assert.equal(await read(), 'missing\n');
  for (const value of ['one', 'two']) {
    fs.writeFileSync(path.join(dir, probe), value);
    execFileSync('zip', ['-q', '-0', 'asm-9.6.jar', probe], { cwd: dir });
    fs.utimesSync(path.join(dir, 'asm-9.6.jar'), 1, 1); // same name, size and mtime
    assert.equal(await read(), value);
  }
});

test('profgen failures discard partial output, warn once and reuse the plain R8 cache', { skip: process.platform === 'win32' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-profgen-fallback-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const script = (name: string, text: string) => fs.writeFileSync(path.join(bin, name), '#!/bin/sh\n' + text, { mode: 0o755 });
  script('r8', 'while [ "$1" != --output ]; do shift || exit 1; done; echo dex > "$2/classes.dex"');
  script('java', `if [ "$6" = expand ]; then echo rules > "$8"; exit 0; fi
    mkdir "$8"; echo partial > "$8/baseline.prof"
    echo "unknown API" >&2; echo "    at stack.frame" >&2; exit 1`);
  const profgenJar = path.join(dir, 'android.jar');
  fs.mkdirSync(path.join(dir, 'com/android/tools/profgen'), { recursive: true });
  execFileSync('zip', ['-q', profgenJar, 'com/android/tools/profgen/'], { cwd: dir });
  const tc = { java: path.join(bin, 'r8'), d8jar: dir, platform: dir, platformHash: 'sdk', buildTools: dir, profgenJar, profgenJavaHome: dir };
  const inputs = { jars: [], rules: [], minSdk: 29, cacheDir: dir };
  const messages = t.mock.method(console, 'error', () => {});
  const plain = await releaseDex(tc, inputs, [BASELINE_RULES]); // no javac
  assert.equal(plain.profileDir, null);
  assert.ok(!fs.readdirSync(dir).some((f) => /^(profgen|profile)-/.test(f)));
  assert.equal(messages.mock.callCount(), 1);
  assert.match(messages.mock.calls[0].arguments[0], /javac.*ENOENT/);
  script('javac', 'echo driver > "$5/NNProfgen.class"'); // now fails after R8
  const result = await releaseDex(tc, inputs, [BASELINE_RULES]);
  assert.deepEqual(result, { ...plain, cached: true });
  assert.deepEqual(await releaseDex(tc, inputs, []), result);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('r8-') || f.includes('.tmp')), [path.basename(result.dir)]);
  assert.equal(messages.mock.callCount(), 2);
  assert.match(messages.mock.calls[1].arguments[0], /^.*unknown API.*app starts a little slower the first times\.$/);
});

test('baseline profile: profgen expands wildcards and writes the 0.1.0 profile, its metadata and the 0.1.5 dm', async (t) => {
  const tc = findToolchain();
  if (!tc.profgenJar || !tc.profgenJavaHome || !tc.d8jar || !tc.platform) return t.skip('no Android Studio (profgen) or build-tools');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-profgen-'));
  fs.mkdirSync(path.join(dir, 'src/dev/nn/t'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/dev/nn/t/A.java'), 'package dev.nn.t; public class A { public static int f(int x) { return x + 1; } public String g() { return "g"; } }');
  fs.writeFileSync(path.join(dir, 'src/dev/nn/t/B.java'), 'package dev.nn.t; public class B { public static void h() {} }');
  execFileSync(path.join(tc.profgenJavaHome, 'bin/javac'), ['--release', '11', '-d', path.join(dir, 'classes'), path.join(dir, 'src/dev/nn/t/A.java'), path.join(dir, 'src/dev/nn/t/B.java')]);
  execFileSync('zip', ['-q', '-r', path.join(dir, 'p.jar'), '.'], { cwd: path.join(dir, 'classes') });
  execFileSync(tc.java!, ['-cp', tc.d8jar, 'com.android.tools.r8.D8', '--release', '--min-api', '29', '--lib', tc.platform, '--output', dir, path.join(dir, 'p.jar')]);
  fs.writeFileSync(path.join(dir, 'rules.txt'), '# a comment\nHSPLdev/nn/t/A;->**(**)**\nLdev/nn/t/**;\n');
  const expanded = await expandProfile(tc, { rules: [path.join(dir, 'rules.txt')], jars: [path.join(dir, 'p.jar')], cacheDir: dir });
  const text = fs.readFileSync(expanded, 'utf8');
  assert.match(text, /^HSPLdev\/nn\/t\/A;->f\(I\)I$/m);
  assert.match(text, /^HSPLdev\/nn\/t\/A;->g\(\)Ljava\/lang\/String;$/m);
  assert.match(text, /^Ldev\/nn\/t\/B;$/m);
  assert.doesNotMatch(text, /B;->h/);
  const out = path.join(dir, 'profile');
  await profgen(tc, dir, ['compile', expanded, out, path.join(dir, 'classes.dex')]);
  assert.equal(fs.readFileSync(path.join(out, 'baseline.prof')).subarray(0, 8).toString('latin1'), 'pro\x00010\x00');
  assert.equal(fs.readFileSync(path.join(out, 'baseline.profm')).subarray(0, 8).toString('latin1'), 'prm\x00002\x00');
  assert.equal(fs.readFileSync(path.join(out, 'art-profile.prof')).subarray(0, 8).toString('latin1'), 'pro\x00015\x00');
  const dm = execFileSync('unzip', ['-l', path.join(out, 'dm/0/base.apk.dm')], { encoding: 'utf8' });
  assert.match(dm, /primary\.prof\b/);
  assert.equal(execFileSync('unzip', ['-p', path.join(out, 'dm/0/base.apk.dm'), 'primary.prof']).subarray(0, 8).toString('latin1'), 'pro\x00015\x00');
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A class file: this/super, no members, the given class attributes; `utf8` extra constant pool strings. */
function classFile(name: string, utf8: string[], attributes: [number, Buffer][]) {
  const pool: Buffer[] = [];
  const u = (t: string) => { const b = Buffer.from(t, 'latin1'); const h = Buffer.alloc(3); h[0] = 1; h.writeUInt16BE(b.length, 1); pool.push(Buffer.concat([h, b])); return pool.length; };
  const c = (i: number) => { const b = Buffer.alloc(3); b[0] = 7; b.writeUInt16BE(i, 1); pool.push(b); return pool.length; };
  const self = c(u(name));
  const sup = c(u('java/lang/Object'));
  const extra = utf8.map(u);
  const head = Buffer.alloc(10); head.writeUInt32BE(0xcafebabe, 0); head.writeUInt16BE(55, 6); head.writeUInt16BE(pool.length + 1, 8);
  const mid = Buffer.alloc(12); mid.writeUInt16BE(0x31, 0); mid.writeUInt16BE(self, 2); mid.writeUInt16BE(sup, 4);
  const attrs = attributes.map(([nameIndex, value]) => { const h = Buffer.alloc(6); h.writeUInt16BE(extra[nameIndex], 0); h.writeUInt32BE(value.length, 2); return Buffer.concat([h, value]); });
  const count = Buffer.alloc(2); count.writeUInt16BE(attrs.length, 0);
  return Buffer.concat([head, ...pool, mid.subarray(0, 12), count, ...attrs]);
}

test('jar-check: a kotlinc-shaped class passes; the empty, truncated and metadata-less ones do not; a jar lacking a class fails', () => {
  const good = classFile('a/A', ['SourceFile', 'A.kt', 'Lkotlin/Metadata;'], [[0, Buffer.from([0, 0])]]);
  assert.equal(classProblem(good), null);
  // the 90-byte NNGridCpp$Companion.class kotlinc wrote under load
  assert.match(classProblem(classFile('dev/nextnative/dom/NNGridCpp$Companion', [], []))!, /no attributes/);
  assert.match(classProblem(good.subarray(0, good.length - 3))!, /truncated|left/);
  assert.match(classProblem(classFile('a/A', ['SourceFile', 'A.kt'], [[0, Buffer.from([0, 0])]]))!, /Metadata/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-jar-check-'));
  fs.mkdirSync(path.join(dir, 'a'));
  fs.writeFileSync(path.join(dir, 'a/A.class'), good);
  fs.writeFileSync(path.join(dir, 'A.kt'), 'package a\n\nclass A {\n  class Nested\n}\ninternal object B\n');
  execFileSync('zip', ['-q', path.join(dir, 'x.jar'), 'a/A.class'], { cwd: dir });
  assert.deepEqual(expectedClasses([path.join(dir, 'A.kt')]), ['a/A', 'a/B']);
  assert.deepEqual(checkJar(path.join(dir, 'x.jar'), { expect: ['a/A'] }), []);
  assert.deepEqual(checkJar(path.join(dir, 'x.jar'), { expect: ['a/A', 'a/B'] }), ['missing a/B.class']);
  fs.writeFileSync(path.join(dir, 'cut.jar'), fs.readFileSync(path.join(dir, 'x.jar')).subarray(0, 40));
  assert.match(checkJar(path.join(dir, 'cut.jar'))[0], /truncated|central directory/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('renameInPlace: Windows retries EPERM / EACCES / EBUSY (a scanner holds a file inside), other hosts and errors throw at once', async () => {
  const { renameInPlace } = await import('../../../android/scripts/toolchain.mjs');
  const failing = (codes: string[]) => {
    const calls: string[] = [];
    return { calls, rename: (from: string, to: string) => { calls.push(`${from}>${to}`); const code = codes.shift(); if (code) throw Object.assign(new Error(code), { code }); } };
  };
  const waits: number[] = [];
  const r = failing(['EPERM', 'EBUSY', 'EACCES']);
  renameInPlace('a.tmp', 'a', { platform: 'win32', rename: r.rename, wait: (ms: number) => waits.push(ms) });
  assert.equal(r.calls.length, 4);
  assert.deepEqual(waits, [50, 100, 200], 'backs off');
  assert.throws(() => renameInPlace('a.tmp', 'a', { platform: 'darwin', rename: failing(['EPERM']).rename, wait: () => {} }), /EPERM/, 'not on macOS / Linux');
  assert.throws(() => renameInPlace('a.tmp', 'a', { platform: 'win32', rename: failing(['ENOENT']).rename, wait: () => {} }), /ENOENT/, 'other errors');
  const stuck = failing(Array(100).fill('EPERM'));
  assert.throws(() => renameInPlace('a.tmp', 'a', { platform: 'win32', rename: stuck.rename, wait: () => {}, limitMs: 3000 }), /EPERM/, 'gives up after limitMs');
  assert.ok(stuck.calls.length < 10);
});

test('Hermes skips inlining only for explicit web entries and invalidates cached bytecode when their role changes', async (t) => {
  const { bytecodeBundle } = await import('../../../android/scripts/js-engines.mjs');
  const { hashFiles, listFiles } = await import('../../../android/scripts/build-direct.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-bytecode-web-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const bundleDir = path.join(tmp, 'bundle'), outDir = path.join(tmp, 'work'), hermesc = path.join(tmp, 'hermesc');
  fs.mkdirSync(path.join(bundleDir, 'islands'), { recursive: true });
  fs.writeFileSync(hermesc, '');
  const registry = { editor: 'islands/editor.js', chart: 'islands/chart.js', util: 'islands/chart.js', auto: 'islands/auto.js', root: 'islands.js' };
  for (const file of Object.values(registry)) fs.writeFileSync(path.join(bundleDir, file), 'exports.value = 42;');
  const build = async (editor: string) => {
    const web = { modules: { editor, chart: 'use web', root: 'use web', auto: 'document.createElement' } };
    fs.writeFileSync(path.join(bundleDir, 'manifest.json'), JSON.stringify({ islands: 'islands.js', registry, web }));
    const run = async (_tool: string, args: string[]) => {
      assert.ok(args.includes('-g1') && args.includes('-O'));
      fs.writeFileSync(args[args.indexOf('-out') + 1], args.includes('-fno-inline') ? 'compact' : 'normal');
    };
    return bytecodeBundle({ engine: 'hermes', bundleDir, outDir, cacheDir: tmp, run, hashFiles, listFiles, hermesc });
  };
  const output = (file: string) => fs.readFileSync(path.join(outDir, 'bundle-hermes', file.replace(/\.js$/, '.hbc')), 'utf8');
  await build('use web');
  assert.equal(output(registry.editor), 'compact');
  for (const file of [registry.root, registry.chart, registry.auto]) assert.equal(output(file), 'normal');
  assert.equal((await build('use web'))?.cached, true);
  assert.equal((await build('on error'))?.cached, false);
  assert.equal(output(registry.editor), 'normal');
});

test('bytecodeBundle on Windows: the copied bundle files follow a new manifest.json / route although the scripts (the key) did not change', async () => {
  const { bytecodeBundle } = await import('../../../android/scripts/js-engines.mjs');
  const { hashFiles, listFiles } = await import('../../../android/scripts/build-direct.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-bytecode-win-'));
  try {
    const bundleDir = path.join(tmp, 'bundle'), outDir = path.join(tmp, 'work');
    fs.mkdirSync(path.join(bundleDir, 'routes'), { recursive: true });
    fs.writeFileSync(path.join(bundleDir, 'islands.js'), 'var a = 1;');
    const hermesc = path.join(tmp, 'hermesc');
    fs.writeFileSync(hermesc, '');
    let compiles = 0;
    const run = async (_tool: string, args: string[]) => { compiles++; fs.writeFileSync(args[args.indexOf('-out') + 1], 'HBC'); };
    const build = (route: string) => {
      fs.writeFileSync(path.join(bundleDir, 'manifest.json'), JSON.stringify({ islands: 'islands.js', routes: { '/': route } }));
      return bytecodeBundle({ engine: 'hermes', bundleDir, outDir, cacheDir: tmp, run, hashFiles, listFiles, hermesc, win: true });
    };
    await build('routes\\index.rsc');
    const second = await build('routes/index.rsc');
    assert.equal(compiles, 1, 'hermesc runs only for new scripts');
    assert.equal(second?.cached, true);
    assert.match(fs.readFileSync(path.join(outDir, 'bundle-hermes', 'manifest.json'), 'utf8'), /"routes\/index\.rsc"/, 'the copy is the new manifest');
    assert.ok(!fs.lstatSync(path.join(outDir, 'bundle-hermes', 'manifest.json')).isSymbolicLink());
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

for (const win of process.platform === 'win32' ? [true] : [false, true]) {
  test('bytecodeBundle: a warm APK contains exactly the current routes (' + (win ? 'Windows copies' : 'symlinks') + ')', async () => {
    const { bytecodeBundle } = await import('../../../android/scripts/js-engines.mjs');
    const { hashFiles, listFiles, stage, zipFiles, STORED_SUFFIXES } = await import('../../../android/scripts/build-direct.mjs');
    const { unzipTo, zipAdd } = await import('../../../android/scripts/zip.mjs');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-bytecode-routes-'));
    try {
      const bundleDir = path.join(tmp, 'bundle'), outDir = path.join(tmp, 'work'), stageDir = path.join(tmp, 'stage');
      const routes = path.join(bundleDir, 'routes'), hermesc = path.join(tmp, 'hermesc');
      fs.mkdirSync(routes, { recursive: true });
      fs.writeFileSync(hermesc, '');
      fs.writeFileSync(path.join(bundleDir, 'islands.js'), 'var a = 1;');
      let compiles = 0;
      const run = async (_tool: string, args: string[]) => { compiles++; fs.writeFileSync(args[args.indexOf('-out') + 1], 'HBC'); };
      const build = async (label: string, compile = run) => {
        const names = fs.readdirSync(routes).sort();
        const manifest = JSON.stringify({ islands: 'islands.js', routes: Object.fromEntries(names.map(n => ['/' + n.split('.')[0], 'routes/' + n])) });
        fs.writeFileSync(path.join(bundleDir, 'manifest.json'), manifest);
        const result = await bytecodeBundle({ engine: 'hermes', bundleDir, outDir, cacheDir: tmp, run: compile, hashFiles, listFiles, hermesc, win });
        assert.ok(result);
        stage(stageDir, { dexDirs: [], libs: {}, bundleDir: result.dir });
        const apk = path.join(tmp, label + '.apk'), out = path.join(tmp, label), zip = win ? zipAdd : zipFiles;
        const patterns = STORED_SUFFIXES.map(s => '*' + s);
        await zip(apk, stageDir, ['assets'], { level: 0, include: patterns });
        await zip(apk, stageDir, ['assets'], { level: 9, exclude: patterns });
        unzipTo(apk, out);
        const nn = path.join(out, 'assets', 'nn');
        assert.equal(fs.readFileSync(path.join(nn, 'manifest.json'), 'utf8'), manifest);
        assert.equal(fs.readFileSync(path.join(nn, 'islands.hbc'), 'utf8'), 'HBC');
        const packed = path.join(nn, 'routes');
        assert.deepEqual(fs.existsSync(packed) ? fs.readdirSync(packed).sort() : [], names, label);
        for (const n of names) assert.deepEqual(fs.readFileSync(path.join(packed, n)), fs.readFileSync(path.join(routes, n)));
        return result.cached;
      };
      fs.writeFileSync(path.join(routes, 'old.rsc'), 'v1');
      assert.equal(await build('cold'), false);
      fs.writeFileSync(path.join(routes, 'old.rsc'), 'v2');
      assert.equal(await build('edit'), true);
      assert.equal(compiles, 1);
      fs.renameSync(path.join(routes, 'old.rsc'), path.join(routes, 'new.rsc'));
      await build('rename');
      assert.equal(await build('repeat'), true);
      fs.writeFileSync(path.join(routes, 'big.rscz'), 'extra');
      await build('add');
      fs.unlinkSync(path.join(routes, 'new.rsc'));
      await build('delete');
      // Reverting a failed build must not reuse the stamp of the tree it replaced.
      const script = path.join(bundleDir, 'islands.js');
      fs.writeFileSync(script, 'broken');
      await assert.rejects(build('broken', async () => { throw new Error('compiler failed'); }), /compiler failed/);
      fs.writeFileSync(script, 'var a = 1;');
      assert.equal(await build('reverted'), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

test('windowsPathLimit: Windows stops before aapt2 when a path reaches 260 characters (aapt2 skips such resources silently)', async () => {
  const { windowsPathLimit } = await import('../../../android/scripts/build-direct.mjs');
  const deep = 'C:\\' + 'a'.repeat(200) + '\\.next-native\\android\\build\\release\\.work-app\\res-gen\\xml\\nn_data_extraction_rules.xml';
  assert.equal(windowsPathLimit(['C:\\src\\app\\x.xml', deep], 'darwin'), null, 'macOS / Linux: no limit');
  assert.equal(windowsPathLimit(['C:\\src\\app\\x.xml'], 'win32'), null);
  const m = windowsPathLimit(['C:\\src\\app\\x.xml', deep], 'win32')!;
  assert.match(m, new RegExp(`paths of up to ${deep.length} characters`));
  assert.match(m, new RegExp(`at least ${deep.length - 259} characters shorter`));
});

test('prebuilt runtime (NN_PREBUILT_DIR): taken by name + key and sha256; a Kotlin jar only for a kotlinc at least as new; else source', () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-prebuilt-'));
  const dir = path.join(top, 'android'); // NN_PREBUILT_DIR's Android half (iOS's: <dir>/ios)
  fs.mkdirSync(dir);
  const put = (file: string, text: string) => { fs.writeFileSync(path.join(dir, file), text); return createHash('sha256').update(text).digest('hex'); };
  const artifacts = [
    { name: 'libnn-arm64-v8a', key: 'k1', file: 'libnn-k1-arm64-v8a.so', sha256: put('libnn-k1-arm64-v8a.so', 'elf'), built: { ndk: '27.1.12297006' } },
    { name: 'kt-runtime', key: 'k2', file: 'kt-runtime-release-k2.jar', sha256: put('kt-runtime-release-k2.jar', 'jar'), built: { kotlin: '2.2.20-release-333' } },
    { name: 'libjsi-arm64-v8a', key: 'k3', file: 'libjsi-k3-arm64-v8a.so', sha256: 'f'.repeat(64), built: { ndk: '27.1.12297006' } },
  ];
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ format: 'prebuilt-1', artifacts }));
  fs.writeFileSync(path.join(dir, 'libjsi-k3-arm64-v8a.so'), 'changed');
  assert.equal(prebuiltArtifact('libnn-arm64-v8a', 'k1', { dir: top }), path.join(dir, 'libnn-k1-arm64-v8a.so'));
  assert.equal(prebuiltArtifact('libnn-arm64-v8a', 'other', { dir: top }), null); // other sources or flags
  assert.equal(prebuiltArtifact('libnn-x86_64', 'k1', { dir: top }), null);
  assert.equal(prebuiltArtifact('libjsi-arm64-v8a', 'k3', { dir: top }), null); // sha256 does not hold
  assert.equal(prebuiltArtifact('kt-runtime', 'k2', { dir: top, kotlinVersion: '2.2.20-release-333' }), path.join(dir, 'kt-runtime-release-k2.jar'));
  assert.equal(prebuiltArtifact('kt-runtime', 'k2', { dir: top, kotlinVersion: '2.3.0-release-1' }), path.join(dir, 'kt-runtime-release-k2.jar'));
  assert.equal(prebuiltArtifact('kt-runtime', 'k2', { dir: top, kotlinVersion: '2.2.10-release-1' }), null); // older kotlinc / stdlib
  assert.equal(prebuiltArtifact('kt-runtime', 'k2', { dir: top, kotlinVersion: null }), null);
  assert.equal(prebuiltArtifact('kt-runtime', 'k2', { dir: '' }), null);
  assert.equal(prebuiltArtifact('libnn-arm64-v8a', 'k1', { dir }), null, 'the folder itself is not read: <dir>/android is');
});

test('Hermes compiles the literal Kotlin boot scripts once for all ABIs', async t => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-boot-'));
  t.after(() => fs.rmSync(cache, { recursive: true, force: true }));
  const built: string[] = [];
  const compile = async (command: string, args: string[], { cwd }: { cwd: string }) => {
    assert.equal(command, 'pinned-hermesc');
    assert.ok(args.includes('-emit-binary') && args.includes('-O'));
    const name = path.basename(args.at(-1)!, '.js');
    const kt = fs.readFileSync(new URL('../../../android/runtime/kotlin/dev/nextnative/js/' + name + '.kt', import.meta.url), 'utf8');
    const js = fs.readFileSync(path.join(cwd, name + '.js'), 'utf8');
    assert.ok(js.length > 100 && kt.replaceAll('\r\n', '\n').includes('const val BOOT = """' + js + '"""'));
    fs.writeFileSync(path.join(cwd, args[args.indexOf('-out') + 1]), Buffer.from([255, 0, built.length]));
    built.push(name);
  };
  const file = await bootBytecode(cache, 'pinned-hermesc', compile);
  assert.equal(await bootBytecode(cache, 'pinned-hermesc', compile), file);
  assert.deepEqual(built, ['NNPolyfills', 'NNIntl']);
  const c = fs.readFileSync(file, 'utf8');
  for (const [i, name] of built.entries()) assert.ok(c.includes(name + '[] = {255,0,' + i + '}'));
});

test('prebuilt keys: a file has the same name in them on Windows, with the app and the cache on one drive or on two', async () => {
  const { keyName } = await import('../../../android/scripts/build-direct.mjs');
  for (const [p, app, caches] of [
    [path.posix, '/work/app', ['/cache/next-native']],
    [path.win32, 'D:\\work\\app', ['D:\\cache', 'C:\\cache\\next-native']],
  ] as const) {
    const pkg = p.join(app, 'node_modules/@next-native/core');
    const base = p.join(pkg, 'android');
    const name = (f: string) => keyName(f, base, { pkg, p });
    assert.equal(name(p.join(base, 'runtime/kotlin/NNView.kt')), 'runtime/kotlin/NNView.kt');
    assert.equal(name(p.join(pkg, 'ios/Vendor/yoga/yoga/Yoga.cpp')), '../ios/Vendor/yoga/yoga/Yoga.cpp');
    for (const cache of caches) assert.equal(name(p.join(cache, 'diagnostics-off/NNDiagnostics.kt')), 'NNDiagnostics.kt');
  }
});
