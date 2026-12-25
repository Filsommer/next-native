// apk.mjs <packages/next-native/android> <out.apk> <cache dir>: the text checks (TextChecks.kt and every other .kt
// here) in one Kotlin module with that tree's runtime, as a minimal release APK built by its build-direct.mjs (bench/
// text-layout/apk.mjs's recipe): libnn.so (Yoga), R8 as an app release; no NNApplication, no JS engine. Its own test id
// dev.nextnative.kit.textchecks, "NN text checks (test: Android text lines)"; run.sh installs, runs and uninstalls it.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [androidDir, outApk, cacheDir] = process.argv.slice(2, 5).map((p) => path.resolve(p));
const here = path.dirname(new URL(import.meta.url).pathname);
const bd = await import(pathToFileURL(path.join(androidDir, 'scripts/build-direct.mjs')).href);
const src = bd.shellSources('dev.nextnative.runtime.MainActivity', 'runtime');
const o = {
  config: 'release',
  applicationId: 'dev.nextnative.kit.textchecks',
  label: 'NN text checks (test: Android text lines)',
  activity: 'dev.nextnative.tests.text.TextChecksActivity',
  minSdk: 29,
  targetSdk: 36,
  versionCode: 1,
  versionName: '1.0',
  debuggable: false,
  runtimeKotlin: [
    ...src.kotlin.filter((f) => !bd.isDevOnly(f) && !bd.isTestOnly(f)),
    path.join(here, '../views/IntlCompatibility.kt'),
    ...(await import('node:fs')).readdirSync(here).filter((f) => f.endsWith('.kt')).map((f) => path.join(here, f)),
  ],
  appKotlin: [],
  extraJars: [],
  jniSources: src.jni,
  jniIncludes: src.jniIncludes,
  yoga: true,
  abis: ['arm64-v8a'],
  aab: false,
  aabAbis: [],
  outAab: outApk.replace(/\.apk$/, '.aab'),
  bundleDir: null,
  outApk,
  cacheDir,
  workDir: path.join(path.dirname(outApk), `.work-${path.basename(outApk, '.apk')}`),
  canvas: { light: '#FFFFFFFF', dark: '#FF000000' },
  resDirs: [path.join(bd.ANDROID_DIR, 'templates', 'res')],
  splashRes: null,
  cleartextHosts: [],
  screenOrientation: 'portrait',
  permissions: [],
  manifestTop: null,
  manifestApplication: null,
  rPackages: [],
  extraJni: [],
  extraAssets: [],
  proguardRules: [path.join(bd.ANDROID_DIR, 'runtime/proguard-rules.pro')],
  v4: false,
  nativeHash: null,
  jsEngine: 'none',
  baselineProfile: [],
  application: null,
};
o.manifestText = bd.renderManifest(o);
await bd.buildApk(o);
console.log(outApk);
