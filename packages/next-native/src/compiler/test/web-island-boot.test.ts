// runtime-script-ui: a web island's page runs the document's boot scripts (the inline head / body scripts and next/script's
// beforeInteractive ones native ran: islands.js bootScripts, the props' `$nnBoot`) once, in order, before its first render
// (src/runtime/webview/boot.js): real <script> elements in <head>, a src waited for, one that fails stopping the rest.
// Edge: DataDome's tags.js hooks fetch in the realm that calls it; its login form is a web island, whose 403 challenge
// never reached the SDK (it ran natively only), so the user saw "Something went wrong" instead of the challenge.
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderAfterBoot, runBootScripts } from '../../runtime/webview/boot.js';

type Script = { attrs: Record<string, string>; text: string; async: boolean; onload?: () => void; onerror?: () => void; setAttribute(n: string, v: string): void };
function page() {
  const ran: string[] = [], inserted: Script[] = [];
  (globalThis as any).document = {
    createElement: (tag: string) => {
      assert.equal(tag, 'script');
      return { attrs: {}, text: '', async: true, setAttribute(n: string, v: string) { this.attrs[n] = v; } } as Script;
    },
    head: { appendChild(s: Script) { inserted.push(s); if (!s.attrs.src) ran.push('inline:' + s.text); } },
  };
  return { ran, inserted };
}

test('a synchronous boot requests one initial render, including with no scripts', () => {
  for (const scripts of [undefined, [], [{ text: 'inline()' }]]) {
    const { inserted } = page();
    const renders: string[] = [];
    const mount = renderAfterBoot((json: string) => renders.push(json), assert.fail, assert.fail);
    const first = JSON.stringify({ value: 1, $nnRoute: {}, $nnBoot: scripts });
    const update = JSON.stringify({ value: 2, $nnRoute: {} });
    mount(first);
    assert.deepEqual(renders, [first]);
    mount(update);
    mount(); // provider retry
    assert.deepEqual(renders, [first, update, update]);
    assert.equal(inserted.length, scripts?.length ?? 0);
  }
});

test('updates while a script loads replace pending props without starting the script twice', () => {
  const { inserted } = page();
  const renders: string[] = [];
  const mount = renderAfterBoot((json: string) => renders.push(json), assert.fail, assert.fail);
  const props = (value: number) => JSON.stringify({ value, $nnRoute: {}, $nnBoot: [{ attrs: { src: '/required.js' } }] });
  mount(props(1));
  mount(props(2));
  assert.deepEqual(renders, []);
  assert.equal(inserted.length, 1);
  inserted[0].onload!();
  assert.deepEqual(renders, [props(2)]);
});

test('boot scripts: inline ones run as inserted, a src is waited for, in order; then done', () => {
  const { ran, inserted } = page();
  let done = 0;
  runBootScripts([
    { attrs: { id: 'cfg', 'data-nscript': 'beforeInteractive' }, text: 'window.ddjskey="K"' },
    { attrs: { id: 'tags', src: 'https://js.example/tags.js', crossorigin: 'anonymous', 'data-nscript': 'beforeInteractive' }, text: '' },
    { attrs: { id: 'after' }, text: 'x()' },
  ], () => done++, () => {});
  assert.deepEqual(ran, ['inline:window.ddjskey="K"'], 'the src loads; nothing after it yet');
  assert.equal(done, 0, 'the island waits');
  const src = inserted[1];
  assert.deepEqual(src.attrs, { id: 'tags', src: 'https://js.example/tags.js', crossorigin: 'anonymous', 'data-nscript': 'beforeInteractive' });
  assert.equal(src.async, false);
  src.onload!();
  assert.deepEqual(ran, ['inline:window.ddjskey="K"', 'inline:x()']);
  assert.equal(done, 1);
});

test('boot scripts: a src that fails to load stops the rest; the island renders', () => {
  const { ran, inserted } = page();
  let done = 0;
  const logged: unknown[] = [];
  runBootScripts([{ attrs: { src: '/missing.js' }, text: '' }, { attrs: {}, text: 'never()' }], () => done++, (...a: unknown[]) => logged.push(a));
  inserted[0].onerror!();
  assert.deepEqual(ran, []);
  assert.equal(done, 1);
  assert.match(String((logged[0] as unknown[])[1]), /\/missing\.js did not load/);
});

