// js-runtime-fixes: the islands runtime's tables and the JS heap must not grow with
// navigations. JavaScriptCore with the real islands bundle (dev: its tables' sizes, `__nnSizes`): screens pushed and
// popped as native does (NNIslandsRuntime: __nnSetRoute, __nnMountIsland, the "route" event, an in-screen navigation
// that parks the page, __nnUnmountIsland, __nnUnmountScreen at the next push), with islands that use what kept memory:
// a self-referencing prop, a pending promise prop, a portal into their own element, React DOM's <html> / <body>,
// observers never disconnected, listeners with a long-lived AbortSignal (removed, or going with their element); screens
// without islands too.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-leaks-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const FILES: Record<string, string> = {
  'app/home.tsx': `"use client";
import { useState } from "react";
export default function Home() {
  const [n, set] = useState(0);
  return <button onClick={() => set(n + 1)}>{"home " + n}</button>;
}
`,
  'app/root-layout.tsx': `"use client";
export default function RootLayout() {
  return <html lang="en" className="themed"><body className="page"><p>root layout</p></body></html>;
}
`,
  'app/item/page.tsx': `"use client";
import { Suspense, use, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
const app = new AbortController(); // the app's lifetime (module scope): never aborted
(globalThis as any).__appSignal = app.signal;
function Later({ p }: { p: Promise<string> }) { return <i>{use(p)}</i>; }
export default function Item({ n, data, later }: { n: number; data: any; later: Promise<string> }) {
  const box = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const el = box.current!;
    const onClick = () => {};
    const onResize = () => {};
    el.addEventListener("click", onClick, { signal: app.signal });
    window.addEventListener("resize", onResize, { signal: app.signal });
    el.addEventListener("nn-kept", onClick, { signal: app.signal }); // never removed: goes with the element
    new ResizeObserver(() => {}).observe(el); // never disconnected (a library that forgets)
    new IntersectionObserver(() => {}).observe(el);
    new MutationObserver(() => {}).observe(el, { attributes: true });
    return () => { el.removeEventListener("click", onClick); window.removeEventListener("resize", onResize); };
  }, []);
  return <div ref={box}>
    <span ref={setTarget}>{"item " + n + (data.self === data ? " cycle" : "")}</span>
    {target && createPortal(<b>portalled</b>, target)}
    <Suspense fallback={<i>later</i>}><Later p={later} /></Suspense>
  </div>;
}
`,
};

/** A dev islands build (its tables' sizes: `__nnSizes`) of `app/` files. */
async function build(name: string, app: Record<string, string>): Promise<string> {
  const dir = fs.mkdtempSync(path.join(tmp, name + '-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const ids = Object.keys(app).map((f, i) => `"[project]/${f}":{"id":"${i + 1}"}`).join(',');
  const files = { ...app, '.next/server/app/page_client-reference-manifest.js':
    `globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{${ids}}};` };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  assert.ok(r.ok, r.error);
  return outFile;
}

test('navigating 200 times grows neither the runtime tables nor the JS heap', async () => {
  const s = runScenario(await build('nav', FILES), 'leaks.js');
  const line = s.output.split('\n').find((l) => l.includes('LEAKS '));
  assert.ok(line, s.output);
  const rows: { at: number; heap: { heapSize: number; objectCount: number; types: Record<string, number> } }[] = JSON.parse(line.slice(line.indexOf('LEAKS ') + 6));
  console.log(table(rows));
  assert.ok(s.ok, s.output);
  // the heap after 200 navigations is the heap after 100 (MAIN: +97,000 cells, +6.4 MB per 100). Noise: a few hundred
  // cells; the size moves by up to ~400 KB with the bytecode JavaScriptCore keeps (FunctionCodeBlock cells)
  const [, a, b] = rows;
  assert.ok(b.heap.objectCount - a.heap.objectCount < 2000, `live cells grow: ${a.heap.objectCount} -> ${b.heap.objectCount}`);
  assert.ok(b.heap.heapSize - a.heap.heapSize < 1024 * 1024, `heap grows: ${a.heap.heapSize} -> ${b.heap.heapSize}`);
});

test("a pruned screen's parked nested island leaves nothing to a later screen's island at the same placeholder", async () => {
  const out = await build('nested', {
    'app/provider.tsx': '"use client";\nexport default function Provider({ children }: any) { return <div>{children}</div>; }\n',
    'app/probe.tsx': '"use client";\nimport { useEffect } from "react";\nimport { usePathname } from "next/navigation";\n' +
      'export default function Probe() { const p = usePathname(); useEffect(() => { (globalThis as any).__effects.push(p); }, [p]); return <p>{p}</p>; }\n',
  });
  const s = runScenario(out, 'leaks-nested.js');
  assert.ok(s.ok, s.output);
  // and pruning a screen leaves a live screen's nested island at the same placeholder as it is (it does not start over)
  const shared = runScenario(out, 'leaks-nested-shared.js');
  assert.ok(shared.ok, shared.output);
  // screens of other pages (other placeholder ids) pruned leave no portal container or bfcache number behind
  const containers = runScenario(out, 'leaks-containers.js');
  assert.ok(containers.ok, containers.output);
});

/** The rows (after the warm-up, 100 and 200 navigations) as a table: heap, then every size that is not 0 throughout. */
function table(rows: Record<string, any>[]): string {
  const flat = rows.map((r) => {
    const out: Record<string, number> = { navigations: r.at, heapKB: Math.round(r.heap.heapSize / 1024), objects: r.heap.objectCount };
    for (const [m, sizes] of Object.entries(r.sizes as Record<string, Record<string, number>>)) for (const [k, v] of Object.entries(sizes)) out[m + '.' + k] = v;
    return out;
  });
  const keys = Object.keys(flat[0]).filter((k) => flat.some((r) => r[k] !== 0));
  // + the cell types that grew by more than 100 from the 2nd row to the 3rd
  const [, a, b] = rows.map((r) => r.heap.types as Record<string, number>);
  const grew = Object.keys(b).filter((t) => b[t] - (a[t] ?? 0) > 100).map((t) => 'cells ' + t + ': ' + rows.map((r) => r.heap.types[t] ?? 0).join(' / '));
  return keys.map((k) => k.padEnd(32) + flat.map((r) => String(r[k] ?? '-').padStart(10)).join('')).concat(grew).join('\n');
}
