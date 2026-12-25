// Updating next-native in an app: the package's stamp (bin/pack-stamp.mjs, version.ts),
// what an update clears in the app, a tarball dependency node_modules does not have, the dev cache key and doctor's
// installed-shell report.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { installedShells, nextNativePackage, upgradeAdvice, vendored } from '../commands/doctor.ts';
import { devAppKey, pkgDir, type Project } from '../project.ts';
import { afterPackageUpdate, dependencyTarball, idLabel, packageStamp, staleInstall, stampId, stampLabel, tarballStamp, type PackageStamp } from '../version.ts';
import { repoGitEnv } from '../../compiler/test/repo-git.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-upgrade-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const tmp = () => fs.mkdtempSync(path.join(scratch, 'app-'));
const OLD: PackageStamp = { version: '0.1.0', commit: '843672156', packed: '2026-11-20T14:10:00Z' };
const NEW: PackageStamp = { version: '0.1.0', commit: '86bb985f2', packed: '2026-11-24T17:40:12Z' };

/** A package tarball as npm pack lays it out (package/…), with `stamp` in package/stamp.json (none: a checkout's). */
function tarball(dir: string, stamp: PackageStamp | null, name = 'next-native-0.1.0.tgz'): string {
  const src = fs.mkdtempSync(path.join(scratch, 'pkg-'));
  fs.mkdirSync(path.join(src, 'package'));
  fs.writeFileSync(path.join(src, 'package/package.json'), JSON.stringify({ name: '@next-native/core', version: '0.1.0' }));
  fs.writeFileSync(path.join(src, 'package/README.md'), 'x'.repeat(3000)); // more than one tar block before the stamp
  if (stamp) fs.writeFileSync(path.join(src, 'package/stamp.json'), JSON.stringify({ commit: stamp.commit, packed: stamp.packed }));
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('tar', ['-czf', path.join(dir, name), '-C', src, 'package']);
  return path.join(dir, name);
}

function app(): Project {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  return { dir, config: { ios: { bundleId: 'dev.example.app' } } as Project['config'], appName: 'App', out: path.join(dir, '.next-native') };
}

test('pack-stamp.mjs (prepack) writes the commit and the pack time; postpack removes stamp.json; it is never committed', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.prepack, 'node bin/pack.mjs prepack');
  assert.equal(pkg.scripts.postpack, 'node bin/pack.mjs postpack');
  // bin/pack.mjs runs pack-stamp.mjs and lists stamp.json among the files postpack removes
  assert.match(fs.readFileSync(path.join(pkgDir, 'bin/pack.mjs'), 'utf8'), /bin\/pack-stamp\.mjs'[\s\S]*state\.created\.push\('stamp\.json'\)/);
  assert.match(fs.readFileSync(path.join(pkgDir, '../../.gitignore'), 'utf8'), /^\/packages\/next-native\/stamp\.json$/m);
  const copy = tmp();
  fs.mkdirSync(path.join(copy, 'bin'));
  fs.copyFileSync(path.join(pkgDir, 'bin/pack-stamp.mjs'), path.join(copy, 'bin/pack-stamp.mjs'));
  fs.writeFileSync(path.join(copy, 'package.json'), JSON.stringify({ version: '0.1.0' }));
  execFileSync(process.execPath, [path.join(copy, 'bin/pack-stamp.mjs')], { cwd: pkgDir, env: repoGitEnv }); // git: this checkout
  const s = packageStamp(copy);
  assert.equal(s.version, '0.1.0');
  assert.match(s.commit!, /^[0-9a-f]{9}$/);
  assert.match(s.packed!, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.match(stampId(s), /^0\.1\.0\+[0-9a-f]{9}(-dirty)?@\d{4}-/);
});

