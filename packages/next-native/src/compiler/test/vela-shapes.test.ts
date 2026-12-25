// vela-trial-gaps: a real Turborepo app's root layout (Vela's apps/mais-vela, 2026-11-21) wraps every page in
// analytics providers that render their children and touch the DOM only in an effect (Microsoft Clarity's snippet:
// document.createElement / getElementsByTagName; a provider injecting a <script>). The DOM scan made each a web island,
// so the whole app became one WebView (9189 px, blank). They stay native now: their effects run against what islands
// have and stop at known DOM gaps, with one dev warning naming the file. Components that render an element of
// their own and draw it in an effect (a <canvas>), and providers that portal in render, stay web islands.
// Also @vercel/analytics' <Analytics /> (the runtime shim) in a dev bundle, where `document` throws once armed.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/vela-shapes.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkApp } from '../check.ts';
import { hostlessEffects } from '../dom-exports.ts';
import { buildIslands } from '../index.ts';
import { guardedNote } from '../islands.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-vela-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const CLARITY = `"use client";
import { useEffect } from "react";
// Microsoft Clarity's install snippet, as an app types it into a provider
function initClarity(id: string) {
  (function (c: any, l: Document, a: string, r: string, i: string) {
    c[a] = c[a] || function (...args: unknown[]) { (c[a].q = c[a].q || []).push(args); };
    const t = l.createElement(r) as HTMLScriptElement;
    t.async = true;
    t.src = "https://www.clarity.ms/tag/" + i;
    const y = l.getElementsByTagName(r)[0];
    y?.parentNode?.insertBefore(t, y);
  })(window, document, "clarity", "script", id);
}
export function ClarityProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    const apply = () => initClarity("abc");
    window.addEventListener("cookie-consent-update", apply);
    console.warn("PT clarity listening");
    apply();
    console.warn("PT clarity injected");
    return () => window.removeEventListener("cookie-consent-update", apply);
  }, []);
  return <>{children}</>;
}
`;
const FILES: Record<string, string> = {
  'package.json': '{"name":"vela-shapes","private":true}',
  'app/providers/clarity.tsx': CLARITY,
  // renders nothing, injects a script (gtag / Segment's snippet shape)
  'app/providers/head-script.tsx': `"use client";
import * as React from "react";
export default function HeadScript() {
  React.useEffect(() => { const s = document.createElement("script"); s.src = "https://example.com/a.js"; document.head.appendChild(s); }, []);
  return null;
}
`,
  // a context provider; the effect bound to a name first (React Compiler's output shape)
  'app/providers/context.tsx': `"use client";
import { createContext, useEffect } from "react";
const Ctx = createContext(0);
export function CtxProvider({ children }: { children: React.ReactNode }) {
  let t0;
  t0 = () => {
    console.warn("PT root classes " + document.documentElement.getElementsByClassName("x").length);
    document.getElementsByClassName("x");
  };
  useEffect(t0, []);
  return <Ctx.Provider value={1}>{children}</Ctx.Provider>;
}
`,
  // controls: an element drawn in an effect, a portal in render (into a page element: one into document.body is native
  // since chartlib-native)
  'app/chart.tsx': `"use client";
import { useEffect, useRef } from "react";
export default function Chart() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => { ref.current!.getContext("2d"); }, []);
  return <canvas ref={ref} />;
}
`,
  'app/providers/portal.tsx': `"use client";
import { createPortal } from "react-dom";
export function PortalProvider({ children }: { children: React.ReactNode }) { return createPortal(children, document.body.lastElementChild!); }
`,
  // posthog-js' init as its dist has it: a scroll-depth listener unless disable_scroll_properties
  'node_modules/posthog-js/package.json': JSON.stringify({ name: 'posthog-js', version: '1.303.1', module: 'dist/module.js' }),
  'node_modules/posthog-js/dist/module.js': 'class P { init(k, c) { this.config = { disable_scroll_properties: false, ...c }; this.config.disable_scroll_properties||(console.warn("PT posthog scroll listener"), window.addEventListener("scroll", () => window.document.documentElement.scrollTop)); return this; } }\nexport default new P();\n',
  'app/providers/posthog.tsx': `"use client";
