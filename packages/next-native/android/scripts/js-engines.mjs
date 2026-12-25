// The islands' JavaScript engine for build-direct.mjs: libnnjs.so
// (runtime/js: the engine-neutral host nn_js_host.c + one engine), the libraries it needs, and the bundle's islands
// compiled to that engine's bytecode on the host. NN_JS_ENGINE picks it (the bake-off's QuickJS-ng 0.17.0 switch was
// removed by lean-audit: no default path, test or bench built it; restore engines/quickjs + vendor/quickjs-ng from git):
//   hermes   Hermes 260318099.0.4: libhermesvm.so from com.facebook.hermes:hermes-android (Maven Central), libfbjni.so
//            and libc++_shared.so from com.facebook.fbjni:fbjni 0.7.0 (Maven Central), libjsi.so built here from the
//            same Hermes release tag's API/jsi (github.com/facebook/hermes); bytecode from hermesc (npm hermes-compiler
//            of the same version). Downloads are pinned by sha256 and cached in NN_CACHE_DIR/hermes-<version>.
//            NN_HERMES_VARIANT=debugOptimized takes the AAR with the CDP debugger (dev builds; NNInspector).
//   NN_JS_BYTECODE=0 ships the islands as source instead of bytecode (debugging).
//   none     no JavaScript: islands show their server children (phase A)
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { download } from './download.mjs';
import { unzipTo } from './zip.mjs';

const WIN = process.platform === 'win32';

const ANDROID_DIR = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const JS_DIR = path.join(ANDROID_DIR, 'runtime/js');
export const ENGINES = ['none', 'hermes'];
/** The engine a build gets without NN_JS_ENGINE. */
export const DEFAULT_JS_ENGINE = 'hermes';
const ABI_TRIPLE = { 'arm64-v8a': 'aarch64-linux-android', x86_64: 'x86_64-linux-android' };

const MAVEN = 'https://repo1.maven.org/maven2';
export const HERMES = {
  version: '260318099.0.4',
  aar: {
    release: { url: `${MAVEN}/com/facebook/hermes/hermes-android/260318099.0.4/hermes-android-260318099.0.4-release.aar`, sha256: '3e79e1232d198aed2d984cc6d9cb8a4f7eb1f94defd4391aef24eb89016579d8' },
    debugOptimized: { url: `${MAVEN}/com/facebook/hermes/hermes-android/260318099.0.4/hermes-android-260318099.0.4-debugOptimized.aar`, sha256: '676dc82e930de92b0184c17e269acebb9581f678738f995d53167a20b98247b3' },
  },
  fbjni: { url: `${MAVEN}/com/facebook/fbjni/fbjni/0.7.0/fbjni-0.7.0.aar`, sha256: '7e319ae110ac5e5ef18904170aea5c3e753e915d196699d7fd39d36c8e1dfe36' },
  // fbjni's ThreadScopeSupport/HybridData load libfbjni through it (NNJSEngine initializes it with SystemDelegate)
  nativeloader: { url: `${MAVEN}/com/facebook/soloader/nativeloader/0.12.1/nativeloader-0.12.1.jar`, sha256: '971ded86009c0ac56fb2275e128f852e7dcbc41a40cd799688f8a1aebde5195d' },
  compiler: { url: 'https://registry.npmjs.org/hermes-compiler/-/hermes-compiler-260318099.0.4.tgz', sha256: '613b6230cf796bd1b6a8248e2cf8fb2799a5be92d23d49e96ee0b68dc2bfdcf2' },
  jsi: {
    base: 'https://raw.githubusercontent.com/facebook/hermes/hermes-v260318099.0.4/API/jsi/jsi',
    files: {
      'decorator.h': '155fa250fc68b7e9e3d17a7d75f3760a6bd103af8ecc4352ac4d59e3a91d0613',
      'hermes-interfaces.h': 'a9be379cc397571d3a985a215aeb58b12b26b90f2bf52716d4d7141e79585020',
      'instrumentation.h': '1395779ad53ec372518b977d077e65a876215bc31a94cf049ed55d0a3d2426f4',
      'jsi-inl.h': 'a6cbf72ee25991a25cd43049e96fb275c900e24da67d5c2b9581faaca11f06a4',
      'jsi.cpp': '0177c5f86be636c13fc88fc60b10d5d0977a0ca89040d1267799454eab0499e7',
      'jsi.h': 'db2f1ee9291340f3d05b11abdcdc3d12ac84c239e58599d4ef2ac06dbaa14d92',
      'threadsafe.h': 'c1733397f6af144fa5d2ddd1cf67f97974d2267a934977cc23e8e19d101566ca',
    },
  },
};

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** Downloads `url` to `dest` unless a file with the pinned hash is there. */
async function fetchPinned(url, dest, hash) {
  if (fs.existsSync(dest) && (!hash || sha256(dest) === hash)) return dest;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const bytes = await download(url).catch((e) => { throw new Error(`download ${url}: ${e.message}`, { cause: e }); });
  const tmp = `${dest}.part-${process.pid}-${crypto.randomBytes(4).toString('hex')}`; // (a build's own: renamed into place)
  fs.writeFileSync(tmp, bytes, { flag: 'wx' });
  if (hash && sha256(tmp) !== hash) { fs.rmSync(tmp, { force: true }); throw new Error(`download ${url}: sha256 mismatch`); }
  fs.renameSync(tmp, dest);
  return dest;
}

