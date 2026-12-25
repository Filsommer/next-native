// A web island's element on its page (src/runtime/webview/props.js islandElement): the children native sends (server
// children, a native island's elements) reach the component as arguments, as JSX passes them, so React's dev build logs
// no 'Each child in a list should have a unique "key" prop' (every island of the user's a trial app Components page that
// renders its children logged it before 4760712aa: carousel, command, hover-card, menubar, questionnaire, input-otp,
// calendar). The page's React DOM rendered to a string, development build.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/web-island-element.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { islandElement, reviver } from '../../runtime/webview/props.js';

function render(make: () => unknown) {
  const errors: string[] = [];
  const error = console.error;
  console.error = (...args: unknown[]) => { errors.push(args.map(String).join(' ')); };
  try { return { html: renderToString(make() as never), errors }; } finally { console.error = error; }
}

test('a web island\'s children cross as arguments: no "unique key" warning, the same markup', () => {
  // as native sends them (web-proxy.js): server children, host elements without keys
  const json = JSON.stringify({ title: 'T', children: [{ $nnEl: { tag: 'span', props: { children: 'a' } } }, { $nnEl: { tag: 'b', props: { children: 'b' } } }] });
  // revived per render: React marks elements it validated (passed as arguments), which then never warn again
  const props = () => reviver({}, () => () => {}, () => {})(json) as { children: ReactNode[] };
  const Island = ({ title, children }: { title: string; children: ReactNode }) => createElement('div', { title }, children);
  const fixed = render(() => islandElement(Island, props()));
  assert.equal(fixed.html, '<div title="T"><span>a</span><b>b</b></div>');
  assert.deepEqual(fixed.errors.filter((e) => /unique "key"/.test(e)), [], fixed.errors.join('\n'));
  // the page before 4760712aa: createElement(Component, props), the children an array prop
  const before = render(() => createElement(Island, props() as never));
  assert.equal(before.html, fixed.html);
  assert.ok(before.errors.some((e) => /unique "key"/.test(e)), 'the check sees the warning of the old element: ' + before.errors.join('\n'));
  // one child, or none: as they are
  assert.equal(render(() => islandElement(Island, { title: 'x', children: 'only' } as never)).html, '<div title="x">only</div>');
});

// app-leftovers: a client module's export passed as a prop value ({"$nnRef": {module, export}}: MUI's
// `<ThemeProvider theme={theme}>` in a whole-page island's server children) is the page's copy of that export (Flight's
// export names: a named one, "*" the namespace, "" CommonJS's default interop); a module the page lacks gives undefined
test('a $nnRef prop is the web page\'s own export of the module', () => {
  const theme = { palette: { mode: 'light' } };
  const ns = { default: theme, other: 1 };
  const modules = { '[project]/src/theme.ts': () => ns };
  const logs: unknown[] = [];
  const revive = reviver(modules, () => () => {}, (...a: unknown[]) => logs.push(a));
  const ref = (module: string, exp: string) => JSON.stringify({ theme: { $nnRef: { module, export: exp } } });
  assert.equal((revive(ref('[project]/src/theme.ts', 'default')) as any).theme, theme);
  assert.equal((revive(ref('[project]/src/theme.ts', '*')) as any).theme, ns);
  assert.equal((revive(ref('[project]/src/theme.ts', '')) as any).theme, theme);
  assert.equal((revive(ref('[project]/src/missing.ts', 'default')) as any).theme, undefined);
});

// island-slot-props: a component in a web island that clones its only child (Ark's / Radix's asChild, park-ui's
// `<Drawer.Trigger asChild>` around a server button) gets one server element as itself (web-proxy.js slotElement):
// MAIN sent it in a fragment, which takes no props (the clone's class and handlers were dropped, React warned)
test('one server element crosses as itself: an asChild clone gives it its props', async () => {
  const { cloneElement, Children } = await import('react');
  const { slotElement } = await import('../../runtime/web-proxy.js') as { slotElement(tree: unknown[], key: object): unknown };
  const tree = [{ $nnEl: { tag: 'a', props: { href: '/docs', children: 'Docs' } } }];
  const AsChild = ({ children }: { children: ReactNode }) => cloneElement(Children.only(children) as never, { className: 'button' } as never);
  const page = (slot: unknown) => reviver({}, () => () => {}, () => {})(JSON.stringify({ children: slot })) as { children: ReactNode };
  const fixed = render(() => islandElement(AsChild, page(slotElement(tree, {}))));
  assert.equal(fixed.html, '<a href="/docs" class="button">Docs</a>');
  const before = render(() => islandElement(AsChild, page({ $nnEl: { tag: null, props: { children: tree } } })));
  assert.equal(before.html, '<a href="/docs">Docs</a>', 'MAIN: the fragment took the class');
  // several server nodes (or text): still a fragment
  const two = slotElement([...tree, 'text'], {}) as { $nnEl: { tag: unknown } };
  assert.equal(two.$nnEl.tag, null);
});

