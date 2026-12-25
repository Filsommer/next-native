// Barrel imports in dev islands (src/compiler/barrels.ts): named imports of a side-effect-free package's re-exporting
// index go to the defining modules, so unused parts (which may touch a DOM when evaluated) stay out of the bundle.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/barrels.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readBarrel } from '../barrels.ts';
import { buildIslands } from '../index.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-barrels-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.mkdirSync(path.join(dir, 'node_modules'));
  for (const e of fs.readdirSync(path.join(REPO, 'node_modules'))) fs.symlinkSync(path.join(REPO, 'node_modules', e), path.join(dir, 'node_modules', e));
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

const LIB = {
  'node_modules/hooks-lib/package.json': '{"name":"hooks-lib","module":"esm/index.js","sideEffects":false}',
  'node_modules/hooks-lib/esm/index.js': 'export { default as useA } from "./useA";\nexport { default as useDom } from "./useDom";\nexport * from "./more";\nexport { useC } from "other-lib";\n',
  'node_modules/hooks-lib/esm/useA.js': 'export default function useA() { return "A-VALUE"; }\n',
  'node_modules/hooks-lib/esm/useDom.js': 'const fonts = document.fonts; // evaluated at import\nexport default function useDom() { return fonts; }\n',
  'node_modules/hooks-lib/esm/more.js': 'export const useB = () => "B-VALUE";\n',
  // Parcel's import-then-export index (react-aria-components), CSS-only side effects
  'node_modules/other-lib/package.json': '{"name":"other-lib","module":"index.mjs","sideEffects":["*.css"]}',
  'node_modules/other-lib/index.mjs': 'import {useC as $a$useC} from "./c.mjs";\nimport {heavy as $a$heavy} from "./heavy.mjs";\nexport {$a$useC as useC, $a$heavy as heavy};\n',
  'node_modules/other-lib/c.mjs': 'export function useC() { return "C-VALUE"; }\n',
  'node_modules/other-lib/heavy.mjs': 'export const heavy = getComputedStyle(document.body) + "HEAVY-VALUE";\n',
};

test('readBarrel maps a re-exporting index (also export *) and refuses modules with code', () => {
  const dir = project(LIB);
  const barrel = readBarrel(path.join(dir, 'node_modules/hooks-lib/esm/index.js'))!;
  assert.deepEqual([...barrel.keys()].sort(), ['useA', 'useB', 'useC', 'useDom']);
  assert.deepEqual(readBarrel(path.join(dir, 'node_modules/other-lib/index.mjs'))!.get('useC'), ['./c.mjs', 'useC']);
  assert.equal(barrel.get('useB')![1], 'useB');
  assert.equal(readBarrel(path.join(dir, 'node_modules/hooks-lib/esm/useDom.js')), null);
});

test('dev islands import a barrel\'s parts directly: the unused DOM module is not bundled', async () => {
  const dir = project({
    ...LIB,
    'package.json': '{"name":"barrels-fixture","private":true}',
    'next.config.mjs': 'export default { turbopack: { root: import.meta.dirname } };',
    'app/widget.tsx': '"use client";\nimport { useA, useB, useC } from "hooks-lib";\nexport default function Widget() { return <p>{useA()}{useB()}{useC()}</p>; }\n',
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  // the dev engine (watch), which does not tree-shake
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true });
  await r.close?.();
  assert.ok(r.ok, r.error);
  const code = fs.readFileSync(outFile, 'utf8');
  assert.ok(code.includes('A-VALUE') && code.includes('B-VALUE') && code.includes('C-VALUE'));
  assert.ok(!code.includes('document.fonts'), 'useDom.js stays out');
  assert.ok(!code.includes('HEAVY-VALUE'), 'and through the other package\'s barrel, heavy.mjs');
});

test('an umbrella of namespaces (radix-ui: `import * as Slot from …; export { Slot }`) is narrowed: no web island', async () => {
  const dir = project({
    'package.json': '{"name":"umbrella-fixture","private":true}',
    'next.config.mjs': 'export default { turbopack: { root: import.meta.dirname } };',
    'node_modules/umbrella/package.json': '{"name":"umbrella","module":"index.mjs","sideEffects":false}',
    'node_modules/umbrella/index.mjs': 'import * as Slot from "slot-lib";\nimport * as Popper from "popper-lib";\nexport { Slot, Popper };\nexport * as Other from "slot-lib";\n',
    'node_modules/slot-lib/package.json': '{"name":"slot-lib","module":"index.mjs","sideEffects":false}',
    'node_modules/slot-lib/index.mjs': 'export function Root(p) { return p.children; }\n',
    'node_modules/popper-lib/package.json': '{"name":"popper-lib","module":"index.mjs","sideEffects":false}',
    'node_modules/popper-lib/index.mjs': 'export function Root(p) { return p.ref.current.ownerDocument; }\n',
    'app/button.tsx': '"use client";\nimport { Slot as SlotPrimitive, Other } from "umbrella";\nexport default function Button() { return <SlotPrimitive.Root><Other.Root><b>SLOT-OK</b></Other.Root></SlotPrimitive.Root>; }\n',
  });
  assert.deepEqual(readBarrel(path.join(dir, 'node_modules/umbrella/index.mjs'))!.get('Slot'), ['slot-lib', '*']);
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out', 'islands.js'), mode: 'release', loading: 'lazy' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.dom, [], 'the popper is never reached');
  assert.deepEqual(r.web, []);
  assert.ok(fs.readFileSync(path.join(dir, 'out', 'islands.js'), 'utf8').includes('SLOT-OK'));
});

test('release follows a named re-export through a side-effect-free star barrel', async () => {
  const dir = project({
    'package.json': '{"name":"star-fixture","private":true}',
    'next.config.mjs': 'export default { turbopack: { root: import.meta.dirname } };',
    'node_modules/diagram/package.json': '{"name":"diagram","module":"index.js","sideEffects":false}',
    'node_modules/diagram/index.js': 'export { DiagramError } from "diagram-base"; export default () => "DIAGRAM-OK";',
    'node_modules/diagram-base/package.json': '{"name":"diagram-base","module":"index.js","sideEffects":false}',
    'node_modules/diagram-base/index.js': 'export * from "./exports.js"; export default makeBase();',
    'node_modules/diagram-base/exports.js': 'export { DiagramError } from "./errors.js";',
    'node_modules/diagram-base/errors.js': 'export class DiagramError extends Error {}',
    'app/widget.tsx': '"use client"; import draw from "diagram"; export default function Widget() { return <p>{draw()}</p>; }',
  });
  const options = { projectDir: dir, outFile: path.join(dir, 'out', 'islands.js'), mode: 'release' as const };
  const result = await buildIslands(options);
  assert.ok(result.ok, result.error);
  fs.writeFileSync(path.join(dir, 'node_modules/diagram-base/errors.js'), 'export const other = 1;');
  const broken = await buildIslands(options);
  assert.equal(broken.ok, false);
  assert.match(broken.error!, /MISSING_EXPORT.*DiagramError/);
});
