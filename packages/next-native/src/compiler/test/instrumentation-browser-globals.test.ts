// instrumentation-browser-globals: code loaded from
// instrumentation-client sees a browser window and document (Next runs the file after the document loaded): MAIN's
// mixpanel-browser threw at import (`win.document.addEventListener`, the global has no document), Sentry's
// GLOBAL_OBJ.document was undefined. The islands keep no document. In JavaScriptCore with the real islands bundle.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { browserBindings } from '../instrumentation.ts';
import { readConfig } from '../config.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-ibg-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const FILES: Record<string, string> = {
  // mixpanel-browser 2.x's module build: the window, then its document, at import
  'lib/mixpanel-shape.js': `var win;
if (typeof window === "undefined") { win = { navigator: {} }; } else { win = window; }
var document$1 = win.document;
var listened = false;
document$1.addEventListener("DOMContentLoaded", function () {});
listened = true;
export const shape = { hasDoc: !!document$1, readyState: document$1.readyState, listened };`,
  // @sentry/core's GLOBAL_OBJ and @sentry/browser's WINDOW
  'lib/sentry-shape.js': `export const GLOBAL_OBJ = globalThis;
const WINDOW = GLOBAL_OBJ;
export const info = () => [typeof WINDOW.document, WINDOW.document && WINDOW.document.readyState, typeof document, document.visibilityState, typeof WINDOW.PerformanceObserver];`,
  // (a CJS module: rolldown's wrapper, the bindings inside it)
  'lib/cjs-shape.cjs': `"use strict";
module.exports = { t: typeof document, w: typeof window.document };`,
  // a module the file and an island both import: one module, the browser window's
  'lib/shared.js': 'export const sharedDoc = () => typeof window.document;',
  // React's canUseDOM in an island's own module: still false
  'lib/can-use-dom.js': 'export const canUseDOM = !!(typeof window !== "undefined" && window.document && window.document.createElement);',
  'instrumentation-client.ts': `import { shape } from "./lib/mixpanel-shape.js";
import { info } from "./lib/sentry-shape.js";
import cjs from "./lib/cjs-shape.cjs";
import { sharedDoc } from "./lib/shared.js";
import "./lib/recorder-shape.js";
const s = document.createElement("script");
s.textContent = "globalThis.__inline = [typeof document, document.readyState, this === window];";
document.head.appendChild(s);
(window as any).__fromWindow = "1";
(globalThis as any).__ibg = { mixpanel: shape, sentry: info(), cjs, shared: sharedDoc(),
  elements: [s.tagName, typeof document.createElement("img").complete, document.createElement("iframe").tagName],
  window: [window.self === window, (globalThis as any).__fromWindow === "1", (window as any).__fromWindow, window.location === location] };
(globalThis as any).__late = [];
// an error tracker's window listener (Sentry's GlobalHandlers): the timer's throw reaches it; it handles it
window.addEventListener("error", (e) => { if (/ibg: a timer threw/.test(e.message)) { (globalThis as any).__late.push("reported"); e.preventDefault(); } });
setTimeout(() => { (globalThis as any).__late.push("timer"); throw new Error("ibg: a timer threw"); }, 0);
Promise.resolve().then(() => { (globalThis as any).__late.push("rejection"); throw new Error("ibg: a promise rejected"); });`,
  // session replay / autocapture on the document and window (rrweb's scroll observer: `target.matches`, Amplitude's click
  // autocapture: `Array.from(target.classList)`): inert natively, the events' targets are no DOM's (they threw per
  // scroll / tap); a lifecycle listener still hears its event
  'lib/recorder-shape.js': `(globalThis).__ui = [];
const record = (where) => (e) => { (globalThis).__ui.push(where + " " + e.type); e.target.matches("[data-block]"); Array.from(e.target.classList); };
document.addEventListener("scroll", record("document"), { capture: true, passive: true });
document.addEventListener("click", record("document"), true);
document.addEventListener("keydown", record("document"), true);
window.addEventListener("scroll", record("window"));
window.addEventListener("click", record("window"));
window.addEventListener("online", () => (globalThis).__ui.push("window online"));`,
  'app/page.tsx': `"use client";
import { canUseDOM } from "../lib/can-use-dom.js";
import { sharedDoc } from "../lib/shared.js";
// (Edge's shape: an SDK module instrumentation-client imports, an eager island too: evaluated at the bundle's top level)
import { shape } from "../lib/mixpanel-shape.js";
export default function Page() { return <><p>{"island " + typeof document + " " + typeof window.document + " " + canUseDOM + " shared " + sharedDoc() + " sdk " + shape.readyState}</p><button onClick={() => { (globalThis as any).__tapped = ((globalThis as any).__tapped ?? 0) + 1; }}>tap</button></>; }`,
};

