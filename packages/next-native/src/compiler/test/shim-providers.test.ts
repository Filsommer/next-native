// island-slot-props (tablecn /data-grid-rapid, an empty web island): a library provider whose native shim provides
// nothing (Radix's TooltipProvider, shims/radix/tooltip.js `$nnWebProvider`) above a web island. The library's web copy
// needs the real one ("`Tooltip` must be used within `TooltipProvider`": the page's render threw, nothing showed), so
// the island that renders it is re-created around the web island in the page (context-bridge.js shimProviderIslands),
// when it renders no element around its server children. Fibers as react-reconciler 0.34 has them (tags: 5 host,
// 4 portal, 0 function, 10 context provider).
// Run: node --experimental-strip-types --no-warnings src/compiler/test/shim-providers.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { islandContexts, rerender, shimProviderIslands } from '../../runtime/context-bridge.js';
import { Provider as RadixTooltipProvider } from '../../runtime/shims/radix/tooltip.js';

type Fiber = { tag: number; type: unknown; return: Fiber | null; memoizedProps?: unknown };
const keyFor = (ref: string) => '[project]/' + ref;
const Island = Object.assign(function Island() {}, { $nnIsland: keyFor });
const fn = (name: string) => Object.assign(function () {}, { displayName: name });

/** The fiber chain from the web island's nn-web host up to the layout's island (`chain`: innermost first). */
function chain(parts: Array<[number, unknown, unknown?]>): Fiber {
  let up: Fiber | null = null;
  for (const [tag, type, memoizedProps] of [...parts].reverse()) up = { tag, type, return: up, memoizedProps };
  return up!;
}
const layout: [number, unknown, unknown] = [0, Island, { moduleRef: 'src/components/providers.tsx', exportName: 'ThemeProvider', props: { attribute: 'class', children: { $nnSlot: -4 } } }];
const below = (between: Array<[number, unknown]>): Array<[number, unknown, unknown?]> => [
  [5, 'nn-web'], [0, fn('WebIsland(data-grid-rapid-demo)')], [0, Island, { moduleRef: 'src/app/data-grid-rapid/components/data-grid-rapid-demo.tsx', exportName: 'DataGridRapidDemo', props: {} }],
  [0, fn('FrozenRoute')], [4, null], [5, 'nn-slot'], [0, fn('NuqsAdapter')], ...between, [0, fn('NextThemesProvider')], [0, fn('ThemeProvider')], layout,
];

test('the Radix TooltipProvider shim is marked: a no-op natively, needed by the web copy', () => {
  assert.equal((RadixTooltipProvider as { $nnWebProvider?: boolean }).$nnWebProvider, true);
});

test('a providers island with the shim around its server children is re-created around the web island', () => {
  const host = chain(below([[0, fn('TooltipProvider')], [0, RadixTooltipProvider]]));
  assert.equal(shimProviderIslands(host).length, 1);
  const ctx = islandContexts('[project]/src/app/data-grid-rapid/components/data-grid-rapid-demo.tsx', host);
  assert.deepEqual(ctx.wrap, [{ module: '[project]/src/components/providers.tsx', export: 'ThemeProvider', props: { attribute: 'class' } }]);
  // the first render has no host fiber: the commit after it asks for a second render, which wraps
  const first = islandContexts('[project]/x.tsx', null);
  assert.deepEqual(first.wrap, []);
  assert.equal(rerender(host, first), true);
  assert.equal(rerender(host, ctx), false);
});

test('an island that renders an element around its children (a sidebar wrapper) is not re-created; no shim, no wrap', () => {
  const sidebar = chain(below([[5, 'div'], [0, fn('TooltipProvider')], [0, RadixTooltipProvider]]));
  assert.deepEqual(islandContexts('[project]/x.tsx', sidebar).wrap, []);
  const none = chain(below([[0, fn('Plain')]]));
  assert.deepEqual(islandContexts('[project]/x.tsx', none).wrap, []);
  assert.equal(rerender(none, islandContexts('[project]/x.tsx', null)), false, 'no shim provider: no second render');
});
