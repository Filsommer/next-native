// corpus-gaps-7: `clipboard-copy` resolves to the runtime's pasteboard shim, so a
// module that imports it for a copy button is no web island (base-ui-docs' CodeBlock: as a web island it dropped the
// native Tabs.List its InstallationBlock passed in, the package-manager tabs).
// Run: node --experimental-strip-types --no-warnings src/compiler/test/corpus-gaps-7.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { bundleText } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-cg7-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('clipboard-copy is the pasteboard shim: a copy button importing it is no web island', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  for (const e of fs.readdirSync(path.join(REPO, 'node_modules'))) if (e !== 'clipboard-copy' && e !== '.bin') fs.symlinkSync(path.join(REPO, 'node_modules', e), path.join(dir, 'node_modules', e));
  const files: Record<string, string> = {
    'package.json': '{"name":"copy-lab","private":true}',
    // the package's shape (clipboard-copy 4): navigator.clipboard, else a selected <span> and execCommand("copy")
    'node_modules/clipboard-copy/package.json': '{"name":"clipboard-copy","version":"4.0.1","main":"index.js"}',
    'node_modules/clipboard-copy/index.js': 'module.exports = async function (text) {\n  try { return await navigator.clipboard.writeText(text); } catch {}\n' +
      '  const span = document.createElement("span"); span.textContent = text; document.body.appendChild(span);\n' +
      '  window.getSelection().selectAllChildren(span); window.document.execCommand("copy"); "REAL_CLIPBOARD_COPY";\n};\n',
    'app/copy.tsx': '"use client";\nimport copy from "clipboard-copy";\nexport default function Copy() { return <button onClick={() => copy("npm i")}>Copy</button>; }\n',
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), [], 'no web island: ' + JSON.stringify(r.web.map((m) => m.why)));
  const code = bundleText(outFile);
  assert.ok(!code.includes('REAL_CLIPBOARD_COPY'), 'the shim, not the package');
  assert.ok(code.includes('clipboard.writeText'), 'the pasteboard');
});

test('a layout effect guarded by `typeof document` (Base UI\'s useIsoLayoutEffect) stays a layout effect natively', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const files: Record<string, string> = {
    'package.json': '{"name":"iso-lab","private":true}',
    'app/iso.ts': '"use client";\nimport * as React from "react";\nconst noop = () => "NOOP_EFFECT";\n' +
      'export const useIsoLayoutEffect = typeof document !== \'undefined\' ? React.useLayoutEffect : noop;\n' +
      'export const useMinified = "undefined"!=typeof document?React.useLayoutEffect:()=>"NOOP_MINIFIED";\n',
    'app/tabs.tsx': '"use client";\nimport { useState } from "react";\nimport { useIsoLayoutEffect, useMinified } from "./iso";\n' +
      'export default function T({ preferred }: { preferred: string }) {\n  const [v, setV] = useState("pnpm");\n' +
      '  useIsoLayoutEffect(() => { setV(preferred); }, [preferred]);\n  useMinified(() => {}, []);\n  return <div>{v}</div>;\n}\n',
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const code = bundleText(outFile);
  assert.ok(!code.includes('NOOP_EFFECT') && !code.includes('NOOP_MINIFIED'), 'the no-op branches are gone');
  assert.ok(code.includes('useLayoutEffect'), 'React\'s layout effect is used');
  // a guard around DOM code still folds away
  assert.equal(r.web.length, 0);
});
