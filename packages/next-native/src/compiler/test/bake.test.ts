// next-native.config.json `bake`: which statically prerendered routes a release bundle embeds (no `next build` needed;
// bundle.test.ts builds the demo with it).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bakePolicy, bakeSummary, defaultBake, selectBaked } from '../index.ts';
import type { StaticRoute } from '../next-output.ts';

const route = (route: string, page = route, partial?: true): StaticRoute =>
  ({ route, page, file: `/next/server/app${route}.rsc`, bundlePath: `routes${route}.rsc`, ...(partial ? { partial } : {}) });
const STATICS = [
  route('/', '/', true), route('/_not-found'), route('/about'), route('/blog/[slug]', '/blog/[slug]', true),
  route('/blog/a', '/blog/[slug]'), route('/blog/b', '/blog/[slug]'), route('/search', '/search', true),
];
const select = (bake: Parameters<typeof selectBaked>[1]['bake'], o: { platform?: 'ios' | 'android'; initialRoute?: string } = {}) => {
  const warnings: string[] = [];
  const r = selectBaked(STATICS, { bake, initialRoute: o.initialRoute ?? '/', loadingFrom: ['/blog/a'], platform: o.platform ?? 'ios', warn: (m) => warnings.push(m) });
  return { pages: r.pages.map((p) => p.route), loading: r.loading.map((p) => p.route), warnings };
};

test('launch: the launch route, the 404 page and a page per loading state, on iOS and Android', () => {
  assert.deepEqual(select('launch'), { pages: ['/', '/_not-found'], loading: ['/blog/a'], warnings: [] });
  assert.deepEqual(select('launch', { initialRoute: '/search?tab=1' }), { pages: ['/_not-found', '/search'], loading: ['/blog/a'], warnings: [] });
  // Android reads the route table too (nav/NNRoutes.kt): its loading states and the 404 page
  assert.deepEqual(select('launch', { platform: 'android' }), { pages: ['/', '/_not-found'], loading: ['/blog/a'], warnings: [] });
  // a dynamic launch route has nothing to embed (buildBundle warns that it needs serverUrl)
  assert.deepEqual(select('launch', { initialRoute: '/blog/c' }).pages, ['/_not-found']);
});

test('all, none', () => {
  assert.deepEqual(select('all').pages, STATICS.map((r) => r.route));
  assert.deepEqual(select('all').loading, []);
  assert.deepEqual(select('none'), { pages: [], loading: [], warnings: [] });
  // Android's launch takes a launch route the bundle lacks from the server too (NNLaunch): nothing is embedded
  assert.deepEqual(select('none', { platform: 'android' }), { pages: [], loading: [], warnings: [] });
});

test('shells (E1): the launch route, the 404 page, every static shell and fallback shell, the loading states', () => {
  // '/' and '/search' are static shells (partial), '/blog/[slug]' a fallback shell; '/about' and '/blog/b' complete pages
  assert.deepEqual(select('shells'), { pages: ['/', '/_not-found', '/blog/[slug]', '/search'], loading: ['/blog/a'], warnings: [] });
  assert.deepEqual(select('shells', { platform: 'android' }), select('shells'));
});

test('a list: shells plus these complete pages (E2 per route); unknown entries are reported', () => {
  assert.deepEqual(select(['/about', '/blog/[slug]', '/nope']), {
    pages: ['/', '/_not-found', '/about', '/blog/[slug]', '/blog/a', '/blog/b', '/search'],
    loading: [], // the loading state's page is embedded as a page already
    warnings: ['bake: /nope is not a prerendered path or page pattern; it comes from the server'],
  });
  assert.deepEqual(select(['/about']).pages, ['/', '/_not-found', '/about', '/blog/[slug]', '/search']);
});

