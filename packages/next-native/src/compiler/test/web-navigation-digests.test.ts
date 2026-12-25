// The web islands' next/navigation (src/runtime/webview/next-navigation.js): redirect(), permanentRedirect(),
// notFound(), forbidden() and unauthorized() throw what Next's own helpers recognize (`digest`), which native reads
// (NNWebIslandView.reportError: a redirect shows nothing, the router followed it; an HTTP fallback its not-found.tsx /
// default page, never global-error.js) and props.js's Guard passes on to the island's root. MAIN before
// island-error-boundary threw a message only (no digest): native showed global-error.js for notFound().
// Run: node --experimental-strip-types --no-warnings src/compiler/test/web-navigation-digests.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import * as nav from '../../runtime/webview/next-navigation.js';

const require = createRequire(import.meta.url);
const redirectError = require('next/dist/client/components/redirect-error.js');
const redirectHelpers = require('next/dist/client/components/redirect.js');
const fallback = require('next/dist/client/components/http-access-fallback/http-access-fallback.js');

const thrown = (f: () => void) => { try { f(); } catch (e) { return e as Error & { digest?: string }; } assert.fail('did not throw'); };

test('web next/navigation: redirect() and notFound()… throw Next\'s digests', () => {
  const calls: unknown[][] = [];
  nav.setRoute(null, async (...args: unknown[]) => { calls.push(args); });
  for (const [f, url, type, status] of [[nav.redirect, '/a?b=1', 'replace', 307], [nav.redirect, '/p', 'push', 307], [nav.permanentRedirect, '/c', 'replace', 308]] as const) {
    const e = thrown(() => f(url, type as never));
    assert.ok(redirectError.isRedirectError(e), `${f.name}: Next's isRedirectError (digest ${e.digest})`);
    assert.equal(redirectHelpers.getURLFromRedirectError(e), url);
    assert.equal(redirectHelpers.getRedirectTypeFromError(e), type);
    assert.equal(redirectHelpers.getRedirectStatusCodeFromError(e), status);
    assert.ok(e.digest!.startsWith('NEXT_') && !e.digest!.startsWith('NEXT_HTTP_ERROR_FALLBACK;'), 'native: a redirect shows nothing');
    assert.throws(() => nav.unstable_rethrow(e));
  }
  assert.deepEqual(calls, [['replace', '/a?b=1'], ['push', '/p'], ['replace', '/c']], 'the native router followed each');
  for (const [f, status] of [[nav.notFound, 404], [nav.forbidden, 403], [nav.unauthorized, 401]] as const) {
    const e = thrown(f);
    assert.ok(fallback.isHTTPAccessFallbackError(e), `${f.name}: Next's isHTTPAccessFallbackError (digest ${e.digest})`);
    assert.equal(fallback.getAccessFallbackHTTPStatus(e), status);
    assert.equal(e.digest, `NEXT_HTTP_ERROR_FALLBACK;${status}`, 'native: NNScreenController.httpStatus / NNScreen.httpStatus');
    assert.throws(() => nav.unstable_rethrow(e));
  }
});

// Vela EAP's landing (vela-eap-revamp-ios): an href built from the island page's `location` means the screen's route,
// as `location` is the screen's URL in Chrome; before, native opened `/__nn/web/index.html?lang=en` (the app's middleware
// sent it to `/`, the island mounted again: a reload loop)
test('web next/navigation: an href naming the islands page (built from location) goes to the screen\'s route', () => {
  const calls: unknown[][] = [];
  const g = globalThis as { location?: unknown };
  const saved = g.location;
  g.location = new URL('nn-web://app/__nn/web/index.html');
  try {
    nav.setRoute({ pathname: '/', search: '', params: {}, segments: [] }, async (...args: unknown[]) => { calls.push(args); });
    const u = new URL((g.location as URL).href);
    u.searchParams.set('lang', 'en');
    nav.useRouter().replace(u.pathname + u.search, { scroll: false });
    nav.useRouter().push(u.href);
    nav.useRouter().push('/__nn/web/index.html#top');
    nav.setRoute({ pathname: '/library', search: '?a=1', params: {}, segments: [] });
    nav.useRouter().replace('/__nn/web/index.html?lang=pt');
    nav.useRouter().push('/about?x=/__nn/web/index.html'); // only the page's own path is the screen's
    nav.useRouter().push('https://example.com/__nn/web/index.html'); // another site's
    assert.deepEqual(calls, [
      ['replace', '/?lang=en', { scroll: false }], ['push', '/?lang=en', undefined], ['push', '/#top', undefined],
      ['replace', '/library?lang=pt', undefined], ['push', '/about?x=/__nn/web/index.html', undefined],
      ['push', 'https://example.com/__nn/web/index.html', undefined],
    ]);
  } finally {
    g.location = saved;
  }
});

