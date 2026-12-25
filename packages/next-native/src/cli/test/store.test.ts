// Store packaging (docs/guides/store-release.md; src/cli/ios/store.ts, src/cli/android/signing.ts): the iOS privacy
// manifest, the export-compliance key, the exported .ipa's aps-environment and export options, and the Android upload key.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { assembleApk, signAab } from '../../../android/scripts/build-direct.mjs';
import { findToolchain } from '../../../android/scripts/toolchain.mjs';
import { signingEnv, unsignedWarning, UPLOAD_KEY_VARS, uploadKey, withoutUploadKey } from '../android/signing.ts';
import { androidHash } from '../android/build.ts';
import { apsEnvironmentProblem, encryptionPlist, ipaEntitlements, exportOptionsPlist, storeSigningFix, privacyManifest, RUNTIME_PRIVACY_APIS, writePrivacyManifest } from '../ios/store.ts';
import { iosEntitlements, iosExtraPlist, iosPackageKeys } from '../native-packages.ts';
import { readConfigFile, type NNConfig, type Project } from '../project.ts';
import { entitlementsPlist } from '../../compiler/native-packages.ts';
import { macOnly } from './host.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nn-store-'));
const project = (dir: string, extra: Partial<NNConfig> & { iosExtra?: Record<string, unknown> } = {}): Project => {
  const { iosExtra, ...rest } = extra;
  return { dir, appName: 'App', out: path.join(dir, '.next-native'),
    config: { name: 'App', ios: { bundleId: 'dev.x', teamId: null, minIOS: '17.0', ...iosExtra }, serverUrl: null, initialRoute: '/', ...rest } as NNConfig };
};
const plutil = (file: string, key: string) => execFileSync('plutil', ['-extract', key, 'raw', '-o', '-', file], { encoding: 'utf8' }).trim();

