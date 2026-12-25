// The iOS runtime as a module of its own, NNRuntime: prebuilt by us (an .xcframework
// with a simulator and a device slice, ios/scripts/make-prebuilt.ts), or compiled from the package's sources (the
// fallback: build-runtime.sh for the simulator, a static framework target in the Xcode project for devices).
//
// A prebuilt .swiftmodule only loads in the compiler that wrote it (no library evolution: that would cost speed), so a
// prebuilt runtime is used only when everything it was built from matches this build: the runtime's sources (a checkout
// with edited sources builds its own), the Xcode (its build number; no TOOLCHAINS override), the flags (configuration,
// camera, diagnostics and test hooks), and an app deployment target at least the runtime's. Anything else builds
// from source, as before; `NN_PREBUILT=0` forces that.
//
// Where it comes from: NN_PREBUILT_DIR names a folder, iOS's half in
// <dir>/ios (manifest.json + the .xcframeworks), Android's in <dir>/android (build-direct.mjs), so one folder serves both;
// without it, the release asset of the build's variant and slice that core's prebuilt.json pins (laid out the same way),
// downloaded on the first build that can use it (src/cli/prebuilt.ts) and kept in prebuiltCache().
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pkgDir, type Project } from '../project.ts';
import { log } from '../util/log.ts';
import { usesCamera } from '../permissions.ts';
import { keepsDiagnostics, toolchainId } from './native-inputs.ts';
import { output } from '../util/exec.ts';
import { listFiles } from '../util/hash.ts';
import { pbxproj } from './xcodeproj.ts';
import type { BuildConfig, Platform } from './native-inputs.ts';
import { fetchPrebuilt, readLock, type LockedIosPackage } from '../prebuilt.ts';

export const PREBUILT_FORMAT = 1;

/** manifest.json of a prebuilt runtime folder (make-prebuilt.ts). */
export interface PrebuiltManifest {
  format: number;
  /** runtimeSourceKey() of the sources it was built from */
  sources: string;
  /** Xcode's build number (ProductBuildVersion) and `swiftc --version`'s first line */
  xcode: string;
  swift: string;
  /** the runtime's deployment target */
  minIOS: string;
  variants: PrebuiltVariant[];
}

export interface PrebuiltVariant {
  /** folder name of the .xcframework, relative to the manifest */
  xcframework: string;
  config: BuildConfig;
  noCamera: boolean;
  diagnostics: boolean;
  testHooks: boolean;
  /** sha256 of every file in the .xcframework, by path relative to it */
  files: Record<string, string>;
  /** the slices it holds (a published package holds one); absent: both */
  slices?: Platform[];
}

export interface RuntimeWanted {
  config: BuildConfig;
  platform: Platform;
  minIOS: string;
  noCamera: boolean;
  diagnostics: boolean;
  testHooks: boolean;
}

export type RuntimeChoice =
  | { kind: 'prebuilt'; xcframework: string; framework: string; dir: string }
  | { kind: 'source'; reason: string };

/** The files the runtime module is built from (build-runtime.sh): Runtime/ but App/main.swift, Link/, Vendor/yoga. */
export function runtimeSourceFiles(ios = path.join(pkgDir, 'ios')): string[] {
  return [
    ...listFiles(path.join(ios, 'Runtime')).filter((f) => f.endsWith('.swift') && f !== path.join(ios, 'Runtime/App/main.swift')),
    ...listFiles(path.join(ios, 'Link')),
    ...listFiles(path.join(ios, 'Vendor/yoga/yoga')),
    path.join(ios, 'scripts/build-runtime.sh'),
  ].sort();
}

/** The runtime's sources by content (paths relative to ios/): what a prebuilt runtime must have been built from. */
export function runtimeSourceKey(ios = path.join(pkgDir, 'ios')): string {
  const h = crypto.createHash('sha256');
  for (const f of runtimeSourceFiles(ios)) h.update(`${path.relative(ios, f)}\0`).update(fs.readFileSync(f)).update('\0');
  // the device slice is Xcode's build of the NNRuntime target: its settings count too (the project a fixed spec renders;
  // the app target's settings ride along, so a change there also asks for a new prebuilt: the safe side)
  const r = '/next-native/ios';
  h.update(pbxproj({ name: 'NNPrebuilt', bundleId: 'dev.nextnative.prebuilt', teamId: null, minIOS: '17.0', runtimeDir: `${r}/Runtime`,
    yogaRoot: `${r}/Vendor/yoga`, runtime: { linkFile: `${r}/Link/NNAppLink.swift` }, extraSwift: [], bundleDir: null, infoPlist: '/x/Info.plist' }));
  return h.digest('hex').slice(0, 32);
}

let sourceKey: string | undefined;
/** runtimeSourceKey() of the package's own sources, once per process. */
const ownSourceKey = () => (sourceKey ??= runtimeSourceKey());

