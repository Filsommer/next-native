// The native providers' contexts in a web island's page (src/runtime/webview/provide.js): a value that arrives after the
// page read the context updates the island. island-context-remount (scaffold-eth: next-themes above a whole-page island):
// MAIN put a provider around the island once native sent the value, a new root type, and React mounted the whole tree
// again: effects twice, state lost (the app's toast twice, Chrome once).
// Run: node --experimental-strip-types --no-warnings src/compiler/test/web-island-context-provide.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { Component, createContext, createElement, useContext, useEffect, useLayoutEffect, useState, type Context, type ReactNode } from 'react';
import '../../runtime/contexts.js';
import { provider, retry } from '../../runtime/webview/provide.js';
import { guarded, reviver } from '../../runtime/webview/props.js';

type Ctx = { values?: [string, unknown][]; held?: string[] };
const tag = <T,>(c: Context<T>, id: string) => (globalThis as { __nnCtx?: (c: Context<T>, id: string) => Context<T> }).__nnCtx!(c, id);

async function page() {
  const { createRequire, register } = await import('node:module');
  register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
    return next(s === 'react-reconciler/constants' ? 'react-reconciler/constants.js' : s, c);
  }`));
  const { createHostConfig } = await import('../../runtime/host-config.js');
  const Reconciler = createRequire(import.meta.url)('react-reconciler');
  const reconciler = Reconciler(createHostConfig({ commit() {} }).config);
  return (strict: boolean) => {
    const errors: string[] = [], caughts: string[] = [], caught = new Set<Component>();
    const root = reconciler.createContainer({ rootId: -1 }, 1, null, strict, null, '', (e: Error) => errors.push(e.message),
      (e: Error, info: { errorBoundary?: Component }) => { caughts.push(e.message); if (info.errorBoundary) caught.add(info.errorBoundary); }, () => {}, () => {});
    const Committed = ({ children }: { children?: ReactNode }) => { useLayoutEffect(() => {}); return children; };
    let last: Ctx = {};
    const provide = provider(() => queueMicrotask(() => { render(last); })) as (ctx: Ctx, el: ReactNode, raw?: Ctx) => ReactNode;
    const revive = reviver({}, () => () => {}, () => {}) as (json: string) => Ctx;
    // island.js's render(): the island's element kept while its own props are the same
    let island: ReactNode = null, around = (el: ReactNode) => el;
    const render = (ctx: Ctx) => { // (each render parses the props' JSON)
      last = ctx;
      reconciler.updateContainerSync(createElement(Committed, null, around(provide(revive(JSON.stringify(ctx)), island, JSON.parse(JSON.stringify(ctx))))), root, null, null);
      for (const b of caught) retry(b);
      caught.clear();
    };
    const settle = async () => { for (let i = 0; i < 5; i++) { reconciler.flushSyncWork(); reconciler.flushPassiveEffects(); await new Promise((r) => setTimeout(r, 2)); } };
    return { errors, caughts, async show(ctx: Ctx, el?: ReactNode, wrap?: (el: ReactNode) => ReactNode) { if (el) island = el; if (wrap) around = wrap; render(ctx); await settle(); } };
  };
}

for (const strict of [false, true]) test(`web island: a context's value arrives as an update (strict ${strict})`, async () => {
  const mount = await page();
  const log: string[] = [];
  const seen = (id: string, v: unknown) => { log.push(`${id} ${String(v)}`); };
  const A = tag(createContext<string | null>(null), `a${strict}`), B = tag(createContext('b0'), `b${strict}`);
  const ids = { a: `a${strict}`, b: `b${strict}` };
  let mounts = 0, instances = 0, open: (v: boolean) => void = () => {};
  const Menu = () => { seen('menu', useContext(B)); return null; };
  const Leaf = () => { useEffect(() => { mounts++; }, []); return null; };
  const Page = () => {
    const [inst] = useState(() => ++instances), [on, set] = useState(false);
    open = set;
    seen(`page ${inst}`, useContext(A) ?? 'none');
    return createElement('main', null, createElement(Leaf), on ? createElement(Menu) : null);
  };
  const p = mount(strict);
  await p.show({ held: [ids.a, ids.b] }, createElement(Page)); // the mount: both held back
  const mounted = mounts, first = instances;
  await p.show({ values: [[ids.a, 'A1']], held: [ids.b] }); // native's answer to the first render's read
  assert.equal(log.at(-1), `page ${log.at(-1)!.split(' ')[1]} A1`);
  open(true); // a menu that reads the second context for the first time
  await p.show({ values: [[ids.a, 'A1']], held: [ids.b] });
  assert.equal(log.at(-1), 'menu b0');
  await p.show({ values: [[ids.a, 'A1'], [ids.b, 'B1']] });
  assert.equal(log.at(-1), 'menu B1');
  await p.show({ values: [[ids.b, 'B1'], [ids.a, 'A2']] }); // another order, a changed value
  assert.ok(log.includes(`page ${first} A2`) || log.some((l) => /^page \d A2$/.test(l)));
  assert.deepEqual([mounts, instances], [mounted, first], 'one mount, its state kept, the menu open');
  // only what reads the changed context renders (island.js keeps the element; object values: below): the menu's value alone changes
  log.length = 0;
  await p.show({ values: [[ids.a, 'A2'], [ids.b, 'B2']] });
  assert.deepEqual([...new Set(log)], ['menu B2']);
  // sent no more (its value cannot cross any more): the default again, nothing mounted again
  await p.show({ values: [[ids.b, 'B2']], held: [] });
  assert.ok(log.some((l) => / none$/.test(l)));
  assert.deepEqual([mounts, instances, p.errors], [mounted, first, []]);
});

