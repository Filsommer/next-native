import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildError, pageLinks, pageRegex, startPrewarm, type RouteTable } from '../dev/prewarm.ts';
import { parseDevArgs } from '../dev/session.ts';

const routing = (pages: string[]): RouteTable => ({ pages: pages.map((page) => ({ page })) });

/** A fake next dev: `pages` path → [status, html]; records the requests in order and the most in flight at once. */
function server(pages: Record<string, [number, string]>, delay = 5) {
  const seen: string[] = [];
  let inFlight = 0, most = 0;
  const gates: (() => void)[] = [];
  let gated = false;
  const fakeFetch = (async (url: string): Promise<Response> => {
    const path = new URL(url).pathname;
    seen.push(path);
    inFlight++; most = Math.max(most, inFlight);
    if (gated) await new Promise<void>((r) => gates.push(r));
    await new Promise((r) => setTimeout(r, delay));
    inFlight--;
    const [status, html] = pages[path] ?? [404, '<h1>404</h1>'];
    return new Response(status >= 300 && status < 400 ? null : html, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...(status >= 300 && status < 400 ? { location: '/login' } : {}) } });
  }) as typeof fetch;
  return { fetch: fakeFetch, seen, most: () => most, gate: (on: boolean) => { gated = on; if (!on) gates.splice(0).forEach((g) => g()); } };
}

/** next dev's 500 page for a build error (its pages `_error` page, as next 16.4 dev sends it, trimmed). */
const buildErrorPage = (file: string) => '<!DOCTYPE html><html><head></head><body><div id="__next"></div><script id="__NEXT_DATA__" type="application/json">' +
  JSON.stringify({ props: { pageProps: { statusCode: 500 } }, page: '/_error', query: {}, buildId: 'development',
    err: { name: 'Error', source: 'server', message: `./${file}:1:1\nError: Module not found: Can't resolve './draft-widget'\n> 1 | import { Draft } from './draft-widget';\n` } })
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e') + '</script></body></html>';

test('pageRegex: static, dynamic, catch-all and optional catch-all routes', () => {
  assert.ok(pageRegex('/').test('/'));
  assert.ok(!pageRegex('/').test('/a'));
  assert.ok(pageRegex('/blog/[slug]').test('/blog/hello'));
  assert.ok(!pageRegex('/blog/[slug]').test('/blog/hello/more'));
  assert.ok(pageRegex('/docs/[...path]').test('/docs/a/b'));
  assert.ok(!pageRegex('/docs/[...path]').test('/docs'));
  assert.ok(pageRegex('/shop/[[...rest]]').test('/shop'));
  assert.ok(pageRegex('/shop/[[...rest]]').test('/shop/x/y'));
  assert.ok(pageRegex('/[[...all]]').test('/'));
  assert.ok(pageRegex('/a.b').test('/a.b') && !pageRegex('/a.b').test('/axb'));
});

test('pageLinks: same-origin hrefs in document order, below basePath, without query, hash or a trailing slash', () => {
  const html = `<a href="/a?x=1">A</a><a class="x" href='/b/#top'>B</a><a href="https://example.com/c">C</a>
    <a href="d">D</a><a href="/a">again</a><link href="/style.css"><a href="/docs/e">E</a>`;
  assert.deepEqual(pageLinks(html, 'http://localhost:3000/list/', ''), ['/a', '/b', '/list/d', '/docs/e']);
  assert.deepEqual(pageLinks(html, 'http://localhost:3000/docs', '/docs'), ['/e']);
});

test('order: the initial route, then the links of each warmed page; one URL per dynamic route; unlinked pages left', async () => {
  const s = server({
    '/': [200, '<a href="/holdings">H</a><a href="/about">About</a>'],
    '/holdings': [200, '<a href="/holdings/AAPL">AAPL</a><a href="/holdings/MSFT">MSFT</a><a href="/elsewhere">not a page</a>'],
    '/holdings/AAPL': [200, '<a href="/holdings/TSLA">TSLA</a>'],
  });
  const lines: string[] = [];
  const pw = startPrewarm({ origin: 'http://localhost:1', routing: routing(['/', '/about', '/holdings', '/holdings/[symbol]', '/privacy', '/notification/[id]']),
    basePath: '', first: '/', concurrency: 1, log: (l) => lines.push(l), fetch: s.fetch });
  const r = await pw.done;
  assert.deepEqual(s.seen, ['/', '/holdings', '/holdings/AAPL', '/about']); // (`/privacy`: no page links to it)
  assert.equal(r.warmed, 4);
  assert.match(lines[0], /^prewarmed 4 routes in \d+ s$/);
});

