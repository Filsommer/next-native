// The islands host config (src/runtime/host-config.js) with the real react-reconciler in Node: what reaches native
// when React discards renders, and which instances JS keeps.
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/host-config.test.ts
import assert from 'node:assert/strict';
import { createRequire, register } from 'node:module';
import { test } from 'node:test';
import React from 'react';

// react-reconciler has no types here: the members these tests use
type Root = unknown;
const Reconciler = createRequire(import.meta.url)('react-reconciler') as (config: unknown) => {
  createContainer(info: { rootId: number }, tag: number, ...rest: unknown[]): Root;
  updateContainer(el: React.ReactNode, root: Root, parent: null, cb: null): void;
  updateContainerSync(el: React.ReactNode, root: Root, parent: null, cb: null): void;
  flushSyncWork(): void;
  flushPassiveEffects(): boolean;
};

// the islands bundle resolves "react-reconciler/constants" (CommonJS, no exports map) through Rolldown; Node needs ".js"
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  return next(s === 'react-reconciler/constants' ? 'react-reconciler/constants.js' : s, c);
}`));
const { createHostConfig } = await import('../../runtime/host-config.js');

interface Doc { nodes: Map<number, { tag: string; children: number[]; parent?: number }>; created: number }

/** Native's documents, one per root id: the op stream applied as NNDocument does (REMOVE frees the subtree). */
function fakeNative() {
  const docs = new Map<number, Doc>();
  const doc = (rootId: number) => {
    let d = docs.get(rootId);
    if (!d) docs.set(rootId, (d = { nodes: new Map([[rootId, { tag: 'root', children: [] }]]), created: 0 }));
    return d;
  };
  const native = {
    commit(payload: string, rootId: number) {
      const d = doc(rootId);
      const ops = JSON.parse(payload) as unknown[];
      const node = (id: unknown) => d.nodes.get(id as number);
      const detach = (c: number) => { const p = node(node(c)?.parent); if (p) p.children = p.children.filter((x) => x !== c); };
      const free = (id: number) => { node(id)?.children.forEach(free); d.nodes.delete(id); };
      for (let i = 0; i < ops.length;) {
        switch (ops[i]) {
          case 1: d.nodes.set(ops[i + 1] as number, { tag: ops[i + 2] as string, children: [] }); d.created++; i += 4; break;
          case 2: d.nodes.set(ops[i + 1] as number, { tag: '#text', children: [] }); d.created++; i += 3; break;
          case 3: case 4: {
            const [p, c] = [ops[i + 1] as number, ops[i + 2] as number];
            assert.ok(node(p) && node(c), `op ${ops[i]} on root ${rootId}: #${p} <- #${c} must exist in that document`);
            detach(c); node(p)!.children.push(c); node(c)!.parent = p;
            i += ops[i] === 3 ? 3 : 4; break;
          }
          case 5: detach(ops[i + 2] as number); free(ops[i + 2] as number); i += 3; break;
          case 6: case 7: case 8: i += 3; break;
          case 10: // a portal container bound to a page element by its id (native resolves it in this document)
            if (!node(ops[i + 1])) d.nodes.set(ops[i + 1] as number, { tag: `#${ops[i + 2]}`, children: [] });
            i += 3; break;
          default: throw new Error(`op ${ops[i]}`);
        }
      }
    },
  };
  /** element/text nodes that exist in a document but are not in its tree */
  const orphans = (rootId: number) => {
    const d = doc(rootId);
    const reachable = new Set<number>();
    const walk = (id: number) => { reachable.add(id); d.nodes.get(id)!.children.forEach(walk); };
    walk(rootId);
    return [...d.nodes.keys()].filter((id) => !reachable.has(id));
  };
  return { native, docs, doc, orphans };
}

const tick = () => new Promise((r) => setImmediate(r));
const busy = (ms: number) => { const end = performance.now() + ms; while (performance.now() < end); };

test('discarded concurrent renders send no ops; a commit never carries another root\'s render', async () => {
  const { native, doc, orphans } = fakeNative();
  const host = createHostConfig(native);
  const reconciler = Reconciler(host.config);
  const root = (rootId: number) => reconciler.createContainer({ rootId }, 1, null, false, null, '', console.error, console.error, console.error, () => {});
  const a = root(-1), b = root(-2);
  const Row = ({ i }: { i: number }) => { busy(0.05); return React.createElement('b', null, `row ${i}`); };
  const List = ({ n, label }: { n: number; label: string }) =>
    React.createElement('div', null, label, Array.from({ length: n }, (_, i) => React.createElement(Row, { key: i, i })));
  const sync = (el: React.ReactNode, r: Root) => { reconciler.updateContainerSync(el, r, null, null); reconciler.flushSyncWork(); };

  sync(React.createElement('p', null, 'screen a'), a);
  sync(React.createElement(List, { n: 0, label: 'b' }), b);
  for (let round = 0; round < 5; round++) {
    // a 300-row transition on b, interrupted mid-render by a commit on a and a discrete update on b
    React.startTransition(() => reconciler.updateContainer(React.createElement(List, { n: 300, label: `b${round}` }), b, null, null));
    await tick(); await tick();
    sync(React.createElement('p', null, `screen a ${round}`), a);
    sync(React.createElement(List, { n: 1, label: `b sync ${round}` }), b);
  }
  for (let i = 0; i < 50; i++) { reconciler.flushPassiveEffects(); await tick(); } // the restarted transitions finish
  await new Promise((r) => setTimeout(r, 300));

  assert.deepEqual(orphans(-1), [], 'root a\'s document holds only its own tree');
  assert.deepEqual(orphans(-2), [], 'no element of a discarded render reaches b\'s document');
  assert.ok(doc(-1).created <= 10, `root a created ${doc(-1).created} nodes`);
  const mounted = [...doc(-1).nodes.values(), ...doc(-2).nodes.values()].filter((n) => n.tag !== 'root' && n.tag !== '#text').length;
  assert.equal(host.instances.size, mounted, 'JS keeps exactly the mounted element instances');
});