function project(name: string, own: Record<string, string> = FILES): string {
  const dir = fs.mkdtempSync(path.join(tmp, name + '-'));
  if (Object.keys(own).some((f) => f.startsWith('node_modules/'))) { // the repo's packages beside the project's own
    fs.mkdirSync(path.join(dir, 'node_modules'));
    for (const p of fs.readdirSync(path.join(REPO, 'node_modules'))) fs.symlinkSync(path.join(REPO, 'node_modules', p), path.join(dir, 'node_modules', p));
  } else fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const files = { ...own, '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n' +
    'globalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"[project]/app/page.tsx":{"id":"1"}}};' };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

for (const mode of ['release', 'dev'] as const) {
  test(`instrumentation-client's modules see a browser window and document, the islands none (${mode})`, async () => {
    const dir = project(mode);
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web, [], 'no web island: the file\'s DOM uses are the browser document\'s');
    const s = runScenario(outFile, 'instrumentation-browser-globals.js');
    assert.ok(s.ok, s.output);
  });
}

// instrumentation-browser-globals-fix: a module the file shares with a client component counts its DOM uses for the
// component as before (the DOM scan's build has no browser bindings): the component that calls its canvas helper stays
// a web island; it was native, its `getContext("2d")` null
const MEASURE = 'export function textWidth(t) { const c = document.createElement("canvas"); return c.getContext("2d").measureText(t).width; }';
const MEASURE_PAGE = (from: string) => `"use client";\nimport { useEffect, useState } from "react";\nimport { textWidth } from "${from}";\nexport default function Page() { const [w, setW] = useState("-"); useEffect(() => setW(String(textWidth("hi"))), []); return <p>{"width " + w}</p>; }`;
const SHARED: Record<string, Record<string, string>> = {
  'a shared module': { 'instrumentation-client.ts': 'import { VERSION } from "./lib/utils.js";\n(globalThis as any).__v = VERSION;',
    'lib/utils.js': `export const VERSION = "1";\n${MEASURE}`, 'app/page.tsx': MEASURE_PAGE('../lib/utils.js') },
  'a module tree-shaken out of the file through a barrel': { 'instrumentation-client.ts': 'import { VERSION } from "./lib/index.js";\n(globalThis as any).__v = VERSION;',
    'lib/index.js': 'export * from "./version.js";\nexport * from "./measure.js";', 'lib/version.js': 'export const VERSION = "1";',
    'lib/measure.js': MEASURE, 'app/page.tsx': MEASURE_PAGE('../lib/measure.js') },
};
for (const [what, files] of Object.entries(SHARED)) for (const mode of ['release', 'dev'] as const) {
  test(`${what} keeps a client component's DOM use: the component is a web island (${mode})`, async () => {
    const dir = project('shared-' + mode, files);
    const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web.map((w) => w.key), ['[project]/app/page.tsx']);
  });
}