test('defaultBake: shells with a server, on iOS and Android; all without one', () => {
  assert.equal(defaultBake('https://shop.example', 'ios'), 'shells');
  assert.equal(defaultBake(null, 'ios'), 'all');
  assert.equal(defaultBake('https://shop.example', 'android'), 'shells');
  assert.equal(defaultBake(undefined, 'android'), 'all');
});

test('bakePolicy validates next-native.config.json', () => {
  const warnings: string[] = [];
  const warn = (m: string) => warnings.push(m);
  assert.equal(bakePolicy(undefined, warn), undefined, 'unset: buildBundle picks shells (with a server) or all');
  for (const p of ['shells', 'launch', 'all', 'none'] as const) assert.equal(bakePolicy(p, warn), p);
  assert.deepEqual(bakePolicy(['/search', '/product/[id]'], warn), ['/search', '/product/[id]']);
  assert.deepEqual(warnings, []);
  assert.equal(bakePolicy('some', warn), undefined);
  assert.equal(bakePolicy(['search'], warn), undefined, 'routes start with /');
  assert.equal(warnings.length, 2);
});

test('bakeSummary', () => {
  assert.equal(
    bakeSummary({ policy: 'launch', pages: ['/', '/_not-found'], loading: ['/blog/a'], fetched: 4, pageBytes: 61_000, images: 3, imageBytes: 1_234_567 }),
    'bake "launch": 2 pages (/, /_not-found) + 1 for loading states, 0.06 MB; 3 images, 1.23 MB; 4 static routes from the server',
  );
  // vela-release-build: the embedded public/ files over 1 MB are named (largest first, as buildBundle sorts them)
  assert.equal(
    bakeSummary({ policy: 'launch', pages: [], loading: [], fetched: 0, pageBytes: 0, images: 24, imageBytes: 17_990_000,
      large: [{ file: 'landing/hero-bg.png', bytes: 5_397_907 }, { file: 'topic_bg.png', bytes: 3_353_079 }] }),
    'bake "launch": 0 pages, 0.00 MB; 24 images, 17.99 MB; 0 static routes from the server\n'
      + '  2 public files over 1 MB (8.75 MB): public/landing/hero-bg.png 5.40 MB, public/topic_bg.png 3.35 MB; the app embeds '
      + 'them as they are (client code or an embedded page names them) and the server\'s next/image resizes them only for the web: '
      + 'smaller files shrink the app',
  );
});

