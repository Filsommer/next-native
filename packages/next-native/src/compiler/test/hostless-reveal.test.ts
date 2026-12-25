// edge-island-ref-props-fix: a client component that renders nothing and, in an effect, works on the whole document
// (a landing's scroll-reveal: document.querySelectorAll("[data-reveal]") + IntersectionObserver + setAttribute on the
// server-rendered sections it finds) acts on the native page. Edge's landing stayed blank below its first screen: with
// next.config's reactCompiler the effect is hoisted to a module-level `function _temp()` (`useEffect(_temp, t0)`), the
// DOM scan missed it, and the component became a web island whose `document` is its own empty page; and page elements
// had no setAttribute / toggleAttribute, nor IntersectionObserver for them. Each check here fails on the parent.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/hostless-reveal.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { hostlessEffects } from '../dom-exports.ts';
import { buildIslands } from '../index.ts';
import { bundleText, runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-reveal-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const REVEAL = `"use client";
import { useEffect } from "react";
export function Reveal() {
  useEffect(() => {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.setAttribute("data-shown", "");
        io.unobserve(e.target);
      }
    }, { threshold: 0.1 });
    for (const el of document.querySelectorAll("[data-reveal]")) io.observe(el);
    const sync = () => {
      for (const el of document.querySelectorAll("[data-play]")) el.toggleAttribute("data-playing", document.visibilityState === "visible");
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => { io.disconnect(); document.removeEventListener("visibilitychange", sync); };
  }, []);
  return null;
}
`;
const KEY = '[project]/app/reveal.tsx';

function project(): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.mkdirSync(path.join(dir, 'node_modules'));
  for (const e of fs.readdirSync(path.join(REPO, 'node_modules'))) if (e !== '.bin') fs.symlinkSync(path.join(REPO, 'node_modules', e), path.join(dir, 'node_modules', e));
  const manifest = 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n'
    + `globalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"${KEY}":{"id":"0"}}};`;
  for (const [file, src] of Object.entries({ 'app/reveal.tsx': REVEAL, 'next-native.config.json': JSON.stringify({ reactCompiler: true }),
    '.next/server/app/page_client-reference-manifest.js': manifest, '.next/dev/server/app/page_client-reference-manifest.js': manifest })) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

// The native page: <main> (-2) holding two sections marked data-reveal (-10 in view, -11 far below) and one data-play
// (-12); formOp "query" lists them as native does (NNFormsBridge queryRows), "rects" places them, "attributes" is recorded.
const SCENARIO = `var calls = [];
var formOp = __nn.formOp;
var rows = [[-1, "html", -1, {}], [-2, "main", 0, {}], [-10, "section", 1, { "data-reveal": "" }], [-11, "section", 1, { "data-reveal": "", className: "far" }],
  [-12, "div", 1, { "data-play": "" }]];
var at = { "-10": [0, 100, 390, 300], "-11": [0, 5000, 390, 300], "-12": [0, 200, 390, 100] };
__nn.formOp = function (op, id, arg) {
  if (op === "query") return JSON.stringify(rows);
  if (op === "rects") return JSON.stringify(JSON.parse(arg).map(function (i) { var r = at[i]; return r ? r.concat([r]) : null; }));
  if (op === "rect" && at[id]) { var r = at[id]; return JSON.stringify({ x: r[0], y: r[1], width: r[2], height: r[3], connected: true }); }
  if (op === "attributes") {
    var changes = JSON.parse(arg), row = rows.find(function (r) { return r[0] === id; });
    if (row) for (var key in changes) {
      if (changes[key] == null) delete row[3][key]; else row[3][key] = changes[key];
    }
    calls.push([id, changes]); return "";
  }
  return formOp.apply(this, arguments);
};
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "${KEY}", "Reveal", "{}"); } },
  { name: "wait", run: function () {} },
  { name: "read", run: function () {
    console.warn("RV tree " + (JSON.stringify(nn.tree(-1)).indexOf("nn-web") >= 0 ? "web" : "native"));
    console.warn("RV calls " + JSON.stringify(calls));
  } },
];
`;

test('hostlessEffects: an effect React Compiler hoists to a module-level function (useEffect(_temp, t0))', () => {
  const at = (code: string) => hostlessEffects(code, 'x.tsx').map(([s, e]) => code.slice(s, e).split('\n')[0]);
  const compiled = 'export function R() { const $ = _c(1); let t0; if ($[0] === S) { t0 = []; $[0] = t0; } else { t0 = $[0]; } useEffect(_temp, t0); return null; }\n'
    + 'function _temp() { document.querySelectorAll("[data-x]"); }\n';
  assert.deepEqual(at(compiled), ['function _temp() { document.querySelectorAll("[data-x]"); }']);
  assert.deepEqual(at('export const R = () => { useLayoutEffect(go); return null; };\nconst go = () => { x(); };\n'), ['() => { x(); }']);
  // a function the module also calls elsewhere (from render, another export) is not only an effect
  assert.deepEqual(at('export function R() { useEffect(go, []); return null; }\nfunction go() { x(); }\nexport function S() { go(); return null; }\n'), []);
  // a component that renders an element keeps its effects
  assert.deepEqual(at('export function R() { useEffect(_temp, []); return <div />; }\nfunction _temp() { x(); }\n'), []);
});

for (const mode of ['release', 'dev'] as const) {
  test(`${mode}: a React-Compiler-built scroll-reveal component stays native and marks the native page's elements`, async () => {
    const dir = project();
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    if (mode === 'dev') { const b = bundleText(outFile); const i = b.indexOf('function Reveal'); assert.match(b.slice(i, i + 1200), /_temp/, 'React Compiler hoisted the effect'); }
    // parent: [KEY] (a web island: "app/reveal.tsx uses document.querySelectorAll")
    assert.deepEqual(r.web.map((m) => m.key), [], JSON.stringify(r.web.map((m) => m.why)));
    // (its queries are document-lite's since dom-scan-matches-lite: nothing left for the hostless-effect rule to keep)
    assert.deepEqual(Object.keys(r.guarded ?? {}), []);
    fs.writeFileSync(path.join(dir, 'scenario.js'), SCENARIO);
    const s = runScenario(outFile, path.join(dir, 'scenario.js'));
    assert.match(s.output, /RV tree native/, s.output);
    // the in-view section is revealed, the far one not (yet); the data-play element toggled on (visible). (Dev runs the
    // effect twice, as React's StrictMode does in Chrome; the stub's rows keep no attribute, so the toggle is sent twice.)
    const calls = JSON.parse(/RV calls (.*)/.exec(s.output)?.[1] ?? '[]') as [number, Record<string, string | null>][];
    assert.deepEqual(calls.filter(([id]) => id !== -12), [[-10, { 'data-shown': '' }]], s.output);
    assert.deepEqual([...new Set(calls.filter(([id]) => id === -12).map((c) => JSON.stringify(c)))], ['[-12,{"data-playing":""}]'], s.output);
    assert.doesNotMatch(s.output, /threw natively and was skipped|EXCEPTION|js ERROR/, s.output);
  });
}

test('page elements: removeAttribute and toggleAttribute off send a null; a style attribute is not sent', async () => {
  const dir = project();
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  fs.writeFileSync(path.join(dir, 'scenario.js'), SCENARIO.replace('globalThis.__scenario = [', `globalThis.__scenario = [
  { name: "writes", run: function () {
    var el = __nnDocument.querySelectorAll(".far")[0];
    el.setAttribute("class", "far near"); el.setAttribute("style", "color: red");
    el.toggleAttribute("hidden"); el.toggleAttribute("hidden"); el.removeAttribute("data-reveal"); el.removeAttribute("absent");
    console.warn("RV writes " + JSON.stringify(calls) + " " + el.className + " " + el.hasAttribute("data-reveal"));
    calls.length = 0;
  } },`));
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.match(s.output, /RV writes \[\[-11,\{"className":"far near"\}\],\[-11,\{"hidden":""\}\],\[-11,\{"hidden":null\}\],\[-11,\{"data-reveal":null\}\]\] far near false/, s.output);
});

// edge-landing-scroll: Edge's landing nav (SectionNav) finds its sections with document.getElementById (server-rendered:
// page elements) and observes them with a percentage rootMargin. Each read of a page element's native id ran a full
// "query" (every element of the page sent to JS, matched there): two per target per check, ~170 ms of the iPhone's main
// thread at each scroll report while the landing glided. Native's "elementById"
// answers the node too; an older binary (no node in its answer) still queries.
const NAV = `"use client";
import { useEffect, useState } from "react";
export function Nav() {
  const [current, setCurrent] = useState("none");
  useEffect(() => {
    const sections = ["desk", "layouts"].map((id) => document.getElementById(id)).filter(Boolean);
    const visible = new Set();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) e.isIntersecting ? visible.add(e.target.id) : visible.delete(e.target.id);
      setCurrent(sections.find((s) => visible.has(s.id))?.id ?? "none");
    }, { rootMargin: "-30% 0px -55% 0px" });
    for (const s of sections) io.observe(s);
    return () => io.disconnect();
  }, []);
  return <nav>{"at:" + current}</nav>;
}
`;
const NAV_SCENARIO = (withNode: boolean) => `var queries = 0, rectIds = [];
var formOp = __nn.formOp;
var rows = [[-1, "html", -1, {}], [-2, "main", 0, {}], [-20, "section", 1, { id: "desk" }], [-21, "section", 1, { id: "layouts" }]];
var y = { "-20": 1000, "-21": 3000 };
__nn.formOp = function (op, id, arg) {
  if (op === "elementById") { var n = { desk: -20, layouts: -21 }[JSON.parse(arg)]; return n ? JSON.stringify(${withNode} ? { tag: "section", node: n } : { tag: "section" }) : ""; }
  if (op === "query") { queries++; return JSON.stringify(rows); }
  if (op === "rects") { var ids = JSON.parse(arg); rectIds.push(ids.join(",")); return JSON.stringify(ids.map(function (i) { var r = [0, y[i], 390, 1500]; return r.concat([r]); })); }
  return formOp.apply(this, arguments);
};
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "${KEY.replace('reveal', 'nav')}", "Nav", "{}"); } },
  { name: "wait", run: function () {} },
  { name: "scroll", run: function () { queries = 0; rectIds = []; y["-20"] = 0; y["-21"] = 1500; for (var i = 0; i < 5; i++) __webTest.emit("layout", '{"scroll":true}'); } },
  { name: "read", run: function () { console.warn("NAV queries " + queries + " rects " + JSON.stringify(rectIds) + " text " + nn.text(-1)); } },
];
`;

for (const withNode of [true, false]) {
  test(`page elements getElementById found: an IntersectionObserver's scroll checks ${withNode ? 'run no page query' : 'still work on an older binary'} (edge-landing-scroll)`, async () => {
    const dir = project();
    fs.writeFileSync(path.join(dir, 'app/nav.tsx'), NAV);
    const manifest = 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n'
      + `globalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"${KEY.replace('reveal', 'nav')}":{"id":"0"}}};`;
    for (const f of ['.next/server/app/page_client-reference-manifest.js', '.next/dev/server/app/page_client-reference-manifest.js']) fs.writeFileSync(path.join(dir, f), manifest);
    fs.rmSync(path.join(dir, 'app/reveal.tsx'));
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web.map((m) => m.key), [], JSON.stringify(r.web.map((m) => m.why)));
    fs.writeFileSync(path.join(dir, 'scenario.js'), NAV_SCENARIO(withNode));
    const s = runScenario(outFile, path.join(dir, 'scenario.js'));
    const m = /NAV queries (\d+) rects (\S+) text (.*)/.exec(s.output);
    assert.ok(m, s.output);
    // the section in the band between 30 % and 45 % of the viewport is the current one; both measured by their native ids
    assert.match(m[3], /at:desk/, s.output);
    assert.ok(JSON.parse(m[2]).length > 0 && JSON.parse(m[2]).every((ids: string) => /^-2[01](,-2[01])?$/.test(ids)), s.output);
    if (withNode) assert.equal(Number(m[1]), 0, `no full-page query per check (was 2 per target): ${s.output}`);
    assert.doesNotMatch(s.output, /threw natively and was skipped|EXCEPTION|js ERROR/, s.output);
  });
}
