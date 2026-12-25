// Zustand stores shared between native client components and web islands (dom-scan-matches-lite fix; runtime/stores.js,
// compiler/context-ids.ts tagStores). On Edge a native AuthProvider ended the session probe in its copy of the auth
// store and the web island login page kept waiting on its own ("Loading…" for good). Here: the call forms are tagged in
// a project module and not in a package's, and in JavaScriptCore with the real islands bundle the native copy answers an
// island page's hello with its state, takes the page's changes (a native component re-renders) and sends its own.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/island-stores.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { storeCalls, tagStores } from '../context-ids.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-stores-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('store ids: zustand create / create<T>()() / createStore, imported under any name, in source order', () => {
  const code = 'import { create } from "zustand";\nimport { createStore as cs } from "zustand/vanilla";\nimport { useStore } from "zustand";\n'
    + 'export const useA = create<A>((set) => ({ n: 0 }));\nexport const useB = create<B>()((set) => ({ m: 1 }));\n'
    + 'export const c = cs(() => ({ k: 2 }));\nexport const r = useStore(c);\n';
  assert.equal(storeCalls(code, 'ts').length, 3);
  const out = tagStores(code, 'stores/a.ts', 'ts')!;
  assert.match(out, /\(globalThis\.__nnStore\|\|\(s=>s\)\)\(create<A>\(\(set\) => \(\{ n: 0 \}\)\),"stores\/a\.ts:s0"\)/);
  assert.match(out, /\(create<B>\(\),"stores\/a\.ts:s1"\)\(\(set\) => \(\{ m: 1 \}\)\)/);
  assert.match(out, /\(cs\(\(\) => \(\{ k: 2 \}\)\),"stores\/a\.ts:s2"\)/);
  assert.match(out, /const r = useStore\(c\);/, 'reads are left alone');
  assert.equal(tagStores('import { create } from "./mine";\nconst s = create(() => ({}));', 'x.ts', 'ts'), null, 'not zustand');
  assert.match(tagStores('import create from "zustand";\nconst s = create(() => ({}));', 'x.ts', 'ts')!, /__nnStore/, 'v3 default import');
});

test('store ids follow the imported binding through nested scopes and aliases', () => {
  const code = `import { create as make } from "zustand";
    const first = make(() => ({ value: 1 }));
    function display(make) { return () => make(); }
    const alias = ({ create: make }) => make();
    { const make = () => 1; make(); }
    function local() { make(); function make() {} }
    function hoisted() { if (true) { var make = () => 1; } make(); }
    try { throw () => 1 } catch (make) { make(); }
    const named = function make() { return make(); };
    for (const make of []) make();
    const last = () => make<Store>()(() => ({ value: 2 }));`;
  const spans = storeCalls(code, 'ts');
  assert.deepEqual(spans.map(([a, b]) => code.slice(a, b)), ['make(() => ({ value: 1 }))', 'make<Store>()']);
  const out = tagStores(code, 'stores.ts', 'ts')!;
  assert.match(out, /make<Store>\(\),"stores\.ts:s1"/);
  assert.equal(tagStores('import { create } from "zustand"; function display(create) { return create(); }', 'x.js', 'js'), null);
  assert.equal(tagStores('import type { create } from "zustand"; create();', 'x.ts', 'ts'), null);
  assert.equal(tagStores('import { type create } from "zustand"; create();', 'x.ts', 'ts'), null);
});

const KEY = '[project]/app/probe.tsx';
const FILES: Record<string, string> = {
  'stores/auth.ts': `import { create } from "zustand";
export const useAuth = create<{ isLoading: boolean; user: { name: string } | null; at: Date; finish(): void }>((set) => ({
  isLoading: true, user: null, at: new Date(0), finish: () => set({ isLoading: false }),
}));
`,
  'app/probe.tsx': `"use client";
import { useEffect } from "react";
import { useAuth } from "../stores/auth";
export function Probe() {
  const isLoading = useAuth((s) => s.isLoading);
  const user = useAuth((s) => s.user);
  useEffect(() => { useAuth.getState().finish(); }, []);
  return <p>{"auth " + (isLoading ? "loading" : "done") + " " + (user ? user.name : "nobody")}</p>;
}
`,
  '.next/server/app/page_client-reference-manifest.js': `globalThis.__RSC_MANIFEST = { "/page": {"clientModules":{"${KEY}":{"id":"0"}}} };`,
};