test('text instances are not kept after they unmount', () => {
  const { native } = fakeNative();
  const host = createHostConfig(native);
  const reconciler = Reconciler(host.config);
  const r = reconciler.createContainer({ rootId: -1 }, 1, null, false, null, '', console.error, console.error, console.error, () => {});
  const rows = (n: number) => React.createElement('div', null, Array.from({ length: n }, (_, i) => React.createElement('span', { key: i }, `row ${i}`)));
  for (let round = 0; round < 3; round++) {
    reconciler.updateContainerSync(rows(1000), r, null, null); reconciler.flushSyncWork();
    reconciler.updateContainerSync(rows(0), r, null, null); reconciler.flushSyncWork();
    reconciler.flushPassiveEffects();
  }
  assert.equal(host.instances.size, 1, 'only the <div> is left');
});

test('a subtree mounted hidden (Activity) is created, then hidden, before it is inserted', () => {
  const { native, doc } = fakeNative();
  const host = createHostConfig(native);
  const reconciler = Reconciler(host.config);
  const r = reconciler.createContainer({ rootId: -1 }, 1, null, false, null, '', console.error, console.error, console.error, () => {});
  const Activity = (React as unknown as { Activity: React.FC<{ mode: string; children?: React.ReactNode }> }).Activity;
  const el = (mode: string) => React.createElement('main', null, React.createElement(Activity, { mode }, React.createElement('i', null, 'tab')));
  reconciler.updateContainerSync(el('hidden'), r, null, null); reconciler.flushSyncWork();
  reconciler.updateContainerSync(el('visible'), r, null, null); reconciler.flushSyncWork();
  assert.equal([...doc(-1).nodes.values()].filter((n) => n.tag === 'i').length, 1);
});

// An app on React before 19.2 (vercel/commerce: 19.0.0) gets no `Activity` export: islands.js rendered
// createElement(undefined) around every island (React error #130, every page blank: the nightly's corpus, 12-01/02).
// route.js ActivityType is its element type then, which the bundled react-reconciler renders as Activity.
test('<Activity> by its element type alone (React before 19.2): route.js ActivityType hides as Activity does', async () => {
  const { ActivityType } = await import('../../runtime/route.js');
  assert.equal(ActivityType, Symbol.for('react.activity'));
  assert.equal(ActivityType, (React as unknown as { Activity: unknown }).Activity, 'the value React 19.2+ exports');
  const commits: unknown[][] = [];
  const { native, doc } = fakeNative();
  const host = createHostConfig({ commit(payload: string, rootId: number) { commits.push(JSON.parse(payload)); native.commit(payload, rootId); } });
  const reconciler = Reconciler(host.config);
  const r = reconciler.createContainer({ rootId: -1 }, 1, null, false, null, '', console.error, console.error, console.error, () => {});
  // an old React's createElement keeps the type as given (no checks in production)
  const el = (mode: string) => React.createElement('main', null,
    React.createElement(Symbol.for('react.activity') as unknown as React.FC<{ mode: string }>, { mode }, React.createElement('i', null, 'page')));
  const render = (mode: string) => { reconciler.updateContainerSync(el(mode), r, null, null); reconciler.flushSyncWork(); };
  render('visible');
  const i = [...doc(-1).nodes.entries()].find(([, n]) => n.tag === 'i')?.[0];
  assert.ok(i != null, 'its children render');
  render('hidden');
  const hide = commits.at(-1)!;
  assert.ok(hide.some((v, k) => v === 8 && hide[k + 1] === i && hide[k + 2] === 1), `mode hidden hides them: ${JSON.stringify(hide)}`);
});