let toolchain: Promise<{ xcode: string; swift: string }> | undefined;
/** This Mac's Xcode build number and swiftc version line. */
export function toolchainIdentity(): Promise<{ xcode: string; swift: string }> {
  return (toolchain ??= (async () => {
    const xcode = await toolchainId(); // what chooseRuntime compares
    const swift = (await output('xcrun', ['swiftc', '--version'])).split('\n').find((l) => l.includes('Swift version'))?.trim() ?? '';
    return { xcode, swift };
  })());
}

const versionAtLeast = (a: string, b: string) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return true;
};

/**
 * The prebuilt runtime for this build (from <dir>/ios, dir: NN_PREBUILT_DIR), or why it builds from source. `verify`
 * checks every file's sha256 against the manifest (the first use of a folder; a mismatch is a damaged or altered
 * download: never linked).
 */
export async function chooseRuntime(w: RuntimeWanted, o: { dir?: string; verify?: boolean } = {}): Promise<RuntimeChoice> {
  if (process.env.NN_PREBUILT === '0') return { kind: 'source', reason: 'NN_PREBUILT=0' };
  if (!o.dir && !process.env.NN_PREBUILT_DIR) return { kind: 'source', reason: 'no prebuilt runtime' };
  const dir = path.join(o.dir ?? process.env.NN_PREBUILT_DIR!, 'ios');
  const file = path.join(dir, 'manifest.json');
  let m: PrebuiltManifest;
  try {
    m = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { kind: 'source', reason: `no prebuilt runtime manifest at ${file}` };
  }
  if (m.format !== PREBUILT_FORMAT) return { kind: 'source', reason: `prebuilt runtime format ${m.format}, this next-native reads ${PREBUILT_FORMAT}` };
  const skip = await mismatch(m, w);
  if (skip) return { kind: 'source', reason: skip };
  const v = m.variants.find((x) => sameVariant(x, w) && (!x.slices || x.slices.includes(w.platform)));
  if (!v) return { kind: 'source', reason: `no prebuilt runtime for ${variantWords(w)}` };
  const xcframework = path.join(dir, v.xcframework);
  if (o.verify !== false) {
    const bad = verifyFiles(xcframework, v.files);
    if (bad) return { kind: 'source', reason: `prebuilt runtime ${v.xcframework}: ${bad}` };
  }
  const slice = w.platform === 'sim' ? 'ios-arm64-simulator' : 'ios-arm64';
  return { kind: 'prebuilt', xcframework, framework: path.join(xcframework, slice, 'NNRuntime.framework'), dir };
}

/** Why a prebuilt built from `m`'s sources, Xcode and deployment target can't serve this build, or null. */
async function mismatch(m: { sources: string; xcode: string; swift: string; minIOS: string }, w: RuntimeWanted): Promise<string | null> {
  if (m.sources !== ownSourceKey()) return 'the runtime\'s sources differ from the prebuilt one\'s';
  // the Xcode build number pins its swiftc (read from a plist: `xcrun swiftc --version` would cost ~1 s a build at load);
  // TOOLCHAINS puts another swiftc in front of it
  if (process.env.TOOLCHAINS) return `TOOLCHAINS=${process.env.TOOLCHAINS} picks another Swift than the prebuilt runtime's`;
  const xcode = await toolchainId();
  if (m.xcode !== xcode) return `prebuilt for Xcode ${m.xcode} (${m.swift}); this Mac has ${xcode}`;
  if (!versionAtLeast(w.minIOS, m.minIOS)) return `the app's iOS ${w.minIOS} is below the prebuilt runtime's ${m.minIOS}`;
  return null;
}

const sameVariant = (x: { config: BuildConfig; noCamera: boolean; diagnostics: boolean; testHooks: boolean }, w: RuntimeWanted) =>
  x.config === w.config && x.noCamera === w.noCamera && x.diagnostics === w.diagnostics && x.testHooks === w.testHooks;
const variantWords = (w: RuntimeWanted) => `${w.config}${w.noCamera ? ', no camera' : ''}${w.diagnostics ? ', diagnostics' : ''}${w.testHooks ? ', test hooks' : ''}`;

/**
 * The release asset for this build (core's prebuilt.json), downloaded into the cache if it is not there yet: its
 * folder, or why the build compiles the runtime from source. Nothing is downloaded that the build could not use.
 */
export async function lockedRuntime(w: RuntimeWanted, lock = readLock(), cache?: string): Promise<{ dir: string } | { reason: string }> {
  const ios = lock?.ios;
  if (!ios) return { reason: 'no prebuilt runtime' };
  const skip = await mismatch(ios, w);
  if (skip) return { reason: skip };
  const pkg: LockedIosPackage | undefined = ios.packages.find((x) => sameVariant(x, w) && x.slice === w.platform);
  if (!pkg) return { reason: `no prebuilt runtime for ${variantWords(w)}` };
  const r = await fetchPrebuilt(pkg, { platform: 'ios', cache, what: `iOS runtime (${w.platform === 'sim' ? 'simulator' : 'device'})` });
  return 'dir' in r ? { dir: r.dir } : r;
}

