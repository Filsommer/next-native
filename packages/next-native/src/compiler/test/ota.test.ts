// OTA by deployment (compiler/ota.ts, SPEC §15): what makes a server-only redeploy download nothing.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildBundle, bundleStyles } from '../bundle.ts';
import { buildIslands, islandsEntry } from '../islands.ts';
import { cssHrefs, deploymentNeutral, staticRoutes, stripDpl } from '../next-output.ts';
import { binaryNext, nextMinor } from '../next-version.ts';
import { blobName, clientActions, clientHashes, deploymentInfo, deploymentUpdates, filesTable, publishDeployment, publishPrerenders } from '../ota.ts';
import { serverReferenceStub } from '../server-actions.ts';
import { fixtureProblem } from './fixtures.ts';

const SHOP = fileURLToPath(new URL('../../../../../examples/shop/', import.meta.url));
const FIXTURE_APP = fileURLToPath(new URL('../test-fixtures/app/', import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nn-ota-'));

test('stripDpl: Next\'s ?dpl= leaves asset urls and CSS byte-identical across deployments', () => {
  assert.equal(stripDpl('url(/_next/static/media/a.woff2?dpl=dpl_a)'), 'url(/_next/static/media/a.woff2)');
  assert.equal(stripDpl('/x.png?dpl=dpl_a&w=3'), '/x.png?w=3');
  assert.equal(stripDpl('/x.png?w=3&dpl=dpl_a'), '/x.png?w=3');
  assert.equal(stripDpl('/x.png?w=3&dpl=dpl_a&q=1'), '/x.png?w=3&q=1');
  assert.equal(stripDpl('no query'), 'no query');
  assert.deepEqual(cssHrefs(':HL["/_next/static/chunks/a.css?dpl=dpl_a","style"]\n2:{"rel":"stylesheet","href":"/_next/static/chunks/b.css?dpl=dpl_a"}'),
    ['/_next/static/chunks/a.css', '/_next/static/chunks/b.css']);
});

test('deploymentNeutral: a page a redeploy did not change is the same bytes (build id, ?dpl=), sized rows untouched', () => {
  const page = (id: string, dpl: string) => {
    const text = `:b "b":"${id}" ?dpl=${dpl}\nhé`;
    return Buffer.from(`#1:"$Sreact.fragment"\n2:I[1,["/_next/static/chunks/a.js?dpl=${dpl}"],"default"]\n3:T${Buffer.byteLength(text).toString(16)},${text}`
      + `:HL["/a.css?dpl=${dpl}","style"]\n4:X\n0:{"P":null,"c":["",""],"t":["é"],"b":"${id}"}\n5:C\n`);
  };
  const neutral = (id: string, dpl: string) => deploymentNeutral(page(id, dpl), id, false, dpl);
  // the text row keeps its bytes (and its length): equal only when the text is
  const text = (id: string, dpl: string) => `3:T${Buffer.byteLength(`:b "b":"${id}" ?dpl=${dpl}\nhé`).toString(16)},:b "b":"${id}" ?dpl=${dpl}\nhé`;
  assert.equal(neutral('key_a', 'dpl_a').toString(), `#1:"$Sreact.fragment"\n2:I[1,["/_next/static/chunks/a.js"],"default"]\n${text('key_a', 'dpl_a')}`
    + ':HL["/a.css","style"]\n4:X\n0:{"P":null,"c":["",""],"t":["é"],"b":""}\n5:C\n');
  const plain = (id: string) => deploymentNeutral(Buffer.from(`1:"x"\n0:{"b":"${id}"}\n`), id, true).toString();
  assert.equal(plain('a'), plain('b'));
  assert.equal(plain('a'), '~1:"x"\n0:{"b":""}\n');
  // only the deployment's own id: a page's text or links with another ?dpl= keep it
  const own = Buffer.from('1:["https://x.test/a?dpl=user_text&b=1 and /y?dpl=abc","/z.js?dpl=dpl_a&v=2","/w.css?dpl=dpl_a"]\n0:{"b":"k"}\n');
  assert.equal(deploymentNeutral(own, 'k', false, 'dpl_a').toString(), '1:["https://x.test/a?dpl=user_text&b=1 and /y?dpl=abc","/z.js?v=2","/w.css"]\n0:{"b":""}\n');
  assert.equal(deploymentNeutral(own, 'k').toString(), own.toString().replace('"b":"k"', '"b":""'));
});

test('publishPrerenders: the pages a release build embeds, as blobs of the published deployment (both of Next\'s layouts)', async () => {
  const project = tmp(), next = path.join(project, '.next');
  for (const d of ['app', 'app/shop']) fs.mkdirSync(path.join(project, d), { recursive: true });
  fs.writeFileSync(path.join(project, 'next-native.config.json'), JSON.stringify({ name: 'T', bake: ['/chat'] }));
  fs.writeFileSync(path.join(project, 'package.json'), '{"name":"t"}');
  fs.symlinkSync(fileURLToPath(new URL('../../../../../node_modules', import.meta.url)), path.join(project, 'node_modules'));
  const build = (key: string, adapter: boolean, chat = 'chat') => {
    fs.rmSync(next, { recursive: true, force: true });
    const at = (route: string) => adapter ? path.join(next, 'server/route-cache/APP_PAGE', Buffer.from(route).toString('hex').padEnd(64, '0'), '$') : path.join(next, 'server/app');
    const put = (route: string, rel: string, body: string) => {
      const f = path.join(at(route), rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, body);
    };
    put('/', 'index.rsc', `#1:"home"\n0:{"b":"${key}"}\n`);
    put('/chat', 'chat.segments/_full.segment.rsc', `1:"${chat}"\n0:{"b":"${key}"}\n`);
    put('/other', 'other.rsc', `#1:"other"\n0:{"b":"${key}"}\n`);
    fs.mkdirSync(path.join(next, 'static/nn', key), { recursive: true });
    fs.mkdirSync(path.join(next, 'static/nn/b'), { recursive: true });
    fs.writeFileSync(path.join(next, 'BUILD_ID'), key);
    fs.writeFileSync(path.join(next, 'prerender-manifest.json'), JSON.stringify({ routes: {
      '/': { dataRoute: '/index.rsc', srcRoute: '/' }, '/chat': { dataRoute: '/chat.rsc', srcRoute: '/chat' }, '/other': { dataRoute: '/other.rsc', srcRoute: '/other' } }, dynamicRoutes: {} }));
    fs.writeFileSync(path.join(next, 'routes-manifest.json'), JSON.stringify({ redirects: [], rewrites: { beforeFiles: [], afterFiles: [], fallback: [] } }));
    fs.writeFileSync(path.join(next, 'static/nn', key, 'ios.json'), JSON.stringify({ v: 2, deployment: key, files: {}, routes: {}, routing: { pages: [] } }));
  };
  const publish = async (key: string) => {
    const r = await publishPrerenders({ projectDir: project, platform: 'ios', key });
    return { r, pages: JSON.parse(fs.readFileSync(path.join(next, 'static/nn', key, 'ios.json'), 'utf8')).prerenders as Record<string, string> };
  };
  build('key_a', false);
  assert.deepEqual(staticRoutes(project).map((r) => r.route), ['/', '/chat', '/other']);
  const a = await publish('key_a');
  assert.deepEqual(Object.keys(a.pages), ['/', '/chat']);
  assert.equal(a.r.written, 2);
  assert.equal(fs.readFileSync(path.join(next, 'static/nn/b', a.pages['/chat']), 'utf8'), '~1:"chat"\n0:{"b":""}\n');
  for (const [page, blob] of Object.entries(a.pages)) assert.equal(blob, blobName(fs.readFileSync(path.join(next, 'static/nn/b', blob)), 'x.txt'), page);
  // which URLs the server decides (bundled-page-no-tree-request): the compile-time manifest knows none, so an adopted deployment
  // would take a proxied page for its link's answer. The proxy's matchers as Next gives them to its client; of a conditional
  // rule only the built-in pages it matches, never the rule
  const read = () => JSON.parse(fs.readFileSync(path.join(next, 'static/nn/key_c/ios.json'), 'utf8')).routing;
  build('key_c', false);
  fs.writeFileSync(path.join(next, 'static/nn/key_c/ios.json'), JSON.stringify({ v: 2, deployment: 'key_c', files: {}, routes: {}, routing: { pages: [{ page: '/', segments: [] }, { page: '/chat', segments: ['chat'] }], serverRules: ['^/secret'] } }));
  for (const d of ['', 'chat']) fs.mkdirSync(path.join(project, 'app', d), { recursive: true });
  fs.writeFileSync(path.join(project, 'app/page.tsx'), ''); fs.writeFileSync(path.join(project, 'app/chat/page.tsx'), '');
  fs.writeFileSync(path.join(next, 'server/functions-config-manifest.json'), JSON.stringify({ functions: { '/_middleware': { matchers: [{ regexp: '^/admin$' }] } } }));
  fs.writeFileSync(path.join(next, 'routes-manifest.json'), JSON.stringify({ redirects: [], rewrites: { afterFiles: [], fallback: [],
    beforeFiles: [{ source: '/:p(chat|secret)', destination: '/internal', regex: '^/(chat|secret)(?:/)?$', has: [{ type: 'cookie', key: 'beta' }] }] } }));
  await publish('key_c');
  assert.deepEqual(read().serverRules, ['^/admin$', '^/chat(?:/)?$']);
  assert.deepEqual(read().pages, [{ page: '/', segments: [] }, { page: '/chat', segments: ['chat'], revalidate: true }]);
  build('key_b', true, 'chat 2'); // Vercel's layout (an adapter), one page changed: only its blob does
  const b = await publish('key_b');
  assert.equal(b.pages['/'], a.pages['/']);
  assert.notEqual(b.pages['/chat'], a.pages['/chat']);
  // a page the app's proxy runs on is not published: its blob would be public (a proxy matcher leaves _next/static out),
  // whatever the proxy does at the page's URL (an auth redirect). Node runtime (functions-config) and edge (middleware-manifest)
  const proxy = (where: 'node' | 'edge', regexp: string, basePath?: string) => {
    const blobs = path.join(next, 'static/nn/b');
    fs.rmSync(blobs, { recursive: true, force: true });
    fs.mkdirSync(blobs, { recursive: true });
    const matchers = [{ regexp, originalSource: '' }];
    if (where === 'node') fs.writeFileSync(path.join(next, 'server/functions-config-manifest.json'), JSON.stringify({ version: 1, functions: { '/_middleware': { runtime: 'nodejs', matchers } } }));
    else fs.writeFileSync(path.join(next, 'server/middleware-manifest.json'), JSON.stringify({ version: 3, middleware: { '/': { matchers } }, functions: {} }));
    if (basePath) fs.writeFileSync(path.join(next, 'routes-manifest.json'), JSON.stringify({ basePath, redirects: [], rewrites: { beforeFiles: [], afterFiles: [], fallback: [] } }));
  };
  // Next's recommended matcher: every page
  proxy('node', '^(?:\\/(_next\\/data\\/[^/]{1,}))?(?:\\/((?!api|_next\\/static|_next\\/image|favicon.ico).*))(\\.json|\\.rsc|\\.segments\\/.+\\.segment\\.rsc)?[\\/#\\?]?$');
  const all = await publish('key_b');
  assert.deepEqual(all.pages, {});
  assert.equal(all.r.proxied, 2);
  assert.deepEqual(fs.readdirSync(path.join(next, 'static/nn/b')), []);
  build('key_c', false);
  proxy('edge', '^(?:\\/(_next\\/data\\/[^/]{1,}))?\\/chat(\\.json)?[\\/#\\?]?$'); // matcher: ['/chat']
  const chat = await publish('key_c');
  assert.deepEqual(Object.keys(chat.pages), ['/']);
  assert.equal(chat.r.proxied, 1);
  build('key_d', false);
  proxy('node', '^\\/base\\/chat[\\/#\\?]?$', '/base'); // with a basePath, the matchers carry it
  assert.deepEqual(Object.keys((await publish('key_d')).pages), ['/']);
});

test('the style table and fonts are the same with and without a deploymentId (fonts were dropped with ?dpl=)', async () => {
  const project = tmp();
  fs.mkdirSync(path.join(project, '.next/static/chunks'), { recursive: true });
  fs.mkdirSync(path.join(project, '.next/static/media'), { recursive: true });
  fs.writeFileSync(path.join(project, '.next/static/media/inter.woff2'), Buffer.from('wOF2-fake-font'));
  const css = (q: string) => `@font-face{font-family:Inter;src:url(/_next/static/media/inter.woff2${q}) format("woff2")}.p-4{padding:1rem}`;
  const tables: string[] = [];
  for (const q of ['', '?dpl=dpl_a', '?dpl=dpl_b']) {
    fs.writeFileSync(path.join(project, '.next/static/chunks/a.css'), css(q));
    const out = tmp();
    const r = await bundleStyles({ projectDir: project, outDir: out, hrefs: ['/_next/static/chunks/a.css'], release: true });
    assert.equal(r.fonts, 1, `font of ${q || 'no query'}`);
    assert.ok(fs.existsSync(path.join(out, 'fonts/inter.woff2')));
    tables.push(fs.readFileSync(path.join(out, 'styles.json'), 'utf8'));
  }
  assert.equal(tables[1], tables[0]);
  assert.equal(tables[2], tables[0]);
});

test('Server Actions by key: the stub names the action, never this build\'s id', () => {
  const stub = serverReferenceStub('[project]/app/actions.ts', ['addToCart', 'default'], {}, '/rt/actions.js');
  assert.match(stub, /export const addToCart = \/\* @__PURE__ \*\/ createServerReference\("\[project\]\/app\/actions\.ts#addToCart"\);/);
  assert.match(stub, /export default \/\* @__PURE__ \*\/ createServerReference\("\[project\]\/app\/actions\.ts#default"\);/);
});

test('security-review: the manifest publishes only the Server Actions client code names (Next keeps the others\' ids out of every client bundle)', () => {
  const project = tmp();
  fs.mkdirSync(path.join(project, '.next/server'), { recursive: true });
  const entry = (filename: string, exportedName: string) => ({ workers: { 'app/page': { moduleId: 1, async: false } }, layer: {}, filename, exportedName });
  fs.writeFileSync(path.join(project, '.next/server/server-reference-manifest.json'), JSON.stringify({ node: {
    '40aaaa': entry('app/actions.ts', 'addToCart'), // a client component imports it
    '40bbbb': entry('app/form-actions.ts', 'sendForm'), // a web island imports it
    '40cccc': entry('app/admin/page.tsx', '$$RSC_SERVER_ACTION_0'), // inline action of a server component
    '40dddd': entry('app/blog/posts.ts', '$$RSC_SERVER_CACHE_0'), // a 'use cache' function
    '40eeee': entry('app/actions.ts', 'deleteUser'), // exported, only server components pass it
  }, edge: {} }));
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'islands/app'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'web'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'islands.js'), 'startRuntime(registry);');
  fs.writeFileSync(path.join(dir, 'islands/app/cart.tsx.js'), 'const a=createServerReference("[project]/app/actions.ts#addToCart");');
  fs.writeFileSync(path.join(dir, 'web/islands.js'), "const s=(...a)=>globalThis.__nnWebAction?globalThis.__nnWebAction('[project]/app/form-actions.ts#sendForm',a):0;");
  const routing = { pages: [], redirects: [], rewrites: { beforeFiles: [], afterFiles: [], fallback: [] } };
  const info = deploymentInfo({ projectDir: project, dir, key: 'k1', pinnable: false, routing });
  assert.deepEqual(info.actions, { '[project]/app/actions.ts#addToCart': '40aaaa', '[project]/app/form-actions.ts#sendForm': '40bbbb' });
  // a key that only prefixes another is not named by it
  assert.deepEqual(clientActions(dir, filesTable(dir), { '[project]/app/actions.ts#addTo': '40ffff' }), {});
});