test('boot scripts: none, or no list: done at once', () => {
  page();
  let done = 0;
  runBootScripts([], () => done++, () => {});
  assert.equal(done, 1);
});

test('one wait signal covers consecutive sources without starting the form early in production', (t) => {
  const previous = process.env.NODE_ENV;
  t.after(() => { if (previous === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous; });
  process.env.NODE_ENV = 'production';
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { ran, inserted } = page();
  const events: string[] = [];
  runBootScripts([{ attrs: { src: '/first.js' } }, { attrs: { src: '/second.js' } }, { text: 'ready()' }],
    () => events.push('mount'), () => events.push('warning'), () => events.push('wait'));
  t.mock.timers.tick(1000);
  inserted[0].onload!();
  assert.deepEqual(events, []);
  t.mock.timers.tick(500);
  assert.deepEqual(events, ['wait']);
  t.mock.timers.tick(40000);
  assert.deepEqual(events, ['wait']);
  assert.deepEqual(ran, []);
  inserted[1].onload!();
  assert.deepEqual(ran, ['inline:ready()']);
  assert.deepEqual(events, ['wait', 'mount']);
});

test('inline, fast and failed loads never leave a pending wait notification', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { inserted } = page();
  const events: string[] = [];
  const done = () => events.push('mount');
  const wait = () => events.push('wait');
  runBootScripts([{ text: 'inline()' }], done, () => {}, wait);
  runBootScripts([{ attrs: { src: '/fast.js' } }], done, () => {}, wait);
  inserted[1].onload!();
  runBootScripts([{ attrs: { src: '/fail.js' } }], done, () => {}, wait);
  inserted[2].onerror!();
  t.mock.timers.tick(5000);
  assert.deepEqual(events, ['mount', 'mount', 'mount']);
});

test('a late script error settles the wait once and still skips dependent scripts', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { ran, inserted } = page();
  const events: string[] = [];
  runBootScripts([{ attrs: { src: '/slow.js' } }, { text: 'requiresSlowScript()' }],
    () => events.push('mount'), () => events.push('error'), () => events.push('wait'));
  t.mock.timers.tick(1600);
  inserted[0].onerror!();
  t.mock.timers.tick(5000);
  assert.deepEqual(events, ['wait', 'error', 'mount']);
  assert.deepEqual(ran, []);
});

test('a slow external script reports the blocked web island once without advancing the sequence', (t) => {
  const previous = process.env.NODE_ENV;
  t.after(() => { if (previous === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous; });
  process.env.NODE_ENV = 'development';
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { ran, inserted } = page();
  const warnings: string[] = [];
  let done = 0;
  runBootScripts([
    { attrs: { src: '/first.js' } },
    { attrs: { src: 'https://cdn.example/start.js?private=123#fragment' } },
    { attrs: {}, text: 'ready()' },
  ], () => done++, (_level: number, message: string) => warnings.push(message));
  t.mock.timers.tick(1500);
  inserted[0].onload!();
  t.mock.timers.tick(1500);
  assert.deepEqual(warnings, [], 'the completed script has no pending warning');
  t.mock.timers.tick(40000);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /waiting.*cdn\.example\/start\.js/);
  assert.doesNotMatch(warnings[0], /private|123|fragment/);
  assert.equal(done, 0);
  assert.deepEqual(ran, []);
  inserted[1].onload!();
  assert.deepEqual(ran, ['inline:ready()']);
  assert.equal(done, 1);
});

test('a failed script cancels the wait notice and keeps credentials and query parameters out of logs', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { inserted } = page();
  const warnings: string[] = [];
  const src = new URL('https://cdn.example/bundle.js?access=private');
  src.username = 'sample-user';
  src.password = 'sample-password';
  runBootScripts([{ attrs: { src: src.href } }],
    () => {}, (_level: number, message: string) => warnings.push(message));
  inserted[0].onerror!();
  t.mock.timers.tick(10000);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /cdn\.example\/bundle\.js did not load/);
  assert.doesNotMatch(warnings[0], /sample-user|sample-password|private|access/);
});