import { useMemo } from "react";
import posthog from "posthog-js";
export function PostHogClientProvider({ children }: { children: React.ReactNode }) {
  useMemo(() => posthog.init("phc_x", {}), []);
  return <>{children}</>;
}
`,
  // the package as installed (its own <script> injection; the islands bundle has the runtime's shim)
  'node_modules/@vercel/analytics/package.json': JSON.stringify({ name: '@vercel/analytics', version: '1.4.1', type: 'module', exports: { '.': './dist/index.mjs', './react': './dist/react/index.mjs' } }),
  'node_modules/@vercel/analytics/dist/index.mjs': `export function inject() { const s = document.createElement("script"); document.head.appendChild(s); }\n`,
  'node_modules/@vercel/analytics/dist/react/index.mjs': `"use client";\nexport function Analytics() { const s = document.createElement("script"); document.head.appendChild(s); return null; }\n`,
};
const KEYS = ['app/providers/posthog.tsx', 'app/providers/clarity.tsx', 'app/providers/head-script.tsx', 'app/providers/context.tsx', 'app/chart.tsx', 'app/providers/portal.tsx',
  'node_modules/@vercel/analytics/dist/react/index.mjs'].map((f) => `[project]/${f}`);

function project(extra: Record<string, string> = {}): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.mkdirSync(path.join(dir, 'node_modules'));
  for (const e of fs.readdirSync(path.join(REPO, 'node_modules'))) if (e !== '.bin') fs.symlinkSync(path.join(REPO, 'node_modules', e), path.join(dir, 'node_modules', e));
  const manifest = 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n'
    + `globalThis.__RSC_MANIFEST["/page"] = {"clientModules":{${KEYS.map((k, i) => `"${k}":{"id":"${i}"}`).join(',')}}};`;
  for (const [file, src] of Object.entries({ ...FILES, ...extra, '.next/server/app/page_client-reference-manifest.js': manifest,
    '.next/dev/server/app/page_client-reference-manifest.js': manifest })) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

const SCENARIO = `var K = function (f) { return "[project]/" + f; };
var slot = function (at) { return JSON.stringify({ children: { $nnSlot: at, islands: [] } }); };
globalThis.__scenario = [
  { name: "providers", run: function () {
    __nnMountIsland(-1, K("app/providers/clarity.tsx"), "ClarityProvider", slot(-2));
    __nnMountIsland(-3, K("app/providers/head-script.tsx"), "default", "{}");
    __nnMountIsland(-4, K("app/providers/context.tsx"), "CtxProvider", slot(-5));
    __nnMountIsland(-6, K("node_modules/@vercel/analytics/dist/react/index.mjs"), "Analytics", "{}");
    __nnMountIsland(-7, K("app/providers/posthog.tsx"), "PostHogClientProvider", slot(-8));
  } },
  { name: "trees", run: function () {
    console.warn("PT trees " + JSON.stringify([-1, -3, -4, -6].map(function (r) { return JSON.stringify(nn.tree(r)).indexOf("nn-web") >= 0 ? "web" : "native"; })));
    console.warn("PT slots " + [-1, -4].map(function (r) { return JSON.stringify(nn.tree(r)).indexOf("nn-slot") >= 0; }).join(","));
  } },
];
`;

for (const mode of ['release', 'dev'] as const) {
  test(`${mode}: root providers with DOM only in effects stay native around their children; their effects stop at known DOM gaps`, async () => {
    const dir = project();
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    // MAIN: clarity, head-script and context were web islands too
    assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/chart.tsx', '[project]/app/providers/portal.tsx'], JSON.stringify(r.web.map((m) => m.why)));
    // vela-trial-gaps-2: the build names them (MAIN: a release build said nothing; only `next-native check` listed them)
    assert.deepEqual(Object.keys(r.guarded ?? {}), ['app/providers/clarity.tsx', 'app/providers/context.tsx', 'app/providers/head-script.tsx']);
    assert.match(guardedNote(r), /^native, effects stop at known DOM gaps \(.*\): app\/providers\/clarity\.tsx \(\.getElementsByTagName\), app\/providers\/context\.tsx \(.*\), app\/providers\/head-script\.tsx \(.*\)$/);
    fs.writeFileSync(path.join(dir, 'scenario.js'), SCENARIO);
    const s = runScenario(outFile, path.join(dir, 'scenario.js'));
    assert.match(s.output, /PT trees \["native","native","native","native"\]/, s.output);
    assert.match(s.output, /PT slots true,true/, s.output);
    assert.match(s.output, /PT root classes 0/, s.output);
    assert.match(s.output, /PT clarity listening/, 'the effect ran up to its DOM use');
    // analytics-sdk-anywhere: posthog-js sees the browser window wherever it is imported, so it takes its browser path;
    // its window `scroll` listener is inert (vela-trial-gaps: it threw on every scroll without a document)
    assert.match(s.output, /PT posthog scroll listener/, 'posthog-js: its browser path');
    assert.doesNotMatch(s.output, /PT clarity injected/, 'and stopped there');
    assert.doesNotMatch(s.output, /EXCEPTION|unhandled rejection|js ERROR|needs a DOM|threw natively; it renders as a web island/, s.output); // MAIN, dev: the analytics shim's document read
    const warnings = s.output.split('\n').filter((l) => /an effect threw natively and was skipped/.test(l));
    if (mode === 'dev') {
      assert.equal(warnings.length, 3, s.output); // one per file
      assert.ok(warnings.some((l) => l.includes('app/providers/clarity.tsx') && l.includes('.getElementsByTagName')), warnings.join('\n'));
    } else assert.equal(warnings.length, 0, 'release: silent');
  });
}

test('hostlessEffects: the effects of components that render no element of their own', () => {
  const at = (code: string) => hostlessEffects(code, 'x.tsx').map(([s, e]) => code.slice(s, e));
  assert.deepEqual(at(CLARITY).length, 1);
  assert.deepEqual(at('export function A({ children }) { useEffect(() => { x(); }); return <div>{children}</div>; }'), [], 'an element of its own');
  assert.deepEqual(at('export const A = ({ children }) => { React.useLayoutEffect(() => y()); return jsx(Fragment, { children }); };'), ['() => y()']);
  assert.deepEqual(at('export const A = memo(function A({ children }) { (0, r.useEffect)(function () { z(); }); return jsx("span", { children }); });'), [], 'compiled host element');
  assert.deepEqual(at('function lower() { useEffect(() => w()); return null; }'), [], 'no component');
});

test('config aliases apply to a Server Component\'s client reference into a package (the root layout\'s <Analytics />)', async () => {
  const dir = project({
    'next-native.config.json': JSON.stringify({ aliases: { '@vercel/analytics/react': './app/analytics.native.tsx' } }),
    'app/analytics.native.tsx': 'export function Analytics() { return <p>PT native analytics</p>; }\n',
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  fs.writeFileSync(path.join(dir, 'scenario.js'), `globalThis.__scenario = [{ name: "mount", run: function () {
    __nnMountIsland(-1, "[project]/node_modules/@vercel/analytics/dist/react/index.mjs", "Analytics", "{}");
  } }, { name: "text", run: function () { console.warn("PT text " + nn.text(-1)); } }];`);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.match(s.output, /PT text PT native analytics/, s.output); // MAIN: the runtime's shim (no text)
});

test('next-native check names such providers (native, effect stops at a known DOM gap), not as web islands', async () => {
  const dir = project();
  const r = await checkApp(dir, { all: true });
  const effects = r.findings.filter((f) => f.what.includes('in an effect of a component that renders no element of its own')).map((f) => f.file).sort();
  assert.deepEqual(effects, ['app/providers/clarity.tsx', 'app/providers/context.tsx', 'app/providers/head-script.tsx']);
  assert.ok(!r.findings.some((f) => /^app\/providers\/(clarity|context|head-script)/.test(f.file) && /in a web island/.test(f.consequence)), JSON.stringify(r.findings.map((f) => [f.file, f.what])));
});

// vela-trial-gaps skeptic: a leaf component whose element is a wrapper's, a local component's or a variable tag's and
// whose effect draws into it through a ref renders an element of its own (MAIN 3708843b: native and empty); and a
// package only a provider's effect calls still loads natively, so its module code counts (mixpanel-browser 2.86.0 calls
// document.addEventListener at import: MAIN's dev bundle stopped in its global code, release logged an island error).
// analytics-sdk-anywhere: an analytics SDK package (mixpanel-browser) sees the browser window wherever it is imported,
// so its provider stays native and its events go out (MAIN: a web island).
const SHAPES: Record<string, string> = {
  'app/card.tsx': `export function Card({ ref, ...p }: any) { return <div ref={ref} {...p} />; }\n`,
  'app/s1-wrapper.tsx': `"use client";
