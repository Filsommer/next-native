// MutationObserver (DOM Standard §4.3) over the islands' element trees (src/runtime/web/mutation-observer.js): in Node
// with the real react-reconciler and the islands host config (options, delivery, React's and scripts' records), and in
// JavaScriptCore over a whole islands build (test/jsc/mutation-observer.js) against the records Chrome gives for the
// same component and steps (jsc/mutation-observer-chrome.json, from jsc/mutation-observer-chrome.mjs).
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/mutation-observer.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire, register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { buildIslands } from '../index.ts';
import { scanModule } from '../dom.ts';
import { runScenario } from './jsc.ts';

type Root = unknown;
const Reconciler = createRequire(import.meta.url)('react-reconciler') as (config: unknown) => {
  createContainer(info: { rootId: number }, tag: number, ...rest: unknown[]): Root;
  updateContainerSync(el: React.ReactNode, root: Root, parent: null, cb: null): void;
  flushSyncWork(): void;
};
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  return next(s === 'react-reconciler/constants' ? 'react-reconciler/constants.js' : s, c);
}`));
const { createHostConfig } = await import('../../runtime/host-config.js');
const { installForms } = await import('../../runtime/forms.js');
const { MutationObserver, MutationRecord, observing, detachObserved, propsChanged, characterDataChanged, inserted, replacedChildren, removed } = await import('../../runtime/web/mutation-observer.js');

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const JSC = fileURLToPath(new URL('./jsc/', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-mutation-observer-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

let commits = 0;
const host = createHostConfig({ commit() { commits++; } });
const reconciler = Reconciler(host.config);
installForms(reconciler, host);
let roots = 1;
/** A root rendering synchronously; `render(el)` commits at once. */
function mount() {
  const root = reconciler.createContainer({ rootId: -roots++ }, 1, null, false, null, '', console.error, console.error, console.error, () => {});
  return (el: React.ReactNode) => { reconciler.updateContainerSync(el, root, null, null); reconciler.flushSyncWork(); };
}
const h = React.createElement;
const later = () => new Promise((r) => setTimeout(r, 0));
type Rec = { type: string; target: any; attributeName: string | null; oldValue: string | null; addedNodes: any[]; removedNodes: any[]; previousSibling: any; nextSibling: any };
const label = (n: any) => (n == null ? '_' : n.nodeType === 3 ? JSON.stringify(n.data) : n.localName + (n.getAttribute('data-k') ? `[${n.getAttribute('data-k')}]` : ''));
const brief = (r: Rec) => [r.type, label(r.target), r.attributeName ?? '', r.oldValue == null ? '-' : JSON.stringify(r.oldValue),
  '+' + Array.from(r.addedNodes, label).join(','), '-' + Array.from(r.removedNodes, label).join(','), label(r.previousSibling), label(r.nextSibling)].join(' ');
/** An observer whose callbacks land in `calls` (one array of brief records per callback). */
function recorder() {
  const calls: string[][] = [];
  const mo = new MutationObserver((records: Rec[], self: unknown) => { assert.equal(self, mo); calls.push(records.map(brief)); });
  return { mo, calls };
}

test('observe(): option defaults and the TypeErrors of DOM §4.3.1', () => {
  const el = {};
  const mo = new MutationObserver(() => {});
  assert.throws(() => new MutationObserver(undefined as never), TypeError);
  assert.throws(() => mo.observe(el, {}), TypeError, 'none of childList / attributes / characterData');
  assert.throws(() => mo.observe(el), TypeError, 'no options');
  assert.throws(() => mo.observe(el, { attributes: false, attributeOldValue: true }), TypeError);
  assert.throws(() => mo.observe(el, { attributes: false, attributeFilter: ['x'] }), TypeError);
  assert.throws(() => mo.observe(el, { characterData: false, characterDataOldValue: true }), TypeError);
  assert.throws(() => mo.observe(null as never, { childList: true }), TypeError, 'not a node');
  mo.observe(el, { attributeOldValue: true }); // implies attributes
  mo.observe(el, { attributeFilter: ['a'] });
  mo.observe(el, { characterDataOldValue: false }); // present: implies characterData (false is allowed)
  mo.observe(el, { attributes: false, attributeOldValue: false, childList: true });
  assert.ok(observing());
  mo.disconnect();
  assert.equal(mo.takeRecords().length, 0);
  assert.ok(!observing(), 'one registration per target: observing it again replaced the options');
});

test('text and child records skip unrelated ancestors but survive option changes and detach', () => {
  const parent = { localName: 'div', get fiber(): never { throw Error('unnecessary ancestor walk'); } };
  const text = { get fiber(): never { throw Error('unnecessary ancestor walk'); } };
  const theme = recorder().mo, other = recorder().mo;
  try {
    theme.observe({}, { attributes: true, subtree: true });
    other.observe({}, { childList: true, characterData: true });
    characterDataChanged(text, 'old');
    inserted(parent, text, null, true);
    removed(parent, text);
    replacedChildren(parent, text);
    other.observe({}, { childList: true, characterData: true, subtree: true });
    other.disconnect();

    const child = {}, el = {};
    theme.observe(el, { childList: true, characterData: true, subtree: true });
    const nested = { fiber: { return: { tag: 5, stateNode: Object.assign(el, { localName: 'div' }) } } };
    characterDataChanged(nested, '1');
    inserted(nested, child, null, true);
    assert.deepEqual(theme.takeRecords().map(r => r.type), ['characterData', 'childList']);
    theme.observe(el, { attributes: true });
    characterDataChanged(text, '2');
    removed(parent, text);
    theme.observe(nested, { characterDataOldValue: true });
    characterDataChanged(nested, '3');
    assert.equal(theme.takeRecords()[0].oldValue, '3');
    theme.observe(el, { childList: true });
    detachObserved(el);
    replacedChildren(el, child);
    assert.equal(theme.takeRecords()[0].target, el);
  } finally {
    theme.disconnect();
    other.disconnect();
  }
});

test('a theme observer does not stringify unrelated row props, including after option changes', () => {
  const render = mount();
  let section: any, row: any, conversions = 0;
  const show = (value: string) => render(h('section', { ref: (e: unknown) => { section = e; } },
    h('div', { ref: (e: unknown) => { row = e; }, 'data-value': { toString() { conversions++; return value; } } })));
  const theme = recorder().mo, other = recorder().mo;
  try {
    show('a');
    theme.observe(section, { attributeFilter: ['data-theme'] });
    other.observe(section, { childList: true, characterData: true, subtree: true });
    show('b');
    assert.equal(conversions, 0);

    theme.observe(section, { attributeOldValue: true, subtree: true });
    other.observe(section, { attributeFilter: ['data-value'], subtree: true });
    show('c');
    assert.equal(theme.takeRecords()[0].oldValue, 'b');
    assert.equal(other.takeRecords()[0].target, row);
    theme.observe(section, { attributes: true });
    show('d');
    assert.equal(theme.takeRecords().length, 0);
    assert.equal(other.takeRecords()[0].attributeName, 'data-value');
    other.disconnect();
    conversions = 0;
    show('e');
    assert.equal(conversions, 0);

    other.observe(row, { attributeOldValue: true });
    show('f');
    assert.equal(other.takeRecords()[0].oldValue, 'e');
  } finally {
    theme.disconnect();
    other.disconnect();
    render(null);
  }
});

test('a document.body observer receives changes to the real document-lite proxy', async () => {
  const { document } = await import('../../runtime/web/document.js');
  const old = (globalThis as any).__nnDocument;
  const body = document.body as unknown as Pick<HTMLElement, 'setAttribute' | 'removeAttribute'>;
  const mo = new MutationObserver(() => {});
  try {
    (globalThis as any).__nnDocument = document;
    mo.observe(body, { attributeFilter: ['data-state'], attributeOldValue: true });
    body.setAttribute('data-state', 'ready');
    body.removeAttribute('data-state');
    const changes = mo.takeRecords();
    assert.deepEqual(changes.map(r => [r.attributeName, r.oldValue]), [['data-state', null], ['data-state', 'ready']]);
    assert.ok(changes.every(r => r.target === body));
  } finally {
    mo.disconnect();
    body.removeAttribute('data-state');
    if (old === undefined) delete (globalThis as any).__nnDocument;
    else (globalThis as any).__nnDocument = old;
  }
  assert.ok(!observing());
});

test('the read-only document.head proxy accepts a child-list observer', async () => {
  const { document } = await import('../../runtime/web/document.js');
  const mo = new MutationObserver(() => {});
  try {
    mo.observe(document.head, { childList: true });
    assert.ok(observing());
    assert.deepEqual(mo.takeRecords(), []);
  } finally { mo.disconnect(); }
  assert.ok(!observing());
});

test('deleted observers stop contributing to subtree checks and singleton attributes still reach document-lite', () => {
  const old = (globalThis as any).__nnDocument;
  const html = { $nnLite: 'html' }, removed = { $deleted: false };
  const { mo } = recorder();
  const theme = recorder().mo;
  try {
    (globalThis as any).__nnDocument = { documentElement: html, $nnLite: 'document' };
    theme.observe(html, { attributeFilter: ['data-theme'], attributeOldValue: true });
    mo.observe(removed, { attributes: true, subtree: true });
    removed.$deleted = true;
    detachObserved(removed);
    detachObserved(removed);
    mo.observe(removed, { childList: true });
    mo.disconnect();
    assert.ok(observing());
    propsChanged({ localName: 'div' }, { style: { top: 0 } }, { style: { top: 1 } }, () => assert.fail('unobserved style'));
    propsChanged({ localName: 'html', singleton: {} }, { 'data-theme': 'light' }, { 'data-theme': 'dark' }, String);
    const [change] = theme.takeRecords();
    assert.equal(change.target, html);
    assert.equal(change.oldValue, 'light');
  } finally {
    mo.disconnect();
    theme.disconnect();
    if (old === undefined) delete (globalThis as any).__nnDocument;
    else (globalThis as any).__nnDocument = old;
  }
  assert.ok(!observing());
});

test('React commits: keyed moves, removals, insertions, attributes as React DOM names them, text, style', async () => {
  const render = mount();
  let box: any = null, list: any = null;
  const App = ({ items, p, n = 0 }: { items: string[]; p: Record<string, unknown>; n?: number }) => h('section', null,
    h('ul', { ref: (e: unknown) => { list = e; } }, items.map((k) => h('li', { key: k, 'data-k': k }, k))),
    h('label', { ref: (e: unknown) => { box = e; }, 'data-k': 'box', ...p }, 'n ', String(n)));
  render(h(App, { items: ['a', 'b', 'c'], p: { className: 'x', htmlFor: 'f', tabIndex: 0, 'aria-hidden': false, hidden: false, onClick: () => {} } }));
  const lst = recorder(), bx = recorder(), sub = recorder();
  lst.mo.observe(list, { childList: true });
  bx.mo.observe(box, { attributes: true, attributeOldValue: true, characterData: true });
  sub.mo.observe(box, { subtree: true, characterData: true, characterDataOldValue: true, childList: true });
  render(h(App, { items: ['c', 'a', 'b'], p: { className: 'x y', htmlFor: 'g', tabIndex: 1, 'aria-hidden': true, hidden: true, onClick: () => {},
    style: { color: 'red', marginTop: 2 }, autoFocus: true, suppressHydrationWarning: true }, n: 1 }));
  assert.equal(lst.calls.length + bx.calls.length, 0, 'delivered in a microtask, not synchronously');
  await later();
  assert.deepEqual(lst.calls, [[
    // DOM's insert of a node already in the parent removes it first: two records per move (React appends a, then b)
    'childList ul  - + -li[a] _ li[b]', 'childList ul  - +li[a] - li[c] _', 'childList ul  - + -li[b] _ li[c]', 'childList ul  - +li[b] - li[a] _']]);
  assert.deepEqual(bx.calls, [[
    'attributes label[box] class "x" + - _ _', 'attributes label[box] for "f" + - _ _', 'attributes label[box] tabindex "0" + - _ _',
    'attributes label[box] aria-hidden "false" + - _ _', 'attributes label[box] hidden - + - _ _',
    'attributes label[box] style - + - _ _', 'attributes label[box] style "color: red;" + - _ _']], 'one callback; no records for handlers, autoFocus, React\'s own props; the text is no attribute of the label');
  assert.deepEqual(sub.calls, [['characterData "1"  "0" + - _ _']], 'subtree: the text child\'s data, with its old value');
  render(h(App, { items: ['c', 'b'], p: { className: 'x y' } }));
  await later();
  assert.deepEqual(lst.calls[1], ['childList ul  - + -li[a] li[c] li[b]']);
  assert.deepEqual(bx.calls[1], ['attributes label[box] for "g" + - _ _', 'attributes label[box] tabindex "1" + - _ _', 'attributes label[box] aria-hidden "true" + - _ _',
    'attributes label[box] hidden "" + - _ _', 'attributes label[box] style "color: red; margin-top: 2px;" + - _ _', 'attributes label[box] style "margin-top: 2px;" + - _ _'],
    'removed props: their attributes go (the old values), each style property React clears');
  for (const r of [lst, bx, sub]) r.mo.disconnect();
});

test('repeating an inline style sends only changed values through the bridge', () => {
  const render = mount();
  let el: any;
  const ref = (e: unknown) => { el = e; };
  render(h('div', { ref, style: { opacity: 0.8 } }));
  const { mo } = recorder();
  mo.observe(el, { attributes: true, attributeOldValue: true });
  const start = commits;
  for (let i = 0; i < 10; i++) {
    el.style.setProperty('--tone', 'red');
    el.style.opacity = i % 2 ? '0.5' : 0.5;
  }
  assert.equal(commits - start, 2);
  assert.equal(mo.takeRecords().length, 2);
  assert.equal(el.style.removeProperty('--tone'), 'red');
  assert.equal(el.style.removeProperty('--tone'), '');
  assert.equal(commits - start, 3);
  assert.equal(mo.takeRecords().length, 1);
  render(h('div', { ref, style: { opacity: 0.7 } }));
  assert.equal(el.style.opacity, '0.7');
  const afterReact = commits;
  el.style.opacity = 0.5;
  assert.equal(commits - afterReact, 1);
  assert.equal(el.style.opacity, '0.5');
  mo.disconnect();
  render(null);
});

test('script writes: setAttribute & co., classList, dataset, id, style, textContent, appendChild; batching; takeRecords', async () => {
  const render = mount();
  let el: any = null, ul: any = null;
  render(h('div', { ref: (e: unknown) => { el = e; }, className: 'a', 'data-k': 'el' },
    h('ul', { ref: (e: unknown) => { ul = e; } }, h('li', { 'data-k': '1' }, 'one'), h('li', { 'data-k': '2' }, 'two')), h('b', null, 'x')));
  const all = recorder(), filtered = recorder();
  all.mo.observe(el, { attributes: true, attributeOldValue: true, childList: true, subtree: true });
  filtered.mo.observe(el, { attributeFilter: ['data-foo'] });
  el.setAttribute('title', 'T');
  el.setAttribute('title', 'T'); // the same value again: a record still (DOM's setAttribute always changes the attribute)
  el.removeAttribute('nope');
  el.classList.toggle('b');
  el.dataset.foo = 'bar';
  el.id = 'i';
  el.toggleAttribute('inert');
  el.style.color = 'red';
  el.style.color = 'red'; // unchanged: none
  assert.deepEqual(filtered.mo.takeRecords().map(brief), ['attributes div[el] data-foo - + - _ _'], 'takeRecords: the queue, now');
  ul.appendChild(ul.firstElementChild);
  el.lastElementChild.textContent = 'y';
  await later();
  assert.deepEqual(filtered.calls, [], 'takeRecords emptied it: no callback');
  assert.deepEqual(all.calls, [[
    'attributes div[el] title - + - _ _', 'attributes div[el] title "T" + - _ _', 'attributes div[el] class "a" + - _ _', 'attributes div[el] data-foo - + - _ _',
    'attributes div[el] id - + - _ _', 'attributes div[el] inert - + - _ _', 'attributes div[el] style - + - _ _',
    'childList ul  - + -li[1] _ li[2]', 'childList ul  - +li[1] - li[2] _', 'childList b  - +"y" -"y" _ _']]);
  assert.ok(all.calls.length === 1 && Object.getPrototypeOf(all.mo.takeRecords()) === Array.prototype);
  all.mo.disconnect();
  el.setAttribute('title', 'U');
  await later();
  assert.equal(all.calls.length, 1, 'disconnected');
  filtered.mo.disconnect();
});

test('records: MutationRecord shape, observers notified in creation order, one microtask for all', async () => {
  const render = mount();
  let el: any = null;
  render(h('p', { ref: (e: unknown) => { el = e; } }));
  const order: string[] = [];
  const first = new MutationObserver((rs: any[]) => {
    order.push('first');
    if (order.length > 1) return;
    const r = rs[0];
    assert.ok(r instanceof MutationRecord);
    assert.deepEqual([r.type, r.target, r.attributeName, r.attributeNamespace, r.oldValue, r.addedNodes.length, r.addedNodes.item(0), r.previousSibling], ['attributes', el, 'title', null, null, 0, null, null]);
    el.setAttribute('lang', 'x'); // queued in a callback: `second` (after it in this notify) gets it now, `first` next time
  });
  const second = new MutationObserver((rs: any[]) => order.push('second:' + rs.map((r) => r.attributeName).join()));
  second.observe(el, { attributes: true });
  first.observe(el, { attributes: true });
  el.setAttribute('title', 't');
  await later();
  assert.deepEqual(order, ['first', 'second:title,lang', 'first'], 'in creation order, not observe() order');
  first.disconnect(); second.disconnect();
});

test('the DOM scan: MutationObserver is no reason for a web island', () => {
  assert.equal(scanModule('export const f = (el, cb) => { const o = new MutationObserver(cb); o.observe(el, { childList: true }); return typeof MutationObserver; };', 'x.js'), null);
  assert.equal(scanModule('export const f = (el, cb) => new el.ownerDocument.defaultView.MutationObserver(cb) || new window.MutationObserver(cb);', 'x.js'), null);
});

/** The lab fixture `name` (test/jsc/<name>-lab.tsx.fixture) as an islands build in JavaScriptCore, its log against
 *  Chrome's (<name>-chrome.json, from jsc/mutation-observer-chrome.mjs). */
async function labAsChrome(name: string) {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.copyFileSync(path.join(JSC, `${name}-lab.tsx.fixture`), path.join(dir, 'app/lab.tsx'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"mo-lab","private":true}');
  const outFile = path.join(dir, 'islands.js');
  // (release: React's production build, as Chrome's; dev's StrictMode runs the lab's effect twice)
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'the lab stays a native island');
  const { log } = JSON.parse(fs.readFileSync(path.join(JSC, `${name}-chrome.json`), 'utf8'));
  const expected = path.join(dir, 'expected.js');
  fs.writeFileSync(expected, `var EXPECTED = ${JSON.stringify(log)};\n`);
  const s = runScenario(outFile, expected, 'mutation-observer.js');
  assert.ok(s.ok, s.output);
}

test('islands build in JavaScriptCore: the lab\'s records as Chrome\'s (React DOM 19.3, Chrome 158)', () => labAsChrome('mutation-observer'));

// contrarian-review-merge-2 / js: a moved element keeps its observer; an element React deleted, its removal and a panel
// unmounted under subtree observers; disconnect and takeRecords in a callback
test('islands build in JavaScriptCore: unmounts and moves as Chrome (React DOM 19.3, Chrome 158)', () => labAsChrome('mutation-observer-unmount'));
