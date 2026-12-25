// edge-appshell-and-island-geometry (Edge's logged-in AppShell): a DOM use the module guards with `typeof document` is
// guarded natively, even where the islands build folds that test away. The build defines `typeof document` as
// "undefined", so a guard function (`isFullscreenSupported(): if (typeof document === "undefined") return false; …`)
// becomes `return false`, and the rendered rescan (scanRendered) no longer saw a test of `document` in the module: the
// call it guards (`document.documentElement.requestFullscreen()` in `toggleFullscreen`) read as unguarded, and the whole
// layout that calls it from a keyboard hook became one web island. What runs only behind a call of the folded guard is
// dead in the rendered code (foldedGuardsDead). eag-fix (the skeptic's must-fix 1): the source scan's "guarded" is per
// file (one `typeof document` anywhere), so a use with no test on its path (a copy handler beside an SSR-safe
// `canUseDOM` initial value; tablecn's data-grid-utils) must still read as a use in the rendered code: a web island.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { foldedGuardsDead, scanRendered } from '../dom.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-guard-fold-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const FILES = {
  // Edge's shape: lib/shell/app-fullscreen.ts (feature test + toggle), a keyboard hook, the layout's shell
  'lib/fullscreen.ts': [
    'export function isFullscreenSupported(): boolean {',
    '  if (typeof document === "undefined") return false;',
    '  return document.fullscreenEnabled === true && typeof document.documentElement.requestFullscreen === "function";',
    '}',
    'export function isFullscreenActive(): boolean {',
    '  if (typeof document === "undefined") return false;',
    '  return document.fullscreenElement === document.documentElement;',
    '}',
    'export async function toggleFullscreen(): Promise<void> {',
    '  if (!isFullscreenSupported()) return;',
    '  if (isFullscreenActive()) await document.exitFullscreen();',
    '  else await document.documentElement.requestFullscreen({ navigationUI: "hide" });',
    '}',
    'export function subscribeFullscreen(on: () => void): () => void {',
    '  if (typeof document === "undefined") return () => {};',
    '  document.addEventListener("fullscreenchange", on);',
    '  return () => document.removeEventListener("fullscreenchange", on);',
    '}',
  ].join('\n') + '\n',
  'lib/use-keys.ts': 'import { useCallback } from "react";\nimport { toggleFullscreen } from "./fullscreen";\n'
    + 'export function useKeys() { return useCallback((key: string) => { if (key === "F") void toggleFullscreen(); }, []); }\n',
  'app/app-shell.tsx': '"use client";\nimport { useSyncExternalStore } from "react";\nimport { useKeys } from "../lib/use-keys";\n'
    + 'import { isFullscreenActive, isFullscreenSupported, subscribeFullscreen, toggleFullscreen } from "../lib/fullscreen";\n'
    + 'const none = () => () => {};\n'
    + 'export function AppShell({ children }: { children?: React.ReactNode }) {\n'
    + '  const onKey = useKeys();\n'
    + '  const active = useSyncExternalStore(subscribeFullscreen, isFullscreenActive, () => false);\n'
    + '  const supported = useSyncExternalStore(none, isFullscreenSupported, () => false);\n'
    + '  return <div><p>{"shell-native-code supported=" + supported + " active=" + active}</p>'
    + '<button onClick={() => { onKey("F"); void toggleFullscreen(); }}>{"full screen"}</button>{children}</div>;\n'
    + '}\n',
  // the control: a use the source has with no test of its global is a use (this component is a web island)
  'app/selection.tsx': '"use client";\nexport default function Selection() { return <b>{String(window.getSelection())}</b>; }\n',
  // the skeptic's copy.tsx: the module tests `typeof document` for an initial value, the handler uses the DOM with no
  // test on its path (natively the tap would throw ReferenceError): a web island, as before the AppShell change
  'app/copy.tsx': '"use client";\nimport { useState } from "react";\nconst canUseDOM = typeof document !== "undefined";\n'
    + 'function initial() { return canUseDOM ? "client" : "server"; }\n'
    + 'export default function Copy() {\n  const [s, setS] = useState(initial);\n'
    + '  const copy = () => { const ta = document.createElement("textarea"); ta.value = "x"; document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove(); setS("copied"); };\n'
    + '  return <div><p>{"copy-state=" + s}</p><button onClick={copy}>{"copy it"}</button></div>;\n}\n',
  // tablecn's data-grid-utils shape: a feature test in one function, an untested use in another the component calls
  'lib/grid.ts': 'export function scale(): number { if (typeof document === "undefined") return 1; return parseFloat(getComputedStyle(document.documentElement).fontSize) / 16; }\n'
    + 'export function insertText(t: string): boolean { return document.execCommand("insertText", false, t); }\n',
  'app/grid.tsx': '"use client";\nimport { insertText, scale } from "../lib/grid";\n'
    + 'export default function Grid() { return <button onClick={() => insertText("x")}>{"scale " + scale()}</button>; }\n',
  '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{'
    + '"[project]/app/app-shell.tsx":{"id":"1"},"[project]/app/selection.tsx":{"id":"2"},"[project]/app/copy.tsx":{"id":"3"},"[project]/app/grid.tsx":{"id":"4"}}};',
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

