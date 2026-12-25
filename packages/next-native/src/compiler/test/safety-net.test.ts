// The island safety net: runtime/safety-net.js, the islands build's record and
// availability (islands.ts), next-native.web-islands.json (web-islands-record.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { webIslandCount } from '../bundle.ts';
import { renderPass } from '../render-pass.ts';
import { readConfig } from '../config.ts';
import { record, recordEntry, recordLogLine, RECORD_FILE } from '../web-islands-record.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-safety-net-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function tempProject(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

const CLIENT = '"use client";\nimport { useLayoutEffect, useRef, useState } from "react";\n';
// (dom.native: the DOM scan would make them web islands at build time; the safety net is for what it does not see)
export const SAFETY_NET_FILES: Record<string, string> = {
  'next-native.config.json': JSON.stringify({ dom: { native: ['app/gap-render.tsx', 'app/gap-read.tsx', 'app/gap-doc.tsx', 'app/later-bug.tsx', 'app/stand-in.tsx', 'app/str-bug.tsx', 'app/nf-tap.tsx'] } }),
  // next-native's own error while rendering (document-lite has no <table>)
  'app/gap-render.tsx': CLIENT + 'export default function GapRender({ children }) { document.createElement("table"); return <div>{"gap-render-native"}{children}</div>; }\n',
  // an element member islands lack, read and called in a layout effect
  'app/gap-read.tsx': CLIENT + 'export default function GapRead({ children }) { const r = useRef(null); const [n, setN] = useState(0);\n'
    + '  useLayoutEffect(() => { setN(r.current.computedStyleMap().size); }, []); return <div ref={r}>{"gap-read-native " + n}{children}</div>; }\n',
  // document-lite's object through an element, in a layout effect
  'app/gap-doc.tsx': CLIENT + 'export default function GapDoc({ children }) { const r = useRef(null);\n'
    + '  useLayoutEffect(() => { r.current.ownerDocument.caretRangeFromPoint(0, 0); }, []); return <p ref={r}>{children}</p>; }\n',
  'app/read-bug.tsx': CLIENT + 'export default function ReadBug() { const r = useRef(null);\n'
    + '  useLayoutEffect(() => { globalThis.testFeature = !!r.current.animate; throw new TypeError("wrong account"); }, []); return <div ref={r} />; }\n',
  'app/app-bug.tsx': CLIENT + 'export default function AppBug() { throw new TypeError("app bug"); }\n',
  // an app error carrying the symbol next-native used to mark its own errors with (Symbol.for: anyone can make it)
  'app/forged.tsx': CLIENT + 'export default function Forged() { const e = new ReferenceError("forged"); e[Symbol.for("next-native.domGap")] = true; throw e; }\n',
  // a feature check that finds no member (it works natively), then an unrelated error after a tap, commits later
  'app/later-bug.tsx': CLIENT + 'export default function LaterBug() { const r = useRef(null); const [bug, setBug] = useState(false);\n'
    + '  useLayoutEffect(() => { void ("computedStyleMap" in r.current); }, []); if (bug) throw new TypeError("later app bug");\n'
    + '  return <button ref={r} onClick={() => setBug(true)}>{"ok"}</button>; }\n',
  // a feature check, then a native API the build's render pass only stands in for (it answers undefined): not judged there
  'app/stand-in.tsx': CLIENT + 'export default function StandIn() { const r = useRef(null);\n'
    + '  useLayoutEffect(() => { Promise.reject(new Error("an island\'s own rejection")); void ("computedStyleMap" in r.current); JSON.parse(globalThis.__nnWeb.someNativeThing()); }, []); return <i ref={r} />; }\n',
  // the app's own error naming an element (a string conversion: `toString`, which Chrome's anchors define and every
  // object has): the app's
  'app/str-bug.tsx': CLIENT + 'export default function StrBug({ children }) { const r = useRef(null);\n'
    + '  useLayoutEffect(() => { throw new TypeError("app bug: unexpected node " + r.current); }, []); return <div ref={r}>{"str-bug-native"}{children}</div>; }\n',
  // a tap that feature-checks a member islands lack, then notFound() in the render it causes: Next's, never a gap
  'app/nf-tap.tsx': CLIENT + 'import { notFound } from "next/navigation";\nexport default function NfTap() { const r = useRef(null); const [gone, setGone] = useState(false);\n'
    + '  if (gone) notFound();\n  return <button ref={r} onClick={() => { if (r.current.computedStyleMap) r.current.computedStyleMap(); setGone(true); }}>{"nf-tap"}</button>; }\n',
  // a web island on the route, so the web islands page carries the route's client modules that take children
  'app/chart.tsx': '"use client";\n"use web";\nexport default function Chart({ children }) { return <figure>{children}</figure>; }\n',
  'app/page.tsx': 'import Chart from "./chart";\nimport GapRender from "./gap-render";\nexport default function Page() { return <Chart><GapRender /></Chart>; }\n',
  '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{'
    + ['chart', 'gap-render', 'gap-read', 'gap-doc', 'app-bug', 'forged', 'later-bug', 'stand-in', 'str-bug', 'nf-tap', 'read-bug'].map((n, i) => `"[project]/app/${n}.tsx":{"id":"${i + 1}"}`).join(',') + '}};',
};

