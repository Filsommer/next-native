// nav-transitions: navigations as transitions in the islands runtime. In
// JavaScriptCore with the real islands bundle.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-navt-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function build(name: string, files: Record<string, string>): Promise<string> {
  const dir = fs.mkdtempSync(path.join(tmp, name + '-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const ids = Object.keys(files).filter((f) => f.startsWith('app/')).map((f, i) => `"[project]/${f}":{"id":"${i + 1}"}`).join(',');
  files['.next/server/app/page_client-reference-manifest.js'] = `globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{${ids}}};`;
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  assert.ok(r.ok, r.error);
  return outFile;
}

// android-streamed-navigations §8: `startTransition(() => router.push(href))` was false at once natively (Chrome: true
// until the new page commits)
test('router.push / replace / back in a transition stay pending until native reports the navigation done', async () => {
  const out = await build('pending', {
    'app/page.tsx': `"use client";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
function Row({ label, go }: { label: string; go: (r: ReturnType<typeof useRouter>) => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return <button onClick={() => start(() => go(router))}>{label + (pending ? " pending" : " idle")}</button>;
}
export default function Page() {
  const router = useRouter();
  return <div>
    <Row label="arrow" go={(r) => r.push("/a")} />
    <Row label="block" go={(r) => { r.replace("/b"); }} />
    <Row label="back" go={(r) => { r.back(); }} />
    <button onClick={() => router.push("/c")}>plain</button>
  </div>;
}
`,
  });
  const s = runScenario(out, 'navigation-transitions.js');
  assert.ok(s.ok, s.output);
});

// next-conformance-4 §4 #1: a page that suspends outside every Suspense boundary stopped every island of its screen
test("an island whose first render suspends without a boundary waits in a root of its own; the screen's others go on", async () => {
  const out = await build('held', {
    'app/layout-counter.tsx': `"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
export default function Counter() {
  const [n, set] = useState(0);
  const router = useRouter();
  const [pending, start] = useTransition();
  return <div>
    <button onClick={() => set(n + 1)}>{"count " + n}</button>
    <button onClick={() => start(() => router.push("/page"))}>{"go " + (pending ? "pending" : "idle")}</button>
  </div>;
}
`,
    'app/page.tsx': `"use client";
import { use, useState } from "react";
let data: Promise<string> | null = null;
export default function Page({ again }: { again?: boolean }) {
  const [n, set] = useState(0);
  const text = use(again ? (globalThis as any).__nextPage : (data ??= new Promise((r) => { (globalThis as any).__resolvePage = r; })));
  return <button onClick={() => set(n + 1)}>{text + (n ? " " + n : "")}</button>;
}
`,
  });
  const s = runScenario(out, 'held-island.js');
  assert.ok(s.ok, s.output);
});

// skeptic §8.4: the navigation's promise went to React's async-action hook, whose scope is the whole JS context: every
// other transition of the app (startTransition(setState), a useTransition tab switch) committed nothing until the
// navigation ended (Chrome: they commit at once)
test('other transitions commit while a navigation is pending; only the caller waits', async () => {
  const out = await build('entangle', {
    'app/page.tsx': `"use client";
import { useRouter } from "next/navigation";
import { startTransition, useState, useTransition } from "react";
export default function Page() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [n, setN] = useState(0);
  const [m, setM] = useState(0);
  const [tab, setTab] = useState("a");
  const [tabPending, startTab] = useTransition();
  return <div>
    <button onClick={() => start(() => router.push("/a"))}>{"go " + (pending ? "pending" : "idle")}</button>
    <button onClick={() => startTransition(() => setN(n + 1))}>{"tcount " + n}</button>
    <button onClick={() => setM(m + 1)}>{"plain " + m}</button>
    <button onClick={() => startTab(() => setTab(tab === "a" ? "b" : "a"))}>{"tab " + tab + (tabPending ? " switching" : "")}</button>
  </div>;
}
`,
  });
  const s = runScenario(out, 'navigation-entangle.js');
  assert.ok(s.ok, s.output);
});

// skeptic §8.2: a page's own router call (a guard's effect) or redirect() while it renders names its island and screen
test("router calls and a client redirect() name the island and screen that made them", async () => {
  const out = await build('caller', {
    'app/page.tsx': `"use client";
import { redirect, useRouter } from "next/navigation";
import { useEffect } from "react";
export default function Page({ mode }: { mode: string }) {
  const router = useRouter();
  useEffect(() => { if (mode === "guard") router.replace("/login"); }, [mode, router]);
  if (mode === "redirect") redirect("/other");
  return <p>{mode}</p>;
}
`,
  });
  const s = runScenario(out, 'navigation-caller.js');
  assert.ok(s.ok, s.output);
});

// next-lost-tests: navt-fix's per-(island, screen, wait) router changed identity when a mounted island's route context
// changed (Next's navigation e2e "should preserve identity when navigating to the same page", lost on Android)
test("useRouter() keeps its identity while the component stays mounted; calls name the latest island and screen", async () => {
  const out = await build('identity', {
    'app/page.tsx': `"use client";
import { usePathname, useRouter } from "next/navigation";
export default function Page({ n }: { n: number }) {
  const router = useRouter();
  usePathname();
  (globalThis as any).__routers.push(router);
  return <p>{"n " + n}</p>;
}
`,
  });
  const s = runScenario(out, 'router-identity.js');
  assert.ok(s.ok, s.output);
});
