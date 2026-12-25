// next.config `output: 'export'` in the manifest (next-config.ts staticExport): the runtimes then fetch a page's
// payload as Next's client does in an export, `<path>.txt` (fidelity R5 #45, base-ui-docs G3; corpus-navigation).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { staticExport } from '../next-config.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

function project(config: string): string {
  // inside the package: `next` resolves from the workspace's node_modules
  const dir = fs.mkdtempSync(path.join(here, '.tmp-export-'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"export-test","private":true}');
  fs.writeFileSync(path.join(dir, 'next.config.mjs'), config);
  return dir;
}

test('staticExport: output export (trailingSlash), none otherwise, none in dev', async (t) => {
  const plain = project("export default { output: 'export' };");
  const slash = project("export default { output: 'export', trailingSlash: true };");
  const server = project('export default {};');
  t.after(() => { for (const d of [plain, slash, server]) fs.rmSync(d, { recursive: true, force: true }); });
  assert.deepEqual(await staticExport(plain, 'release'), { trailingSlash: false });
  assert.deepEqual(await staticExport(slash, 'release'), { trailingSlash: true });
  assert.equal(await staticExport(server, 'release'), null);
  assert.equal(await staticExport(plain, 'dev'), null);
});

test('staticExport: the config as `next build` evaluates it (NODE_ENV=production, the build phase)', async (t) => {
  const saved = process.env.NODE_ENV;
  delete (process.env as Record<string, string | undefined>).NODE_ENV;
  // base-ui-docs: `...(process.env.NODE_ENV === 'production' && { distDir: 'export', output: 'export' })`
  const spread = project("export default { ...(process.env.NODE_ENV === 'production' && { output: 'export', trailingSlash: true }) };");
  const phase = project("export default (phase) => (phase === 'phase-production-build' ? { output: 'export' } : {});");
  const cjs = project('');
  fs.rmSync(path.join(cjs, 'next.config.mjs'));
  fs.writeFileSync(path.join(cjs, 'next.config.js'), "module.exports = { output: process.env.NODE_ENV === 'production' ? 'export' : undefined };");
  t.after(() => {
    for (const d of [spread, phase, cjs]) fs.rmSync(d, { recursive: true, force: true });
    const env = process.env as Record<string, string | undefined>;
    if (saved === undefined) delete env.NODE_ENV; else env.NODE_ENV = saved;
  });
  assert.deepEqual(await staticExport(spread, 'release'), { trailingSlash: true });
  assert.deepEqual(await staticExport(phase, 'release'), { trailingSlash: false });
  assert.deepEqual(await staticExport(cjs, 'release'), { trailingSlash: false });
  assert.equal(process.env.NODE_ENV, undefined, "the CLI's environment is put back");
  assert.equal(await staticExport(spread, 'dev'), null);
});