// an SDK package the file starts and a client component calls (posthog-js / mixpanel-browser in a component): its DOM
// uses are the browser document's, so the component stays native and calls the instance the file started (as the merge
// measured: "island 1" sends); the scan skips the scope's packages, not the app's own modules
const SDK: Record<string, string> = {
  'node_modules/fake-sdk/package.json': '{"name":"fake-sdk","version":"1.0.0","type":"module","main":"index.js"}',
  'node_modules/fake-sdk/index.js': `var doc = document;
var probe = document.createElement("canvas"), ctx = typeof probe.getContext;
document.body.appendChild(document.createTextNode(""));
doc.addEventListener("visibilitychange", function () {});
var state = { token: null, sent: [] };
export function init(token) { state.token = token; }
export function track(e) { state.sent.push(state.token + ":" + e + ":" + doc.readyState); }
export const sent = () => state.sent;`,
  'instrumentation-client.ts': 'import { init } from "fake-sdk";\ninit("t1");',
  'app/page.tsx': '"use client";\nimport { track, sent } from "fake-sdk";\nexport default function Page() { track("render"); return <p>{sent().join(" ")}</p>; }',
};
for (const mode of ['release', 'dev'] as const) {
  test(`an SDK package the file starts stays native in a client component, one instance (${mode})`, async () => {
    const dir = project('sdk-' + mode, SDK);
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web, []);
    const scenario = path.join(dir, 'sdk.js');
    fs.writeFileSync(scenario, `globalThis.__scenario = [{ name: "mount", run: function () {
  __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {}, segments: [], screen: 1 }), 1);
  __nnMountIsland(-1, "[project]/app/page.tsx", "default", "{}", 1);
} }, { name: "sent", run: function () { nn.check(nn.text(-1).indexOf("t1:render:complete") === 0, "the file's instance, the browser document: " + nn.text(-1)); } }];`);
    const s = runScenario(outFile, scenario);
    assert.ok(s.ok, s.output);
  });
}

// analytics-sdk-anywhere: no instrumentation-client; the app's analytics module (Edge's shape: a provider / component
// imports it) imports a listed SDK package (mixpanel-browser: `win.document.addEventListener` at import, which threw at
// islands.js' top level on MAIN, and DOM uses that made the page a web island) and the app's own SDK named in
// `dom.browser`. Both see the browser window wherever they are imported; a UI package keeps its no-DOM path.
const sdkShape = (name: string) => `var win = typeof window === "undefined" ? { navigator: {} } : window;
var document$1 = win.document;
document$1.addEventListener("DOMContentLoaded", function () {});
var probe = document.createElement("canvas"), ctx = typeof probe.getContext;
document.body.appendChild(document.createTextNode(""));
var sent = [];
export default { init: function (t) { sent.push("${name}:" + t + ":" + document$1.readyState); }, sent: function () { return sent; } };`;
const ANYWHERE: Record<string, string> = {
  'next-native.config.json': JSON.stringify({ dom: { browser: ['acme-analytics'] } }),
  'node_modules/mixpanel-browser/package.json': '{"name":"mixpanel-browser","version":"2.79.0","main":"dist/mixpanel.cjs.js","module":"dist/mixpanel.module.js"}',
  'node_modules/mixpanel-browser/dist/mixpanel.module.js': sdkShape('mixpanel'),
  'node_modules/acme-analytics/package.json': '{"name":"acme-analytics","version":"1.0.0","type":"module","main":"index.js"}',
  'node_modules/acme-analytics/index.js': sdkShape('acme'),
  'node_modules/ui-lib/package.json': '{"name":"ui-lib","version":"1.0.0","type":"module","main":"index.js"}',
  'node_modules/ui-lib/index.js': 'export const canUseDOM = !!(typeof window !== "undefined" && window.document && window.document.createElement);',
  'lib/analytics.ts': 'import mixpanel from "mixpanel-browser";\nimport acme from "acme-analytics";\nexport function start() { mixpanel.init("t1"); acme.init("t2"); return mixpanel.sent().concat(acme.sent()); }',
  'app/page.tsx': '"use client";\nimport { start } from "../lib/analytics";\nimport { canUseDOM } from "ui-lib";\nconst sent = start().join(" ");\nexport default function Page() { return <p>{sent + " ui " + canUseDOM + " island " + typeof document}</p>; }',
};
for (const mode of ['release', 'dev'] as const) {
  test(`an analytics SDK package sees the browser window wherever it is imported, a UI package does not (${mode})`, async () => {
    const dir = project('anywhere-' + mode, ANYWHERE);
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web, [], 'the page stays native (MAIN: a web island, mixpanel-browser uses .getContext, .createTextNode)');
    const scenario = path.join(dir, 'anywhere.js');
    fs.writeFileSync(scenario, `globalThis.__scenario = [{ name: "mount", run: function () {
  __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {}, segments: [], screen: 1 }), 1);
  __nnMountIsland(-1, "[project]/app/page.tsx", "default", "{}", 1);
} }, { name: "text", run: function () { nn.check(nn.text(-1) === "mixpanel:t1:complete acme:t2:complete ui false island undefined", nn.text(-1)); } }];`);
    const s = runScenario(outFile, scenario);
    assert.ok(s.ok, s.output);
    assert.doesNotMatch(s.output, /EXCEPTION|js ERROR/, s.output);
  });
}

