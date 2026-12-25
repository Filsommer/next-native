// chatbot-template-compat: a host element a Server Component passes to a client component in a prop other than
// `children` arrives from native as `{"$nnEl": {tag, props}}` (NNIslandScreen json) and islands.js revives it as that
// element: Base UI's Button (shim) clones `render={<a href="/" />}` with its className and children, as on the web
// (MAIN: a native slot, so the `<a>` stayed empty beside the label). Text and nested elements in it render, a key stays.
// In JavaScriptCore with the real islands bundle.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/prop-host-element.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-phe-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const FILES: Record<string, string> = {
  'app/part.tsx': `"use client";
import { Button } from "@base-ui/react/button";
export default function Part({ render, label }: { render: React.ReactElement; label: string }) {
  return <Button className="pill" render={render} nativeButton={false}>{label}</Button>;
}
`,
  'app/show.tsx': `"use client";
export default function Show({ el }: { el: React.ReactNode }) {
  return <section>{el}</section>;
}
`,
  '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{'
    + '"[project]/app/part.tsx":{"id":"1"},"[project]/app/show.tsx":{"id":"2"}}};',
};

test('a host element in a prop is a real element in the island (Base UI render clones it)', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, 'prop-host-element.js');
  assert.ok(s.ok, s.output);
});
