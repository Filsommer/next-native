// The app's Babel config in the islands bundle (src/compiler/app-babel.ts): its plugins run on the app's modules, as
// Turbopack runs them for the web build (StyleX's Next.js setup needs that: stylex-lab).
// Run: node --experimental-strip-types --no-warnings src/compiler/test/app-babel.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { appBabelSkipped } from '../app-babel.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-babel-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

// a plugin that must run or the island throws (`shout` is defined nowhere), with an option the config computes
// from NODE_ENV as StyleX's documented config does (`dev: process.env.NODE_ENV !== 'production'`)
const SHOUT = `module.exports = function ({ types: t }) { return { visitor: { CallExpression(p, state) {
  if (p.node.callee.name === 'shout' && t.isStringLiteral(p.node.arguments[0]))
    p.replaceWith(t.stringLiteral(p.node.arguments[0].value.toUpperCase() + state.opts.suffix)); } } }; };`;
const files = (config: string) => ({
  'package.json': '{"name":"babel-fixture","private":true}',
  'next.config.mjs': 'export default { turbopack: { root: import.meta.dirname } };',
  'babel/shout.cjs': SHOUT,
  'babel.config.js': config,
  'app/hello.tsx': `"use client";\ndeclare function shout(s: string): string;\nexport default function Hello({ n }: { n: number }) { return <b title={shout("hi")}>{n}</b>; }\n`,
  'app/page.tsx': 'import Hello from "./hello";\nexport default function Page() { return <Hello n={1} />; }\n',
});

test('the config\'s plugins run on the app\'s client modules (release: NODE_ENV production); next/babel is not run', async () => {
  const dir = project(files(`module.exports = { presets: ['next/babel'], plugins: [['./babel/shout.cjs', { suffix: process.env.NODE_ENV === 'production' ? '!' : '?' }]] };`));
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release', loading: 'lazy' });
  assert.ok(r.ok, r.error);
  const code = fs.readFileSync(outFile, 'utf8');
  assert.ok(code.includes('"HI!"') || code.includes('`HI!`'), 'the plugin ran, with the release option');
  assert.ok(!code.includes('shout('), 'no uncompiled call is left');
  assert.deepEqual(await appBabelSkipped(dir, 'release'), []);
});

test('a preset other than next/babel is reported, not run; no config file: nothing changes', async () => {
  const dir = project(files(`module.exports = { presets: ['next/babel', './babel/preset.cjs'], plugins: ['./babel/shout.cjs'] };`));
  fs.writeFileSync(path.join(dir, 'babel/preset.cjs'), 'module.exports = () => ({ plugins: [] });');
  assert.deepEqual(await appBabelSkipped(dir, 'dev'), ['./babel/preset.cjs']);
  const plain = project({ ...files(''), 'app/hello.tsx': '"use client";\nexport default function Hello() { return <b>hi</b>; }\n' });
  fs.rmSync(path.join(plain, 'babel.config.js'));
  const r = await buildIslands({ projectDir: plain, outFile: path.join(plain, 'out', 'islands.js'), mode: 'release', loading: 'lazy' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(await appBabelSkipped(plain, 'release'), []);
});