test('web island counts distinguish imported modules from client registry entries', async () => {
  const chart = '"use web";\nexport default function Chart() { return <figure/>; }';
  const dir = tempProject({
    'app/client.tsx': CLIENT + 'import A from "./a"; import B from "./b"; export default function Client() { return <><A/><B/></>; }',
    'app/a.tsx': chart,
    'app/b.tsx': chart,
  });
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.modules, ['[project]/app/client.tsx']);
  assert.equal(webIslandCount(r),
    'web islands: 2 modules (0 of 1 in the client registry, 2 outside): "use web" 2, config 0, recorded 0, DOM scan 0');
  const keys = r.web.map(m => m.key);
  assert.match(webIslandCount({ ...r, modules: [] }), /2 modules \(empty client registry\)/);
  assert.match(webIslandCount({ ...r, modules: [keys[0], ...r.modules] }), /1 of 2 in the client registry, 1 outside/);
  assert.equal(webIslandCount({ ...r, modules: keys, web: r.web.slice(0, 1) }),
    'web islands: 1 of 2 client modules (50 %): "use web" 1, config 0, recorded 0, DOM scan 0');
  assert.match(webIslandCount({ ...r, modules: keys }), /2 of 2 client modules \(100 %\).*more than half of client entries/);
});

for (const mode of ['release', 'dev'] as const) {
  test(`a component failing natively for a browser API islands lack renders as its web island; the app's errors stay the app's (${mode})`, async () => {
    const dir = tempProject(mode === 'dev' ? { ...SAFETY_NET_FILES, '.next/dev/server/app/page_client-reference-manifest.js': SAFETY_NET_FILES['.next/server/app/page_client-reference-manifest.js'] } : SAFETY_NET_FILES);
    const outFile = path.join(dir, `out/islands.${mode}.js`);
    const r = await buildIslands({ projectDir: dir, outFile, mode, watch: mode === 'dev', ...(mode === 'release' ? { loading: 'lazy' as const } : {}) });
    try {
      assert.ok(r.ok, r.error);
      assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/chart.tsx']);
      if (process.env.NN_DEBUG) console.log(JSON.stringify(r.webDeps));
      const s = runScenario(outFile, 'safety-net.js');
      assert.ok(s.ok, s.output);
    } finally {
      await (r as { close?: () => Promise<void> }).close?.();
    }
  });
}

