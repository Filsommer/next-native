// The JS runtime's perf findings of the external review (security-review-2-1201 §4 "Perf"), each measured by counting:
// forced layouts of a web island's metrics, context consumers' renders, and the cost of walking an element's siblings.
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/js-runtime-perf.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, register } from 'node:module';
import { test } from 'node:test';
import React from 'react';

const require = createRequire(import.meta.url);
const Reconciler = require('react-reconciler') as (config: unknown) => any;
const TS = import.meta.resolve('typescript'), REACT = import.meta.resolve('react');
// react-reconciler/constants needs its ".js" in Node; next/link and next/navigation are the runtime's shims' imports
// (stubbed: no router here); src/tab-bar/parts.tsx is TSX with extensionless imports (transpiled as the bundler would)
register('data:text/javascript,' + encodeURIComponent(`
const stubs = {
  'next/link': 'import { createElement } from ${JSON.stringify(REACT)}; export default (p) => createElement("a", p);',
  'next/navigation': 'export const usePathname = () => (globalThis.__pathnameReads = (globalThis.__pathnameReads || 0) + 1, "/"); export const useRouter = () => ({ push() {}, replace() {} });',
};
export async function resolve(s, c, next) {
  if (s === 'react' && c.parentURL?.endsWith('/shims/base-ui/overlay.js')) {
    const source = 'export * from ${JSON.stringify(REACT)}; import React from ${JSON.stringify(REACT)};' +
      'export function useSyncExternalStore(...args) { globalThis.__overlayReaders?.add(args[1]); return React.useSyncExternalStore(...args); }';
    return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true };
  }
  if (stubs[s]) return { url: 'data:text/javascript,' + encodeURIComponent(stubs[s]), shortCircuit: true };
  if (c.parentURL && c.parentURL.endsWith('.tsx') && /^\\.\\.?\\/[^.]*$/.test(s)) return next(s + '.ts', c);
  return next(s === 'react-reconciler/constants' ? 'react-reconciler/constants.js' : s, c);
}
export async function load(url, c, next) {
  if (!url.endsWith('.tsx')) return next(url, c);
  const { default: ts } = await import(${JSON.stringify(TS)});
  const source = (await import('node:fs')).readFileSync(new URL(url), 'utf8');
  const out = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  return { format: 'module', source: out.outputText, shortCircuit: true };
}`));
const { createHostConfig } = await import('../../runtime/host-config.js');

/** A React root on the islands' host config (fake native): `render` commits synchronously, effects flushed. */
function mount(el: React.ReactNode) {
  const host = createHostConfig({ commit() {} });
  const reconciler = Reconciler(host.config);
  const root = reconciler.createContainer({ rootId: -1 }, 1, null, false, null, '', console.error, console.error, console.error, () => {});
  const render = (e: React.ReactNode) => { reconciler.updateContainerSync(e, root, null, null); reconciler.flushSyncWork(); reconciler.flushPassiveEffects(); };
  const act = async (fn: () => void) => { fn(); for (let i = 0; i < 5; i++) { await new Promise((r) => setImmediate(r)); reconciler.flushSyncWork(); reconciler.flushPassiveEffects(); } };
  render(el);
  return { host, reconciler, render, act };
}

// ---- 1. a web island's metrics (webview/island.js islandMetrics): forced layouts per mutation frame ----------------
// A stub DOM that lays out like a browser: a style write dirties layout, a geometry read (getBoundingClientRect, a
// Range's rect, scrollTop/Left) on dirty layout is one forced layout. layout() in island.js: islandMetrics, then the
// container's height. Headless Chrome counts the same (CDP Performance.getMetrics LayoutCount, the evidence file).
const islandSource = readFileSync(new URL('../../runtime/webview/island.js', import.meta.url), 'utf8');
const metricsStart = islandSource.indexOf('function islandMetrics(');
const islandMetrics = new Function('getComputedStyle', 'document', `${islandSource.slice(metricsStart, islandSource.indexOf('\n}\n', metricsStart) + 2)}; return islandMetrics;`);

