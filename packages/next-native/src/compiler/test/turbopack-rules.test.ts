// next.config turbopack.rules in the islands bundle (src/compiler/turbopack-rules.ts): globs, conditions, loaders.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/turbopack-rules.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { globRegExp, matchingRules } from '../turbopack-rules.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-rules-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('globs: file names unless the glob has a slash', () => {
  assert.ok(globRegExp('*.svg').test('icon.svg') && !globRegExp('*.svg').test('a/icon.svg'));
  assert.ok(globRegExp('*.{svg,png}').test('a.png') && !globRegExp('*.{svg,png}').test('a.gif'));
  assert.ok(globRegExp('src/**/*.svg').test('src/a/b/c.svg') && globRegExp('src/**/*.svg').test('src/c.svg'));
  const rules = { '*.svg': { loaders: ['svgr'], as: '*.js' }, 'assets/*.md': ['md'], '*': { condition: { not: 'foreign' }, loaders: ['all'] } };
  const names = (rel: string) => matchingRules(rules, rel, '', () => '', 'dev').flatMap((r) => r.loaders);
  assert.deepEqual(names('src/x/icon.svg'), ['svgr', 'all']);
  assert.deepEqual(names('assets/a.md'), ['md', 'all']);
  assert.deepEqual(names('node_modules/pkg/icon.svg'), ['svgr'], 'foreign code is node_modules');
});

test('conditions: all, any, not, path, content, query and the built-ins', () => {
  const rules = {
    '*.svg': [
      { condition: 'browser', loaders: ['client'] },
      { condition: { not: 'browser' }, loaders: ['server'] },
      { condition: { all: ['development', { path: /^icons\// }] }, loaders: ['dev-icons'] },
      { condition: { any: [{ query: /[?&]raw/ }, { content: /<svg\W/ }] }, loaders: ['svg-or-raw'] },
    ],
  };
  const names = (rel: string, query: string, content: string, mode: 'dev' | 'release') =>
    matchingRules(rules, rel, query, () => content, mode).flatMap((r) => r.loaders);
  assert.deepEqual(names('icons/a.svg', '', '<svg viewBox="0 0 1 1"/>', 'dev'), ['client', 'dev-icons', 'svg-or-raw']);
  assert.deepEqual(names('icons/a.svg', '', 'nothing', 'release'), ['client']);
  assert.deepEqual(names('b.svg', '?raw', 'nothing', 'release'), ['client', 'svg-or-raw']);
});

test('an islands build runs the rule\'s webpack loaders (async, options, raw) and takes the output as JS', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const files: Record<string, string> = {
    'package.json': '{"name":"rules-fixture","private":true}',
    'next.config.mjs': `export default { turbopack: { root: import.meta.dirname, rules: {
      '*.svg': { loaders: [{ loader: './loaders/svg.cjs', options: { name: 'Glyph' } }, './loaders/bytes.cjs'], as: '*.js' } } } };`,
    // async loader with options: SVG markup → a component module
    'loaders/svg.cjs': `module.exports = function (source) { const done = this.async(); const { name } = this.getOptions();
      setTimeout(() => done(null, 'export default function ' + name + '() { return ' + JSON.stringify(source.trim()) + '; }\\nexport const file = ' +
        JSON.stringify(require('path').basename(this.resourcePath)) + ';'), 1); };`,
    // raw loader (runs first): gets a Buffer
    'loaders/bytes.cjs': `module.exports = function (buf) { if (!Buffer.isBuffer(buf)) throw new Error('not raw'); return buf.toString().toUpperCase(); };
      module.exports.raw = true;`,
    'app/icon.svg': '<svg viewBox="0 0 1 1"></svg>\n',
    'app/badge.tsx': `"use client";\nimport Glyph, { file } from "./icon.svg";\nexport default function Badge() { return <span title={file}>{Glyph()}</span>; }\n`,
    'app/page.tsx': 'import Badge from "./badge";\nexport default function Page() { return <Badge />; }\n',
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release', loading: 'lazy' });
  assert.ok(r.ok, r.error);
  const code = fs.readFileSync(outFile, 'utf8');
  assert.match(code, /<SVG VIEWBOX=\\?"0 0 1 1\\?"><\/SVG>/, 'both loaders ran, last first');
  assert.ok(code.includes('icon.svg'), 'the loader context has resourcePath');
});

for (const ext of ['tsx', 'js']) test(`a loader resolves dependencies and preserves JSX in .${ext} without an output override`, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'app/tokens'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"rules-resolve","private":true}');
  fs.writeFileSync(path.join(dir, 'next.config.mjs'), `export default { turbopack: { root: import.meta.dirname,
    rules: { './app/card.${ext}': { loaders: ['./colors.cjs'] } } } };`);
  fs.writeFileSync(path.join(dir, 'colors.cjs'), `module.exports = async function (src) {
    const resolve = this.getResolve({ dependencyType: 'esm' });
    const from = require('path').join(this.context, 'tokens');
    const file = await resolve(from, './ink');
    const again = await new Promise((ok, fail) => resolve(from, './ink', (err, id) => err ? fail(err) : ok(id)));
    if (again !== file) throw Error('different paths');
    await require('node:assert/strict').rejects(resolve(from, './missing'));
    return src.replace('PLACEHOLDER', this.fs.readFileSync(file, 'utf8'));
  };`);
  fs.writeFileSync(path.join(dir, 'app/tokens/ink.ts'), 'card-ink-resolved');
  fs.writeFileSync(path.join(dir, `app/card.${ext}`), `"use client";
    export default function Card() { const label${ext === 'tsx' ? ': string' : ''} = 'PLACEHOLDER'; return <h1>{label}</h1>; }`);
  fs.writeFileSync(path.join(dir, 'app/page.tsx'), 'import Card from "./card"; export default function Page() { return <Card />; }');
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release', loading: 'lazy' });
  assert.ok(r.ok, r.error);
  assert.match(fs.readFileSync(outFile, 'utf8'), /card-ink-resolved/);
});