test('next-native.web-islands.json: entries by file or package, read into dom.web as "recorded"', () => {
  const dir = tempProject({ 'next-native.config.json': JSON.stringify({ dom: { web: ['app/a.tsx'] } }) });
  const root = fs.realpathSync(dir);
  assert.equal(recordEntry(dir, root, '[project]/app/editor.tsx#default'), 'app/editor.tsx');
  assert.equal(recordEntry(dir, root, '[project]/node_modules/@acme/editor/dist/x.mjs#Editor'), '@acme/editor');
  assert.deepEqual(record(dir, [{ entry: 'app/editor.tsx', why: 'w' }, { entry: 'app/a.tsx', why: 'w' }], 'dev ios'), ['app/editor.tsx', 'app/a.tsx']);
  assert.deepEqual(record(dir, [{ entry: 'app/editor.tsx', why: 'again' }], 'build'), [], 'kept once');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, RECORD_FILE), 'utf8'));
  assert.deepEqual(Object.keys(saved.web), ['app/a.tsx', 'app/editor.tsx']);
  assert.equal(saved.web['app/editor.tsx'].found, 'dev ios');
  const dom = readConfig(dir).dom;
  assert.deepEqual(dom.web, ['app/a.tsx', 'app/editor.tsx']);
  assert.deepEqual(dom.recorded, ['app/a.tsx', 'app/editor.tsx']);
});

test('next-native dev records the component a device\'s safety-net line names (and nothing else)', () => {
  const dir = tempProject({});
  const root = path.dirname(fs.realpathSync(dir)); // a monorepo: keys from the module root
  const project = path.basename(dir);
  const line = `next-native: client component ${project}/app/editor.tsx#default needs a DOM (read \`element.computedStyleMap\`, which native islands lack, then threw TypeError: x (In 'a()')); safety net: it renders as a web island in its spot (1 of 3 client components this run). …`;
  assert.equal(recordLogLine(dir, root, 'next-native: client component app/x.tsx needs a DOM (Can\'t find variable: Range). Client components run natively…', 'ios'), null, 'the plain DOM-gap line is no fallback');
  assert.equal(recordLogLine(dir, root, line, 'ios', new Date('2026-12-09T10:00:00Z')), 'app/editor.tsx');
  assert.equal(recordLogLine(dir, root, line, 'android'), null, 'once');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, RECORD_FILE), 'utf8')).web['app/editor.tsx'];
  assert.deepEqual(saved, { why: "read `element.computedStyleMap`, which native islands lack, then threw TypeError: x (In 'a()')", found: 'next-native dev, ios, 2026-12-09' });
});

test('a failed effect after a feature check must not create a web rule in the next build', async () => {
  const cases = [
    'globalThis.supported = !!el.computedStyleMap; throw Error("wrong total")',
    'el.computedStyleMap?.(); throw Error("wrong currency")',
    'try { el.computedStyleMap() } catch {} throw RangeError("wrong quantity")',
    'globalThis.supported = "computedStyleMap" in el; throw TypeError("invalid input")',
    'el.computedStyleMap()',
    'el.animate([{opacity: 0}, {opacity: 1}])',
    'globalThis.supported = !!el.computedStyleMap; throw TypeError("wrong account")',
    'el.computedStyleMap?.(); throw TypeError("wrong discount")',
    'try { el.computedStyleMap() } catch {} throw TypeError("caught a different error")',
    'el.animate((() => { throw TypeError("bad argument") })())',
    'void Reflect.get(el, "ownerDocument").caretRangeFromPoint; throw TypeError("missing item")',
    'void el.animate; const obj = {}; obj.nothing()',
    'el["computedStyleMap"]()',
    'el?.animate([])',
    'Reflect.get(el, "ownerDocument").caretRangeFromPoint(0, 0)',
  ];
  const entries = cases.map((_, i) => `app/case${i}.tsx`);
  const files: Record<string, string> = {};
  const refs = entries.map((_, i) => `${i + 1}:I["${i + 1}",[],"default"]`);
  const children = entries.map((_, i) => ['$', '$L' + (i + 1), null, {}]);
  files['.next/server/app/index.rsc'] = '#' + [...refs, '0:' + JSON.stringify({ f: [['$', 'div', null, { children }]] }), ''].join('\n');
  const clientModules = Object.fromEntries(entries.map((name, i) => ['[project]/' + name, { id: String(i + 1) }]));
  files['.next/server/app/page_client-reference-manifest.js'] =
    'globalThis.__RSC_MANIFEST = {};\nglobalThis.__RSC_MANIFEST["/page"] = ' + JSON.stringify({ clientModules }) + ';';
  for (const [i, body] of cases.entries()) {
    files[entries[i]] = CLIENT + `export default function Sample() {
      const r = useRef(null);
      useLayoutEffect(() => { const el = r.current; ${body} }, []);
      return <div ref={r} />;
    }`;
  }
  const dir = tempProject(files);
  const outFile = path.join(dir, 'first/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, []);
  const result = await renderPass({ projectDir: dir, nextDir: path.join(dir, '.next'), islandsFile: outFile });
  assert.equal(result.islands, cases.length, JSON.stringify({ modules: r.modules, result }));
  assert.deepEqual(result.notChecked.map((n) => n.key).sort(),
    [0, 1, 2, 3, 6, 7, 8, 9, 10, 11].map(i => '[project]/' + entries[i] + '#default').sort());
  record(dir, result.found.map((f) => ({ entry: recordEntry(dir, fs.realpathSync(dir), f.key), why: f.why })), 'test');
  const next = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'second/islands.js'), mode: 'release' });
  assert.ok(next.ok, next.error);
  assert.deepEqual(next.web.map((w) => w.key).sort(), [4, 5, 12, 13, 14].map(i => '[project]/' + entries[i]).sort());
});

