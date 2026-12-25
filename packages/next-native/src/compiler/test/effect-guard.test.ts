// Run in this test file's isolated Node process. The guard installs a global promise hook.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { domGap } from '../../runtime/dom-errors.js';
import { guardEffect } from '../../runtime/effect-guard.js';
import { AbortController, Event, EventTarget } from '../../runtime/web/events.js';
import { MutationObserver, attributeChanged } from '../../runtime/web/mutation-observer.js';

// Use the same listener records as the islands runtime, including window's own method copies.
const { addEventListener: add, removeEventListener: remove } = EventTarget.prototype;
const reported: unknown[] = [];
Object.assign(globalThis, { EventTarget, addEventListener: add, removeEventListener: remove, reportError: (e: unknown) => reported.push(e) });

const g = globalThis as typeof globalThis & { __nnGuardedThrow(e: unknown): boolean };
const invoke = (fn: () => unknown) => fn();
const use = guardEffect(invoke, 'analytics.tsx', 'document.createElement');
const mount = (fn: () => unknown) => use(fn, []);

test('a shared mutation delivery keeps the observer’s owner, including a registration before the first guard', async () => {
  const target = {};
  const failures: Promise<unknown>[] = [];
  const subscribe = () => {
    const observer = new MutationObserver(function (this: unknown, _records: unknown, self: unknown) {
      assert.equal(this, self);
      failures.push(Promise.resolve().then(() => { throw domGap('unsupported element'); }).catch((e: unknown) => e));
    });
    observer.observe(target, { attributes: true });
    return () => observer.disconnect();
  };
  const outside = subscribe();
  const inside = mount(subscribe);
  try {
    mount(() => { attributeChanged(target, 'data-value', null, '1'); });
    await Promise.resolve();
    assert.equal(failures.length, 2);
    assert.deepEqual((await Promise.all(failures)).map(e => g.__nnGuardedThrow(e)), [false, true]);
  } finally { outside(); inside(); }
});

test('a provider preserves the original application exception during setup and cleanup', () => {
  for (const error of [new Error('wrong price'), new TypeError('document is not available'),
    Object.assign(new Error('redirect'), { digest: 'NEXT_REDIRECT;replace;/;307;' }), 'bad state', null]) {
    const fail = () => { throw error; };
    assert.throws(() => mount(fail), (e) => e === error);
    const cleanup = mount(() => fail);
    assert.throws(() => cleanup(), (e) => e === error);
  }
});

test('only an unsupported DOM operation under a guard can suppress a rejection', async () => {
  let job!: Promise<never>;
  const reject = (fn: () => never) => {
    mount(() => { job = Promise.resolve().then(fn); });
    return job.catch((e: unknown) => e);
  };
  const error = await reject(() => { throw new Error('wrong price'); });
  assert.equal(g.__nnGuardedThrow(error), false);
  assert.equal(g.__nnGuardedThrow({ get stack() { throw new Error('do not inspect stacks'); } }), false);
  assert.equal(g.__nnGuardedThrow({ stack: '__nnGuarded' }), false);
  assert.equal(g.__nnGuardedThrow(domGap('outside a provider')), false);
  const gap = await reject(() => { throw domGap('unsupported element'); });
  assert.equal(g.__nnGuardedThrow(gap), true);
});

test('a provider dispatching an event cannot claim another listener’s promise rejection', async () => {
  const target = new EventTarget();
  let job!: Promise<unknown>;
  target.addEventListener('change', () => {
    job = Promise.resolve().then(() => { throw domGap('unsupported element'); }).catch((e: unknown) => e);
  });
  mount(() => { target.dispatchEvent(new Event('change')); });
  const error = await job;
  assert.ok(error instanceof ReferenceError);
  assert.equal(g.__nnGuardedThrow(error), false);
});

test('a delayed rejection keeps the file that reached the DOM, even after another provider ran', () => {
  let gap: unknown;
  const first = guardEffect(invoke, 'first.tsx', 'document.createElement');
  const second = guardEffect(invoke, 'second.tsx', 'document.createRange');
  first(() => { gap = domGap('unsupported element'); }, []);
  second(() => {}, []);
  const messages: string[] = [];
  const original = console.warn;
  try {
    console.warn = (s: string) => messages.push(s);
    assert.equal(g.__nnGuardedThrow(gap), true);
    assert.equal(g.__nnGuardedThrow(gap), true);
  } finally { console.warn = original; }
  if (process.env.NODE_ENV === 'production') assert.deepEqual(messages, []);
  else {
    assert.equal(messages.length, 1);
    assert.match(messages[0], /first\.tsx/);
  }
});

