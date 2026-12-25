// A web island's render error while native has not answered its context reads yet (src/runtime/webview/island.js
// contextReads): island-error-boundary's skeptic (probe /r3, /r2: iOS 27.0 sim and emulator showed global-error.js,
// "useV must be used within Prov", where Chrome shows the island with the context). The island read a native
// provider's context tolerantly in its first render (`useContext(Ctx) ?? "none"`: reported at the commit) and needs it
// in a second render a mount effect causes, before native's props with the value arrive. MAIN (2e69a88e) sent that error
// to native as `render` (the read was already reported: onUncaughtError's reportReads() false), and native now swaps in
// global-error.js; the error is not the app's: the answer renders the island again, with the value. An error after the
// answer is the app's and still reaches native.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/web-island-context-reads.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, createElement, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { reviver } from '../../runtime/webview/props.js';

const source = readFileSync(new URL('../../runtime/webview/island.js', import.meta.url), 'utf8');
const start = source.indexOf('function contextReads(');

test('web island: a render error before native answers a reported context read renders again with it; one after is the app\'s', async () => {
  assert.ok(start >= 0, 'island.js has contextReads (MAIN: an error after the read was reported reached fail("render"): global-error.js)');
  type Reads = { props(ids: string[], report?: (ids: string[]) => Promise<void>): void; read(id: string): boolean; report(): boolean; threw(): boolean };
  const contextReads = new Function(`${source.slice(start, source.indexOf('\n}\n', start) + 2)}; return contextReads;`)() as () => Reads;
  const { createRequire, register } = await import('node:module');
  register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
    return next(s === 'react-reconciler/constants' ? 'react-reconciler/constants.js' : s, c);
  }`));
  const { createHostConfig } = await import('../../runtime/host-config.js');
  const Reconciler = createRequire(import.meta.url)('react-reconciler');
  const reconciler = Reconciler(createHostConfig({ commit() {} }).config);
  const Ctx = createContext<string | null>(null);
  const Committed = ({ done, children }: { done: () => void; children?: ReactNode }) => { useLayoutEffect(done); return children; };

  // island.js's page with `reads` for __nnCtxRead (compiler/context-ids.ts makes useContext report the read) and its
  // render(propsJSON): native holds "ctx" back until the page reports the read, then sends its value
  const run = async (island: (reads: Reads) => ReactNode, strict: boolean) => {
    const reads = contextReads(), failed: string[] = [];
    let asked: string[] = [];
    const settle = async () => {
      reconciler.flushSyncWork();
      for (let i = 0; i < 5; i++) { reconciler.flushPassiveEffects(); reconciler.flushSyncWork(); await new Promise((r) => setTimeout(r, 5)); }
    };
    const root = reconciler.createContainer({ rootId: -1 }, 1, null, strict, null, '', (e: Error) => { if (!reads.threw()) failed.push(e.message); },
      () => {}, () => {}, () => {});
    const render = (value: string | null) => {
      reads.props(value == null ? ['ctx'] : [], value == null ? async (ids) => { asked.push(...ids); } : undefined);
      let el: ReactNode = createElement('main', null, island(reads));
      if (value != null) el = createElement(Ctx.Provider, { value }, el);
      reconciler.updateContainerSync(createElement(Committed, { done: () => { reads.report(); } }, el), root, null, null);
    };
    render(null); // the mount: "ctx" held back
    await settle(); // its commit reports the read, its mount effect renders again: the error, before the answer
    const before = { asked, failed: [...failed] };
    asked = [];
    render('V1'); // native's answer
    await settle();
    return { before, failed, asked };
  };
  const useV = (reads: Reads) => { reads.read('ctx'); const v = useContext(Ctx); if (v == null) throw new Error('useV must be used within Prov'); return v; };

  for (const strict of [false, true]) {
    // /r3: the island's own module
    const shown3: string[] = [];
    const Inner3 = ({ reads }: { reads: Reads }) => { const v = useV(reads); shown3.push(v); return v; };
    const Own = ({ reads }: { reads: Reads }) => {
      reads.read('ctx');
      const v = useContext(Ctx) ?? 'none';
      const [m, setM] = useState(false);
      useEffect(() => { setM(true); }, []);
      return createElement('div', null, 'own ctx ' + v, m ? createElement(Inner3, { reads }) : 'not mounted');
    };
    const r3 = await run((reads) => createElement(Own, { reads }), strict);
    assert.deepEqual(r3.before, { asked: ['ctx'], failed: [] }, `/r3 (strict ${strict}): the read reported, the error before the answer not the app's`);
    assert.deepEqual(r3.failed, [], `/r3 (strict ${strict}): nothing reaches native after the answer`);
    assert.ok(shown3.includes('V1'), `/r3 (strict ${strict}): rendered with the value: ${JSON.stringify(shown3)}`);

    // /r2: in a crossing component of the island's server children (props.js's Guard: after its first render, a throw
    // goes on to the island's root)
    const shown2: string[] = [];
    let current: Reads | null = null;
    const Inner2 = () => { const v = useV(current!); shown2.push(v); return v; };
    const Late = () => { const [m, setM] = useState(false); useEffect(() => { setM(true); }, []); return m ? createElement(Inner2) : 'not mounted'; };
    const Box = ({ children }: { children: ReactNode }) => { current!.read('ctx'); return createElement('div', null, 'box ctx ' + (useContext(Ctx) ?? 'none'), children); };
    const revive = reviver({ w: () => ({ Late }) }, () => () => {}, () => {});
    const r2 = await run((reads) => {
      current = reads;
      const props = revive(JSON.stringify({ children: { $nnEl: { module: 'w', export: 'Late', props: {} } } })) as { children: ReactNode };
      return createElement(Box, null, props.children);
    }, strict);
    assert.deepEqual(r2.before, { asked: ['ctx'], failed: [] }, `/r2 (strict ${strict})`);
    assert.deepEqual(r2.failed, [], `/r2 (strict ${strict}): nothing reaches native after the answer`);
    assert.ok(shown2.includes('V1'), `/r2 (strict ${strict}): rendered with the value: ${JSON.stringify(shown2)}`);

    // the app's own error: it throws with the value too; after the answer it reaches native (fail('render'))
    const Broken = ({ reads }: { reads: Reads }) => {
      reads.read('ctx');
      const v = useContext(Ctx) ?? 'none';
      const [m, setM] = useState(false);
      useEffect(() => { setM(true); }, []);
      if (m) throw new Error('SKAPP ' + v);
      return v;
    };
    const app = await run((reads) => createElement(Broken, { reads }), strict);
    assert.deepEqual(app.before.failed, [], `app error (strict ${strict}): before the answer, not yet`);
    assert.deepEqual(app.failed, ['SKAPP V1'], `app error (strict ${strict}): after the answer it reaches native`);

    // a read in a render the island asked for itself, after its commit reported the first (a menu it opened, what a
    // Suspense held back): the caller is told, and reports it (island.js __nnCtxRead; MAIN never did: the default for good)
    const late = contextReads(), sent: string[][] = [];
    late.props(['a', 'b'], async (ids) => { sent.push(ids); });
    assert.deepEqual([late.read('a'), late.report(), late.read('a'), late.read('x')], [true, true, false, false]);
    assert.deepEqual([late.read('b'), late.report(), sent], [true, true, [['a'], ['b']]]);

    // no context read pending: an error reaches native at once (island-error-boundary's /e3)
    const reads = contextReads();
    reads.props([], undefined);
    assert.equal(reads.threw(), false, 'nothing read: the error is the app\'s');
  }
});
