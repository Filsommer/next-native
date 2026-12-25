// Packages' prebuilt iOS parts (SPEC §4.9.1): `ios.frameworks` (.xcframeworks, pinned by SHA-256) and `ios.resources`
// (files, folders, .bundle, .xcassets). Nothing here runs for an app without them: its shells are MAIN's.
//   frameworks: fetched / unzipped once into the shared iOS cache (by SHA-256), the slice for the build's platform picked
//               (iOS arm64, simulator or device; none: an error naming the package); a dynamic one is linked and
//               embedded in the .app's Frameworks/ (headers and modules stripped, signed as the app is), a static one
//               only linked (its PrivacyInfo.xcprivacy kept as <Name>_Privacy.bundle, as CocoaPods' resource bundles)
//   resources:  copied into the .app by name; .xcassets compiled by actool with the splash's catalog into one Assets.car
//   checks:     a name two packages use differently (a framework, a resource, an asset in a catalog) or one the shell
//               uses (Info.plist, nn, Frameworks, NNSplashImage, AppIcon…) is an error naming both; after a simulator
//               build every @rpath framework the executable and its frameworks load must be in Frameworks/
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { sha256Of, type MavenArtifact, type NativePackage } from '../../compiler/native-packages.ts';
import { assertNoEscapingLinks } from '../../compiler/safe-path.ts';

export interface FrameworkSlice {
  owner: string;
  /** the module / framework name (Kingfisher) */
  name: string;
  /** the .xcframework folder (Xcode projects take it whole) */
  xcframework: string;
  /** the picked slice's .framework folder, or its static library (.a) */
  path: string;
  kind: 'framework' | 'library';
  linkage: 'dynamic' | 'static';
  /** a library slice's headers (module.modulemap) */
  headers?: string;
  sha256: string;
}

const NAMES_OF_THE_SHELL = ['Info.plist', 'PkgInfo', 'nn', 'Frameworks', 'PlugIns', '_CodeSignature', 'Assets.car', 'embedded.mobileprovision', 'SC_Info'];
const ASSETS_OF_THE_SHELL = ['AppIcon', 'NNSplashImage', 'NNSplashBackground'];

/** The .xcframework of one pinned entry, unpacked into `cacheDir/frameworks/<sha>` (checked against its SHA-256 first). */
export async function fetchXcframework(a: MavenArtifact, cacheDir: string, owner: string): Promise<string> {
  const dir = path.join(cacheDir, 'frameworks', a.sha256.slice(0, 16));
  const ok = path.join(dir, '.ok');
  if (!fs.existsSync(ok)) {
    let bytes: Buffer | null = null;
    if (a.url) {
      const res = await fetch(a.url);
      if (!res.ok) throw new Error(`${owner}: downloading ${a.url}: HTTP ${res.status}`);
      bytes = Buffer.from(await res.arrayBuffer());
    } else if (!fs.statSync(a.file!).isDirectory()) bytes = fs.readFileSync(a.file!);
    const got = bytes ? createHash('sha256').update(bytes).digest('hex') : sha256Of(a.file!);
    if (got !== a.sha256) throw new Error(`${owner}: ${a.name}: checksum mismatch (${a.url ?? a.file}): pinned ${a.sha256}, got ${got}`);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const tmp = fs.mkdtempSync(`${dir}.tmp-`);
    if (bytes) {
      fs.writeFileSync(path.join(tmp, 'x.zip'), bytes);
      execFileSync('ditto', ['-x', '-k', path.join(tmp, 'x.zip'), path.join(tmp, 'x')], { stdio: 'pipe' }); // keeps symlinks
      fs.rmSync(path.join(tmp, 'x.zip'));
    } else {
      fs.mkdirSync(path.join(tmp, 'x'));
      execFileSync('cp', ['-cR', a.file!, path.join(tmp, 'x', path.basename(a.file!))]);
    }
    // (unzip / ditto drop `../` and absolute names, but keep a symlink entry pointing out of the folder)
    try { assertNoEscapingLinks(tmp); } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw new Error(`${owner}: ${a.name}: ${(e as Error).message}`); }
    fs.writeFileSync(path.join(tmp, '.ok'), `${a.url ?? a.file}\n`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(tmp, dir);
  } else if (a.file && fs.statSync(a.file).isDirectory() && sha256Of(a.file) !== a.sha256) {
    throw new Error(`${owner}: ${a.name}: checksum mismatch (${a.file}): pinned ${a.sha256}, got ${sha256Of(a.file)}`);
  }
  const root = path.join(dir, 'x');
  const found: string[] = [];
  const walk = (d: string, depth: number) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name === '__MACOSX') continue;
      if (e.name.endsWith('.xcframework')) found.push(path.join(d, e.name));
      else if (depth < 3) walk(path.join(d, e.name), depth + 1);
    }
  };
  walk(root, 0);
  if (found.length !== 1) throw new Error(`${owner}: ${a.name}: ${found.length ? `has ${found.length} .xcframework folders (one per entry)` : 'has no .xcframework folder'}`);
  return found[0];
}

