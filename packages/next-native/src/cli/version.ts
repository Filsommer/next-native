// Updating next-native in an app. Every tarball before the npm release is 0.1.0, so a
// packed package carries stamp.json (bin/pack-stamp.mjs: its commit and the time it was packed). Two checks use it:
//   - the app records the stamp its outputs were made with (.next-native/package-stamp): dev, build, run and preview
//     compare it once; after an update they drop what the old package made (Turbopack's caches, the dev islands, the
//     React Compiler cache, the release bundles the dev shells embed), the shells rebuild (the stamp is in their hash)
//     and the dev shells ignore the bundle cached on the device (NN_DEV_APP);
//   - an app that depends on a tarball (`file:…tgz`) whose stamp differs from node_modules/@next-native/core's still has the
//     old files: pnpm (9, also `pnpm add` and `pnpm update`) keeps a same-named tarball's package, and `npm install`
//     without the path keeps the lockfile's.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pkgDir, type Project } from './project.ts';
import { log } from './util/log.ts';
import { declaredPackage, importName } from '../compiler/package-name.ts';

export interface PackageStamp { version: string; commit?: string | null; dirty?: boolean; packed?: string }

function parseStamp(pkgJson: string, stampJson: string | null): PackageStamp {
  const { version } = JSON.parse(pkgJson) as { version: string };
  try {
    return stampJson ? { ...(JSON.parse(stampJson) as Partial<PackageStamp>), version } : { version };
  } catch {
    return { version };
  }
}

/** The installed package's stamp (a checkout has none: its version only). */
export function packageStamp(dir = pkgDir): PackageStamp {
  const stamp = path.join(dir, 'stamp.json');
  return parseStamp(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'), fs.existsSync(stamp) ? fs.readFileSync(stamp, 'utf8') : null);
}

/** One string per build of the package: `0.1.0+86bb985f2@2026-11-24T17:40:12Z`; a checkout's is its version. */
export const stampId = (s: PackageStamp): string =>
  (s.packed ? `${s.version}+${s.commit ?? 'nogit'}${s.dirty ? '-dirty' : ''}@${s.packed}` : s.version);

/** For people: `0.1.0 (86bb985f2, packed 2026-11-24 17:40 UTC)`, `0.1.0 (a checkout)`. */
export function stampLabel(s: PackageStamp): string {
  if (!s.packed) return `${s.version} (a checkout)`;
  return `${s.version} (${s.commit ?? 'no commit'}${s.dirty ? ' + local changes' : ''}, packed ${s.packed.replace('T', ' ').slice(0, 16)} UTC)`;
}

/** A stamp id as stampLabel shows it (the app's and the devices' records keep ids). */
export function idLabel(id: string): string {
  const m = /^([^+@]+)\+([^@]+?)(-dirty)?@(.+)$/.exec(id);
  return m ? stampLabel({ version: m[1], commit: m[2] === 'nogit' ? null : m[2], dirty: !!m[3], packed: m[4] }) : stampLabel({ version: id });
}

/** The stamp inside a package tarball (`package/package.json` + `package/stamp.json`), or null when unreadable. */
export function tarballStamp(file: string): PackageStamp | null {
  try {
    const tar = zlib.gunzipSync(fs.readFileSync(file));
    const entries: Record<string, string> = {};
    for (let off = 0; off + 512 <= tar.length;) {
      const field = (at: number, len: number) => tar.subarray(off + at, off + at + len).toString('utf8').replace(/\0[\s\S]*$/, '');
      const name = field(0, 100);
      if (!name) break;
      const size = parseInt(field(124, 12).trim() || '0', 8);
      if (name === 'package/package.json' || name === 'package/stamp.json') entries[name] = tar.subarray(off + 512, off + 512 + size).toString('utf8');
      off += 512 + Math.ceil(size / 512) * 512;
    }
    return entries['package/package.json'] ? parseStamp(entries['package/package.json'], entries['package/stamp.json'] ?? null) : null;
  } catch {
    return null;
  }
}

/** The tarball the app's package.json installs next-native from (`file:…tgz`, `../x.tgz`), resolved, or null. */
export function dependencyTarball(appDir: string): string | null {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    const spec = declaredPackage(pkg)?.spec;
    if (!spec || !/\.(tgz|tar\.gz)$/.test(spec) || /^[a-z]+:\/\//i.test(spec)) return null;
    return path.resolve(appDir, spec.replace(/^file:/, ''));
  } catch {
    return null;
  }
}

/** The fix when node_modules/@next-native/core is not the package of the app's tarball dependency, else null. */
export function staleInstall(appDir: string, installed = packageStamp(), pm?: string): { problem: string; fix: string } | null {
  const tgz = dependencyTarball(appDir);
  const wanted = tgz && fs.existsSync(tgz) ? tarballStamp(tgz) : null;
  if (!wanted || stampId(wanted) === stampId(installed)) return null;
  const rel = path.relative(appDir, tgz!);
  const fix = (pm ?? installCommand(appDir)) === 'pnpm' ? 'pnpm install --force (pnpm keeps a same-named tarball\'s old files)' : `npm install ${importName(appDir)}@file:${rel}`;
  return { problem: `node_modules/${importName(appDir)} is ${stampLabel(installed)}, but ${rel} is ${stampLabel(wanted)}`, fix };
}

/** pnpm when the app or a folder above it has pnpm-lock.yaml, else npm (the commands staleInstall names). */
function installCommand(appDir: string): 'pnpm' | 'npm' {
  for (let dir = path.resolve(appDir); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'pnpm-lock.yaml'))) return 'pnpm';
    if (fs.existsSync(path.join(dir, 'package-lock.json'))) return 'npm';
  }
  return 'npm';
}

