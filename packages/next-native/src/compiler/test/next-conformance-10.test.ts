// next-conformance-10: Next's e2e specs call window.next.router (Next's client
// global, set by app-bootstrap.js and app-router-instance.js); natively window.next was undefined. JavaScriptCore with
// the real islands bundle; fails on MAIN.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-nc10-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('window.next: {version, appDir, router} in an app that never imports next/navigation; its router is the native one', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'window-next-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const files: Record<string, string> = {
    'app/page.tsx': '"use client";\nexport default function Page() { return <p>no navigation import</p>; }\n',
    '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n' +
      'globalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"[project]/app/page.tsx":{"id":"1"}}};',
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const version = JSON.parse(fs.readFileSync(path.join(REPO, 'node_modules/next/package.json'), 'utf8')).version;
  const flagFile = path.join(dir, 'flag.js');
  fs.writeFileSync(flagFile, `globalThis.__nextVersion = ${JSON.stringify(version)};`);
  const s = runScenario(outFile, flagFile, 'window-next.js');
  assert.ok(s.ok, s.output);
});

// actions-discarded-navigation-revert (#86151): an action a navigation discarded whose answer revalidated is refreshed
// once Next's action queue is idle; natively nothing refreshed (iOS kept the page from before the action)
test('a discarded action that revalidated: one refresh once the action queue is idle (after the action queued behind it)', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'discarded-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const files: Record<string, string> = {
    'app/actions.ts': '"use server";\nexport async function a() { return "a"; }\nexport async function b() { return "b"; }\n',
    'app/page.tsx': '"use client";\nimport { a, b } from "./actions";\n(globalThis as any).__actions = { a, b };\nexport default function Page() { return <p>actions</p>; }\n',
    '.next/server/server-reference-manifest.json': JSON.stringify({ node: {
      ['40' + 'a'.repeat(40)]: { workers: {}, filename: 'app/actions.ts', exportedName: 'a' },
      ['40' + 'b'.repeat(40)]: { workers: {}, filename: 'app/actions.ts', exportedName: 'b' } }, edge: {} }),
    '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n' +
      'globalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"[project]/app/page.tsx":{"id":"1"}}};',
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, 'discarded-revalidation.js');
  assert.ok(s.ok, s.output);
});

// segment-cache/basic "can handle circular references in client component props": native converted a self-referencing
// prop forever (both apps crashed); its back-reference revives as the same object; app-router-conformance-21 fix: an
// array that holds itself ({"$nnId", "$nnArr"}) is one array, a mutual cycle's second prop closes on itself
test('a self-referencing client prop ({"$nnId"} around {"$nnCycle"}) revives as one object', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'cycle-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const files: Record<string, string> = {
    'app/page.tsx': '"use client";\nexport default function Page({ testProp, ...rest }: any) { (globalThis as any).__cycleProp = testProp; (globalThis as any).__cycleRest = rest; ' +
      'return <p>{testProp.self === testProp ? "cycle " + testProp.n : "broken"}</p>; }\n',
    '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n' +
      'globalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"[project]/app/page.tsx":{"id":"1"}}};',
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, 'cycle-props.js');
  assert.ok(s.ok, s.output);
});