/** Whether a Mach-O file (thin or fat) is a dynamic library, or an archive / object file (static). */
export function machoLinkage(file: string): 'dynamic' | 'static' {
  const fd = fs.openSync(file, 'r');
  try {
    const at = (offset: number, n = 32) => { const b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, offset); return b; };
    let b = at(0), base = 0;
    const magic = b.readUInt32BE(0);
    if (magic === 0xcafebabe || magic === 0xcafebabf) { // fat: the first architecture's header
      base = magic === 0xcafebabe ? b.readUInt32BE(16) : Number(b.readBigUInt64BE(16));
      b = at(base);
    }
    if (b.toString('latin1', 0, 8) === '!<arch>\n') return 'static';
    if (b.readUInt32LE(0) === 0xfeedfacf || b.readUInt32LE(0) === 0xfeedface) return b.readUInt32LE(12) === 6 /* MH_DYLIB */ ? 'dynamic' : 'static';
    throw new Error(`${file} is not a Mach-O binary`);
  } finally { fs.closeSync(fd); }
}

/** The slice of an .xcframework for iOS arm64 on the simulator or a device. */
export function pickSlice(xcframework: string, platform: 'sim' | 'device', owner: string, sha256 = ''): FrameworkSlice {
  const info = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(xcframework, 'Info.plist')], { encoding: 'utf8' }));
  const libs: { LibraryIdentifier: string; LibraryPath: string; BinaryPath?: string; HeadersPath?: string; SupportedPlatform: string; SupportedPlatformVariant?: string; SupportedArchitectures: string[] }[] = info.AvailableLibraries ?? [];
  const want = platform === 'sim' ? 'simulator' : undefined;
  const lib = libs.find((l) => l.SupportedPlatform === 'ios' && l.SupportedPlatformVariant === want && l.SupportedArchitectures.includes('arm64'));
  const base = path.basename(xcframework);
  if (!lib) {
    const has = libs.map((l) => `${l.SupportedPlatform}${l.SupportedPlatformVariant ? `-${l.SupportedPlatformVariant}` : ''} ${l.SupportedArchitectures.join('/')}`).join(', ');
    throw new Error(`${owner}: ${base} has no iOS ${platform === 'sim' ? 'simulator' : 'device'} arm64 slice (it has: ${has || 'none'})`);
  }
  // the package's Info.plist names folders and files: inside the .xcframework, and a plain name (it becomes paths and
  // linker flags: embed-…/<name>.framework, -framework <name>)
  const inside = (f: string) => f.startsWith(path.resolve(xcframework) + path.sep);
  const dir = path.join(xcframework, lib.LibraryIdentifier);
  const p = path.join(dir, lib.LibraryPath);
  const files = [p, ...(lib.BinaryPath ? [path.join(dir, lib.BinaryPath)] : []), ...(lib.HeadersPath ? [path.join(dir, lib.HeadersPath)] : [])];
  if (!files.every((f) => inside(path.resolve(f))) || !/^[A-Za-z0-9_][A-Za-z0-9_.+-]*$/.test(lib.LibraryPath)) {
    throw new Error(`${owner}: ${base}: Info.plist names ${lib.LibraryIdentifier}/${lib.LibraryPath}: not a slice inside the .xcframework`);
  }
  if (lib.LibraryPath.endsWith('.framework')) {
    const name = lib.LibraryPath.slice(0, -'.framework'.length);
    const binary = lib.BinaryPath ? path.join(dir, lib.BinaryPath) : path.join(p, name);
    return { owner, name, xcframework, path: p, kind: 'framework', linkage: machoLinkage(binary), sha256 };
  }
  if (!lib.LibraryPath.endsWith('.a')) throw new Error(`${owner}: ${base}: ${lib.LibraryPath}: only .framework and static .a slices are supported`);
  return { owner, name: lib.LibraryPath.replace(/^lib/, '').replace(/\.a$/, ''), xcframework, path: p, kind: 'library', linkage: 'static',
    headers: lib.HeadersPath ? path.join(dir, lib.HeadersPath) : undefined, sha256 };
}