test('a keyed list re-rendered with the same rows sends only the props that changed (search results)', async () => {
  const commits: unknown[][] = [];
  const { native } = fakeNative();
  const host = createHostConfig({ commit(payload: string, rootId: number) { commits.push(JSON.parse(payload)); native.commit(payload, rootId); } });
  const reconciler = Reconciler(host.config);
  const r = reconciler.createContainer({ rootId: -1 }, 1, null, false, null, '', console.error, console.error, console.error, () => {});
  const products = Array.from({ length: 300 }, (_, i) => ({ id: i, title: `${i % 3 ? 'Heritage' : 'Nimbus'} item ${i}` }));
  // examples/shop's search view without the React Compiler: every render makes new row elements, handlers and styles
  const Row = ({ product }: { product: { id: number; title: string } }) =>
    React.createElement('li', { className: 'row' },
      React.createElement('a', { href: `/product/${product.id}`, onClick: () => {} },
        React.createElement('img', { src: `/img/p-${product.id % 7}.jpg`, style: { width: 96, height: 96 } }),
        React.createElement('p', null, product.title)));
  const Search = ({ query }: { query: string }) => {
    const deferred = React.useDeferredValue(query);
    const results = products.filter((p) => p.title.toLowerCase().includes(deferred.toLowerCase()));
    return React.createElement('section', { className: deferred !== query ? 'opacity-60' : undefined },
      React.createElement('p', null, `${results.length} results`),
      React.createElement('ul', { onClick: () => {} }, results.slice(0, 50).map((p) => React.createElement(Row, { key: p.id, product: p }))));
  };
  const settle = async () => { for (let i = 0; i < 20; i++) { reconciler.flushPassiveEffects(); await tick(); } };
  const type = async (query: string) => {
    reconciler.updateContainerSync(React.createElement(Search, { query }), r, null, null);
    reconciler.flushSyncWork();
    await settle();
  };

  await type('heritage');
  for (const query of ['heritag', 'herita', 'herit', 'heri']) { // the same 200 matches each time
    commits.length = 0;
    await type(query);
    assert.equal(commits.length, 2, `"${query}": the urgent commit, then the deferred one`);
    const ops = commits.flatMap((ops) => {
      const out: string[] = [];
      for (let i = 0; i < ops.length;) {
        const op = ops[i] as number;
        out.push(op === 6 ? `props ${Object.keys(ops[i + 2] as object).join(',')}` : `op ${op}`);
        i += op === 1 || op === 4 ? 4 : 3;
      }
      return out;
    });
    assert.deepEqual(ops, ['props className', 'props className'], `"${query}": the section dims and clears, the rows send nothing`);
  }
});

test('a prop undefined before and after sends nothing (a tapped-open <details open={undefined}> stays open)', () => {
  const commits: unknown[][] = [];
  const { native } = fakeNative();
  const host = createHostConfig({ commit(payload: string, rootId: number) { commits.push(JSON.parse(payload)); native.commit(payload, rootId); } });
  const reconciler = Reconciler(host.config);
  const r = reconciler.createContainer({ rootId: -1 }, 1, null, false, null, '', console.error, console.error, console.error, () => {});
  const el = (n: number) => React.createElement('details', { name: 'g', open: undefined, className: n > 1 ? 'x' : undefined },
    React.createElement('summary', null, `count ${n}`));
  reconciler.updateContainerSync(el(0), r, null, null); reconciler.flushSyncWork();
  commits.length = 0;
  reconciler.updateContainerSync(el(1), r, null, null); reconciler.flushSyncWork();
  reconciler.updateContainerSync(el(2), r, null, null); reconciler.flushSyncWork();
  reconciler.updateContainerSync(el(0), r, null, null); reconciler.flushSyncWork();
  const props = commits.flatMap((ops) => {
    const out: string[] = [];
    for (let i = 0; i < ops.length;) {
      const op = ops[i] as number;
      if (op === 6) out.push(JSON.stringify(ops[i + 2]));
      i += op === 1 || op === 4 ? 4 : 3;
    }
    return out;
  });
  assert.deepEqual(props, ['{"className":"x"}', '{"className":null}'], 'only className changes; open is never sent');
});

test('createPortal into a page element (#modal-root): bound by its id before every op into it, its content removed on unmount, hidden with an Activity', () => {
  const commits: unknown[][] = [];
  const { native, doc } = fakeNative();
  const host = createHostConfig({ commit(payload: string, rootId: number) { commits.push(JSON.parse(payload)); native.commit(payload, rootId); } });
  const reconciler = Reconciler(host.config) as ReturnType<typeof Reconciler> & { createPortal(c: React.ReactNode, info: unknown, impl: null, key: string | null): React.ReactNode };
  const r = reconciler.createContainer({ rootId: -1 }, 1, null, false, null, '', console.error, console.error, console.error, () => {});
  const page = { __nnDomId: 'modal-root', id: 'modal-root', nodeType: 1 };
  const target = host.portalContainer(page) as { rootId: number; htmlId: string };
  assert.equal(host.portalContainer(page), target, 'one container per id (React re-creates a portal whose container changed)');
  assert.equal(host.portalContainer({ __nnNode: -31, $nnPortalId: 'modal-root' }), target, 'a stable native handle still binds its portal by HTML ID');
  assert.equal(host.portalContainer({ id: 'x' }), null, 'not a page element nor an island instance');
  const Activity = (React as unknown as { Activity: React.FC<{ mode: string; children?: React.ReactNode }> }).Activity;
  const Modal = () => reconciler.createPortal(React.createElement('div', { className: 'modal-backdrop' }, React.createElement('dialog', null, '3')), target, null, null);
  const render = (el: React.ReactNode) => { reconciler.updateContainerSync(el, r, null, null); reconciler.flushSyncWork(); };
  render(React.createElement('main', null, React.createElement(Activity, { mode: 'visible' }, React.createElement(Modal))));
  const first = commits.at(-1)!;
  const bind = first.findIndex((v, i) => v === 10 && first[i + 1] === target.rootId && first[i + 2] === 'modal-root');
  const append = first.findIndex((v, i) => v === 3 && first[i + 1] === target.rootId);
  assert.ok(bind >= 0 && append > bind, `TARGET before the APPEND into it: ${JSON.stringify(first)}`);
  const backdrop = doc(-1).nodes.get(target.rootId)!.children[0];
  assert.equal(doc(-1).nodes.get(backdrop)?.tag, 'div', 'the backdrop went into the page element');
  render(React.createElement('main', null, React.createElement(Activity, { mode: 'hidden' }, React.createElement(Modal))));
  const hide = commits.at(-1)!;
  assert.ok(hide.some((v, i) => v === 8 && hide[i + 1] === backdrop && hide[i + 2] === 1), `a hidden Activity hides the portal's content (a parked island's): ${JSON.stringify(hide)}`);
  render(React.createElement('main', null));
  assert.deepEqual(doc(-1).nodes.get(target.rootId)!.children, [], 'unmounted: the content leaves the page element');
});

