#!/usr/bin/env node
// Builds the next-native Android shell without Gradle, the twin of
// ios/scripts/build-direct.sh:
//   NDK clang: runtime/jni + the Yoga 3.2.1 sources of ios/Vendor/yoga -> lib/<abi>/libnn.so   (cached by input hash)
//   kotlinc:   runtime/kotlin/**/*.kt -> classes jar                                          (cached by input hash)
//   d8 (debug: runtime, kotlin-stdlib and app dex cached apart) or R8 (release: one shrunk classes.dex, cached)
//   profgen:   release: runtime/baseline-prof.txt -> the ART baseline profile (scripts/profgen/NNProfgen.java + R8's
//              --art-profile): assets/dexopt/baseline.prof(m), the AAB's BUNDLE-METADATA, <apk>.dm (cached)
//   aapt2:     templates/AndroidManifest.xml + templates/res (+ generated colors) -> base.apk (proto for the AAB)
//   zip + `zipalign -P 16` (16 KB pages for the stored libnn.so) + apksigner (v2+v3; debug keystore by default)
//   bundletool build-bundle -> .aab (arm64-v8a + x86_64), when NN_AAB=1; jarsigner with NN_KEYSTORE (the upload key)
//   NN_JS_ENGINE hermes|none: libnnjs.so (runtime/js + the engine) and the islands as that engine's bytecode
//   (scripts/js-engines.mjs)
//
// Until A2's renderer lands, runtime/kotlin has no MainActivity: the build then adds the phase A pipeline stub
// (stub/kotlin, stub/jni), which shows the embedded payload as text. NN_SHELL=stub|runtime forces one.
//
// Env (paths absolute):
//   NN_CONFIG debug|release           NN_OUT_APK /abs/.next-native/android/build/release/NextNative-arm64-v8a.apk
//   NN_BUNDLE_DIR (copied to assets/nn; may be empty for a dev shell)
//   NN_EXTRA_KOTLIN newline-separated .kt files (NNGenerated.kt, native modules, *.android.kt overrides)
//   NN_APPLICATION_ID, NN_APP_NAME, NN_MIN_SDK (29), NN_TARGET_SDK (36), NN_VERSION_CODE (1), NN_VERSION_NAME (1.0),
//   NN_COMPILE_SDK (defaults to the target, accepts an explicit minor such as 37.2),
//   NN_DEBUGGABLE=1 (a release build marked debuggable: `run-as` reads its files; the OTA scenarios),
//   NN_TEST_HOOKS=1 (testing/NNTestScript compiled in: a launch extra drives the screen; the OTA scenarios only),
//   NN_DIAGNOSTICS=1 (a release build that keeps the bench / trace probes, app/NNDiagnostics.kt, and is profileable by the
//   shell: simpleperf, heap dumps; bench builds; NN_TEST_HOOKS=1 / NN_DEBUGGABLE=1 too)
//   NN_NATIVE_HASH (stamped as versionName "<version>+<hash8>" and <apk>.nnhash), NN_CACHE_DIR ($NN_HOME/cache/android,
//   NN_HOME ~/.next-native; the CLI keeps it under a size cap by last use, src/cli/util/cache.ts)
//   NN_PREBUILT_DIR (<dir>/android: the runtime's libraries and Kotlin jar built ahead by scripts/build-prebuilt.mjs, taken when their
//   sources and flags match; else built from source: prebuiltArtifact)
//   NN_ACTIVITY (dev.nextnative.runtime.MainActivity), NN_CANVAS_LIGHT / NN_CANVAS_DARK (#rrggbb window background)
//   NN_ABIS (arm64-v8a), NN_AAB=1 + NN_OUT_AAB + NN_AAB_ABIS (arm64-v8a,x86_64), NN_V4=1 (v4 signature for
//   `adb install --incremental`), NN_KEYSTORE / NN_KEYSTORE_PASS / NN_KEY_ALIAS / NN_KEY_PASS,
//   NN_JS_ENGINE (hermes: the B0 bake-off's pick; none ships no engine),
//   NN_HERMES_VARIANT (release | debugOptimized: the AAR with the CDP debugger), NN_JS_BYTECODE=0 (islands as source),
//   NN_BUILD_SERVER=<port>:<token> (kotlinc and d8 run in that persistent JVM, scripts/buildserver.mjs: `dev android`),
//   NN_ORIENTATION (android:screenOrientation; default portrait: the CLI maps the Web App Manifest's `orientation`),
//   NN_BASELINE_PROFILE=0 (a release build without the ART baseline profile; default on for release, off for debug),
//   NN_UNPROFILED_HASH (the CLI's hash for the same build without a profile, used if profgen fails),
//   NN_PROFGEN_JAR (a jar with com.android.tools.profgen; default Android Studio's plugins/android/lib/android.jar),
//   NN_PERMISSIONS (comma list of next-native.config.json `permissions` kinds: location adds the location permissions, microphone RECORD_AUDIO + MODIFY_AUDIO_SETTINGS),
//   NN_LINKS (next-native.config.json `links` as {domains, paths, exclude}, src/cli/links.ts: a verified https intent filter,
//   the runtime's copy as meta-data, a browser query),
//   NN_CLEARTEXT_HOSTS (comma/newline list: hosts reached over plain HTTP; debug builds add localhost, 127.0.0.1, 10.0.2.2),
//   NN_EXTRA_JARS / NN_EXTRA_RULES (newline-separated jars linked with the app's Kotlin, and their R8 rule files: a splash's
//   Lottie, src/cli/android/lottie.ts; packages with native code, src/cli/native-packages.ts), NN_EXTRA_RES (newline-
//   separated res folders of those packages), NN_MANIFEST_TOP / NN_MANIFEST_APPLICATION (their manifest elements: beside
//   the permissions / inside <application>), NN_SPLASH_RES (a res directory with the splash: colours, icon, window background, animation; src/cli/splash.ts)
//   Packages' .aars (src/cli/native-packages.ts): NN_R_PACKAGES (colon list of library packages whose code reads its R
//   class: aapt2 --extra-packages, compiled by javac into a jar beside the app's), NN_EXTRA_JNI / NN_EXTRA_ASSETS
//   (newline-separated "<folder>\t<owner>": jni/<abi>/*.so for every ABI built, assets/ files beside assets/nn)
// Release builds leave out the dev layer (runtime/kotlin/dev/nextnative/{dev,automation}: the dev client, overlay and
// agent automation), as iOS compiles it under #if DEBUG only.
// Last stdout line: NN_BUILD_RESULT {"apk": "...", "aab": "...", "ms": N, "bytes": N, "shell": "stub"|"runtime",
//   "cached": {"native": bool, "kotlin": bool, "dex": bool, "resources": bool}, "steps": {...}}
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportKey, signApkV2 } from './apk-sign.mjs';
import { checkJar, expectedClasses } from './jar-check.mjs';
import { buildServerRun } from './buildserver.mjs';
import { buildJsLibs, bytecodeBundle, DEFAULT_JS_ENGINE, engineClasses, ENGINE_PROGUARD } from './js-engines.mjs';
import { findToolchain, renameInPlace, requireTools, tool } from './toolchain.mjs';
import { unzipTo, zipAdd } from './zip.mjs';

/** This script (the CLI runs it as a child process, like ios/scripts/build-direct.sh). */
export const buildScript = fileURLToPath(import.meta.url);
export const ANDROID_DIR = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
export const YOGA_DIR = path.resolve(ANDROID_DIR, '../ios/Vendor/yoga');
const TEMPLATES = path.join(ANDROID_DIR, 'templates');

/**
 * Assets stored uncompressed: zlib-block payloads (routes' `.rscz`, the web islands page's `islands.pack`) and
 * bytecode, which the runtime maps (AAsset_getBuffer), and files that are compressed already. Plain `.rsc` payloads (< 64 KiB each by definition) are deflated: the Shop's 216 of
 * them are 4.8 MB raw and 1.0 MB deflated, and inflating one costs well under a millisecond. Baseline profiles are
 * zlib inside already, and stored as AGP stores them.
 */
export const STORED_SUFFIXES = ['.prof', '.profm', '.rscz', '.pack', '.hbc', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.woff2', '.mp4'];
const ABI_TRIPLE = { 'arm64-v8a': 'aarch64-linux-android', x86_64: 'x86_64-linux-android' };

// ---- small helpers ---------------------------------------------------------------------------------------------

/** `/` on Windows too: the order of the files and their names make the keys that find the prebuilt runtime. */
const posix = (p) => p.split(path.sep).join('/');

export function listFiles(dir, exts) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p, exts));
    else if (!exts || exts.some((x) => e.name.endsWith(x))) out.push(p);
  }
  return path.sep === '/' ? out.sort() : out.sort((a, b) => (posix(a) < posix(b) ? -1 : 1));
}

const PKG_DIR = path.dirname(ANDROID_DIR);

/** A file's name in a key (hashFiles). On Windows a file on another drive (the cache on C:, the app on D:) has no
 *  relative path: path.relative returns it whole. It is outside the package too. */
export function keyName(file, base, { pkg = PKG_DIR, p = path } = {}) {
  const rel = p.relative(base, file);
  const outside = (r) => r.startsWith('..') || p.isAbsolute(r);
  return outside(rel) && outside(p.relative(pkg, file)) ? p.basename(file) : rel.split(p.sep).join('/');
}

/**
 * sha256 of the files' paths (relative to `base`) and contents plus `extra` strings, 16 hex chars. Files outside the
 * package (kotlin-stdlib, the cache's jars and downloads, the app's Kotlin) count by name: a path relative to the package
 * would change with the checkout's location, and every checkout or worktree would miss the shared cache (kotlinc ~10–13 s).
 * Hazard: for those files only basename + content count, not their directory. Safe for today's callers (resources are
 * the package's templates, jars and downloads are named by content, kotlinc ignores a source's directory); a caller whose
 * output depends on the directory (app resources: drawable-hdpi/a.png moved to drawable-xhdpi/) must add the layout to
 * `extra`, or it gets a stale build from the cache.
 */
export function hashFiles(files, extra = [], base = ANDROID_DIR) {
  const h = crypto.createHash('sha256');
  for (const f of files) {
    h.update(keyName(f, base)).update('\0').update(fs.readFileSync(f)).update('\0');
  }
  for (const x of extra) h.update(String(x)).update('\0');
  return h.digest('hex').slice(0, 16);
}

/** Runs a command; timed profgen tools keep the first diagnostic, others report the tail (o.okCodes accepts e.g. zip's 12). */
export function run(cmd, args, o = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: o.cwd, env: o.env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    // spawn's timeout can keep Node alive after ENOENT (e.g. a missing javac).
    const timer = o.timeout && setTimeout(() => {
      child.kill('SIGKILL');
      child.stdout.destroy();
      child.stderr.destroy();
      reject(new Error(`${path.basename(cmd)} timed out after ${o.timeout / 1000} s`));
    }, o.timeout);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0 || o.okCodes?.includes(code)) resolve(out);
      else if (o.timeout) reject(new Error(out.trim() || `${path.basename(cmd)} exited with ${signal ?? code}`));
      else reject(new Error(`${path.basename(cmd)} ${args.slice(0, 6).join(' ')}… exited with ${code}\n${out.split('\n').slice(-25).join('\n')}`));
    });
  });
}

// Windows: no Info-ZIP (zip.mjs does its part), no symlinks without Developer Mode (junctions for folders, copies for
// files), and kotlinc.bat through cmd.exe would cap the command line at 8191 characters (kotlincRun).
const WIN = process.platform === 'win32';

