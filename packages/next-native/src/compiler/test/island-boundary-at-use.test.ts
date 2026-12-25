// island-boundary-at-use (Edge): a web island starts at the app component that uses the DOM, where it is rendered, not
// at every module whose imports reach it. Edge's /login page imports the workspace store; the store's state names the
// widget manifests, whose loaders `import()` the chart widget, which draws on a canvas. The chart widget also exports
// hooks for its tests that read the store (a cycle), so the scan saw a module whose DOM part was not only components,
// went on up the chain and made the login page (and the chart-script-registry provider, 192 other files) web islands.
// Now the search stops at the chart widget's component: the store, the manifests and the page stay native and the
// widget is a web island where it is rendered. A hook beside a DOM component is no web island: its caller is. A module
// that needs a DOM when it is evaluated is evaluated natively inside its proxy's try, so its importers stay native.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-boundary-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const FILES = {
  // Edge's shape: page → store → manifests → import() of the chart widget, whose test hook reads the store
  'app/login/page.tsx': '"use client";\nimport { lazy, Suspense } from "react";\nimport { useWorkspaceStore, widgetFor } from "../../lib/workspace-store";\n'
    + 'const Chart = lazy(widgetFor("chart"));\n'
    + 'export default function Login() { return <div><p>{"login-native-code " + useWorkspaceStore().name}</p><Suspense fallback={null}><Chart /></Suspense></div>; }\n',
  // (zustand's shape: one declaration whose state names everything; a side-effect import that needs a DOM at load)
  'lib/workspace-store.ts': 'import { WIDGETS } from "./widgets";\nimport "./register-tag";\n'
    + 'const create = <T,>(f: () => T) => { const s = f(); return () => s; };\n'
    + 'export const useWorkspaceStore = create(() => ({ name: "ws", widgets: WIDGETS }));\n'
    + 'export const widgetFor = (t: "chart") => () => WIDGETS[t].loader().then((m) => ({ default: m.Widget }));\n',
  'lib/widgets.ts': 'export const WIDGETS = { chart: { loader: () => import("../app/chart-widget").then((m) => ({ Widget: m.ChartWidget })) } };\n',
  'lib/share-image.ts': 'export const shareImage = (c: HTMLCanvasElement) => { c.getContext("2d"); return new Path2D(); };\n',
  'lib/register-tag.ts': 'customElements.define("x-ws-tag", class extends HTMLElement {});\nexport const TAG = "x-ws-tag";\n',
  'app/chart-widget.tsx': '"use client";\nimport { useWorkspaceStore } from "../lib/workspace-store";\nimport { shareImage } from "../lib/share-image";\n'
    + 'export function ChartWidget() { return <canvas ref={(c) => { if (c) shareImage(c); }} />; }\n'
    + 'export const useChartPrefForTest = () => useWorkspaceStore().name;\nexport const CHART_MIN_PX = 245;\n',
  // a hook beside a DOM component: the card calls the hook (its own web island), the list only renders the component
  'app/measure.tsx': '"use client";\nexport function useMeasure() { return document.createRange().getBoundingClientRect().width; }\n'
    + 'export function Measured() { return <b>{useMeasure()}</b>; }\n',
  'app/card.tsx': '"use client";\nimport { useMeasure } from "./measure";\nexport default function Card() { return <i>{"card " + useMeasure()}</i>; }\n',
  'app/list.tsx': '"use client";\nimport { lazy, Suspense } from "react";\nimport { Measured } from "./measure";\nimport { TagBadge } from "./tag-badge";\n'
    + 'const LazyMap = lazy(() => import("./map").then((m) => ({ default: m.Map })));\n'
    + 'export default function List() { return <ul><li>{"list-native-code"}</li><Measured /><TagBadge /><Suspense fallback={null}><LazyMap /></Suspense></ul>; }\n',
  // what reads or calls an export of a module that needs a DOM when evaluated (natively its exports are web island
  // proxies) is the web island: the badge reads register-tag.ts' TAG, the zoom page calls map.tsx's zoom (skeptic P1b,
  // P5b); the list around the badge (which also lazily loads map.tsx's Map, skeptic P5), and the store's side-effect
  // import of register-tag.ts, stay native
  'app/tag-badge.tsx': 'import { TAG } from "../lib/register-tag";\nexport function TagBadge() { return <b>{"tag " + TAG.toUpperCase()}</b>; }\n',
  'app/map.tsx': 'customElements.define("x-map", class extends HTMLElement {});\nexport function Map() { return <div>{"map"}</div>; }\n'
    + 'export const zoom = (n: number) => n * 2;\n',
  'app/zoom.tsx': '"use client";\nimport { Map, zoom } from "./map";\nexport default function Zoom() { return <div><p>{"zoom " + zoom(2)}</p><Map /></div>; }\n',
  '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{'
    + '"[project]/app/login/page.tsx":{"id":"1"},"[project]/app/card.tsx":{"id":"2"},"[project]/app/list.tsx":{"id":"3"},'
    + '"[project]/app/zoom.tsx":{"id":"4"}}};',
};

function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

for (const mode of ['release', 'dev'] as const) {
  test(`${mode}: the web island is the component that uses the DOM; what imports it stays native`, async () => {
    const dir = project(FILES);
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    // before: card.tsx, chart-widget.tsx [ChartWidget, useChartPrefForTest], list.tsx, login/page.tsx and measure.tsx
    // as wholes (the chart widget's test hook reaches its canvas through the store, so the page took the finding; the
    // store's import of register-tag.ts needs a DOM at load; measure.tsx's hook made the list its importer's web island)
    assert.deepEqual(r.web.map((m) => [m.key, m.exports ?? null]), [
      ['[project]/app/card.tsx', null],
      ['[project]/app/chart-widget.tsx', ['ChartWidget']],
      // (its component needs the DOM of the evaluation; zoom is its own value where the evaluation runs, in zoom.tsx's web island)
      ['[project]/app/map.tsx', ['Map']],
      // (a client module of the registry: every export that reaches a DOM use, whatever its name; rendered, only Measured
      // is one, and card.tsx calls the hook in its own web island)
      ['[project]/app/measure.tsx', null],
      // (fix round, the skeptic's must-fix 1: on 3b61d454b8 neither was a web island, and natively TAG and zoom were web
      // island proxies: "TAG.toUpperCase is not a function", "map.tsx#zoom is in a web island")
      ['[project]/app/tag-badge.tsx', null],
      ['[project]/app/zoom.tsx', null],
      ['[project]/lib/register-tag.ts', null],
    ]);
    const s = runScenario(outFile, 'island-boundary-at-use.js');
    assert.ok(s.ok, s.output);
    // (natively it throws inside its proxy's try, named; the page still loads and renders)
    assert.match(s.output, /register-tag\.ts does not evaluate natively, so its exports are its web islands: .*customElements/);
  });
}