// refresh-after-replace #2: the islands page's `location` reads the screen's URL (Chrome: the island is part of the screen's
// page): setRoute replaces the page's history entry with the screen's path and query (its fragment kept), before the
// island renders; an absolute href built from it (the page's origin) goes to that route. MAIN: `location.pathname` stayed
// `/__nn/web/index.html`, `location.search` empty.
test('web next/navigation: the islands page\'s location is the screen\'s URL', () => {
  const calls: unknown[][] = [];
  const g = globalThis as { location?: unknown; history?: unknown };
  const saved = [g.location, g.history];
  let loc = new URL('nn-web://app/__nn/web/index.html#keep');
  const states: unknown[] = [];
  Object.defineProperty(g, 'location', { configurable: true, get: () => loc });
  g.history = { state: { s: 1 }, replaceState(state: unknown, _: string, url: string) { states.push(state); loc = new URL(url, loc.href); } };
  try {
    nav.setRoute({ pathname: '/', search: '', params: {}, segments: [] }, async (...args: unknown[]) => { calls.push(args); });
    assert.equal(loc.href, 'nn-web://app/#keep', 'the screen\'s path, the page\'s fragment kept (also for a route equal to the last one)');
    nav.setRoute({ pathname: '/library', search: '?lang=en', params: {}, segments: [] });
    assert.deepEqual([loc.pathname, loc.search], ['/library', '?lang=en']);
    assert.deepEqual(states, [{ s: 1 }, { s: 1 }], 'history.state kept');
    nav.setRoute({ pathname: '/library', search: '?lang=en', params: {}, segments: [] });
    assert.equal(states.length, 2, 'the same URL: no replaceState');
    const u = new URL(loc.href);
    u.searchParams.set('lang', 'pt');
    nav.useRouter().replace(u.pathname + u.search, { scroll: false }); // Vela EAP's landing, Chrome's result
    nav.useRouter().push(u.href); // the page's origin: the app's URL there
    nav.useRouter().push('?x=1'); // relative: native resolves it against the screen's URL
    assert.deepEqual(calls, [['replace', '/library?lang=pt', { scroll: false }], ['push', '/library?lang=pt#keep', undefined], ['push', '?x=1', undefined]]);
  } finally {
    Object.defineProperty(g, 'location', { configurable: true, writable: true, value: saved[0] });
    g.history = saved[1];
  }
});

// refresh-after-replace fix (skeptic): dev's CSS hot update (island.js `css()`) fetched the relative "islands.css",
// which after setRoute's replaceState resolves against the screen's path (nn-web://app/library?lang=en →
// nn-web://app/islands.css): both platforms send that to the app's server, next dev answers 404 HTML and css() put
// that text in place of the page's stylesheet (the islands lost their styles). Now it fetches the islands page's own
// file and keeps the old stylesheet on a non-ok answer.
test('web island css(): the islands page\'s islands.css whatever the page\'s location, never a non-ok answer', async () => {
  const src = fs.readFileSync(new URL('../../runtime/webview/island.js', import.meta.url), 'utf8');
  const start = src.indexOf('    css() {');
  const body = src.slice(start, src.indexOf('\n    },', start) + 7);
  assert.ok(start > 0, 'island.js css() not found');
  const page = new URL('nn-web://app/library?lang=en'); // the islands page after showScreenURL
  const head: { node: string }[] = [{ node: 'link islands.css' }];
  const document = {
    createElement: () => ({ dataset: {} as Record<string, string>, textContent: '' }),
    querySelector: () => (head.length ? { replaceWith: (s: { textContent: string }) => { head[0] = { node: 'style ' + s.textContent }; } } : null),
    head: { append: (s: { textContent: string }) => head.push({ node: 'style ' + s.textContent }) },
  };
  const run = async (answer: (url: string) => { ok: boolean; status: number; text: string }) => {
    const urls: string[] = [];
    const logs: unknown[] = [];
    const fetch = async (u: string) => { const url = new URL(u, page).href; urls.push(url); const a = answer(url); return { ok: a.ok, status: a.status, text: async () => a.text }; };
    const api = new Function('fetch', 'document', 'log', `return {${body}};`)(fetch, document, (...a: unknown[]) => logs.push(a));
    api.css();
    await new Promise((r) => setTimeout(r, 10));
    return { urls, logs };
  };
  const server = (url: string) => url === 'nn-web://app/__nn/web/islands.css'
    ? { ok: true, status: 200, text: '.new{color:red}' } : { ok: false, status: 404, text: '<!DOCTYPE html><html>404</html>' };
  const a = await run(server);
  assert.deepEqual(a.urls, ['nn-web://app/__nn/web/islands.css'], 'the islands page\'s own file');
  assert.deepEqual(head, [{ node: 'style .new{color:red}' }]);
  const b = await run(() => ({ ok: false, status: 404, text: '<!DOCTYPE html><html>404</html>' }));
  assert.deepEqual(head, [{ node: 'style .new{color:red}' }], 'a non-ok answer leaves the stylesheet as it was');
  assert.equal(b.logs.length, 1, 'and is logged');
});