/** `zip -q -X -D -<level> -r zipFile <paths> [-i include] [-x exclude]` in `cwd` (none matching is not an error).
 * @param {string} zipFile @param {string} cwd @param {string[]} paths
 * @param {{ level: number, include?: string[] | null, exclude?: string[] | null }} options */
export async function zipFiles(zipFile, cwd, paths, { level, include = null, exclude = null }) {
  if (WIN) return zipAdd(zipFile, cwd, paths, { level, include, exclude });
  await run('zip', ['-q', '-X', '-D', `-${level}`, '-r', zipFile, ...paths, ...(include ? ['-i', ...include] : []), ...(exclude ? ['-x', ...exclude] : [])],
    { cwd, okCodes: [12] });
}

/** `unzip -q -o file [include…] -d out [-x exclude…]`. */
export async function unzipFiles(file, out, { include = null, exclude = null, timeout = undefined } = {}) {
  if (WIN) return unzipTo(file, out, { include, exclude });
  await run('unzip', ['-q', '-o', file, ...(include ?? []), '-d', out, ...(exclude ? ['-x', ...exclude] : [])], { timeout });
}

/** A link to a folder (a junction on Windows) or, on Windows, a copy of a file. */
export function linkPath(target, at) {
  if (!WIN) return fs.symlinkSync(target, at);
  if (fs.statSync(target).isDirectory()) fs.symlinkSync(path.resolve(target), at, 'junction');
  else fs.copyFileSync(target, at);
}

/** kotlinc: its script, or on Windows its compiler class in `java` with the arguments in a file (java's @argfile). */
function kotlincRun(tc, args) {
  if (!WIN) return run(tc.kotlinc, args, { env: javaEnv(tc) });
  const home = path.resolve(path.dirname(tc.kotlinc), '..');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-kotlinc-')), 'args');
  const quote = (a) => `"${a.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  fs.writeFileSync(file, ['-Xmx1536m', '-XX:+UseParallelGC', '-Xss8m', `-Dkotlin.home=${home}`, '-cp', path.join(home, 'lib/kotlin-compiler.jar'),
    'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler', ...args].map(quote).join('\n'));
  return run(tc.java, [`@${file}`], { env: javaEnv(tc) }).finally(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
}

/** Runs `fn(item)` over `items` with at most `n` at a time. */
async function pool(items, n, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift());
  }));
}

const xmlEscape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** A string attribute aapt2 takes as written: its own escapes (`\n`, `\u0041`) and a leading `@` / `?` (a resource
 *  reference) escaped with a backslash, then XML. */
const androidString = (s) => xmlEscape(String(s).replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n').replace(/^[@?]/, '\\$&'));
const JAVA_NAME = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/;
const replaceAtomic = (tmp, dest) => { fs.mkdirSync(path.dirname(dest), { recursive: true }); renameInPlace(tmp, dest); };
/** The cache entry exists; mark it used (its mtime is its last use for the CLI's size cap, src/cli/util/cache.ts). */
const cacheHit = (p) => {
  if (!fs.existsSync(p)) return false;
  try { fs.utimesSync(p, new Date(), new Date()); } catch {} // a read-only cache still hits
  return true;
};

class Steps {
  constructor() { this.t0 = performance.now(); this.steps = {}; }
  async time(name, fn) {
    const t = performance.now();
    try { return await fn(); } finally { this.steps[name] = (this.steps[name] ?? 0) + Math.round(performance.now() - t); }
  }
  get ms() { return Math.round(performance.now() - this.t0); }
}

// ---- 0. prebuilt runtime artifacts --------------------------------------------------------------------------------

/**
 * NN_PREBUILT_DIR/android (iOS's half is <dir>/ios: one folder serves both): the runtime's artifacts built ahead
 * (scripts/build-prebuilt.mjs: libnn.so, libjsi.so, libnnjs.so per ABI, the runtime's Kotlin jar per flavour) and its
 * manifest.json ({ artifacts: [{ name, key, file, sha256, built }] }).
 * buildNative / compileKotlin take an artifact whose `key` is their prebuilt key (prebuiltNativeKey /
 * prebuiltKotlinKey: the sources and flags, not the local toolchain's version) and whose sha256 holds; anything else
 * builds from source as before. A Kotlin jar also needs this kotlinc to be as new as the one that built it (reads its
 * metadata; its kotlin-stdlib has every API the jar calls).
 */
const PREBUILT_FORMAT = 'prebuilt-1';
const prebuiltManifests = new Map();
/** @param {string} name @param {string} key @param {{ dir?: string, kotlinVersion?: string | null }} [opts] */
export function prebuiltArtifact(name, key, { dir: top = process.env.NN_PREBUILT_DIR, kotlinVersion = null } = {}) {
  if (!top) return null;
  const dir = path.join(top, 'android');
  if (!prebuiltManifests.has(dir)) {
    let m = null;
    try { m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch {}
    prebuiltManifests.set(dir, m?.format === PREBUILT_FORMAT ? m : null);
  }
  const a = prebuiltManifests.get(dir)?.artifacts.find((x) => x.name === name && x.key === key);
  if (!a) return null;
  if (a.built.kotlin && !(kotlinVersion && versionAtLeast(kotlinVersion, a.built.kotlin))) return null;
  const file = path.join(dir, a.file);
  if (!fs.existsSync(file) || crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== a.sha256) {
    console.error(`next-native: prebuilt ${a.file} is missing or does not match its sha256: building it from source`);
    return null;
  }
  return file;
}
/** "2.2.20-release-333" ≥ "2.2.20-…" by major.minor.patch. */
const versionAtLeast = (have, need) => {
  const v = (s) => (/^(\d+)\.(\d+)\.(\d+)/.exec(s) ?? []).slice(1).map(Number);
  const [a, b] = [v(have), v(need)];
  if (a.length < 3 || b.length < 3) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
};
const fileSha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

// SDK updates can replace android.jar in place. Share its digest within one build, never across builds.
export const platformHash = (tc) => tc.platformHash ?? fileSha(tc.platform);

// ---- 1. native library -------------------------------------------------------------------------------------------

const CFLAGS = ['-O2', '-fPIC', '-ffunction-sections', '-fdata-sections', '-fvisibility=hidden', '-flto=thin', '-DNDEBUG', '-fno-omit-frame-pointer'];
const CXXFLAGS = ['-std=c++20', '-fno-rtti', '-fexceptions'];
/** nn_grid (Yoga's nngrid/): -Os, as fast as -O2 there and smaller. */
const NNGRID_FLAGS = ['-Os'];
const LDFLAGS = ['-shared', '-flto=thin', '-Wl,--gc-sections', '-Wl,--icf=safe', '-Wl,-z,max-page-size=16384', '-Wl,-z,common-page-size=16384',
  '-static-libstdc++', '-Wl,--exclude-libs,ALL', '-Wl,-soname,libnn.so', '-llog', '-landroid', '-lz', '-lm'];

/**
 * A shared library for one ABI from `sources` (+ Yoga when `yoga`), cached in `cacheDir` by its inputs: libnn.so by
 * default; libnnjs.so and libjsi.so (js-engines.mjs) with their `name`, `soname`, `defines`, `cflags`, `links`
 * (prebuilt libraries to link against) and `staticCxx: false` (Hermes shares libc++_shared.so with libhermesvm.so).
 */
export async function buildNative(tc, { sources, yoga, abi, minSdk, cacheDir, includes = [], name = 'libnn', soname = 'libnn.so',
  defines = [], cflags = [], links = [], staticCxx = true, ldflags: extraLd = [] }) {
  const yogaSources = yoga ? listFiles(path.join(YOGA_DIR, 'yoga'), ['.cpp']) : [];
  const headers = [...includes.flatMap((d) => listFiles(d, ['.h', '.hpp'])), ...(yoga ? listFiles(path.join(YOGA_DIR, 'yoga'), ['.h']) : [])];
  const target = `${ABI_TRIPLE[abi]}${minSdk}`;
  const ldflags = [...LDFLAGS.map((f) => (f === '-Wl,-soname,libnn.so' ? `-Wl,-soname,${soname}` : f)).filter((f) => staticCxx || f !== '-static-libstdc++'), ...extraLd];
  const flags = [abi, target, ...CFLAGS, ...CXXFLAGS, ...NNGRID_FLAGS, ...ldflags, ...defines, ...cflags];
  const key = hashFiles([...sources, ...yogaSources, ...headers, ...links], [tc.ndkVersion, ...flags]);
  // prebuilt: the library is the NDK's output, read by nothing of the user's toolchain (packaged as it is), so the local
  // NDK's version is not part of its key; libraries it links count by content (a prebuilt libjsi.so has another name)
  const pkey = hashFiles([...sources, ...yogaSources, ...headers], [PREBUILT_FORMAT, ...flags, ...links.map(fileSha)]);
  const out = path.join(cacheDir, `${name}-${key}-${abi}.so`);
  const pre = prebuiltArtifact(`${name}-${abi}`, pkey);
  if (pre) return { file: pre, cached: true, prebuilt: true, pkey };
  if (cacheHit(out)) return { file: out, cached: true, pkey };
  if (process.env.NN_BUILD_PROGRESS === '1') console.error('NN_RUNTIME_COMPILE');
  const objDir = fs.mkdtempSync(path.join(cacheDir, `obj-${abi}-`));
  const inc = [...includes, ...(yoga ? [YOGA_DIR] : [])].map((d) => `-I${d}`);
  const all = [...sources, ...yogaSources];
  const objs = all.map((f, i) => path.join(objDir, `${i}-${path.basename(f)}.o`));
  await pool(all.map((f, i) => [f, objs[i]]), Math.min(8, os.availableParallelism()), ([src, obj]) => {
    const cxx = !src.endsWith('.c');
    const flags = cxx ? [...CXXFLAGS.filter((f) => !(cflags.includes('-frtti') && f === '-fno-rtti')), ...cflags] : ['-std=c11', ...cflags.filter((f) => f !== '-frtti')];
    const size = src.includes(`${path.sep}nngrid${path.sep}`) ? NNGRID_FLAGS : [];
    return run(cxx ? tc.clangxx : tc.clang, [`--target=${target}`, ...CFLAGS, ...size, ...flags, ...defines, ...inc, '-c', src, '-o', obj]);
  });
  const tmp = `${out}.${process.pid}.tmp`;
  await run(tc.clangxx, [`--target=${target}`, ...ldflags, '-o', tmp, ...objs, ...links]);
  await run(tc.strip, ['--strip-unneeded', tmp]);
  fs.rmSync(objDir, { recursive: true, force: true });
  replaceAtomic(tmp, out);
  return { file: out, cached: false, pkey };
}

// ---- 2. Kotlin and dex -------------------------------------------------------------------------------------------

const KOTLIN_FLAGS = ['-jvm-target', '11', '-no-reflect', '-no-jdk', '-nowarn', '-Xno-param-assertions', '-Xno-call-assertions', '-Xno-receiver-assertions'];
/** Speed only, not part of the cache key: the JVM backend generates classes on every core (byte-identical output,
 *  checked on the runtime's 362 classes; the runtime's cold kotlinc 10.0 → 8.9 s on the M5). */
const KOTLIN_SPEED_FLAGS = ['-Xbackend-threads=0'];

function javaEnv(tc, heap = '1536m') {
  return { ...process.env, JAVA_HOME: tc.javaHome, JAVA_OPTS: `-Xmx${heap} -XX:+UseParallelGC`, PATH: `${path.join(tc.javaHome, 'bin')}${path.delimiter}${process.env.PATH}` };
}

/** A kotlinc or d8 call in the persistent compile JVM (`NN_BUILD_SERVER`), or null to run the tool as usual. */
async function onBuildServer(tool, args) {
  const address = process.env.NN_BUILD_SERVER;
  if (!address) return null;
  const r = await buildServerRun(address, tool, args);
  if (r.code !== 0) throw new Error(`${tool} (build server) exited with ${r.code}\n${r.output.split('\n').slice(-25).join('\n')}`);
  return r;
}

/** @typedef {{sources: string[], classpath?: string[], flags?: string[]}} KotlinInputs */
/** @param {KotlinInputs} options */
export function kotlinCacheKeys(tc, options) {
  const { sources, classpath = [], flags = [] } = options;
  const inputs = [platformHash(tc), ...KOTLIN_FLAGS, ...flags];
  const key = hashFiles([...sources, ...classpath], [tc.kotlinVersion, ...inputs]);
  // prebuilt: kotlin-stdlib and the kotlinc version are not in its key; prebuiltArtifact takes it when this kotlinc is
  // at least the one that built it (stdlib is backward compatible, kotlinc reads older metadata)
  const pkey = hashFiles([...sources, ...classpath.filter((c) => c !== tc.stdlib)], [PREBUILT_FORMAT, ...inputs]);
  return { key, pkey };
}

/**
 * kotlinc over `sources` into a jar, cached by inputs (the classpath jars count). kotlinc writes into a private temp
 * dir; the jar is published by rename only once jar-check.mjs passes it (every class parses and is kotlinc-shaped, the
 * top-level classes are all there), and a cached jar is checked again before it is used: under load kotlinc has written
 * a complete but empty class, and older scripts shared one tmp path. A bad jar
 * is compiled again, the second time without parallel codegen; a bad cache entry is moved to `<cacheDir>/bad/`.
 * @param {KotlinInputs & {cacheDir: string, name: string}} options
 */
export async function compileKotlin(tc, options) {
  const { sources, classpath = [], cacheDir, name, flags = [] } = options;
  if (!sources.length) return null;
  const { key, pkey } = kotlinCacheKeys(tc, options);
  const out = path.join(cacheDir, `${name}-${key}.jar`);
  const expect = expectedClasses(sources);
  const pre = prebuiltArtifact(name, pkey, { kotlinVersion: tc.kotlinVersion });
  if (pre) return { file: pre, key, pkey, cached: true, prebuilt: true };
  if (cacheHit(out)) {
    const bad = checkJar(out, { expect });
    if (!bad.length) return { file: out, key, pkey, cached: true };
    console.error(`next-native: bad cached ${path.basename(out)} (${bad[0]}): moved to ${path.join(cacheDir, 'bad')}, compiling again`);
    fs.mkdirSync(path.join(cacheDir, 'bad'), { recursive: true });
    try { fs.renameSync(out, path.join(cacheDir, 'bad', `${path.basename(out, '.jar')}.${process.pid}.jar`)); } catch {} // another build moved it
  }
  if (name === 'kt-runtime' && process.env.NN_BUILD_PROGRESS === '1') console.error('NN_RUNTIME_COMPILE');
  let bad = [];
  for (const speed of [KOTLIN_SPEED_FLAGS, []]) {
    const dir = fs.mkdtempSync(path.join(cacheDir, `${name}-tmp-`));
    try {
      const tmp = path.join(dir, `${name}.jar`);
      const args = [...sources, '-cp', [tc.platform, ...classpath].join(path.delimiter), '-d', tmp, ...KOTLIN_FLAGS, ...flags, ...speed];
      if (!(await onBuildServer('kotlinc', args))) await kotlincRun(tc, args);
      bad = checkJar(tmp, { expect });
      if (!bad.length) {
        replaceAtomic(tmp, out);
        return { file: out, key, pkey, cached: false };
      }
      console.error(`next-native: kotlinc wrote a bad ${name} jar (${bad[0]}${bad.length > 1 ? ` +${bad.length - 1}` : ''})${speed.length ? ': compiling again without parallel codegen' : ''}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  throw new Error(`kotlinc wrote a bad ${name} jar twice: ${bad.slice(0, 5).join('; ')}`);
}