import { useEffect, useRef } from "react";
import { Card } from "./card";
export default function Spark() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const c = document.createElement("canvas"); ref.current!.appendChild(c); c.getContext("2d")!.fillRect(0, 0, 10, 10); }, []);
  return <Card ref={ref} />;
}
`,
  'app/s2-poly.tsx': `"use client";
import { useEffect, useRef } from "react";
export default function Rich({ as: Tag = "div", html = "<b>bold</b>" }: any) {
  const ref = useRef<any>(null);
  useEffect(() => { ref.current.innerHTML = html; }, [html]);
  return <Tag ref={ref} />;
}
`,
  'app/s3-local.tsx': `"use client";
import { useEffect, useRef } from "react";
function Canvas(props: any) { return <canvas {...props} />; }
export default function Chart() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => { ref.current!.getContext("2d")!.fillRect(0, 0, 10, 10); }, []);
  return <Canvas ref={ref} width={100} height={50} />;
}
`,
  'node_modules/dom-lib/package.json': JSON.stringify({ name: 'dom-lib', version: '1.0.0', type: 'module', exports: { '.': './index.js' } }),
  'node_modules/dom-lib/index.js': `export function play(el) { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); el.appendChild(s); return s; }\n`,
  'app/s4-lib.tsx': `"use client";
