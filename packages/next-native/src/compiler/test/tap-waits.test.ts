// The routes a tap waits on (V0 item 2): `check` / `doctor`'s list and the
// dev overlay's hint, over test-fixtures/routing with `next build` manifests written for the test (NN_DIST_DIR).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tapWaitHint, tapWaitLines, tapWaitRoutes } from '../tap-waits.ts';

const APP = fileURLToPath(new URL('../test-fixtures/routing/', import.meta.url));

async function withBuild<T>(manifests: Record<string, unknown> | null, run: () => Promise<T>): Promise<T> {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-tap-waits-'));
  for (const [file, json] of Object.entries(manifests ?? {})) {
    fs.mkdirSync(path.dirname(path.join(dist, file)), { recursive: true });
    fs.writeFileSync(path.join(dist, file), JSON.stringify(json));
  }
  const before = process.env.NN_DIST_DIR;
  process.env.NN_DIST_DIR = dist;
  try { return await run(); } finally {
    if (before === undefined) delete process.env.NN_DIST_DIR; else process.env.NN_DIST_DIR = before;
    fs.rmSync(dist, { recursive: true, force: true });
  }
}

test('check / doctor: pages rendered per request without a loading.tsx, from the build manifests', async () => {
  const built = ['/page', '/(site)/(nested)/careers/page', '/(site)/team/page', '/(site)/team/[member]/page', '/shop/page',
    '/shop/[category]/page', '/photos/[id]/page', '/files/[...path]/page', '/help/[[...topic]]/page', '/[locale]/settings/page'];
  const waits = await withBuild({
    'server/app-paths-manifest.json': Object.fromEntries(built.map((k) => [k, 'x.js'])),
    'prerender-manifest.json': {
      routes: { '/': { srcRoute: '/' }, '/careers': { srcRoute: '/careers' } },
      dynamicRoutes: {
        '/team/[member]': { fallback: null }, // blocking: params not prerendered render on their first request
        '/files/[...path]': { fallback: null, renderingMode: 'PARTIALLY_STATIC', experimentalPPR: true }, // shell first
        '/help/[[...topic]]': { fallback: false }, // every param prerendered
      },
    },
  }, () => tapWaitRoutes(APP));
  // `/shop` and `/shop/[category]` have shop/loading.tsx, `/photos/[id]` its own; `/dash` was not built (added since)
  assert.deepEqual(waits, [
    { page: '/team', file: 'app/(site)/team/page.tsx', kind: 'dynamic' },
    { page: '/team/[member]', file: 'app/(site)/team/[member]/page.tsx', kind: 'on-demand' },
    { page: '/[locale]/settings', file: 'app/[locale]/settings/page.tsx', kind: 'dynamic' },
  ]);
  const lines = tapWaitLines(waits)!;
  assert.match(lines[0], /^3 routes a tap waits on/);
  assert.equal(lines[2], '  /team/[member]      app/(site)/team/[member]/page.tsx (params not prerendered)');
  const doc = lines.at(-1)!.match(/\((.*docs\/REFERENCE\.md)#instant-taps\)$/)?.[1];
  assert.ok(doc);
  assert.match(fs.readFileSync(doc, 'utf8'), /^## Instant taps$/m);
  assert.equal(tapWaitLines([]), null);
  // no `next build` output: nothing to tell static from dynamic pages
  assert.equal(await withBuild(null, () => tapWaitRoutes(APP)), null);
});

test('check / doctor: generated paths are ready even when other params can fall back to the server', async () => {
  const page = '/team/[member]';
  const waits = await withBuild({
    'server/app-paths-manifest.json': { '/(site)/team/[member]/page': 'x.js' },
    'prerender-manifest.json': {
      routes: { '/team/ann': { srcRoute: page }, '/team/sam': { srcRoute: page } },
      dynamicRoutes: { [page]: { fallback: null } },
    },
  }, () => tapWaitRoutes(APP));
  assert.deepEqual(waits, []);
  assert.equal(tapWaitLines(waits), null);
});

test('check / doctor: an ancestor loading.tsx that does not wrap the last segment does not count (the hint\'s rule)', async () => {
  // the skeptic's repro: app/loading.tsx only; a tap from /orders to /orders/1 swaps [id] (depth 2), which the root
  // loading.tsx (depth 0) does not wrap, so the list stays until /orders/[id] has rendered
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-tap-waits-app-'));
  const file = (f: string) => { fs.mkdirSync(path.dirname(path.join(app, f)), { recursive: true }); fs.writeFileSync(path.join(app, f), 'export default function X() { return null; }\n'); };
  ['app/layout.tsx', 'app/page.tsx', 'app/loading.tsx', 'app/orders/page.tsx', 'app/orders/[id]/page.tsx', 'app/news/page.tsx',
    'app/news/[id]/page.tsx', 'app/news/loading.tsx'].forEach(file);
  fs.mkdirSync(path.join(app, 'node_modules')); // routing loads next.config through `next`
  fs.symlinkSync(fileURLToPath(new URL('../../../../../node_modules/next', import.meta.url)), path.join(app, 'node_modules', 'next'));
  try {
    const manifests = {
      'server/app-paths-manifest.json': { '/page': 'x', '/orders/page': 'x', '/orders/[id]/page': 'x', '/news/page': 'x', '/news/[id]/page': 'x' },
      'prerender-manifest.json': { routes: { '/': { srcRoute: '/' } }, dynamicRoutes: {} },
    };
    // /orders (depth-1 page: the root loading.tsx wraps the swap from /) and /news/[id] (news/loading.tsx) are wrapped
    assert.deepEqual(await withBuild(manifests, () => tapWaitRoutes(app)), [{ page: '/orders/[id]', file: 'app/orders/[id]/page.tsx', kind: 'dynamic' }]);
    const tap = { route: '/orders/1', page: '/orders/[id]', segments: ['orders', '[id]'], depth: 2, ms: 1500 };
    assert.match(tapWaitHint(app, tap)!.message, /Add app\/orders\/\[id\]\/loading\.tsx/);
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

test('dev: the overlay hint for a tap that waited, unless a loading.tsx wraps the swapped segment', () => {
  const item = { route: '/shop/a/b', page: '/shop/[category]/[item]', segments: ['shop', '[category]', '[item]'], ms: 812.4 };
  // shop/loading.tsx (depth 1) wraps a swap at depth 2 (another category), not one at depth 3 (another item)
  assert.equal(tapWaitHint(APP, { ...item, depth: 2 }), null);
  const hint = tapWaitHint(APP, { ...item, depth: 3 })!;
  assert.equal(hint.title, 'A tap waited 812 ms on /shop/[category]/[item]');
  assert.match(hint.message, /docs\/REFERENCE\.md#instant-taps$/);
  assert.match(hint.message, /Add app\/shop\/\[category\]\/\[item\]\/loading\.tsx/);
  // route groups stay in the suggested path; a URL no page matches says nothing
  assert.match(tapWaitHint(APP, { route: '/team', page: '/team', segments: ['(site)', 'team'], depth: 1, ms: 400 })!.message, /app\/\(site\)\/team\/loading\.tsx/);
  assert.equal(tapWaitHint(APP, { route: '/nope', ms: 900 }), null);
});
