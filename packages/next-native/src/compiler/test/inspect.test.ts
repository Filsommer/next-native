// Dev inspector (SPEC §13), client side: a dev islands bundle records every JSX call's source location, and
// __nnInspectNode(viewId) gives an island element's JSX and its owner components (runtime/dev/inspect.js), with and
// without the React Compiler (which keeps lines in dev: react-compiler.ts `retainLines`). Release bundles have none.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/inspect.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-inspect-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const CARD = `"use client";
import { useState } from "react";

function Label({ n }: { n: number }) {
  return <span className="text-sm">Count: {n}</span>;
}

export default function Card() {
  const [n, setN] = useState(0);
  return (
    <div className="card">
      <button className="btn" onClick={() => setN(n + 1)}>
        <Label n={n} />
      </button>
    </div>
  );
}
`;

// one-shot dev builds and the dev engine's watch builds (what `next-native dev` runs) generate different code
for (const [compiler, watch] of [[false, false], [true, false], [false, true], [true, true]]) test(`island elements know their JSX and owners${compiler ? ' (React Compiler)' : ''}${watch ? ' (watch build)' : ''}`, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ reactCompiler: compiler }));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/card.tsx'), CARD);
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch });
  await r.close?.();
  assert.ok(r.ok, r.error);
  assert.equal(r.reactCompiler?.functions ?? 0, compiler ? 2 : 0);
  const s = runScenario(outFile, 'inspect.js');
  assert.ok(s.ok, s.output);

  const release = path.join(dir, 'release.js');
  assert.ok((await buildIslands({ projectDir: dir, outFile: release, mode: 'release', loading: 'lazy' })).ok);
  assert.doesNotMatch(fs.readFileSync(release, 'utf8'), /__nnInspectNode|recordSource/, 'release bundles have no inspector');
});

// Dev highlight (SPEC §4.5): __nnHighlightShims() names the elements a Base UI shim drew; the app's own JSX (a
// `render` element included) is the app's. Release bundles register nothing.
const SHIMMED = `"use client";
import { Dialog } from "@base-ui/react/dialog";
import { Switch } from "@base-ui/react/switch";

export default function Panel() {
  return (
    <div className="mine">
      <Dialog.Root>
        <Dialog.Trigger className="trigger">Open</Dialog.Trigger>
        <Dialog.Close render={<a className="own" />}>Close</Dialog.Close>
      </Dialog.Root>
      <Switch.Root className="switch"><Switch.Thumb className="thumb" /></Switch.Root>
      <span className="label">Hi</span>
    </div>
  );
}
`;

test('dev highlight: elements drawn by Base UI shims', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/card.tsx'), SHIMMED);
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  await r.close?.();
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, 'highlight.js');
  assert.ok(s.ok, s.output);
  const release = path.join(dir, 'release.js');
  assert.ok((await buildIslands({ projectDir: dir, outFile: release, mode: 'release', loading: 'lazy' })).ok);
  assert.doesNotMatch(fs.readFileSync(release, 'utf8'), /__nnHighlightShims|registerShim/, 'release bundles have no highlight');
});