import { useEffect, useRef } from "react";
import { play } from "dom-lib";
import { Card } from "./card";
export default function Anim() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { play(ref.current); }, []);
  return <Card ref={ref} />;
}
`,
  'app/s5-comp.tsx': `"use client";
import { useEffect, useRef } from "react";
export default function Meter({ asChild = false }: any) {
  const Comp: any = asChild ? "span" : "canvas";
  const ref = useRef<any>(null);
  useEffect(() => { ref.current.getContext("2d").fillRect(0, 0, 4, 4); }, []);
  return <Comp ref={ref} />;
}
`,
  // mixpanel-browser 2.86.0's module build, shortened: its bundled rrweb's Array.from check (a clean iframe's) and
  // init_as_module -> add_dom_loaded_handler, both at import
  'node_modules/mixpanel-browser/package.json': JSON.stringify({ name: 'mixpanel-browser', version: '2.86.0', main: 'dist/mixpanel.cjs.js', module: 'dist/mixpanel.module.js' }),
  'node_modules/mixpanel-browser/dist/mixpanel.module.js': `var win = typeof window === "undefined" ? { navigator: {} } : window;
var document$1 = win.document;
if (Array.from([1], function (x) { return x * 2; })[0] !== 2) { var cleanFrame = document.createElement("iframe"); document.body.appendChild(cleanFrame); Array.from = cleanFrame.contentWindow.Array.from; }
var add_dom_loaded_handler = function () { function h() {} document$1.addEventListener("DOMContentLoaded", h, false); win.addEventListener("load", h, true); };
function MixpanelLib() {}
MixpanelLib.prototype.init = function (token) { this.token = token; };
MixpanelLib.prototype.track = function (e) { console.warn("PT mixpanel " + this.token + " " + e + " " + typeof document$1.addEventListener); };
function init_as_module() { var m = new MixpanelLib(); add_dom_loaded_handler(); return m; }
var mixpanel = init_as_module();
export { mixpanel as default };
`,
  'app/providers/mixpanel.tsx': `"use client";
