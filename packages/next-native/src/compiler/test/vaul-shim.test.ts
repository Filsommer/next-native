// The vaul shim (src/runtime/shims/vaul.js; popular-libs-shim-audit row 7): an app's `vaul` import resolves to it in the
// islands bundle (no web island, the real vaul not bundled), and it behaves in JavaScriptCore (test/jsc/vaul.js) as
// shadcn's Drawer expects: a kind="drawer" nn-overlay with its snap points, vaul's events in vaul's order.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/vaul-shim.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { bundleText, runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-vaul-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const LAB = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'jsc/vaul-lab.tsx.fixture'), 'utf8');

test('a client component on vaul: the shim in JavaScriptCore, no web island', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/lab.tsx'), LAB);
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"vaul-lab","private":true}');
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'no web island');
  const code = bundleText(outFile);
  assert.ok(code.includes('data-vaul-drawer') && !code.includes('__insertCSS'), 'the shim, not vaul');
  const s = runScenario(outFile, 'vaul.js');
  assert.ok(s.ok, s.output);
  console.log(`vaul lab: ${r.bytes} B dev bundle; ${s.output.split('\n').find((l) => l.startsWith('RESULT '))?.slice(0, 160)}`);
});