test('foldedGuardsDead: what runs only behind a call of a guard the fold reduced to `return false` is dead', () => {
  const read = (body: string) => {
    const code = `function ok() {\n\treturn false;\n}\nexport function t() {\n${body}\n}\n`;
    const out = foldedGuardsDead(code, '/x/m.ts');
    assert.equal(out.length, code.length);
    return scanRendered(code, '/x/m.ts', { apis: [], guarded: ['document.documentElement.requestFullscreen', 'document.exitFullscreen'] })?.apis ?? [];
  };
  const req = 'document.documentElement.requestFullscreen()';
  // dead: the rest after an early return, a branch, the other operand
  assert.deepEqual(read(`if (!ok()) return;\n${req};`), []);
  assert.deepEqual(read(`if (!ok()) { return; }\nif (x) document.exitFullscreen(); else ${req};`), []);
  assert.deepEqual(read(`if (ok()) ${req};`), []);
  assert.deepEqual(read(`if (ok() && x) { ${req}; }`), []);
  assert.deepEqual(read(`ok() && ${req};`), []);
  assert.deepEqual(read(`return ok() ? ${req} : null;`), []);
  assert.deepEqual(read(`if (!ok()) throw new Error("no");\n${req};`), []);
  // live: no such call on the path, a branch that does not exit, the call's other side
  assert.deepEqual(read(`${req};`), ['document.documentElement.requestFullscreen']);
  assert.deepEqual(read(`if (!ok()) x();\n${req};`), ['document.documentElement.requestFullscreen']);
  assert.deepEqual(read(`if (ok()) return;\n${req};`), ['document.documentElement.requestFullscreen']);
  assert.deepEqual(read(`if (!ok()) ${req};`), ['document.documentElement.requestFullscreen']);
  assert.deepEqual(read(`ok() || ${req};`), ['document.documentElement.requestFullscreen']);
  assert.deepEqual(read(`if (ok() || x) return;\n${req};`), ['document.documentElement.requestFullscreen']);
  assert.deepEqual(read(`if (!ok() || x) return;\n${req};`), []);
  // a guard reduced to a truthy answer guards nothing (copy.tsx's `initial()` is `return "client"`)
  const truthy = 'function ok() {\n\treturn "client";\n}\nexport function t() { if (!ok()) return; document.documentElement.requestFullscreen(); }\n';
  assert.equal(foldedGuardsDead(truthy, '/x/m.ts'), truthy);
});

test('scanRendered: an untested use stays a use though the module tests its global elsewhere', () => {
  // the rendered copy.tsx: the source scan calls its uses guarded (the module's `typeof document`), the fold made the
  // test a constant: the handler's uses are uses
  const rendered = 'function initial() {\n\treturn "client";\n}\nfunction Copy() { const copy = () => { const ta = document.createElement("textarea"); document.execCommand("copy"); }; return copy; }\n';
  const use = scanRendered(rendered, '/x/app/copy.tsx', { apis: [], guarded: ['document.createElement', 'document.execCommand'] });
  assert.deepEqual(use?.apis, ['document.createElement', 'document.execCommand']);
});

for (const mode of ['release', 'dev'] as const) {
  test(`${mode}: a layout calling a fullscreen toggle behind its typeof-document feature test stays native`, async () => {
    const dir = project(FILES);
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    // before 8786127c5e: app-shell.tsx as a whole (requestFullscreen, exitFullscreen read as unguarded in the rendered
    // code); on 8786127c5e: copy.tsx and grid.tsx native (their untested uses kept guarded)
    assert.deepEqual(r.web.map((m) => [m.key, m.exports ?? null]).sort(), [['[project]/app/copy.tsx', null], ['[project]/app/grid.tsx', null], ['[project]/app/selection.tsx', null]]);
    const s = runScenario(outFile, 'guard-fold-rescan.js');
    assert.ok(s.ok, s.output);
  });
}

test('inlining a document alias cannot erase a dependency on the browser', async () => {
  const sources: Record<string, string> = {
    absent: 'const d = document; return d.createRange().collapsed;',
    bracket: 'const d = document; return d["createRange"]().collapsed;',
    chain: 'const d = document, e = d; return e.createRange().collapsed;',
    qualified: 'const d = window.document; return d.title;',
    present: 'const d = document; return d.title;',
    shadow: 'const window = {document: {title: "local"}}; const d = window.document; return d.title;',
    guarded: 'const d = document; return typeof document === "undefined" ? "server" : d.createRange().collapsed;',
  };
  const files = Object.fromEntries(Object.entries(sources).map(([key, body]) => [`app/${key}.tsx`, `"use client";
    function read() { ${body} }
    export default function Probe() {
      try { return <p>{String(read())}</p>; } catch (e) { return <p>{e.name}</p>; }
    }`]));
  for (const mode of ['dev', 'release'] as const) {
    const dir = project(files);
    const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web.map(m => m.key).sort(),
      ['absent', 'bracket', 'chain', 'qualified'].map(name => `[project]/app/${name}.tsx`), mode);
  }
  // The helper must preserve browser requirements when the bundler inlines an alias.
  const range = { apis: ['document.createRange'], guarded: [] };
  assert.deepEqual(scanRendered('function read() { return __nnDOMCall(__nnDocument,"createRange","#document").createRange(); }', 'a.js', range), range);
  assert.equal(scanRendered('function read(d) { return __nnDOMCall(d,"createRange","#document").createRange(); }', 'a.js', range), null);
  // The rendered scan may only confirm a source dependency. A dead branch cannot create one.
  const source = { apis: ['window.document'], guarded: [] };
  assert.equal(scanRendered('function read() { return "ok"; }', 'a.js', source), null);
  assert.equal(scanRendered('function read() { return __nnDocument.title; }', 'a.js', source), null);
  assert.equal(scanRendered('function read() { return window.document.title; }', 'a.js', { apis: [], guarded: [] }), null);
});
