// @next-native/core/tab-bar (SPEC §10.0 item 5): the path rule shared with native (NNTabBar.matches), the module map and the
// islands registry treat server-rendered parts as native builtins, and the islands parts (parts.native.tsx, through the
// package condition "next-native") make the markup native reads, in JavaScriptCore (test/jsc/tab-bar.js).
// Run: node --experimental-strip-types --no-warnings src/compiler/test/tab-bar.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { rendersNatively } from '../client-modules.ts';
import { buildIslands } from '../index.ts';
import { TAB_BAR_PARTS } from '../module-map.ts';
import { createElement, Fragment, Suspense, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { currentTabIndex, isCurrentTab, matchAttribute, samePath, tabMatches, tabSpecificity, type TabTarget } from '../../tab-bar/match.ts';
import { badgeNode, findTabs, renderPart } from '../../tab-bar/render.ts';
import { bundleText, runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-tab-bar-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('which tab a path belongs to', () => {
  assert.ok(tabMatches('/', '/'));
  assert.ok(!tabMatches('/search', '/'), '"/" is only itself');
  assert.ok(tabMatches('/account/orders', '/account'), 'below the href');
  assert.ok(!tabMatches('/accounts', '/account'), 'a segment boundary');
  assert.ok(tabMatches('/category/audio', '/', ['/category', '/product']), 'match prefixes');
  assert.ok(tabMatches('/product', '/', '/product'));
  assert.ok(tabMatches('/search/?q=x', '/search/'), 'trailing slash, query');
  assert.ok(samePath('/search?q=1', '/search/') && !samePath('/search', '/search/x'));
  assert.equal(matchAttribute(['/a', '/b']), '/a /b');
  assert.equal(matchAttribute(undefined), undefined);
  assert.equal(matchAttribute(['/my photos', '/store']), '/my%20photos /store');
  assert.ok(samePath('/café/?new', '/caf%C3%A9'));
  assert.ok(!samePath('/x%2Fy', '/x/y'));
  assert.ok(!samePath('/x%2t', '/x%2T'));
});

test('the most specific tab is current (the cases native checks too: ios/Tests/Routing/tab-match.json)', () => {
  const cases = JSON.parse(fs.readFileSync(path.join(REPO, 'packages/next-native/ios/Tests/Routing/tab-match.json'), 'utf8'));
  let n = 0;
  for (const [bar, route, expected] of cases.current as [string, string, number | null][]) {
    const tabs: TabTarget[] = cases.bars[bar];
    const resolved = new URL(route, 'https://example.test/start').pathname;
    assert.equal(currentTabIndex(resolved, tabs), expected ?? -1, resolved);
    const got = currentTabIndex(route, tabs);
    assert.equal(got === -1 ? null : got, expected, `tab of ${route} in ${bar}`);
    tabs.forEach((tab, i) => assert.equal(isCurrentTab(route, tab, tabs), i === expected, `${route}: ${tab.href} current`));
    n++;
  }
  assert.ok(n >= 20, `${n} cases`);
  assert.equal(tabSpecificity('/tabs/inbox', '/tabs'), 5);
  assert.equal(tabSpecificity('/search', '/'), -1);
  // a tab the root did not find (rendered inside another component) still yields to a more specific one
  assert.ok(!isCurrentTab('/tabs/inbox', { href: '/tabs' }, [{ href: '/tabs/inbox' }]));
  assert.ok(isCurrentTab('/tabs/item/2', { href: '/tabs', match: '/tabs/item' }, [{ href: '/tabs/inbox' }]));
});

/** A server component's output that has not loaded (a dynamic hole of a prerender): reading it throws its thenable. */
function pending(): ReactNode {
  const chunk = { status: 'pending', then() {} };
  return { $$typeof: Symbol.for('react.lazy'), _payload: chunk, _init: (c: unknown) => { throw c; } } as unknown as ReactNode;
}

/** What React's Flight client hands a client component for an element a server component passed (in dev). */
function lazy(node: ReactNode): ReactNode {
  return { $$typeof: Symbol.for('react.lazy'), _payload: { status: 'fulfilled', value: node }, _init: (p: { value: ReactNode }) => p.value } as unknown as ReactNode;
}

test('elements from a server component render the same whether they arrive as elements or lazy wrappers (hydration)', () => {
  const badge = createElement('span', { className: 'count' }, '3');
  const html = (node: ReactNode) => renderToStaticMarkup(createElement('a', null, node));
  assert.equal(html(badgeNode(badge)), '<a><span class="count" data-slot="tab-bar-badge">3</span></a>');
  assert.equal(html(badgeNode(lazy(badge))), html(badgeNode(badge)), 'a lazy badge element is the element, with the slot');
  assert.equal(html(badgeNode(lazy('5'))), html(badgeNode('5')), 'a lazy count');
  assert.equal(html(badgeNode(5)), '<a><span data-slot="tab-bar-badge">5</span></a>');
  assert.equal(badgeNode(lazy(false)), null, 'a lazy false: no badge');
  const render = createElement('button', { 'data-kind': 'cart', className: 'own' });
  const part = (r: unknown) => renderToStaticMarkup(renderPart('div', { className: 'part', children: 'Cart' }, r, {}));
  assert.equal(part(lazy(render)), part(render), 'a lazy render element');
  assert.equal(part(render), '<button data-kind="cart" class="part own">Cart</button>');
});

test('a root finds its tabs among its children: elements, client references, lazy wrappers, fragments, Suspense; a part still loading is skipped, never suspended on; other links are not tabs', () => {
  const TabPart = () => null;
  const Link = () => null;
  const Sheet = () => null;
  const clientRef = (value: unknown) => ({ $$typeof: Symbol.for('react.lazy'), _payload: { status: 'fulfilled', value }, _init: (p: { value: unknown }) => p.value });
  const tab = (href: string, match?: string) => createElement(clientRef(TabPart) as never, { href, match });
  const children = lazy(createElement('div', null,
    lazy(tab('/tabs', '/tabs/item')),
    createElement(Fragment, null, tab('/tabs/inbox'), createElement('button', null, 'Draft')),
    createElement(Suspense, null, [createElement(TabPart, { key: 'p', href: '/tabs/profile' })]),
    createElement('a', { href: '/elsewhere' }, 'a plain anchor is not a tab'),
    createElement(Sheet, null, createElement(clientRef(Link) as never, { href: '/tabs/inbox/7' }, 'a link in a sheet is not a tab')),
    createElement(Suspense, null, pending()),
  ));
  assert.deepEqual(findTabs(children, TabPart), [{ href: '/tabs', match: '/tabs/item' }, { href: '/tabs/inbox', match: undefined }, { href: '/tabs/profile', match: undefined }]);
});

test('server-rendered parts are native builtins, never islands', () => {
  for (const key of ['[project]/packages/next-native/src/tab-bar/parts.tsx', '[project]/node_modules/@next-native/core/src/tab-bar/parts.tsx',
    // the installed package ships the compiled parts.js (bin/pack.mjs)
    '[project]/node_modules/@next-native/core/src/tab-bar/parts.js', '[@nextNative]/src/tab-bar/parts.js']) {
    assert.ok(TAB_BAR_PARTS.test(key) && rendersNatively(key), key);
  }
  assert.ok(!rendersNatively('[project]/packages/next-native/src/tab-bar/parts.native.tsx'));
});

const APP_TAB_BAR = `"use client";
import { useState } from "react";
import { TabBar } from "@next-native/core/tab-bar";

export default function Bar() {
  const [n, setN] = useState(0);
  return (
    <TabBar.Root className="bar" navigationStyle="app">
      <TabBar.Tab href="/" match={["/category"]} symbol="house" className={({ active }) => (active ? "tab on" : "tab")} data-testid="home">
        <svg viewBox="0 0 24 24"><path d="M0 0h24" /></svg>Home
      </TabBar.Tab>
      <TabBar.Tab href="/search" badge={3} className="tab">Search</TabBar.Tab>
      <TabBar.Tab href="/search/saved" className="tab">Saved</TabBar.Tab>
      <TabBar.Action symbol="bag" badge={n > 0 && <b className="count">{n}</b>} onClick={() => setN(n + 1)} render={<button data-kind="cart" />}>Cart</TabBar.Action>
    </TabBar.Root>
  );
}
`;

test('a client component rendering TabBar: the native markup in JavaScriptCore', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/bar.tsx'), APP_TAB_BAR);
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"tabs","private":true}');
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  assert.ok(r.ok, r.error);
  assert.ok(bundleText(outFile).includes('data-nn-primitive'), 'the islands get parts.native.tsx');
  const s = runScenario(outFile, 'tab-bar.js');
  assert.ok(s.ok, s.output);
});
