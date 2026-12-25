// glimm-island-profile: next/link inside a web island (runtime/webview/next-link.js) never prefetched its route, so a
// tap on it always waited for the server (iOS NNNavTimings "prefetched: none", Android NNNav "source: server") where
// the same link in a native island was prefetched when it came into view. Like Next's Link in production it now
// prefetches once it enters the page's viewport, through the native router's prefetch (`kind: "full"` for
// `prefetch={true}`), and never for `prefetch={false}` or another origin.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../../runtime/webview/next-link.js', import.meta.url), 'utf8');

type Observer = { cb: (entries: { isIntersecting: boolean }[]) => void; observed: unknown[]; disconnected: boolean };

// the island page's location (next-link.js's local() compares its scheme and host: the origin is opaque, "null")
const at = new URL('nn-web://app/__nn/web/index.html');
const page = { href: at.href, origin: at.origin, protocol: at.protocol, host: at.host };

/** next-link.js with a stub createElement, a recording router and IntersectionObserver (the page's global). */
function load() {
  const calls: unknown[][] = [];
  const observers: Observer[] = [];
  const react = { createElement: (tag: string, props: Record<string, unknown>) => ({ tag, props }) };
  const router = { prefetch: (...a: unknown[]) => calls.push(['prefetch', ...a]), push: (...a: unknown[]) => calls.push(['push', ...a]) };
  class IntersectionObserver {
    o: Observer;
    constructor(cb: Observer['cb']) { this.o = { cb, observed: [], disconnected: false }; observers.push(this.o); }
    observe(el: unknown) { this.o.observed.push(el); }
    disconnect() { this.o.disconnected = true; }
  }
  const body = source
    .replace(/^import .*$/gm, '')
    .replace('export function useLinkStatus', 'function useLinkStatus')
    .replace('export default function Link', 'return function Link');
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = IntersectionObserver;
  const Link = new Function('createElement', 'useRouter', 'location', body)(react.createElement, () => router, page) as
    (p: Record<string, unknown>) => { props: Record<string, unknown> };
  /** renders and attaches the `a` (React calls its ref at commit); returns the ref's cleanup (the `a` going away) */
  const render = (props: Record<string, unknown>) => (Link(props).props.ref as (n: unknown) => () => void)({ tag: 'a' });
  return { calls, observers, render };
}

test('web island next/link: prefetches its route when it enters the viewport, as Next\'s Link does', () => {
  const t = load();
  t.render({ href: '/studio/two', children: 'Two' });
  assert.equal(t.calls.length, 0, 'nothing before the link is seen');
  assert.equal(t.observers.length, 1);
  t.observers[0].cb([{ isIntersecting: false }]);
  assert.equal(t.calls.length, 0);
  t.observers[0].cb([{ isIntersecting: true }]);
  // (`$nnLink`: a link's prefetch, off when the app turns links off: next-native.config.json `prefetch.links`, tab-prepare-switch)
  assert.deepEqual(t.calls, [['prefetch', '/studio/two', { kind: 'auto', $nnLink: true }]], 'the App Shell (auto) prefetch, once');
  assert.ok(t.observers[0].disconnected);

  const full = load();
  full.render({ href: { pathname: '/blog', query: { p: '2' } }, prefetch: true });
  full.observers[0].cb([{ isIntersecting: true }]);
  assert.deepEqual(full.calls, [['prefetch', '/blog?p=2', { kind: 'full', $nnLink: true }]]);
});

test('web island next/link: no prefetch for prefetch={false} or another origin; the ref still reaches the app', () => {
  const off = load();
  off.render({ href: '/studio/two', prefetch: false });
  const away = load();
  away.render({ href: 'https://example.com/x' });
  assert.equal(off.observers.length + away.observers.length, 0);
  assert.deepEqual([...off.calls, ...away.calls], []);

  const mine = { current: null as unknown };
  const t = load();
  const gone = t.render({ href: '/a', ref: mine });
  assert.deepEqual(mine.current, { tag: 'a' }, 'an object ref passed to Link gets the a element');
  gone();
  assert.equal(mine.current, null, 'and loses it when the a goes');
  assert.ok(t.observers[0].disconnected, 'the observer stops with the a');
  const got: unknown[] = [];
  load().render({ href: '/a', ref: (n: unknown) => { got.push(n); } })();
  assert.deepEqual(got, [{ tag: 'a' }, null], 'a callback ref: the a, then null');
});