import { useEffect } from "react";
import mixpanel from "mixpanel-browser";
export function MixpanelProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => { mixpanel.init("tok"); mixpanel.track("opened"); }, []);
  return <>{children}</>;
}
`,
};
const SHAPE_KEYS = ['app/s1-wrapper.tsx', 'app/s2-poly.tsx', 'app/s3-local.tsx', 'app/s4-lib.tsx', 'app/s5-comp.tsx', 'app/providers/mixpanel.tsx'];

for (const mode of ['release', 'dev'] as const) {
  test(`${mode}: components drawing into a wrapper's / variable tag's element through a ref stay web islands; a provider whose effect calls mixpanel-browser is native`, async () => {
    const dir = project(SHAPES);
    fs.appendFileSync(path.join(dir, '.next/server/app/page_client-reference-manifest.js'), `\nObject.assign(globalThis.__RSC_MANIFEST["/page"].clientModules, ${JSON.stringify(Object.fromEntries(SHAPE_KEYS.map((k, i) => [`[project]/${k}`, { id: String(100 + i) }])))});`);
    fs.copyFileSync(path.join(dir, '.next/server/app/page_client-reference-manifest.js'), path.join(dir, '.next/dev/server/app/page_client-reference-manifest.js'));
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    const web = r.web.map((m) => m.key.replace('[project]/', ''));
    // MAIN: none of the six (the Vela providers stay native beside them)
    for (const k of SHAPE_KEYS.slice(0, -1)) assert.ok(web.includes(k), `${k} should be a web island: ${JSON.stringify(web)}`);
    assert.deepEqual(web.filter((k) => !SHAPE_KEYS.includes(k)), ['app/chart.tsx', 'app/providers/portal.tsx']);
    assert.ok(!web.includes('app/providers/mixpanel.tsx'), 'the mixpanel provider is native (MAIN: a web island)');
    fs.writeFileSync(path.join(dir, 'scenario.js'), SCENARIO.replace('  { name: "trees"', `  { name: "mixpanel", run: function () { __nnMountIsland(-9, K("app/providers/mixpanel.tsx"), "MixpanelProvider", slot(-10)); } },
  { name: "mixpanel tree", run: function () { console.warn("PT mixpanel tree " + (JSON.stringify(nn.tree(-9)).indexOf("nn-web") >= 0 ? "web" : "native")); } },
  { name: "trees"`));
    const s = runScenario(outFile, path.join(dir, 'scenario.js'));
    assert.match(s.output, /PT trees \["native","native","native","native"\]/, s.output);
    assert.match(s.output, /PT mixpanel tok opened function/, s.output); // its effect ran, with the browser document
    assert.match(s.output, /PT mixpanel tree native/, s.output);
    assert.doesNotMatch(s.output, /EXCEPTION|unhandled rejection|js ERROR/, s.output); // MAIN, dev: document$1.addEventListener in the global code
  });
}

test('hostlessEffects: a component that hands a ref to what it renders keeps its effects', () => {
  const at = (code: string) => hostlessEffects(code, 'x.tsx').map(([s, e]) => code.slice(s, e));
  assert.deepEqual(at('export function A() { const r = useRef(); useEffect(() => draw(r.current)); return <Card ref={r} />; }'), []);
  assert.deepEqual(at('export function A({ as: T = "div" }) { const r = useRef(); useEffect(() => draw(r.current)); return <T ref={r} />; }'), []);
  assert.deepEqual(at('export const A = () => { const r = useRef(); useEffect(() => draw(r.current)); return jsx(Card, { ref: r }); };'), [], 'compiled');
  assert.deepEqual(at('export const A = () => { const ref = useRef(); useEffect(() => draw(ref.current)); return _jsx(Comp, { ref, x: 1 }); };'), [], 'shorthand');
  assert.deepEqual(at('export function A({ children }) { const done = useRef(false); useEffect(() => { done.current = true; init(); }); return <>{children}</>; }'), ['() => { done.current = true; init(); }'], 'a ref only as a flag');
});

// vela-trial-gaps-2: the guard follows a guarded effect into what it leaves behind. Vela's Clarity provider on a first
// launch (no consent stored) only adds a listener; the banner's "cookie-consent-update" event later runs the snippet,
// which threw out of the listener (MAIN: uncaught, the dev overlay). @amplitude/analytics-browser 2.49.4 reads
// `document` in a step of tslib's __awaiter after its first await, @segment/analytics-next in a promise its effect drops
// (MAIN: an unhandled rejection per launch). Both are skipped now, with one dev warning per file; release is silent. A
// rejection outside any guard is still reported, and the listener goes with the effect's cleanup.
const TSLIB_AWAITER = `var __awaiter = function (thisArg, _arguments, P, generator) {
  function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
  return new (P || (P = Promise))(function (resolve, reject) {
    function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
    function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
    function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
    step((generator = generator.apply(thisArg, _arguments || [])).next());
  });
};`;
const LATER: Record<string, string> = {
  'app/providers/consent.tsx': `"use client";
import { useEffect } from "react";
let initialized = false;
function initClarity(id: string) {
  if (initialized) return;
  (function (c: any, l: Document, a: string, r: string, i: string) {
    c[a] = c[a] || function (...args: unknown[]) { (c[a].q = c[a].q || []).push(args); };
    const t = l.createElement(r) as HTMLScriptElement;
    t.src = "https://www.clarity.ms/tag/" + i;
    const y = l.getElementsByTagName(r)[0];
    y?.parentNode?.insertBefore(t, y);
  })(window, document, "clarity", "script", id);
  initialized = true;
}
export function ConsentClarity({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    const applyConsent = () => { console.warn("PT consent check"); if (localStorage.getItem("cookie-consent") === "all") initClarity("abc"); };
    applyConsent();
    window.addEventListener("cookie-consent-update", applyConsent);
    return () => window.removeEventListener("cookie-consent-update", applyConsent);
  }, []);
  return <>{children}</>;
}
`,
  // @amplitude/analytics-browser's shape: its init is a tslib __awaiter whose step after the first await reads document
  'node_modules/amp-shape/package.json': JSON.stringify({ name: 'amp-shape', version: '1.0.0', type: 'module', exports: { '.': './index.js' } }),
  'node_modules/amp-shape/index.js': `${TSLIB_AWAITER}