function layoutCounter(grow: boolean) {
  let dirty = true, layouts = 0; // dirty: the mutation that queued the frame
  const read = () => { if (dirty) { layouts++; dirty = false; } };
  const style = () => ({ getPropertyValue: () => '', getPropertyPriority: () => '', setProperty() { dirty = true; }, removeProperty() { dirty = true; } });
  const rect = { left: 0, right: 402, width: 402, top: 0, height: 548, bottom: 548 };
  const el = (cs: Record<string, string>, kids: any[] = []) => ({ nodeType: 1, childNodes: kids, cs: { display: 'block', position: 'static', flexDirection: 'row',
    flexGrow: '0', marginLeft: '0px', marginRight: '0px', marginBottom: '0px', overflowY: 'visible', minHeight: 'auto', ...cs }, style: style(),
  getBoundingClientRect() { read(); return rect; } });
  const list = { isConnected: true, get scrollTop() { read(); return 114; }, get scrollLeft() { read(); return 0; }, scrollTo() {} };
  const page = { get scrollTop() { read(); return 1500; }, get scrollLeft() { read(); return 0; }, scrollTo() {} };
  const root = el({ flexGrow: grow ? '1' : '0' });
  const container = Object.assign(el({ display: 'flex', flexDirection: 'column' }, [root]), { contains: (x: unknown) => x === list });
  const measure = () => {
    islandMetrics((n: any) => n.cs, { scrollingElement: page, createRange: () => ({}) })(container, Object.assign(new Set([list]), { restored: new Map() }));
    container.getBoundingClientRect(); // layout()'s height
    return layouts;
  };
  return measure;
}

test('1. web island metrics: forced layouts per mutation frame (one per probe size; no read/write interleave adds one)', () => {
  const plain = layoutCounter(false)(), growing = layoutCounter(true)();
  console.log(`islandMetrics + layout(): ${plain} forced layouts (a plain root), ${growing} (a flex-grow root)`);
  // the content as mutated, at max-content width, at max-content + 512 px, at 100% x 4000 px (+ at height auto for a
  // growing root), then the container restored (the frame's own layout, which the paint needs anyway)
  assert.equal(plain, 5);
  assert.equal(growing, 6);
});

// ---- 2. context values: a provider re-rendered with the same props and children --------------------------------------
// The provider's parent re-renders (its own state) and passes the same props and the same children: React keeps the
// children, unless the context value changed. Counts the consumer's renders over 5 such re-renders.
async function consumerRenders(Provider: React.ElementType, props: Record<string, unknown>, use: () => unknown, children?: React.ReactNode, afterMount?: () => void) {
  let renders = 0, bump: () => void = () => {};
  function Consumer() { use(); renders++; return null; }
  function Parent({ children }: { children: React.ReactNode }) {
    const [, set] = React.useState(0);
    bump = () => set((n) => n + 1);
    return React.createElement(Provider, props, children);
  }
  const { act } = mount(React.createElement(Parent, null, children ?? React.createElement(Consumer)));
  renders = 0;
  afterMount?.();
  for (let i = 0; i < 5; i++) await act(() => bump());
  return renders;
}

test('2a. glimm: GlimmProvider\'s value is the same while its props are (consumers do not re-render)', async () => {
  const { GlimmProvider, useGlimm } = await import('../../runtime/shims/glimm.js');
  const n = await consumerRenders(GlimmProvider, { palette: 'aurora', duration: 600 }, useGlimm);
  console.log(`glimm: useGlimm consumer rendered ${n} times over 5 provider re-renders with the same props`);
  assert.equal(n, 0);
});

test('2b. next-themes: ThemeProvider\'s value is the same while its props and state are', async () => {
  const { ThemeProvider, useTheme } = await import('../../runtime/shims/next-themes.js');
  const n = await consumerRenders(ThemeProvider, { attribute: 'class', defaultTheme: 'light' }, useTheme);
  console.log(`next-themes: useTheme consumer rendered ${n} times over 5 provider re-renders with the same props`);
  assert.equal(n, 0);
});

test('2c. tab-bar: Root\'s context is the same while its props and state are (its tabs do not re-render)', async () => {
  const parts = await import('../../tab-bar/parts.tsx');
  // the Root finds its tabs among its children (findTabs): Tab elements, so a Tab's render is counted by its
  // usePathname() (the stub counts its calls)
  const tabs = ['/', '/search', '/inbox', '/profile'].map((href) => React.createElement(parts.Tab as React.FC<any>, { key: href, href }, href));
  const g = globalThis as { __pathnameReads?: number };
  await consumerRenders(parts.Root as React.FC<any>, {}, () => {}, tabs, () => { g.__pathnameReads = 0; });
  console.log(`tab-bar: 4 tabs rendered ${g.__pathnameReads} times over 5 Root re-renders with the same props`);
  assert.equal(g.__pathnameReads, 0);
});