// chartlib-native: the chart library's tooltip (and most modal libraries by default) portal into document.body, which made
// the tooltip a web island. Document-lite's <body> is the document's own <body> (TARGET ":body"); its proxy throws on
// members it lacks, so the container is read from `$nnLite` first.
test('createPortal into document.body (document-lite\'s <body>): bound as ":body", content appended there and removed on unmount', () => {
  const commits: unknown[][] = [];
  const { native, doc } = fakeNative();
  const host = createHostConfig({ commit(payload: string, rootId: number) { commits.push(JSON.parse(payload)); native.commit(payload, rootId); } });
  const reconciler = Reconciler(host.config) as ReturnType<typeof Reconciler> & { createPortal(c: React.ReactNode, info: unknown, impl: null, key: string | null): React.ReactNode };
  const r = reconciler.createContainer({ rootId: -1 }, 1, null, false, null, '', console.error, console.error, console.error, () => {});
  const body = new Proxy({ $nnLite: 'body', tagName: 'BODY', nnId: undefined }, { get(t, k) {
    if (k in t || typeof k === 'symbol') return (t as Record<string | symbol, unknown>)[k];
    throw new ReferenceError(`document.body.${String(k)}`);
  } });
  const target = host.portalContainer(body) as { rootId: number; htmlId: string };
  assert.equal(target.htmlId, ':body');
  assert.equal(host.portalContainer(body), target, 'one container for <body>');
  assert.equal(host.portalContainer({ $nnLite: 'html' }), null, 'document-lite\'s other elements are no containers');
  const Tip = () => reconciler.createPortal(React.createElement('div', { className: 'fixed z-60' }, 'Technology'), target, null, null);
  const render = (el: React.ReactNode) => { reconciler.updateContainerSync(el, r, null, null); reconciler.flushSyncWork(); };
  render(React.createElement('main', null, React.createElement(Tip)));
  const first = commits.at(-1)!;
  const bind = first.findIndex((v, i) => v === 10 && first[i + 1] === target.rootId && first[i + 2] === ':body');
  const append = first.findIndex((v, i) => v === 3 && first[i + 1] === target.rootId);
  assert.ok(bind >= 0 && append > bind, `TARGET :body before the APPEND into it: ${JSON.stringify(first)}`);
  assert.equal(doc(-1).nodes.get(doc(-1).nodes.get(target.rootId)!.children[0])?.tag, 'div', 'the tooltip went into <body>');
  render(React.createElement('main', null));
  assert.deepEqual(doc(-1).nodes.get(target.rootId)!.children, [], 'unmounted: the content leaves <body>');
});

test("a client root layout's <html> / <body> (React DOM's singletons): wrappers in place, their attributes onto the document's own root / body", () => {
  const commits: unknown[][] = [];
  const { native, doc } = fakeNative();
  const host = createHostConfig({ commit(payload: string, rootId: number) { commits.push(JSON.parse(payload)); native.commit(payload, rootId); } });
  const reconciler = Reconciler(host.config);
  const r = reconciler.createContainer({ rootId: -1 }, 1, null, false, null, '', console.error, console.error, console.error, () => {});
  const render = (cls: string, lang?: string) => {
    reconciler.updateContainerSync(React.createElement('html', { className: cls, lang },
      React.createElement('head', null, React.createElement('title', null, 't')),
      React.createElement('body', { className: 'b', onClick: () => {} }, React.createElement('main', null, 'x'))), r, null, null);
    reconciler.flushSyncWork();
  };
  render('root-layout-html', 'en');
  const ops = commits.flat();
  const tags = [...doc(-1).nodes.values()].map((n) => n.tag);
  assert.ok(!tags.includes('html') && !tags.includes('body'), `no second <html> / <body>: ${tags}`);
  assert.equal(tags.filter((t) => t === 'nn-singleton').length, 2, 'the two singletons are wrappers');
  assert.ok(tags.includes('head') && tags.includes('main'), 'the head stays an (inert) element; children stay in place');
  const targets = new Map<number, string>();
  const attrs: Record<string, unknown> = {};
  for (let i = 0; i < ops.length;) {
    const op = ops[i] as number;
    if (op === 10) targets.set(ops[i + 1] as number, ops[i + 2] as string);
    if (op === 6 && targets.has(ops[i + 1] as number)) attrs[targets.get(ops[i + 1] as number)!] = ops[i + 2];
    if (op === 1 && ops[i + 2] === 'nn-singleton') assert.deepEqual(Object.keys(ops[i + 3] as object).filter((k) => k !== '$events'), [], 'a wrapper has no attributes');
    i += op === 1 || op === 4 ? 4 : 3;
  }
  assert.deepEqual(attrs, { ':root': { className: 'root-layout-html', lang: 'en' }, ':body': { className: 'b' } }, 'the attributes go onto the document root / body');
  commits.length = 0;
  render('dark');
  const update = commits.flat();
  const bound = update.findIndex((v, i) => v === 10 && update[i + 2] === ':root');
  const set = update.findIndex((v, i) => v === 6 && update[i + 1] === update[bound + 1]);
  assert.ok(bound >= 0 && set > bound, `an update binds the root again, then sets: ${JSON.stringify(update)}`);
  assert.deepEqual(update[set + 2], { className: 'dark', lang: null }, 'changed and removed attributes only');
  assert.equal((globalThis as { __nnSingletons?: Record<string, { props: { className: string } }> }).__nnSingletons?.html.props.className, 'dark',
    'document.documentElement reads the rendered attributes (web/document.js)');
});

