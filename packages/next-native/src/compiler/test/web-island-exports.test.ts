// web-island-non-component-exports (Edge blockers 3 and 4): a client module that is a web island became a proxy with one
// `webComponent(key, export)` per export, its plain functions, hooks and constants too. Edge's
// use-widget-config-pref.ts (a hook, two sanitizer factories) is a web island as a whole in dev; another module called
// `makeStringArraySanitizer([...])` at its top level, which ran the WebIsland wrapper's hooks outside a render:
// "Invalid hook call … resolveDispatcher().useRef" at islands.js global code. A first fix sorted exports by name and
// declaration; Edge's heatmap-groups.ts then met the same error from `HEATMAP_PERIODS.some(…)` (a SCREAMING_CASE array
// of objects, sorted as a component). Now every export is the module's own value natively, and only an element whose
// type is one of them renders as its web island (web-proxy.js webModule, islands.ts RECONCILER_EDITS).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-webexports-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// prefs.ts: Edge's shape, a 'use client' module that is a web island (its hook reads the DOM; "use web" makes the whole
// module one in every mode), with components and every other kind of export: a factory and values other modules use at
// their top level, a hook a call makes (zustand's create(…)), a PascalCase helper called directly, a class, a Map
const PREFS = '"use client";\n"use web";\nimport { createElement, memo, useState, useEffect } from "react";\n'
  + 'export function usePref(initial: string) { const [v, setV] = useState(initial); useEffect(() => { const el = document.querySelector("#pref"); if (el) setV(String(el.textContent)); }, []); return v; }\n'
  + 'export function makeSanitizer<Id extends string>(ids: readonly Id[]) { const ok = new Set<string>(ids); return (raw: unknown) => (Array.isArray(raw) ? raw.filter((x) => ok.has(x)) : undefined); }\n'
  + 'export const sanitizeFlag = (raw: unknown) => (typeof raw === "boolean" ? raw : undefined);\n'
  + 'export const PREF_LIMIT = 3;\nexport const PREF_COLUMNS = ["a", "b"] as const;\n'
  + 'type Period = { id: string; days: () => number };\n'
  + 'export const HEATMAP_PERIODS: readonly Period[] = [{ id: "1d", days: () => 1 }, { id: "1w", days: () => 7 }];\n'
  + 'export const PREF_MAP = { a: 1, b: { c: 2 } };\nexport const PREF_LOOKUP = new Map([["x", "mapped"]]);\n'
  + 'export class PrefStore { v: string; constructor(v: string) { this.v = v; } get() { return this.v; } }\n'
  + 'export const STORE = new PrefStore("inst");\n'
  + 'export function FormatPrice(n: number) { return "$" + n.toFixed(2); }\n'
  + 'const makeHook = (init: number) => Object.assign(() => useState(init)[0], { tag: "T" });\nexport const useCount = makeHook(7);\n'
  + 'export const registry: Record<string, number> = {};\nexport function register(k: string, v: number) { registry[k] = v; }\n'
  + 'export const EMPTY: string[] = [];\nexport function pick() { return EMPTY; }\n'
  + 'export function PrefBadge(p: { label: string }) { return createElement("b", null, p.label); }\n'
  + 'export const MemoBadge = memo(function MemoBadge() { return createElement("i", null, "memo"); });\n';
