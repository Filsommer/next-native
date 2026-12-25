// The native route table: the demo app (after `next build`) and test-fixtures/routing (an app directory with every
// segment kind). Both tables are also the fixture of the Swift matcher's tests (ios/Tests/Routing/routing.json).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildRouting } from '../index.ts';
import { loadingDepth, serverRendersAnew, serverRules, withoutBasePath } from '../routing.ts';
import { serverPath } from '../next-config.ts';

test('an invalid proxy matcher cannot silently match every route', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-bad-route-'));
  try {
    fs.mkdirSync(path.join(dir, 'server'));
    fs.writeFileSync(path.join(dir, 'server/functions-config-manifest.json'), JSON.stringify({ functions: { '/_middleware': { matchers: [{ regexp: '[' }] } } }));
    assert.throws(() => serverRules(dir), /invalid route matcher/);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

const DEMO = fileURLToPath(new URL('../../../../../apps/demo/', import.meta.url));
// Tests over the working repository's demo apps skip where those are absent (the public export: scripts/public-export).
const NO_DEMO = !fs.existsSync(DEMO) && 'apps/demo is not here';
const SYNTHETIC = fileURLToPath(new URL('../test-fixtures/routing/', import.meta.url));
const FIXTURE = fileURLToPath(new URL('../../../ios/Tests/Routing/routing.json', import.meta.url));

test('demo: pages in matching order, groups, dynamicParams, loading state, next.config rules', { skip: NO_DEMO }, async () => {
  const routing = await buildRouting(DEMO, 'release');
  const pages = Object.fromEntries(routing.pages.map((p) => [p.page, p]));
  const appPaths = JSON.parse(fs.readFileSync(path.join(DEMO, '.next/app-path-routes-manifest.json'), 'utf8'));
  // (pages inside a parallel slot, intercepting routes included, are not routes of their own)
  const nextPages = Object.entries<string>(appPaths).filter(([key, p]) => key.endsWith('/page') && !p.startsWith('/_') && !key.includes('/@'))
    .map(([, p]) => p);
  assert.deepEqual(Object.keys(pages).sort(), nextPages.sort(), 'the same pages as next build');
  // the gallery's and the tabs' modal routes: the same rules as next build's `Next-Url` rewrites
  const built = JSON.parse(fs.readFileSync(path.join(DEMO, '.next/routes-manifest.json'), 'utf8')).rewrites.beforeFiles
    .filter((r: { has?: { key: string }[] }) => r.has?.some((h) => h.key === 'next-url'));
  assert.deepEqual(routing.intercepts?.map((i) => [i.destination, i.nextUrl, i.slot, i.depth, i.host]), [
    ['/gallery/(.)photos/:nxtPid', '/gallery(?:/.*)?', 'modal', 2, '/gallery'],
    ['/gallery/people/(..)artists/:nxtPname', '/gallery/people(?:/.*)?', 'modal', 3, '/gallery/people'],
    ['/gallery/people/(...)about', '/gallery/people(?:/.*)?', 'modal', 3, '/gallery/people'],
    ['/tabs/(.)share/:nxtPid', '/tabs(?:/.*)?', 'modal', 2, '/tabs'],
  ]);
  // their client modules (from their own client reference manifests): a client hash per intercepting route (ota.ts)
  assert.deepEqual(routing.intercepts?.map((i) => [i.page, i.modules]), [
    ['/gallery/(.)photos/[id]', ['[project]/apps/demo/app/gallery/ui/confirm.tsx', '[project]/apps/demo/app/gallery/ui/like.tsx', '[project]/apps/demo/app/gallery/ui/modals.tsx']],
    ['/gallery/people/(..)artists/[name]', ['[project]/apps/demo/app/gallery/ui/modals.tsx']],
    ['/gallery/people/(...)about', ['[project]/apps/demo/app/gallery/ui/modals.tsx']],
    ['/tabs/(.)share/[id]', ['[project]/apps/demo/app/gallery/ui/modals.tsx', '[project]/apps/demo/app/tabs/drafts-action.tsx']],
  ]);
  assert.deepEqual(routing.intercepts?.map((i) => [i.destination, i.nextUrl]).sort(),
    built.map((r: { destination: string; has: { value: string }[] }) => [r.destination, r.has[0].value]).sort(), "next build's interception rewrites");
  const order = routing.pages.map((p) => p.page);
  assert.ok(order.indexOf('/blog/error-demo') < order.indexOf('/blog/[slug]'), 'a static segment wins over [slug]');
  // Cache Components forbids `dynamicParams` (the page calls notFound() for other plans): no 404 without the server
  // (revalidate: the demo's guestbook calls revalidatePath, so the server can render any page anew: serverRendersAnew)
  assert.deepEqual(pages['/pricing/[plan]'], { page: '/pricing/[plan]', segments: ['(marketing)', 'pricing', '[plan]'], revalidate: true });
  assert.deepEqual(pages['/blog/[slug]'].loadingState, { from: '/blog/first-steps', depth: 2 });
  assert.equal(pages['/docs/[[...path]]'].loadingState, undefined, 'no loading.tsx, no prerendered params');
  // the deepest loading.tsx, for another URL of the path (another query) a navigation has a cached payload of
  assert.equal(pages['/blog/[slug]'].loading, 2);
  assert.equal(pages['/docs/[[...path]]'].loading, undefined, 'no loading.tsx');
  // a loading.tsx no layout above it reads params for: every URL of the route shows the one another URL showed
  assert.equal(pages['/blog/[slug]'].sharedLoading, 2);
  assert.equal(pages['/docs/[[...path]]'].sharedLoading, undefined, 'no loading.tsx');
  assert.deepEqual(pages['/guestbook'].modules, ['[project]/apps/demo/app/guestbook/guestbook-form.tsx', '[project]/apps/demo/app/guestbook/like-button.tsx'],
    "the page's client modules, from its client reference manifest");
  assert.equal(pages['/about'].modules, undefined, 'no client modules');
  assert.deepEqual(routing.redirects, [{ source: '/posts/:slug', destination: '/blog/:slug', regex: '^(?!/_next)/posts(?:/([^/]+?))(?:/)?$', keys: ['slug'], statusCode: 308 }]);
  assert.deepEqual(routing.rewrites.afterFiles.map((r) => [r.source, r.keys]), [['/handbook/:path*', ['path']]]);
  assert.equal(routing.slots, undefined, 'modal slots only: no navigable slots');
  assert.equal(routing.optimisticRouting, undefined, "Next's default: optimistic routes");
  assert.deepEqual(JSON.parse(fs.readFileSync(FIXTURE, 'utf8')).demo, routing, 'ios/Tests/Routing/routing.json is current');
});

test('app directory scan: precedence, groups, catch-alls, slots, intercepting routes and private folders', async () => {
  const routing = await buildRouting(SYNTHETIC, 'dev');
  assert.deepEqual(routing.pages.map((p) => p.page), [
    '/', '/careers', '/dash', '/dash/members', '/dash/members/[id]', '/dash/settings', '/dash/visitors', '/files/[...path]',
    '/help/[[...topic]]', '/photos/[id]', '/shop', '/shop/[category]', '/shop/[category]/new', '/shop/[category]/[item]',
    '/team', '/team/[member]', '/[locale]/settings',
  ]);
  assert.deepEqual(routing.pages.find((p) => p.page === '/careers')?.segments, ['(site)', '(nested)', 'careers']);
  // dev tables name the deepest loading.tsx too: iOS shows no centred spinner for a navigation whose first rows are one
  const loading = Object.fromEntries(routing.pages.filter((p) => p.loading !== undefined).map((p) => [p.page, p.loading]));
  assert.deepEqual(loading, { '/photos/[id]': 2, '/shop': 1, '/shop/[category]': 1, '/shop/[category]/new': 1, '/shop/[category]/[item]': 1 });
  // and nothing a loading.tsx could be drawn from before next dev compiled the route (its response brings it, as on the web)
  assert.ok(routing.pages.every((p) => p.loadingState === undefined && p.sharedLoading === undefined), 'dev: no loading state before the response');
  // pages only a parallel slot has are routes (their host's directories; a route group inside the slot left out), the
  // children's page wins a URL both have (`@team/settings`); modal slots (with intercepting routes) are not navigable
  // slots: `slots` lists the hosts whose slots have pages of their own
  const byPage = Object.fromEntries(routing.pages.map((p) => [p.page, p]));
  assert.deepEqual(byPage['/dash/members'], { page: '/dash/members', segments: ['dash'], slot: 'team' });
  assert.deepEqual(byPage['/dash/members/[id]'], { page: '/dash/members/[id]', segments: ['dash'], slot: 'team' });
  assert.deepEqual(byPage['/dash/visitors'], { page: '/dash/visitors', segments: ['dash'], slot: 'stats' });
  assert.deepEqual(byPage['/dash/settings'], { page: '/dash/settings', segments: ['dash', 'settings'] });
  assert.deepEqual(routing.slots, ['dash']);
  // intercepting routes: Next's own rewrites (a root `(.)` from every page, a nested host from below it, a dynamic
  // host's param from `Next-Url`), the slot, its depth (route groups count) and the host layout's path (groups left out)
  assert.deepEqual(routing.intercepts, [
    // an interception directory outside a slot (`children`): its directories, the segments the server's answer renders
    { regex: '^/files/(?<nxtPpath>.+?)(?:/)?$', nextUrl: '/team(?:/.*)?', destination: '/team/(..)files/:nxtPpath+',
      page: '/team/(..)files/[...path]', slot: 'children', depth: 3, host: '/team', dirs: ['(site)', 'team', '(..)files', '[...path]'] },
    { regex: '^/team/(?<nxtImember>[^/]+?)(?:/)?$', nextUrl: '/team(?:/.*)?', destination: '/team/(.):nxtImember',
      page: '/team/(.)[member]', slot: 'panel', depth: 3, host: '/team' },
    { regex: '^/photos/(?<nxtPid>[^/]+?)(?:/)?$', nextUrl: '/.*', destination: '/(.)photos/:nxtPid',
      page: '/(.)photos/[id]', slot: 'modal', depth: 1, host: '/' },
    { regex: '^/files/(?<nxtPpath>.+?)(?:/)?$', nextUrl: '/(?<nxtPlocale>[^/]+?)/settings(?:/.*)?',
      destination: '/:nxtPlocale/settings/(..)(..)files/:nxtPpath+',
      page: '/[locale]/settings/(..)(..)files/[...path]', slot: 'modal', depth: 3, host: '/[locale]/settings' },
  ]);
  assert.deepEqual(routing.redirects, [], 'dev: the server applies next.config');
  // its next.config turns Next's optimistic routes off (the native prefetchers then predict no route tree); the
  // demo keeps Next's default (no field)
  assert.equal(routing.optimisticRouting, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(FIXTURE, 'utf8')).synthetic, routing, 'ios/Tests/Routing/routing.json is current');
});

test('loading state: the first loading.tsx around the first dynamic segment, unless a layout renders params', () => {
  const files = (layouts: number[], loading: number[]) => ({ layouts, loading });
  assert.equal(loadingDepth(['blog', '[slug]'], files([0], [2])), 2);
  assert.equal(loadingDepth(['blog', '[slug]'], files([0], [1, 2])), 1, 'the parent of [slug] has one: the shallowest');
  assert.equal(loadingDepth(['shop', '[category]', '[item]'], files([0, 2], [1])), 1, "[category]'s layout stays pending");
  assert.equal(loadingDepth(['shop', '[category]', '[item]'], files([0, 2], [3])), undefined, "[category]'s layout renders params");
  assert.equal(loadingDepth(['blog', '[slug]'], files([0], [0])), undefined, 'the root loading.tsx does not wrap [slug]');
  assert.equal(loadingDepth(['about'], files([0], [1])), undefined, 'static routes are prerendered');
});

test('next.config basePath: rules over routes (Next prefixes sources and internal destinations), routes to server paths', () => {
  // routes-manifest.json of a `basePath: '/docs'` build (redirects: `/old` → `/about`; Next's guard of its own /_next)
  const r = withoutBasePath({ source: '/docs/old', destination: '/docs/about', regex: '^(?!/docs/_next)/docs/old(?:/)?$', statusCode: 307 }, '/docs');
  assert.deepEqual([r.source, r.destination, r.regex], ['/old', '/about', '^(?!/_next)/old(?:/)?$']);
  assert.ok(new RegExp(r.regex).test('/old') && !new RegExp(r.regex).test('/docs/old'), 'the rule matches the route');
  const root = withoutBasePath({ source: '/docs', destination: 'https://example.com/', regex: '^(?!/docs/_next)/docs(?:/)?$' }, '/docs');
  assert.ok(new RegExp(root.regex).test('/') && root.destination === 'https://example.com/', "the basePath's root is the route `/`; an external destination stays");
  // next dev's routes-manifest escapes the slashes (`^(?!\/docs\/_next)\/docs\/old(?:\/)?$`): the same rule over routes
  const dev = withoutBasePath({ source: '/docs/old', destination: '/docs/about', regex: '^(?!\\/docs\\/_next)\\/docs\\/old(?:\\/)?$', permanent: false }, '/docs');
  assert.deepEqual([dev.source, dev.destination, dev.regex], ['/old', '/about', '^(?!\\/_next)\\/old(?:\\/)?$']);
  assert.ok(new RegExp(dev.regex).test('/old') && !new RegExp(dev.regex).test('/docs/old'), "next dev's rule matches the route");
  const devRoot = withoutBasePath({ source: '/docs', destination: '/docs/about', regex: '^(?!\\/docs\\/_next)\\/docs(?:\\/)?$' }, '/docs');
  assert.ok(new RegExp(devRoot.regex).test('/') && devRoot.destination === '/about', "next dev's root rule matches `/`");
  const out = { source: '/x', destination: '/y', regex: '^/x$', basePath: false as const };
  assert.equal(withoutBasePath(out, '/docs'), out, '`basePath: false` rules are outside it: as they are');
  assert.equal(withoutBasePath(r, ''), r, 'no basePath: as they are');
  assert.deepEqual(['/', '/x?q=1', '/?q', '#h'].map((x) => serverPath(x, { path: '/docs', trailingSlash: false })), ['/docs', '/docs/x?q=1', '/docs?q', '#h']);
  assert.equal(serverPath('/', { path: '/docs', trailingSlash: true }), '/docs/', "trailingSlash: the root as Next's links render it");
  assert.equal(serverPath('/x', null), '/x');
  // trailingSlash (with or without basePath): every path gets its slash at once, a last segment with a dot none (Next's
  // normalizePathTrailingSlash; tpcr-android-nav-semantics fix)
  assert.deepEqual(['/about?_rsc=1', '/', '/m/4.2', '/_next/static/nn/k/ios.json'].map((x) => serverPath(x, { path: '', trailingSlash: true })), ['/about/?_rsc=1', '/', '/m/4.2', '/_next/static/nn/k/ios.json']);
  assert.equal(serverPath('/x?q#h', { path: '/docs', trailingSlash: true }), '/docs/x/?q#h');
});

test('revalidate: pages the server renders anew within one deployment (ISR, revalidatePath / draftMode in app code, a proxy matcher)', () => {
  // A complete embedded copy of such a page is refetched after it shows (nda-baked-revalidation); of the others, the
  // deployment that built it answering is enough.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-anew-'));
  try {
    const write = (f: string, text: string) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
    write('app/page.tsx', 'export default function Page() { return null; }\n');
    // a mention without next/cache's import (a comment, the app's own revalidatePath helper) is no call of Next's
    write('lib/notes.ts', '// revalidatePath is not used here\nexport const revalidatePath = 1;\n');
    const prerender = { routes: {
      '/': { srcRoute: '/', initialRevalidateSeconds: false as const },
      '/news': { srcRoute: '/news', initialRevalidateSeconds: 10 }, // export const revalidate = 10 (or a cacheLife revalidate)
      '/blog/a': { srcRoute: '/blog/[slug]', initialRevalidateSeconds: 60 }, // a fetch's next.revalidate
      '/docs/a': { srcRoute: '/docs/[slug]', initialRevalidateSeconds: false as const },
      '/account': { srcRoute: '/account', initialRevalidateSeconds: false as const },
    } };
    const anew = (pages: string[]) => { const f = serverRendersAnew(dir, path.join(dir, '.next'), prerender); return pages.filter(f); };
    const all = ['/', '/news', '/blog/[slug]', '/docs/[slug]', '/account'];
    assert.deepEqual(anew(all), ['/news', '/blog/[slug]'], 'time-based revalidation only');
    // Next 16's proxy (Node runtime: functions-config-manifest.json), its matcher ['/account', '/docs/:path*']
    write('.next/server/functions-config-manifest.json', JSON.stringify({ version: 1, functions: { '/_middleware': { runtime: 'nodejs', matchers: [
      { regexp: '^(?:\\/(_next\\/data\\/[^/]{1,}))?\\/account(\\.json|\\.rsc|\\.segments\\/.+\\.segment\\.rsc)?[\\/#\\?]?$', originalSource: '/account' },
      { regexp: '^(?:\\/(_next\\/data\\/[^/]{1,}))?\\/docs(?:\\/((?:[^\\/#\\?]+?)(?:\\/(?:[^\\/#\\?]+?))*))?(\\.json|\\.rsc|\\.segments\\/.+\\.segment\\.rsc)?[\\/#\\?]?$', originalSource: '/docs/:path*' },
    ] } } }));
    assert.deepEqual(anew(all), ['/news', '/blog/[slug]', '/docs/[slug]', '/account'], 'and the pages the proxy matches');
    const dotNext = path.join(dir, '.next');
    assert.equal(serverRules(dotNext).length, 2, "the proxy's matchers are the route table's serverRules");
    // conditional next.config rules too; not Next's own redirects nor the `Next-Url` rewrites of interception routes; with a
    // basePath the regexes are over the path the server gets
    const config = (basePath: string) => write('.next/routes-manifest.json', JSON.stringify({ basePath, redirects: [
      { source: '/:path+/', regex: '^/never/$', internal: true, has: [{ type: 'header', key: 'x' }] },
      { source: '/old', regex: '^/old$' },
    ], rewrites: { beforeFiles: [
      { source: '/', regex: `^${basePath || '/'}(?:/)?$`, has: [{ type: 'cookie', key: 'beta' }] },
      { source: '/photos/:id', regex: '^/photos/([^/]+?)(?:/)?$', has: [{ type: 'header', key: 'next-url', value: '/feed' }] },
    ], afterFiles: [{ source: '/x', regex: '^/x$', missing: [{ type: 'query', key: 'q' }] }, { source: '/y', regex: '^/y$' }], fallback: [] } }));
    config('');
    assert.deepEqual(serverRules(dotNext).slice(2), ['^/(?:/)?$', '^/x$']);
    assert.deepEqual(anew(all), ['/', '/news', '/blog/[slug]', '/docs/[slug]', '/account'], 'and those a conditional rule matches');
    config('/shop');
    assert.deepEqual(anew(all), ['/', '/news', '/blog/[slug]'], 'a basePath: the server path is tested');
    fs.rmSync(path.join(dotNext, 'routes-manifest.json'));
    // an edge middleware without a matcher runs on every path
    fs.rmSync(path.join(dir, '.next/server/functions-config-manifest.json'));
    write('.next/server/middleware-manifest.json', JSON.stringify({ version: 3, middleware: { '/': { matchers: [{ regexp: '^/.*$', originalSource: '/:path*' }] } } }));
    assert.deepEqual(anew(all), all, 'an edge middleware matching every path');
    write('.next/server/middleware-manifest.json', JSON.stringify({ version: 3, middleware: { '/': {} } }));
    assert.deepEqual(serverRules(dotNext), ['^/'], 'no matcher: every URL');
    fs.rmSync(path.join(dir, '.next'), { recursive: true });
    for (const [file, code] of [
      ['app/actions.ts', "'use server';\nimport { revalidatePath } from 'next/cache';\nexport async function save() { revalidatePath('/'); }\n"],
      ['app/api/hook/route.ts', "import { revalidateTag } from 'next/cache';\nexport async function POST() { revalidateTag('posts', 'max'); return new Response(); }\n"],
      ['app/api/draft/route.ts', "import { draftMode } from 'next/headers';\nexport async function GET() { (await draftMode()).enable(); return new Response(); }\n"],
      ['app/x/actions.ts', "'use server';\nimport { updateTag } from 'next/cache';\nexport async function save() { updateTag('x'); }\n"],
      // a namespace import, a dynamic import (member calls: the import already scopes the file to Next's)
      ['app/ns/actions.ts', "'use server';\nimport * as cache from 'next/cache';\nexport async function save() { cache.revalidatePath('/'); }\n"],
      ['app/api/dyn/route.ts', "export async function POST() { const c = await import('next/cache'); c.revalidateTag('posts', 'max'); return new Response(); }\n"],
      ['app/api/hdraft/route.ts', "import * as h from 'next/headers';\nexport async function GET() { (await h.draftMode()).enable(); return new Response(); }\n"],
    ]) {
      write(file, code);
      assert.deepEqual(anew(all), all, `${file}: every page (which page a call reaches is the app's logic)`);
      fs.rmSync(path.join(dir, file));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