// analytics-sdk-anywhere-fix (skeptic §3, §4): Datadog's SDK reads the document through its own helper package
// (@datadog/js-core: `globalObject = globalThis`; unbound, dev's island `document` trap threw inside Datadog's monitor
// and nothing was sent); the app's own SDK named in `dom.browser` is installed as a link (an npm workspace, a `file:`
// dependency, `npm link`: Rolldown resolves it, the id has no node_modules/@acme/analytics); an entry that matches no
// module is said.
const LINKED: Record<string, string> = {
  'next-native.config.json': JSON.stringify({ dom: { browser: ['@acme/analytics', 'acme-typo'] } }),
  'node_modules/@datadog/js-core/package.json': '{"name":"@datadog/js-core","version":"7.19.0","type":"module","main":"index.js"}',
  'node_modules/@datadog/js-core/index.js': 'export const globalObject = globalThis;\nexport const readyState = () => globalObject.document.readyState;',
  'node_modules/@datadog/browser-rum/package.json': '{"name":"@datadog/browser-rum","version":"7.19.0","type":"module","main":"index.js"}',
  'node_modules/@datadog/browser-rum/index.js': 'import { readyState } from "@datadog/js-core";\nexport const datadogRum = { init: function () { return "datadog:" + readyState(); } };',
  'packages/acme/package.json': '{"name":"@acme/analytics","version":"1.0.0","type":"module","main":"index.js"}',
  'packages/acme/index.js': sdkShape('acme'),
  'lib/analytics.ts': 'import { datadogRum } from "@datadog/browser-rum";\nimport acme from "@acme/analytics";\nexport function start() { return datadogRum.init() + " " + (acme.init("t"), acme.sent().join(" ")); }',
  'app/page.tsx': '"use client";\nimport { useState } from "react";\nimport { start } from "../lib/analytics";\nexport default function Page() { const [sent] = useState(start); return <p>{sent + " island " + typeof document}</p>; }',
};
for (const mode of ['release', 'dev'] as const) {
  test(`a vendor's own helper package and a linked dom.browser package see the browser window; an unmatched entry is said (${mode})`, async () => {
    const dir = project('linked-' + mode, LINKED);
    fs.mkdirSync(path.join(dir, 'node_modules/@acme'));
    fs.symlinkSync(path.join(dir, 'packages/acme'), path.join(dir, 'node_modules/@acme/analytics'));
    const outFile = path.join(dir, 'out/islands.js');
    const warn = console.warn, warned: string[] = [];
    console.warn = (...a: unknown[]) => { warned.push(a.join(' ')); };
    let r;
    try { r = await buildIslands({ projectDir: dir, outFile, mode }); } finally { console.warn = warn; }
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web, [], 'the page stays native (MAIN: the linked package\'s DOM uses made it a web island)');
    assert.deepEqual(warned.filter((w) => w.includes('dom.browser')), ['next-native: dom.browser names "acme-typo", but no module of that package is in the islands bundle: nothing sees the browser window for it (is it installed and imported by a client component? next-native.config.json)']);
    const scenario = path.join(dir, 'linked.js');
    fs.writeFileSync(scenario, `globalThis.__scenario = [{ name: "mount", run: function () {
  __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {}, segments: [], screen: 1 }), 1);
  __nnMountIsland(-1, "[project]/app/page.tsx", "default", "{}", 1);
} }, { name: "text", run: function () { nn.check(nn.text(-1) === "datadog:complete acme:t:complete island undefined", nn.text(-1)); } }];`);
    const s = runScenario(outFile, scenario);
    assert.ok(s.ok, s.output);
    assert.doesNotMatch(s.output, /EXCEPTION|js ERROR/, s.output);
  });
}

