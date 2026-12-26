// ota-deployment-embeds: `build --server-deployment` embeds the deployment the server runs (its published files and
// pages) in place of this machine's, and withNextNative's adapter lists what is published after the prerendering for
// the host's adapter (Vercel's).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { Manifest } from '../../compiler/bundle.ts';
import { blobName, filesTable } from '../../compiler/ota.ts';
import { embedServerDeployment } from '../server-env.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-server-deployment-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const write = (file: string, data: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };

test('build --server-deployment: the bundle has the server\'s files and pages, the app\'s own fields stay', async () => {
  const blobs: Record<string, string> = {};
  const blob = (file: string, text: string) => { const n = blobName(Buffer.from(text), file); blobs[n] = text; return n; };
  const published: Record<string, unknown> = {
    v: 2, mode: 'release', deployment: 'server_key', buildId: 'server_key', pinnable: false, runtime: { abi: 1, minAbi: 1 }, publicHash: 'pub', initialRoute: '/',
    files: { 'islands.js': blob('islands.js', 'theirs'), 'islands/new.js': blob('new.js', 'new chunk'), 'styles.json': blob('styles.json', '{}'), 'module-map.json': blob('m.json', '{"theirs":1}') },
    prerenders: { '/': blob('p.txt', '#home'), '/big': blob('p.txt', 'x'.repeat(70_000)), '/shop/[id]': blob('p.txt', '~shell') },
    routes: {}, routing: { pages: [{ page: '/' }], rewrites: null },
  };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url!, 'http://x');
    if (u.pathname === '/_next/static/nn/server_key/android.json') return res.end(JSON.stringify(published));
    const name = u.pathname.replace('/_next/static/nn/b/', '');
    if (name in blobs) return res.end(blobs[name]);
    if (req.headers['next-router-segment-prefetch'] === '/_tree') return res.setHeader('content-type', 'text/x-component'), res.end('0:{"b":"server_key"}\n');
    res.statusCode = 404; res.end();
  });
  // Match the request address. On macOS a wildcard socket can share a loopback fixture's port.
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  after(() => server.close());
  const serverUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const projectDir = path.join(tmp, 'app'), dir = path.join(tmp, 'bundle');
  write(path.join(projectDir, 'package.json'), '{"name":"app"}');
  const ours = () => {
    fs.rmSync(dir, { recursive: true, force: true });
    for (const [f, t] of Object.entries({ 'islands.js': 'ours', 'islands/old.js': 'old', 'styles.json': '{"o":1}', 'module-map.json': '{}', 'routes/index.rsc': '#ours', 'routes/gone.rsc': '#gone', 'public/a.png': 'png' })) write(path.join(dir, f), t);
    return { v: 2, mode: 'release', deployment: 'mac_key', buildId: 'mac_key', publicHash: 'pub', files: filesTable(dir), routes: { '/': 'routes/index.rsc' }, serverUrl, app: { name: 'A', bundleId: 'b' },
      bench: null, launchSnapshot: true, prefetch: { links: false, tabs: true }, staticExport: null, basePath: null,
      routing: { pages: [{ page: '/', loadingState: { from: '/', depth: 1 } }, { page: '/x', loadingState: { from: '/gone', depth: 1 } }], rewrites: 'ours' } } as unknown as Manifest;
  };
  const o = { projectDir, dir, serverUrl, initialRoute: '/', platform: 'android' as const };
  const r = await embedServerDeployment({ ...o, manifest: ours() });
  assert.deepEqual([r.key, r.files, r.pages], ['server_key', 4, 3]);
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as Manifest;
  assert.equal(m.deployment, 'server_key');
  assert.deepEqual(filesTable(dir), m.files); // the bundle's files are what its manifest says, nothing of ours left
  assert.deepEqual(m.prerenders, published.prerenders);
  assert.deepEqual(m.routes, { '/': 'routes/index.rsc', '/big': 'routes/big.rscz', '/shop/[id]': 'routes/shop/[id].rsc' });
  assert.equal(fs.readFileSync(path.join(dir, 'routes/shop/[id].rsc'), 'utf8'), '~shell');
  assert.ok(!fs.existsSync(path.join(dir, 'routes/gone.rsc')) && fs.existsSync(path.join(dir, 'public/a.png')));
  assert.deepEqual(m.prefetch, { links: false, tabs: true }, "next-native.config.json's prefetch is the app's");
  assert.deepEqual([m.app.name, m.launchSnapshot, m.serverUrl, (m.routing as unknown as { rewrites: string }).rewrites], ['A', true, serverUrl, 'ours']);
  assert.deepEqual(m.routing.pages.map((p) => p.loadingState?.from), ['/', undefined]); // (no page of it embedded)

  // refused, the bundle untouched: another public/, a deployment without pages, a damaged blob, no server
  const refused = async (what: RegExp, change: () => () => void, over = {}) => {
    const undo = change(), manifest = ours();
    await assert.rejects(embedServerDeployment({ ...o, ...over, manifest }), what);
    assert.equal(fs.readFileSync(path.join(dir, 'islands.js'), 'utf8'), 'ours');
    undo();
  };
  const set = (k: string, v: unknown) => () => { const was = published[k]; published[k] = v; return () => { published[k] = was; }; };
  await refused(/public\/ here is not the one/, set('publicHash', 'other'));
  await refused(/published no pages/, set('prerenders', undefined));
  await refused(/runtime ABI 9/, set('runtime', { abi: 9, minAbi: 9 }));
  await refused(/does not match its name/, () => { const n = (published.prerenders as Record<string, string>)['/'], was = blobs[n]; blobs[n] = 'cut'; return () => { blobs[n] = was; }; });
  await refused(/needs "serverUrl"/, () => () => {}, { serverUrl: null });
});