/** What an update makes stale in the app: Turbopack's caches (next.config's withNextNative, the loaders), the dev
 *  islands, the React Compiler cache and the release bundles (old compiler output the dev shells embed). */
export function staleOutputs(p: Project, o: { nextRunning?: boolean } = {}): string[] {
  return [
    // a running next dev (the session reuses it) keeps its cache: it is told to restart
    ...(o.nextRunning ? [] : [path.join(p.dir, '.next/dev/cache/turbopack')]), path.join(p.dir, '.next/cache/turbopack'),
    path.join(p.out, 'dev'), path.join(p.out, 'cache'),
    path.join(p.out, 'ios', 'bundle-release'), path.join(p.out, 'android', 'bundle-release'),
  ];
}

/**
 * Once per command (dev, build, run, preview): compares the package with the one the app's outputs were made with
 * (.next-native/package-stamp) and, when it changed, removes staleOutputs and returns the one line to print. An app
 * without the record but with outputs was set up with a package from before it (a packed one: a checkout without the
 * record only records). Null when nothing changed.
 */
export function afterPackageUpdate(p: Project, now = packageStamp(), o: { nextRunning?: number; verbose?: boolean } = {}): string | null {
  const record = path.join(p.out, 'package-stamp');
  const before = fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim() : null;
  const id = stampId(now);
  if (before === id) return null;
  const changed = before !== null || (!!now.packed && fs.existsSync(p.out));
  const removed = changed ? staleOutputs(p, { nextRunning: !!o.nextRunning }).filter((d) => fs.existsSync(d)) : [];
  for (const d of removed) fs.rmSync(d, { recursive: true, force: true });
  fs.mkdirSync(p.out, { recursive: true });
  fs.writeFileSync(record, `${id}\n`);
  if (!changed) return null;
  if (!o.verbose) {
    if (o.nextRunning) return `Restart next dev on :${o.nextRunning} to use the updated next-native.`;
    return removed.length ? 'Cleared old build files after a next-native update.' : 'next-native was updated.';
  }
  return `next-native changed (${before ? idLabel(before) : 'an earlier package'} → ${stampLabel(now)}): ${removed.length ? "cleared Turbopack's caches and the old package's bundles; " : ''}rerun dev or run on each target to rebuild and reinstall its shell${o.nextRunning ? `; restart the running next dev on :${o.nextRunning} (it loaded the old withNextNative)` : ''}`;
}

/** dev / build / run / preview: the stale-install warning, then the update's line (both null when all is current).
 *  `nextRunning`: the port of the app's running next dev that `dev` reuses. */
export function checkPackage(p: Project, o: { nextRunning?: number; verbose?: boolean } = {}): void {
  const stale = staleInstall(p.dir);
  if (stale) log.warn(`${stale.problem}: ${stale.fix}`);
  const updated = afterPackageUpdate(p, packageStamp(), o);
  if (updated) log.step(updated);
}