// analytics-sdk-anywhere-fix (skeptic §2): LogRocket reads a bare DOM interface as it loads
// (`HTMLScriptElement.supports`), which no binding gives: listed, its importer was native in release and empty, and
// dev's islands.js stopped at its top level (nothing mounted). Unlisted, the importer is a build-time web island again.
const LOGROCKET: Record<string, string> = {
  'node_modules/logrocket/package.json': '{"name":"logrocket","version":"12.5.0","main":"dist/build.umd.js"}',
  'node_modules/logrocket/dist/build.umd.js': 'var legacy = typeof window !== "undefined" && !("supports" in HTMLScriptElement);\nvar s = document.createElement("script");\nmodule.exports = { init: function () { if (!legacy) document.head.appendChild(s); } };',
  'app/page.tsx': '"use client";\nimport { useEffect } from "react";\nimport LogRocket from "logrocket";\nexport default function Page() { useEffect(() => { LogRocket.init("app/id"); }, []); return <p>logrocket</p>; }',
  'app/other.tsx': '"use client";\nexport default function Other() { return <p>native</p>; }',
};
for (const mode of ['release', 'dev'] as const) {
  test(`a LogRocket page is a build-time web island and the bundle loads (${mode})`, async () => {
    const dir = project('logrocket-' + mode, LOGROCKET);
    fs.writeFileSync(path.join(dir, '.next/server/app/page_client-reference-manifest.js'), 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n' +
      'globalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"[project]/app/page.tsx":{"id":"1"},"[project]/app/other.tsx":{"id":"2"}}};');
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web.map((w) => w.key), ['[project]/app/page.tsx'], JSON.stringify(r.web));
    const scenario = path.join(dir, 'logrocket.js');
    fs.writeFileSync(scenario, `globalThis.__scenario = [{ name: "mount", run: function () {
  __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {}, segments: [], screen: 1 }), 1);
  __nnMountIsland(-1, "[project]/app/other.tsx", "default", "{}", 1);
} }, { name: "text", run: function () { nn.check(nn.text(-1) === "native", nn.text(-1)); } }];`);
    const s = runScenario(outFile, scenario);
    assert.ok(s.ok, s.output);
    assert.doesNotMatch(s.output, /EXCEPTION/, s.output);
  });
}

test('dom.browser: one name as a string is that name, not its parts', () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'config-'));
  fs.writeFileSync(path.join(dir, 'next-native.config.json'), '{"dom":{"browser":"@acme/analytics"}}');
  assert.deepEqual(readConfig(dir).dom.browser, ['@acme/analytics']);
});