/** Runs `fn` holding `dir`/.lock (an atomic mkdir): one build at a time prepares a cache directory, the others wait and
 *  then find it ready (two builds unpacking into one directory removed each other's files). A lock older than 15 min is a
 *  crashed build's. */
async function locked(dir, fn) {
  const lock = path.join(dir, '.lock');
  fs.mkdirSync(dir, { recursive: true });
  for (;;) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const age = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > 15 * 60_000) fs.rmSync(lock, { recursive: true, force: true });
      else await new Promise((r) => setTimeout(r, 200));
    }
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

/**
 * The Hermes inputs, downloaded and unpacked once into `cacheDir/hermes-<version>/`: headers (hermes, jsi, fbjni),
 * per-ABI libraries, the Java classes its Intl and unicode support call (fbjni's too), and hermesc for this host.
 */
export async function ensureHermes(cacheDir, run, variant = process.env.NN_HERMES_VARIANT || 'release') {
  const root = path.join(cacheDir, `hermes-${HERMES.version}`);
  const aar = HERMES.aar[variant];
  if (!aar) throw new Error(`NN_HERMES_VARIANT ${variant}: release or debugOptimized`);
  const dir = path.join(root, variant);
  const fb = path.join(root, 'fbjni');
  const hc = path.join(root, 'hermesc');
  const jsiDir = path.join(root, 'jsi', 'jsi');
  const done = path.join(root, `.ready-${variant}`);
  if (!fs.existsSync(done)) await locked(root, async () => {
    if (fs.existsSync(done)) return; // another build prepared it meanwhile
    const aarFile = await fetchPinned(aar.url, path.join(root, path.basename(aar.url)), aar.sha256);
    const fbFile = await fetchPinned(HERMES.fbjni.url, path.join(root, path.basename(HERMES.fbjni.url)), HERMES.fbjni.sha256);
    const hcFile = await fetchPinned(HERMES.compiler.url, path.join(root, path.basename(HERMES.compiler.url)), HERMES.compiler.sha256);
    await fetchPinned(HERMES.nativeloader.url, path.join(root, path.basename(HERMES.nativeloader.url)), HERMES.nativeloader.sha256);
    for (const [name, hash] of Object.entries(HERMES.jsi.files)) await fetchPinned(`${HERMES.jsi.base}/${name}`, path.join(jsiDir, name), hash);
    for (const [file, out, extra] of [[aarFile, dir, ['-x', 'prefab/modules/hermesvm/libs/*']], [fbFile, fb, ['-x', 'prefab/modules/fbjni/libs/*']]]) {
      fs.rmSync(out, { recursive: true, force: true });
      if (WIN) unzipTo(file, out, { exclude: [extra[1]] });
      else await run('unzip', ['-q', '-o', file, '-d', out, ...extra]);
    }
    fs.rmSync(hc, { recursive: true, force: true });
    fs.mkdirSync(hc, { recursive: true });
    // Windows' own bsdtar (Git's GNU tar on PATH would read C:\… as a remote host)
    await run(WIN ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['xzf', hcFile, '-C', hc]);
    fs.writeFileSync(done, new Date().toISOString());
  });
  else {
    try { fs.utimesSync(done, new Date(), new Date()); } catch {} // last use, for the CLI's cache size cap (src/cli/util/cache.ts)
  }
  const hostBin = os.platform() === 'darwin' ? 'osx-bin' : os.platform() === 'linux' ? 'linux64-bin' : 'win64-bin';
  return {
    version: HERMES.version,
    variant,
    includes: [path.join(dir, 'prefab/modules/hermesvm/include'), path.join(root, 'jsi'), path.join(fb, 'prefab/modules/fbjni/include')],
    jsiSource: path.join(jsiDir, 'jsi.cpp'),
    lib: (abi) => ({
      hermesvm: path.join(dir, 'jni', abi, 'libhermesvm.so'),
      fbjni: path.join(fb, 'jni', abi, 'libfbjni.so'),
      cxx: path.join(fb, 'jni', abi, 'libc++_shared.so'),
    }),
    classes: [path.join(dir, 'classes.jar'), path.join(fb, 'classes.jar'), path.join(root, path.basename(HERMES.nativeloader.url))],
    hermesc: path.join(hc, 'package/hermesc', hostBin, WIN ? 'hermesc.exe' : 'hermesc'),
    licenses: [],
  };
}