test('stamps: two tarballs of 0.1.0 differ, a checkout is its version, labels read back from ids', () => {
  assert.notEqual(stampId(OLD), stampId(NEW));
  assert.equal(stampId({ version: '0.1.0' }), '0.1.0');
  assert.equal(stampLabel(NEW), '0.1.0 (86bb985f2, packed 2026-11-24 17:40 UTC)');
  assert.equal(stampLabel({ version: '0.1.0' }), '0.1.0 (a checkout)');
  assert.equal(idLabel(stampId(OLD)), stampLabel(OLD));
  assert.equal(idLabel(stampId({ ...OLD, dirty: true })), '0.1.0 (843672156 + local changes, packed 2026-11-20 14:10 UTC)');
  assert.equal(idLabel('0.1.0'), '0.1.0 (a checkout)');
});

test('tarballStamp reads package/stamp.json out of a .tgz; null for a file that is not one', () => {
  const dir = tmp();
  assert.equal(stampId(tarballStamp(tarball(dir, NEW))!), stampId(NEW));
  assert.equal(stampId(tarballStamp(tarball(dir, null, 'plain.tgz'))!), '0.1.0');
  fs.writeFileSync(path.join(dir, 'bad.tgz'), 'not gzip');
  assert.equal(tarballStamp(path.join(dir, 'bad.tgz')), null);
});