test('a native copy of a store and an island page\'s keep their plain state in step over the window event channel', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), []);
  const id = 'stores/auth.ts:s0';
  const island = (detail: object) => `__nnWebEvent("island", ${JSON.stringify(JSON.stringify({ type: 'nn-store', bubbles: false, cancelable: false, custom: true, detail: { ...detail, from: 'page1' } }))});`;
  fs.writeFileSync(path.join(dir, 'scenario.js'), `var sent = [];
__nnWeb.windowEvent = function (json) { var m = JSON.parse(json); if (m.type === "nn-store") sent.push(m.detail); };
var read = function () { return JSON.stringify(nn.tree(-1)); };
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "${KEY}", "Probe", "{}"); } },
  { name: "wait", run: function () {} },
  { name: "native made the store: it says so, and the probe ended natively", run: function () {
    nn.check(sent.some(function (d) { return d.op === "hello" && d.id === "${id}"; }), "hello: " + JSON.stringify(sent));
    nn.check(/auth done nobody/.test(read()), "native copy: " + read());
    sent.length = 0;
  } },
  { name: "an island page that made it says hello: native answers with its plain state", run: function () { ${island({ op: 'hello', id })} } },
  { name: "wait", run: function () {} },
  { name: "the answer", run: function () {
    var a = sent.filter(function (d) { return d.op === "state"; })[0];
    nn.check(a && a.id === "${id}" && a.set.isLoading === false && a.set.user === null && !("finish" in a.set) && !("at" in a.set), "state: " + JSON.stringify(sent));
    sent.length = 0;
  } },
  { name: "the page signs in: native takes it, its component re-renders, nothing echoes", run: function () { ${island({ op: 'set', id, set: { user: { name: 'ada' } }, unset: [] })} } },
  { name: "wait", run: function () {} },
  { name: "taken", run: function () {
    nn.check(/auth done ada/.test(read()), "native after the page's change: " + read());
    nn.check(sent.length === 0, "no echo: " + JSON.stringify(sent));
  } },
  { name: "the page replaces its state, native keeps its own finish action", run: function () {
    ${island({ op: 'set', id, set: {}, unset: ['user', 'finish'], remove: ['user', 'finish'] })}
  } },
  { name: "after replacement", run: function () {
    nn.check(/auth done nobody/.test(read()) && sent.length === 0, "removed with no echo: " + read());
  } },
  { name: "native changes it: the pages get the change", run: function () { __nnMountIsland(-2, "${KEY}", "Probe", "{}"); } },
  { name: "wait", run: function () {} },
  { name: "sent", run: function () {
    nn.check(sent.length === 0, "an unchanged value is not sent: " + JSON.stringify(sent));
  } },
];
`);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
  assert.doesNotMatch(s.output, /threw natively|EXCEPTION|js ERROR/, s.output);
});