// contrarian-review-2 (cr2-sec): a "#id" key of the portals map is a page element's (web/document.js pageElement: no
// island instance; one per id, bound by TARGET before every op), never an island instance's (those are keyed by nnId).
// An outside change (395314b6d6) deleted portals["#" + props.id] whenever an island element with that id went away:
// nothing for the element itself, but a live portal into the page element of the same id got a new container on its
// next render, and React re-created the portal (its content remounted, state lost).
test('an island element with a page element\'s id going away leaves the portal into that page element alone', () => {
  const { native, doc } = fakeNative();
  const host = createHostConfig(native);
  const reconciler = Reconciler(host.config) as ReturnType<typeof Reconciler> & { createPortal(c: React.ReactNode, info: unknown, impl: null, key: string | null): React.ReactNode };
  const r = reconciler.createContainer({ rootId: -1 }, 1, null, false, null, '', console.error, console.error, console.error, () => {});
  const page = { __nnDomId: 'modal-root', id: 'modal-root', nodeType: 1 };
  let mounts = 0;
  const Content = () => { React.useState(() => ++mounts); return React.createElement('dialog', null, 'open'); };
  const Modal = () => reconciler.createPortal(React.createElement(Content), host.portalContainer(page), null, null);
  const render = (el: React.ReactNode) => { reconciler.updateContainerSync(el, r, null, null); reconciler.flushSyncWork(); };
  const first = host.portalContainer(page) as { rootId: number };
  render(React.createElement('main', null, React.createElement('div', { id: 'modal-root' }), React.createElement(Modal)));
  render(React.createElement('main', null, null, React.createElement(Modal))); // the island's own #modal-root unmounts
  render(React.createElement('main', null, null, React.createElement(Modal), 'again'));
  assert.equal(mounts, 1, 'the portal\'s content is not remounted');
  assert.equal(host.portalContainer(page), first, 'the page element keeps its container');
  assert.equal(doc(-1).nodes.get(first.rootId)!.children.length, 1, 'its content is still in the page element');
  // and no "#id" entry for an island element's id: deleting one never had anything to free
  const sizes = (globalThis as { __nnSizes?: { host(): { portals: number } } }).__nnSizes!.host;
  const before = sizes().portals;
  render(React.createElement('main', null, React.createElement('div', { id: 'other' }), React.createElement(Modal)));
  render(React.createElement('main', null, null, React.createElement(Modal)));
  assert.equal(sizes().portals, before, 'an island element\'s id adds no portals entry');
});