/** The Kotlin/Java side an engine adds to the dex (Hermes: its Intl/unicode classes and fbjni's). */
export async function engineClasses(engine, cacheDir, run) {
  if (engine !== 'hermes') return [];
  return (await ensureHermes(cacheDir, run)).classes;
}

export const ENGINE_PROGUARD = {
  hermes: [
    '# Hermes (libhermesvm.so) calls these through JNI/fbjni by name',
    '-keep class com.facebook.hermes.** { *; }',
    '-keep class com.facebook.jni.** { *; }',
    '-dontwarn com.facebook.proguard.annotations.**',
    '-dontwarn androidx.annotation.**',
    '-keep class com.facebook.soloader.nativeloader.** { *; }',
    '-dontwarn javax.annotation.**',
  ].join('\n'),
};

/** The shell's own lazy installers, independent of the app bundle (also dev and OTA).
 * Link the two bytecode buffers into libnnjs so they share its lifetime and cache key.
 * Retain the Kotlin strings for source builds and the existing JS compatibility tests. */
export async function bootBytecode(cacheDir, hermesc, run) {
  const sources = ['NNPolyfills', 'NNIntl'].map(name => {
    const file = path.join(ANDROID_DIR, 'runtime/kotlin/dev/nextnative/js', name + '.kt');
    const code = /const val BOOT = """([\s\S]*?)"""/.exec(fs.readFileSync(file, 'utf8'))?.[1].replace(/\r\n/g, '\n');
    if (!code || /\$[\w{]/.test(code)) throw new Error(`${file}: expected a literal BOOT script without Kotlin interpolation`);
    return { name, code };
  });
  const key = crypto.createHash('sha256').update(JSON.stringify([HERMES.version, sources])).digest('hex').slice(0, 20);
  const dir = path.join(cacheDir, 'hermes-boot-' + key);
  const file = path.join(dir, 'boot.c');
  if (fs.existsSync(file)) return file;
  await locked(dir, async () => {
    if (fs.existsSync(file)) return;
    let c = '#include <stdint.h>\n#include <stddef.h>\n';
    for (const { name, code } of sources) {
      fs.writeFileSync(path.join(dir, name + '.js'), code);
      await run(hermesc, ['-emit-binary', '-O', '-g1', '-Xes6-block-scoping', '-Xasync-generators', '-out', name + '.hbc', name + '.js'], { cwd: dir });
      const bytes = fs.readFileSync(path.join(dir, name + '.hbc'));
      c += `_Alignas(16) const uint8_t ${name}[] = {${bytes.join(',')}};\nconst size_t ${name}Size = sizeof(${name});\n`;
    }
    fs.writeFileSync(file + '.tmp', c);
    fs.renameSync(file + '.tmp', file);
  });
  return file;
}

/**
 * libnnjs.so (+ the libraries it needs) for one ABI: { files: { 'libnnjs.so': path, … }, cached }. `buildNative` is
 * build-direct's cached NDK compile; `opts` passes its flags.
 */
export async function buildJsLibs(tc, { engine, abi, minSdk, cacheDir, buildNative, run, variant = undefined, bytecode = process.env.NN_JS_BYTECODE !== '0' }) {
  if (engine === 'none') return { files: {}, cached: true };
  const host = path.join(JS_DIR, 'nn_js_host.c');
  if (engine === 'hermes') {
    const h = await ensureHermes(cacheDir, run, variant);
    const lib = h.lib(abi);
    const jsi = await buildNative(tc, {
      name: 'libjsi', soname: 'libjsi.so', abi, minSdk, cacheDir, yoga: false, sources: [h.jsiSource], includes: [path.dirname(path.dirname(h.jsiSource))],
      cflags: ['-frtti', '-Wno-non-virtual-dtor'], staticCxx: false, links: [lib.cxx], ldflags: ['-Wl,--no-undefined'],
    });
    const boot = bytecode ? await bootBytecode(cacheDir, h.hermesc, run) : null;
    const nnjs = await buildNative(tc, {
      name: `libnnjs-hermes-${h.variant}`, soname: 'libnnjs.so', abi, minSdk, cacheDir, yoga: false,
      sources: [host, path.join(JS_DIR, 'engines/hermes/nn_js_hermes.cpp'), ...(boot ? [boot] : [])],
      includes: [JS_DIR, ...h.includes],
      defines: [...(boot ? ['-DNN_BOOT_BYTECODE=1'] : []), `-DNN_HERMES_VERSION="${h.version}"`, ...(h.variant === 'debugOptimized' ? ['-DNN_HERMES_INSPECTOR=1'] : [])],
      cflags: ['-frtti'], staticCxx: false, links: [lib.cxx, lib.hermesvm, jsi.file, lib.fbjni], ldflags: ['-Wl,--no-undefined', '-lz'], // -lz: the NDK's zlib (__nnWeb.zlib)
    });
    return {
      files: { 'libnnjs.so': nnjs.file, 'libjsi.so': jsi.file, 'libhermesvm.so': lib.hermesvm, 'libfbjni.so': lib.fbjni, 'libc++_shared.so': lib.cxx },
      cached: nnjs.cached && jsi.cached,
    };
  }
  throw new Error(`NN_JS_ENGINE ${engine}: one of ${ENGINES.join(', ')}`);
}

/**
 * The bundle with its islands scripts (the manifest's `islands` entry and every `.js` under its chunk directory)
 * compiled to the engine's bytecode: a directory of symlinks to the bundle's files in which `x.js` is replaced by
 * `x.hbc` (the runtime prefers bytecode, then source). Cached in `outDir` by script contents and bundle paths.
 * Returns `{ dir, files, inBytes, outBytes, ms, cached }`, or null when there is nothing to compile.
 * `hermesc` (tests): a hermesc path instead of the downloaded one; `win`: Windows' copies instead of symlinks.
 * @param {{ engine: string, bundleDir: string, outDir: string, cacheDir: string, run: Function, hashFiles: Function, listFiles: Function, hermesc?: string | null, win?: boolean }} opts
 */
export async function bytecodeBundle({ engine, bundleDir, outDir, cacheDir, run, hashFiles, listFiles, hermesc = null, win = WIN }) {
  if (engine === 'none' || !bundleDir || !fs.existsSync(path.join(bundleDir, 'manifest.json'))) return null;
  if (process.env.NN_JS_BYTECODE === '0') return null; // source (debugging: breakpoints need the engine's full debug info)
  const manifest = JSON.parse(fs.readFileSync(path.join(bundleDir, 'manifest.json'), 'utf8'));
  if (!manifest.islands) return null;
  const entry = manifest.islands;
  const chunkDir = entry.replace(/\.js$/, '');
  // `/`-separated (Windows too): hermesc names each script's frames after its input, as on macOS / Linux
  const rel = (f) => path.relative(bundleDir, f).split(path.sep).join('/');
  const scripts = [entry, ...listFiles(path.join(bundleDir, chunkDir), ['.js']).map(rel)]
    .filter((rel) => fs.existsSync(path.join(bundleDir, rel)));
  const t0 = performance.now();
  const tool = hermesc ?? (await ensureHermes(cacheDir, run)).hermesc;
  const suffix = '.hbc';
  const dir = path.join(outDir, `bundle-${engine}`);
  const stamp = path.join(outDir, `bundle-${engine}.key`);
  const all = listFiles(bundleDir);
  const compiled = new Set(scripts);
  // An explicit "use web" component renders in the WebView. Its native copy still has to evaluate and
  // export real values (hooks, factories, constants), but inlining its browser libraries into Hermes
  // duplicates code. Keep the usual optimizations on the bootstrap, shared chunks and automatic fallbacks.
  const registry = Object.entries(manifest.registry ?? {});
  const isWeb = (id) => manifest.web?.modules?.[id] === 'use web';
  const noInline = new Set(registry.filter(([id, file]) => isWeb(id) && compiled.has(file)).map(([, file]) => file));
  noInline.delete(entry);
  for (const [id, file] of registry) if (!isWeb(id)) noInline.delete(file);
  // A rename keeps the file count but invalidates the links (or leaves stale copies on Windows).
  // Hash all relative paths, already sorted, but only read script contents for the cache key.
  const key = hashFiles(scripts.map((s) => path.join(bundleDir, s)),
    [engine, tool, fs.statSync(tool).size, bundleDir, ...all.map(rel), '-fno-inline', ...[...noInline].sort()], bundleDir);
  const sameTree = fs.existsSync(dir) && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === key;
  if (!sameTree) {
    fs.rmSync(stamp, { force: true }); // a failed rebuild must not leave the previous tree marked valid
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
  }
  // the other files: symlinks to the bundle's (made with the tree); on Windows copies (no symlinks without Developer
  // Mode), refreshed every build: edits to a manifest, route or stylesheet keep the same paths
  if (!sameTree || win) {
    for (const f of all) {
      if (compiled.has(rel(f))) continue;
      const to = path.join(dir, path.relative(bundleDir, f));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      if (win) fs.copyFileSync(f, to);
      else fs.symlinkSync(f, to);
    }
  }
  if (!sameTree) {
    // hermesc: one file per process (each is a separate script with its own URL); parallel
    const queue = [...scripts];
    await Promise.all(Array.from({ length: Math.min(6, os.availableParallelism()) }, async () => {
      while (queue.length) {
        const rel = queue.shift();
        const out = path.join(dir, rel.replace(/\.js$/, suffix));
        fs.mkdirSync(path.dirname(out), { recursive: true });
        // relative input: the file name in the debug info (stack traces) is the bundle path, not the host's
        const flags = noInline.has(rel) ? ['-fno-inline'] : [];
        await run(tool, ['-emit-binary', '-O', ...flags, '-g1', '-Xes6-block-scoping', '-Xasync-generators', '-out', out, rel], { cwd: bundleDir });
      }
    }));
    fs.writeFileSync(stamp, key);
  }
  let inBytes = 0, outBytes = 0;
  for (const rel of scripts) {
    inBytes += fs.statSync(path.join(bundleDir, rel)).size;
    outBytes += fs.statSync(path.join(dir, rel.replace(/\.js$/, suffix))).size;
  }
  return { dir, files: scripts.length, inBytes, outBytes, ms: Math.round(performance.now() - t0), cached: sameTree, triple: ABI_TRIPLE };
}
