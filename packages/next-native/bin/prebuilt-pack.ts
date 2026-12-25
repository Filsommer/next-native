// From the versioned release checkout: node packages/next-native/bin/prebuilt-pack.ts --out <releases>
// Builds the native runtimes, then writes <releases>/v<core version>/*.tgz and core's prebuilt.json.
// --from <folder> reuses the native producers' output (also for partial local releases). Never uploads.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyAndroidDir, LOCK_FILE, LOCK_FORMAT, type LockedAndroidPackage, type LockedIosPackage, type LockedPackage, type PrebuiltLock } from '../src/cli/prebuilt.ts';
import type { PrebuiltManifest, PrebuiltVariant } from '../src/cli/ios/runtime.ts';
import { prebuiltTree, runtimeSourceKey, verifyFiles } from '../src/cli/ios/runtime.ts';

const pkgDir = fileURLToPath(new URL('../', import.meta.url));
const core = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const input = opt('--from'), outArg = opt('--out');
const lockPath = path.resolve(opt('--lock') ?? path.join(pkgDir, LOCK_FILE));
if (!outArg || args.length) throw new Error('usage: prebuilt-pack.ts --out <releases> [--from <artifacts>] [--lock <file>]');
const out = path.resolve(outArg, 'v' + core.version);
if (fs.existsSync(out)) throw new Error(`${out} already exists. Use a fresh release directory.`);
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-release-'));
const from = input ? path.resolve(input) : path.join(work, 'artifacts');
const stage = path.join(work, 'stage');
const sha256 = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

function pack(name: string, platform: 'ios' | 'android'): LockedPackage {
  const asset = name + '.tgz';
  const file = path.join(out, asset);
  const manifestSha256 = sha256(path.join(stage, platform, 'manifest.json'));
  // Keep macOS extended attributes and AppleDouble entries out of the verified tree.
  execFileSync('tar', ['-czf', file, '-C', stage, platform], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  const size = fs.statSync(file).size;
  console.log(`${asset}  ${size} bytes`);
  fs.rmSync(stage, { recursive: true });
  return { asset, version: core.version, size, sha256: sha256(file), manifestSha256 };
}

function build() {
  const env = { ...process.env, NN_CACHE_DIR: path.join(work, 'cache'), TMPDIR: work };
  for (const [script, ...flags] of [
    ['ios/scripts/make-prebuilt.ts', '--variants', 'camera,nocam,camera-diag,nocam-diag,debug-sim'],
    ['android/scripts/build-prebuilt.mjs', '--dev-hermes'],
  ]) {
    console.log(`Building ${script} for ${core.version}`);
    execFileSync(process.execPath, ['--experimental-strip-types', path.join(pkgDir, script), from, ...flags], { env, stdio: 'inherit' });
  }
}

function collect() {
  const iosDir = path.join(from, 'ios');
  const androidDir = path.join(from, 'android');
  const lock: PrebuiltLock = { format: LOCK_FORMAT, nextNative: core.version };

  if (fs.existsSync(path.join(iosDir, 'manifest.json'))) {
    const m = JSON.parse(fs.readFileSync(path.join(iosDir, 'manifest.json'), 'utf8')) as PrebuiltManifest;
    if (m.sources !== runtimeSourceKey()) throw new Error('iOS runtime sources changed, rebuild the XCFrameworks');
    const packages: LockedIosPackage[] = [];
    for (const v of m.variants) {
      const bad = verifyFiles(path.join(iosDir, v.xcframework), v.files);
      if (bad) throw new Error(bad);
      const vname = v.config === 'debug' ? 'debug' : `${v.noCamera ? 'nocamera' : 'camera'}${v.diagnostics ? '-diagnostics' : ''}`;
      for (const [slice, id] of [['sim', 'ios-arm64-simulator'], ['device', 'ios-arm64']] as const) {
        if (v.slices && !v.slices.includes(slice)) continue;
        const name = `ios-runtime-${vname}-${slice}`;
        const xc = path.join(stage, 'ios', v.xcframework);
        fs.mkdirSync(xc, { recursive: true });
        fs.cpSync(path.join(iosDir, v.xcframework, id), path.join(xc, id), { recursive: true });
        // an .xcframework that lists only the slice it holds (Xcode refuses a listed library that is missing)
        const info = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(iosDir, v.xcframework, 'Info.plist')], { encoding: 'utf8' }));
        info.AvailableLibraries = info.AvailableLibraries.filter((l: { LibraryIdentifier: string }) => l.LibraryIdentifier === id);
        if (info.AvailableLibraries.length !== 1) throw new Error(`${v.xcframework}: no library ${id}`);
        const tmp = path.join(stage, '.info.json');
        fs.writeFileSync(tmp, JSON.stringify(info));
        execFileSync('plutil', ['-convert', 'xml1', tmp, '-o', path.join(xc, 'Info.plist')]);
        fs.rmSync(tmp);
        const files: Record<string, string> = {};
        for (const f of prebuiltTree(xc).files) files[f] = sha256(path.join(xc, f));
        const variant: PrebuiltVariant = { ...v, files, slices: [slice] };
        const manifest: PrebuiltManifest = { ...m, variants: [variant] };
        fs.writeFileSync(path.join(stage, 'ios/manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
        packages.push({ ...pack(name, 'ios'), slice, config: v.config, noCamera: v.noCamera, diagnostics: v.diagnostics, testHooks: v.testHooks });
      }
    }
    lock.ios = { sources: m.sources, xcode: m.xcode, swift: m.swift, minIOS: m.minIOS, packages };
  }

  if (fs.existsSync(path.join(androidDir, 'manifest.json'))) {
    const m = JSON.parse(fs.readFileSync(path.join(androidDir, 'manifest.json'), 'utf8')) as {
      nextNative: string; format: string; built: { ndk: string; kotlin: string }; artifacts: { name: string; file: string; flavour?: string }[] };
    if (m.nextNative !== core.version) throw new Error('Android runtime version differs from core');
    const bad = verifyAndroidDir(from);
    if (bad) throw new Error(bad);
    const packages: LockedAndroidPackage[] = [];
    const flavours = [...new Set(m.artifacts.map((a) => a.flavour).filter(Boolean))] as LockedAndroidPackage['flavour'][];
    for (const flavour of flavours) {
      const name = `android-runtime-${flavour}`;
      fs.mkdirSync(path.join(stage, 'android'), { recursive: true });
      fs.copyFileSync(path.join(pkgDir, 'THIRD_PARTY_NOTICES.txt'), path.join(stage, 'android/THIRD_PARTY_NOTICES.txt'));
      // Shared libraries plus this flavour's Kotlin jar and any flavour-specific bridge.
      const artifacts = m.artifacts.filter((a) => !a.flavour || a.flavour === flavour);
      for (const a of artifacts) fs.copyFileSync(path.join(androidDir, a.file), path.join(stage, 'android', a.file));
      fs.writeFileSync(path.join(stage, 'android/manifest.json'), `${JSON.stringify({ ...m, artifacts }, null, 2)}\n`);
      packages.push({ ...pack(name, 'android'), flavour });
    }
    lock.android = { ndk: m.built.ndk, kotlin: m.built.kotlin, packages };
  }

  const count = (lock.ios?.packages.length ?? 0) + (lock.android?.packages.length ?? 0);
  if (!count || (!input && count !== 12)) throw new Error(`Incomplete release: ${count} assets`);
  fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  console.log(`${lockPath}: pinned ${count} assets in ${out}. Pack core next.`);
}

try {
  if (!input) build();
  fs.mkdirSync(out, { recursive: true });
  collect();
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
