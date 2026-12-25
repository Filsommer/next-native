import React from 'react';
import Reconciler from 'react-reconciler';
import { createStore } from 'zustand/vanilla';
import { guardEffect } from '../../../runtime/effect-guard.js';
import { domGap } from '../../../runtime/dom-errors.js';
import { createHostConfig, PARK } from '../../../runtime/host-config.js';
import { islandStyle } from '../../../runtime/web/document.js';
import { continuation } from './provider.js';

const g = globalThis;
const log = g.print || console.log;
const equal = (actual, expected, what) => {
  if (actual !== expected) throw new Error(what + ': got ' + actual + ', expected ' + expected);
};
const rounds = 64;
const refs = [];
const watch = g.watch || (object => refs.push(new WeakRef(object)));
const mount = guardEffect(fn => fn(), 'provider.js', 'document.createElement');
const owned = error => g.__nnGuardedThrow(error);
const caught = job => job.then(() => { throw new Error('missing rejection'); }, e => e);
async function dependency(gate) {
  await gate;
  throw domGap('dependency after await');
}

async function reactions() {
  const original = Promise.prototype.then;
  // A library installed instrumentation first. It keeps both callbacks and
  // optional call metadata, and may invoke a saved reaction after cleanup.
  let saved, arity;
  const tag = {};
  Promise.prototype.then = function (yes, no, metadata) {
    arity = arguments.length;
    if (metadata === tag) saved = [yes, no];
    return Reflect.apply(original, this, [yes, no]);
  };
  // An existing wrapper need not use Function.prototype.call.
  Object.defineProperty(Promise.prototype.then, 'call', { get() { throw new Error('call lookup'); } });
  const sdk = createStore(() => 0);
  let outside;
  const remove = sdk.subscribe(() => { outside = Promise.resolve().then(() => domGap('store')); });
  for (let i = 0; i < rounds; i++) {
    let release, ok, bad, provider, helper, app, cached, unsubscribe, delivered;
    const gate = new Promise(resolve => { release = resolve; });
    const failure = new TypeError('document is not available');
    const callback = () => domGap('reaction');
    const cleanup = mount(() => {
      gate.then();
      equal(arity, 0, 'guarded empty then');
      const source = i % 2 ? gate.then(() => { throw failure; }) : gate;
      ok = source.then(callback, callback, tag);
      unsubscribe = sdk.subscribe(() => { delivered = Promise.resolve().then(callback); });
      bad = gate.then(() => { throw failure; });
      provider = continuation(gate);
      helper = dependency(gate);
      app = continuation(gate, failure);
      cached = original.call(gate, callback);
      return () => sdk.setState(i + 1);
    }, []);
    gate.then(callback);
    equal(arity, 1, 'unguarded then');
    sdk.setState(-2);
    equal(owned(await delivered), false, 'retained store callback invoked outside the effect');
    unsubscribe();
    cleanup();
    // Synchronous third-party dispatch during cleanup inherits the current
    // effect. Later dispatch outside must still be independent.
    equal(owned(await outside), true, 'synchronous store dispatch');
    sdk.setState(-1);
    equal(owned(await outside), false, 'later store dispatch');
    release();
    equal(owned(await ok), true, 'settled reaction');
    equal(await caught(bad), failure, 'reaction error identity');
    equal(await caught(app), failure, 'await error identity');
    equal(owned(failure), false, 'application error');
    equal(owned(await caught(provider)), true, 'guarded await');
    equal(owned(await caught(helper)), NATIVE_AWAIT_GUARDED, 'imported await');
    equal(owned(await cached), false, 'then saved before installation');
    equal(owned(callback()), false, 'same callback outside');
    equal(!!saved, true, 'previous then received metadata');
    equal(owned(saved[0]()), true, 'retained fulfillment');
    equal(owned(saved[1]()), true, 'retained rejection');
    watch(saved[0]);
    watch(saved[1]);
    saved = null;
  }
  remove();
  log('reactions ' + rounds);
}

