#!/usr/bin/env node
// The runtime's artifacts built ahead, for NN_PREBUILT_DIR (build-direct.mjs prebuiltArtifact; written to <out>/android,
// iOS's half to <out>/ios by ios/scripts/make-prebuilt.ts): what a clean app build
// would otherwise compile from source, with the same functions and flags:
//   lib<nn|jsi|nnjs-hermes-release>-<key>-<abi>.so   buildNative (NDK clang; Yoga + runtime/jni; runtime/js + Hermes)
//   kt-runtime-<flavour>-<key>.jar                    compileKotlin of runtimeKotlinSources: release (no probes),
//                                                     release-diagnostics (bench / test builds), debug (+ the dev layer)
//   manifest.json   { format, nextNative, built: { ndk, kotlin }, artifacts: [{ name, key, file, sha256, bytes, built }] }
// Not here: the app's Kotlin, R8 (whole-program: per app), the baseline profile, resources, Hermes' own libraries
// (downloaded and pinned by sha256: js-engines.mjs), debug dex (minSdk and d8 are the app's).
//
//   node build-prebuilt.mjs <out dir> [--abis arm64-v8a,x86_64] [--flavours release,release-diagnostics,debug] [--min-sdk 29] [--dev-hermes]
// --dev-hermes adds dev android's inspector bridge to the debug package, with source islands (cli/android/dev.ts).
// The cache is NN_CACHE_DIR (default: a new temp dir, so every artifact is compiled here).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildNative, compileKotlin, run, runtimeKotlinSources, shellSources } from './build-direct.mjs';
import { buildJsLibs, DEFAULT_JS_ENGINE } from './js-engines.mjs';
import { findToolchain, requireTools } from './toolchain.mjs';

const FLAVOURS = {
  release: { config: 'release', env: {} },
  'release-diagnostics': { config: 'release', env: { NN_DIAGNOSTICS: '1' } },
  debug: { config: 'debug', env: {} },
};

async function main() {
  const args = process.argv.slice(2);
  const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : dflt; };
  const abis = opt('--abis', 'arm64-v8a,x86_64').split(',').filter(Boolean);
  const flavours = opt('--flavours', Object.keys(FLAVOURS).join(',')).split(',').filter(Boolean);
  const minSdk = Number(opt('--min-sdk', '29'));
  const devHermes = args.includes('--dev-hermes');
  if (devHermes) args.splice(args.indexOf('--dev-hermes'), 1);
  const out = args[0] && path.join(path.resolve(args[0]), 'android');
  if (!out) throw new Error('usage: build-prebuilt.mjs <out dir> [--abis …] [--flavours …] [--min-sdk N] [--dev-hermes]');
  delete process.env.NN_PREBUILT_DIR; // compile everything, never take a prebuilt artifact
  const tc = findToolchain(process.env);
  requireTools(tc, ['sdk', 'platform', 'javaHome', 'kotlinc', 'stdlib', 'ndk']);
  const cacheDir = process.env.NN_CACHE_DIR ?? fs.mkdtempSync(path.join(os.tmpdir(), 'nn-prebuilt-cache-'));
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const src = shellSources();
  if (src.shell !== 'runtime') throw new Error('the runtime has no activity (stub shell): nothing to prebuild');
  const artifacts = [];
  const add = (name, r, file, built, extra = {}) => {
    fs.copyFileSync(r.file, path.join(out, file));
    const bytes = fs.readFileSync(r.file);
    artifacts.push({ name, key: r.pkey, file, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, built, ...extra });
    console.log(`${file}  ${bytes.length} bytes${r.cached ? ' (cache)' : ''}`);
  };
  const engine = process.env.NN_JS_ENGINE || DEFAULT_JS_ENGINE;
  for (const abi of abis) {
    const collect = async (t, o) => {
      const r = await buildNative(t, o);
      const name = `${o.name ?? 'libnn'}-${abi}`;
      // Both Hermes variants link the same JSI library. Only the inspector bridge is debug-specific.
      if (!artifacts.some((a) => a.name === name && a.key === r.pkey)) {
        const debugOnly = devHermes && o.name === 'libnnjs-hermes-debugOptimized';
        add(name, r, `${o.name ?? 'libnn'}-${r.pkey}-${abi}.so`, { ndk: tc.ndkVersion }, { abi, ...(debugOnly && { flavour: 'debug' }) });
      }
      return r;
    };
    await collect(tc, { sources: src.jni, yoga: true, abi, minSdk, cacheDir, includes: src.jniIncludes });
    const js = { engine, abi, minSdk, cacheDir, buildNative: collect, run };
    await buildJsLibs(tc, { ...js, variant: devHermes ? 'release' : undefined });
    if (devHermes && engine === 'hermes' && flavours.includes('debug')) {
      await buildJsLibs(tc, { ...js, variant: 'debugOptimized', bytecode: false });
    }
  }
  for (const flavour of flavours) {
    const f = FLAVOURS[flavour];
    if (!f) throw new Error(`flavour ${flavour}: one of ${Object.keys(FLAVOURS).join(', ')}`);
    const sources = runtimeKotlinSources(src, f.config, { ...f.env }, cacheDir);
    const r = await compileKotlin(tc, { sources, classpath: [tc.stdlib], cacheDir, name: 'kt-runtime' });
    add('kt-runtime', r, `kt-runtime-${flavour}-${r.pkey}.jar`, { kotlin: tc.kotlinVersion }, { flavour });
  }
  const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const manifest = { format: 'prebuilt-1', nextNative: pkg.version, minSdk, engine, built: { ndk: tc.ndkVersion, kotlin: tc.kotlinVersion }, artifacts };
  fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`${out}: ${artifacts.length} artifacts, ${artifacts.reduce((n, a) => n + a.bytes, 0)} bytes`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
