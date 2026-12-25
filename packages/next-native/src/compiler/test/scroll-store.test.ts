// A render can begin while scrolling and finish after the last scroll report expires.
// Pause it deterministically after a few rows. Check the first layout effects, before
// useSyncExternalStore can correct a torn commit in a second pass.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire, register } from 'node:module';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { applySourceEdits, RECONCILER_EDITS } from '../islands.ts';

const require = createRequire(import.meta.url);
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  return next(s === 'react-reconciler/constants' ? 'react-reconciler/constants.js' : s, c);
}`));
const { createHostConfig, PARK } = await import('../../runtime/host-config.js');
const g = globalThis as typeof globalThis & { __nnScrolls?: boolean };
const scheduler = require('scheduler/unstable_mock');

function setup(t: TestContext, mode: string) {
  const file = path.join(path.dirname(require.resolve('react-reconciler/package.json')), 'cjs/react-reconciler.' + mode + '.js');
  const reactMode = mode === 'development' ? 'development' : 'production';
  // Use the matching React dispatcher. Production and profiling share the production React API.
  const React: typeof import('react') = require(path.join(path.dirname(require.resolve('react/package.json')), 'cjs/react.' + reactMode + '.js'));
  const module = { exports: {} as any };
  const local = createRequire(file);
  const code = applySourceEdits(fs.readFileSync(file, 'utf8'), RECONCILER_EDITS, file);
  new Function('module', 'exports', 'require', code)(module, module.exports, (id: string) => id === 'scheduler' ? scheduler : id === 'react' ? React : local(id));
  const batches: string[] = [];
  const { config, instances } = createHostConfig({ commit(payload: string) { batches.push(payload); } });
  const renderer = module.exports(config);
  const errors: unknown[] = [];
  const report = (e: unknown) => errors.push(e);
  const root = renderer.createContainer({ rootId: -1 }, 1, null, false, null, '', report, report, report, null);
  const saved = g.__nnScrolls;
  scheduler.reset();
  t.after(async () => {
    if (saved === undefined) delete g.__nnScrolls; else g.__nnScrolls = saved;
    renderer.updateContainerSync(null, root, null, null);
    renderer.flushSyncWork();
    await Promise.resolve();
    scheduler.unstable_flushAllWithoutAsserting();
    scheduler.reset();
  });
  return { React, renderer, root, errors, batches, instances };
}

for (const mode of ['production', 'development', 'profiling']) {
  // A parked screen returns synchronously, even while one of its own transitions still
  // waits for data. Reuse its view, reconnect to the current store and keep the latest tap.
  test(`${mode}: a parked page reconnects to its current store while a transition is suspended`, async (t) => {
    const { React, renderer, root, errors, batches, instances } = setup(t, mode);
    const UPDATE_PROPS = 6, cycles = 32;
    const stores = [0, 1].map(() => {
      const listeners = new Set<() => void>();
      let value = 0;
      return {
        listeners, read: () => value,
        subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
        tick() { value++; for (const fn of listeners) fn(); },
      };
    });
    let resolve!: (value: string) => void;
    const pending = new Promise<string>((done) => { resolve = done; });
    function Page({ index, label }: { index: number; label: string }) {
      const store = stores[index];
      const value = React.useSyncExternalStore(store.subscribe, store.read);
      const [loading, setLoading] = React.useState(false);
      if (loading) scheduler.log('pending');
      const phase = loading ? React.use(pending) : 'initial';
      return React.createElement('button', {
        'data-reader': index, style: { opacity: value / cycles },
        onFocus: () => React.startTransition(() => setLoading(true)),
        onClick: () => [phase, label, value],
      });
    }
    const render = (visible: boolean, index: number, label: string) => {
      const children = React.createElement(Page, { index, label });
      const page = React.createElement(React.Activity, { key: PARK, mode: visible ? 'visible' : 'hidden', children });
      renderer.updateContainerSync(page, root, null, null);
      renderer.flushSyncWork();
    };
    const drain = async () => {
      await Promise.resolve();
      scheduler.unstable_flushAllWithoutAsserting();
      renderer.flushSyncWork();
    };
    render(true, 0, 'start');
    const [button] = instances.values();
    button.handlers.onFocus();
    await drain();
    assert.ok(scheduler.unstable_clearLog().includes('pending'));
    for (let turn = 1; turn <= cycles; turn++) {
      const index = turn % 2, store = stores[index];
      render(false, index, 'hidden');
      await drain();
      assert.deepEqual(stores.map(s => s.listeners.size), [0, 0]);
      store.tick();
      render(true, index, 'shown');
      assert.deepEqual(stores.map(s => s.listeners.size), [1 - index, index]);
      assert.equal(instances.size, 1);
      assert.equal(instances.get(button.nnId), button);
      assert.equal(button.props['data-reader'], index);
      assert.equal(button.props.style.opacity, store.read() / cycles);
      assert.deepEqual(button.handlers.onClick(), ['initial', 'shown', store.read()]);
      batches.length = 0;
      render(true, index, 'updated');
      assert.deepEqual(button.handlers.onClick(), ['initial', 'updated', store.read()]);
      assert.deepEqual(batches, [], 'changing only the callback needs no native write');
      store.tick();
      renderer.flushSyncWork();
      assert.deepEqual(button.handlers.onClick(), ['initial', 'updated', store.read()]);
      assert.deepEqual(batches.map(batch => JSON.parse(batch)), [
        [UPDATE_PROPS, button.nnId, { style: { opacity: store.read() / cycles } }],
      ]);
    }
    resolve('ready');
    await drain();
    assert.deepEqual(button.handlers.onClick(), ['ready', 'updated', stores[0].read()]);
    renderer.updateContainerSync(null, root, null, null);
    renderer.flushSyncWork();
    assert.deepEqual(stores.map(s => s.listeners.size), [0, 0]);
    assert.equal(instances.size, 0);
    assert.equal(button.handlers, null);
    assert.deepEqual(errors, []);
  });

  test(`${mode}: row taps see only committed callbacks when scrolling interrupts a render`, async (t) => {
    const { React, renderer, root, errors, batches, instances } = setup(t, mode);
    const Row = React.memo(function Row({ index, pick }: { index: number; pick: (index: number) => string }) {
      scheduler.log(index);
      return React.createElement('button', { 'data-index': index, onClick: () => pick(index) }, 'Select');
    });
    const tree = (version: string) => {
      const pick = (index: number) => version + index;
      return Array.from({ length: 8 }, (_, index) => React.createElement(Row, { key: index, index, pick }));
    };
    const sync = (version: string) => {
      renderer.updateContainerSync(tree(version), root, null, null);
      renderer.flushSyncWork();
    };
    const start = async (version: string) => {
      scheduler.unstable_clearLog();
      renderer.updateContainer(tree(version), root, null, null);
      await Promise.resolve();
      scheduler.unstable_flushNumberOfYields(3);
      assert.deepEqual(scheduler.unstable_clearLog(), [0, 1, 2]);
    };
    g.__nnScrolls = true;
    sync('initial');
    const nodes = [...instances.values()].filter(node => node.localName === 'button');
    assert.equal(nodes.length, 8);
    batches.length = 0;
    const check = (version: string) => {
      assert.deepEqual(errors, []);
      assert.deepEqual(batches, [], 'changing only the callback needs no native write');
      for (const node of nodes) {
        assert.equal(instances.get(node.nnId), node);
        assert.equal(node.handlers.onClick(), version + node.props['data-index']);
      }
    };
    await start('finished');
    check('initial');
    scheduler.unstable_flushAllWithoutAsserting();
    check('finished');
    await start('discarded');
    check('finished');
    sync('replacement');
    check('replacement');
    await Promise.resolve();
    scheduler.unstable_flushAllWithoutAsserting();
    check('replacement');
  });

  // Two instruments can have the same price. A row can switch its reader
  // without a native write or a new subscription. The next tick must use it.
  for (const when of ['during yield', 'after commit']) {
    test(`${mode}: same-price rows switch readers when the next tick arrives ${when}`, async (t) => {
      const { React, renderer, root, errors, batches } = setup(t, mode);
      const prices = [42, 42];
      const listeners = new Set<() => void>();
      const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
      const commits: number[] = [];
      function Row({ instrument }: { instrument: number }) {
        const read = React.useCallback(() => prices[instrument], [instrument]);
        const price = React.useSyncExternalStore(subscribe, read);
        React.useLayoutEffect(() => { commits.push(price); });
        scheduler.log(price);
        return React.createElement('span', { 'data-price': price });
      }
      const list = (instrument: number) => Array.from({ length: 8 }, (_, key) => React.createElement(Row, { key, instrument }));
      const tick = () => {
        prices[1] = 43;
        for (const fn of listeners) fn();
      };
      g.__nnScrolls = true;
      renderer.updateContainerSync(list(0), root, null, null);
      renderer.flushSyncWork();
      assert.equal(listeners.size, 8);
      const initial = [...listeners];
      commits.length = batches.length = 0;
      scheduler.unstable_clearLog();
      renderer.updateContainer(list(1), root, null, null);
      await Promise.resolve();
      scheduler.unstable_flushNumberOfYields(3);
      assert.deepEqual(scheduler.unstable_clearLog(), [42, 42, 42]);
      assert.deepEqual(commits, []);
      if (when === 'during yield') tick();
      g.__nnScrolls = false;
      scheduler.unstable_flushAllWithoutAsserting();
      renderer.flushSyncWork();
      if (when === 'after commit') {
        assert.deepEqual(commits, Array(8).fill(42));
        assert.deepEqual(batches, []);
        commits.length = 0;
        tick();
        renderer.flushSyncWork();
      }
      assert.deepEqual(errors, []);
      assert.deepEqual([...listeners], initial);
      assert.deepEqual(commits, Array(8).fill(43));
    });
  }

  for (const phase of ['stop', 'continue', 'expire', 'idle', 'subscribed', 'unchanged']) {
    test(`${mode}: the first commit reads one store version (${phase})`, async (t) => {
      const { React, renderer, root, errors } = setup(t, mode);
      const effects: number[] = [];
      const subscribers = new Set<() => void>();
      const subscribe = (fn: () => void) => { subscribers.add(fn); return () => { subscribers.delete(fn); }; };
      let price = 0;
      const read = () => price;
      function Existing() {
        React.useSyncExternalStore(subscribe, read);
        return null;
      }
      function Row() {
        const value = React.useSyncExternalStore(subscribe, read);
        React.useLayoutEffect(() => { effects.push(value); }, [value]);
        scheduler.log(value);
        return React.createElement('span', null, String(value));
      }
      g.__nnScrolls = phase !== 'idle';
      const tree = (length: number) => React.createElement('div', null,
        phase === 'subscribed' ? React.createElement(Existing, { key: 'subscriber' }) : null,
        ...Array.from({ length }, (_, key) => React.createElement(Row, { key })));
      if (phase === 'subscribed') {
        renderer.updateContainerSync(tree(0), root, null, null);
        renderer.flushSyncWork();
        assert.equal(subscribers.size, 1);
      }
      renderer.updateContainer(tree(10), root, null, null);
      await Promise.resolve();
      scheduler.unstable_flushNumberOfYields(3);
      const before = scheduler.unstable_clearLog();
      assert.deepEqual(errors, []);
      assert.equal(before.length, phase === 'idle' ? 10 : 3);
      if (phase !== 'idle') assert.deepEqual(effects, []);
      g.__nnScrolls = phase === 'continue' || phase === 'expire';
      if (phase === 'expire') scheduler.unstable_advanceTime(6000);
      if (phase !== 'unchanged') {
        price = 1;
        for (const fn of subscribers) fn();
        await Promise.resolve();
      }
      scheduler.unstable_flushAllWithoutAsserting();
      renderer.flushSyncWork();
      assert.deepEqual(errors, []);
      assert.deepEqual(effects.slice(0, 10), Array(10).fill(phase === 'idle' ? 0 : price));
      if (phase === 'unchanged') assert.equal(scheduler.unstable_clearLog().length, 7, 'no extra pass for a stable store');
    });
  }
}