test('withNextNative runs the host\'s adapter, with the files published after the prerendering on its list', async () => {
  const inner = path.join(tmp, 'host-adapter.cjs');
  fs.writeFileSync(inner, 'module.exports = { name: "host", modifyConfig: (c) => ({ ...c, host: true }), onBuildComplete: async (ctx) => { globalThis.__hostSaw = ctx.outputs.staticFiles.map((f) => f.pathname + " " + require("fs").existsSync(f.filePath)); } };');
  const { withNextNative } = (await import('../../next.cjs')).default;
  const adapter = (await import('../../next-adapter.cjs' as string)).default;
  const was = process.env.NEXT_ADAPTER_PATH;
  assert.equal('adapterPath' in withNextNative({}), was !== undefined); // none of the host's: none here (it moves Next's prerenders)
  process.env.NEXT_ADAPTER_PATH = inner;
  try {
    const config = withNextNative({}) as { adapterPath: string };
    assert.equal(fs.realpathSync(config.adapterPath), fs.realpathSync(path.join(import.meta.dirname, '../../next-adapter.cjs')));
    withNextNative(config as object); // (wrapped again: still the host's)
    assert.equal(process.env.__NN_ADAPTER_PATH, inner);
    assert.deepEqual(await adapter.modifyConfig({ a: 1 }, {}), { a: 1, host: true });
    const distDir = path.join(tmp, 'dist');
    write(path.join(distDir, 'static/nn/b/old.js'), 'x');
    adapter.publishPrerenders = () => write(path.join(distDir, 'static/nn/b/page.txt'), 'page');
    await adapter.onBuildComplete({ distDir, config: { basePath: '/docs' }, outputs: { staticFiles: [{ pathname: '/docs/_next/static/nn/b/old.js', filePath: path.join(distDir, 'static/nn/b/old.js') }] } });
    assert.deepEqual((globalThis as { __hostSaw?: string[] }).__hostSaw, ['/docs/_next/static/nn/b/old.js true', '/docs/_next/static/nn/b/page.txt true']);
  } finally {
    adapter.publishPrerenders = null;
    delete process.env.__NN_ADAPTER_PATH;
    if (was === undefined) delete process.env.NEXT_ADAPTER_PATH; else process.env.NEXT_ADAPTER_PATH = was;
  }
});
