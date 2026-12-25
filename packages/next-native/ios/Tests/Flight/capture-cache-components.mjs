// Captures the Flight payloads of the demo under `cacheComponents` + `partialPrefetching` (Next 16.4) into
// captures/next-16.4-cache: build output (.rsc, per-segment prefetch files, fallback shells), `next start` responses for
// every request the browser router makes (route tree, segment and runtime prefetches, navigations) and `next dev`
// navigations. Each response is saved with a `.headers.json` (request headers as sent, status, response headers).
// Usage: node capture-cache-components.mjs <projectDir> <startOrigin> <devOrigin> [outDir]
//   (outDir: captures/next-16.4-cache by default; captures/next-16.4.3-cache for Next 16.4.3)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const [projectArg, startOrigin, devOrigin, outArg] = process.argv.slice(2);
const projectDir = path.resolve(projectArg);
const require = createRequire(path.join(projectDir, 'package.json'));
const { computeCacheBustingSearchParam } = require('next/dist/shared/lib/router/utils/cache-busting-search-param.js');
const out = outArg ? path.resolve(outArg) : path.join(path.dirname(new URL(import.meta.url).pathname), 'captures/next-16.4-cache');
fs.rmSync(out, { recursive: true, force: true });

// ---- build output ----------------------------------------------------------------------------------------------
const app = path.join(projectDir, '.next/server/app');
const copy = (rel, to = rel) => {
  if (!fs.existsSync(path.join(app, rel))) return console.log(`build: no ${rel}`);
  const dest = path.join(out, 'build', to);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(path.join(app, rel), dest, { recursive: true });
};
// fully static (`#` marker), redirect, 404
for (const r of ['index', 'about', 'blog/first-steps', 'blog/latest', '_not-found']) copy(`${r}.rsc`);
// per-segment prefetch files: static pages, PPR shells (no .rsc: `_full` is the shell), fallback shells of dynamic routes
for (const r of ['about', 'blog/first-steps', 'guestbook', 'web-apis/cookies', 'blog/error-demo', 'blog/[slug]', 'docs/[[...path]]',
  'pricing/[plan]']) copy(`${r}.segments`);