test('web island: a held context is what is above it: the default, or a provider of $nnCtx.wrap; a sent value wins; its own providers stay', async () => {
  const p = (await page())(false);
  const C = tag(createContext('c0'), 'c');
  const log: string[] = [];
  const Read = () => { log.push(useContext(C)); return null; };
  class ByType extends Component { static contextType = C; declare context: string; render() { log.push('class ' + this.context); return null; } }
  const island = createElement('main', null, createElement(Read), createElement(ByType), createElement(C.Provider, { value: 'own' }, createElement(Read)));
  const wrap = (el: ReactNode) => createElement(C.Provider, { value: 'wrapped' }, el);
  await p.show({ held: ['c'] }, island);
  assert.deepEqual(log.splice(0), ['c0', 'class c0', 'own']);
  await p.show({ held: ['c'] }, undefined, wrap);
  assert.deepEqual(log.splice(0), ['wrapped', 'class wrapped', 'own']);
  await p.show({ values: [['c', 'native']] });
  assert.deepEqual(log.splice(0, 2), ['native', 'class native']);
  assert.ok(log.every((v) => v === 'own'), log.join());
});

test('web island: a context whose module evaluates after the mount (an import() in the island) has its provider already', async () => {
  const p = (await page())(false);
  const log: string[] = [];
  let mounts = 0, load: (el: ReactNode) => void = () => {};
  const Page = () => { const [el, set] = useState<ReactNode>(null); load = set; useEffect(() => { mounts++; }, []); return createElement('main', null, el); };
  await p.show({ held: ['late'] }, createElement(Page));
  const L = tag(createContext('default'), 'late'); // the module evaluates
  const Lazy = () => { log.push(useContext(L)); return null; };
  await Promise.resolve();
  load(createElement(Lazy));
  await p.show({ held: ['late'] });
  assert.deepEqual([...new Set(log.splice(0))], ['default']);
  await p.show({ values: [['late', 'V']] });
  assert.deepEqual([log.at(-1), mounts], ['V', 1]);
  // its createContext runs again: the id is ambiguous, no value of native's is given to either
  tag(createContext('other'), 'late');
  await p.show({ values: [['late', 'W']] });
  assert.deepEqual([log.at(-1), mounts], ['default', 1]);
});