// 2d: not changed. The context object is new each render on purpose: UI SDK's Select / overlay attach per-render members
// to it (`ctx.select`, `ctx.presented`) that a detached SelectTrigger reads; a memoized one left the trigger on its old
// value (ui-sdk.test.ts "must-fix doc examples": setValue). The review's `native` memo is stable.
test('2d. base-ui overlays: the native handlers are one identity; the context is new each render (its callers add to it)', async () => {
  const { useOverlayRoot, OverlayRoot, OverlayContext } = await import('../../runtime/shims/base-ui/overlay.js') as any;
  function Root(props: any) { const ctx = useOverlayRoot(props, 'popover'); return React.createElement(OverlayRoot, { ctx }, props.children); }
  const natives = new Set();
  const n = await consumerRenders(Root, { modal: false }, () => natives.add((React.useContext(OverlayContext) as any).native));
  console.log(`base-ui overlay: a part rendered ${n} times over 5 Root re-renders with the same props; ctx.native identities: ${natives.size}`);
  assert.equal(natives.size, 1, 'the native handlers memo (useMemo over useEvent callbacks) is stable');
  assert.equal(n, 5);
});

test('2e. the memoized values still change with what they hold (theme, glimm defaults, an overlay opening)', async () => {
  const { ThemeProvider, useTheme } = await import('../../runtime/shims/next-themes.js') as any;
  const { GlimmProvider, useGlimm } = await import('../../runtime/shims/glimm.js') as any;
  const { useOverlayRoot, OverlayRoot, OverlayContext } = await import('../../runtime/shims/base-ui/overlay.js') as any;
  const g = globalThis as any; // (an opening overlay clears its `starting` status a frame later)
  g.requestAnimationFrame ??= (f: () => void) => setTimeout(f, 0);
  g.cancelAnimationFrame ??= clearTimeout;
  let theme: any, glimm: any, overlay: any, setPalette: (p: string) => void = () => {};
  function Root(props: any) { const ctx = useOverlayRoot(props, 'popover'); return React.createElement(OverlayRoot, { ctx }, props.children); }
  function Read() { theme = useTheme(); glimm = useGlimm(); overlay = React.useContext(OverlayContext); return null; }
  function App() {
    const [palette, set] = React.useState('aurora');
    setPalette = set;
    return React.createElement(ThemeProvider, { defaultTheme: 'light' }, React.createElement(GlimmProvider, { palette },
      React.createElement(Root, { modal: false }, React.createElement(Read))));
  }
  const { act } = mount(React.createElement(App));
  assert.equal(theme.theme, 'light');
  await act(() => theme.setTheme('dark'));
  assert.equal(theme.theme, 'dark');
  await act(() => setPalette('ember'));
  assert.equal(glimm.defaults.palette, 'ember');
  assert.equal(overlay.open, false);
  await act(() => overlay.setOpen(true, 'trigger-press'));
  assert.equal(overlay.open, true);
});

test('2f. overlay parts without a handle reuse their snapshot reader', async () => {
  const { useOverlay, useOverlayRoot, OverlayRoot } = await import('../../runtime/shims/base-ui/overlay.js');
  function Root({ children }: { children?: React.ReactNode }) {
    const ctx = useOverlayRoot({}, 'tooltip', {});
    return React.createElement(OverlayRoot, { ctx, children });
  }
  const readers = new Set();
  (globalThis as any).__overlayReaders = readers;
  try {
    assert.equal(await consumerRenders(Root, {}, () => useOverlay('Tooltip.Popup', undefined)), 5);
    assert.equal(readers.size, 1);
  } finally {
    delete (globalThis as any).__overlayReaders;
  }
});

test('2g. an overlay trigger can gain, switch and lose a detached handle', async () => {
  const { OverlayContext, createHandle, useOverlay } = await import('../../runtime/shims/base-ui/overlay.js');
  const first = createHandle(), second = createHandle(), attached = { id: 'parent' };
  let current: unknown;
  function Trigger({ handle }: { handle?: ReturnType<typeof createHandle> }) {
    current = useOverlay('Dialog.Trigger', handle);
    return null;
  }
  const context = OverlayContext as React.Context<typeof attached | null>;
  const tree = (handle?: ReturnType<typeof createHandle>) => React.createElement(
    context.Provider, { value: handle ? null : attached }, React.createElement(Trigger, { handle }));
  const { render, act } = mount(tree());
  assert.equal(current, attached);
  render(tree(first));
  assert.equal(current, first.$nnPending);
  const root = { id: 'first' };
  await act(() => first.$nnPublish(root));
  assert.equal(current, root);
  render(tree(second));
  assert.equal(current, second.$nnPending);
  await act(() => first.$nnPublish(null));
  assert.equal(current, second.$nnPending);
  const other = { id: 'second' };
  await act(() => second.$nnPublish(other));
  assert.equal(current, other);
  render(tree());
  await act(() => second.$nnPublish(null));
  assert.equal(current, attached);
});