test('a known DOM gap can stop an effect and its cleanup', () => {
  const fail = () => { throw domGap('unsupported element'); };
  assert.equal(mount(fail), undefined);
  const cleanup = mount(() => fail);
  assert.equal(cleanup(), undefined);
});

test('a provider guards its registration only, even when another target or a later listener uses the same function', () => {
  const first = new EventTarget();
  const second = new EventTarget();
  const gap = domGap('unsupported element');
  const fail = () => { throw gap; };
  reported.length = 0;
  const cleanup = mount(() => {
    first.addEventListener('consent', fail);
    return () => first.removeEventListener('consent', fail);
  });
  first.addEventListener('consent', fail);
  first.dispatchEvent(new Event('consent'));
  assert.deepEqual(reported, []);
  second.addEventListener('consent', fail);
  second.dispatchEvent(new Event('consent'));
  cleanup();
  first.addEventListener('consent', fail);
  first.dispatchEvent(new Event('consent'));
  assert.deepEqual(reported, [gap, gap]);
  assert.equal(EventTarget.prototype.addEventListener, add);
  assert.equal(EventTarget.prototype.removeEventListener, remove);
});

test('a duplicate guarded add preserves listener order, once and the original abort signal', () => {
  const target = new EventTarget();
  const calls: string[] = [];
  const first = () => calls.push('first');
  const second = () => calls.push('second');
  const third = () => calls.push('third');
  const c = new AbortController();
  const aborted = new AbortController();
  aborted.abort();
  target.addEventListener('consent', first, { signal: c.signal });
  target.addEventListener('consent', second, { once: true });
  target.addEventListener('consent', third);
  mount(() => {
    target.addEventListener('consent', second);
    target.addEventListener('consent', first);
    target.addEventListener('consent', third, { signal: aborted.signal });
  });
  target.dispatchEvent(new Event('consent'));
  c.abort();
  target.dispatchEvent(new Event('consent'));
  assert.deepEqual(calls, ['first', 'second', 'third', 'third']);
});

test('a provider listener can use a cached promise method and still reports application errors', async () => {
  const target = new EventTarget();
  const error = new Error('application');
  let job!: Promise<unknown>;
  reported.length = 0;
  mount(() => {
    const then = Promise.prototype.then;
    target.addEventListener('consent', () => {
      job = then.call(Promise.resolve(), () => { throw domGap('unsupported element'); });
      throw error;
    }, { once: true });
  });
  target.dispatchEvent(new Event('consent'));
  target.dispatchEvent(new Event('consent'));
  assert.deepEqual(reported, [error]);
  assert.equal(g.__nnGuardedThrow(await job.catch((e) => e)), true);
});

test('the installed then remains a two-argument method with Promise receiver checks', () => {
  mount(() => {});
  const then = Promise.prototype.then;
  assert.equal(then.name, 'then');
  assert.equal(then.length, 2);
  assert.throws(() => Reflect.construct(Object, [], then), TypeError);
  assert.throws(() => Reflect.apply(then, {}, []), TypeError);
});

test('guarded promise reactions preserve the receiver, subclass, return value and original exception', async () => {
  class Result<T> extends Promise<T> {}
  const error = new TypeError('document is not available');
  let job!: Promise<number>;
  mount(() => {
    job = Result.resolve(3).then(function (this: unknown, n) {
      assert.equal(this, undefined);
      return n + 4;
    }).then(n => {
      assert.equal(n, 7);
      throw error;
    }).catch(e => {
      assert.equal(e, error);
      return 11;
    });
  });
  assert.ok(job instanceof Result);
  assert.equal(await job, 11);
  assert.equal(g.__nnGuardedThrow(error), false);
});

test('a provider promise ignores an own apply property on the handler', async () => {
  const handler = Object.defineProperty((value: number) => value + 1, 'apply', {
    get() { throw new Error('unexpected apply lookup'); },
  });
  let job!: Promise<number>;
  mount(() => { job = Promise.resolve(1).then(handler); });
  assert.equal(await job, 2);
});