test('referencedPublicFiles: the public files a referenced SVG names (wpt-svg-5: <use> of a file inside a file)', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { referencedPublicFiles } = await import('../next-output.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-public-'));
  const pub = path.join(dir, 'public');
  fs.mkdirSync(path.join(pub, 'icons'), { recursive: true });
  fs.writeFileSync(path.join(pub, 'icons/sprite.svg'), '<svg><symbol id="a"><use href="base.svg#b"/></symbol><image href="/pic.png"/><rect fill="url(data:x)"/></svg>');
  fs.writeFileSync(path.join(pub, 'icons/base.svg'), '<svg><rect id="b"/><use xlink:href="../deep.svg#c"/></svg>');
  fs.writeFileSync(path.join(pub, 'deep.svg'), '<svg><rect id="c"/></svg>');
  fs.writeFileSync(path.join(pub, 'pic.png'), 'x');
  fs.writeFileSync(path.join(pub, 'unused.svg'), '<svg/>');
  try {
    assert.deepEqual(referencedPublicFiles(dir, ['<use href="/icons/sprite.svg#a"/>']).sort(), ['deep.svg', 'icons/base.svg', 'icons/sprite.svg', 'pic.png']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('offline media: infer client filenames within a named directory, never descend or sweep public', async () => {
  const { computedMedia } = await import('../public-media.ts');
  const files = ['photos/a-left-blue.webp', 'photos/a-left-green-2.webp', 'photos/a-right-green.webp',
    'photos/b-left-green.webp', 'photos/old/a-left-green.webp', 'photos/test.json', 'photos/a.svg',
    'clips/intro-pair.mp4', 'clips/intro-pair.jpg', 'clips/intro-full.mp4', 'clips/intro.svg', 'root.png'];
  const chunks = [
    'const photo = (x, y) => `/shop/photos/a-${x}-${y.toLowerCase()}.webp?v=1`;',
    'function clips(item) { const src = "/clips/" + item.id; return () => [src + "-pair.mp4", src + "-pair.jpg"]; }',
    'const icon = "/photos/" + id + ".svg"; const root = "/" + id + ".png";',
    'const unknown = "/photos/" + name; const data = "/photos/" + file + ".json";',
  ];
  assert.deepEqual([...computedMedia(chunks, files, '/shop')].sort(), [
    'clips/intro-pair.jpg', 'clips/intro-pair.mp4', 'photos/a-left-blue.webp',
    'photos/a-left-green-2.webp', 'photos/a-right-green.webp', 'photos/a.svg',
  ]);
  assert.deepEqual([...computedMedia(['const x = `/photos/a-${id}-blue.webp`;'], files)], ['photos/a-left-blue.webp']);
  assert.deepEqual([...computedMedia(['const x = `/photos/${subdir}/a-${id}.webp`;'], files)], []);
  assert.deepEqual([...computedMedia(['const p = "/clips/"; rows.map(p => p + id + "-pair.mp4")'], files)], []);
});

test('offline media: a reassigned filename is no longer its initializer', async () => {
  const { computedMedia } = await import('../public-media.ts');
  const icons = ['icons/day.svg', 'icons/night.svg'];
  const files = [...icons, 'icons/night.png', 'icons/old/day.svg', 'other/night.svg'];
  for (const code of [
    'let icon = "day"; if (night) { icon = "night"; } render("/icons/" + icon + ".svg");',
    'function page(e) { let n = `day`; return e && (n = `night`), `/icons/` + n + `.svg`; }',
    'let icon = "day"; ({icon} = theme); render(`/icons/${icon}.svg`);',
    'let icon = "day"; for (icon of names) render("/icons/" + icon + ".svg");',
  ]) assert.deepEqual([...computedMedia([code], files)], icons, code);
  // A minified local write must not erase a prefix in the outer scope.
  const scoped = 'let p = "/icons/"; function f(p) { p = ""; } render(p + name + ".svg");';
  assert.deepEqual([...computedMedia([scoped], files)], icons);
});

test('offline media: callbacks can observe writes after their definition', async () => {
  const { computedMedia } = await import('../public-media.ts');
  const icons = ['closed/day.svg', 'closed/night.svg'];
  const files = [...icons, 'closed/old/day.svg', 'closed/night.png', 'other/night.svg'];
  for (const code of [
    'let b = "day"; const picture = useCallback(() => "/closed/" + b + ".svg", [night]); if (night) b = "night";',
    'let b = "day"; function picture() { const name = b; return `/closed/${name}.svg`; } ({b} = theme);',
    'let b = "day"; const picture = () => `/closed/${b}.svg`; for (b of names) render(picture());',
  ]) assert.deepEqual([...computedMedia([code], files)], icons, code);
  // A write to a shadowing parameter must not widen the filename pattern.
  const scoped = 'let b = "day"; const picture = () => "/closed/" + b + id + ".svg"; function other(b) { b = ""; }';
  assert.deepEqual([...computedMedia([scoped], files)], ['closed/day.svg']);
  // Keep matches from before a directory change, including an early callback.
  const direct = 'let p = "/closed/"; render(p + id + ".svg"); p = other;';
  const early = 'let p = "/closed/"; const picture = () => p + id + ".svg"; render(picture()); p = other;';
  for (const code of [direct, early]) assert.deepEqual([...computedMedia([code], files)], icons, code);
});

test('only offline chunks expand computed media, including SVG dependencies', async (t) => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { referencedPublicFiles } = await import('../next-output.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-public-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pub = path.join(dir, 'public');
  fs.mkdirSync(path.join(pub, 'icons'), { recursive: true });
  fs.writeFileSync(path.join(pub, 'icons/one.svg'), '<svg><image href="/pic.png"/></svg>');
  fs.writeFileSync(path.join(pub, 'pic.png'), 'x');
  const chunks = ['const src = "/icons/" + name + ".svg"'];
  assert.deepEqual(referencedPublicFiles(dir, chunks), []);
  assert.deepEqual(referencedPublicFiles(dir, chunks, undefined, chunks).sort(), ['icons/one.svg', 'pic.png']);
  fs.writeFileSync(path.join(pub, 'icons/two.svg'), '<svg/>');
  const mixed = ['const initial = "/shop/icons/one.svg?v=2";', ...chunks];
  assert.deepEqual(referencedPublicFiles(dir, mixed, '/shop').sort(), ['icons/one.svg', 'pic.png']);
  assert.deepEqual(referencedPublicFiles(dir, mixed, '/shop', mixed).sort(), ['icons/one.svg', 'icons/two.svg', 'pic.png']);
});

test('offline image imports: include emitted media from client JS and page styles only', async (t) => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { referencedStaticImages } = await import('../next-output.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-import-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const base of ['media', 'immutable/media']) {
    const media = path.join(dir, '.next/static', base);
    fs.mkdirSync(media, { recursive: true });
    for (const name of ['dish.123.webp', 'brand logo.234.png', 'font.123.woff2']) fs.writeFileSync(path.join(media, name), 'x');
  }
  assert.deepEqual(referencedStaticImages(dir, [
    'const photo={src:`/_next/static/media/dish.123.webp`}',
    'url("/shop/_next/static/immutable/media/brand%20logo.234.png")',
    '"/_next/static/media/font.123.woff2" "/_next/static/media/../other.png"',
  ]), ['_next/static/media/dish.123.webp', '_next/static/immutable/media/brand logo.234.png']);
});

test('referencedStaticRouteFiles: only referenced successful static handlers', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { referencedStaticRouteFiles } = await import('../next-output.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-static-media-'));
  fs.mkdirSync(path.join(dir, '.next/server/app/docs'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.next/server/app/docs/agents.md.body'), '# Agents');
  fs.writeFileSync(path.join(dir, '.next/server/app/favicon.ico.body'), 'ico');
  for (const icon of ['icon.svg', 'docs/icon.svg']) fs.writeFileSync(path.join(dir, '.next/server/app', icon + '.body'), '<svg/>');
  fs.writeFileSync(path.join(dir, '.next/prerender-manifest.json'), JSON.stringify({
    routes: {
      '/docs/agents.md': { routeType: 'route', dataRoute: null },
      '/docs/error': { routeType: 'route', initialStatus: 404 },
      '/docs/isr': { routeType: 'route', initialRevalidateSeconds: 30 },
      '/docs/unused': { routeType: 'route' },
      '/favicon.ico': { routeType: 'route', dataRoute: null },
      '/icon.svg': { routeType: 'route', dataRoute: null },
      '/docs/icon.svg': { routeType: 'route', dataRoute: null },
      '/docs': { routeType: 'page', dataRoute: '/docs.rsc' },
    },
  }));
  for (const file of ['error', 'isr', 'unused']) fs.writeFileSync(path.join(dir, '.next/server/app/docs', file + '.body'), file);
  try {
    const routes = referencedStaticRouteFiles(dir, [
      'fetch("/docs/agents.md"), fetch("/docs/error"), fetch("/docs/isr")',
      '<link rel="icon" href="/favicon.ico"/>',
      '<link rel="icon" href="/icon.svg?v=1"/><link rel="icon" href="/docs/icon.svg?v=2"/>',
    ]);
    assert.deepEqual(routes.map((r) => r.route), ['/docs/agents.md', '/docs/icon.svg']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
