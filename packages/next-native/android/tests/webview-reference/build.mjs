#!/usr/bin/env node
// Builds the WebView reference APK (WebRefActivity.kt) with build-direct.mjs's Gradle-free pipeline: debug config
// (cleartext to localhost through adb reverse), the shell's templates, no native library, no bundle.
//   node build.mjs [out.apk]   → prints the APK path
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANDROID_DIR, buildApk, renderManifest } from '../../scripts/build-direct.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] ?? path.join(os.tmpdir(), 'nn-webref', 'webref.apk');
const o = {
  config: 'debug',
  applicationId: 'dev.nextnative.webref',
  label: 'NN WebView reference',
  activity: 'dev.nextnative.webref.WebRefActivity',
  minSdk: 29,
  targetSdk: 36,
  versionCode: 1,
  versionName: '1.0',
  runtimeKotlin: [path.join(here, 'WebRefActivity.kt')],
  appKotlin: [],
  jniSources: [],
  abis: ['arm64-v8a'],
  aab: false,
  aabAbis: [],
  bundleDir: null,
  outApk: out,
  cacheDir: path.join(os.homedir(), '.next-native/cache/android'),
  workDir: path.join(path.dirname(out), '.work-webref'),
  canvas: { light: '#FFFFFFFF', dark: '#FF000000' },
  resDirs: [path.join(ANDROID_DIR, 'templates/res')], // debug: cleartext to the dev hosts (build-direct.mjs cleartextHosts)
  proguardRules: [],
  v4: false,
  nativeHash: null,
};
o.manifestText = renderManifest(o);
const r = await buildApk(o);
console.log(r.apk);
