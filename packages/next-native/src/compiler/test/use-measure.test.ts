// react-use-measure: the import resolves to the runtime's shim over native
// layout, so a component measuring itself is no web island, and the shim's bounds follow native as the library's do in
// Chrome (test/jsc/use-measure.js: JavaScriptCore; Android runs the same shim on Hermes).
// Run: node --experimental-strip-types --no-warnings src/compiler/test/use-measure.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { bundleText, runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-use-measure-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** The packages' shape: react-use-measure 2.1.7's ancestor walk, @juggle/resize-observer 3.4's scheduler. */
const PACKAGES = {
  'node_modules/react-use-measure/package.json': '{"name":"react-use-measure","version":"2.1.7","type":"module","main":"./dist/index.cjs","module":"./dist/index.js","exports":{"require":"./dist/index.cjs","import":"./dist/index.js"}}',
  'node_modules/react-use-measure/dist/index.js': 'const walk = (n) => (!n || n === document.body ? [] : [n, ...walk(n.parentElement)]);\nexport default function useMeasure() { return [(n) => { walk(n); "REAL_USE_MEASURE"; }, {}, () => {}]; }\n',
  'node_modules/react-use-measure/dist/index.cjs': 'module.exports = function useMeasure() { return [(n) => { document.body.contains(n); "REAL_USE_MEASURE"; }, {}, () => {}]; };\n',
  'node_modules/@juggle/resize-observer/package.json': '{"name":"@juggle/resize-observer","version":"3.4.0","main":"lib/ro.js"}',
  'node_modules/@juggle/resize-observer/lib/ro.js': 'export class ResizeObserver { observe() { new MutationObserver(() => {}).observe(document.body, {}); document.createTextNode("REAL_JUGGLE"); } disconnect() {} }\n',
  // a library that measures for its users (CommonJS, esbuild's output): `require` gets the hook itself
  'node_modules/uses-measure/package.json': '{"name":"uses-measure","version":"1.0.0","main":"index.js"}',
  'node_modules/uses-measure/index.js': 'const useMeasure = require("react-use-measure");\nexports.useHeight = () => { const [ref, b] = useMeasure(); return [ref, b.height]; };\n',
};
function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  for (const e of fs.readdirSync(path.join(REPO, 'node_modules'))) if (!/^(react-use-measure|@juggle|uses-measure|\.bin)$/.test(e)) fs.symlinkSync(path.join(REPO, 'node_modules', e), path.join(dir, 'node_modules', e));
  for (const [file, src] of Object.entries({ 'package.json': '{"name":"measure-lab","private":true}', ...PACKAGES, ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}
const lab = fs.readFileSync(fileURLToPath(new URL('./jsc/use-measure-lab.tsx.fixture', import.meta.url)), 'utf8');

test('a component measuring itself is no web island, whoever imports react-use-measure (both platforms, release)', async () => {
  const dir = project({
    'app/lab.tsx': lab,
    'app/lib.tsx': '"use client";\nimport { useHeight } from "uses-measure";\nexport default function L() { const [ref, h] = useHeight(); return <div ref={ref}>{h}</div>; }\n',
  });
  for (const platform of ['ios', 'android'] as const) {
    const outFile = path.join(dir, platform, 'islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode: 'release', platform });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web.map((m) => m.key), [], 'no web island: ' + JSON.stringify(r.web.map((m) => m.why)));
    assert.ok(!/REAL_USE_MEASURE|REAL_JUGGLE/.test(bundleText(outFile)), 'the shims, not the packages');
  }
});

for (const strict of [false, true]) test(`useMeasure over native layout in JavaScriptCore (dev, ${strict ? 'StrictMode' : 'reactStrictMode: false'})`, async () => {
  const dir = project(strict ? { 'app/lab-inner.tsx': lab, 'next.config.js': 'module.exports = {};\n',
    'app/lab.tsx': '"use client";\nimport { StrictMode } from "react";\nimport Lab from "./lab-inner";\nexport default function S() { return <StrictMode><Lab /></StrictMode>; }\n' }
    : { 'app/lab.tsx': lab, 'next.config.js': 'module.exports = { reactStrictMode: false };\n' });
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'no web island');
  const s = runScenario(outFile, 'use-measure.js');
  assert.ok(s.ok, s.output);
});
