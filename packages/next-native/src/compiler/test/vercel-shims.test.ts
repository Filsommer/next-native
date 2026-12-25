// npm-script-shims: @vercel/analytics and @vercel/speed-insights in the islands bundle. On the web their components add
// Vercel's <script> to <head>; natively that made a web island (an invisible WebView on every screen). The analytics
// shim sends the script's beacons through fetch (bodies as Chrome sent them);
// speed-insights' renders nothing.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { hostInstance } from '../../runtime/forms.js';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-vercel-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function tempProject(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}
const manifest = (route: string, keys: string[]) => 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n'
  + `globalThis.__RSC_MANIFEST["${route}"] = {"clientModules":{${keys.map((k, i) => `"${k}":{"id":"${i}"}`).join(',')}}};`;
function nativeCode(outFile: string): string {
  const chunkDir = outFile.replace(/\.js$/, '');
  const chunks = fs.existsSync(chunkDir)
    ? fs.readdirSync(chunkDir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.js')).map((f) => path.join(chunkDir, f)) : [];
  return [outFile, ...chunks].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
}

// the packages' script injection, as their dist files do it (inject(): document.head.appendChild(<script>))
const INJECT = (tag: string) => `"use client";\nexport function inject() { const s = document.createElement("script"); s.src = "/_vercel/x.js"; document.head.appendChild(s); return "${tag}"; }\n`;

test('a root layout\'s <Analytics /> / <SpeedInsights /> and a client component\'s track() are the shims, not web islands', async () => {
  const pkg = 'vendor/node_modules/@vercel';
  const dir = tempProject({
    [`${pkg}/analytics/dist/next/index.mjs`]: `${INJECT('va-next-dom-code')}export const Analytics = () => (inject(), null);\n`,
    [`${pkg}/analytics/dist/react/index.mjs`]: `${INJECT('va-react-dom-code')}export const Analytics = () => (inject(), null);\nexport const track = (n) => window.va("event", { name: n });\n`,
    [`${pkg}/speed-insights/dist/next/index.mjs`]: `${INJECT('si-next-dom-code')}export const SpeedInsights = () => (inject(), null);\n`,
    'app/buy.tsx': `"use client";\nimport { track } from "../${pkg}/analytics/dist/react/index.mjs";\nexport default function Buy() { return <button onClick={() => track("buy")}>buy</button>; }\n`,
    // the root layout (a Server Component) imports both components: client references to the packages' own files
    '.next/server/app/page_client-reference-manifest.js': manifest('/page', [`[project]/${pkg}/analytics/dist/next/index.mjs`,
      `[project]/${pkg}/speed-insights/dist/next/index.mjs`, '[project]/app/buy.tsx']),
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), [], 'no web island (MAIN: all three)');
  const code = nativeCode(outFile);
  for (const tag of ['va-next-dom-code', 'va-react-dom-code', 'si-next-dom-code']) assert.ok(!code.includes(tag), `${tag}: the package's own module`);
  assert.ok(code.includes('/_vercel/insights'), 'the analytics shim');
});

type Sent = { url: string; init: { method: string; headers: Record<string, string>; body: string; keepalive: boolean } };
const g = globalThis as unknown as Record<string, unknown>;
let n = 0;
/** A fresh analytics shim (its state is per module) with a stub fetch and `location`; `go` shows a route as native does. */
async function analytics(entry: 'vercel-analytics.js' | 'vercel-analytics-next.js', href = 'https://shop.example.com/') {
  const sent: Sent[] = [], logs: unknown[][] = [];
  const at = (h: string) => { const u = new URL(h); g.location = { href: u.href, pathname: u.pathname, host: u.host, origin: u.origin }; };
  at(href);
  g.fetch = async (url: string, init: Sent['init']) => (sent.push({ url, init }), new Response(null));
  delete g.document; // natively there is none (the dev trap's getter throws: vela-shapes.test.ts)
  delete g.va; delete g.vaq; delete g.vam; // the earlier cases' trackers go quiet (their `va` is not the page's)
  const route = await import('../../runtime/route.js');
  const show = (h: string, params: Record<string, string | string[]>) => {
    at(h);
    const u = new URL(h);
    (g.__nnSetRoute as (json: string) => void)(JSON.stringify({ pathname: u.pathname, search: u.search, params, segments: [] }));
  };
  show(href, {});
  const log = console.log;
  console.log = (...a: unknown[]) => void logs.push(a);
  const mod = await import(`../../runtime/shims/${entry}?case=${n++}`);
  const settle = () => new Promise((r) => setTimeout(r, 5));
  const go = async (h: string, params: Record<string, string | string[]> = {}) => { show(h, params); await settle(); };
  return { mod, route, sent, logs, go, settle, bodies: () => sent.map((s) => [s.url, JSON.parse(s.init.body)]), done: () => { console.log = log; } };
}

test('analytics shim: page views and track() POST the script\'s JSON to the app\'s /_vercel/insights endpoints', async () => {
  const a = await analytics('vercel-analytics.js', 'https://shop.example.com/?ref=x');
  try {
    // @vercel/analytics/react without route props: the script's own tracking (location.href, no dp)
    a.mod.inject({ framework: 'react' });
    await a.settle();
    a.mod.track('Signup', { plan: 'pro', seats: 3, nested: { no: 1 } }); // production strips objects
    await a.go('https://shop.example.com/products/42');
    await a.go('https://shop.example.com/products/42?color=red'); // the same pathname: no view (the script's rule)
    await a.go('https://shop.example.com/'); // back
    const head = { sv: '0.1.3', sdkn: '@vercel/analytics/react', sdkv: '2.0.1', f: { p: { surface: 'app' }, e: [] } };
    assert.deepEqual(a.bodies(), [
      ['/_vercel/insights/view', { o: 'https://shop.example.com/?ref=x', ...head, r: '' }],
      ['/_vercel/insights/event', { o: 'https://shop.example.com/?ref=x', ...head, r: '', en: 'Signup', ed: { plan: 'pro', seats: 3 } }],
      ['/_vercel/insights/view', { o: 'https://shop.example.com/products/42', ...head }],
      ['/_vercel/insights/view', { o: 'https://shop.example.com/', ...head }],
    ]);
    assert.deepEqual(a.sent[0].init.headers, { 'Content-Type': 'application/json' });
    assert.equal(a.sent[0].init.method, 'POST');
  } finally { a.done(); }
});

test('analytics shim: emitted flags and track options match Chrome with surface emitted first', async () => {
  const a = await analytics('vercel-analytics.js');
  const flags = { tier: 'pro' };
  const nodes = ['{"sale":false}', 'malformed', '"encrypted"', '"encrypted"'];
  g.__nnDocument = { querySelectorAll: (selector: string) => {
    assert.equal(selector, '[data-flag-values]');
    return nodes.map((textContent) => ({ textContent }));
  } };
  try {
    a.mod.inject();
    a.mod.track('Sale', { seats: 2 });
    a.mod.track('Selected', {}, { flags: ['sale', 'sale'] });
    a.mod.track('Experiment', {}, { flags });
    a.mod.track('Override', undefined, { flags: { surface: 'kiosk' } });
    nodes.push('{"surface":"store"}');
    await a.go('https://shop.example.com/store');
    const sdk = { sv: '0.1.3', sdkn: '@vercel/analytics', sdkv: '2.0.1' };
    const head = { o: 'https://shop.example.com/', ...sdk, r: '' };
    const f = { p: { surface: 'app', sale: false }, e: ['encrypted', 'encrypted'] };
    assert.deepEqual(a.bodies(), [
      ['/_vercel/insights/view', { ...head, f }],
      ['/_vercel/insights/event', { ...head, en: 'Sale', ed: { seats: 2 }, f }],
      ['/_vercel/insights/event', { ...head, en: 'Selected', ed: {}, f: { k: ['sale', 'surface'], p: f.p, e: ['encrypted'] } }],
      ['/_vercel/insights/event', { ...head, en: 'Experiment', ed: {}, f: { p: { surface: 'app', tier: 'pro' } } }],
      ['/_vercel/insights/event', { ...head, en: 'Override', f: { p: { surface: 'kiosk' } } }],
      ['/_vercel/insights/view', { o: 'https://shop.example.com/store', ...sdk, f: { p: { surface: 'store', sale: false }, e: f.e } }],
    ]);
    assert.deepEqual(flags, { tier: 'pro' });
  } finally { delete g.__nnDocument; a.done(); }
});

test('analytics shim: a Client Component JSON script supplies flags on views and events', async () => {
  const a = await analytics('vercel-analytics.js');
  const p = { surface: 'kiosk', tier: 'client', sale: false };
  const script = hostInstance('script', 1, null, {
    type: 'application/json', 'data-flag-values': '', dangerouslySetInnerHTML: { __html: JSON.stringify(p) },
  }, null);
  g.__nnDocument = { querySelectorAll: () => [script] };
  try {
    a.mod.inject();
    a.mod.track('Client');
    assert.deepEqual(a.bodies().map(([, body]) => body.f), [{ p, e: [] }, { p, e: [] }]);
  } finally { delete g.__nnDocument; a.done(); }
});

test('analytics shim: an empty flag list selects only surface and respects emitted values', async () => {
  const a = await analytics('vercel-analytics.js');
  const p = { surface: 'store', tier: 'retail' };
  g.__nnDocument = { querySelectorAll: () => [{ textContent: JSON.stringify(p) }] };
  try {
    a.mod.inject({ disableAutoTrack: true });
    a.mod.track('StoreEmpty', {}, { flags: [] });
    assert.deepEqual(a.bodies().map(([, body]) => body.f), [{ k: ['surface'], p, e: [] }]);
  } finally { delete g.__nnDocument; a.done(); }
});

test('analytics shim, /next: each view carries the route pattern (dp); beforeSend; endpoints from props; development logs only', async () => {
  const a = await analytics('vercel-analytics.js');
  try {
    const { nextRoute } = a.mod;
    a.mod.inject({ framework: 'next', routes: nextRoute, basePath: '/app', beforeSend: (e: { url: string }) => (e.url.includes('/private') ? null : e) });
    await a.go('https://shop.example.com/blog/hello-world', { slug: 'hello-world' });
    await a.go('https://shop.example.com/private/1');
    await a.go('https://shop.example.com/docs/a/b', { path: ['a', 'b'] });
    a.mod.track('Click', undefined);
    await a.settle();
    const head = { sv: '0.1.3', sdkn: '@vercel/analytics/next', sdkv: '2.0.1', f: { p: { surface: 'app' }, e: [] } };
    assert.deepEqual(a.bodies(), [
      ['/app/insights/view', { o: 'https://shop.example.com/', ...head, dp: '/', r: '' }],
      ['/app/insights/view', { o: 'https://shop.example.com/blog/hello-world', ...head, dp: '/blog/[slug]' }],
      ['/app/insights/view', { o: 'https://shop.example.com/docs/a/b', ...head, dp: '/docs/[...path]' }],
      ['/app/insights/event', { o: 'https://shop.example.com/docs/a/b', ...head, dp: '/docs/[...path]', r: '', en: 'Click' }],
    ]);
  } finally { a.done(); }
  const d = await analytics('vercel-analytics.js');
  try {
    d.mod.inject({ mode: 'development' });
    d.mod.track('Dev');
    await d.settle();
    assert.equal(d.sent.length, 0, 'development sends nothing (script.debug.js)');
    assert.match(String(d.logs[0][0]), /Debug mode is enabled by default in development/);
    assert.ok(d.logs.some((l) => String(l[0]).includes('[view] https://shop.example.com/')) && d.logs.some((l) => String(l[0]).includes('[event] Dev')));
  } finally { d.done(); }
});

test('analytics shim: an interactive back swipe sends the view when it completes, nothing when it is cancelled (iOS)', async () => {
  // NNRouter.swipeBegan: __nnHoldRoute(true), then pop(keep:) shows the route below (__nnSetRoute); its end: a cancelled
  // one unpops (the page's route again), then __nnHoldRoute(false). Chrome / Safari send nothing for a cancelled gesture.
  const a = await analytics('vercel-analytics.js', 'https://shop.example.com/vercel-lab');
  const hold = (on: boolean) => (g.__nnHoldRoute as ((on: boolean) => void) | undefined)?.(on);
  try {
    a.mod.inject({ framework: 'next', routes: a.mod.nextRoute });
    await a.go('https://shop.example.com/vercel-lab/42', { item: '42' });
    hold(true);
    await a.go('https://shop.example.com/vercel-lab'); // the swipe began: the page below
    await a.go('https://shop.example.com/vercel-lab/42', { item: '42' }); // cancelled: the page again
    hold(false);
    await a.settle();
    const head = { sv: '0.1.3', sdkn: '@vercel/analytics/next', sdkv: '2.0.1', f: { p: { surface: 'app' }, e: [] } };
    const views = [
      ['/_vercel/insights/view', { o: 'https://shop.example.com/vercel-lab', ...head, dp: '/vercel-lab', r: '' }],
      ['/_vercel/insights/view', { o: 'https://shop.example.com/vercel-lab/42', ...head, dp: '/vercel-lab/[item]' }],
    ];
    assert.deepEqual(a.bodies(), views, 'a cancelled swipe: no view');
    hold(true);
    await a.go('https://shop.example.com/vercel-lab'); // a swipe that completes
    assert.equal(a.sent.length, 2, 'no view while the finger moves');
    hold(false);
    await a.settle();
    assert.deepEqual(a.bodies(), [...views, ['/_vercel/insights/view', { o: 'https://shop.example.com/vercel-lab', ...head, dp: '/vercel-lab' }]]);
  } finally { a.done(); }
});

test('speed-insights shim: renders nothing, sends nothing', async () => {
  const sent: unknown[] = [];
  g.fetch = async (...a: unknown[]) => (sent.push(a), new Response(null));
  const si = await import('../../runtime/shims/vercel-speed-insights.js');
  assert.equal(si.SpeedInsights({}), null);
  assert.equal(si.injectSpeedInsights({}), null);
  assert.equal(si.computeRoute('/blog/x', { slug: 'x' }), '/blog/[slug]');
  assert.equal(sent.length, 0);
});