test('privacy manifest: the runtime\'s required-reason APIs, valid for plutil, at .next-native/ios/PrivacyInfo.xcprivacy', { skip: macOnly }, () => {
  const dir = tmp();
  try {
    const file = writePrivacyManifest(project(dir));
    assert.equal(file, path.join(dir, '.next-native/ios/PrivacyInfo.xcprivacy'));
    execFileSync('plutil', ['-lint', file]);
    const json = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }));
    assert.equal(json.NSPrivacyTracking, false);
    assert.deepEqual(json.NSPrivacyTrackingDomains, []);
    assert.deepEqual(json.NSPrivacyCollectedDataTypes, []);
    assert.deepEqual(json.NSPrivacyAccessedAPITypes, [
      { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults', NSPrivacyAccessedAPITypeReasons: ['CA92.1'] },
      { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp', NSPrivacyAccessedAPITypeReasons: ['C617.1', '3B52.1'] },
      { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategorySystemBootTime', NSPrivacyAccessedAPITypeReasons: ['35F9.1'] },
    ]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('privacy manifest: the runtime still calls exactly the audited categories (a new required-reason API needs a declaration)', () => {
  // every folder compiled into an app: the runtime, the vendored Yoga (C++), the splash, the optional modules and push
  const ios = path.resolve(import.meta.dirname, '../../../ios');
  const dirs = [path.join(ios, 'Runtime'), path.join(ios, 'Vendor'), path.join(ios, 'Splash'),
    path.resolve(import.meta.dirname, '../../../modules'), path.resolve(import.meta.dirname, '../../../../push/native/ios')];
  const exts = ['swift', 'm', 'mm', 'c', 'cc', 'cpp', 'h', 'hpp'].map((e) => `--include=*.${e}`);
  const grep = (re: string) => {
    try { return execFileSync('grep', ['-rlE', ...exts, re, ...dirs], { encoding: 'utf8' }).trim().split('\n').filter(Boolean); }
    catch { return []; }
  };
  // Apple's lists (NSPrivacyAccessedAPIType, fetched 2026-11-20:)
  const found: Record<string, boolean> = {
    NSPrivacyAccessedAPICategoryUserDefaults: grep('UserDefaults').length > 0,
    // creationDate(Key), (file|content)ModificationDate(Key), getattrlist(bulk|at) / fgetattrlist, stat / fstat / fstatat / lstat
    NSPrivacyAccessedAPICategoryFileTimestamp: grep('creationDate|[mM]odificationDate|getattrlist|\\b(l|f)?stat(at)?\\(|st_[amcb]?tim').length > 0,
    NSPrivacyAccessedAPICategorySystemBootTime: grep('systemUptime|mach_absolute_time').length > 0,
    // volumeAvailableCapacity(ForImportant|ForOpportunistic)UsageKey, volumeTotalCapacityKey, systemFreeSize, systemSize,
    // (f)statfs, (f)statvfs, (f)getattrlist(at)
    NSPrivacyAccessedAPICategoryDiskSpace: grep('volumeAvailableCapacity|volumeTotalCapacity|systemFreeSize|systemSize|statv?fs|getattrlist').length > 0,
    NSPrivacyAccessedAPICategoryActiveKeyboards: grep('activeInputModes').length > 0,
  };
  for (const [category, uses] of Object.entries(found)) assert.equal(category in RUNTIME_PRIVACY_APIS, uses, `${category}: ${uses ? 'called but not declared' : 'declared but no longer called'}`);
});

test('privacy manifest: the app\'s ios.privacy merges in (collected data, tracking, more reasons per category, no repeats)', () => {
  const dir = tmp();
  const collected = { NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypeOtherUserContent', NSPrivacyCollectedDataTypeLinked: false,
    NSPrivacyCollectedDataTypeTracking: false, NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'] };
  try {
    const m = privacyManifest(project(dir, { iosExtra: { privacy: {
      NSPrivacyTracking: true, NSPrivacyTrackingDomains: ['t.example.com'], NSPrivacyCollectedDataTypes: [collected],
      NSPrivacyAccessedAPITypes: [
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults', NSPrivacyAccessedAPITypeReasons: ['CA92.1', '1C8F.1'] },
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryDiskSpace', NSPrivacyAccessedAPITypeReasons: ['E174.1'] },
      ] } } }));
    assert.equal(m.NSPrivacyTracking, true);
    assert.deepEqual(m.NSPrivacyTrackingDomains, ['t.example.com']);
    assert.deepEqual(m.NSPrivacyCollectedDataTypes, [collected]);
    const apis = m.NSPrivacyAccessedAPITypes as { NSPrivacyAccessedAPIType: string; NSPrivacyAccessedAPITypeReasons: string[] }[];
    assert.deepEqual(apis.find((a) => a.NSPrivacyAccessedAPIType.endsWith('UserDefaults'))?.NSPrivacyAccessedAPITypeReasons, ['CA92.1', '1C8F.1']);
    assert.deepEqual(apis.find((a) => a.NSPrivacyAccessedAPIType.endsWith('DiskSpace'))?.NSPrivacyAccessedAPITypeReasons, ['E174.1']);
    assert.equal(apis.length, 4);
    assert.throws(() => privacyManifest(project(dir, { iosExtra: { privacy: { NSPrivacyTrackin: true } } })), /unknown key "NSPrivacyTrackin"/);
    assert.throws(() => privacyManifest(project(dir, { iosExtra: { privacy: { NSPrivacyCollectedDataTypes: [{ NSPrivacyCollectedDataType: 'x' }] } } })), /NSPrivacyCollectedDataTypeLinked/);
    assert.throws(() => privacyManifest(project(dir, { iosExtra: { privacy: { NSPrivacyAccessedAPITypes: [{ NSPrivacyAccessedAPIType: 'x', NSPrivacyAccessedAPITypeReasons: 'CA92.1' }] } } })), /an array of reason codes/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('ITSAppUsesNonExemptEncryption: false by default, ios.usesNonExemptEncryption true sets it, in the Info.plist entries; a package cannot set it', () => {
  const dir = tmp();
  try {
    assert.equal(encryptionPlist(project(dir)), '<key>ITSAppUsesNonExemptEncryption</key><false/>');
    assert.match(iosExtraPlist(project(dir)), /<key>ITSAppUsesNonExemptEncryption<\/key><false\/>/);
    assert.match(iosExtraPlist(project(dir, { iosExtra: { usesNonExemptEncryption: true } })), /<key>ITSAppUsesNonExemptEncryption<\/key><true\/>/);
    assert.throws(() => encryptionPlist(project(dir, { iosExtra: { usesNonExemptEncryption: 'no' } })), /must be true or false/);
    // a package declaring the key collides with the config's
    const pkg = path.join(dir, 'node_modules/enc-pkg');
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'enc-pkg', version: '1.0.0', 'next-native': { ios: { infoPlist: { ITSAppUsesNonExemptEncryption: true } } } }));
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'app', dependencies: { 'enc-pkg': '1.0.0' } }));
    assert.throws(() => iosPackageKeys(project(dir)), /ITSAppUsesNonExemptEncryption/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('config: ios.privacy, ios.usesNonExemptEncryption and android.signing are known fields', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'next-native.config.json');
    fs.writeFileSync(file, JSON.stringify({ ios: { bundleId: 'a', privacy: {}, usesNonExemptEncryption: false }, android: { signing: { keystore: 'k.jks', alias: 'upload' } } }));
    const warnings: string[] = [];
    readConfigFile(file, (m) => warnings.push(m));
    assert.deepEqual(warnings, []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('aps-environment: one development entitlements file for every build (the archive too); the exported .ipa must say production', { skip: macOnly }, () => {
  const dir = tmp();
  try {
    // with @next-native/push installed: the packages' file only (the archive's aps-environment is the development
    // profile's whatever the file says: Xcode writes the profile's value over it, store-packaging-skeptic X0 / X0')
    const push = path.join(dir, 'node_modules/@next-native/push');
    fs.mkdirSync(push, { recursive: true });
    const real = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../../../push/package.json'), 'utf8'));
    fs.writeFileSync(path.join(push, 'package.json'), JSON.stringify({ name: '@next-native/push', version: '1.0.0', 'next-native': { ios: { entitlements: real['next-native'].ios.entitlements } } }));
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'app', dependencies: { '@next-native/push': '1.0.0' } }));
    const p = project(dir);
    assert.equal(plutil(iosEntitlements(p)!, 'aps-environment'), 'development');
    assert.deepEqual(fs.readdirSync(path.join(dir, '.next-native/ios')), ['entitlements.plist']);

    // .ipas signed (ad hoc) with each entitlements file: what exportArchive reads after -exportArchive
    const ipa = (name: string, ent: Record<string, unknown> | null) => {
      const app = path.join(dir, name, 'Payload/App.app');
      fs.mkdirSync(app, { recursive: true });
      fs.copyFileSync('/usr/bin/true', path.join(app, 'App'));
      fs.writeFileSync(path.join(app, 'Info.plist'), entitlementsPlist({ CFBundleExecutable: 'App', CFBundleIdentifier: 'dev.x', CFBundlePackageType: 'APPL' }));
      const entFile = path.join(dir, `${name}.plist`);
      if (ent) fs.writeFileSync(entFile, entitlementsPlist(ent));
      execFileSync('codesign', ['-f', '-s', '-', ...(ent ? ['--entitlements', entFile] : []), app], { stdio: 'ignore' });
      const out = path.join(dir, `${name}.ipa`);
      execFileSync('ditto', ['-c', '-k', '--keepParent', path.join(dir, name, 'Payload'), out]);
      return out;
    };
    const dev = ipa('dev', { 'aps-environment': 'development', 'get-task-allow': true });
    assert.equal(ipaEntitlements(dev)['aps-environment'], 'development');
    assert.match(apsEnvironmentProblem(ipaEntitlements(dev), dev)!, /dev\.ipa is signed with aps-environment "development", not production: push would not reach store installs\. Do not upload it/);
    const prod = ipa('prod', { 'aps-environment': 'production' });
    assert.equal(apsEnvironmentProblem(ipaEntitlements(prod), prod), null);
    const none = ipa('none', null); // an app without push
    assert.deepEqual(ipaEntitlements(none), {});
    assert.equal(apsEnvironmentProblem(ipaEntitlements(none), none), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('export options: App Store Connect, automatic signing for the team, export only (never an upload)', { skip: macOnly }, () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'ExportOptions.plist');
    fs.writeFileSync(file, exportOptionsPlist('ABCDE12345'));
    execFileSync('plutil', ['-lint', file]);
    assert.equal(plutil(file, 'method'), 'app-store-connect');
    assert.equal(plutil(file, 'destination'), 'export');
    assert.equal(plutil(file, 'signingStyle'), 'automatic');
    assert.equal(plutil(file, 'teamID'), 'ABCDE12345');
    assert.doesNotMatch(exportOptionsPlist(null), /teamID/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('signing failures: no account / no distribution certificate → the steps; the archive kept (export) or unsigned (archive); other errors → null', () => {
  // xcodebuild archive on this Mac (2026-11-20)
  const archiveLog = `/x/NextNative.xcodeproj: error: No Accounts: Add a new account in Accounts settings. (in target 'NextNative' from project 'NextNative')
/x/NextNative.xcodeproj: error: Provisioning profile "iOS Team Provisioning Profile: *" doesn't include the Push Notifications capability. (in target 'NextNative' from project 'NextNative')`;
  const archive = storeSigningFix(archiveLog, 'T1', '/a/App.xcarchive', 'archive')!;
  assert.match(archive, /Signing the App Store archive needs an Apple account/);
  assert.match(archive, /error: No Accounts: Add a new account/);
  assert.match(archive, /doesn't include the Push Notifications capability/);
  assert.match(archive, /An UNSIGNED archive, for inspection only .*: \/a\/App\.xcarchive/);
  assert.doesNotMatch(archive, /run ios --device/);
  // xcodebuild -exportArchive on this Mac (Xcode 27.1, the account's Xcode-Token missing)
  const noAccount = storeSigningFix(`xcodebuild[13959:119668550]  DVTDeveloperAccountManager: Failed to load credentials for x@y: … missing Xcode-Token
error: exportArchive No Accounts
error: exportArchive No profiles for 'dev.nextnative.demoapp' were found
** EXPORT FAILED **`, 'T1', '/a/App.xcarchive');
  assert.match(noAccount!, /error: exportArchive No profiles for 'dev\.nextnative\.demoapp' were found/);
  assert.match(noAccount!, /Settings… \(⌘,\) ▸ Accounts/);
  assert.match(noAccount!, /The archive is ready: \/a\/App\.xcarchive/);
  const noCert = storeSigningFix('error: exportArchive: No signing certificate "iOS Distribution" found', 'T1', '/a/App.xcarchive');
  assert.match(noCert!, /Manage Certificates…: \+ ▸ Apple Distribution/);
  assert.equal(storeSigningFix('error: exportArchive: The data couldn’t be read', 'T1', '/a'), null);
});

test('Android upload key: config or env, paths resolved, passwords only from the environment; debug builds keep the debug key', () => {
  const dir = tmp();
  try {
    const p = project(dir, { android: { signing: { keystore: 'keys/upload.jks', alias: 'up' } } });
    assert.deepEqual(uploadKey(p, {}), { keystore: path.join(dir, 'keys/upload.jks'), alias: 'up' });
    assert.deepEqual(uploadKey(p, { NN_KEYSTORE: '/k.jks', NN_KEY_ALIAS: 'a' }), { keystore: '/k.jks', alias: 'a' });
    assert.equal(uploadKey(project(dir, { android: { signing: { keystore: '~/u.jks' } } }), {})!.keystore, path.join(os.homedir(), 'u.jks'));
    assert.equal(uploadKey(project(dir), {}), null);
    assert.deepEqual(signingEnv(p, 'debug', {}), {});
    assert.throws(() => signingEnv(p, 'release', {}), /does not exist/);
    fs.mkdirSync(path.join(dir, 'keys'));
    fs.writeFileSync(path.join(dir, 'keys/upload.jks'), '');
    assert.throws(() => signingEnv(p, 'release', {}), /set NN_KEYSTORE_PASS/);
    assert.deepEqual(signingEnv(p, 'release', { NN_KEYSTORE_PASS: 's' }), { NN_KEYSTORE: path.join(dir, 'keys/upload.jks'), NN_KEY_ALIAS: 'up', NN_KEYSTORE_PASS: 's', NN_KEY_PASS: 's' });
    assert.match(unsignedWarning(project(dir), 'release', true, {})!, /AAB is unsigned \(Play rejects it\)/);
    assert.equal(unsignedWarning(p, 'release', true, {}), null);
    assert.equal(unsignedWarning(project(dir), 'debug', true, {}), null);
    assert.throws(() => uploadKey(project(dir, { android: { signing: 'k.jks' } } as never), {}), /must be \{ "keystore"/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Android AAB: signAab signs with the upload key (jarsigner -verify passes; the passwords are not on the command line)', async (t) => {
  const tc = findToolchain(process.env);
  const keytool = tc.keytool, jarsigner = tc.javaHome && path.join(tc.javaHome, 'bin/jarsigner');
  if (!keytool || !jarsigner || !fs.existsSync(jarsigner)) return t.skip('no JDK');
  const dir = tmp(); // a throwaway key, only for this test
  try {
    const ks = path.join(dir, 'upload.jks');
    // PKCS12 (keytool's default): one password for the store and the key (NN_KEY_PASS defaults to NN_KEYSTORE_PASS)
    execFileSync(keytool, ['-genkeypair', '-keystore', ks, '-storepass', 'store-secret', '-alias', 'upload',
      '-keyalg', 'RSA', '-keysize', '2048', '-validity', '2', '-dname', 'CN=Test Upload'], { stdio: 'ignore' });
    const aab = path.join(dir, 'app.aab');
    fs.writeFileSync(path.join(dir, 'BundleConfig.pb'), 'x');
    execFileSync('zip', ['-q', aab, 'BundleConfig.pb'], { cwd: dir });
    assert.match(execFileSync(jarsigner, ['-verify', aab], { encoding: 'utf8' }), /unsigned/);
    await signAab(tc, aab, { ks, alias: 'upload', pass: 'store-secret', keyPass: 'store-secret' });
    const verify = execFileSync(jarsigner, ['-verify', '-verbose', '-certs', aab], { encoding: 'utf8' });
    assert.match(verify, /jar verified/);
    assert.match(verify, /CN=Test Upload/);
    await assert.rejects(signAab(tc, aab, { ks, alias: 'upload', pass: 'wrong', keyPass: 'wrong' }), (e: Error) => !/wrong/.test(e.message.split('\n')[0]));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Android APK: assembleApk signs with the upload key, its passwords not on apksigner\'s command line', async (t) => {
  const tc = findToolchain(process.env);
  if (!tc.keytool || !tc.java || !tc.apksignerJar || !tc.aapt2 || !tc.platform || !tc.zipalign) return t.skip('no Android SDK / JDK');
  const dir = tmp(); // a throwaway key and APK, only for this test
  try {
    const ks = path.join(dir, 'upload.jks');
    execFileSync(tc.keytool, ['-genkeypair', '-keystore', ks, '-storepass', 'store-Secret-1', '-alias', 'upload',
      '-keyalg', 'RSA', '-keysize', '2048', '-validity', '2', '-dname', 'CN=Test Upload'], { stdio: 'ignore' });
    fs.writeFileSync(path.join(dir, 'AndroidManifest.xml'), '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="dev.x"><uses-sdk android:minSdkVersion="29" android:targetSdkVersion="36"/></manifest>');
    execFileSync(tc.aapt2, ['link', '-I', tc.platform, '--manifest', path.join(dir, 'AndroidManifest.xml'), '-o', path.join(dir, 'base.apk')]);
    fs.mkdirSync(path.join(dir, 'stage'));
    // java through a wrapper that logs its arguments (what ps shows every local user while apksigner runs)
    const java = path.join(dir, 'java');
    fs.writeFileSync(java, `#!/bin/sh\necho "$@" >> '${dir}/argv.log'\nexec '${tc.java}' "$@"\n`, { mode: 0o755 });
    const out = path.join(dir, 'app.apk');
    await assembleApk({ ...tc, java }, { base: path.join(dir, 'base.apk'), stageDir: path.join(dir, 'stage'), out, v4: false, minSdk: 29,
      env: { NN_KEYSTORE: ks, NN_KEY_ALIAS: 'upload', NN_KEYSTORE_PASS: 'store-Secret-1', NN_KEY_PASS: 'store-Secret-1' } });
    const argv = fs.readFileSync(path.join(dir, 'argv.log'), 'utf8');
    assert.match(argv, /--ks-pass env:NN_SIGN_STORE_PASS .*--key-pass env:NN_SIGN_KEY_PASS/);
    assert.doesNotMatch(argv, /store-Secret-1/);
    const certs = execFileSync(tc.java, ['-jar', tc.apksignerJar, 'verify', '--print-certs', out], { encoding: 'utf8' });
    assert.match(certs, /CN=Test Upload/);
    // a wrong password: fails without echoing it, leaves no .unsigned / .aligned copies
    await assert.rejects(assembleApk(tc, { base: path.join(dir, 'base.apk'), stageDir: path.join(dir, 'stage'), out: path.join(dir, 'bad.apk'), v4: false, minSdk: 29,
      env: { NN_KEYSTORE: ks, NN_KEY_ALIAS: 'upload', NN_KEYSTORE_PASS: 'Wrong-Pw-2' } }), (e: Error) => !e.message.includes('Wrong-Pw-2'));
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('bad.apk')), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Android debug builds: the upload key\'s exported variables reach neither build-direct.mjs nor the shell\'s hash', () => {
  const key = { NN_KEYSTORE: '/ci/upload.jks', NN_KEY_ALIAS: 'upload', NN_KEYSTORE_PASS: 'p', NN_KEY_PASS: 'q' };
  assert.deepEqual(withoutUploadKey('debug', { PATH: '/bin', ...key }), { PATH: '/bin' });
  assert.deepEqual(withoutUploadKey('release', { PATH: '/bin', ...key }), { PATH: '/bin', ...key });
  const dir = tmp();
  const saved = Object.fromEntries(UPLOAD_KEY_VARS.map((k) => [k, process.env[k]]));
  try {
    const p = project(dir);
    const ks = path.join(dir, 'upload.jks');
    fs.writeFileSync(ks, 'key 1');
    for (const k of UPLOAD_KEY_VARS) delete process.env[k];
    const debug = androidHash(p, { config: 'debug', bundleDir: null, aab: false });
    const release = androidHash(p, { config: 'release', bundleDir: null, aab: false });
    Object.assign(process.env, { ...key, NN_KEYSTORE: ks }); // the guide's CI form
    assert.equal(androidHash(p, { config: 'debug', bundleDir: null, aab: false }), debug, 'a debug build ignores NN_KEYSTORE');
    const withKey = androidHash(p, { config: 'release', bundleDir: null, aab: false });
    assert.notEqual(withKey, release);
    fs.writeFileSync(ks, 'key 2'); // another key at the same path
    assert.notEqual(androidHash(p, { config: 'release', bundleDir: null, aab: false }), withKey, 'a new key at the old path rebuilds');
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
