// typeof-document-libraries: "am I in a browser" probes whose browser path
// uses only what islands have (document-lite's cookie / title / visibility / listeners / activeElement, the window's
// location) take it natively, as in Chrome; probes around other DOM code keep their no-DOM path (no web island).
// The library shapes are verbatim: @supabase/ssr's isBrowser() (utils/helpers.js), @supabase/auth-js' isBrowser and its
// OAuth redirect (lib/helpers.js, GoTrueClient.js), @tanstack/query-core's focusManager, a port's own cookie reader
// (`if (typeof document === "undefined") return []`), esbuild's minified `typeof document<"u"`.
// MAIN: cookie "(folded)", ssr/auth "false", no redirect, the app counted as focused while hidden.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/typeof-document-libraries.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { bundleText, runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-tdl-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function project(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries({ 'package.json': '{"name":"tdl-lab","private":true}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

const LIBS = `
// a port's own cookie reader (juno-next-native lib/supabase/client.ts before its workaround)
export function readCookies() {
  if (typeof document === "undefined") return "(folded)";
  return document.cookie;
}
// esbuild's minified form, a window && document chain, a negated ternary
export const minRead = () => typeof document<"u"&&document.cookie.length>0?"MIN_READ":"MIN_FOLDED";
export const chainRead = () => typeof window !== "undefined" && typeof document !== "undefined" ? document.cookie : "(chain folded)";
export const negRead = () => typeof document === "undefined" ? [] : document.cookie.split("; ");
// @supabase/ssr dist/module/utils/helpers.js
export function isBrowserSsr() {
    return (typeof window !== "undefined" && typeof window.document !== "undefined");
}
// @supabase/auth-js dist/module/lib/helpers.js + GoTrueClient's _handleProviderSignIn
export const isBrowser = () => typeof window !== 'undefined' && typeof document !== 'undefined';
export function signInWithOAuth(url, options = {}) {
  if (isBrowser() && !options.skipBrowserRedirect) { window.location.assign(url); }
  return { data: { url } };
}
// @tanstack/query-core build/modern/focusManager.js isFocused()
export const isFocused = () => globalThis.document?.visibilityState !== "hidden";
// guards around other DOM code keep their no-DOM path
export const rect = () => typeof document !== "undefined" ? "DOM_GUARDED" + document.body.getBoundingClientRect().top : "NO_DOM";
export function mixed() {
  if (typeof document !== "undefined" && document.cookie) { return "MIXED_DOM" + document.createElement("div").tagName; }
  return "MIXED_NO_DOM";
}
export function early() {
  if (typeof document === "undefined") return "EARLY_NO_DOM";
  return "EARLY_DOM" + document.querySelector(".x").getBoundingClientRect().top;
}
// @headlessui/react utils/document-ready: the guarded code calls a function of the module that reads document.readyState
function onDocumentReady(cb) {
  function check() { if (document.readyState === "loading") return; cb(); document.removeEventListener("DOMContentLoaded", check); }
  if (typeof window !== "undefined" && typeof document !== "undefined") { document.addEventListener("DOMContentLoaded", check); check(); }
}
export let ready = "READY_NO_DOM";
onDocumentReady(() => { ready = "READY_DOM"; });
export const canUseDOM = () => !!(typeof window !== "undefined" && window.document && window.document.createElement);
`;

// react-aria 3.51+ useFocusVisible: module-level focus tracking whose document and window come from another module's helper
const TRACK = `
import { ownerDocument, ownerWindow } from "./owner.js";
export let tracking = "TRACK_FOLDED";
function setup(el) {
  const focus = ownerWindow(el).HTMLElement.prototype.focus;
  Reflect.defineProperty(ownerWindow(el).HTMLElement.prototype, "focus", { configurable: true, value() { focus.apply(this, arguments); } });
}
function track(el) { const doc = ownerDocument(el); if (doc.readyState !== "loading") setup(el); tracking = "TRACK_DOM"; }
if (typeof document !== "undefined") track();
`;
const OWNER = `
export const ownerDocument = (el) => el?.ownerDocument ?? (typeof document !== "undefined" ? document : undefined);
export const ownerWindow = (el) => ownerDocument(el)?.defaultView ?? (typeof window !== "undefined" ? window : undefined);
`;