const manifests = path.join(out, 'build/manifests');
fs.mkdirSync(manifests, { recursive: true });
for (const f of fs.readdirSync(app, { recursive: true })) {
  if (!String(f).endsWith('page_client-reference-manifest.js')) continue;
  fs.copyFileSync(path.join(app, f), path.join(manifests, String(f).replace(/\//g, '__').replace(/[[\]]/g, '_')));
}

// ---- live requests ---------------------------------------------------------------------------------------------
/** A FlightRouterState that asks the server for the whole route (the root segment marked for refetch). */
const ROOT_REFETCH = JSON.stringify(['', { children: ['__PAGE__', {}] }, null, 'refetch']);
const index = [];

async function request(origin, set, name, route, extra = {}, init = {}) {
  const headers = { rsc: '1', ...extra };
  if (headers['next-router-state-tree']) headers['next-router-state-tree'] = encodeURIComponent(headers['next-router-state-tree']);
  const hash = await computeCacheBustingSearchParam(headers['next-router-prefetch'], headers['next-router-segment-prefetch'],
    headers['next-router-state-tree'], headers['next-url']);
  const url = new URL(route, origin);
  url.searchParams.set('_rsc', hash);
  const t0 = performance.now();
  const res = await fetch(url, { headers, redirect: 'manual', ...init });
  const body = Buffer.from(await res.arrayBuffer());
  const keep = ['content-type', 'vary', 'location', 'cache-control', 'x-nextjs-postponed', 'x-nextjs-prerender', 'x-nextjs-stale-time',
    'x-nextjs-cache', 'x-nextjs-rewritten-path', 'x-nextjs-rewritten-query', 'x-action-revalidated'];
  const entry = {
    name, request: `${init.method ?? 'GET'} ${url.pathname}${url.search}`, headers, status: res.status,
    response: Object.fromEntries(keep.filter((k) => res.headers.has(k)).map((k) => [k, res.headers.get(k)])),
    bytes: body.length, ms: Math.round(performance.now() - t0), marker: { 0x23: '#', 0x7e: '~' }[body[0]] ?? null,
  };
  const file = path.join(out, set, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if ((res.headers.get('content-type') ?? '').includes('text/x-component')) fs.writeFileSync(file + '.rsc', body);
  fs.writeFileSync(file + '.headers.json', JSON.stringify(entry, null, 1) + '\n');
  index.push({ set, ...entry });
  return entry;
}

/** The browser router's requests for one route: route tree, the static segment bundle, runtime prefetches, navigation. */
async function prefetchSet(slug, route, pageKey, nextUrl = '/') {
  await request(startOrigin, 'start', `${slug}.nav`, route); // what next-native requested before (no router headers)
  await request(startOrigin, 'start', `${slug}.tree`, route,
    { 'next-router-prefetch': '1', 'next-router-segment-prefetch': '/_tree', 'next-url': nextUrl });
  if (pageKey) {
    await request(startOrigin, 'start', `${slug}.segment`, route,
      { 'next-router-prefetch': '1', 'next-router-segment-prefetch': pageKey, 'next-url': nextUrl });
  }
  await request(startOrigin, 'start', `${slug}.runtime-shell`, route,
    { 'next-router-prefetch': '3', 'next-router-state-tree': ROOT_REFETCH, 'next-url': nextUrl });
  await request(startOrigin, 'start', `${slug}.runtime-prefetch`, route,
    { 'next-router-prefetch': '2', 'next-router-state-tree': ROOT_REFETCH, 'next-url': nextUrl });
}

await prefetchSet('home', '/', '/__PAGE__', '/about');
await prefetchSet('about', '/about', '/about/__PAGE__');
await prefetchSet('blog-first-steps', '/blog/first-steps', '/blog/$d$slug/__PAGE__', '/blog');
await prefetchSet('blog-streaming', '/blog/streaming', '/blog/$d$slug/__PAGE__', '/blog'); // ISR: fallback shell, then cached
await prefetchSet('blog-missing', '/blog/no-such-post', '/blog/$d$slug/__PAGE__', '/blog');
await prefetchSet('docs', '/docs/routing/dynamic-segments?tab=params', '/docs/$oc$path/__PAGE__', '/blog');
await prefetchSet('guestbook', '/guestbook', '/guestbook/__PAGE__');
await prefetchSet('cookies', '/web-apis/cookies', '/web-apis/cookies/__PAGE__', '/web-apis');
await prefetchSet('error-demo', '/blog/error-demo', '/blog/error-demo/__PAGE__', '/blog');
await prefetchSet('pricing-pro', '/pricing/pro', '/!KG1hcmtldGluZyk/pricing/$d$plan/__PAGE__', '/pricing');
await prefetchSet('pricing-enterprise', '/pricing/enterprise', null, '/pricing');
await prefetchSet('latest', '/blog/latest', '/blog/latest/__PAGE__', '/blog');
await request(startOrigin, 'start', 'old-url.tree', '/posts/routing',
  { 'next-router-prefetch': '1', 'next-router-segment-prefetch': '/_tree', 'next-url': '/blog' });
// After the ISR fallback was upgraded (the first request above rendered it in the background).
await new Promise((r) => setTimeout(r, 1500));
await request(startOrigin, 'start', 'blog-streaming.segment-upgraded', '/blog/streaming',
  { 'next-router-prefetch': '1', 'next-router-segment-prefetch': '/blog/$d$slug/__PAGE__', 'next-url': '/blog' });
// The browser's navigation to a route whose layouts it has (state tree from the route tree): only the page renders.
await request(startOrigin, 'start', 'docs.nav-browser', '/docs/routing/dynamic-segments?tab=params', {
  'next-router-state-tree': JSON.stringify(['', { children: ['docs', { children: [['path', 'routing/dynamic-segments', 'oc', null],
    { children: ['__PAGE__', {}, null, 'refetch', 16546] }, null, null, 16482] }, null, null, 16482] }, null, null, 16466]),
  'next-url': '/blog',
});

for (const [slug, route] of [['home', '/'], ['about', '/about'], ['blog-first-steps', '/blog/first-steps'], ['blog-streaming', '/blog/streaming'],
  ['docs', '/docs/routing?tab=x'], ['guestbook', '/guestbook'], ['cookies', '/web-apis/cookies'], ['error-demo', '/blog/error-demo'],
  ['pricing-pro', '/pricing/pro']]) {
  await request(devOrigin, 'dev', `${slug}.nav`, route, { 'next-hmr-refresh': '1' });
}
fs.writeFileSync(path.join(out, 'requests.json'), JSON.stringify(index, null, 1) + '\n');
for (const e of index) console.log(e.set, e.name, e.status, e.marker ?? '-', e.bytes, `${e.ms} ms`, e.response['x-nextjs-cache'] ?? '');