test('racketshop-trial: URLs a locale rewrite serves below [locale] (as-needed prefix) match its pages; one per pattern', async () => {
  const s = server({
    '/': [200, '<a href="/schlaeger">S</a><a href="/product/a">A</a><a href="/product/b">B</a><a href="/en">EN</a><a href="/en/schlaeger">S</a>'],
    '/schlaeger': [200, '<a href="/faq">FAQ</a>'],
  });
  const lines: string[] = [];
  const pw = startPrewarm({ origin: 'http://localhost:1', routing: routing(['/[locale]', '/[locale]/schlaeger', '/[locale]/product/[handle]', '/[locale]/faq', '/api/x']),
    basePath: '', first: '/', concurrency: 1, log: (l) => lines.push(l), fetch: s.fetch });
  const r = await pw.done;
  assert.deepEqual(s.seen, ['/', '/schlaeger', '/faq', '/product/a']); // (`/en`, `/en/schlaeger`: their patterns are warmed)
  assert.equal(r.warmed, 4);
});

test('a redirect (an auth wall) or an error is tried once and counted; basePath prefixes every request', async () => {
  const s = server({ '/docs': [200, '<a href="/docs/account">Account</a><a href="/docs/broken">B</a>'], '/docs/account': [307, ''],
    '/docs/broken': [500, '<html><body>boom</body></html>'] }); // (a page's own render error: the others still warm)
  const lines: string[] = [];
  const pw = startPrewarm({ origin: 'http://localhost:1', routing: routing(['/', '/account', '/broken']), basePath: '/docs', first: '/',
    log: (l) => lines.push(l), fetch: s.fetch });
  const r = await pw.done;
  assert.deepEqual([...s.seen].sort(), ['/docs', '/docs/account', '/docs/broken']);
  assert.deepEqual([r.warmed, r.redirected, r.failed], [1, 1, 1]);
  assert.match(lines[0], /^prewarmed 1 route in \d+ s \(1 redirected, 1 failed\)$/);
});

test('at most two requests at a time; none starts while a device waits on next dev; its page\'s links go first after', async () => {
  const pages = ['/', '/a', '/b', '/c', '/d', '/e', '/f'];
  const s = server({ '/': [200, pages.map((p) => `<a href="${p}">${p}</a>`).join('')] }, 20);
  const pw = startPrewarm({ origin: 'http://localhost:1', routing: routing(pages), basePath: '', first: '/', log: () => {}, fetch: s.fetch });
  await new Promise((r) => setTimeout(r, 30));
  pw.deviceFetch('sim', '/c', true);
  const before = s.seen.length;
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(s.seen.length <= before + 2, `requests started during the wait: ${s.seen.slice(before)}`); // (the ones in flight end)
  const held = s.seen.length;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(s.seen.length, held, 'nothing new while held');
  pw.deviceFetch('sim', '/c', false);
  await pw.done;
  assert.deepEqual([...s.seen].sort(), pages);
  assert.ok(s.most() <= 2, `most in flight: ${s.most()}`);
});

test('a device\'s wait that never ends holds the prewarmer only for holdMs; stop() ends it', async () => {
  const s = server({}, 1);
  const pw = startPrewarm({ origin: 'http://localhost:1', routing: routing(['/', '/a', '/b']), basePath: '', first: '/', holdMs: 50, log: () => {}, fetch: s.fetch });
  pw.deviceFetch('phone', '/x', true);
  pw.link('/a');
  const r = await pw.done;
  assert.equal(r.warmed, 2);
  const t = server({}, 1);
  t.gate(true);
  const lines: string[] = [];
  const pw2 = startPrewarm({ origin: 'http://localhost:1', routing: routing(['/', '/a', '/b', '/c']), basePath: '', first: '/', log: (l) => lines.push(l), fetch: t.fetch });
  pw2.stop();
  t.gate(false);
  await pw2.done;
  assert.deepEqual(lines, [], 'no summary after stop');
});

test('quiet: next dev\'s request line of each prewarm request once, not the app\'s own', async () => {
  const s = server({ '/': [200, '<a href="/b">b</a>'] });
  const pw = startPrewarm({ origin: 'http://localhost:1', routing: routing(['/', '/b']), basePath: '', first: '/', log: () => {}, fetch: s.fetch });
  await pw.done;
  assert.equal(pw.quiet(' GET /b 200 in 120ms (next.js: 3ms, application-code: 100ms)'), true);
  assert.equal(pw.quiet(' GET /b 200 in 4ms'), false, 'the next request of /b is the app\'s');
  assert.equal(pw.quiet(' GET /c?_rsc=1 200 in 4ms'), false);
  assert.equal(pw.quiet('✓ Compiled /b in 1.2s'), false);
});