const PROBE = `"use client";
import { useEffect, useState } from "react";
import * as L from "../lib/probes";
import { tracking } from "../lib/track";
export default function Probe() {
  const [s, setS] = useState("");
  useEffect(() => {
    document.cookie = "tdl=1; path=/";
    const seen = [];
    window.addEventListener("visibilitychange", () => seen.push(String(L.isFocused())));
    globalThis.__tdlSeen = seen;
    L.signInWithOAuth("https://accounts.example.com/authorize?provider=google");
    setS(["cookie:" + L.readCookies(), L.minRead(), "chain:" + L.chainRead(), "neg:" + L.negRead().join(","),
      "ssr:" + L.isBrowserSsr(), "auth:" + L.isBrowser(), "focused:" + L.isFocused(), L.rect(), L.mixed(), L.early(),
      L.ready, tracking, "dom:" + L.canUseDOM(), "typeof:" + typeof document].join(" "));
  }, []);
  return <p data-testid="out">{s}</p>;
}
`;

const SCENARIO = `
var PROBE = "[project]/app/probe.tsx [app-client] (ecmascript)";
function out() { var n = nn.find(-1, function (x) { return x.props["data-testid"] === "out"; }); return n ? nn.text(n) : "(none)"; }
globalThis.__scenario = [
  // the harness's cookie jar outlives a run (and cookies ignore the port): start empty
  { name: "clear cookies", run: function () {
    (__nnWeb.cookies() || "").split("; ").forEach(function (c) { if (c) __nnWeb.setCookie(c.split("=")[0] + "=; max-age=0; path=/"); });
  } },
  { name: "mount", run: function () { __nnMountIsland(-1, PROBE, "default", "{}"); } },
  {
    name: "probes around document-lite take the browser path; probes around other DOM keep the no-DOM path",
    run: function () {
      var s = out();
      nn.check(s === "cookie:tdl=1 MIN_READ chain:tdl=1 neg:tdl=1 ssr:true auth:true focused:true NO_DOM MIXED_NO_DOM EARLY_NO_DOM READY_NO_DOM TRACK_FOLDED dom:false typeof:undefined", "probes: " + s);
      var navs = __test.navigations();
      nn.check(navs.indexOf("open https://accounts.example.com/authorize?provider=google") >= 0, "OAuth redirect opened outside: " + JSON.stringify(navs));
    },
  },
  {
    name: "react-query's isFocused() follows the app's visibility",
    run: function () {
      __webTest.emit("lifecycle", '{"event":"visibilitychange","state":"hidden"}');
      __webTest.emit("lifecycle", '{"event":"visibilitychange","state":"visible"}');
      nn.check(globalThis.__tdlSeen.join(",") === "false,true", "focused at each visibilitychange: " + globalThis.__tdlSeen.join(","));
    },
  },
];
`;

type Mode = 'release' | 'dev' | 'watch';
for (const mode of ['release', 'dev', 'watch'] as const satisfies readonly Mode[]) {
  test(`${mode}: library browser probes around document-lite hold in an island; DOM ones fold`, async () => {
    const dir = project({ 'lib/probes.js': LIBS, 'lib/track.js': TRACK, 'lib/owner.js': OWNER, 'app/probe.tsx': PROBE });
    const outFile = path.join(dir, 'islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode: mode === 'release' ? 'release' : 'dev', watch: mode === 'watch' });
    await r.close?.();
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web, [], 'no web island');
    const code = bundleText(outFile);
    assert.ok(!code.includes('DOM_GUARDED') && !code.includes('MIXED_DOM') && !code.includes('EARLY_DOM') && !code.includes('READY_DOM'), 'DOM code behind a probe left the build');
    const scenario = path.join(dir, 'scenario.js');
    fs.writeFileSync(scenario, SCENARIO);
    const s = runScenario(outFile, scenario, { NN_WEB_ORIGIN: 'http://127.0.0.1:5641' });
    assert.ok(s.ok, s.output);
  });
}

