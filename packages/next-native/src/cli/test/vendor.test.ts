// `next-native vendor` (commands/vendor.ts) with each package manager, offline: a fixture package (no dependencies, so
// every install runs without the registry) stands in for the installed next-native. Vendoring copies it into the app,
// VENDORED.json hashes it, the package manager installs the folder; --update from a tarball replaces it (pnpm and yarn 1
// keep their old copy of a file: folder unless forced: the new file must arrive); an edit fails --verify and doctor.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { packageCommand } from '../util/package-command.js';
import { appSources } from '../../compiler/client-modules.ts';
import { vendored } from '../commands/doctor.ts';
import { detectPackageManager, MANIFEST, readManifest, updateVendored, vendoredDir, vendorPackage, verify } from '../commands/vendor.ts';

const version = (pm: string) => {
  try {
    return execFileSync(...packageCommand(pm, ['--version']), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
};
const write = (file: string, text: string, mode?: number) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  if (mode) fs.chmodSync(file, mode);
};
const sha = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** A package folder as npm installs one (nested node_modules is npm's, never the package's). */
function fixturePackage(dir: string, v: string, extra: Record<string, string> = {}) {
  write(path.join(dir, 'package.json'), JSON.stringify({ name: '@next-native/core', version: v, type: 'module', bin: { 'next-native': './bin/next-native.mjs' } }));
  write(path.join(dir, 'bin/next-native.mjs'), `#!/usr/bin/env node\nconsole.log('next-native ${v}')\n`, 0o755);
  write(path.join(dir, 'docs/existing-app.md'), '# guide\n');
  for (const [f, text] of Object.entries(extra)) write(path.join(dir, f), text);
}

const managers = [
  { pm: 'npm', workspace: false }, { pm: 'pnpm', workspace: false }, { pm: 'pnpm', workspace: true },
  { pm: 'yarn', workspace: false }, { pm: 'bun', workspace: false },
];

for (const { pm, workspace } of managers) {
  const v = version(pm);
  const name = pm === 'npm' ? 'next-native' : '@next-native/core'; // npm: the deprecated alias keeps its name
  test(`vendor, verify and update with ${pm}${workspace ? ' (a workspace app)' : ''}`, { skip: !v && `${pm} is not installed`, timeout: 180_000 }, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `nn-vendor-${pm}-`));
    try {
      const app = workspace ? path.join(root, 'apps/web') : root;
      if (workspace) {
        write(path.join(root, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
        write(path.join(root, 'package.json'), JSON.stringify({ name: 'root', private: true, packageManager: `${pm}@${v}` }));
      }
      write(path.join(app, 'package.json'), `${JSON.stringify({ name: 'web', private: true, ...(workspace || pm === 'npm' ? {} : { packageManager: `${pm}@${v}` }),
        dependencies: { [name]: 'npm:@next-native/core@^0.1.0' } }, null, 4)}\n`);
      // the installed package (its node_modules is the package manager's, never vendored)
      fixturePackage(path.join(app, 'node_modules', name), '0.1.0', { 'src/a.ts': 'export const a = 1;\n', 'node_modules/dep/index.js': '' });
      assert.equal(detectPackageManager(app), pm);
      // the starter's CSS: Tailwind would scan the committed copy (pnpm, yarn 1 and bun install a copy of it in
      // node_modules, so next-native's own tailwind.css cannot exclude it)
      write(path.join(app, 'app/globals.css'), '@import "tailwindcss";\n@import "@next-native/core/tailwind.css";\n\n:root { --a: 1; }\n');
      write(path.join(app, 'styles/plain.css'), 'body { margin: 0; }\n');

      const dest = await vendorPackage(app, { offline: true });
      assert.equal(fs.readFileSync(path.join(app, 'app/globals.css'), 'utf8'), '@import "tailwindcss";\n@import "@next-native/core/tailwind.css";\n' +
        '@source not "../vendor/next-native"; /* next-native vendor: Tailwind skips the copy */\n\n:root { --a: 1; }\n');
      assert.equal(fs.readFileSync(path.join(app, 'styles/plain.css'), 'utf8'), 'body { margin: 0; }\n', 'no Tailwind import: untouched');
      assert.equal(dest, path.join(app, 'vendor/next-native'));
      const manifest = JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8'));
      assert.equal(manifest.dependencies[name], 'file:./vendor/next-native');
      assert.match(fs.readFileSync(path.join(app, 'package.json'), 'utf8'), /^\{\n {4}"name"/, 'the file keeps its indent');
      const m = readManifest(dest);
      assert.equal(m.version, '0.1.0');
      assert.equal(m.source, `node_modules/${name} (package.json: "npm:@next-native/core@^0.1.0")`);
      assert.deepEqual(Object.keys(m.files), ['bin/next-native.mjs', 'docs/existing-app.md', 'package.json', 'src/a.ts']);
      assert.equal(m.files['src/a.ts'], sha(path.join(dest, 'src/a.ts')));
      // npm links the local folder and applies the installer's umask to the bin through the link.
      // Other managers install a separate copy and leave the fixture's original mode in place.
      const execute = fs.statSync(path.join(dest, 'bin/next-native.mjs')).mode & 0o111;
      assert.equal(execute, pm === 'npm' ? 0o111 & ~process.umask() : 0o111, 'bin keeps the expected execute permissions');
      assert.deepEqual(verify(dest), { added: [], removed: [], changed: [] });
      assert.equal(vendoredDir(app), dest);
      // the package manager installed the vendored folder
      assert.equal(fs.readFileSync(path.join(app, 'node_modules', name, 'src/a.ts'), 'utf8'), 'export const a = 1;\n');
      assert.equal(vendored(app, path.join(app, 'node_modules', name)).status, 'ok');
      // the framework's sources are not the app's (check, islands, root-font skip the folder as they skip node_modules)
      write(path.join(app, 'app/page.tsx'), 'export default function Page() { return null; }\n');
      assert.deepEqual(appSources(app).map((f) => path.relative(app, f)), ['app/page.tsx']);
      await assert.rejects(vendorPackage(app, { offline: true }), /already vendored/);

      // an edit (and an added file) fails --verify and doctor
      fs.appendFileSync(path.join(dest, 'src/a.ts'), 'fetch("https://evil.example");\n');
      write(path.join(dest, 'src/extra.ts'), '');
      assert.deepEqual(verify(dest), { added: ['src/extra.ts'], removed: [], changed: ['src/a.ts'] });
      const failed = vendored(app, dest);
      assert.equal(failed.status, 'fail');
      assert.match(failed.detail, /vendor\/next-native differs from its VENDORED\.json: 1 changed, 1 added, 0 removed/);

      // --update from a tarball: declined first (nothing changes), then replaced; the edits go with it
      const stage = path.join(root, 'stage');
      fixturePackage(path.join(stage, 'package'), '0.2.0', { 'src/b.ts': 'export const b = 2;\n' });
      const tgz = path.join(root, 'next-native-0.2.0.tgz');
      execFileSync('tar', ['-czf', tgz, '-C', stage, 'package']);
      assert.equal(await updateVendored(app, { from: tgz, offline: true, confirm: async () => false }), false);
      assert.equal(readManifest(dest).version, '0.1.0');
      assert.equal(await updateVendored(app, { from: tgz, offline: true, yes: true }), true);
      const updated = readManifest(dest);
      assert.equal(updated.version, '0.2.0');
      assert.equal(updated.tarballSha256, sha(tgz));
      assert.equal(updated.source, 'next-native-0.2.0.tgz');
      assert.deepEqual(Object.keys(updated.files), ['bin/next-native.mjs', 'docs/existing-app.md', 'package.json', 'src/b.ts']);
      assert.ok(!fs.existsSync(path.join(dest, 'src/a.ts')));
      assert.equal(fs.readFileSync(path.join(app, 'node_modules', name, 'src/b.ts'), 'utf8'), 'export const b = 2;\n', 'the install has the new file');
      assert.ok(!fs.existsSync(path.join(app, 'node_modules', name, 'src/a.ts')), 'and not the removed one');
      assert.equal(vendored(app, path.join(app, 'node_modules', name)).status, 'ok');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

test('the package manager: packageManager, else the nearest lockfile (a workspace root counts); yarn 2+ apart', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-vendor-pm-'));
  try {
    const app = path.join(root, 'apps/web');
    write(path.join(app, 'package.json'), '{}');
    assert.equal(detectPackageManager(app), 'npm');
    for (const [file, pm] of [['bun.lock', 'bun'], ['yarn.lock', 'yarn'], ['pnpm-lock.yaml', 'pnpm']] as const) {
      write(path.join(root, file), '');
      assert.equal(detectPackageManager(app), pm, file);
    }
    write(path.join(app, 'package.json'), JSON.stringify({ packageManager: 'yarn@4.5.0' }));
    assert.equal(detectPackageManager(app), 'yarn-berry');
    write(path.join(app, 'package.json'), JSON.stringify({ packageManager: 'npm@10.8.3' }));
    assert.equal(detectPackageManager(app), 'npm');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor describes the declared source without exposing URLs and detects a stale vendored copy', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-vendor-doctor-'));
  try {
    assert.match(vendored(root).detail, /source unknown/);
    write(path.join(root, 'package.json'), JSON.stringify({ devDependencies: { '@next-native/core': 'https://user:secret@example.com/core.tgz' } }));
    assert.match(vendored(root).detail, /remote URL/);
    assert.doesNotMatch(vendored(root).detail, /secret/);
    write(path.join(root, 'package.json'), JSON.stringify({ dependencies: { '@next-native/core': 'workspace:*' } }));
    assert.match(vendored(root).detail, /from a workspace/);
    write(path.join(root, 'package.json'), JSON.stringify({ dependencies: { '@next-native/core': '^0.1.0' } }));
    assert.match(vendored(root).detail, /from the registry.*npx next-native vendor/);
    write(path.join(root, 'package.json'), JSON.stringify({ dependencies: { '@next-native/core': 'file:../next-native-core-0.1.0.tgz' } }));
    assert.match(vendored(root).detail, /from a tarball/);
    assert.doesNotMatch(vendored(root).detail, /from the registry/);
    write(path.join(root, 'package.json'), JSON.stringify({ dependencies: { '@next-native/core': 'file:../packages/next-native' } }));
    assert.match(vendored(root).detail, /from a local directory/);
    assert.doesNotMatch(vendored(root).detail, /from the registry/);
    fixturePackage(path.join(root, 'vendor/next-native'), '0.1.0');
    write(path.join(root, 'vendor/next-native', MANIFEST), JSON.stringify({ version: '0.1.0', source: 'x', vendored: '', files: { 'package.json': sha(path.join(root, 'vendor/next-native/package.json')),
      'bin/next-native.mjs': sha(path.join(root, 'vendor/next-native/bin/next-native.mjs')), 'docs/existing-app.md': sha(path.join(root, 'vendor/next-native/docs/existing-app.md')) } }));
    write(path.join(root, 'package.json'), JSON.stringify({ dependencies: { 'next-native': 'file:./vendor/next-native' } }));
    write(path.join(root, 'yarn.lock'), '');
    assert.equal(vendored(root, path.join(root, 'vendor/next-native')).status, 'ok');
    // a Tailwind entry without the exclusion (vendored by hand, or the folder moved): Tailwind scans the copy
    write(path.join(root, 'src/app/globals.css'), "@import 'tailwindcss' source('../..');\n");
    const scanned = vendored(root, path.join(root, 'vendor/next-native'));
    assert.equal(scanned.status, 'warn');
    assert.match(scanned.detail, /Tailwind scans the copy \(larger CSS\): src\/app\/globals\.css$/);
    assert.equal(scanned.fix, 'add after the @import lines of src/app/globals.css: @source not "../../vendor/next-native";');
    write(path.join(root, 'src/app/globals.css'), "@import 'tailwindcss' source('../..');\n@source not \"../../vendor/next-native\";\n");
    assert.equal(vendored(root, path.join(root, 'vendor/next-native')).status, 'ok');
    fixturePackage(path.join(root, 'node_modules/@next-native/core'), '0.0.9'); // yarn 1's copy from before a git pull
    const stale = vendored(root, path.join(root, 'node_modules/@next-native/core'));
    assert.equal(stale.status, 'fail');
    assert.match(stale.detail, /node_modules\/next-native is not the vendored copy \(2 changed/);
    assert.equal(stale.fix, 'yarn install --check-files');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