test('web island: an object value keeps its identity while its JSON is the same (another context or the route changed)', async () => {
  const p = (await page())(false);
  type Obj = { a: string; at: Date; list: { n: number }[] };
  const A = tag(createContext<Obj | null>(null), 'oa'), B = tag(createContext<{ b: number } | null>(null), 'ob');
  const log: string[] = [];
  const ReadA = () => { const a = useContext(A); useEffect(() => { log.push(`a ${a && a.a} ${a && a.at.getTime()} ${a && a.list.length}`); }, [a]); return null; };
  const ReadB = () => { const b = useContext(B); useEffect(() => { log.push(`b ${b && b.b}`); }, [b]); return null; };
  const a = { a: 'A', at: { $nnDate: '1970-01-01T00:00:00.005Z' }, list: [{ n: 1 }] };
  await p.show({ held: ['oa', 'ob'] }, createElement('main', null, createElement(ReadA), createElement(ReadB)));
  for (const n of [0, 1, 2, 3, 3]) await p.show({ values: [['ob', { b: n }], ['oa', a]] }); // (the last: a route change)
  assert.deepEqual(log, ['a null null null', 'b null', 'a A 5 1', 'b 0', 'b 1', 'b 2', 'b 3']);
  log.length = 0;
  await p.show({ values: [['ob', { b: 3 }], ['oa', { ...a, list: [] }]] });
  assert.deepEqual(log, ['a A 5 0']);
});

class Boundary extends Component<{ children?: ReactNode }, { failed?: string }> {
  state: { failed?: string } = {};
  static getDerivedStateFromError(e: Error) { return { failed: e.message }; }
  render() { return this.state.failed ? 'FALLBACK ' + this.state.failed : this.props.children; }
}
for (const strict of [false, true]) test(`web island: the answer retries what a boundary caught meanwhile, and nothing outside it (strict ${strict})`, async () => {
  const p = (await page())(strict);
  const A = tag(createContext<string | null>(null), `ra${strict}`), id = `ra${strict}`;
  const seen: string[] = [];
  let mounts = 0, instances = 0, open: (v: boolean) => void = () => {};
  // /panel: an app error of its own, in its own boundary, beside a tolerant read; /chain, /caught: strict reads
  const Bad = (): ReactNode => { throw new Error('app error'); };
  const Strict = () => { const a = useContext(A); if (a == null) throw new Error('no A'); seen.push('strict ' + a); return null; };
  const Panel = () => { seen.push('panel ' + (useContext(A) ?? 'none')); return createElement(Boundary, null, createElement(Bad)); };
  const Kept = () => { useEffect(() => { mounts++; }, []); return null; };
  const Server = guarded(Strict, 'm', () => {}); // a server child's Guard
  const Page = () => {
    const [inst] = useState(() => ++instances), [on, set] = useState(false);
    open = set;
    seen.push('page ' + inst);
    return createElement('main', null, createElement(Kept), on ? [createElement(Panel, { key: 1 }), createElement(Boundary, { key: 2 }, createElement(Strict)), createElement(Server, { key: 3 })] : null);
  };
  await p.show({ held: [id] }, createElement(Page));
  const before = [mounts, instances];
  open(true);
  await p.show({ held: [id] });
  assert.ok(p.caughts.includes('no A') && p.caughts.includes('app error') && !seen.includes('strict A1'));
  p.caughts.length = seen.length = 0;
  await p.show({ values: [[id, 'A1']] });
  assert.ok(seen.includes('panel A1'), seen.join());
  assert.ok(seen.filter((s) => s === 'strict A1').length >= 2, 'the boundary and the Guard show it: ' + seen.join());
  assert.deepEqual([...new Set(p.caughts)], ['app error']); // the app's own error: its boundary's fallback again
  assert.ok(!seen.some((s) => s.startsWith('page')), 'the page did not render');
  assert.deepEqual([mounts, instances, p.errors], [...before, []]);
});

test('web island: island.js never mounts the root again for a caught error', () => {
  const source = readFileSync(new URL('../../runtime/webview/island.js', import.meta.url), 'utf8');
  assert.match(source, /createElement\(Committed, \{ done:/);
  assert.match(source, /retry\(/);
});