// ---- 3. walking an element's children with nextSibling (dom-element.js sibling) --------------------------------------
test('3a. dom-element: walking N children with nextSibling costs O(N), not O(N^2)', () => {
  const rows = (n: number) => React.createElement('div', null, Array.from({ length: n }, (_, i) => React.createElement('span', { key: i }, `row ${i}`)));
  const best = (fn: () => void) => { let min = Infinity; for (let r = 0; r < 3; r++) { const t = performance.now(); fn(); min = Math.min(min, performance.now() - t); } return min; };
  const out: Record<number, { walk: number; list: number }> = {};
  for (const n of [1000, 4000]) {
    const { host } = mount(rows(n));
    const div = [...host.instances.values()].find((i: any) => i.localName === 'div') as any;
    let k = 0;
    const walk = best(() => { k = 0; for (let c = div.firstChild; c; c = c.nextSibling) k++; });
    assert.equal(k, n);
    const list = best(() => { assert.equal(div.childNodes.length, n); }); // one O(N) pass over the same children
    out[n] = { walk, list };
    console.log(`nextSibling walk over ${n} children: ${walk.toFixed(2)} ms (childNodes once: ${list.toFixed(2)} ms, ratio ${(walk / list).toFixed(0)})`);
  }
  // O(N^2): the walk rebuilds the list for every step (ratio ~N/2 x); O(N): a few list builds' worth
  assert.ok(out[4000].walk / out[4000].list < 40, `walk/list ratio ${(out[4000].walk / out[4000].list).toFixed(0)} at 4000 children`);
});

test('3a. dom-element: the siblings follow a commit, a script\'s appendChild and its textContent', async () => {
  const { installForms } = await import('../../runtime/forms.js');
  const row = (k: string) => React.createElement('span', { key: k }, k);
  const { host, reconciler, render } = mount(React.createElement('div', null, ['a', 'b', 'c', 'd'].map(row)));
  installForms(reconciler, host);
  const div = [...host.instances.values()].find((i: any) => i.localName === 'div') as any;
  const walk = () => { const out: string[] = []; for (let c = div.firstChild; c; c = c.nextSibling) out.push(c.textContent); return out.join(''); };
  const back = () => { const out: string[] = []; for (let c = div.lastChild; c; c = c.previousSibling) out.push(c.textContent); return out.join(''); };
  assert.equal(walk(), 'abcd');
  div.appendChild(div.firstChild); // cmdk's sort: a child moved to the end
  assert.equal(walk(), 'bcda');
  assert.equal(back(), 'adcb');
  render(React.createElement('div', null, ['b', 'c', 'e'].map(row)));
  assert.equal(walk(), 'bce');
  div.textContent = 'x';
  assert.equal(walk(), 'x');
});

// ---- 3b/3c. measured, not quadratic at real sizes: @supports' splitWords, web-proxy's revive ---------------------------
test('3b. sheets: @supports conditions (splitWords) at real and absurd lengths', async () => {
  const { supports } = await import('../../runtime/web/sheets.js');
  const time = (text: string, reps: number) => { const t = performance.now(); for (let r = 0; r < reps; r++) supports(text); return (performance.now() - t) / reps; };
  const real = '(display: grid) and (gap: 1rem)';
  console.log(`supports(${JSON.stringify(real)}): ${(time(real, 2000) * 1000).toFixed(1)} us`);
  for (const n of [10, 100, 1000]) {
    const text = Array.from({ length: n }, () => '(color: red)').join(' and ');
    console.log(`supports(${n} terms, ${text.length} chars): ${time(text, 5).toFixed(3)} ms`);
  }
});

test('3c. web-proxy: revive (JSON round trip of a web island call\'s args) per call', () => {
  const src = readFileSync(new URL('../../runtime/web-proxy.js', import.meta.url), 'utf8');
  const line = src.split('\n').find((l) => l.startsWith('const revive = '))!;
  const revive = new Function(`${line}; return revive;`)();
  const time = (args: unknown[], reps: number) => { const t = performance.now(); for (let r = 0; r < reps; r++) revive(args); return (performance.now() - t) / reps; };
  const typical = [{ value: 'hello', checked: true, at: { $nnDate: '2026-12-02T10:00:00.000Z' } }];
  const big = [Array.from({ length: 1000 }, (_, i) => ({ id: i, title: `item ${i}`, tags: ['a', 'b'] }))];
  console.log(`revive: typical args ${(time(typical, 20000) * 1000).toFixed(2)} us; 1000-row array (${JSON.stringify(big).length} B) ${time(big, 50).toFixed(3)} ms`);
});