/**
 * The regular files under `root`, relative and sorted, every folder walked (dot and node_modules ones too: listFiles
 * skips them); `other`: the first entry that is neither a file nor a folder (a link, a fifo…), which a prebuilt runtime
 * never has.
 */
export function prebuiltTree(root: string): { files: string[]; other: string | null } {
  const files: string[] = [];
  let other: string | null = null;
  if (fs.existsSync(root)) {
    for (const e of fs.readdirSync(root, { withFileTypes: true, recursive: true })) {
      const rel = path.relative(root, path.join(e.parentPath, e.name));
      if (e.isFile()) files.push(rel);
      else if (!e.isDirectory()) other ??= rel;
    }
  }
  return { files: files.sort(), other };
}

/** Every file of `root` and only those (nothing but files and folders), with the sha256 listed: null, or what differs. */
export function verifyFiles(root: string, files: Record<string, string>): string | null {
  const have = prebuiltTree(root);
  if (have.other) return `unexpected entry ${have.other} (not a file)`;
  const want = Object.keys(files).sort();
  const extra = have.files.filter((f) => !(f in files));
  if (extra.length) return `unexpected file ${extra[0]}`;
  for (const f of want) {
    const p = path.join(root, f);
    if (!fs.existsSync(p)) return `missing ${f}`;
    if (crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') !== files[f]) return `${f} does not match its sha256`;
  }
  return null;
}

/**
 * /private/tmp/nn-runtime-<key>-<checkout>: a link to the package's ios/ folder that this user owns, or null when that is
 * not possible (another user's entry: /private/tmp is sticky, so nobody else can replace ours). <key> names the sources,
 * <checkout> (8 hex of the folder's real path) this copy of them: every checkout has a link of its own, so two checkouts
 * building at once never re-point each other's (one link shared by all made swiftc stop with "modified during the
 * build"), and every name has the same length, all the objects depend on (#filePath's length, below). A Release runtime compiles from it, here for
 * Xcode's NNRuntime target as build-runtime.sh does for the simulator: swiftc keeps #filePath as given (-file-prefix-map
 * maps debug info only) and -O code holds each trap site's path length as an immediate, so from the package's own path a
 * checkout of another length made other instructions than the prebuilt runtime.
 */
export function fixedRuntimeRoot(ios = path.join(pkgDir, 'ios')): string | null {
  const checkout = crypto.createHash('sha256').update(fs.realpathSync(ios)).digest('hex').slice(0, 8);
  const link = `/private/tmp/nn-runtime-${runtimeSourceKey(ios).slice(0, 16)}-${checkout}`, tmp = `${link}.${process.pid}`;
  try {
    fs.rmSync(tmp, { force: true });
    fs.symlinkSync(ios, tmp);
    fs.renameSync(tmp, link);
  } catch {
    fs.rmSync(tmp, { force: true });
  }
  try {
    const st = fs.lstatSync(link);
    if (st.isSymbolicLink() && st.uid === process.getuid?.() && fs.readlinkSync(link) === ios) return link;
  } catch {}
  return null;
}

/** The runtime this build links (runtime.ts): prebuilt when one fits, else from source (logged with the reason). */
export async function iosRuntime(p: Project, config: BuildConfig, platform: Platform): Promise<RuntimeChoice> {
  const w: RuntimeWanted = { config, platform, minIOS: p.config.ios.minIOS, noCamera: config === 'release' && !usesCamera(p),
    diagnostics: keepsDiagnostics(p, config), testHooks: process.env.NN_TEST_HOOKS === '1' };
  let rt: RuntimeChoice;
  try {
    if (process.env.NN_PREBUILT === '0' || process.env.NN_PREBUILT_DIR) rt = await chooseRuntime(w);
    else {
      const l = await lockedRuntime(w);
      rt = 'dir' in l ? await chooseRuntime(w, { dir: l.dir }) : { kind: 'source', reason: l.reason };
      // The lock matched, so a refusal here is a damaged cache folder.
      if ('dir' in l && rt.kind === 'source') fs.rmSync(l.dir, { recursive: true, force: true });
    }
  } catch (e) {
    rt = { kind: 'source', reason: `prebuilt runtime unavailable: ${(e as Error).message.split('\n')[0]}` };
  }
  log.info(rt.kind === 'prebuilt' ? `runtime: prebuilt (${rt.xcframework})` : `runtime: from source (${rt.reason})`);
  return rt;
}