for (const platform of ['ios', 'android'] as const) for (const mode of ['release', 'dev'] as const) {
  test(`${platform} ${mode}: guarded body portals keep their sibling and mount into the page body across formatting changes`, async (t) => {
    const targets = ['document.body', 'document.body /* mount here */', 'document .body', 'document\n.body',
      '(document).body', 'document/*a*/.body', 'document?.body'];
    const dir = project(Object.fromEntries(targets.map((target, i) => [`app/probe${i}.tsx`, `"use client";
import { createPortal } from "react-dom";
export default function Probe() { return <><button>Keep me</button><Hint /></>; }
function Hint() {
  if (typeof document === "undefined") return <p>FALLBACK</p>;
  return createPortal(<p>MAP_PORTAL</p>, ${target});
}`])));
    const outFile = path.join(dir, 'islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode, platform });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web, []);
    const scenario = path.join(dir, 'scenario.js');
    for (const [i, target] of targets.entries()) await t.test(JSON.stringify(target), () => {
      // Optional access keeps the no-DOM answer. A missing sibling means the entire island failed to commit.
      fs.writeFileSync(scenario, `
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/probe${i}.tsx [app-client] (ecmascript)", "default", "{}"); } },
  { name: "check", run: function () {
    nn.check(nn.text(-1).includes("Keep me"), "sibling mounted");
    var body = /target #(-?\\d+) :body/.exec(__test.mutations().join(" "));
    if (${target === 'document?.body'}) nn.check(!body && nn.text(-1).includes("FALLBACK"), "optional access stayed guarded");
    else nn.check(body && nn.text(+body[1]) === "MAP_PORTAL", "portal text mounted under :body");
  } },
];`);
      const s = runScenario(outFile, scenario);
      assert.ok(s.ok, s.output);
    });
  });
}

test('a probe that also guards other DOM code stays folded; a probe function makes no web island of its own', async () => {
  const files: Record<string, string> = {
    // the same probe guards a cookie read and, elsewhere in the chain, a DOM call: vetoed
    'lib/veto.js': 'export const f = () => { if (typeof document !== "undefined" && document.cookie) { return document.createElement("canvas").getContext("2d"); } return null; };',
    // a probe function whose caller uses the DOM: that use is in the build either way (judged as written)
    'lib/caller.js': 'const isBrowser = () => typeof window !== "undefined" && typeof document !== "undefined";\nexport const f = () => isBrowser() ? document.createElement("canvas").getContext("2d") : null;',
  };
  for (const k of ['veto', 'caller']) files[`app/${k}.tsx`] = `"use client";\nimport { f } from "../lib/${k}";\nexport default function C() { return <button onClick={() => console.log(f())}>x</button>; }\n`;
  const web: Record<string, string[]> = {};
  for (const mode of ['release', 'dev'] as const) {
    const dir = project(files);
    const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'islands.js'), mode });
    assert.ok(r.ok, r.error);
    web[mode] = r.web.map((m) => m.key).sort();
  }
  // caller.tsx was a web island on MAIN too (`isBrowser()` is a call, not a constant): unchanged
  assert.deepEqual(web.release, ['[project]/app/caller.tsx']);
  assert.deepEqual(web.dev, web.release);
});