// exact-rules: event props by React DOM's own registry (plus next-native's native events), not `on[A-Z]`. exact-rules fix
// (the skeptic's 2.3): a capitalised name React DOM does not know (onSaveDraft, onBoardingStep) was an event under
// `/^on[A-Z]/` (before: $events [onClick,onBoardingStep,onSaveDraft,onValueChange]); onboardingStep never was
test('an event prop is one React DOM knows (the installed react-dom\'s registry) or a native event; onSaveDraft (on[A-Z], no event) is a plain prop', async () => {
  const { REACT_EVENT_PROPS, NATIVE_EVENT_PROPS, isEventProp } = await import('../../runtime/host-config.js');
  // React DOM's registrationNameDependencies, read from the installed react-dom
  const req = createRequire(import.meta.url);
  const { default: fs } = await import('node:fs');
  const { default: path } = await import('node:path');
  const file = path.join(path.dirname(req.resolve('react-dom/package.json')), 'cjs/react-dom-client.production.js');
  const fileReq = createRequire(file);
  const registry = new Function('module', 'exports', 'require', fs.readFileSync(file, 'utf8') + '\n;return registrationNameDependencies;')({ exports: {} }, {}, fileReq);
  assert.deepEqual([...REACT_EVENT_PROPS].sort(), Object.keys(registry).sort(), 'host-config.js REACT_EVENTS is react-dom\'s registry');
  // every event name native dispatches by a literal (the dispatch sites of both twins) is a React or a native event
  const root = path.join(path.dirname(new URL(import.meta.url).pathname), '../../..');
  const sources: string[] = [];
  const walk = (dir: string) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (/\.(swift|kt)$/.test(e.name)) sources.push(fs.readFileSync(p, 'utf8')); } };
  walk(path.join(root, 'ios/Runtime')); walk(path.join(root, 'android/runtime'));
  const dispatched = new Set<string>();
  for (const src of sources) for (const m of src.matchAll(/dispatch[A-Za-z]*\((?:\[|[a-z]+, )?"([a-zA-Z]+)"/g)) {
    // dispatchJS's first string is a diagnostic label. A $-prefixed wire name
    // addresses an island directly, with no corresponding JSX event prop.
    if (m[0].startsWith('dispatchJS(') && /^, "\\?\$/.test(src.slice(m.index! + m[0].length))) continue;
    dispatched.add('on' + m[1][0].toUpperCase() + m[1].slice(1));
  }
  assert.ok(dispatched.size > 30, `found native's dispatch sites: ${[...dispatched]}`);
  assert.deepEqual([...dispatched].filter((n) => !REACT_EVENT_PROPS.has(n) && !NATIVE_EVENT_PROPS.has(n)), [], 'every native event is known');
  // unknown-event-prop-warning: the React events native never fires (NEVER_FIRED) are exactly React DOM's registry minus
  // what either twin dispatches (the literals above, a player's queue("…"), and any camelCase event literal: a touch's
  // phase lists, NNPointerPhase) and what JS fires itself (pointer capture, dom-element.js). A twin that starts firing one
  // fails here until it leaves the table; a React event neither fires fails until it joins it.
  const { NEVER_FIRED } = await import('../../runtime/event-names.js');
  const fired = new Set([...dispatched].map((n) => n.toLowerCase()));
  for (const src of sources) {
    for (const m of src.matchAll(/queue\("([a-zA-Z]+)"\)/g)) fired.add('on' + m[1].toLowerCase());
    for (const m of src.matchAll(/dispatch[A-Za-z]*\([^"\n]*\? "([a-z]+)" : "([a-z]+)"/g)) fired.add('on' + m[1]).add('on' + m[2]); // an <img>'s load : error
    for (const m of src.matchAll(/"([a-z]+[A-Z][a-zA-Z]*)"/g)) fired.add('on' + m[1].toLowerCase());
  }
  for (const n of ['onGotPointerCapture', 'onLostPointerCapture']) fired.add(n.toLowerCase());
  const base = (n: string) => (n.endsWith('Capture') && !/PointerCapture$/.test(n) ? n.slice(0, -7) : n.replace(/(PointerCapture)Capture$/, '$1'));
  const neverFired = [...REACT_EVENT_PROPS].filter((n) => !fired.has(base(n).toLowerCase())).sort();
  const table = [...NEVER_FIRED.keys()].sort();
  assert.deepEqual({ extra: table.filter((n) => !neverFired.includes(n)), missing: neverFired.filter((n) => !table.includes(n)) }, { extra: [], missing: [] },
    'event-names.js NEVER_FIRED is the registry minus what native and JS fire');

  assert.equal(isEventProp('onClick', 'div'), true);
  assert.equal(isEventProp('onPointerDownCapture', 'div'), true);
  assert.equal(isEventProp('onToastTap', 'li'), true, 'a native event of a shim (sonner)');
  assert.equal(isEventProp('onActionNotFound', 'div'), false);
  assert.equal(isEventProp('onSaveDraft', 'div'), false);
  assert.equal(isEventProp('onBoardingStep', 'div'), false);
  assert.equal(isEventProp('onFoo', 'my-element'), true, 'a custom element takes any on* (React DOM: setPropOnCustomElement)');
  const { native } = fakeNative();
  const sent: string[] = [];
  const commit = native.commit;
  native.commit = (payload: string, rootId: number) => { sent.push(payload); commit(payload, rootId); };
  const host = createHostConfig(native);
  const reconciler = Reconciler(host.config);
  const r = reconciler.createContainer({ rootId: -7 }, 1, null, false, null, '', console.error, console.error, console.error, () => {});
  reconciler.updateContainerSync(React.createElement('div', { id: 'step', onClick: () => {}, onSaveDraft: () => {}, onBoardingStep: () => {} }), r, null, null);
  reconciler.flushSyncWork();
  const ops = sent.join('');
  assert.match(ops, /"\$events":\["onClick"\]/, ops);
  assert.doesNotMatch(ops, /onSaveDraft|onBoardingStep/, 'a function prop that is no event does not reach native');
});

test('switching a submit button from a URL to a function clears the native formAction once', () => {
  const sent: unknown[][] = [];
  const host = createHostConfig({ commit(payload: string) { sent.push(JSON.parse(payload)); } });
  const reconciler = Reconciler(host.config);
  const root = reconciler.createContainer({ rootId: -1 }, 1, null, false, null, '', console.error, console.error, console.error, () => {});
  const render = (formAction: string | (() => void), hint: unknown, onClick?: () => number) => {
    sent.length = 0;
    reconciler.updateContainerSync(React.createElement('button', { type: 'submit', formAction, 'data-hint': hint, onClick }), root, null, null);
    reconciler.flushSyncWork();
  };
  render('/old', 'one', () => 1);
  const [button] = host.instances.values();
  const action = () => {};
  render(action, Symbol('ignored'), () => 2);
  assert.deepEqual(sent, [[6, button.nnId, { formAction: null, 'data-hint': null }]]);
  assert.equal(button.props.formAction, action);
  assert.deepEqual(Object.keys(button.handlers), ['onClick']);
  assert.equal(button.handlers.onClick(), 2);
  const replacement = () => {};
  render(replacement, undefined, () => 3);
  assert.deepEqual(sent, []);
  assert.equal(button.props.formAction, replacement);
  assert.equal(button.handlers.onClick(), 3);
  render('/new', 'two');
  assert.deepEqual(sent, [[6, button.nnId, { formAction: '/new', 'data-hint': 'two', $events: [] }]]);
  assert.equal(button.handlers, null);
});

test('a viewport read requests bounds only, accepts older hosts and leaves scroll reads intact', async () => {
  const { hostInstance } = await import('../../runtime/forms.js');
  const original = Object.getOwnPropertyDescriptor(globalThis, '__nn');
  const args: string[] = [];
  const row = hostInstance('div', 42, null, {}, null);
  const bounds = { connected: true, x: -3, y: 8, width: 14, height: 20 };
  const full = { ...bounds, scrollTop: 32, offsetTop: 40, visible: null };
  try {
    Object.defineProperty(globalThis, '__nn', { configurable: true, value: {
      formOp(op: string, id: number, arg: string) {
        assert.equal(op, 'rect');
        assert.equal(id, 42);
        args.push(arg);
        return JSON.stringify(args.length === 1 ? bounds : full);
      },
    } });
    const first = row.getBoundingClientRect();
    assert.equal(first.right, 11);
    assert.deepEqual(row.getBoundingClientRect().toJSON(), first.toJSON());
    assert.deepEqual(args, ['1'], 'same-turn bounds reuse the first reply');
    await Promise.resolve(); // next turn, exercise the older host's full reply too
    assert.deepEqual(row.getBoundingClientRect().toJSON(), first.toJSON());
    assert.equal(row.scrollTop, 32);
    assert.deepEqual(args, ['1', '1', '']);
  } finally {
    if (original) Object.defineProperty(globalThis, '__nn', original);
    else Reflect.deleteProperty(globalThis, '__nn');
  }
});

test('new closures stay in JS while event additions, replacements and removals reach native', () => {
  const sent: unknown[][] = [];
  const host = createHostConfig({ commit(payload: string) { sent.push(JSON.parse(payload)); } });
  const reconciler = Reconciler(host.config);
  const root = reconciler.createContainer({ rootId: -1 }, 1, null, false, null, '', console.error, console.error, console.error, () => {});
  const render = (props: Record<string, unknown>) => {
    sent.length = 0;
    reconciler.updateContainerSync(React.createElement('quote-row', props), root, null, null);
    reconciler.flushSyncWork();
  };
  render({ onClick: () => 1, onQuote: () => 'old' });
  const [row] = host.instances.values();
  const update = (names: string[]) => assert.deepEqual(sent, [[6, row.nnId, { $events: names }]]);
  render({ onQuote: () => 'new', onClick: () => 2 });
  assert.deepEqual(sent, []);
  assert.equal(row.handlers.onQuote(), 'new');
  assert.equal(row.handlers.onClick(), 2);
  render({ onClick: () => 3, onFocusCapture: () => 4 });
  update(['onClick', 'onFocusCapture', 'onFocus']);
  assert.equal(row.handlers.onQuote, undefined);
  render({ onClick: () => 5, onFocusCapture: undefined });
  update(['onClick']);
  assert.equal(row.handlers.onClick(), 5);
  render({});
  update([]);
  assert.equal(row.handlers, null);
  render({ onQuote: () => 'again' });
  update(['onQuote']);
  assert.equal(row.handlers.onQuote(), 'again');
});

// unknown-event-prop-warning: dev bundles warn as React DOM does in Chrome's console for an on… prop that is no React
// event (its texts, react-dom-client.development.js validateProperty), and for a React event native never fires; once per
// prop and component, with the element and the component. Custom elements and next-native's own native events pass.
test('dev: React DOM\'s unknown / invalid event handler warnings and the events native never fires, once per prop and component', async () => {
  await import('../../runtime/dev/event-props.js');
  const logged: string[] = [];
  const { error, warn } = console;
  console.error = (...a: unknown[]) => { logged.push('E ' + a.join(' ')); };
  console.warn = (...a: unknown[]) => { logged.push('W ' + a.join(' ')); };
  try {
    const { native } = fakeNative();
    const host = createHostConfig(native);
    const reconciler = Reconciler(host.config);
    const r = reconciler.createContainer({ rootId: -8 }, 1, null, false, null, '', console.error, console.error, console.error, () => {});
    const fn = () => {};
    function Gallery({ extra }: { extra?: Record<string, unknown> }) {
      return React.createElement('div', { onSwipe: fn, onclick: fn, ondblclick: fn, onFocusIn: fn, onDragStart: fn, onClick: fn, onToastTap: fn, ...extra },
        React.createElement('my-el', { onSwipe: fn }), React.createElement('img', { onLoad: fn, onError: fn }));
    }
    const Card = () => React.createElement('span', { onSwipe: fn, onCopy: fn });
    const render = (extra?: Record<string, unknown>) => { reconciler.updateContainerSync(React.createElement('main', null, React.createElement(Gallery, { extra }), React.createElement(Card)), r, null, null); reconciler.flushSyncWork(); };
    render();
    assert.deepEqual(logged, [
      'E Unknown event handler property `onSwipe`. It will be ignored.\n    at div\n    at Gallery',
      'E Invalid event handler property `onclick`. Did you mean `onClick`?\n    at div\n    at Gallery',
      'E Invalid event handler property `ondblclick`. Did you mean `onDoubleClick`?\n    at div\n    at Gallery',
      'E React uses onFocus and onBlur instead of onFocusIn and onFocusOut. All React events are normalized to bubble, so onFocusIn and onFocusOut are not needed/supported by React.\n    at div\n    at Gallery',
      'W next-native: `onDragStart` on <div> in Gallery never runs natively: HTML drag and drop does not exist natively (a touch sends pointer and touch events: onPointerDown / onPointerMove, or Motion\'s drag) (docs/LIMITS.md; `next-native check` lists each use)',
      'E Unknown event handler property `onSwipe`. It will be ignored.\n    at span\n    at Card',
      'W next-native: `onCopy` on <span> in Card never runs natively: native text fields send no clipboard events (docs/LIMITS.md; `next-native check` lists each use)',
    ], 'React DOM\'s texts; my-el (a custom element), onClick, onToastTap (a native event), onLoad / onError pass');
    logged.length = 0;
    render();
    assert.deepEqual(logged, [], 'once per prop and component');
    render({ onContextMenu: fn, onSwipe: fn, onPinch: 'x' });
    assert.deepEqual(logged, [
      'W next-native: `onContextMenu` on <div> in Gallery never runs natively: a touch sends pointer and touch events, mouseover / mouseenter / mousemove / mousedown / mouseup and click, not this one (docs/LIMITS.md; `next-native check` lists each use)',
      'E Unknown event handler property `onPinch`. It will be ignored.\n    at div\n    at Gallery',
    ], 'an update\'s new props (a string value too, as React DOM); a prop it already had is not checked again');
    logged.length = 0;
    render({ onContextMenu: fn, onSwipe: fn, onPinch: 'x', onWheel: undefined });
    render({ onContextMenu: fn, onSwipe: fn, onPinch: 'x', onWheel: fn });
    assert.deepEqual(logged, [
      'W next-native: `onWheel` on <div> in Gallery never runs natively: a touch sends pointer and touch events, mouseover / mouseenter / mousemove / mousedown / mouseup and click, not this one (docs/LIMITS.md; `next-native check` lists each use)',
    ], 'a never-fired handler that starts undefined (`onWheel={on ? go : undefined}`) warns when it becomes a function');
    // the warning names the element's owner (React's _debugOwner, Chrome's owner stack), not the wrapper it is passed to
    logged.length = 0;
    const Frame = ({ children }: { children?: React.ReactNode }) => React.createElement('section', null, children);
    const Page = () => React.createElement(Frame, null, React.createElement('p', { onSwipe: fn }));
    reconciler.updateContainerSync(React.createElement(Page), r, null, null);
    reconciler.flushSyncWork();
    assert.deepEqual(logged, ['E Unknown event handler property `onSwipe`. It will be ignored.\n    at p\n    at Page'], 'the owner: ' + JSON.stringify(logged));
  } finally {
    console.error = error;
    console.warn = warn;
    delete (globalThis as { __nnCheckEventProps?: unknown }).__nnCheckEventProps;
  }
});

test('React titles belong to the visible document and reveal metadata on removal', async () => {
  const { runtime } = await import('../../runtime/forms.js');
  const { document } = await import('../../runtime/web/document.js');
  const { native, doc } = fakeNative();
  const host = createHostConfig(native);
  const rec = Reconciler(host.config);
  const root = (rootId: number) => rec.createContainer({ rootId }, 1, null, false, null, '', console.error, console.error, console.error, () => {});
  const a = root(-1), b = root(-2);
  let shown = -1;
  const sync = (r: Root, el: React.ReactNode) => {
    rec.updateContainerSync(el, r, null, null);
    rec.flushSyncWork();
    rec.flushPassiveEffects();
  };
  const old = Object.getOwnPropertyDescriptor(globalThis, '__nn'), previous = runtime.host;
  try {
    Object.assign(runtime, { host });
    Object.defineProperty(globalThis, '__nn', { configurable: true, value: {
      formOp(op: string) {
        if (op === 'head') return JSON.stringify({ head: [{ tag: 'title', text: 'Schedule' }], body: [] });
        if (op !== 'query') return '';
        const rows: unknown[][] = [];
        function walk(id: number, up: number) {
          const n = doc(shown).nodes.get(id)!;
          const i = rows.push([id, n.tag, up, {}]) - 1;
          n.children.forEach(c => walk(c, i));
        }
        walk(shown, -1);
        return JSON.stringify(rows);
      },
    } });
    const h = React.createElement;
    const title = (s: string) => h('title', null, s);
    sync(a, h('div', null, title('Porto'), h('svg', null, title('Map')), h('title', { itemProp: 'name' }, 'Product')));
    assert.equal(document.title, 'Porto');
    sync(b, title('Away'));
    assert.equal(document.title, 'Porto');
    shown = -2;
    assert.equal(document.title, 'Away');
    shown = -1;
    sync(a, h('div', null, title('Train'), title('City')));
    assert.equal(document.head.querySelector('title')?.textContent, 'City');
    document.title = 'New';
    assert.equal(document.title, 'New');
    sync(a, h('div', null, title('Train')));
    assert.equal(document.title, 'Train');
    sync(a, null);
    assert.equal(document.title, 'Schedule');

    // Both native queries still include a hidden Activity's mounted elements.
    for (const child of [title('Porto'), h('section', null, title('Porto'))]) {
      const render = (mode: 'visible' | 'hidden') => sync(a, h(React.Activity, { mode, children: child }));
      render('visible');
      assert.equal(document.title, 'Porto');
      render('hidden');
      assert.equal(document.title, 'Schedule');
      assert.equal(document.head.querySelector('title')?.textContent, 'Schedule');
      render('visible');
      assert.equal(document.title, 'Porto');
      sync(a, null);
    }
    const siblings = (mode: 'visible' | 'hidden') =>
      sync(a, h('main', null, title('Trips'), h(React.Activity, { mode, children: title('Porto') })));
    siblings('visible');
    assert.equal(document.title, 'Porto');
    siblings('hidden');
    assert.equal(document.title, 'Trips');
    document.title = 'Edited';
    siblings('visible');
    assert.equal(document.title, 'Porto');
    siblings('hidden');
    assert.equal(document.title, 'Edited');
    sync(a, null);
  } finally {
    runtime.host = previous;
    if (old) Object.defineProperty(globalThis, '__nn', old);
    else Reflect.deleteProperty(globalThis, '__nn');
  }
});
