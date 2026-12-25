// mui-island-fallback (corpus-resweep-3 §7 #2): a web island module's export given as a VALUE to a native island (MUI's
// `<ThemeProvider theme={theme}>`, theme.ts a web island because createTheme's imports reach a DOM). Natively the value is
// the module's web proxy, a component (runtime/web-proxy.js webComponent); MUI calls a theme that is a function, which
// ran the proxy's hooks inside ThemeProvider, and when ThemeProvider fell back to its web island (its DOM use) the theme
// crossed as {"$nnFn"}, a call back to native: no theme in the page, no color scheme, MUI's Theme select rendered nothing.
// Since document-head (91d6adfc) MUI's AppRouterCacheProvider renders natively (Emotion's createCache gets
// document-lite's head), so ThemeProvider is the island that falls back; before it, the cache provider fell back first
// and the theme crossed in its server children as {"$nnRef"} (serverTree), the page's copy of theme.ts.
// web-island-non-component-exports: natively theme.ts's default is now the theme itself (islands.ts webProxies), so MUI
// no longer calls a proxy; the provider here falls back for its own DOM use, and the theme still crosses as the page's.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands, buildWebIslands } from '../index.ts';
import { webManifest } from '../islands.ts';
import { runScenario } from './jsc.ts';
import { webPage } from './web-page.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-webvalues-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const FILES = {
  // Text in a section still requires a DOM. Appending text to a style tag can now run natively.
  'vendor/node_modules/nn-sheet/package.json': '{"name":"nn-sheet","module":"index.mjs"}',
  'vendor/node_modules/nn-sheet/index.mjs': 'export const insert = (text) => document.createElement("section").appendChild(document.createTextNode(text));\nexport const make = (o) => ({ ...o, made: true });\n',
  // MUI's ThemeProvider: a theme that is a function gets the outer theme (private-theming's mergeOuterLocalTheme)
  'vendor/node_modules/nn-theming/package.json': '{"name":"nn-theming","module":"provider.mjs"}',
  'vendor/node_modules/nn-theming/provider.mjs': '"use client";\nimport { insert } from "nn-sheet";\n'
    + 'export function ThemeProvider(p) { const t = typeof p.theme === "function" ? p.theme({ outer: true }) : p.theme; globalThis.__nnTheme = t; insert(""); return ["themed-" + String(t && t.color), p.children]; }\n',
  // the app's theme module: a value, a web island (it holds the sheet's insert, which needs a DOM; a theme that only
  // imported `make` beside it stays native: island-boundary-at-use)
  'app/theme.ts': '"use client";\nimport { insert, make } from "../vendor/node_modules/nn-sheet/index.mjs";\nconst theme = make({ color: "teal", insert });\nexport default theme;\n',
  '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{'
    + '"[project]/vendor/node_modules/nn-theming/provider.mjs":{"id":"1"},"[project]/app/theme.ts":{"id":"2"}}};',
};

test('a web island module\'s export given as a value to a native island that falls back crosses as the page\'s copy ({"$nnRef"}), not a call to native', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => [m.key, m.reason]).sort(),
    [['[project]/app/theme.ts', 'auto'], ['[project]/vendor/node_modules/nn-theming/provider.mjs', 'auto']]);
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'release', modules: r.web, deps: r.webDeps, css: '' });
  assert.ok(webPage(path.join(dir, 'out')).includes('teal'), 'the web islands page has the theme module');
  const s = runScenario(outFile, 'web-values.js');
  assert.ok(s.ok, s.output);
  assert.match(s.output, /provider\.mjs#ThemeProvider threw natively; it renders as a web island/);
});

// skeptic (mui-island-fallback): islands.js resolveComponent tags every client module's export the Flight payload
// references (for its elements), not only modules the web islands page has. A 'use client' handlers.ts function the
// server gives to a web island crossed as {"$nnRef"} on MAIN 86acf4a6: the page lacks handlers.ts, skips it, and
// webview/props.js revives undefined (the handler lost). It stays {"$nnFn"}, a call back to native, as before.
const HANDLER_FILES = {
  'app/chart.tsx': '"use client";\nexport default function Chart(p) { const c = document.createElement("canvas"); c.width = 1; return <button onClick={() => p.onPick(1)}>{p.label}</button>; }\n',
  'app/handlers.ts': '"use client";\nexport function onPick(n) { globalThis.__picked = "HANDLER_MARK_" + n; }\n',
  '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{'
    + '"[project]/app/chart.tsx":{"id":"1"},"[project]/app/handlers.ts":{"id":"2"}}};',
};

