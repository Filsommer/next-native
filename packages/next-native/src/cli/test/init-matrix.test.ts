// init-matrix: fresh create-next-app apps × Next versions × shapes × package managers ×
// Node, as a user installs next-native. What broke there, each pinned here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { link } from '../link.ts';
import { pkgDir } from '../project.ts';
import { recordedStarter } from './recorded-starter.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-init-matrix-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('init leaves an existing app alone even when its page is the exact create-next-app starter', async () => {
  const dir = path.join(tmp, 'existing');
  const app = recordedStarter(dir);
  const page = fs.readFileSync(path.join(app, 'page.tsx'));
  const files = fs.readdirSync(app);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { next: '16.5.3', '@next-native/core': `file:${pkgDir}` } }));
  fs.mkdirSync(path.join(dir, 'node_modules/@next-native'), { recursive: true });
  fs.symlinkSync(pkgDir, path.join(dir, 'node_modules/@next-native/core'), 'junction');
  await link(dir, { command: 'init', agents: false });
  assert.deepEqual(fs.readdirSync(app), files);
  assert.deepEqual(fs.readFileSync(path.join(app, 'page.tsx')), page);
});

test('a failed publish inside next build: one line, no stack (Next prints the error\'s stack below our fix line)', async () => {
  // MAIN: after an install on Node 22.9, `next build` printed the one-line fix, then Next's "Build error occurred"
  // with eight frames of next/dist internals
  const dir = path.join(tmp, 'publish');
  fs.mkdirSync(path.join(dir, '.next'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"app"}');
  const { withNextNative } = (await import('../../next.cjs')).default;
  const config = withNextNative({});
  await config.generateBuildId();
  // no build output: the publish CLI fails (as it does without rolldown's binding)
  const err = await config.compiler.runAfterProductionCompile({ projectDir: dir, distDir: '.next' }).then(() => null, (e: Error) => e);
  assert.ok(err, 'the publish failed');
  assert.match(err.message, /^next-native publish failed \(exit 1\)/);
  assert.doesNotMatch(err.stack ?? '', /\n\s+at /, 'no frames');
});

test('doctor: a Yarn Plug\'n\'Play install (berry\'s default) is ✗ with nodeLinker: node-modules (Turbopack cannot resolve next)', async () => {
  // MAIN: init and doctor all green on a fresh yarn 4 app, then next build / build ios stopped with
  // "Could not find the Next.js package (next/package.json)"
  const { yarnPnpProblem } = await import('../commands/doctor.ts');
  const app = path.join(tmp, 'pnp');
  fs.mkdirSync(path.join(app, 'app'), { recursive: true });
  fs.writeFileSync(path.join(app, 'package.json'), '{"name":"app","packageManager":"yarn@4.19.0","dependencies":{"next":"16.5.0"}}');
  fs.writeFileSync(path.join(app, 'yarn.lock'), '');
  assert.equal(yarnPnpProblem(app), null, 'node_modules linker: nothing');
  fs.writeFileSync(path.join(app, '.pnp.cjs'), '');
  const problem = yarnPnpProblem(app);
  assert.match(problem ?? '', /Plug'n'Play/);
  assert.match(problem ?? '', /nodeLinker: node-modules/);
  // a workspace: the root's .pnp.cjs
  const root = path.join(tmp, 'pnp-ws');
  const web = path.join(root, 'apps/web');
  fs.mkdirSync(path.join(web, 'app'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"root","private":true,"workspaces":["apps/*"]}');
  fs.writeFileSync(path.join(root, 'yarn.lock'), '');
  fs.writeFileSync(path.join(root, '.pnp.cjs'), '');
  fs.writeFileSync(path.join(web, 'package.json'), '{"name":"web","dependencies":{"next":"16.5.0"}}');
  assert.match(yarnPnpProblem(web) ?? '', /nodeLinker: node-modules/);
});