test('clientActions: a key with non-ASCII characters is found in ASCII-only chunks (\\uXXXX escapes, security-review F3)', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'islands.js'), [
    'createServerReference("[project]/app/caf\\u00E9/actions.ts#save");', // release chunks: codegen.asciiOnly
    "createServerReference('[project]/app/caf\\xE9/actions.ts#like');",
    'createServerReference(`[project]/app/\\u{1F600}/a.ts#sauv\\u00E9`);', // astral (ES2015 escape) + non-ASCII export
    'createServerReference("[project]/app/\\uD83D\\uDE00/b.ts#x");', // astral as a surrogate pair
    'createServerReference("[project]/app/it\\"s/c.ts#y");',
  ].join('\n'));
  const all = { '[project]/app/café/actions.ts#save': '60aa', '[project]/app/café/actions.ts#like': '40bb', '[project]/app/café/actions.ts#stamp': '60cc',
    '[project]/app/😀/a.ts#sauvé': '40dd', '[project]/app/😀/b.ts#x': '40ee', '[project]/app/it"s/c.ts#y': '40ff' };
  const { '[project]/app/café/actions.ts#stamp': _, ...named } = all;
  assert.deepEqual(clientActions(dir, filesTable(dir), all), named);
});

test('a real release islands build in app/café/ publishes the actions its islands call (security-review F3)', async () => {
  const dir = tmp();
  fs.symlinkSync(fileURLToPath(new URL('../../../../../node_modules', import.meta.url)), path.join(dir, 'node_modules'));
  const forms = fileURLToPath(new URL('forms/app/', import.meta.url));
  fs.mkdirSync(path.join(dir, 'app/café'), { recursive: true });
  for (const f of fs.readdirSync(forms)) fs.copyFileSync(path.join(forms, f), path.join(dir, 'app/café', f));
  fs.mkdirSync(path.join(dir, '.next/server'), { recursive: true });
  const e = (exportedName: string) => ({ workers: {}, layer: {}, filename: 'app/café/actions.ts', exportedName });
  fs.writeFileSync(path.join(dir, '.next/server/server-reference-manifest.json'),
    JSON.stringify({ node: { '60aaaa': e('save'), '40bbbb': e('like'), '60cccc': e('stamp') }, edge: {} }));
  const out = path.join(dir, 'out');
  const r = await buildIslands({ projectDir: dir, outFile: path.join(out, 'islands.js'), mode: 'release', loading: 'lazy', platform: 'ios', deployment: true });
  assert.ok(r.ok, r.error);
  const routing = { pages: [], redirects: [], rewrites: { beforeFiles: [], afterFiles: [], fallback: [] } };
  const info = deploymentInfo({ projectDir: dir, dir: out, key: 'k1', pinnable: false, registry: r.registry, routing });
  // forms.tsx imports save + like (stamp only a server component would pass)
  assert.deepEqual(Object.keys(info.actions).sort(), ['[project]/app/café/actions.ts#like', '[project]/app/café/actions.ts#save']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a deployment build\'s islands.js takes the registry and id map from the shell', () => {
  const root = fs.realpathSync(FIXTURE_APP);
  const data = islandsEntry(FIXTURE_APP, root, 'release', [], 'split', 'islands', true);
  assert.match(data.code, /const deployment = __nnHost\.deployment\(\);/);
  assert.doesNotMatch(data.code, /idMap: \{/);
  for (const key of data.modules) assert.ok(!data.code.includes(JSON.stringify(key)), `${key} is data, not code`);
  assert.ok(data.modules.every((k) => data.chunkOf?.[k]?.startsWith('islands/')), 'every module has its chunk');
  const code = islandsEntry(FIXTURE_APP, root, 'release', [], 'split', 'islands').code;
  assert.match(code, /idMap: \{/);
  assert.doesNotMatch(code, /__nnHost\.deployment/);
});

test('files table: deployment files only, named by content', () => {
  const dir = tmp();
  for (const [f, text] of Object.entries({ 'islands.js': 'a', 'islands/app/x.tsx.js': 'b', 'styles.json': '{}', 'fonts/a.woff2': 'f',
    'web/index.html': 'h', 'routes/index.rsc': 'r', 'public/a.png': 'p', 'manifest.json': '{}', 'module-map.json': '{}' })) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  const files = filesTable(dir);
  assert.deepEqual(Object.keys(files), ['fonts/a.woff2', 'islands.js', 'islands/app/x.tsx.js', 'module-map.json', 'styles.json', 'web/index.html']);
  assert.equal(files['islands.js'], 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb.js'); // sha256("a"), all of it
  assert.equal(blobName(Buffer.from('a'), 'x.js'), files['islands.js']);
});

test('client hashes (Q20): a page\'s hash covers its chunks, what they require transitively, the runtime and the style table', () => {
  const write = (dir: string, files: Record<string, string>) => {
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), text);
    }
    return clientHashes(dir, filesTable(dir), { '[project]/app/a.tsx': 'islands/app/a.tsx.js', '[project]/app/b.tsx': 'islands/app/b.tsx.js',
      '[project]/components/toast.tsx': 'islands/components/toast.tsx.js', '[project]/app/modal.tsx': 'islands/app/modal.tsx.js' },
    [{ page: '/', modules: ['[project]/app/a.tsx', '[project]/components/toast.tsx'] },
      { page: '/b', modules: ['[project]/app/b.tsx', '[project]/node_modules/next/link.js'] },
      { page: '/(.)photo/[id]', modules: ['[project]/app/modal.tsx'] }]); // an intercepting route (a modal's screen)
  };
  const files = { 'islands.js': 'require("./islands/shared/react.js")', 'islands/next-native/actions.js': 'require("../shared/actions.js")',
    'islands/shared/actions.js': 'a', 'islands/shared/react.js': 'r', 'islands/app/a.tsx.js': 'require("../shared/util.js")',
    'islands/shared/util.js': 'require("./deep.js")', 'islands/shared/deep.js': 'd', 'islands/app/b.tsx.js': 'b',
    'islands/components/toast.tsx.js': 'require("../shared/toast.js")', 'islands/shared/toast.js': 't', 'styles.json': '{}',
    'islands/app/modal.tsx.js': 'm', 'module-map.json': '{}' };
  const base = write(tmp(), files);
  assert.deepEqual(Object.keys(base).sort(), ['*', '/', '/(.)photo/[id]', '/b']);
  const changed = (edit: Record<string, string>) => {
    const h = write(tmp(), { ...files, ...edit });
    return Object.keys(base).filter((k) => h[k] !== base[k]).sort();
  };
  assert.deepEqual(changed({ 'islands/shared/deep.js': 'd2' }), ['*', '/'], 'a chunk two requires away');
  assert.deepEqual(changed({ 'islands/shared/toast.js': 't2' }), ['*', '/'], 'shared code of a layout\'s client component');
  assert.deepEqual(changed({ 'islands/app/b.tsx.js': 'b2' }), ['*', '/b']);
  // the post-merge review's m4: only a modal's client code changed (OverlayModal's new prop), no page of the route table
  assert.deepEqual(changed({ 'islands/app/modal.tsx.js': 'm2' }), ['*', '/(.)photo/[id]'], 'an intercepting route\'s own chunk');
  assert.deepEqual(changed({ 'styles.json': '{"x":1}' }), ['*', '/', '/(.)photo/[id]', '/b'], 'the style table: every page');
  assert.deepEqual(changed({ 'islands/shared/actions.js': 'a2' }), ['*', '/', '/(.)photo/[id]', '/b'], 'the runtime\'s chunks: every page');
  assert.deepEqual(changed({ 'islands/shared/react.js': 'r2' }), ['*', '/', '/(.)photo/[id]', '/b']);
  assert.deepEqual(changed({ 'module-map.json': '{"1":{}}' }), [], 'Flight ids: not client code');
});

// Needs `next build` of examples/shop with withNextNative (its next.config): the hook published this build's files with
// the framework's code of that moment, so the build must be newer than that code (fixtures.ts: else "precondition: …").
for (const platform of ['ios', 'android'] as const) test(`the Shop: the published ${platform} deployment is the embedded bundle's, file for file`, async (t) => {
  const problem = fixtureProblem('shop-build');
  assert.ok(!problem, problem!);
  const key = fs.readFileSync(path.join(SHOP, '.next/BUILD_ID'), 'utf8').trim();
  const dist = path.join(SHOP, '.next');
  const manifest = path.join(dist, 'static/nn', key, `${platform}.json`);
  const original = fs.readFileSync(manifest, 'utf8');
  const published = JSON.parse(original);
  assert.ok(published.prerenders?.['/'], 'rebuild the Shop fixture with npm run build -w examples/shop to include its pages');
  assert.equal(published.platform, platform);
  assert.equal(published.deployment, key);
  assert.equal(published.pinnable, false);
  // the embedded manifest's shape (one decoder in the app), without prerendered payloads; the module map is a blob
  assert.equal(published.mode, 'release');
  assert.deepEqual(published.routes, {});
  assert.equal(published.moduleMap, 'module-map.json');
  const moduleMap = JSON.parse(fs.readFileSync(path.join(SHOP, '.next/static/nn/b', published.files['module-map.json']), 'utf8'));
  // every island the payloads can name has a chunk under the same key (the Shop's module root is the workspace, so both
  // are "[project]/examples/shop/…": a config the CLI could not load once dropped that prefix from the registry)
  const islands = Object.values<{ path: string; builtin: string | null; internal: string | null }>(moduleMap)
    .filter((r) => !r.builtin && !r.internal && !r.path.includes('/node_modules/next/')).map((r) => r.path); // Next's own: native
  assert.ok(islands.length > 10);
  for (const key of islands) assert.ok(published.registry[key], `${key} has a chunk`);
  for (const blob of Object.values<string>(published.files)) assert.ok(fs.existsSync(path.join(SHOP, '.next/static/nn/b', blob)), blob);
  const out = tmp();
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const embedded = (await buildBundle({ projectDir: SHOP, outDir: out, mode: 'release', platform })).manifest;
  assert.equal(embedded.deployment, key);
  assert.deepEqual(embedded.files, published.files);
  assert.deepEqual(embedded.registry, published.registry);
  assert.deepEqual(embedded.actions, published.actions);
  // security-review: of the Shop's five actions, only server components pass changeQuantity (cart-tab.tsx; its id reaches
  // a client only in a Flight payload, Next's client chunks have it nowhere): no chunk names it, the manifest omits it
  assert.deepEqual(Object.keys(published.actions).map((k) => k.split('#')[1]).sort(), ['addToCart', 'placeOrder', 'quickAdd', 'saveAccount']);
  for (const blob of Object.values<string>(published.files)) {
    if (blob.endsWith('.js')) assert.doesNotMatch(fs.readFileSync(path.join(SHOP, '.next/static/nn/b', blob), 'utf8'), /#changeQuantity\b/, blob);
  }
  assert.deepEqual(embedded.client, published.client);
  // the Next releases the binary reads (next-version-skew-guard): the supported minors, only in the embedded manifest
  assert.deepEqual(embedded.nextSupported, binaryNext(embedded.next));
  assert.ok(embedded.nextSupported!.length >= 2 && embedded.nextSupported!.includes(nextMinor(embedded.next!)!), `${embedded.nextSupported} reads its own ${embedded.next}`);
  assert.equal((published as { nextSupported?: unknown }).nextSupported, undefined, 'a deployment never says what a binary reads');
  // The first publish step replaces the manifest before the second adds the pages. Run both on a private
  // copy so a failure in either step cannot change the Shop build used by other tests or by a running app.
  const distDir = path.join(out, 'dist');
  fs.cpSync(dist, distDir, { recursive: true, filter: (src) => src !== path.join(dist, 'cache') });
  const options = { projectDir: SHOP, distDir, key, platform };
  const again = await publishDeployment({ ...options, pinnable: false });
  assert.equal(again.written, 0);
  assert.deepEqual(again.manifest.files, published.files);
  const pages = await publishPrerenders(options);
  assert.equal(pages.written, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(again.file, 'utf8')).prerenders, published.prerenders);
  assert.equal(fs.readFileSync(manifest, 'utf8'), original);
});

test('deploymentUpdates: requiredBefore from the config (kept by later deploys) and NEXT_NATIVE_UPDATE_REQUIRED (this build)', () => {
  const base = { graceWeeks: 8, resumeMinutes: 30, minimumBuild: {} };
  const warnings: string[] = [];
  const warn = (m: string) => warnings.push(m);
  const at = Date.parse('2026-12-02T10:00:00Z');
  assert.deepEqual(deploymentUpdates(base, at, {}, warn), base, 'nothing required');
  assert.equal(deploymentUpdates({ ...base, requiredBefore: '2026-12-01T12:00:00Z' }, at, {}, warn).requiredBefore, Date.parse('2026-12-01T12:00:00Z'));
  assert.equal(deploymentUpdates({ ...base, requiredBefore: 1234 }, at, {}, warn).requiredBefore, 1234);
  assert.equal(deploymentUpdates(base, at, { NEXT_NATIVE_UPDATE_REQUIRED: '1' }, warn).requiredBefore, at, 'every older deployment');
  assert.equal(deploymentUpdates(base, at, { NEXT_NATIVE_UPDATE_REQUIRED: '0' }, warn).requiredBefore, undefined);
  // the later of the two
  assert.equal(deploymentUpdates({ ...base, requiredBefore: '2027-01-01' }, at, { NEXT_NATIVE_UPDATE_REQUIRED: 'true' }, warn).requiredBefore, Date.parse('2027-01-01'));
  assert.deepEqual(warnings, []);
  assert.equal(deploymentUpdates({ ...base, requiredBefore: 'yesterday' }, at, {}, warn).requiredBefore, undefined);
  assert.equal(warnings.length, 1);
  assert.equal(deploymentUpdates({ ...base, prompt: false }, at, {}, warn).prompt, false);
  // firstLaunch + firstLaunchTimeout validation
  const w2: string[] = [];
  const warn2 = (m: string) => w2.push(m);
  assert.equal(deploymentUpdates({ ...base, firstLaunch: 'require-latest', firstLaunchTimeout: 8000 }, at, {}, warn2).firstLaunch, 'require-latest');
  assert.equal(deploymentUpdates({ ...base, firstLaunch: 'embedded', firstLaunchTimeout: 0 }, at, {}, warn2).firstLaunchTimeout, 0);
  assert.deepEqual(w2, []);
  const bad = deploymentUpdates({ ...base, firstLaunch: 'bogus' as never, firstLaunchTimeout: -5 }, at, {}, warn2);
  assert.equal(bad.firstLaunch, undefined);
  assert.equal(bad.firstLaunchTimeout, undefined);
  assert.equal(w2.length, 2);
});
