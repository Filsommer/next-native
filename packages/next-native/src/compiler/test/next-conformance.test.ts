// next-conformance: a "use client" page.tsx reads its `params` / `searchParams`
// props with use(), as Next's ClientPageRoot gives them (Next's own client-params-shallow-routing fixture rendered a
// blank page on both platforms). In JavaScriptCore with the real islands bundle.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-nc-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('a client page gets params / searchParams as promises use() reads; a client layout gets params', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const files: Record<string, string> = {
    'app/page.tsx': `"use client";
import { use } from "react";
export default function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ q?: string; status?: string }> }) {
  const { id } = use(params);
  const { q, status } = use(searchParams);
  return <p>{"id=" + id + " q=" + q + " status=" + status}</p>;
}
export function Layout({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: unknown }) {
  return <p>{"layout id=" + use(params).id + " searchParams=" + typeof searchParams}</p>;
}
`,
    '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"[project]/app/page.tsx":{"id":"1"}}};',
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, 'client-page-params.js');
  assert.ok(s.ok, s.output);
});

// JSX in .js files (Next compiles them with SWC): Next's own navigation, hooks, dynamic, csp-nonce-segment-scripts and
// global-error/layout-error fixtures failed `next build` (withNextNative's islands build: "Unexpected JSX expression").
test('client components in .js files with JSX build (islands), and the DOM scan reads them', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'jsx-js-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const files: Record<string, string> = {
    'app/error.js': `"use client";\nexport default function Error({ reset }) {\n  return <button id="reset" onClick={() => reset()}>My Error</button>;\n}\n`,
    'app/chart.js': `"use client";\nexport default function Chart() {\n  return <canvas width={10} height={10} ref={(c) => c && document.createElement("div")} />;\n}\n`,
    '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"[project]/app/error.js":{"id":"1"},"[project]/app/chart.js":{"id":"2"}}};',
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'islands.js'), mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/chart.js'], 'the DOM use in a .js module is found (a web island)');
});

// next-errors-redirects: an island's notFound() / forbidden() / unauthorized() carry Next's digest to native, which shows
// the nearest segment's fallback (the shim threw them without one: Next's global-not-found fixture stayed empty).
test("an island's notFound() / forbidden() / unauthorized() reach native with Next's digest", async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'http-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const files: Record<string, string> = {
    'app/page.tsx': `"use client";
import { notFound, forbidden, unauthorized } from "next/navigation";
export function NotFound(): never { notFound(); }
export function Forbidden(): never { forbidden(); }
export function Unauthorized(): never { unauthorized(); }
export function Plain(): never { throw new Error("plain"); }
`,
    '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"[project]/app/page.tsx":{"id":"1"}}};',
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, 'http-fallbacks.js');
  assert.ok(s.ok, s.output);
});

// next-conformance-3: an island's error without an error.tsx above it shows global-error.js (Next's root boundary; the
// screen stayed blank: Next's global-error fixtures), else Next's default page; native's own gaps keep the island empty.
// exact-rules: a gap by its source (dom-errors.js isDomGap), not by DOM words in the message (fails on MAIN).
test("an island's uncaught error asks for global-error.js with the thrown value; Next's default page renders", async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'global-error-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const files: Record<string, string> = {
    'app/page.tsx': `"use client";
export function Plain(): never { throw new Error("plain"); }
export function ThrowNull(): never { throw null; }
export function Dom(): unknown { return new Function("return document.body")(); } // (the engine's ReferenceError: no \`document\` natively; out of the DOM scan's sight)
// exact-rules: an app's own errors mentioning DOM words are app errors (global-error.js, as on the web)
export function AppDocument(): never { throw new Error("document is not ready (ResizeObserver, getBoundingClientRect)"); }
export function AppReference(): never { throw new ReferenceError("Can't find variable: ResizeObserver"); } // (one islands have)
export function GlobalError({ error }: { error: unknown }) { return <p>{"Global error: " + String(error)}</p>; }
`,
    '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"[project]/app/page.tsx":{"id":"1"}}};',
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, 'global-error.js');
  assert.ok(s.ok, s.output);
});

// android-streamed-navigations (next-conformance-3 #6, shallow-routing): the app's own replaceState / pushState updates
// next/navigation's search params as a transition: a reader that suspends on them keeps its content (fails on MAIN).
test('a component suspending on the search params of replaceState keeps its content (a transition)', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'suspends-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const files: Record<string, string> = {
    'app/page.tsx': `"use client";
import { useSearchParams } from "next/navigation";
import { Suspense, use } from "react";
const pending = new Map<string, Promise<string>>();
function load(q: string) {
  let p = pending.get(q);
  if (!p) { p = new Promise((resolve) => { (globalThis as any).__resolve = resolve; }); pending.set(q, p); }
  return p;
}
function Content() {
  const q = useSearchParams().get("q");
  const loaded = q === null ? "(none)" : use(load(q));
  return <div><p>{"loaded " + loaded}</p><input id="input" /></div>;
}
export default function Page() {
  return <Suspense fallback={<p>Loading...</p>}><Content /></Suspense>;
}
`,
    '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"[project]/app/page.tsx":{"id":"1"}}};',
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, 'suspends-on-search-params.js');
  assert.ok(s.ok, s.output);
});