test('a client module\'s function the web islands page lacks, given to a web island, stays a call to native ({"$nnFn"})', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(HANDLER_FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/chart.tsx']);
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'release', modules: r.web, deps: r.webDeps, css: '' });
  assert.ok(!webPage(path.join(dir, 'out')).includes('HANDLER_MARK_'), 'the web islands page lacks handlers.ts');
  const s = runScenario(outFile, 'web-values-handler.js');
  assert.ok(s.ok, s.output);
});

// android-island-input: a page with two instances of a package module that throws natively in the same render (MUI's
// Link and Typography, twice on mui-nextjs `/`, with no theme natively). The first instance's boundary hoisted the module
// (its web island); the second, caught next in the same commit, found it hoisted and was taken for an app error:
// native showed Next's "This page couldn't load" in place of the page (MAIN 3e398c40+, both platforms). Both re-mount
// as their web islands, and no global error is asked for.
const TWICE_FILES = {
  'vendor/node_modules/nn-sheet/package.json': FILES['vendor/node_modules/nn-sheet/package.json'],
  'vendor/node_modules/nn-sheet/index.mjs': FILES['vendor/node_modules/nn-sheet/index.mjs'],
  // a styled component reading a theme only the web has: natively a TypeError that is no DOM use
  'vendor/node_modules/nn-styled/package.json': '{"name":"nn-styled","module":"label.mjs"}',
  'vendor/node_modules/nn-styled/label.mjs': '"use client";\nimport { insert } from "nn-sheet";\n'
    + 'export function Label(p) { if (!globalThis.__nnWebTheme) Object.entries(globalThis.__nnWebTheme); insert(""); return "label-" + p.text; }\n',
  'app/root.tsx': '"use client";\nexport default function Root(p) { return <section>{p.children}</section>; }\n',
  '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{'
    + '"[project]/vendor/node_modules/nn-styled/label.mjs":{"id":"1"},"[project]/app/root.tsx":{"id":"2"}}};',
};

test('two instances of a package module that throws natively in one render both re-mount as web islands (no global error)', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(TWICE_FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), ['[project]/vendor/node_modules/nn-styled/label.mjs']);
  const s = runScenario(outFile, 'web-fallback-twice.js');
  assert.ok(s.ok, s.output);
});

// runtime-weight-budget: the shells start WebKit / Chromium when a link to a page with a web island is in view, so the
// manifest names the pages that reach one, also through a client component that imports it (lazily here).
const NEAR_FILES = {
  'package.json': '{"dependencies":{"@next-native/core":"*"}}',
  'next-native.config.json': '{}',
  'app/chart.tsx': '"use client";\n"use web";\nexport default function Chart() { return <div>chart</div>; }\n',
  'app/panel.tsx': '"use client";\nimport { lazy } from "react";\nconst Chart = lazy(() => import("./chart"));\nexport default function Panel() { return <Chart />; }\n',
  'app/plain.tsx': '"use client";\nexport default function Plain() { return <p>plain</p>; }\n',
  '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{'
    + '"[project]/app/plain.tsx":{"id":"1"}}};\nglobalThis.__RSC_MANIFEST["/stats/page"] = {"clientModules":{"[project]/app/panel.tsx":{"id":"2"}}};',
};

test('the manifest lists the pages with a web island (through a client component that imports it)', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(NEAR_FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.webNear, ['[project]/app/chart.tsx', '[project]/app/panel.tsx']);
  const pages = [{ page: '/', modules: ['[project]/app/plain.tsx'] }, { page: '/stats', modules: ['[project]/app/panel.tsx'] }, { page: '/about' }];
  assert.deepEqual(webManifest(r, 'lazy', pages), { preload: 'lazy', modules: { '[project]/app/chart.tsx': 'use web' }, pages: ['/stats'] });
  assert.equal(webManifest({ ...r, web: [] }, 'lazy', pages), null);
});