/** d8 of one jar into a directory of classes*.dex, cached. */
export async function dexJar(tc, { jar, classpath = [], minSdk, cacheDir, name }) {
  const key = hashFiles([jar], [platformHash(tc), path.basename(tc.buildTools), minSdk, ...classpath.map((c) => path.basename(c))]);
  const out = path.join(cacheDir, `${name}-${key}.dex.d`);
  // marks the directory: classes.dex is hard-linked into the APK's stage, and zip stores its mtime
  if (fs.existsSync(path.join(out, 'classes.dex')) && cacheHit(out)) return { dir: out, cached: true };
  const tmp = `${out}.${process.pid}.tmp`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const args = ['--release', '--min-api', String(minSdk), '--lib', tc.platform, ...classpath.flatMap((c) => ['--classpath', c]), '--output', tmp, jar];
  if (!(await onBuildServer('d8', args))) await run(tc.java, ['-Xmx1g', '-cp', tc.d8jar, 'com.android.tools.r8.D8', ...args]);
  fs.rmSync(out, { recursive: true, force: true });
  replaceAtomic(tmp, out);
  return { dir: out, cached: false };
}

const R8_RULES = [
  '# build-direct.mjs: R8 defaults for the next-native shell (plus the manifest rules from aapt2 and runtime/proguard-rules.pro)',
  '-keepclasseswithmembernames,includedescriptorclasses class * { native <methods>; }',
  '-keepattributes SourceFile,LineNumberTable',
  '-renamesourcefileattribute SourceFile',
  '-allowaccessmodification',
  '-repackageclasses',
  '-dontwarn org.jetbrains.annotations.**',
].join('\n');

/**
 * R8 over the program jars (runtime, app, kotlin-stdlib) into one classes.dex, cached by every input. With `profile`
 * (exact human-readable rules, expandProfile()): R8 rewrites them to the names it gives (--art-profile) and
 * compileProfile() makes the binary profile of the dex, kept in the same cache entry (`<dir>/profile/`).
 */