/** Every package's frameworks, fetched and sliced; one name pinned at two SHA-256 values an error naming both
 *  packages, the same one again linked once. */
export async function packageFrameworks(pkgs: NativePackage[], platform: 'sim' | 'device', cacheDir: string): Promise<FrameworkSlice[]> {
  const out: FrameworkSlice[] = [];
  for (const k of pkgs) {
    for (const a of k.ios.frameworks) {
      if (out.some((o) => o.sha256 === a.sha256)) continue;
      const slice = pickSlice(await fetchXcframework(a, cacheDir, k.name), platform, k.name, a.sha256);
      const same = out.find((o) => o.name === slice.name);
      if (same) throw new Error(`framework ${slice.name}: ${same.owner} pins ${path.basename(same.xcframework)} (SHA-256 ${same.sha256}), ${k.name} pins another (${a.sha256}): pin the same one`);
      out.push(slice);
    }
  }
  return out;
}

/** swiftc arguments that link the frameworks (build-direct.sh NN_EXTRA_LINK). */
export function frameworkLinkArgs(slices: FrameworkSlice[]): string[] {
  return slices.flatMap((s) => (s.kind === 'framework'
    ? ['-F', path.dirname(s.path), '-framework', s.name]
    : [s.path, ...(s.headers ? ['-I', s.headers, '-Xcc', `-I${s.headers}`] : [])]));
}

/** The dynamic frameworks as the .app embeds them (headers, modules and dSYMs left out), staged in the cache. */
export function embeddableFrameworks(slices: FrameworkSlice[]): string[] {
  return slices.filter((s) => s.linkage === 'dynamic').map((s) => {
    const out = path.join(path.dirname(path.dirname(s.xcframework)), `embed-${path.basename(path.dirname(s.path))}`, `${s.name}.framework`);
    if (!fs.existsSync(out)) {
      const tmp = `${out}.tmp-${process.pid}`;
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(tmp), { recursive: true });
      execFileSync('rsync', ['-a', '--exclude', 'Headers', '--exclude', 'PrivateHeaders', '--exclude', 'Modules', '--exclude', '*.swiftmodule', `${s.path}/`, `${tmp}/`]);
      fs.renameSync(tmp, out);
    }
    return out;
  });
}

/** A static framework's PrivacyInfo.xcprivacy as `<Name>_Privacy.bundle` (its code runs from the app's executable, so
 *  its resources would otherwise be lost; App Store privacy reports read bundles' manifests), staged in the cache. */
export function staticPrivacyBundles(slices: FrameworkSlice[]): { owner: string; path: string }[] {
  return slices.filter((s) => s.linkage === 'static' && s.kind === 'framework' && fs.existsSync(path.join(s.path, 'PrivacyInfo.xcprivacy'))).map((s) => {
    const out = path.join(path.dirname(path.dirname(s.xcframework)), `privacy-${path.basename(path.dirname(s.path))}`, `${s.name}_Privacy.bundle`);
    fs.mkdirSync(out, { recursive: true });
    fs.copyFileSync(path.join(s.path, 'PrivacyInfo.xcprivacy'), path.join(out, 'PrivacyInfo.xcprivacy'));
    return { owner: s.owner, path: out };
  });
}