// a default export with a lowercase name, rendered as <Chart />
const CHART = '"use client";\n"use web";\nexport default function chart(p: { n: number }) { return <canvas data-n={p.n} />; }\n';
// react-leaflet's shape: a module that needs a DOM when it is evaluated (natively it throws there): its exports stay its
// web islands, and the rest of the bundle loads
const NEEDS_DOM = 'customElements.define("leaf-pane", class extends HTMLElement {});\nexport const pane = "leaf-pane";\n';
const LEAFY = '"use client";\n"use web";\nimport { pane } from "./lib/needs-dom";\nexport default function Leafy() { return <div className={pane} />; }\n';
const CONSUMER = '"use client";\nimport { lazy, Suspense } from "react";\nimport Leafy from "./leafy";\n'
  + 'import { usePref, makeSanitizer, sanitizeFlag, PREF_LIMIT, PREF_COLUMNS, PrefBadge, MemoBadge, HEATMAP_PERIODS, PREF_MAP, PREF_LOOKUP, PrefStore, STORE, FormatPrice, useCount, registry, register, EMPTY, pick } from "./prefs";\n'
  + 'import Chart from "./chart";\nconst LazyChart = lazy(() => import("./chart"));\n'
  // at the module's top level, as Edge's heatmap-groups.ts and its sanitizer's importer
  + 'const sanitize = makeSanitizer(PREF_COLUMNS);\nregister("a", 1);\n'
  + 'const top = ["periods:" + HEATMAP_PERIODS.filter((p) => p.days() > 1).map((p) => p.id).join(","), "map:" + PREF_MAP.b.c, "lookup:" + PREF_LOOKUP.get("x"),\n'
  + '  "new:" + new PrefStore("n").get(), "inst:" + (STORE instanceof PrefStore && STORE.get()), "price:" + FormatPrice(3), "reg:" + registry.a,\n'
  + '  "same:" + (pick() === EMPTY), "hooktag:" + useCount.tag].join(" ");\n'
  + 'export default function Consumer() {\n  const v = usePref("init"), c = useCount();\n'
  + '  return <div><span>{"sanitized:" + sanitize(["a", "x", "b"])!.join(",") + " flag:" + String(sanitizeFlag(true)) + " pref:" + v + " limit:" + PREF_LIMIT + " count:" + c + " " + top}</span>'
  + '<PrefBadge label="badge" /><MemoBadge /><Chart n={1} /><Suspense fallback={null}><LazyChart n={2} /></Suspense><Leafy /></div>;\n}\n';
const MANIFEST = 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"[project]/app/consumer.tsx":{"id":"1"}}};';

function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

// (Android's islands build lowers for Hermes; the scenario runs its output as iOS's)
for (const [mode, platform] of [['release', 'ios'], ['dev', 'ios'], ['release', 'android'], ['dev', 'android']] as const) {
  test(`${mode} ${platform}: a web island module's exports are its own values natively; only its rendered components are <nn-web>`, async () => {
    const dir = project({ 'app/prefs.ts': PREFS, 'app/chart.tsx': CHART, 'app/leafy.tsx': LEAFY, 'app/lib/needs-dom.ts': NEEDS_DOM, 'app/consumer.tsx': CONSUMER,
      '.next/server/app/page_client-reference-manifest.js': MANIFEST });
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode, platform });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web.map((m) => [m.key, m.reason]), [['[project]/app/chart.tsx', 'use web'], ['[project]/app/leafy.tsx', 'use web'], ['[project]/app/prefs.ts', 'use web']]);
    const s = runScenario(outFile, 'web-island-exports.js');
    assert.ok(s.ok, s.output);
    assert.match(s.output, /leafy\.tsx does not evaluate natively, so its exports are its web islands: .*customElements/);
  });
}

// a "use web" module's code is in the islands bundle too: its exports are its own values natively (its cost: the module
// and what it imports, report §2). Read every file the build writes (a release build is split: chunks beside islands.js)
test('release: a web island module native code only renders is in the islands output, and renders as its web island', async () => {
  const dir = project({
    'app/prefs.ts': PREFS.replace('createElement("b", null, p.label)', 'createElement("b", null, "PROXY_ONLY_MARK")'),
    'app/consumer.tsx': '"use client";\nimport { PrefBadge } from "./prefs";\nexport default function Consumer() { return <PrefBadge label="badge" />; }\n',
    '.next/server/app/page_client-reference-manifest.js': MANIFEST,
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const files = fs.readdirSync(path.dirname(outFile), { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && f.name.endsWith('.js'));
  assert.ok(files.some((f) => fs.readFileSync(path.join(f.parentPath, f.name), 'utf8').includes('PROXY_ONLY_MARK')), 'prefs.ts\'s code is in the output');
});
