// islands-leftovers: cmdk's scroll-on-mount. A layout effect that re-renders and
// then queries attributes its store's subscribers commit (useSyncExternalStore) sees them, as in the DOM, also when the
// subscribers are a server slot's islands. In JavaScriptCore with the real islands bundle. And a release web islands
// page sends its render error (the error.tsx above the island takes over).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-il-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const FILES: Record<string, string> = {
  'app/cmdk.tsx': `"use client";
// cmdk 1.1.1's own scheduling, reduced: a store, items subscribed with useSyncExternalStore, a scheduler that runs
// callbacks in a layout effect after a setState, the first item selected in a layout effect, then scrolled to
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
const Ctx = createContext<any>(null);
function useSchedule() {
  const [s, ss] = useState<object>();
  const fns = useRef(new Map<number, () => void>());
  useLayoutEffect(() => { fns.current.forEach((f) => f()); fns.current = new Map(); }, [s]);
  return (id: number, cb: () => void) => { fns.current.set(id, cb); ss({}); };
}
export function Command({ children }: { children: React.ReactNode }) {
  const state = useRef({ value: "", count: 0 });
  const listeners = useRef(new Set<() => void>());
  const list = useRef<HTMLDivElement>(null);
  const log = useRef<string[]>([]);
  const [shown, setShown] = useState("");
  const schedule = useSchedule();
  const scroll = () => {
    const e = list.current!.querySelector('[data-item=""][aria-selected="true"]');
    // React DOM writes a boolean aria-* / data-* prop as "true" / "false"
    const others = list.current!.querySelectorAll('[aria-selected="false"]').length;
    log.current.push(e ? "scrolled to " + e.getAttribute("data-value") + " (" + others + " not selected)" : "none selected");
    setShown(log.current.join(", "));
  };
  const store = useMemo(() => ({
    subscribe: (l: () => void) => (listeners.current.add(l), () => { listeners.current.delete(l); }),
    snapshot: () => state.current.value,
    count: () => state.current.count,
    setValue(v: string) { if (state.current.value === v) return; state.current.value = v; schedule(5, scroll); store.emit(); },
    emit() { listeners.current.forEach((l) => l()); },
  }), []);
  useLayoutEffect(() => { schedule(6, scroll); }, []);
  const ctx = useMemo(() => ({
    store,
    item: () => schedule(3, () => {
      state.current.count = list.current!.querySelectorAll('[data-item=""]').length;
      if (!state.current.value) store.setValue(list.current!.querySelector('[data-item=""]')!.getAttribute("data-value")!);
      store.emit();
    }),
  }), []);
  return <Ctx.Provider value={ctx}><div ref={list}>{children}</div><p>{shown}</p></Ctx.Provider>;
}
// shown until the items are counted (cmdk's Empty): the slot's first island renders nothing in the next render
export function Empty() {
  const ctx = useContext(Ctx);
  const none = useSyncExternalStore(ctx.store.subscribe, () => ctx.store.count() === 0);
  return none ? <div>No results.</div> : null;
}
export function Item({ label }: { label: string }) {
  const ctx = useContext(Ctx);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => ctx.item(), []);
  useLayoutEffect(() => { ref.current!.setAttribute("data-value", label); });
  const selected = useSyncExternalStore(ctx.store.subscribe, () => ctx.store.snapshot() === label);
  return <div data-item="" aria-selected={selected} ref={ref}>{label + (selected ? " selected" : "")}</div>;
}
`,
  '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{'
    + '"[project]/app/cmdk.tsx":{"id":"1"}}};',
};

test('a layout effect\'s query sees what its store\'s subscribers committed in the same synchronous render (cmdk scrolls to its first item)', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), [], 'a native island');
  const s = runScenario(outFile, 'layout-effect-commit.js');
  assert.ok(s.ok, s.output);
});

// A release web island's render error reaches native (island.js `fail("render")`, the `error` message), which shows the
// error.tsx above the island as for a native island's; MAIN's release page dropped it with the dev-only branches.
test('a release web islands page sends its render error to native', async () => {
  const { buildWebIslands } = await import('../web-islands.ts');
  const dir = fs.mkdtempSync(path.join(tmp, 'web-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const file = path.join(dir, 'app/web/widget.tsx');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '"use client";\n"use web";\nexport default function Widget(): never { throw new Error("boom"); }\n');
  const outDir = path.join(dir, 'out');
  await buildWebIslands({ projectDir: dir, outDir, mode: 'release', platform: 'ios', css: '', env: {}, moduleRoot: dir,
    modules: [{ key: '[project]/app/web/widget.tsx', file, reason: 'use web', why: 'use web' }] });
  const page = fs.readFileSync(path.join(outDir, 'web/islands.js'), 'utf8');
  assert.match(page, /type:[`"]error[`"],kind:/, 'the page posts {type: "error", kind, …}');
});