const h = React.createElement;
const stores = [createStore(() => 0), createStore(() => 0)];
const counts = [0, 0];
const subscribe = stores.map((store, i) => fn => {
  counts[i]++;
  const stop = store.subscribe(fn);
  return () => { stop(); counts[i]--; };
});
function Page({ index, label }) {
  const value = React.useSyncExternalStore(subscribe[index], stores[index].getState);
  return h('section', null, h('div', { className: label === 'first' ? 'before' : 'after' },
    h('style', null, '.item{width:' + value + 'px}'),
    h('button', { className: 'item', style: { width: value }, onClick: () => label + value })));
}

async function parking() {
  g.__nnDocument = { $nnIslandStyle: islandStyle };
  let batch;
  const { config, instances } = createHostConfig({ commit(payload) { batch = JSON.parse(payload); } });
  const renderer = Reconciler(config);
  const errors = [];
  const fail = e => errors.push(e);
  const root = renderer.createContainer({ rootId: -1 }, 1, null, false, null, '', fail, fail, fail, null);
  const render = element => {
    renderer.updateContainerSync(element, root, null, null);
    renderer.flushSyncWork();
    renderer.flushPassiveEffects();
    if (errors.length) throw errors[0];
  };
  const page = (mode, index, label) => render(h(React.Activity, { key: PARK, mode }, h(Page, { index, label })));
  const find = name => [...instances.values()].find(node => node.localName === name);
  function cycle(n) {
    page('visible', 0, 'start');
    const button = find('button'), sheet = find('style');
    watch(button);
    watch(sheet.$sheet);
    watch(button.handlers.onClick);
    for (let turn = 0; turn < 8; turn++) {
      const index = turn % 2, store = stores[index];
      const value = n * 16 + turn * 2 + 1;
      page('hidden', index, 'hidden');
      equal(counts.join(), '0,0', 'hidden subscriptions');
      store.setState(value);
      page('visible', index, 'shown');
      equal(counts.join(), index ? '0,1' : '1,0', 'visible subscriptions');
      equal(instances.size, 4, 'view count');
      equal(find('button'), button, 'same button');
      equal(button.handlers.onClick(), 'shown' + value, 'return handler');
      equal(sheet.$sheet.textContent, '.item{width:' + value + 'px}', 'return sheet');
      equal(button.props.style.width, value, 'return style');
      batch = null;
      page('visible', index, 'changed');
      equal(batch, null, 'callback-only write');
      equal(button.handlers.onClick(), 'changed' + value, 'updated handler');
      store.setState(value + 1);
      renderer.flushSyncWork();
      equal(button.handlers.onClick(), 'changed' + (value + 1), 'live handler');
      equal(sheet.$sheet.textContent, '.item{width:' + (value + 1) + 'px}', 'live sheet');
      equal(button.props.style.width, value + 1, 'live style');
      equal(JSON.stringify(batch).includes(JSON.stringify({ style: { width: value + 1 } })), true, 'bridge style');
    }
    if (n % 2) page('hidden', 0, 'last');
    render(null);
    equal(counts.join(), '0,0', 'unmount subscriptions');
    equal(instances.size, 0, 'unmount views');
    equal(button.handlers, null, 'unmount handler');
    equal(sheet.$sheet, null, 'unmount style');
  }
  for (let n = 0; n < rounds; n++) {
    cycle(n);
    await Promise.resolve();
  }
  log('parking ' + rounds * 8 + ' returns, ' + rounds + ' unmounts');
  // The stable section and the div that changes once would otherwise pin
  // separate generations of their children's callbacks. Keep the root alive.
  page('visible', 0, 'first');
  watch(find('button').handlers.onClick);
  page('visible', 0, 'updated');
  watch(find('button').handlers.onClick);
  for (let n = 0; n < 32; n++) page('visible', 0, 'new' + n);
  g.liveRoot = root;
  equal(errors.length, 0, 'React errors');
}

async function checkCollection() {
  // The simulator runners check their own weak handles once the VM drains.
  watch(g.liveRoot);
  g.samples = rounds * 5 + 3;
  if (g.watch) return;
  for (let i = 0; i < 3; i++) { await new Promise(resolve => setImmediate(resolve)); g.gc(); }
  equal(refs.length, g.samples, 'samples');
  equal(refs.pop().deref(), g.liveRoot, 'positive control');
  equal(refs.filter(ref => ref.deref()).length, 0, 'retained samples');
}

parking().then(reactions).then(checkCollection).then(() => log('runtime risks passed'), e => log('FAIL ' + e + '\n' + e.stack));