// the names a module declares itself, from the parse: each of these failed the islands build ("Identifier 'window' has
// already been declared"); a nested declaration or a TypeScript `declare` cost the module its binding
const DECLARED: Record<string, string> = {
  'lib/gw.js': 'export default globalThis;',
  'lib/globals.js': 'export const document = globalThis.document; export const window = globalThis;',
  'lib/a.js': 'import window from "./gw.js";\nexport const a = typeof window.document;',
  'lib/b.js': 'import { document, window } from "./globals.js";\nexport const b = typeof document + " " + typeof window;',
  'lib/c.js': 'const { document } = window;\nexport const c = typeof document;',
  'lib/d.js': 'const win = window, document = win.document;\nexport const d = typeof document;',
  'lib/e.js': 'export function self() { return 1; }\nexport const e = typeof window.document;',
  'lib/f.js': 'export function f() { const document = { x: 1 }; return document.x; }\nexport const g = document.readyState;',
  'lib/h.ts': 'declare const window: any;\nexport const h: string = typeof window.document;',
  'instrumentation-client.ts': `import { a } from "./lib/a.js"; import { b } from "./lib/b.js"; import { c } from "./lib/c.js";
import { d } from "./lib/d.js"; import { e } from "./lib/e.js"; import { f, g } from "./lib/f.js"; import { h } from "./lib/h.ts";
(globalThis as any).__declared = [a, b, c, d, e, f(), g, h];`,
  'app/page.tsx': '"use client";\nexport default function Page() { return <p>{JSON.stringify((globalThis as any).__declared)}</p>; }',
};
for (const mode of ['release', 'dev'] as const) {
  test(`a module's own top-level window / document / self keep theirs, the rest bind (${mode})`, async () => {
    const dir = project('declared-' + mode, DECLARED);
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    const scenario = path.join(dir, 'declared.js');
    fs.writeFileSync(scenario, `globalThis.__scenario = [{ name: "declared", run: function () {
  var got = JSON.stringify(globalThis.__declared);
  nn.check(got === JSON.stringify(["object", "object object", "object", "object", "object", 1, "complete", "object"]), "what each module saw: " + got);
} }];`);
    const s = runScenario(outFile, scenario);
    assert.ok(s.ok, s.output);
  });
}

test('browserBindings: a module\'s own top-level declarations keep theirs', () => {
  const all = 'var document = __nnBrowserDocument, window = __nnBrowserWindow, self = __nnBrowserWindow, globalThis = __nnBrowserWindow;';
  assert.equal(browserBindings('x'), all);
  assert.equal(browserBindings('const self = this; let document = 1;'), 'var window = __nnBrowserWindow, globalThis = __nnBrowserWindow;');
  assert.equal(browserBindings('obj.const document'), all);
  assert.equal(browserBindings('import window from "./gw.js"; export function self() {}'), 'var document = __nnBrowserDocument, globalThis = __nnBrowserWindow;');
  assert.equal(browserBindings('const [a, ...window] = b; const { x: { document } } = y;'), 'var self = __nnBrowserWindow, globalThis = __nnBrowserWindow;');
  assert.equal(browserBindings('function f() { const document = 1; } if (x) { let window; }'), all, 'nested: the module binds');
  assert.equal(browserBindings('declare const window: any; import type { document } from "x";', 'a.ts'), all, 'type-only: the module binds');
});

test('a failed dev scan reports the broken module without publishing an empty island graph', async () => {
  const dir = project('bad-scan', { 'app/page.tsx': '"use client"; export default function Bad(){ return <p> }' });
  let published = false;
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode: 'dev', watch: true,
    onWeb: () => { published = true; } });
  try {
    assert.equal(r.ok, false);
    assert.match(r.error ?? '', /page\.tsx/);
    assert.equal(published, false);
  } finally { await r.close?.(); }
});

test('dom.browser accepts local files and can opt a default SDK out', async () => {
  const { browserPackage } = await import('../instrumentation.ts');
  const dir = project('browser-paths', { 'lib/metrics.ts': 'export const present = !!window.document' });
  const sdk = path.join(dir, 'node_modules/@sentry/core/index.js');
  assert.equal(browserPackage([], dir)(sdk), true);
  assert.equal(browserPackage(['!@sentry/core'], dir)(sdk), false);
  for (const spec of ['lib/metrics', './lib/metrics.ts'])
    assert.equal(browserPackage([spec], dir)(path.join(dir, 'lib/metrics.ts')), true);
});

test('explicit dom.web wins even for an optional package with no DOM calls', async () => {
  const dir = project('forced', {
    'next-native.config.json': JSON.stringify({ dom: { web: ['react-hook-form'] } }),
    'node_modules/react-hook-form/package.json': '{"name":"react-hook-form","main":"index.js"}',
    'node_modules/react-hook-form/index.js': 'export const useForm = () => 42',
    'app/page.tsx': '"use client"; import {useForm} from "react-hook-form"; export default function Page(){return <p>{useForm()}</p>}',
  });
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.equal(r.web.length, 1);
});