// The island page's side (stores.js as the web islands page runs it: no __nnWebEvent there). Edge: the chart provider's
// page sent its hello before its channel was up (lost), kept the auth store's first state, and its answer to the login
// page's hello put native's and the login page's copies back to "loading".
test('an island page holds its hellos until its channel is up and never answers another page\'s hello', async () => {
  const target = new EventTarget(), sent: { op: string; id: string; from: string }[] = [];
  const g = globalThis as unknown as Record<string, unknown>;
  g.addEventListener = target.addEventListener.bind(target);
  g.dispatchEvent = (e: CustomEvent) => { sent.push(e.detail); return target.dispatchEvent(e); };
  const { createStore } = await import('zustand/vanilla');
  await import('../../runtime/stores.js');
  const share = g.__nnStore as (s: unknown, id: string) => { getState(): { isLoading: boolean }; setState(p: { isLoading: boolean }): void };
  const store = share(createStore(() => ({ isLoading: true })), 'stores/auth.ts:s0');
  const tick = () => new Promise((r) => setTimeout(r, 5));
  await tick();
  assert.equal(sent.length, 0, 'no hello before the channel is up');
  (g.__nnStoresReady as () => void)();
  await tick();
  assert.deepEqual(sent.map((d) => d.op), ['hello']);
  const other = (detail: object) => target.dispatchEvent(new CustomEvent('nn-store', { detail: { id: 'stores/auth.ts:s0', from: 'other', ...detail } }));
  other({ op: 'hello' });
  assert.deepEqual(sent.map((d) => d.op), ['hello'], 'another page\'s hello: no answer from a page');
  other({ op: 'state', set: { isLoading: false }, unset: [] });
  assert.equal(store.getState().isLoading, false, 'native\'s answer taken');
  assert.deepEqual(sent.map((d) => d.op), ['hello'], 'and not sent back');
  store.setState({ isLoading: true });
  assert.deepEqual(sent.map((d) => d.op), ['hello', 'set'], 'its own change goes out');
});

test('store replacement removes shared keys both ways without losing local actions or echoing', async () => {
  const { runInNewContext } = await import('node:vm');
  const { createStore } = await import('zustand/vanilla');
  const src = fs.readFileSync(new URL('../../runtime/stores.js', import.meta.url), 'utf8').replace('export {};', '');
  const bus = new EventTarget();
  const sent: { op: string; set: object; unset: string[]; remove?: string[] }[] = [];
  function copy(native: boolean) {
    const side = runInNewContext(src + '\n__nnStoresReady(); globalThis', {
      CustomEvent, setTimeout: (fn: () => void) => fn(), __nnWebEvent: native ? () => {} : undefined,
      addEventListener: bus.addEventListener.bind(bus),
      dispatchEvent(event: CustomEvent) {
        const detail = JSON.parse(JSON.stringify(event.detail));
        sent.push(detail);
        bus.dispatchEvent(new CustomEvent(event.type, { detail }));
      },
    });
    const local = { action: () => native, date: new Date(0) };
    const api = createStore<Record<string, unknown>>(() => ({ ...local, page: 'home', selected: 'blue' }));
    side.__nnStore(api, 'filters:s0');
    return { api, local };
  }
  const native = copy(true);
  const web = copy(false);
  sent.length = 0;
  native.api.setState({ ...native.local, page: 'home' }, true);
  assert.ok(!Object.hasOwn(web.api.getState(), 'selected'), 'a deletion alone crosses');
  assert.deepEqual(sent.map(m => m.op), ['set'], 'no echo');
  assert.deepEqual(sent[0].unset, ['selected'], 'old receivers clear the value too');
  assert.equal(web.api.getState().action, web.local.action);
  assert.equal(web.api.getState().date, web.local.date);

  web.api.setState({ selected: undefined });
  assert.ok(Object.hasOwn(native.api.getState(), 'selected'), 'an explicit undefined adds an own key');
  web.api.setState({ page: 'results' }, true);
  assert.ok(!Object.hasOwn(native.api.getState(), 'selected'));
  assert.equal(native.api.getState().page, 'results');
  assert.equal(native.api.getState().action, native.local.action);
  assert.equal(native.api.getState().date, native.local.date);
  assert.deepEqual(sent.map(m => m.op), ['set', 'set', 'set']);

  const late = copy(false);
  assert.ok(!Object.hasOwn(late.api.getState(), 'selected'), 'a late hello cannot resurrect a removed default');
  assert.equal(late.api.getState().page, 'results');
  assert.equal(late.api.getState().action, late.local.action);
  const previous = sent.length;
  bus.dispatchEvent(new CustomEvent('nn-store', { detail: {
    op: 'set', id: 'filters:s0', from: 'old', set: { selected: 'green' }, unset: ['page'],
  } }));
  assert.equal(native.api.getState().selected, 'green');
  assert.ok(Object.hasOwn(native.api.getState(), 'page') && native.api.getState().page === undefined);
  assert.equal(sent.length, previous);
});