test('the build\'s render pass: a prerendered route\'s client components render once in Node with the release bundle; what would fall back is found', async () => {
  // a Flight payload as next build prerenders it (Next 16.4, Cache Components): its complete byte (`#`), client
  // references by id (the manifest's; an async module's row has a 4th item), elements as `$L` rows, child segments in a
  // Map (`$Q`)
  const payload = '#' + ['1:I["2",[],"default"]', '2:I["3",[],"default",1]', '3:I["7",[],"default"]', '4:I["5",[],"default"]', '5:I["8",[],"default"]', '6:I["9",[],"default"]',
    '9:[["a",["$","$L2",null,{}]],["b",["$","$L3",null,{}]]]',
    '0:{"f":[["$","div",null,{"children":[["$","$L1",null,{"children":["$","p",null,{"children":"server"}]}],["$","$L4",null,{}],["$","$L5",null,{}],["$","$L6",null,{}]]}]],"m":"$Q9"}', ''].join('\n');
  const dir = tempProject({ ...SAFETY_NET_FILES, '.next/server/app/index.rsc': payload, '.next/server/app/other.segments/x.rsc': payload });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const pass = await renderPass({ projectDir: dir, nextDir: path.join(dir, '.next'), islandsFile: outFile });
  assert.equal(pass.routes, 1, 'not the segment prefetches');
  assert.equal(pass.islands, 6);
  assert.deepEqual(pass.found.map((f) => f.key), ['[project]/app/gap-render.tsx#default', '[project]/app/gap-read.tsx#default']);
  assert.match(pass.found[1].why, /read `element\.computedStyleMap`/);
  assert.deepEqual(pass.notChecked.map((n) => n.key).sort(), ['[project]/app/app-bug.tsx#default', '[project]/app/stand-in.tsx#default', '[project]/app/str-bug.tsx#default'], 'not judged: the app\'s own errors (one naming an element), a failure where the pass stands in');
  assert.equal(pass.notChecked.find((n) => n.key.includes('app-bug'))!.error, 'app bug');
  assert.match(pass.notChecked.find((n) => n.key.includes('stand-in'))!.error, /stands in for a native API/);
  assert.deepEqual(pass.skipped, []);
  // (stand-in's unhandled rejection stayed in the pass's worker: this test would fail on it)
  const again = await renderPass({ projectDir: dir, nextDir: path.join(dir, '.next'), islandsFile: outFile });
  assert.equal(again.cached, true, 'the same bundle and payloads: the last answer');
  assert.deepEqual(again.found, pass.found);
  // two builds of one app into two folders (bundle.test's warm guard: this compiler and the merge base's, alternating)
  // keep both answers
  fs.cpSync(path.dirname(outFile), path.join(dir, 'copy'), { recursive: true });
  assert.equal((await renderPass({ projectDir: dir, nextDir: path.join(dir, '.next'), islandsFile: path.join(dir, 'copy/islands.js') })).cached, undefined, 'another bundle file: rendered');
  assert.equal((await renderPass({ projectDir: dir, nextDir: path.join(dir, '.next'), islandsFile: outFile })).cached, true, 'the first one\'s answer is kept');
});
