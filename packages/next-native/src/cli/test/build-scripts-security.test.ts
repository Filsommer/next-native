// sec-cli-devserver (review-2 #1, #15, #16, profileable): the build scripts run no code from the environment, keep
// signing secrets off argv and out of the shared cache, authenticate the compile JVM, and escape what they generate.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderManifest } from '../../../android/scripts/build-direct.mjs';
import { exportKey, signApkV2 } from '../../../android/scripts/apk-sign.mjs';
import { buildServerRun, startBuildServer } from '../../../android/scripts/buildserver.mjs';
import { findToolchain } from '../../../android/scripts/toolchain.mjs';
import { mergeManifests, parseNativeField, xmlChildren } from '../../compiler/native-packages.ts';
import { pbxproj, type XcodeProjectSpec } from '../ios/xcodeproj.ts';
import { fillPlist } from '../ios/xcodebuild.ts';

const pkg = fileURLToPath(new URL('../../..', import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nn-bss-'));
const NASTY = ['a-b', 'say "hi"', 'Tom & Jerry', '<b>', "Tom's", 'back\\slash', 'tab\there', 'Ünï 😀'];

test('#1: no shipped build script evaluates code from the environment (eval / NN_TEST_BEFORE_PUBLISH)', () => {
  const dirs = ['ios/scripts', 'android/scripts', 'bin'];
  for (const d of dirs) {
    for (const f of fs.readdirSync(path.join(pkg, d), { recursive: true }) as string[]) {
      if (!/\.(sh|mjs|js|cjs)$/.test(f)) continue;
      const text = fs.readFileSync(path.join(pkg, d, f), 'utf8').split('\n').filter((l) => !/^\s*(#|\/\/)/.test(l)).join('\n');
      assert.doesNotMatch(text, /(^|[;&|\s])eval\s/m, `${d}/${f} runs eval`);
      assert.doesNotMatch(text, /NN_TEST_BEFORE_PUBLISH/, `${d}/${f}`);
    }
  }
});

test('#16 Android manifest: the label reaches the APK as written (aapt2 escapes, no @/? references); ids are validated', (t) => {
  const o = { applicationId: 'dev.x', activity: 'dev.nextnative.runtime.MainActivity', config: 'release' };
  assert.throws(() => renderManifest({ ...o, label: 'A', applicationId: 'dev.x" android:debuggable="true' }), /applicationId/);
  assert.throws(() => renderManifest({ ...o, label: 'A', activity: 'A"><evil' }), /activity/);
  const tc = findToolchain();
  if (!tc.aapt2 || !tc.platform || !fs.existsSync(tc.aapt2)) return t.skip('no aapt2');
  const dir = tmp();
  try {
    for (const label of [...NASTY, '@string/x', '?attr', '@android:string/ok', 'a\\nb', 'x\\u0041y']) {
      const manifest = path.join(dir, 'AndroidManifest.xml');
      fs.writeFileSync(manifest, renderManifest({ ...o, label }).replace(/\s*android:(icon|roundIcon|theme|dataExtractionRules)="[^"]*"/g, ''));
      execFileSync(tc.aapt2, ['link', '-o', path.join(dir, 'a.apk'), '-I', tc.platform, '--manifest', manifest], { stdio: 'pipe' });
      const tree = execFileSync(tc.aapt2, ['dump', 'xmltree', '--file', 'AndroidManifest.xml', path.join(dir, 'a.apk')]).toString();
      // (aapt2 prints the decoded string between quotes, tabs and newlines as written)
      const got = /:label\(0x01010001\)="([\s\S]*?)" \(Raw: /.exec(tree)?.[1];
      assert.equal(got, label, `label ${JSON.stringify(label)}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('release APKs are not profileable by the shell unless the build keeps its diagnostics (bench / test builds)', () => {
  const o = { applicationId: 'dev.x', label: 'A', activity: 'dev.nextnative.runtime.MainActivity' };
  assert.doesNotMatch(renderManifest({ ...o, config: 'release' }), /<profileable/);
  assert.match(renderManifest({ ...o, config: 'release', profileable: true }), /<profileable android:shell="true" \/>/);
  assert.doesNotMatch(renderManifest({ ...o, config: 'debug' }), /<profileable/, 'debug builds are debuggable');
});

test('#16 package manifest merge: a joined attribute written in single quotes keeps its double quote escaped', () => {
  const frag = (pkg: string, xml: string) => ({ pkg, top: [], application: xmlChildren(xml) });
  const { application } = mergeManifests([frag('a', `<meta-data android:name="a" android:value='say "hi"' />`), frag('b', `<meta-data android:name="a" android:resource="@xml/x" />`)]);
  assert.equal(application.trim(), `<meta-data android:name="a" android:value="say &quot;hi&quot;" android:resource="@xml/x" />`);
  assert.doesNotThrow(() => xmlChildren(application), 'the merged manifest is well-formed');
});

test('#11 package paths: a symlink inside the package that points out of it is outside the package', () => {
  const dir = tmp();
  try {
    const pkgDir = path.join(dir, 'pkg');
    fs.mkdirSync(path.join(pkgDir, 'native'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'secrets'));
    fs.symlinkSync(path.join(dir, 'secrets'), path.join(pkgDir, 'native', 'ios'));
    assert.throws(() => parseNativeField('pkg-x', '1', pkgDir, { ios: { resources: 'native/ios' } }), /outside the package \(a symlink\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#16 pbxproj: names, paths, bundle ids and the team round-trip through plutil (quotes, backslashes, control characters)', (t) => {
  if (process.platform !== 'darwin') return t.skip('plutil');
  const dir = tmp();
  try {
    const runtime = path.join(dir, 'rt');
    fs.mkdirSync(runtime);
    const odd = path.join(dir, NASTY.join(' '));
    const spec: XcodeProjectSpec = { name: 'App', bundleId: 'dev.x-y', teamId: 'AB"CD;EFGH', minIOS: '17.0', runtimeDir: runtime, yogaRoot: odd, extraSwift: [path.join(odd, 'a.swift')],
      bundleDir: odd, infoPlist: path.join(odd, 'Info.plist'), entitlements: path.join(odd, 'e.plist'), resources: [path.join(odd, 'r\u0007.png')], runtimeExclude: ['x "y"\\z.md'] };
    const file = path.join(dir, 'project.pbxproj');
    fs.writeFileSync(file, pbxproj(spec));
    const json = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', file]).toString()) as { objects: Record<string, Record<string, unknown>> };
    const objects = Object.values(json.objects);
    const settings = objects.filter((o) => o.isa === 'XCBuildConfiguration').map((o) => o.buildSettings as Record<string, unknown>).find((s) => s.PRODUCT_BUNDLE_IDENTIFIER);
    assert.equal(settings?.PRODUCT_BUNDLE_IDENTIFIER, 'dev.x-y');
    assert.equal(settings?.DEVELOPMENT_TEAM, 'AB"CD;EFGH');
    assert.equal(settings?.INFOPLIST_FILE, spec.infoPlist);
    assert.equal(settings?.CODE_SIGN_ENTITLEMENTS, spec.entitlements);
    const paths = objects.map((o) => o.path).filter(Boolean);
    for (const p of [spec.extraSwift[0], spec.bundleDir, spec.resources![0]]) assert.ok(paths.includes(p), `${JSON.stringify(p)} in ${JSON.stringify(paths)}`);
    const exceptions = objects.flatMap((o) => (o.membershipExceptions as string[] | undefined) ?? []);
    assert.ok(exceptions.includes('x "y"\\z.md'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#16 Info.plist (xcodebuild.ts): values with $& / $\' patterns and XML characters stay as written', (t) => {
  if (process.platform !== 'darwin') return t.skip('plutil');
  const dir = tmp();
  try {
    const name = `${NASTY.join(' ')} $& $' $\``;
    const file = path.join(dir, 'Info.plist');
    const template = fs.readFileSync(path.join(pkg, 'ios/Templates/Info.plist.in'), 'utf8')
      .replace('__ORIENTATIONS__', '').replace('__LAUNCH_SCREEN__', '').replace('__PERMISSIONS__', '');
    fs.writeFileSync(file, fillPlist(template, { EXEC: 'App', BUNDLE_ID: 'dev.x-y', APP_NAME: name, PLATFORM: 'iPhoneOS', MIN_IOS: '17.0', VERSION: '1.0', BUILD: '1', NATIVE_HASH: 'h', LOCAL_NETWORKING: 'true' }));
    const json = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', file]).toString()) as Record<string, unknown>;
    assert.equal(json.CFBundleDisplayName, name);
    assert.equal(json.CFBundleIdentifier, 'dev.x-y');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#15 apk-sign: keystore passwords never on a command line; no unencrypted private key in the shared cache', (t) => {
  const tc = findToolchain();
  if (!tc.java || !tc.keystore || !fs.existsSync(tc.keystore)) return t.skip('no JDK / debug keystore');
  const dir = tmp();
  try {
    // a `java` that records its arguments, then runs the real one
    const argvLog = path.join(dir, 'argv.log');
    const java = path.join(dir, 'java');
    fs.writeFileSync(java, `#!/bin/sh\nprintf '%s\\n' "$@" >> '${argvLog}'\nexec '${tc.java}' "$@"\n`, { mode: 0o755 });
    const k = { ks: tc.keystore, pass: 'android', alias: 'androiddebugkey', keyPass: 'android' };
    const key = exportKey(java, path.join(dir, 'cache'), k);
    const argv = fs.readFileSync(argvLog, 'utf8').split('\n');
    assert.ok(!argv.includes('android'), `a password on java's command line: ${argv.join(' ')}`);
    // nothing in the cache parses as a private key without the keystore's password
    for (const f of fs.readdirSync(path.join(dir, 'cache'), { recursive: true }) as string[]) {
      const file = path.join(dir, 'cache', f);
      if (!fs.statSync(file).isFile()) continue;
      const bytes = fs.readFileSync(file);
      for (const attempt of [{ key: bytes, format: 'der', type: 'pkcs8' }, { key: bytes.toString('utf8'), format: 'pem' }] as const) {
        let parsed = false;
        try { parsed = !!crypto.createPrivateKey(attempt as never); } catch {}
        assert.equal(parsed, false, `${f} is an unencrypted private key`);
      }
    }
    // the key still signs (cached: the second export reads the encrypted copy)
    const again = exportKey(tc.java, path.join(dir, 'cache'), k);
    const zip = path.join(dir, 'a.zip');
    execFileSync('zip', ['-q', zip, argvLog], { cwd: dir });
    signApkV2(zip, path.join(dir, 'signed.apk'), again);
    assert.ok(key.certDer.equals(again.certDer));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('antigravity-security L4 buildServerRun: an argument with a line break (one line per argument) is refused before it is sent', async () => {
  await assert.rejects(buildServerRun('1:t', 'kotlinc', ['/app/a.kt\n-Xplugin=/tmp/evil.jar']), /line break/);
  await assert.rejects(buildServerRun('1:t', 'kotlinc\nd8', []), /line break/);
});

test('#15 NNBuildServer: a client without the server\'s token is refused; buildServerRun works', { timeout: 120_000 }, async (t) => {
  const tc = findToolchain();
  if (!tc.java || !tc.kotlinc || !tc.d8jar || !fs.existsSync(tc.kotlinc)) return t.skip('no Android toolchain');
  const cacheDir = tmp();
  const run = (cmd: string, args: string[]) => Promise.resolve(execFileSync(cmd, args, { stdio: 'pipe' }));
  const server = await startBuildServer(tc, { cacheDir, run, heap: '512m', warm: false });
  try {
    const raw = (text: string) => new Promise<string>((resolve, reject) => {
      const s = net.connect({ port: server.port, host: '127.0.0.1' }, () => s.write(text));
      let out = '';
      s.on('data', (d) => (out += d));
      s.on('error', reject);
      s.on('close', () => resolve(out));
    });
    const anonymous = await raw('ping\n\n');
    assert.ok(!anonymous.startsWith('0\n'), `an unauthenticated ping answered: ${JSON.stringify(anonymous)}`);
    assert.ok(!(await raw('wrong-token\nping\n\n')).startsWith('0\n'));
    assert.equal((await buildServerRun(server.address, 'ping', [])).code, 0);
    // the token is not on the JVM's command line (ps shows it to every local user)
    assert.ok(!execFileSync('ps', ['-axww', '-o', 'args='], { maxBuffer: 256 * 1024 * 1024 }).toString().includes(server.address.split(':')[1]));
  } finally {
    server.stop();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});