test('a provider cannot guard a module initializer with an effect guard', async () => {
  const dir = project('eager-effect', {
    'lib/metrics.js': 'const canvas=document.createElement("canvas"); export function start(){return canvas.getContext("2d")}',
    'app/page.tsx': '"use client"; import {useEffect} from "react"; import {start} from "../lib/metrics"; export default function Provider({children}){useEffect(()=>{start()},[]);return children}',
  });
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.ok(r.web.length, 'the initializer must be covered before useEffect can run');
});

test('throwing without document requires a web island even when the guarded code folds away', async () => {
  const dir = project('throws', {
    'lib/parse.js': 'export function parse(){if(typeof document==="undefined") throw Error("unsafe"); return document.createElement("template")}',
    'app/page.tsx': '"use client"; import {parse} from "../lib/parse"; export default function Page(){return <p>{parse().tagName}</p>}',
  });
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.equal(r.web.length, 1);
});

for (const mode of ['dev', 'release'] as const) {
  test('readiness on an alias preserves a required form DOM (' + mode + ')', async () => {
    const dir = project('alias-form', {
      'app/page.tsx': `"use client";
        const doc = window.document;
        const ready = doc.readyState;
        export default function Page() {
          const input = doc.createElement("input");
          return <p>{ready + input.checkValidity()}</p>;
        }`,
      'scenario.js': `globalThis.__scenario = [{name:"mount",run(){
        __nnMountIsland(-1,"[project]/app/page.tsx","default","{}");
        nn.check(!!nn.find(-1,n=>n.tag==="nn-web"),"expected a web host for form validation");
      }}]`,
    });
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    const s = runScenario(outFile, path.join(dir, 'scenario.js'));
    assert.ok(s.ok && s.commits > 0, s.output);
    assert.equal(r.web.length, 1);
  });

  test('provider eager readiness, DOM listener and portal spellings (' + mode + ')', async () => {
    const dir = project('audit-provider', {
      'lib/metrics.js': 'const doc=window.document; const state=doc.readyState; export function start(){ const event="wheel"; window.addEventListener(event,()=>{}); return state; }',
      'app/page.tsx': `"use client"; import {start} from "../lib/metrics"; import {useEffect} from "react";
        import {createPortal as portal} from "react-dom"; import * as DOM from "react-dom";
        function A(){if(typeof document==="undefined") return "SSR"; return portal(<p>A</p>, document.body)}
        function B(){if(typeof document==="undefined") return "SSR"; return DOM.createPortal(<p>B</p>, document.body)}
        export default function Provider({children}){ useEffect(()=>{globalThis.saw=start()},[]);return <>{children}<A/><B/></> }`,
      'scenario.js': `globalThis.__scenario = [{name:"mount",run(){
        __nnSetRoute(JSON.stringify({pathname:"/",search:"",params:{},segments:[],screen:1}),1);
        __nnMountIsland(-1,"[project]/app/page.tsx","default",JSON.stringify({children:"child"}),1)
      },drain:200},{name:"inspect",run(){
        console.warn("PROBE "+JSON.stringify([nn.text(nn.tree(-1)),globalThis.saw,__test.mutations().filter(x=>x.startsWith("target ")).length]));
      }}]`,
    });
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web, []);
    const s = runScenario(outFile, path.join(dir, 'scenario.js'));
    assert.match(s.output, /PROBE \["child","complete",2\]/);
    assert.match(s.output, /wheel.*Controls relying/);
    assert.match(s.output, mode === 'dev' ? /\[native compatibility\] app\/page.tsx#default/ : /"event":"next-native.compatibility","module":"lib\/metrics.js"/);
    const { checkApp } = await import('../check.ts');
    const check = await checkApp(dir);
    assert.ok(check.findings.some(f => f.what.includes('lib/metrics.js') && f.what.includes('#default') && f.fix.includes('use web')), JSON.stringify(check.notes));
  });
}
