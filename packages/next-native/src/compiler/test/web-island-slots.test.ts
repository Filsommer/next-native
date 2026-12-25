// next-conformance-5 (c): useSelectedLayoutSegment(s) with a parallel slot's name in a WEB island. A native island's
// hook asks native for the slot's segments (shims/next-navigation.js, slotSegments op); a web island's proxy
// (runtime/web-proxy.js) sent `children` only, so the web side (webview/next-navigation.js) answered [] / null for every
// other slot. The islands build now defines the app's slot names (routing.ts slotNames → __NN_SLOT_NAMES__) and the
// proxy sends each slot's answer (`$nnRoute.slots`), `children` with a native island's in-slot rule.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { slotNames } from '../routing.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-webslots-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const FILES = {
  // Use a non-style element to exercise the web proxy even with native runtime stylesheets.
  'app/tabs.tsx': '"use client";\nimport { useSelectedLayoutSegment } from "next/navigation";\n'
    + 'export default function Tabs() { const s = useSelectedLayoutSegment("modal"); if (!s) document.createElement("section").appendChild(document.createTextNode("")); return <p>{s}</p>; }\n',
  'app/layout.tsx': 'export default function L({ children, modal }) { return <html><body>{children}{modal}</body></html>; }\n',
  'app/@modal/default.tsx': 'export default function D() { return null; }\n',
  'app/@modal/(.)photos/[id]/page.tsx': 'export default function P() { return null; }\n',
  'app/dash/@team/page.tsx': 'export default function T() { return null; }\n',
  'app/_private/@hidden/page.tsx': 'export default function H() { return null; }\n',
  '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{'
    + '"[project]/app/tabs.tsx":{"id":"1"}}};',
};

test('a web island\'s slot hooks get the slot\'s segments, as a native island\'s', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  assert.deepEqual(slotNames(dir), ['modal', 'team'], 'the app\'s slots (private folders skipped)');
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/tabs.tsx']);
  const s = runScenario(outFile, 'web-island-slots.js');
  assert.ok(s.ok, s.output);
});