// typeof-document-libraries-fix (the skeptic's mustFix): which
// probes documentLiteGuards answers, read off the transform. `held` lists the answers left in place of the probes in
// source order; `[]`: every probe stays (the islands' define folds it to no DOM).
import { documentLiteGuards } from '../dom.ts';
const PROBE_RE = /typeof\s*(?:(?:window|globalThis|self)\s*\.\s*)?document\s*(?:[!=]==?|[<>])\s*["'](?:undefined|u)["']|["'](?:undefined|u)["']\s*(?:[!=]==?|[<>])\s*typeof\s*document\b/g;
function held(code: string): string[] {
  const out = (documentLiteGuards() as unknown as { transform: { handler(c: string, id: string): { code: string } | null } }).transform.handler(code, '/x/lib.js')?.code ?? code;
  const answers: string[] = [];
  let delta = 0;
  for (const m of code.matchAll(PROBE_RE)) {
    const at = m.index! + delta;
    if (out.startsWith(m[0], at)) continue;
    const v = out.startsWith('true', at) ? 'true' : 'false';
    answers.push(v); delta += v.length - m[0].length;
  }
  return answers;
}
test('documentLiteGuards: early exits with statements, names by scope, any DOM the scan counts, values kept in names', () => {
  const cases: [string, string, string[]][] = [
    // @mui/internal-docs-infra useCode/subscribeToggleNudge.mjs (base-ui-docs): a block ending in return is an early exit,
    // so both tests of the module answer alike (MAIN: the second true, the first folded)
    ['toggle nudge', `const subs = new Map(); let attached = false;
function sync() {
  if (typeof document === 'undefined') { if (subs.size === 0) { attached = false; } return; }
  if (subs.size > 0 && !attached) { document.addEventListener('toggle', onToggle, true); attached = true; }
  else if (subs.size === 0 && attached) { document.removeEventListener('toggle', onToggle, true); attached = false; }
}
function onToggle() { subs.forEach((f) => f()); }
export function subscribe(pre, nudge) {
  if (typeof document === 'undefined') { return () => {}; }
  subs.set(pre, nudge); sync();
  return () => { subs.delete(pre); sync(); };
}`, ['false', 'false']],
    // c2: an unrelated local of the same name does not hide the module's DOM function
    ['scope: shadowing local', `function check() { return document.createElement("canvas"); }
export function run() { if (typeof document !== "undefined" && document.cookie !== null) { return check(); } return null; }
export function other() { const check = () => 1; return check(); }`, []],
    // the other way round (@headlessui/react headlessui.prod.cjs): a DOM function of the same name elsewhere vetoes nothing
    ['scope: unrelated DOM function', `function U() { document.removeEventListener("pointerup", U); }
export function run() { if (typeof document != "undefined") return document.addEventListener("pointerup", U), true; return false; }
export function other() { function U() { return document.body.getBoundingClientRect(); } return U(); }`, ['true']],
    // apexcharts dist/core.common.js: parameters are not the module's functions of those names (followed, the module's
    // DOM `t` would veto); the guarded code shows no DOM, so the browser answer (env-probe-sweep: guarded code without DOM)
    ['scope: parameters', `function t() { return document.createElement("canvas"); }
function e() { return document.cookie; }
export class W { static add(t, e) { return t && "undefined" != typeof document ? (this.setManaged(t, e), this.paint(t)) : null; } }`, ['true']],
    // c1 / c17 / c14 / c3: DOM the scan counts, spelled other than document.<member>, keeps the no-DOM answer
    ['observer', `export function run() { if (typeof document === "undefined") return 0; document.addEventListener("visibilitychange", () => {}); return new DOMParser(); }`, []],
    ['selection', `export function run() { if (typeof document === "undefined") return ""; document.title = "x"; return String(window.getSelection()); }`, []],
    ['handler', `function onKey(e) { e.target.appendChild(e.target.ownerDocument.createElement("div")); }
export function run() { if (typeof document === "undefined") return; document.addEventListener("keydown", onKey); }`, []],
    ['object method', `const dom = { mount() { return document.createElement("canvas"); } };
export function run() { if (typeof document === "undefined") return null; document.title = "x"; return dom.mount(); }`, []],
    // c8: a test kept in a name may guard other DOM code later
    ['kept value', `const canCookie = typeof document !== "undefined" && typeof document.cookie === "string";
export const run = () => canCookie ? document.createElement("canvas") : null;`, []],
    // still answered: js-cookie's get, react-use's useTitle export, a listener
    ['answers', `export function get() { if (typeof document === "undefined" || !document.cookie) return ""; return document.cookie; }
export default typeof document !== "undefined" ? (t) => { document.title = t; } : () => {};
export function on(f) { if (typeof document !== "undefined") document.addEventListener("visibilitychange", f); }
// storybook's measure effect: globalThis.document.<member> is document-lite's too
export function move(f) { if (typeof globalThis.document > "u") return; return globalThis.document.addEventListener("pointermove", f), () => globalThis.document.removeEventListener("pointermove", f); }`, ['false', 'true', 'true', 'false']],
  ];
  for (const [name, code, want] of cases) assert.deepEqual(held(code), want, name);
});

test('dev: a window property of some object is no browser probe (`holder.window.document && …` builds)', async () => {
  const dir = project({
    'lib/holder.js': 'const holder = { window: { document: { title: "LOCAL" } } };\nexport const run = () => (holder.window.document && "HOLDER_HAS") + " " + holder.window.document?.title;',
    'app/holder.tsx': '"use client";\nimport { run } from "../lib/holder";\nexport default function C() { return <p>{run()}</p>; }\n',
  });
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  await r.close?.();
  assert.ok(r.ok, r.error);
  const code = bundleText(outFile);
  assert.ok(code.includes('holder.window.document && "HOLDER_HAS"') && code.includes('holder.window.document?.title'), 'left as written');
});

test('document probes agree for static member names, parentheses and local aliases', () => {
  for (const [member, supported] of Object.entries({
    title: true, cookie: true, visibilityState: true, readyState: false, documentElement: false, body: false,
    getElementById: false, querySelector: false, querySelectorAll: false, createRange: false,
  })) {
    for (const expr of [`document.${member}`, `document["${member}"]`, `(document).${member}`, `document?.${member}`,
      `window.document.${member}`, `globalThis.document.${member}`, `d.${member}`, 'document[k]']) {
      const code = `function read(k) { const d = document; return typeof document === "undefined" ? null : ${expr}; }`;
      assert.deepEqual(held(code), supported && expr !== 'document[k]' ? ['false'] : [], expr);
    }
  }
  const check = (args: string, init: string, expr: string) =>
    held(`function read(${args}) { ${init} return typeof document !== "undefined" ? ${expr} : null; }`);
  assert.deepEqual(check('', 'const d = document, e = d;', 'e.createRange()'), []);
  assert.deepEqual(check('', 'const d = document;', 'd["createRange"]()'), []);
  assert.deepEqual(check('', 'const d = document;', 'd.title && d.body'), []);
  assert.deepEqual(check('', 'const d = window.document;', 'd.title'), []);
  assert.deepEqual(check('', '', '((document))["title"] && new DOMParser()'), []);
  assert.deepEqual(check('', '', '((document))["title"]'), ['true']);
  assert.deepEqual(check('document', '', 'document.title'), []);
  assert.deepEqual(held('function f(window) { if(typeof window.document !== "undefined") return window.document.title; }'), []);
  assert.deepEqual(held('const d = document; function f(d) { if (typeof document !== "undefined") return d.createRange(); }'), ['true']);
  assert.deepEqual(held('const ok = typeof document !== "undefined" && (document)["cookie"];'), ['true']);
});

test('the compiled island reads guarded document titles and avoids missing methods through aliases', async () => {
  for (const mode of ['release', 'dev'] as const) {
    const dir = project({
      'app/probe.tsx': `"use client";
        const bracket = () => typeof document === "undefined" ? "server" : document["title"];
        const parens = () => typeof document === "undefined" ? "server" : (document).title;
        const alias = () => { const d = (document); return typeof document === "undefined" ? "server" : d.title; };
        const range = () => { const d = document; return typeof document === "undefined" ? "server" : d.createRange().collapsed; };
        function local(document) { return typeof document === "undefined" ? "local" : document.title; }
        export default function Probe() {
          document.title = "native";
          return <p>{[bracket(), parens(), alias(), range(), local()].join(" ")}</p>;
        }`,
    });
    const outFile = path.join(dir, 'islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web, []);
    const scenario = path.join(dir, 'scenario.js');
    fs.writeFileSync(scenario, `globalThis.__scenario = [{name:"document", run:function() {
      __nnMountIsland(-1, "[project]/app/probe.tsx [app-client] (ecmascript)", "default", "{}");
      nn.check(nn.text(-1) === "native native native server local", "reads " + nn.text(-1));
    }}];`);
    const s = runScenario(outFile, scenario);
    assert.ok(s.ok, s.output);
  }
});