export async function r8(tc, { jars, rules, minSdk, cacheDir, profile = null }) {
  const ruleText = [R8_RULES, ...rules.map((r) => fs.readFileSync(r, 'utf8'))].join('\n');
  // without comments: aapt2's rules say "# Referenced at <absolute path of this checkout's manifest>"
  const key = hashFiles([...jars, ...(profile ? [profile] : [])], [platformHash(tc), path.basename(tc.buildTools), minSdk, ruleText.replace(/^#.*$/gm, ''), profile ? PROFGEN_VERSION : '']);
  const out = path.join(cacheDir, `r8-${key}.dex.d`);
  const profileDir = profile ? path.join(out, 'profile') : null;
  if (fs.existsSync(path.join(out, 'classes.dex')) && (!profile || completeProfile(out)) && cacheHit(out)) return { dir: out, cached: true, profileDir };
  await cacheDirectory(out, async (tmp) => {
    fs.writeFileSync(path.join(tmp, 'rules.pro'), ruleText);
    const art = profile ? ['--art-profile', profile, path.join(tmp, 'art-profile.txt')] : [];
    await run(tc.java, ['-Xmx2g', '-cp', tc.d8jar, 'com.android.tools.r8.R8', '--release', '--min-api', String(minSdk), '--lib', tc.platform,
      '--pg-conf', path.join(tmp, 'rules.pro'), '--pg-map-output', path.join(tmp, 'mapping.txt'), ...art, '--output', tmp, ...jars]);
    if (profile) {
      const dex = fs.readdirSync(tmp).filter((f) => /^classes\d*\.dex$/.test(f)).sort((a, b) => dexIndex(a) - dexIndex(b)).map((f) => path.join(tmp, f));
      await profgen(tc, cacheDir, ['compile', path.join(tmp, 'art-profile.txt'), path.join(tmp, 'profile'), ...dex]);
      if (!completeProfile(tmp)) throw new Error('profgen did not write all profile files');
    }
  });
  return { dir: out, cached: false, profileDir };
}

// ---- 2b. the ART baseline profile ---------------------------------------------------------------------------------

/** The runtime's rules (human-readable, with wildcards). */
export const BASELINE_RULES = path.join(ANDROID_DIR, 'runtime/baseline-prof.txt');
const PROFGEN_DRIVER = path.join(ANDROID_DIR, 'scripts/profgen/NNProfgen.java');
// bump to rebuild every cached profile (a change of how they are made that the inputs do not show)
const PROFGEN_VERSION = 'profgen-1';

const PROFGEN_TIMEOUT = 30_000;
export const PROFILE_WARNING = 'next-native: building without the ART baseline profile';

function completeProfile(dir) {
  return ['baseline.prof', 'baseline.profm', 'art-profile.prof', 'dm/0/base.apk.dm']
    .every((f) => fs.statSync(path.join(dir, 'profile', f), { throwIfNoEntry: false })?.size > 0);
}

// A failed compiler must leave neither a cache hit nor a partial directory.
async function cacheDirectory(dir, build) {
  const tmp = fs.mkdtempSync(`${dir}.tmp-`);
  try {
    await build(tmp);
    fs.rmSync(dir, { recursive: true, force: true });
    replaceAtomic(tmp, dir);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * The profgen classes (com/android/tools/profgen in tc.profgenJar: Android Studio's plugins/android/lib/android.jar)
 * and NNProfgen.class, extracted and compiled once into the cache; the classpath to run NNProfgen with.
 */
async function profgenClasspath(tc, cacheDir) {
  const st = fs.statSync(tc.profgenJar);
  // Wildcard expansion reads program jars with ASM. Restoring or replacing it must refresh the extracted classes.
  const lib = path.dirname(tc.profgenJar);
  const name = fs.readdirSync(lib).filter((f) => /^asm-\d[\d.]*\.jar$/.test(f)).sort().pop();
  const asm = name && path.join(lib, name);
  const inputs = asm ? [PROFGEN_DRIVER, asm] : [PROFGEN_DRIVER];
  const dir = path.join(cacheDir, `profgen-${hashFiles(inputs, [tc.profgenJar, st.size, st.mtimeMs, tc.profgenJavaHome, PROFGEN_VERSION])}`);
  if (!cacheHit(dir) || !fs.existsSync(path.join(dir, 'NNProfgen.class'))) await cacheDirectory(dir, async (tmp) => {
    await unzipFiles(tc.profgenJar, tmp, { include: ['com/android/tools/profgen/*'], timeout: PROFGEN_TIMEOUT });
    if (asm) await unzipFiles(asm, tmp, { include: ['org/objectweb/asm/*'], timeout: PROFGEN_TIMEOUT });
    await run(tool(path.join(tc.profgenJavaHome, 'bin/javac')), ['-nowarn', '-cp', `${tmp}${path.delimiter}${tc.stdlib}`, '-d', tmp, PROFGEN_DRIVER], { timeout: PROFGEN_TIMEOUT });
    if (!fs.existsSync(path.join(tmp, 'NNProfgen.class'))) throw new Error('javac did not write NNProfgen.class');
  });
  return `${dir}${path.delimiter}${tc.stdlib}`;
}

export async function profgen(tc, cacheDir, args) {
  return run(tool(path.join(tc.profgenJavaHome, 'bin/java')), ['-XX:TieredStopAtLevel=1', '-XX:+UseSerialGC', '-cp', await profgenClasspath(tc, cacheDir), 'NNProfgen', ...args], { timeout: PROFGEN_TIMEOUT });
}

/** `rules` (wildcards) expanded against the program jars into exact rules, cached; the file. */
export async function expandProfile(tc, { rules, jars, cacheDir }) {
  const out = path.join(cacheDir, `profile-${hashFiles([...rules, ...jars], [PROFGEN_VERSION])}.txt`);
  if (cacheHit(out)) return out;
  const merged = `${out}.${process.pid}.rules.tmp`;
  const tmp = `${out}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(merged, rules.map((r) => fs.readFileSync(r, 'utf8')).join('\n'));
    await profgen(tc, cacheDir, ['expand', merged, tmp, ...jars]);
    replaceAtomic(tmp, out);
  } finally {
    fs.rmSync(merged, { force: true });
    fs.rmSync(tmp, { force: true });
  }
  return out;
}

// Retry without --art-profile under the ordinary unprofiled R8 key. Errors in that build still propagate.
export async function releaseDex(tc, inputs, baselineProfile, steps = new Steps()) {
  if (!baselineProfile?.length) return r8(tc, inputs);
  try {
    if (!tc.profgenJar) throw new Error('Android Studio’s profgen jar is missing');
    if (!tc.profgenJavaHome) throw new Error('profgen needs javac from Android Studio or a JDK 21 or newer');
    const profile = await steps.time('profile', () => expandProfile(tc, { rules: baselineProfile, jars: inputs.jars, cacheDir: inputs.cacheDir }));
    return await r8(tc, { ...inputs, profile });
  } catch (e) {
    const result = await r8(tc, inputs);
    const lines = String(e.message ?? e).trim().split(/[\r\n]+/);
    const cause = lines.find((l) => l.startsWith('Caused by: ')) ?? lines.find((l) => !/^\[.*\]$|^WARNING: |^Picked up |^\s+at /.test(l)) ?? lines[0];
    const message = cause.replace(/^Exception in thread "main" /, '').trim().split(/\.  +/)[0];
    console.error(`${PROFILE_WARNING} (${message}). The app starts a little slower the first times.`);
    return result;
  }
}

// ---- 3. manifest and resources -----------------------------------------------------------------------------------

/** Runtime permissions per next-native.config.json `permissions` kind (src/cli/permissions.ts): location = navigator.geolocation
 *  (both: Android 12+ lets the user pick approximate, which grants COARSE alone); microphone = a web island's getUserMedia (WebView's capture needs both). */
const PERMISSIONS = { location: ['ACCESS_COARSE_LOCATION', 'ACCESS_FINE_LOCATION'], microphone: ['RECORD_AUDIO', 'MODIFY_AUDIO_SETTINGS'] };

/** A `links` path pattern (`*` any characters, `?` one) as an intent filter's path attribute: a path, a prefix, or a
 *  pathPattern (its `.` / `.*`; a backslash escapes, written twice in XML); "" for `*` (every path). */
export function linkPathData(pattern) {
  if (pattern === '*') return '';
  if (!/[*?]/.test(pattern)) return `android:path="${xmlEscape(pattern)}"`;
  if (/^[^*?]*\*$/.test(pattern)) return `android:pathPrefix="${xmlEscape(pattern.slice(0, -1))}"`;
  return `android:pathPattern="${xmlEscape(pattern.replace(/[\\.]/g, (c) => `\\\\${c}`).replace(/\*/g, '.*').replace(/\?/g, '.'))}"`;
}

/** A `links` path pattern in a <uri-relative-filter-group> (API 35+: all its <data> must match). `P*S` (one `*` inside, S
 *  without `?`): a pathPattern of P, |S| characters and `.*`, and a pathSuffix S, which is exact. As a pathPattern `P.*S`,
 *  PatternMatcher's `.*` skips to the first character of S and does not backtrack (`/d/.*\\.pdf` misses `/d/a.b.pdf`);
 *  pathAdvancedPattern's `.*` is greedy, also without backtracking. Two `*` with text between stay a pathPattern (LIMITS). */
export function linkGroupData(pattern) {
  const m = /^([^*]*)\*+([^*?]+)$/.exec(pattern);
  if (!m) return linkPathData(pattern) || 'android:pathPattern=".*"';
  return `${linkPathData(`${m[1]}${'?'.repeat(m[2].length)}*`)} android:pathSuffix="${xmlEscape(m[2].replace(/\\/g, '\\\\').replace(/^@/, '\\@'))}"`; // (aapt2 reads a leading @ as a reference)
}

/** next-native.config.json `links` (NN_LINKS): App Links, one verified https filter on the hosts and paths. With
 *  `exclude`, the paths go into Android 15's <uri-relative-filter-group>s (API 35+), the exclusions first: the first group
 *  that matches decides, none = no match; a path <data> of the filter's own would match past them (IntentFilter.matchData:
 *  its paths OR the groups), so the filter has none. Below API 35 the groups are ignored: every path of the hosts reaches
 *  the app, which sends an excluded or unlisted one on to the browser (app/NNUniversalLinks.kt). */
function appLinksFilter(links) {
  if (!links) return '';
  const paths = links.paths.includes('*') ? [] : links.paths;
  const group = (allow, d) => `        <uri-relative-filter-group${allow ? '' : ' android:allow="false"'}><data ${d} /></uri-relative-filter-group>\n`;
  const exclude = links.exclude ?? [];
  return '\n      <!-- next-native.config.json `links` (src/cli/links.ts): https links to these hosts and paths open the app, verified\n'
    + '           against the domains\' assetlinks.json (app/NNUniversalLinks.kt: an excluded path goes on to the browser) -->\n'
    + '      <intent-filter android:autoVerify="true">\n'
    + '        <action android:name="android.intent.action.VIEW" />\n'
    + '        <category android:name="android.intent.category.DEFAULT" />\n'
    + '        <category android:name="android.intent.category.BROWSABLE" />\n'
    + '        <data android:scheme="https" />\n'
    + links.domains.map((h) => `        <data android:host="${xmlEscape(h)}" />\n`).join('')
    + (exclude.length
      ? '        <!-- Android 15+: `exclude` stays with the browser, then `paths`; the first group that matches decides -->\n'
        + exclude.map((p) => group(false, linkGroupData(p))).join('')
        + (paths.length ? paths : ['*']).map((p) => group(true, linkGroupData(p))).join('')
      : paths.map((p) => `        <data ${linkPathData(p)} />\n`).join(''))
    + '      </intent-filter>';
}

const LAUNCHER_FILTER = '      <intent-filter>\n        <action android:name="android.intent.action.MAIN" />\n        <category android:name="android.intent.category.LAUNCHER" />\n      </intent-filter>';

/** The manifest from templates/AndroidManifest.xml (or `template`) with this app's values. */
export function renderManifest(o, template = path.join(TEMPLATES, 'AndroidManifest.xml')) {
  const debug = o.config === 'debug';
  if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(o.applicationId)) throw new Error(`applicationId ${JSON.stringify(o.applicationId)}: segments of letters, digits and _ joined by dots (com.example.app)`);
  if (!JAVA_NAME.test(o.activity)) throw new Error(`activity ${JSON.stringify(o.activity)} is not a class name`);
  if (o.launcher && !JAVA_NAME.test(o.launcher)) throw new Error(`launcher ${JSON.stringify(o.launcher)} is not a class name`);
  // <activity-alias> elements (a share target's: src/cli/android/extension-targets.ts) after the activity they name: the
  // package parser takes an alias only when its target activity was declared before it
  const aliases = [];
  const children = (o.manifestApplication ?? '').replace(/[ \t]*<activity-alias\b(?:[^>"']|"[^"]*"|'[^']*')*?(?:\/>|>[\s\S]*?<\/activity-alias\s*>)\n?/g, (m) => { aliases.push(m); return ''; });
  const values = {
    applicationId: o.applicationId,
    label: androidString(o.label),
    activity: o.activity,
    scheme: `nn-${o.applicationId}`,
    applicationAttrs: (o.application ? `\n      android:name="${o.application}"` : '') +
      (debug || o.debuggable ? '\n      android:debuggable="true"' : '') +
      (cleartextHosts(o).length ? '\n      android:networkSecurityConfig="@xml/nn_network_security"' : '') +
      '\n      android:dataExtractionRules="@xml/nn_data_extraction_rules"',
    // a release build is profileable (simpleperf, heap dumps) only when it keeps its diagnostics: bench / test builds
    applicationChildren: (!debug && o.profileable ? '    <profileable android:shell="true" />\n' : '') + children +
      // next-native.config.json `signIn` (src/cli/sign-in.ts): the runtime's copy (app/NNSystemSignIn.kt)
      (o.signIn?.json ? `    <meta-data android:name="dev.nextnative.signIn" android:value="${androidString(o.signIn.json)}" />\n` : '') +
      // `links` (src/cli/links.ts): the runtime's copy (app/NNUniversalLinks.kt)
      (o.links ? `    <meta-data android:name="dev.nextnative.links" android:value="${androidString(JSON.stringify(o.links))}" />\n` : ''),
    // a sign-in scheme other than nn-<applicationId> (signIn.scheme, or an iOS bundle id that differs): routed here too
    signInScheme: (o.signIn?.scheme ? `\n        <data android:scheme="${xmlEscape(o.signIn.scheme)}" />` : '') +
      (o.schemes ?? []).map((s) => `\n        <data android:scheme="${xmlEscape(s)}" />`).join(''),
    appLinks: appLinksFilter(o.links),
    // the home screen's icon: the main activity, or `launcher`'s activity in its place (Next Native Go's shell:
    // dev/NNGoLauncher.kt, whose start leaves a project's activity over the singleTask main activity in place)
    launcher: o.launcher ? '' : `\n${LAUNCHER_FILTER}`,
    launcherActivity: o.launcher ? `\n    <activity android:name="${o.launcher}" android:exported="true">\n${LAUNCHER_FILTER}\n    </activity>` : '',
    activityAliases: aliases.length ? `\n${aliases.join('').replace(/\n$/, '')}` : '',
    activityAttrs: o.screenOrientation ? `\n        android:screenOrientation="${xmlEscape(o.screenOrientation)}"` : '',
    permissions: (o.permissions ?? []).flatMap((k) => PERMISSIONS[k] ?? []).map((n) => `\n  <uses-permission android:name="android.permission.${n}" />`).join('') +
      (o.manifestTop ?? '') +
      (o.signIn?.queries ? '\n  <queries><intent><action android:name="android.support.customtabs.action.CustomTabsService" /></intent></queries>' : '') +
      // `links`: the browsers, for a link of the app's domains that stays on the web (Android 11+ hides them)
      (o.links ? '\n  <queries><intent><action android:name="android.intent.action.VIEW" /><category android:name="android.intent.category.BROWSABLE" /><data android:scheme="https" /></intent></queries>' : ''),
  };
  return fs.readFileSync(template, 'utf8').replace(/\{\{(\w+)\}\}/g, (_, k) => {
    if (!(k in values)) throw new Error(`manifest template: unknown placeholder {{${k}}}`);
    return values[k];
  });
}

/** The canvas colours' resources (NN_CANVAS_LIGHT / NN_CANVAS_DARK): aapt2's #rgb, #argb, #rrggbb or #aarrggbb only,
 *  never markup in values/*.xml (antigravity-security L9). */
export function colorsXml(light, dark) {
  for (const c of [light, dark]) if (!/^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(c)) throw new Error(`NN_CANVAS_LIGHT / NN_CANVAS_DARK: ${JSON.stringify(c)} is not a #rrggbb colour`);
  const v = (c) => `<resources>\n  <color name="nn_canvas">${c}</color>\n  <color name="nn_icon_background">#FF171717</color>\n</resources>\n`;
  return { 'values/nn_colors.xml': v(light), 'values-night/nn_colors.xml': v(dark) };
}

/**
 * The shell's theme, light and night: edge-to-edge bars and the launch: Android 12+'s SplashScreen of the splash's
 * background and icon (`NN_SPLASH_RES`, src/cli/splash.ts: whatever it has) or of the canvas colour and the launcher
 * icon; API 29–30, which have no SplashScreen, start on a window background of the same (`nn_splash_window`), and the
 * first page puts the canvas there (NNScreen.applyWindowBackground).
 */
export function themesXml(splashRes) {
  const has = (rel) => !!splashRes && fs.existsSync(path.join(splashRes, rel));
  const text = (rel) => (has(rel) ? fs.readFileSync(path.join(splashRes, rel), 'utf8') : '');
  const background = text('values/nn_splash.xml').includes('name="nn_splash_background"') ? '@color/nn_splash_background' : '@color/nn_canvas';
  const items = [`<item name="android:windowSplashScreenBackground">${background}</item>`];
  // the system bars' icons readable on the splash's colour (Edge's #0d0d0d on a light-mode phone: light icons), as the
  // runtime keeps them while its splash holds (NNSplash.applyBars); the page's own after it
  const splashHex = (rel) => text(rel).match(/name="nn_splash_background">#([0-9a-fA-F]{8})</)?.[1];
  const lightBars = (night) => {
    const argb = splashHex(night ? 'values-night/nn_splash_colors.xml' : 'values/nn_splash.xml');
    if (!argb) return !night;
    const lin = (i) => { const v = parseInt(argb.slice(2 + i * 2, 4 + i * 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * lin(0) + 0.7152 * lin(1) + 0.0722 * lin(2) >= 0.179;
  };
  if (has('drawable/nn_splash_icon.xml')) items.push('<item name="android:windowSplashScreenAnimatedIcon">@drawable/nn_splash_icon</item>');
  if (has('values/nn_splash_duration.xml')) items.push('<item name="android:windowSplashScreenAnimationDuration">@integer/nn_splash_icon_duration</item>');
  if (has('drawable/nn_splash_branding.xml')) items.push('<item name="android:windowSplashScreenBrandingImage">@drawable/nn_splash_branding</item>');
  const style = (night, windowBackground) => `<?xml version="1.0" encoding="utf-8"?>
<!-- generated by build-direct.mjs (themesXml) -->
<resources>
  <style name="NNTheme" parent="@android:style/Theme.Material${night ? '' : '.Light'}.NoActionBar">
    <item name="android:windowBackground">${windowBackground}</item>
    <item name="android:statusBarColor">@android:color/transparent</item>
    <item name="android:navigationBarColor">@android:color/transparent</item>
    <item name="android:windowLightStatusBar">${lightBars(night)}</item>
    <item name="android:windowLightNavigationBar">${lightBars(night)}</item>
    ${items.join('\n    ')}
  </style>
</resources>
`;
  const window = has('drawable/nn_splash_window.xml') ? '@drawable/nn_splash_window' : '@color/nn_canvas';
  const out = { 'values/themes.xml': style(false, window), 'values-night/themes.xml': style(true, window) };
  if (window !== '@color/nn_canvas') Object.assign(out, { 'values-v31/themes.xml': style(false, '@color/nn_canvas'), 'values-night-v31/themes.xml': style(true, '@color/nn_canvas') });
  return out;
}

/** The dev servers' hosts a debug build reaches over cleartext HTTP: `localhost` (`next-native dev android` maps both
 *  servers there with adb reverse), 127.0.0.1 and the emulator's alias for the Mac, 10.0.2.2. */
export const DEV_CLEARTEXT_HOSTS = ['localhost', '127.0.0.1', '10.0.2.2'];

/** Hosts this build may reach over cleartext HTTP (Android refuses it by default): `NN_CLEARTEXT_HOSTS`
 *  (next-native.config.json `android.cleartextHosts`), plus the dev servers' in debug builds. Everything else needs
 *  HTTPS, in debug builds too. */
export function cleartextHosts(o) {
  const hosts = [...(o.config === 'debug' ? DEV_CLEARTEXT_HOSTS : []), ...(o.cleartextHosts ?? [])];
  return [...new Set(hosts.map((h) => h.trim().toLowerCase()).filter(Boolean))];
}

/** res/xml/nn_data_extraction_rules.xml (Android 12+): nothing of the app's data goes to a cloud backup or to a new
 *  device in a device-to-device transfer. android:allowBackup="false" stops only the cloud backup there; the transfer
 *  still copied web storage (localStorage, IndexedDB, cookies) and the OTA deployments (sec-runtime-native, review-2). */
const DATA_EXTRACTION_XML = (() => {
  const domains = ['root', 'file', 'database', 'sharedpref', 'external', 'device_root', 'device_file', 'device_database', 'device_sharedpref'];
  const excludes = domains.map((d) => `    <exclude domain="${d}" path="." />`).join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>\n<!-- generated by build-direct.mjs: no backup, no device-to-device transfer -->\n<data-extraction-rules>\n` +
    `  <cloud-backup>\n${excludes}\n  </cloud-backup>\n  <device-transfer>\n${excludes}\n  </device-transfer>\n</data-extraction-rules>\n`;
})();

/** res/xml/nn_network_security.xml: cleartext only to `hosts` (no subdomains), the platform default elsewhere. */
function networkSecurityXml(hosts) {
  // `*`: Next Native Go's shell (NN_GO_SHELL), which reaches any computer's `next-native go` session on the LAN
  if (hosts.includes('*')) return `<?xml version="1.0" encoding="utf-8"?>\n<!-- generated by build-direct.mjs: cleartext HTTP everywhere (Next Native Go) -->\n<network-security-config>\n  <base-config cleartextTrafficPermitted="true" />\n</network-security-config>\n`;
  const domains = hosts.map((h) => `    <domain includeSubdomains="false">${xmlEscape(h)}</domain>`).join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>\n<!-- generated by build-direct.mjs: cleartext HTTP to these hosts only -->\n<network-security-config>\n` +
    `  <domain-config cleartextTrafficPermitted="true">\n${domains}\n  </domain-config>\n</network-security-config>\n`;
}

/**
 * Windows: the longest of `files` when it reaches 260 characters (MAX_PATH), as an error message; else null. Google's
 * aapt2 for Windows does not see such paths (LongPathsEnabled does not change it): `compile --dir` silently skips their
 * resources and `link` fails with "resource style/NNTheme not found".
 */
export function windowsPathLimit(files, platform = process.platform) {
  if (platform !== 'win32') return null;
  const long = files.reduce((a, f) => (f.length > a.length ? f : a), '');
  if (long.length < 260) return null;
  return `the Android build needs paths of up to ${long.length} characters here (${long}), and Google's aapt2 on Windows cannot open 260 or more, `
    + `LongPathsEnabled or not: move the app to a folder at least ${long.length - 259} characters shorter (C:\\src\\<app>, not deep in Documents or OneDrive)`;
}

/**
 * aapt2 compile + link: base.apk (binary XML, resources.arsc) and, for the AAB, the proto-format twin. Cached in
 * `workDir` by the inputs. `resDirs` are compiled in order (later ones overlay earlier ones).
 */
export async function linkResources(tc, o) {
  const resDirs = o.resDirs.filter((d) => fs.existsSync(d));
  const genDir = path.join(o.workDir, 'res-gen');
  const manifest = path.join(o.workDir, 'AndroidManifest.xml');
  const manifestText = o.manifestText;
  const colors = { ...(o.canvas ? colorsXml(o.canvas.light, o.canvas.dark) : {}), ...themesXml(o.splashRes) };
  const hosts = cleartextHosts(o);
  if (hosts.length) colors['xml/nn_network_security.xml'] = networkSecurityXml(hosts);
  colors['xml/nn_data_extraction_rules.xml'] = DATA_EXTRACTION_XML;
  const rPackages = o.rPackages ?? [];
  const javaDir = path.join(o.workDir, 'r-java');
  const rJava = rPackages.map((p) => path.join(javaDir, ...p.split('.'), 'R.java'));
  const key = hashFiles(resDirs.flatMap((d) => listFiles(d)), [manifestText, JSON.stringify(colors), o.minSdk, o.targetSdk, o.versionCode,
    o.versionName, tc.aapt2, platformHash(tc), o.proto ? 'proto' : '', ...(rPackages.length ? [`r=${rPackages.join(':')}`] : [])]);
  const keyFile = path.join(o.workDir, 'resources.key');
  const base = path.join(o.workDir, 'base.apk');
  const proto = path.join(o.workDir, 'base-proto.apk');
  const rules = path.join(o.workDir, 'aapt2-rules.pro');
  if (fs.existsSync(keyFile) && fs.readFileSync(keyFile, 'utf8') === key && fs.existsSync(base) && (!o.proto || fs.existsSync(proto)) && rJava.every((f) => fs.existsSync(f))) {
    return { base, proto: o.proto ? proto : null, rules, rJava, cached: true };
  }
  fs.rmSync(genDir, { recursive: true, force: true });
  for (const [rel, text] of Object.entries(colors)) {
    fs.mkdirSync(path.dirname(path.join(genDir, rel)), { recursive: true });
    fs.writeFileSync(path.join(genDir, rel), text);
  }
  fs.writeFileSync(manifest, manifestText);
  const tooLong = windowsPathLimit([manifest, base, proto, ...[...resDirs, genDir].flatMap((d) => listFiles(d))]);
  if (tooLong) throw new Error(tooLong);
  const flats = [];
  for (const [i, dir] of [...resDirs, genDir].entries()) {
    const flat = path.join(o.workDir, `res-${i}.flat.zip`);
    await run(tc.aapt2, ['compile', '--dir', dir, '-o', flat]);
    flats.push(flat);
  }
  const link = (out, extra) => run(tc.aapt2, ['link', '-o', out, '-I', tc.platform, '--manifest', manifest, '--auto-add-overlay',
    '--min-sdk-version', String(o.minSdk), '--target-sdk-version', String(o.targetSdk), '--version-code', String(o.versionCode),
    '--version-name', o.versionName, '--no-version-vectors', ...extra, ...flats.flatMap((f) => ['-R', f])]);
  fs.rmSync(javaDir, { recursive: true, force: true });
  await link(base, ['--proguard', rules, ...(rPackages.length ? ['--java', javaDir, '--extra-packages', rPackages.join(':')] : [])]);
  if (o.proto) await link(proto, ['--proto-format']);
  fs.writeFileSync(keyFile, key);
  return { base, proto: o.proto ? proto : null, rules, rJava, cached: false };
}

/** The R classes of packages' libraries (linkResources' R.java of NN_R_PACKAGES: the app's resource ids, which the
 *  library's code reads as <its package>.R) as one jar, cached by their text. */
async function rClassesJar(tc, { sources, cacheDir }) {
  const key = hashFiles(sources, [tc.javaHome]);
  const out = path.join(cacheDir, `r-classes-${key}.jar`);
  if (cacheHit(out)) return out;
  const dir = fs.mkdtempSync(path.join(cacheDir, 'r-classes-tmp-'));
  try {
    await run(tool(path.join(tc.javaHome, 'bin/javac')), ['--release', '11', '-nowarn', '-encoding', 'UTF-8', '-d', path.join(dir, 'classes'), ...sources]);
    await run(tool(path.join(tc.javaHome, 'bin/jar')), ['cf', path.join(dir, 'r.jar'), '-C', path.join(dir, 'classes'), '.']);
    replaceAtomic(path.join(dir, 'r.jar'), out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return out;
}

// ---- 4. packaging -----------------------------------------------------------------------------------------------

/** Packages' .aar jni/<abi>/*.so into `libs` ({abi: {name: file}}) for every ABI built: an ABI one lacks, or a name
 *  next-native or another package has in lib/<abi>/ already, is an error naming both owners. */
export function addPackageLibs(libs, extraJni, abis) {
  const libOwner = {};
  for (const { dir, owner } of extraJni) {
    for (const abi of abis) {
      const d = path.join(dir, abi);
      if (!fs.existsSync(d)) throw new Error(`${owner}: jni/ has no ${abi} libraries (it has: ${fs.readdirSync(dir).join(', ')}): the app is built for ${abis.join(', ')}`);
      for (const f of fs.readdirSync(d).filter((x) => x.endsWith('.so'))) {
        if (libs[abi]?.[f]) throw new Error(`${owner}: jni/${abi}/${f}: ${libOwner[`${abi}/${f}`] ?? 'next-native'} has lib/${abi}/${f} already`);
        (libs[abi] ??= {})[f] = path.join(d, f);
        libOwner[`${abi}/${f}`] = owner;
      }
    }
  }
  return libs;
}

/** Lays out `stage/` (dex, lib/<abi>, assets/nn → the bundle) for zip.
 *  @param {string} dir
 *  @param {{ dexDirs: string[], libs: Record<string, Record<string, string>>, bundleDir: string | null, profileDir?: string | null,
 *    aab?: boolean, extraAssets?: { dir: string, owner: string }[] }} o */
export function stage(dir, { dexDirs, libs, bundleDir, profileDir = null, aab = false, extraAssets = [] }) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const dexFiles = dexDirs.flatMap((d) => fs.readdirSync(d).filter((f) => /^classes\d*\.dex$/.test(f)).sort((a, b) => dexIndex(a) - dexIndex(b)).map((f) => path.join(d, f)));
  const dexOut = aab ? path.join(dir, 'dex') : dir;
  fs.mkdirSync(dexOut, { recursive: true });
  dexFiles.forEach((f, i) => linkOrCopy(f, path.join(dexOut, i === 0 ? 'classes.dex' : `classes${i + 1}.dex`)));
  for (const [abi, files] of Object.entries(libs)) {
    fs.mkdirSync(path.join(dir, 'lib', abi), { recursive: true });
    for (const [name, file] of Object.entries(files)) fs.copyFileSync(file, path.join(dir, 'lib', abi, name));
  }
  if (bundleDir && fs.existsSync(bundleDir)) {
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    linkPath(bundleDir, path.join(dir, 'assets', 'nn'));
  }
  // packages' .aar assets beside the bundle (a name the shell or another package uses: an error naming both)
  const assetOwners = new Map(['nn', 'dexopt', 'art-profile'].map((n) => [n, 'next-native']));
  for (const { dir: from, owner } of extraAssets) {
    for (const name of fs.readdirSync(from)) {
      if (assetOwners.has(name)) throw new Error(`${owner}: assets/${name}: ${assetOwners.get(name)} has assets/${name} already`);
      assetOwners.set(name, owner);
      fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
      fs.cpSync(path.join(from, name), path.join(dir, 'assets', name), { recursive: true });
    }
  }
  // the APK's copies of the baseline profile (the AAB's goes into BUNDLE-METADATA, assembleAab):
  //   assets/dexopt/baseline.prof(m)   where AGP puts it: Play reads it from an APK upload, androidx.profileinstaller
  //                                    (not used here) from the app; the platform does not
  //   assets/art-profile/baseline.prof the profile (0.1.5) ART Service itself compiles at install on a plain install
  //                                    without a .dm (API 37 emulator: speed-profile, reason install; not incremental
  //                                    installs: run-from-apk)
  if (profileDir && !aab) {
    fs.mkdirSync(path.join(dir, 'assets/dexopt'), { recursive: true });
    for (const f of ['baseline.prof', 'baseline.profm']) linkOrCopy(path.join(profileDir, f), path.join(dir, 'assets/dexopt', f));
    fs.mkdirSync(path.join(dir, 'assets/art-profile'), { recursive: true });
    linkOrCopy(path.join(profileDir, 'art-profile.prof'), path.join(dir, 'assets/art-profile/baseline.prof'));
  }
  return { dex: dexFiles.length > 0, lib: Object.keys(libs).length > 0, assets: !!bundleDir && fs.existsSync(bundleDir) };
}
const dexIndex = (f) => Number(/classes(\d*)\.dex/.exec(f)[1] || 1);
const linkOrCopy = (from, to) => { try { fs.linkSync(from, to); } catch { fs.copyFileSync(from, to); } };

/** keystore, alias and passwords: NN_KEYSTORE… or the debug keystore (created like Android Studio does when missing). */
async function signingKey(tc, env) {
  const ks = env.NN_KEYSTORE ?? tc.keystore;
  const k = { ks, pass: env.NN_KEYSTORE_PASS ?? 'android', alias: env.NN_KEY_ALIAS ?? 'androiddebugkey', keyPass: env.NN_KEY_PASS ?? env.NN_KEYSTORE_PASS ?? 'android' };
  if (!fs.existsSync(ks)) {
    if (env.NN_KEYSTORE) throw new Error(`NN_KEYSTORE ${ks} does not exist`);
    fs.mkdirSync(path.dirname(ks), { recursive: true });
    await run(tc.keytool, ['-genkeypair', '-keystore', ks, '-storepass', 'android', '-alias', 'androiddebugkey', '-keypass', 'android',
      '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000', '-dname', 'CN=Android Debug,O=Android,C=US']);
  }
  return k;
}

/**
 * apksigner's JVM with an AppCDS archive of its classes (made on the first run, kept in the cache): about 30 ms less
 * JVM start per signature, which is most of an assets-only repack.
 */
function apksignerJvm(tc, cacheDir) {
  const base = ['-XX:TieredStopAtLevel=1', '-XX:+UseSerialGC'];
  if (!cacheDir) return base;
  const id = hashFiles([path.join(tc.javaHome, 'release')], [tc.apksignerJar, fs.statSync(tc.apksignerJar).size], '/');
  const jsa = path.join(cacheDir, `apksigner-${id}.jsa`);
  if (cacheHit(jsa)) return [...base, `-XX:SharedArchiveFile=${jsa}`];
  return [...base, `-XX:ArchiveClassesAtExit=${jsa}`];
}

/**
 * base.apk + stage → unsigned → zipalign -P 16 → apksigner. The zip of base.apk + dex + libs is kept in `workDir` by
 * `preKey` (the resources, dex and library inputs), so a new bundle only appends `assets/`. Assets are deflated at
 * level 9 for release and 1 for debug (the dev loop's repack time; the dev shell's size does not matter).
 */
export async function assembleApk(tc, { base, stageDir, out, v4, minSdk, release = true, preKey = null, workDir = null, cacheDir = null, env = process.env }) {
  const unsigned = `${out}.unsigned`;
  const aligned = `${out}.aligned`;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const entries = fs.readdirSync(stageDir);
  const pre = workDir && preKey ? path.join(workDir, 'pre-assets.apk') : null;
  if (pre && fs.existsSync(pre) && fs.existsSync(`${pre}.key`) && fs.readFileSync(`${pre}.key`, 'utf8') === preKey) {
    fs.copyFileSync(pre, unsigned);
  } else {
    fs.copyFileSync(base, unsigned);
    const plain = entries.filter((e) => e === 'lib' || /^classes\d*\.dex$/.test(e));
    // dex and libnn.so stored (minSdk ≥ 28: ART maps uncompressed dex; libs load from the APK, 16 KB aligned below)
    if (plain.length) await zipFiles(unsigned, stageDir, plain, { level: 0 });
    if (pre) {
      fs.copyFileSync(unsigned, pre);
      fs.writeFileSync(`${pre}.key`, preKey);
    }
  }
  if (entries.includes('assets')) {
    // two passes: Info-ZIP 3.0 ignores `-n <suffixes>` once a compression level is given
    const patterns = STORED_SUFFIXES.flatMap((s) => [`*${s}`, `*${s.toUpperCase()}`]);
    await zipFiles(unsigned, stageDir, ['assets'], { level: 0, include: patterns });
    await zipFiles(unsigned, stageDir, ['assets'], { level: release ? 9 : 1, exclude: patterns });
  }
  await run(tc.zipalign, ['-f', '-P', '16', '4', unsigned, aligned]);
  const k = await signingKey(tc, env);
  // debug builds with the debug keystore: v2 in Node (apk-sign.mjs); otherwise apksigner (v2 + v3, v4 on request)
  const signer = env.NN_SIGNER ?? (!release && !env.NN_KEYSTORE && !v4 && minSdk >= 24 && cacheDir ? 'node' : 'apksigner');
  if (signer === 'node') {
    signApkV2(aligned, out, exportKey(tc.java, cacheDir, k));
    fs.rmSync(unsigned, { force: true });
    fs.rmSync(aligned, { force: true });
    return out;
  }
  // the passwords through the environment (`env:`), not the command line (ps shows it to every local user)
  try {
    await run(tc.java, [...apksignerJvm(tc, cacheDir), '-jar', tc.apksignerJar, 'sign', '--ks', k.ks,
      '--ks-pass', 'env:NN_SIGN_STORE_PASS', '--ks-key-alias', k.alias, '--key-pass', 'env:NN_SIGN_KEY_PASS', '--v1-signing-enabled', minSdk >= 24 ? 'false' : 'true', '--v4-signing-enabled', v4 ? 'true' : 'false',
      '--out', out, aligned], { env: { ...process.env, NN_SIGN_STORE_PASS: k.pass, NN_SIGN_KEY_PASS: k.keyPass } });
  } finally { // also after a failed signature (a wrong password: 2 × the APK's size left in the build folder)
    fs.rmSync(unsigned, { force: true });
    fs.rmSync(aligned, { force: true });
  }
  return out;
}

/** The base module zip from the proto resources + stage, then `bundletool build-bundle`. */
export async function assembleAab(tc, { proto, stageDir, out, workDir, profileDir = null }) {
  if (!tc.bundletool) throw new Error('bundletool not found (com.android.tools.build:bundletool in ~/.gradle caches, or NN_BUNDLETOOL_CP)');
  const mod = path.join(workDir, 'aab-base');
  fs.rmSync(mod, { recursive: true, force: true });
  await unzipFiles(proto, mod);
  fs.mkdirSync(path.join(mod, 'manifest'), { recursive: true });
  fs.renameSync(path.join(mod, 'AndroidManifest.xml'), path.join(mod, 'manifest', 'AndroidManifest.xml'));
  for (const e of fs.readdirSync(stageDir)) linkPath(path.join(stageDir, e), path.join(mod, e));
  const zip = path.join(workDir, 'base.zip');
  fs.rmSync(zip, { force: true });
  await zipFiles(zip, mod, fs.readdirSync(mod), { level: 6 });
  const config = path.join(workDir, 'BundleConfig.json');
  fs.writeFileSync(config, JSON.stringify({
    optimizations: { uncompressNativeLibraries: { enabled: true, alignment: 'PAGE_ALIGNMENT_16K' }, uncompressDexFiles: { enabled: true } },
    compression: { uncompressedGlob: ['assets/nn/**/*.rscz', 'assets/nn/**/*.pack', 'assets/nn/**/*.hbc'] },
  }));
  fs.rmSync(out, { force: true });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await run(tc.java, ['-Xmx1g', '-cp', tc.bundletool, 'com.android.tools.build.bundletool.BundleToolMain', 'build-bundle',
    `--modules=${zip}`, `--output=${out}`, `--config=${config}`,
    // the baseline profile where Play reads it (AGP's place): Play compiles it at install, a cloud profile's head start
    ...(profileDir ? ['baseline.prof', 'baseline.profm'].map((f) => `--metadata-file=com.android.tools.build.profiles/${f}:${path.join(profileDir, f)}`) : [])]);
  return out;
}

/**
 * Signs an AAB with jarsigner (bundletool writes it unsigned; Play wants the upload key's JAR signature,
 * docs/guides/store-release.md). The passwords go through the environment (`-storepass:env`), not the command line.
 */
export async function signAab(tc, aab, k) {
  const jarsigner = tc.javaHome && path.join(tc.javaHome, 'bin/jarsigner');
  if (!jarsigner || !fs.existsSync(jarsigner)) throw new Error(`jarsigner not found in the JDK (${tc.javaHome}): needed to sign ${aab}`);
  await run(jarsigner, ['-keystore', k.ks, '-storepass:env', 'NN_SIGN_STORE_PASS', '-keypass:env', 'NN_SIGN_KEY_PASS',
    '-sigalg', 'SHA256withRSA', '-digestalg', 'SHA-256', aab, k.alias], { env: { ...process.env, NN_SIGN_STORE_PASS: k.pass, NN_SIGN_KEY_PASS: k.keyPass } });
  return aab;
}

// ---- 5. the whole APK --------------------------------------------------------------------------------------------

/**
 * Builds one APK (and optionally an AAB). Layers: native (per ABI), runtime Kotlin (+ its dex), app Kotlin, R8,
 * resources; each is cached by its inputs, so an assets-only change only re-zips and re-signs.
 */
export async function buildApk(o) {
  const env = o.env ?? process.env;
  const tools = o.toolchain ?? findToolchain(env, env.NN_COMPILE_SDK || o.targetSdk);
  requireTools(tools, ['sdk', 'platform', 'buildTools', 'javaHome', 'kotlinc', 'stdlib', ...(o.jniSources?.length ? ['ndk'] : [])]);
  const tc = { ...tools, platformHash: fileSha(tools.platform) };
  const s = new Steps();
  const cacheDir = o.cacheDir;
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(o.workDir, { recursive: true });
  const release = o.config === 'release';
  const aabAbis = o.aab ? o.aabAbis : [];
  const abis = [...new Set([...o.abis, ...aabAbis])];
  const cached = {};

  // native and Kotlin in parallel: they are independent
  const engine = o.jsEngine ?? 'none';
  // first: a Hermes build downloads and unpacks its inputs once, before the parallel steps use them
  const engineJars = await s.time('engine', () => engineClasses(engine, cacheDir, run));
  const prebuilt = [];
  // each library's time apart (native:libnn, native:libjsi, …) and the ones taken from NN_PREBUILT_DIR
  const timedNative = (t, opts) => s.time(`native:${opts.name ?? 'libnn'}`, async () => {
    const r = await buildNative(t, opts);
    if (r.prebuilt) prebuilt.push(path.basename(r.file));
    return r;
  });
  const nativeP = o.jniSources?.length
    ? s.time('native', async () => {
      const libs = {};
      for (const abi of abis) {
        const r = await timedNative(tc, { sources: o.jniSources, yoga: o.yoga, abi, minSdk: o.minSdk, cacheDir, includes: o.jniIncludes ?? [] });
        const js = await buildJsLibs(tc, { engine, abi, minSdk: o.minSdk, cacheDir, buildNative: timedNative, run });
        libs[abi] = { 'libnn.so': r.file, ...js.files };
        cached.native = (cached.native ?? true) && r.cached && js.cached;
      }
      return libs;
    })
    : Promise.resolve({});
  // the islands as the engine's bytecode (a symlinked copy of the bundle with x.js replaced by x.hbc)
  const bytecodeP = s.time('bytecode', () => bytecodeBundle({ engine, bundleDir: o.bundleDir, outDir: o.workDir, cacheDir, run, hashFiles, listFiles }));
  const kotlinP = s.time('kotlin', async () => {
    const runtime = await s.time('kotlin:runtime', () => compileKotlin(tc, { sources: o.runtimeKotlin, classpath: [tc.stdlib], cacheDir, name: 'kt-runtime' }));
    if (runtime?.prebuilt) prebuilt.push(path.basename(runtime.file));
    const app = o.appKotlin?.length
      ? await s.time('kotlin:app', () => compileKotlin(tc, { sources: o.appKotlin, classpath: [tc.stdlib, ...(runtime ? [runtime.file] : []), ...(o.extraJars ?? [])], cacheDir, name: 'kt-app',
        // a package's library built with a newer Kotlin than this kotlinc (its metadata version) still links
        flags: o.extraJars?.length ? ['-Xskip-metadata-version-check'] : [] }))
      : null;
    cached.kotlin = (runtime?.cached ?? true) && (app?.cached ?? true);
    return { runtime, app };
  });
  const resP = s.time('resources', () => linkResources(tc, { ...o, proto: o.aab, resDirs: o.resDirs }));
  // debug: the jars that do not come from kotlinc (kotlin-stdlib, the engine's) dex while it compiles
  const fixedDexP = release ? null : Promise.all([
    dexJar(tc, { jar: tc.stdlib, minSdk: o.minSdk, cacheDir, name: 'dex-stdlib' }),
    ...engineJars.map((jar, i) => dexJar(tc, { jar, minSdk: o.minSdk, cacheDir, name: `dex-engine${i}` })),
    ...(o.extraJars ?? []).map((jar, i) => dexJar(tc, { jar, minSdk: o.minSdk, cacheDir, name: `dex-extra${i}` })),
  ]);
  fixedDexP?.catch(() => {});

  const [libs, kt, res, bytecode] = await Promise.all([nativeP, kotlinP, resP, bytecodeP]);
  cached.resources = res.cached;
  // packages' .aars: their libraries' R classes (javac), their jni libraries for every ABI built
  const rJar = res.rJava?.length ? await s.time('r-classes', () => rClassesJar(tc, { sources: res.rJava, cacheDir })) : null;
  addPackageLibs(libs, o.extraJni ?? [], abis);
  const bundleDir = bytecode?.dir ?? o.bundleDir;

  let profileDir = null;
  const dexDirs = await s.time(release ? 'r8' : 'dex', async () => {
    if (release) {
      const jars = [kt.runtime?.file, kt.app?.file, tc.stdlib, ...engineJars, ...(o.extraJars ?? []), rJar].filter(Boolean);
      const engineRules = ENGINE_PROGUARD[engine] ? [writeRules(cacheDir, engine, ENGINE_PROGUARD[engine])] : [];
      const r = await releaseDex(tc, { jars, rules: [res.rules, ...(o.proguardRules ?? []).filter((f) => fs.existsSync(f)), ...engineRules], minSdk: o.minSdk, cacheDir }, o.baselineProfile, s);
      cached.dex = r.cached;
      profileDir = r.profileDir;
      return [r.dir];
    }
    const [runtimeDex, appDex, [stdlibDex, ...engineAndExtraDex], rDex] = await Promise.all([
      kt.runtime && dexJar(tc, { jar: kt.runtime.file, classpath: [tc.stdlib], minSdk: o.minSdk, cacheDir, name: 'dex-runtime' }),
      kt.app && dexJar(tc, { jar: kt.app.file, classpath: [tc.stdlib, kt.runtime.file, ...(o.extraJars ?? [])], minSdk: o.minSdk, cacheDir, name: 'dex-app' }),
      fixedDexP,
      rJar && dexJar(tc, { jar: rJar, minSdk: o.minSdk, cacheDir, name: 'dex-r' }),
    ]);
    const parts = [runtimeDex, stdlibDex, appDex, ...engineAndExtraDex, rDex]; // the dex order of the APK (classes.dex first)
    cached.dex = parts.every((p) => !p || p.cached);
    return parts.filter(Boolean).map((p) => p.dir);
  });

  // aapt2 already stamped the expected hash. On fallback relink the same resources with the actual versionName.
  const identity = !profileDir && o.unprofiled ? o.unprofiled : o;
  if (identity.nativeHash !== o.nativeHash) {
    await s.time('resources', () => linkResources(tc, { ...o, proto: o.aab, versionName: identity.versionName }));
    cached.resources = false;
  }
  const apkLibs = Object.fromEntries(o.abis.filter((a) => libs[a]).map((a) => [a, libs[a]]));
  await s.time('package', async () => {
    stage(path.join(o.workDir, 'stage'), { dexDirs, libs: apkLibs, bundleDir, profileDir, extraAssets: o.extraAssets });
    // dex directories and libraries are content-addressed cache paths, base.apk is keyed by resources.key
    const preKey = [fs.readFileSync(path.join(o.workDir, 'resources.key'), 'utf8'), ...dexDirs, ...Object.values(apkLibs).flatMap((l) => Object.values(l)),
      ...(o.extraAssets ?? []).map((a) => a.dir)].join('\n');
    await assembleApk(tc, { base: res.base, stageDir: path.join(o.workDir, 'stage'), out: o.outApk, v4: o.v4, minSdk: o.minSdk, release, preKey,
      workDir: o.workDir, cacheDir, env });
  });
  // the dex metadata beside the APK (API 31+: profile 0.1.5): `adb install-multiple app.apk app.dm` installs it as Play
  // does a cloud profile (compiled speed-profile at install); a stale one goes when a build has none
  const dm = o.outApk.replace(/\.apk$/, '.dm');
  if (profileDir) fs.copyFileSync(path.join(profileDir, 'dm/0/base.apk.dm'), dm);
  else fs.rmSync(dm, { force: true });
  let aab = null;
  if (o.aab) {
    aab = await s.time('aab', async () => {
      stage(path.join(o.workDir, 'stage-aab'), { dexDirs, libs: Object.fromEntries(aabAbis.filter((a) => libs[a]).map((a) => [a, libs[a]])), bundleDir, aab: true, extraAssets: o.extraAssets });
      const out = await assembleAab(tc, { proto: res.proto, stageDir: path.join(o.workDir, 'stage-aab'), out: o.outAab, workDir: o.workDir, profileDir });
      // Play takes only a bundle signed with the app's upload key; without NN_KEYSTORE it stays unsigned (sizes, bundletool)
      if (env.NN_KEYSTORE) await signAab(tc, out, await signingKey(tc, env));
      return out;
    });
  }
  if (identity.nativeHash) fs.writeFileSync(`${o.outApk}.nnhash`, identity.nativeHash);
  const js = { engine, ...(bytecode ? { bytecode: { files: bytecode.files, sourceBytes: bytecode.inBytes, bytecodeBytes: bytecode.outBytes, cached: bytecode.cached } } : {}) };
  return { apk: o.outApk, aab, dm: profileDir ? dm : null, ms: s.ms, bytes: fs.statSync(o.outApk).size, cached, prebuilt, steps: s.steps, js };
}

/** An engine's R8 rules as a file in the cache (r8() reads rule files). */
function writeRules(cacheDir, engine, text) {
  const f = path.join(cacheDir, `proguard-${engine}-${crypto.createHash('sha256').update(text).digest('hex').slice(0, 12)}.pro`);
  if (!cacheHit(f)) fs.writeFileSync(f, text);
  return f;
}

// ---- the shell (CLI contract) ------------------------------------------------------------------------------------

/** Does any of `files` declare `activity` (package + class)? */
function declares(files, activity) {
  const pkg = activity.slice(0, activity.lastIndexOf('.'));
  const cls = activity.slice(activity.lastIndexOf('.') + 1);
  return files.some((f) => {
    const text = fs.readFileSync(f, 'utf8');
    return new RegExp(`^package\\s+${pkg.replace(/\./g, '\\.')}\\s*$`, 'm').test(text) && new RegExp(`\\bclass\\s+${cls}\\b`).test(text);
  });
}

/** The shell's sources: runtime/, plus stub/ while the runtime has no activity (or NN_SHELL forces one). */
export function shellSources(activity = 'dev.nextnative.runtime.MainActivity', force = process.env.NN_SHELL) {
  const runtimeKt = listFiles(path.join(ANDROID_DIR, 'runtime/kotlin'), ['.kt']);
  const runtimeJni = listFiles(path.join(ANDROID_DIR, 'runtime/jni'), ['.c', '.cc', '.cpp']);
  const stub = force === 'stub' || (force !== 'runtime' && !declares(runtimeKt, activity));
  const stubKt = stub ? listFiles(path.join(ANDROID_DIR, 'stub/kotlin'), ['.kt']) : [];
  const stubJni = stub ? listFiles(path.join(ANDROID_DIR, 'stub/jni'), ['.c', '.cc', '.cpp']) : [];
  return {
    shell: stub ? 'stub' : 'runtime',
    kotlin: [...runtimeKt, ...stubKt],
    jni: [...runtimeJni, ...stubJni],
    jniIncludes: [path.join(ANDROID_DIR, 'runtime/jni'), ...(stub ? [path.join(ANDROID_DIR, 'stub/jni')] : [])].filter((d) => fs.existsSync(d)),
  };
}

/** The dev layer (dev client, overlay, agent automation): debug builds only. */
export const DEV_ONLY_DIRS = ['runtime/kotlin/dev/nextnative/dev', 'runtime/kotlin/dev/nextnative/automation'].map((d) => path.join(ANDROID_DIR, d));
export const isDevOnly = (file) => DEV_ONLY_DIRS.some((d) => file.startsWith(d + path.sep));
/** Test hooks (testing/NNTestScript: the OTA scenarios' user on the page): only with NN_TEST_HOOKS=1, in no app's build. */
export const TEST_ONLY_DIR = path.join(ANDROID_DIR, 'runtime/kotlin/dev/nextnative/testing');
export const isTestOnly = (file) => file.startsWith(TEST_ONLY_DIR + path.sep);

/** The bench / trace switch (app/NNDiagnostics.kt, release-diagnostics-size): kept in debug builds and in release builds
 *  with NN_DIAGNOSTICS=1 (bench builds), NN_TEST_HOOKS=1 or NN_DEBUGGABLE=1 (test builds); every other release build
 *  compiles a copy with `ON = false`, so R8 drops the probes. */
export const DIAGNOSTICS_SOURCE = path.join(ANDROID_DIR, 'runtime/kotlin/dev/nextnative/app/NNDiagnostics.kt');
export const keepsDiagnostics = (config, env) => config !== 'release' || ['NN_DIAGNOSTICS', 'NN_TEST_HOOKS', 'NN_DEBUGGABLE'].some((k) => env[k] === '1');
/** The runtime's Kotlin with NNDiagnostics.ON = false when the build strips the probes (the copy lives in the cache). */
export function diagnosticsSources(files, config, env, cacheDir) {
  if (keepsDiagnostics(config, env)) return files;
  const text = fs.readFileSync(DIAGNOSTICS_SOURCE, 'utf8').replace('const val ON = true', 'const val ON = false');
  if (!text.includes('const val ON = false')) throw new Error(`${DIAGNOSTICS_SOURCE}: no "const val ON = true"`);
  const off = path.join(cacheDir, 'diagnostics-off', 'NNDiagnostics.kt');
  if (!fs.existsSync(off) || fs.readFileSync(off, 'utf8') !== text) {
    fs.mkdirSync(path.dirname(off), { recursive: true });
    const tmp = `${off}.${process.pid}`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, off);
  }
  return files.map((f) => (f === DIAGNOSTICS_SOURCE ? off : f));
}

/** The runtime's Kotlin a build compiles: `src.kotlin` (shellSources) without the dev layer in release builds, without
 *  the test hooks unless NN_TEST_HOOKS=1, and NNDiagnostics as keepsDiagnostics says (scripts/build-prebuilt.mjs too). */
export function runtimeKotlinSources(src, config, env, cacheDir) {
  const files = src.kotlin.filter((f) => (config !== 'release' || !isDevOnly(f)) && (env.NN_TEST_HOOKS === '1' || !isTestOnly(f)));
  return diagnosticsSources(files, config, env, cacheDir);
}

/** "<folder>\t<owner>" lines (NN_EXTRA_JNI, NN_EXTRA_ASSETS). */
const tabbed = (v) => (v ?? '').split('\n').filter(Boolean).map((l) => { const [dir, owner] = l.split('\t'); return { dir, owner: owner ?? dir }; });

/** Every file that goes into the shell besides the bundle: for the CLI's native hash. */
export function shellInputs() {
  return [
    ...listFiles(path.join(ANDROID_DIR, 'runtime')), ...listFiles(path.join(ANDROID_DIR, 'stub')),
    ...listFiles(TEMPLATES), ...listFiles(path.join(ANDROID_DIR, 'scripts'), ['.mjs', '.java']), ...listFiles(path.join(YOGA_DIR, 'yoga')),
  ];
}

/**
 * A release build that would ship a debugger to every app on the phone (security-review): Hermes's debugOptimized AAR
 * serves CDP on the device's 127.0.0.1:3852 when the app is launched with `--ez NNInspector true`, and any app may
 * launch the exported activity and connect to loopback: arbitrary JS in the app, with its cookies. Debuggable release
 * builds (NN_DEBUGGABLE=1: test builds) may.
 */
export function releaseProblem(config, env) {
  if (config === 'release' && env.NN_HERMES_VARIANT === 'debugOptimized' && env.NN_DEBUGGABLE !== '1') {
    return 'NN_HERMES_VARIANT=debugOptimized in a release build: any app on the phone could open its JS debugger (Hermes CDP on 127.0.0.1:3852). Use the release variant, or NN_DEBUGGABLE=1 for a test build.';
  }
  return null;
}

async function main() {
  const env = process.env;
  const config = env.NN_CONFIG ?? 'debug';
  if (!['debug', 'release'].includes(config)) throw new Error('NN_CONFIG must be debug or release');
  const problem = releaseProblem(config, env);
  if (problem) throw new Error(problem);
  const outApk = env.NN_OUT_APK;
  if (!outApk) throw new Error('NN_OUT_APK is required');
  const activity = env.NN_ACTIVITY ?? 'dev.nextnative.runtime.MainActivity';
  const src = shellSources(activity);
  const version = env.NN_VERSION_NAME ?? '1.0';
  const identity = (hash) => ({ nativeHash: hash || null, versionName: hash ? `${version}+${hash.slice(0, 8)}` : version });
  const o = {
    config,
    applicationId: env.NN_APPLICATION_ID ?? 'dev.nextnative.app',
    label: env.NN_APP_NAME ?? 'Next Native',
    activity,
    minSdk: Number(env.NN_MIN_SDK ?? 29),
    targetSdk: Number(env.NN_TARGET_SDK ?? 36),
    versionCode: Number(env.NN_VERSION_CODE ?? 1),
    debuggable: env.NN_DEBUGGABLE === '1',
    profileable: config === 'release' && keepsDiagnostics(config, env),
    ...identity(env.NN_NATIVE_HASH),
    unprofiled: env.NN_UNPROFILED_HASH && identity(env.NN_UNPROFILED_HASH),
    runtimeKotlin: [], // (runtimeKotlinSources below: it needs the cache directory)
    appKotlin: (env.NN_EXTRA_KOTLIN ?? '').split('\n').filter(Boolean),
    extraJars: (env.NN_EXTRA_JARS ?? '').split('\n').filter(Boolean),
    jniSources: src.jni,
    jniIncludes: src.jniIncludes,
    yoga: src.jni.length > 0,
    abis: (env.NN_ABIS ?? 'arm64-v8a').split(',').filter(Boolean),
    aab: env.NN_AAB === '1',
    aabAbis: (env.NN_AAB_ABIS ?? 'arm64-v8a,x86_64').split(',').filter(Boolean),
    outAab: env.NN_OUT_AAB ?? outApk.replace(/(-[\w-]+)?\.apk$/, '.aab'),
    bundleDir: env.NN_BUNDLE_DIR || null,
    outApk,
    cacheDir: env.NN_CACHE_DIR ?? path.join(env.NN_HOME ?? path.join(os.homedir(), '.next-native'), 'cache/android'),
    workDir: path.join(path.dirname(outApk), `.work-${path.basename(outApk, '.apk')}`),
    canvas: { light: env.NN_CANVAS_LIGHT ?? '#FFFFFFFF', dark: env.NN_CANVAS_DARK ?? '#FF000000' },
    resDirs: [path.join(TEMPLATES, 'res'), ...(env.NN_EXTRA_RES ?? '').split('\n').filter(Boolean), ...(env.NN_SPLASH_RES ? [env.NN_SPLASH_RES] : [])],
    splashRes: env.NN_SPLASH_RES || null,
    cleartextHosts: (env.NN_CLEARTEXT_HOSTS ?? '').split(/[\n,]/).map((h) => h.trim()).filter(Boolean),
    screenOrientation: env.NN_ORIENTATION ?? 'portrait',
    permissions: (env.NN_PERMISSIONS ?? '').split(',').filter(Boolean),
    manifestTop: env.NN_MANIFEST_TOP || null,
    manifestApplication: env.NN_MANIFEST_APPLICATION || null,
    signIn: env.NN_SIGN_IN ? JSON.parse(env.NN_SIGN_IN) : null,
    // more URL schemes the activity opens (Next Native Go's nngo://: native-packages.ts GO_SCHEME)
    schemes: (env.NN_EXTRA_SCHEMES ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    // the activity the home screen's icon starts instead of the main one (Next Native Go: dev.nextnative.dev.NNGoLauncher)
    launcher: env.NN_LAUNCHER || null,
    links: env.NN_LINKS ? JSON.parse(env.NN_LINKS) : null,
    rPackages: (env.NN_R_PACKAGES ?? '').split(':').filter(Boolean),
    extraJni: tabbed(env.NN_EXTRA_JNI),
    extraAssets: tabbed(env.NN_EXTRA_ASSETS),
    proguardRules: [path.join(ANDROID_DIR, 'runtime/proguard-rules.pro'), ...(src.shell === 'stub' ? [path.join(ANDROID_DIR, 'stub/proguard-rules.pro')] : []),
      ...(env.NN_EXTRA_RULES ?? '').split('\n').filter(Boolean)],
    v4: env.NN_V4 === '1',
    jsEngine: env.NN_JS_ENGINE || DEFAULT_JS_ENGINE,
    // the runtime's baseline profile (release; the stub shell has none)
    baselineProfile: config === 'release' && src.shell === 'runtime' && env.NN_BASELINE_PROFILE !== '0' ? [BASELINE_RULES] : [],
  };
  // the runtime starts reading the bundle from its Application (the earliest hook of a launch); the stub has none
  o.runtimeKotlin = runtimeKotlinSources(src, config, env, o.cacheDir);
  o.application = src.shell === 'runtime' ? 'dev.nextnative.runtime.NNApplication' : null;
  o.manifestText = renderManifest(o);
  const r = await buildApk(o);
  console.log(`NN_BUILD_RESULT ${JSON.stringify({ ...r, shell: src.shell })}`);
}

// realpath: run through a symlinked path (/tmp → /private/tmp) the module URL is the real path; a plain path.resolve
// compare made the script exit 0 without building anything (android-demo-apk-missing)
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