// NNIslandScreen.webNodes serializes nested client components with their Flight routing metadata.
// A component forwarding its props to a DOM node must receive only the application's props.
test('a web island consumes segment metadata on nested server children', async () => {
  const { webComponent } = await import('../../runtime/web-proxy.js');
  const data = { $nnDepth: 7, $nnInSlot: 'user data' };
  const props = { $nnDepth: 0, $nnInSlot: ['modal', 1], priority: true, data, title: 'details', children: ['Open'] };
  const tree = [{ $nnEl: { tag: 'section', props: { children: [{ $nnEl: { module: 'trigger', export: 'default', props } }] } } }];
  const g = globalThis as { __nn?: unknown };
  const previous = g.__nn;
  try {
    g.__nn = { formOp: () => JSON.stringify(tree) };
    const proxy = webComponent('outer', 'default');
    const wire = renderToString(createElement(proxy as never, null, createElement('nn-slot', { slot: -1 })));
    const json = wire.match(/props="([^"]*)"/)![1].replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    let received: unknown;
    const Trigger = (input: typeof props) => {
      received = input;
      const { priority, data, ...rest } = input;
      return createElement('button', rest);
    };
    const revive = reviver({ trigger: () => ({ default: Trigger }) }, () => () => {}, () => {});
    const result = render(() => (revive(json) as { children: ReactNode }).children);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(received, { priority: true, data, title: 'details', children: 'Open' });
    assert.equal(result.html, '<section><button title="details">Open</button></section>');
  } finally { if (previous === undefined) delete g.__nn; else g.__nn = previous; }
});

// island-server-html: native sends an element's dangerouslySetInnerHTML alone (NNIslandScreen serverTree, both twins);
// with the nodes native parsed from the string as children too, as before that fix, React DOM throws #60 and the
// island's root renders nothing
test('server html crosses as the prop alone: the string as it was; the prop and children throw', () => {
  const Island = ({ children }: { children: ReactNode }) => createElement('main', null, children);
  const html = '  <b>shiki</b> &amp; code\n  <i>x</i> ';
  const page = (props: object) => () => islandElement(Island, reviver({}, () => () => {}, () => {})(JSON.stringify({
    children: [{ $nnEl: { tag: 'pre', props: { dangerouslySetInnerHTML: { __html: html }, ...props } } }, 'after'] })) as never);
  assert.equal(render(page({})).html, `<main><pre>${html}</pre>after</main>`);
  assert.throws(() => render(page({ children: [{ $nnEl: { tag: 'b', props: { children: ['shiki'] } } }, ' & code'] })),
    /Can only set one of `children` or `props.dangerouslySetInnerHTML`/);
});

// island-error-boundary: a component of the island's server children (or a native island's element) renders in props.js's
// Guard. An error of its first render (a provider native did not send) shows its children; one after it rendered (an
// effect's state change) and Next's notFound() / redirect() go on to the island's root, whose onUncaughtError
// (island.js) reports it to native: the error.tsx above the island, else global-error.js, as in Chrome (probe /e2).
// The real react-reconciler with the islands host config: the page's React DOM needs a DOM.
test('Guard: a first-render error shows the children; a later one and notFound() reach the island\'s root', async () => {
  const { createRequire, register } = await import('node:module');
  register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
    return next(s === 'react-reconciler/constants' ? 'react-reconciler/constants.js' : s, c);
  }`));
  const { createHostConfig } = await import('../../runtime/host-config.js');
  const { useEffect, useState } = await import('react');
  const Reconciler = createRequire(import.meta.url)('react-reconciler');
  const host = createHostConfig({ commit() {} });
  const reconciler = Reconciler(host.config);
  const run = async (comp: unknown, strict: boolean) => {
    const uncaught: string[] = [], logs: string[] = [];
    const root = reconciler.createContainer({ rootId: -1 }, 1, null, strict, null, '', (e: Error) => uncaught.push(e.message), () => {}, () => {}, () => {});
    const revive = reviver({ w: () => ({ C: comp }) }, () => () => {}, (_l: number, m: string) => logs.push(m));
    const props = revive(JSON.stringify({ children: { $nnEl: { module: 'w', export: 'C', props: { children: ['its children'] } } } })) as { children: ReactNode };
    reconciler.updateContainerSync(createElement('main', null, props.children), root, null, null);
    reconciler.flushSyncWork();
    for (let i = 0; i < 5; i++) { reconciler.flushPassiveEffects(); reconciler.flushSyncWork(); await new Promise((r) => setTimeout(r, 5)); }
    return { uncaught, logs };
  };
  for (const strict of [false, true]) { // (new types each time: props.js keeps one wrapper per type, with its first log)
    const NoProvider = () => { throw new Error('`Tooltip` must be used within `TooltipProvider`'); };
    const Later = () => { const [b, setB] = useState(false); useEffect(() => setB(true), []); if (b) throw new Error('SKNESTED'); return 'ok'; };
    const Missing = () => { throw Object.assign(new Error('NEXT_HTTP_ERROR_FALLBACK;404'), { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' }); };
    const a = await run(NoProvider, strict);
    assert.deepEqual(a.uncaught, [], `first render (strict ${strict})`);
    assert.ok(a.logs.some((m) => /its children show instead/.test(m)), `strict ${strict}: ${JSON.stringify(a.logs)}`);
    assert.deepEqual((await run(Later, strict)).uncaught, ['SKNESTED'], `after it rendered (strict ${strict})`);
    assert.deepEqual((await run(Missing, strict)).uncaught, ['NEXT_HTTP_ERROR_FALLBACK;404'], `notFound() (strict ${strict})`);
  }
});