/** The asset names of a catalog (`Name.imageset` → Name; a folder that provides a namespace prefixes "Folder/"). */
export function catalogAssets(xcassets: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const ext = path.extname(e.name);
      if (ext) { out.push(prefix + e.name.slice(0, -ext.length)); continue; }
      let ns = false;
      try { ns = JSON.parse(fs.readFileSync(path.join(dir, e.name, 'Contents.json'), 'utf8')).properties?.['provides-namespace'] === true; } catch {}
      walk(path.join(dir, e.name), ns ? `${prefix}${e.name}/` : prefix);
    }
  };
  walk(xcassets, '');
  return out.sort();
}

export interface IosPackageResources {
  /** files, folders and bundles copied into the .app by name */
  copies: { owner: string; path: string }[];
  /** asset catalogs, compiled with the splash's */
  catalogs: { owner: string; path: string }[];
}

/** The packages' resources (and the static frameworks' privacy bundles), checked: a name in the .app or an asset name
 *  two owners use, or that the shell uses, is an error naming both. `executable`: the app's executable name. */
export function packageResources(pkgs: NativePackage[], slices: FrameworkSlice[], executable: string, splashFiles: string[] = []): IosPackageResources {
  const taken = new Map<string, string>([...NAMES_OF_THE_SHELL, executable, ...splashFiles].map((n) => [n.toLowerCase(), 'next-native (the app\'s own files)']));
  for (const s of slices) if (s.linkage === 'dynamic') taken.set(`frameworks/${s.name}.framework`.toLowerCase(), s.owner);
  const assets = new Map<string, string>(ASSETS_OF_THE_SHELL.map((n) => [n.toLowerCase(), 'next-native (the shell\'s asset catalog)']));
  const out: IosPackageResources = { copies: [], catalogs: [] };
  const claim = (owner: string, file: string) => {
    const name = path.basename(file);
    const prev = taken.get(name.toLowerCase());
    if (prev) throw new Error(`iOS resource ${name}: ${prev} and ${owner} both put it in the app (rename one)`);
    taken.set(name.toLowerCase(), owner);
  };
  for (const b of staticPrivacyBundles(slices)) { claim(b.owner, b.path); out.copies.push(b); }
  for (const k of pkgs) {
    for (const r of k.ios.resources) {
      if (r.endsWith('.xcassets')) {
        for (const a of catalogAssets(r)) {
          const prev = assets.get(a.toLowerCase());
          if (prev) throw new Error(`iOS asset "${a}" (${path.basename(r)}): ${prev} and ${k.name} both have it (rename one)`);
          assets.set(a.toLowerCase(), k.name);
        }
        out.catalogs.push({ owner: k.name, path: r });
      } else {
        claim(k.name, r);
        out.copies.push({ owner: k.name, path: r });
      }
    }
  }
  return out;
}

/** The @rpath frameworks a binary loads (otool -L). */
function rpathFrameworks(binary: string): string[] {
  const text = execFileSync('xcrun', ['otool', '-L', binary], { encoding: 'utf8' });
  return [...text.matchAll(/^\s+@rpath\/([^/\s]+\.framework)\//gm)].map((m) => m[1]);
}

/** The frameworks the app's executable and its embedded frameworks load from @rpath that are not in its Frameworks/
 *  (the app would stop at launch: "Library not loaded"), each with who loads it. */
export function missingEmbeds(app: string, executable: string): { framework: string; by: string }[] {
  const fw = path.join(app, 'Frameworks');
  const embedded = fs.existsSync(fw) ? fs.readdirSync(fw).filter((f) => f.endsWith('.framework')) : [];
  const binaries = [{ by: executable, file: path.join(app, executable) },
    ...embedded.map((f) => ({ by: f, file: path.join(fw, f, f.slice(0, -'.framework'.length)) })).filter((b) => fs.existsSync(b.file))];
  const out: { framework: string; by: string }[] = [];
  for (const b of binaries) for (const f of rpathFrameworks(b.file)) if (!embedded.includes(f) && !out.some((o) => o.framework === f)) out.push({ framework: f, by: b.by });
  return out;
}