export function init(key) {
  return { promise: __awaiter(this, void 0, void 0, function* () { yield Promise.resolve(key); console.warn("PT amp after await"); return document.readyState; }) };
}
`,
  // a plain .then chain the effect drops (@segment/analytics-next's loader shape)
  'node_modules/seg-shape/package.json': JSON.stringify({ name: 'seg-shape', version: '1.0.0', type: 'module', exports: { '.': './index.js' } }),
  'node_modules/seg-shape/index.js': `export function load(key) { return Promise.resolve(key).then(function () { return 1; }).then(function () { console.warn("PT seg then"); return document.querySelectorAll("script"); }); }\n`,
  'app/providers/amp.tsx': `"use client";
import { useEffect } from "react";
import * as amplitude from "amp-shape";
import { load } from "seg-shape";
export function AmpProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => { amplitude.init("k"); load("w"); }, []);
  return <>{children}</>;
}
`,
  // the same listener added under the guard and outside it is one listener, as in Chrome (vela-trial-gaps-2 skeptic
  // §2.1: MAIN ran it twice per event): a timer's re-add after the effect's, and the effect's re-add of one the app had
  'app/providers/dup.tsx': `"use client";
import { useEffect } from "react";
const appError = () => {
  Promise.resolve().then(() => { throw new Error("PT app promise"); });
  throw new TypeError("PT app listener");
};
const shared = () => console.warn("PT shared called");
export function DupProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    window.addEventListener("pt-app", appError);
    window.addEventListener("pt-dup", shared);
    setTimeout(() => window.addEventListener("pt-dup", shared), 0);
    window.addEventListener("pt-dup2", (globalThis as any).__ptShared2);
    if ((window as any).__ptNever) document.getElementsByClassName("x");
  }, []);
  return <>{children}</>;
}
`,
};
const LATER_KEYS = ['app/providers/consent.tsx', 'app/providers/amp.tsx', 'app/providers/dup.tsx'];
const LATER_SCENARIO = `var K = function (f) { return "[project]/" + f; };
var slot = function (at) { return JSON.stringify({ children: { $nnSlot: at, islands: [] } }); };
globalThis.__scenario = [
  { name: "first launch: no consent stored", run: function () {
    localStorage.removeItem("cookie-consent");
    globalThis.consent = __nnMountIsland(-1, K("app/providers/consent.tsx"), "ConsentClarity", slot(-2));
    __nnMountIsland(-3, K("app/providers/amp.tsx"), "AmpProvider", slot(-4));
    window.addEventListener("pt-dup2", globalThis.__ptShared2 = function () { console.warn("PT shared2 called"); });
    __nnMountIsland(-5, K("app/providers/dup.tsx"), "DupProvider", slot(-6));
  } },
  { name: "the shared listeners", run: function () {
    window.dispatchEvent(new Event("pt-app"));
    console.warn("PT step dup");
    window.dispatchEvent(new Event("pt-dup"));
    window.dispatchEvent(new Event("pt-dup2"));
  } },
  { name: "removed from outside", run: function () {
    console.warn("PT step dup removed");
    window.removeEventListener("pt-dup2", globalThis.__ptShared2);
    window.dispatchEvent(new Event("pt-dup2"));
  } },
  { name: "trees", run: function () { console.warn("PT trees " + JSON.stringify([-1, -3].map(function (r) { return JSON.stringify(nn.tree(r)).indexOf("nn-web") >= 0 ? "web" : "native"; }))); } },
  { name: "the banner's accept", run: function () {
    localStorage.setItem("cookie-consent", "all");
    window.dispatchEvent(new CustomEvent("cookie-consent-update", { detail: "all" }));
    console.warn("PT dispatched");
  } },
  { name: "unmount", run: function () { __nnUnmountIsland(globalThis.consent); } },
  { name: "the event again", run: function () {
    console.warn("PT after cleanup");
    window.dispatchEvent(new CustomEvent("cookie-consent-update", { detail: "all" }));
  } },
  { name: "control: a rejection outside any guard", run: function () { Promise.reject(new Error("PT control rejection")); } },
];
`;

for (const mode of ['release', 'dev'] as const) {
  test(`${mode}: a provider skips known DOM gaps and reports app errors in listeners and promise callbacks`, async () => {
    const dir = project(LATER);
    fs.appendFileSync(path.join(dir, '.next/server/app/page_client-reference-manifest.js'), `\nObject.assign(globalThis.__RSC_MANIFEST["/page"].clientModules, ${JSON.stringify(Object.fromEntries(LATER_KEYS.map((k, i) => [`[project]/${k}`, { id: String(200 + i) }])))});`);
    fs.copyFileSync(path.join(dir, '.next/server/app/page_client-reference-manifest.js'), path.join(dir, '.next/dev/server/app/page_client-reference-manifest.js'));
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    assert.ok(!r.web.some((m) => LATER_KEYS.includes(m.key.replace('[project]/', ''))), JSON.stringify(r.web.map((m) => m.key)));
    fs.writeFileSync(path.join(dir, 'scenario.js'), LATER_SCENARIO);
    const s = runScenario(outFile, path.join(dir, 'scenario.js'));
    assert.match(s.output, /PT trees \["native","native"\]/, s.output);
    const d0 = s.output.indexOf('PT step dup'), d1 = s.output.indexOf('PT step dup removed');
    assert.ok(d0 >= 0 && d1 > d0, s.output);
    const dup = [s.output.slice(d0, d1), s.output.slice(d1)];
    assert.equal(dup[0]?.match(/PT shared called/g)?.length, 1, `a timer's re-add of the effect's listener: once per event\n${s.output}`);
    assert.equal(dup[0]?.match(/PT shared2 called/g)?.length, 1, `the effect's re-add of the app's listener: once per event\n${s.output}`);
    assert.doesNotMatch(dup[1], /PT shared2 called/, `removed outside the guard: gone\n${s.output}`);
    const [before, afterCleanup] = s.output.split('PT after cleanup');
    // the mount's check (twice in dev: Strict Mode runs effects twice) and the event's; none after the cleanup
    assert.equal(before.match(/PT consent check/g)?.length, mode === 'dev' ? 3 : 2, s.output);
    assert.doesNotMatch(afterCleanup ?? '', /PT consent check/, s.output);
    assert.match(s.output, /PT dispatched/, s.output);
    assert.match(s.output, /PT amp after await/, s.output);
    assert.match(s.output, /PT seg then/, s.output);
    // MAIN: "[uncaught] ReferenceError: … createElement("script")" out of the listener, two unhandled rejections
    const errors = s.output.split('\n').filter((l) => /EXCEPTION|unhandled rejection|js ERROR|\[uncaught\]/.test(l));
    assert.equal(errors.length, 3, s.output);
    assert.ok(errors.some((e) => /unhandled rejection.*PT control rejection/.test(e)), s.output);
    assert.ok(errors.some((e) => /unhandled rejection.*PT app promise/.test(e)), s.output);
    assert.ok(errors.some((e) => /TypeError.*PT app listener/.test(e)), s.output);
    const warnings = s.output.split('\n').filter((l) => /threw natively and was skipped/.test(l));
    if (mode === 'dev') {
      assert.equal(warnings.length, 2, s.output);
      assert.ok(warnings.some((l) => l.includes('app/providers/consent.tsx: a listener of its effect threw')), warnings.join('\n'));
      assert.ok(warnings.some((l) => l.includes('app/providers/amp.tsx: an async part of its effect')), warnings.join('\n'));
    } else assert.equal(warnings.length, 0, 'release: silent');
  });
}

// On JavaScriptCore the MutationObserver microtask uses a Promise. The effect causing a mutation
// must not claim a subscriber's rejected job, even when both hit the same unsupported operation.
for (const mode of ['release', 'dev'] as const) {
  test(mode + ': a provider mutation does not silence another observer’s rejection', async () => {
    const file = 'app/providers/context.tsx';
    const dir = project({ [file]: `"use client";
      import { useEffect } from "react";
      export function CtxProvider({ children }: { children: React.ReactNode }) {
        useEffect(() => {
          document.documentElement.setAttribute("data-origin", "provider");
          document.createElement("script");
        }, []);
        return <>{children}</>;
      }` });
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode, platform: 'ios' });
    assert.ok(r.ok, r.error);
    assert.ok(r.guarded?.[file]);
    fs.writeFileSync(path.join(dir, 'scenario.js'), `globalThis.__scenario = [
      { name: "observe", run: () => {
        const labels = new Map(), html = globalThis.__nnDocument.documentElement;
        window.addEventListener("unhandledrejection", e => {
          console.warn("observed rejection " + labels.get(e.reason));
          e.preventDefault();
        });
        new MutationObserver(() => {
          const label = html.getAttribute("data-origin");
          Promise.resolve().then(() => {
            try { globalThis.__nnDocument.createElement("script"); }
            catch (e) { labels.set(e, label); throw e; }
          });
        }).observe(html, { attributeFilter: ["data-origin"] });
      } },
      { name: "provider", run: () => {
        __nnMountIsland(-1, "[project]/${file}", "CtxProvider", JSON.stringify({children: {$nnSlot: -2, islands: []}}), -1);
      } },
      { name: "control", run: () => globalThis.__nnDocument.documentElement.setAttribute("data-origin", "outside") },
      { name: "settle", run: () => {} }
    ];`);
    const { output, exceptions } = runScenario(outFile, path.join(dir, 'scenario.js'));
    assert.equal(exceptions, 0, output);
    assert.match(output, /observed rejection outside/, output);
    assert.match(output, /observed rejection provider/, output);
  });
}

// Native await continuations do not enter Promise.prototype.then in JavaScriptCore.
// Run one helper under the effect, its event listener and a timer outside the guard.
const AWAIT_PROVIDER = `"use client";
import { useEffect } from "react";
let started = false;
async function request(kind: string) {
  const pending = new Promise<string>(resolve => setTimeout(() => resolve(kind), 1));
  for await (const name of [pending]) {
    if (name !== kind) throw new Error("async iteration lost the value");
  }
  await Promise.resolve();
  console.warn("provider resumed " + kind);
  if (kind === "application") throw new TypeError("document is not available: application error");
  try { document.createElement("script"); } catch (error) {
    if (kind === "timer") (globalThis as any).timerFailure = error;
    throw error;
  }
}
export function Provider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    if (started) return;
    started = true;
    const reaction = (globalThis as any).strictReaction;
    Promise.resolve("fulfilled").then(reaction);
    Promise.reject("rejected").catch(reaction);
    void request("effect");
    void request("application");
    void request("caught").catch((err) => console.warn("provider caught " + !!err));
    setTimeout(() => { void request("timer"); }, 2);
    window.addEventListener("provider-ready", () => { void request("listener"); }, { once: true });
  }, []);
  return <>{children}</>;
}`;

for (const mode of ['release', 'dev'] as const) {
  test(mode + ': a provider follows await without silencing a timer, app errors or catch handlers', async () => {
    const file = 'app/providers/native-async.tsx';
    const dir = project({ [file]: AWAIT_PROVIDER });
    const manifest = path.join(dir, '.next/server/app/page_client-reference-manifest.js');
    fs.appendFileSync(manifest, `\nObject.assign(globalThis.__RSC_MANIFEST["/page"].clientModules, {"[project]/${file}":{"id":"888"}});`);
    fs.copyFileSync(manifest, path.join(dir, '.next/dev/server/app/page_client-reference-manifest.js'));
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode, platform: 'ios' });
    assert.ok(r.ok, r.error);
    assert.ok(r.guarded?.[file]);
    fs.writeFileSync(path.join(dir, 'scenario.js'), `globalThis.__scenario = [
      { name: "mount", run: () => {
        // The bundle can execute in a non-strict script. Its wrapper still calls strict reactions with undefined.
        globalThis.strictReaction = function (kind) {
          "use strict";
          console.warn("reaction " + kind + " " + (this === undefined));
        };
        window.addEventListener("unhandledrejection", e => {
          if (e.reason === globalThis.timerFailure) console.warn("original timer failure");
        });
        __nnMountIsland(-1, "[project]/${file}", "Provider", JSON.stringify({ children: { $nnSlot: -2, islands: [] } }));
      } },
      { name: "listener", run: () => {
        console.warn("provider slot " + JSON.stringify(nn.tree(-1)).includes("nn-slot"));
        window.dispatchEvent(new Event("provider-ready"));
      } },
      { name: "settle", run: () => {} }
    ];`);
    const { output } = runScenario(outFile, path.join(dir, 'scenario.js'));
    assert.match(output, /provider slot true/, output);
    for (const kind of ['effect', 'application', 'caught', 'timer', 'listener']) assert.ok(output.includes('provider resumed ' + kind), output);
    assert.match(output, /reaction fulfilled true/, output);
    assert.match(output, /reaction rejected true/, output);
    assert.match(output, /provider caught true/);
    assert.match(output, /original timer failure/);
    const errors = output.split('\n').filter((l) => /EXCEPTION|unhandled rejection|js ERROR|\[uncaught\]/.test(l));
    assert.equal(errors.length, 2, output);
    assert.ok(errors.some((e) => e.includes('TypeError: document is not available: application error')), output);
    assert.ok(errors.some((e) => /unhandled rejection.*ReferenceError: next-native:/.test(e)), output);
    const warnings = output.split('\n').filter((l) => l.includes('natively and was skipped'));
    assert.equal(warnings.length, mode === 'dev' ? 1 : 0, output);
    if (mode === 'dev') assert.ok(warnings[0].includes(file), output);
  });
}