test('an update clears what the old package made, prints one line, and only once', () => {
  const p = app();
  const stale = ['.next/dev/cache/turbopack', '.next/cache/turbopack', '.next-native/dev', '.next-native/cache/react-compiler', '.next-native/ios/bundle-release', '.next-native/android/bundle-release'];
  const kept = ['.next-native/ios/build/debug-sim', '.next/server'];
  for (const d of [...stale, ...kept]) fs.mkdirSync(path.join(p.dir, d), { recursive: true });
  fs.writeFileSync(path.join(p.out, 'package-stamp'), `${stampId(OLD)}\n`);
  const line = afterPackageUpdate(p, NEW, { verbose: true })!;
  assert.match(line, /^next-native changed \(0\.1\.0 \(843672156, packed 2026-11-20 14:10 UTC\) → 0\.1\.0 \(86bb985f2, packed 2026-11-24 17:40 UTC\)\): cleared Turbopack's caches/);
  assert.match(line, /rerun dev or run on each target to rebuild and reinstall its shell$/);
  for (const d of stale) assert.ok(!fs.existsSync(path.join(p.dir, d)), `${d} removed`);
  for (const d of kept) assert.ok(fs.existsSync(path.join(p.dir, d)), `${d} kept`);
  assert.equal(fs.readFileSync(path.join(p.out, 'package-stamp'), 'utf8'), `${stampId(NEW)}\n`);
  assert.equal(afterPackageUpdate(p, NEW), null);
});

test('the default update notice is one sentence and keeps a required restart visible', () => {
  const p = app();
  const update = (nextRunning?: number) => afterPackageUpdate(p, { version: '1.0.0-rc.2' }, { nextRunning });
  const reset = () => fs.writeFileSync(path.join(p.out, 'package-stamp'), '1.0.0-rc.1');
  fs.mkdirSync(path.join(p.out, 'dev'), { recursive: true });
  reset();
  assert.equal(update(), 'Cleared old build files after a next-native update.');
  assert.equal(update(), null);
  reset();
  assert.equal(update(), 'next-native was updated.');
  reset();
  assert.equal(update(4201), 'Restart next dev on :4201 to use the updated next-native.');
});

test('no record: a packed package over existing outputs is an update; a fresh app or a checkout only records', () => {
  const upgraded = app();
  fs.mkdirSync(path.join(upgraded.out, 'ios/bundle-release'), { recursive: true });
  assert.match(afterPackageUpdate(upgraded, NEW, { verbose: true })!, /^next-native changed \(an earlier package → /);
  assert.ok(!fs.existsSync(path.join(upgraded.out, 'ios/bundle-release')));
  const fresh = app();
  assert.equal(afterPackageUpdate(fresh, NEW), null);
  assert.equal(fs.readFileSync(path.join(fresh.out, 'package-stamp'), 'utf8'), `${stampId(NEW)}\n`);
  const checkout = app();
  fs.mkdirSync(path.join(checkout.out, 'ios/bundle-release'), { recursive: true });
  assert.equal(afterPackageUpdate(checkout, { version: '0.1.0' }), null);
  assert.ok(fs.existsSync(path.join(checkout.out, 'ios/bundle-release')));
});

test('dev reusing a running next dev keeps its Turbopack cache and says to restart it', () => {
  const p = app();
  fs.mkdirSync(path.join(p.dir, '.next/dev/cache/turbopack'), { recursive: true });
  fs.mkdirSync(path.join(p.out, 'dev'), { recursive: true });
  fs.writeFileSync(path.join(p.out, 'package-stamp'), stampId(OLD));
  assert.match(afterPackageUpdate(p, NEW, { nextRunning: 3000, verbose: true })!, /restart the running next dev on :3000/);
  assert.ok(fs.existsSync(path.join(p.dir, '.next/dev/cache/turbopack')));
  assert.ok(!fs.existsSync(path.join(p.out, 'dev')));
});

test('a tarball dependency whose package node_modules lacks: the fix for pnpm and for npm', () => {
  const root = tmp();
  const tgz = tarball(path.join(root, 'dl'), NEW);
  const p = app();
  fs.writeFileSync(path.join(p.dir, 'package.json'), JSON.stringify({ dependencies: { '@next-native/core': `file:${path.relative(p.dir, tgz)}` } }));
  assert.equal(dependencyTarball(p.dir), tgz);
  assert.equal(staleInstall(p.dir, NEW), null);
  fs.writeFileSync(path.join(p.dir, 'package-lock.json'), '{}');
  const npm = staleInstall(p.dir, OLD)!;
  assert.match(npm.problem, /^node_modules\/@next-native\/core is 0\.1\.0 \(843672156, .*\), but .*next-native-0\.1\.0\.tgz is 0\.1\.0 \(86bb985f2, /);
  assert.match(npm.fix, /^npm install .*next-native-0\.1\.0\.tgz$/);
  fs.rmSync(path.join(p.dir, 'package-lock.json'));
  fs.writeFileSync(path.join(p.dir, 'pnpm-lock.yaml'), '');
  assert.match(staleInstall(p.dir, OLD)!.fix, /^pnpm install --force/);
  // registry and workspace specs are not tarballs
  fs.writeFileSync(path.join(p.dir, 'package.json'), JSON.stringify({ dependencies: { '@next-native/core': '^0.2.0' } }));
  assert.equal(dependencyTarball(p.dir), null);
});

test('doctor: the package line fails on a stale install; installed shells of this app against the package', async () => {
  const p = app();
  const tgz = tarball(path.join(p.dir, 'dl'), NEW);
  fs.writeFileSync(path.join(p.dir, 'package.json'), JSON.stringify({ dependencies: { '@next-native/core': `file:${path.relative(p.dir, tgz)}` } }));
  const c = await nextNativePackage(p, OLD);
  assert.equal(c.status, 'fail');
  assert.match(c.fix!, /npm install @next-native\/core@file:dl\/next-native-0\.1\.0\.tgz/);
  assert.equal((await nextNativePackage(p, NEW)).status, 'ok');
  const at = '2026-11-24T00:00:00Z';
  const project = devAppKey(p.dir);
  const shells = {
    'ios:93A9:dev.example.app': { project, nextNative: stampId(OLD), device: 'iPhone 17 Pro (simulator)', at },
    'android:emulator-5580:dev.example.app': { project, nextNative: stampId(NEW), device: 'emulator-5580', at },
    'ios:93A9:dev.other.app': { project, nextNative: stampId(OLD), device: 'iPhone 17 Pro (simulator)', at },
  };
  const s = await installedShells(p, stampId(NEW), shells);
  assert.equal(s.status, 'warn');
  assert.match(s.detail, /iPhone 17 Pro .*stale, built with 0.1.0 .*843672156.*emulator-5580 .*this package/);
  assert.match(s.fix!, /npx next-native dev ios .*same device flags.*rebuild and reinstall/);
  assert.doesNotMatch(s.fix!, /android/);
  assert.equal((await installedShells(p, stampId(NEW), { 'android:emulator-5580:dev.example.app': shells['android:emulator-5580:dev.example.app'] })).status, 'ok');
  assert.equal((await installedShells(p, stampId(NEW), {})).status, 'info');
});

test('doctor preserves the registry alias created for preview installs', () => {
  const project = app();
  const file = path.join(project.dir, 'package.json');
  fs.writeFileSync(file, JSON.stringify({ dependencies: { '@next-native/core': 'npm:@next-native/core-preview@^0.1.0-alpha.2' } }));
  assert.match(upgradeAdvice(project.dir), /npm install @next-native\/core@npm:@next-native\/core-preview@<version>/);
  fs.writeFileSync(file, JSON.stringify({ devDependencies: { 'next-native': 'npm:@next-native/core' } }));
  assert.match(upgradeAdvice(project.dir), /next-native@npm:@next-native\/core@<version>/);
});

test('doctor upgrade guidance follows the dependency source without echoing URL credentials', () => {
  const p = app();
  const use = (spec: string) => {
    fs.writeFileSync(path.join(p.dir, 'package.json'), JSON.stringify({ dependencies: { '@next-native/core': spec } }));
    return upgradeAdvice(p.dir);
  };
  assert.match(use('^0.2.0'), /npm install @next-native\/core@<version>.*doctor.*restart dev/);
  assert.match(use('file:../core'), /update the linked source/);
  assert.match(vendored(p.dir).detail, /local directory/);
  fs.writeFileSync(path.join(p.dir, 'pnpm-lock.yaml'), '');
  assert.match(use('file:../core.tgz'), /pnpm add .*tgz/);
  assert.match(vendored(p.dir).detail, /tarball/);
  const remote = use('https://user:secret@example.invalid/core.tgz');
  assert.match(remote, /replace the package URL/);
  assert.doesNotMatch(remote + vendored(p.dir).detail, /secret/);
  assert.doesNotMatch(use('npm:https://user:secret@example.invalid/core'), /secret/);
});

test('dev cache key (NN_DEV_APP): another package, another key; the same app directory and package, the same key', () => {
  const dir = tmp();
  assert.equal(devAppKey(dir, stampId(NEW)), devAppKey(dir, stampId(NEW)));
  assert.notEqual(devAppKey(dir, stampId(OLD)), devAppKey(dir, stampId(NEW)));
  assert.match(devAppKey(dir, stampId(NEW)), /^[0-9a-f]{16}$/);
});

test('doctor attributes colliding app ids by project, platform and device, including adb host:port serials', async () => {
  const p = app();
  p.config.ios.bundleId = 'dev.nextnative.app';
  p.config.android = { applicationId: 'dev.nextnative.android' };
  const last = { at: '2026-12-17', nextNative: stampId(OLD), device: 'other' };
  const project = devAppKey(p.dir);
  const unrelated = {
    'ios:legacy:dev.nextnative.app': last,
    'ios:2:dev.nextnative.app': { ...last, project: devAppKey(app().dir) },
    'android:3:dev.nextnative.app': { ...last, project },
  };
  assert.equal((await installedShells(p, stampId(NEW), unrelated)).status, 'info');
  const result = await installedShells(p, stampId(NEW), { ...unrelated,
    'android:localhost:5555:dev.nextnative.android': { ...last, device: 'Pixel', project },
  });
  assert.equal(result.status, 'warn');
  assert.match(result.detail, /Pixel .*stale/);
  assert.doesNotMatch(result.detail, /other/);
  assert.match(result.fix!, /npx next-native dev android/);
});
