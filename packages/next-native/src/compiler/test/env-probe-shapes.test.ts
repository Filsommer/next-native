// env-probe-sweep: the environment-probe shapes the scan of ~450 real packages found,
// one minimal file each in fixtures/env-probes/ (verbatim library shapes), run through the islands build's transforms
// (axiosBrowserEnv, domInstanceofChecks, isoLayoutEffects, documentLiteGuards, runtimeSheetGuards, in the build's order).
// A fixture says what must come out: `// expect-held: a,b` (the answers left in place of its `typeof document` probes, in
// source order; empty: all folded), `// expect-includes: text`, `// expect-unjudged: line`. Then one islands build in
// JavaScriptCore for what the defines answer (process.browser, global) and the React Native detection.
// env-probe-sweep-fix: guards around globals / window or navigator members islands lack, siblings of a DOM guard,
// aria-hidden's ownerDocument.body, isoLayoutEffects' boundaries, floating-ui's answered flag (6 fixtures fail before).
// MAIN (before env-probe-sweep): Base UI's refs, react-aria's / Radix's / zag's / @dnd-kit's layout effects, visualViewport,
// SWR's and better-auth's visibility listeners and Headless UI's Escape target all took the no-DOM path.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/env-probe-shapes.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { axiosBrowserEnv, documentLiteGuards, domInstanceofChecks, ISLAND_GLOBALS, isoLayoutEffects, NAVIGATOR_MEMBERS, runtimeSheetGuards, scanCacheStats, unjudgedProbes } from '../dom.ts';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const FIXTURES = fileURLToPath(new URL('./fixtures/env-probes/', import.meta.url));
const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
type T = { transform: { filter?: { id?: RegExp; code?: { include: RegExp } }; handler(c: string, id: string): { code: string } | null } };
const CHAIN = [axiosBrowserEnv(), domInstanceofChecks(), isoLayoutEffects(), documentLiteGuards(), runtimeSheetGuards()] as unknown as T[];
const PROBE = /typeof\s*\(?\s*(?:(?:window|globalThis|self)\s*\.\s*)?document\s*\)?\s*(?:[!=]==?|[<>])\s*(?:["'](?:undefined|u)["']|STR_UNDEFINED)|(?<![\w$.])isDocumentDefined(?![\w$])(?!\s*=[^=])(?!\s+as\b)/g;

function transform(code: string, id: string): string {
  let c = code;
  for (const p of CHAIN) {
    if (p.transform.filter?.id && !p.transform.filter.id.test(id)) continue;
    if (p.transform.filter?.code?.include && !p.transform.filter.code.include.test(c)) continue;
    c = p.transform.handler.call({}, c, id)?.code ?? c;
  }
  return c;
}
/** what replaced each probe, in source order (only those replaced) */
function held(code: string, out: string): string[] {
  const answers: string[] = [];
  let delta = 0;
  for (const m of code.matchAll(PROBE)) {
    const at = m.index! + delta;
    if (out.startsWith(m[0], at)) continue;
    const v = /^(true|false)/.exec(out.slice(at))?.[1];
    if (!v) continue;
    answers.push(v); delta += v.length - m[0].length;
  }
  return answers;
}

for (const name of fs.readdirSync(FIXTURES).filter((f) => f.endsWith('.js')).sort()) {
  test(`probe shape: ${name}`, () => {
    const id = path.join(FIXTURES, name);
    const code = fs.readFileSync(id, 'utf8');
    const out = transform(code, id);
    const header = (k: string) => [...code.matchAll(new RegExp(`^// ${k}:(.*)$`, 'gm'))].map((m) => m[1].trim());
    for (const want of header('expect-held')) assert.deepEqual(held(code, out), want ? want.split(',') : [], `${name}: answers\n${out}`);
    for (const want of header('expect-includes')) assert.ok(out.replace(/^\/\/.*$/gm, '').includes(want), `${name}: wants ${want}\n${out}`);
    for (const want of header('expect-unjudged')) assert.deepEqual(unjudgedProbes.get(id), want.split(',').map(Number), `${name}: unjudged`);
    if (!header('expect-unjudged').length && !/expect-held:\s*$/m.test(code)) assert.equal(unjudgedProbes.get(id), undefined, `${name}: nothing unjudged`);
  });
}

test('document probes reuse analysis and report diagnostics on each build', () => {
  const id = '/probe-cache.js';
  const src = 'export const flag = typeof window !== "undefined" && typeof document !== "undefined";';
  const edited = 'if (typeof document !== "undefined") document.cookie = "a=b";';
  const notices: number[][] = [];
  const run = (code: string, skip = false) => (documentLiteGuards((_, lines) => notices.push(lines), () => skip) as unknown as T)
    .transform.handler(code, id)?.code;
  try {
    assert.equal(run(src), undefined);
    assert.deepEqual(notices, [[1]]);
    unjudgedProbes.delete(id);
    notices[0].push(99);
    assert.equal(run(src, true), undefined);
    assert.equal(notices.length, 1);
    const hits = scanCacheStats.hits;
    assert.equal(run(src), undefined);
    assert.ok(scanCacheStats.hits > hits);
    assert.deepEqual(notices[1], [1]);
    assert.deepEqual(unjudgedProbes.get(id), [1]);
    const out = run(edited);
    assert.match(out!, /if \(true\)/);
    assert.equal(unjudgedProbes.has(id), false);
    assert.equal(run(edited), out);
  } finally { unjudgedProbes.delete(id); }
});

test('sheet guards are scoped to a style factory and the keyed context default', () => {
  const guard = CHAIN.at(-1)!.transform;
  const src = [
    'function make(){if (!document) return null; return document.createElement("style")}',
    'function unrelated(){if (!document) return null; return 42}',
    'const a = createContext(typeof HTMLElement !== "undefined" ? init({key:"x"}) : null)',
    'const b = createContext(typeof HTMLElement !== "undefined" ? init({}) : null)',
    'function scoped(HTMLElement){return createContext(typeof HTMLElement !== "undefined" ? init({key:"x"}) : null)}',
  ].join('\n');
  assert.equal(guard.handler(src, 'factory.js')?.code,
    src.replace('!document', 'false').replace('typeof HTMLElement !== "undefined"', 'true'));
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-eps-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
test("Next's client globals: process.browser, global; navigator.product is no React Native", async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"eps-lab","private":true}');
  // the shapes as packages write them: an old isomorphic library's process.browser, a bare global (react-router's
  // turbo-stream decode, ExcelJS), a lodash-style global lookup, react-redux's React Native test
  fs.writeFileSync(path.join(dir, 'app/probe.tsx'), `"use client";
import { useEffect } from "react";
const root = typeof global == "object" && global && global.Object === Object && global;
const isReactNative = typeof navigator !== "undefined" && navigator.product === "ReactNative";
export default function Probe() {
  useEffect(() => { console.warn("EPS " + [process.browser ? "browser" : "server", global === globalThis, !!root, isReactNative].join(" ")); }, []);
  useEffect(() => {
    const own = (o: object) => { const r = new Set<string>(); for (let p = o; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) for (const k of Object.getOwnPropertyNames(p)) r.add(k); return [...r]; };
    const changed = globalThis.__engineGlobals.filter(([k, present, value]) => (k in globalThis) !== present || globalThis[k] !== value).map(([k]) => k);
    console.warn("EPSNAMES " + JSON.stringify({ g: own(globalThis), nav: own(navigator), changed }));
  }, []);
  return <p>probe</p>;
}
`);
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  // These built-ins vary across JSC versions and Hermes. An island must preserve the engine's
  // own values (including absence), and the compiler must never promise them on every device.
  const engineOnly = new Set(['WebAssembly', 'Float16Array', 'Iterator', 'FinalizationRegistry', 'Atomics',
    'SuppressedError', 'DisposableStack', 'AsyncDisposableStack', 'Temporal']);
  for (const name of engineOnly) assert.ok(!ISLAND_GLOBALS.has(name), name);
  const before = `globalThis.__engineGlobals = ${JSON.stringify([...engineOnly])}.map(k => [k, k in globalThis, globalThis[k]]);\n`;
  fs.writeFileSync(outFile, before + fs.readFileSync(outFile, 'utf8'));
  fs.writeFileSync(path.join(dir, 'scenario.js'), 'globalThis.__scenario = [{ name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/probe.tsx [app-client] (ecmascript)", "default", "{}"); } }];');
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.match(s.output, /EPS browser true true false/, s.output);
  // documentLiteGuards' allow-list (ISLAND_GLOBALS, NAVIGATOR_MEMBERS) is the runtime's: nothing it names is missing, and
  // a global the runtime gains is listed (`__…`: the runtime's and the harness's own; engine names Hermes may lack aside)
  const line = s.output.split('\n').find((l) => l.includes('EPSNAMES '))!;
  const { g, nav, changed } = JSON.parse(line.slice(line.indexOf('EPSNAMES ') + 9)) as { g: string[]; nav: string[]; changed: string[] };
  assert.deepEqual(changed, [], 'island changed engine globals');
  assert.deepEqual([...ISLAND_GLOBALS].filter((n) => !g.includes(n)), [], 'listed, not in an island');
  assert.deepEqual(g.filter((n) => !n.startsWith('__') && !engineOnly.has(n) && !ISLAND_GLOBALS.has(n)), [], 'in an island, not listed');
  assert.deepEqual([...NAVIGATOR_MEMBERS].filter((n) => !nav.includes(n)), [], 'navigator: listed, missing');
  assert.deepEqual(nav.filter((n) => !NAVIGATOR_MEMBERS.has(n)), [], 'navigator: not listed');
});