test('dev --no-prewarm', () => {
  assert.equal(parseDevArgs(['ios']).prewarm, true);
  assert.equal(parseDevArgs(['ios', '--no-prewarm']).prewarm, false);
  assert.equal(parseDevArgs(['ios', 'android', '--no-prewarm']).prewarm, false);
});

test('device links: the first screen\'s (before the start) go first; a later one is warmed after the first pass ended', async () => {
  const s = server({ '/': [200, '<a href="/a">a</a><a href="/b">b</a>'] }, 2);
  const pw = startPrewarm({ origin: 'http://localhost:1', routing: routing(['/', '/a', '/b', '/c', '/holdings/[symbol]', '/try/[id]']), basePath: '', first: '/',
    links: ['/holdings/AAPL?x=1', '/holdings/MSFT', '/nowhere'], concurrency: 1, log: () => {}, fetch: s.fetch });
  const r = await pw.done;
  assert.deepEqual(s.seen, ['/holdings/AAPL', '/', '/a', '/b']); // (`/c`: nothing links to it)
  assert.equal(r.warmed, 4);
  pw.link('/try/7');
  pw.link('/a'); // done already
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(s.seen.slice(4), ['/try/7']);
});

test('a page no screen links to is never compiled: a draft with a build error does not break the session', async () => {
  // next dev with a page that does not compile: once that page is requested, every page answers its build error
  let broken = false;
  const s = server({ '/': [200, '<a href="/about">About</a>'], '/about': [200, ''], '/chat': [200, ''] });
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === '/wip-draft') broken = true;
    if (broken) { s.seen.push(path); return new Response(buildErrorPage('app/wip-draft/page.tsx'), { status: 500, headers: { 'content-type': 'text/html' } }); }
    return s.fetch(url, init);
  }) as typeof fetch;
  const lines: string[] = [];
  const pw = startPrewarm({ origin: 'http://localhost:1', routing: routing(['/', '/about', '/chat', '/wip-draft']), basePath: '', first: '/',
    links: ['/chat'], log: (l) => lines.push(l), fetch: fakeFetch });
  const r = await pw.done;
  assert.ok(!s.seen.includes('/wip-draft'), `requested: ${s.seen}`);
  assert.equal(broken, false);
  assert.deepEqual(s.seen, ['/chat', '/', '/about']);
  assert.equal(r.failed, 0);
  assert.match(lines[0], /^prewarmed 3 routes in \d+ s$/);
});

test('a linked page with a build error stops the prewarmer: the page and the error in the terminal, no summary', async () => {
  const s = server({
    '/': [200, '<a href="/broken">B</a><a href="/a">A</a><a href="/b">B</a>'],
    '/broken': [500, buildErrorPage('app/broken/page.tsx')],
  });
  const lines: string[] = [], warns: string[] = [];
  const pw = startPrewarm({ origin: 'http://localhost:1', routing: routing(['/', '/a', '/b', '/broken']), basePath: '', first: '/', concurrency: 1,
    log: (l) => lines.push(l), warn: (l) => warns.push(l), fetch: s.fetch });
  const r = await pw.done;
  assert.deepEqual(s.seen, ['/', '/broken'], 'nothing after the build error (every page answers it now)');
  assert.equal(r.failed, 1);
  assert.deepEqual(lines, []);
  assert.equal(warns.length, 1);
  assert.match(warns[0], /^prewarm stopped: next dev answered \/broken with a build error \(app\/broken\/page\.tsx:1:1 Error: Module not found: Can't resolve '\.\/draft-widget'\)/);
  assert.match(warns[0], /--no-prewarm/);
  pw.link('/a'); // a screen's link later: still stopped
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(s.seen, ['/', '/broken']);
});

test('buildError: next dev\'s build error page only, not a page\'s own 500', () => {
  assert.equal(buildError(buildErrorPage('app/x/page.tsx')), "app/x/page.tsx:1:1 Error: Module not found: Can't resolve './draft-widget'");
  assert.equal(buildError('<html><body>Internal Server Error</body></html>'), null);
  const pages404 = '<script id="__NEXT_DATA__" type="application/json">{"page":"/_error","props":{"pageProps":{"statusCode":500}}}</script>';
  assert.equal(buildError(pages404), null);
});
