import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { format } from 'node:util';
import { after, before, mock, test, type TestContext } from 'node:test';
import { watchMode } from '../../compiler/poll-files.ts';
import { watchSequence } from '../../compiler/test/within.ts';
import type { Compiler } from '../compiler.ts';
import { depsAdded, refusal, startCompanion, type Companion } from '../dev/companion.ts';
import { acceptUpgrade, type WebSocketConnection } from '../dev/ws.ts';
import { devAppKey, loadProject } from '../project.ts';
import { log } from '../util/log.ts';

// The companion's dev log goes to stderr in this file: on stdout, which node --test's child protocol shares, its lines
// broke the reading of this file's results now and then ("Unable to deserialize cloned data": all 14 tests lost;
// nav-transitions, island-viewport-media; merge-check-flakes)
console.log = (...a: unknown[]) => void process.stderr.write(format(...a) + '\n');

// Both the long-lived Webpack companion and the per-test Turbopack companions
// need the same watch backend. NN_WATCH_POLLING=0 exercises them with OS events.
watchSequence();
// Observe the same OS watcher as the companion, without opening another stream.
const watches = mock.method(fs, 'watch');
after(() => watches.mock.restore());

// A fake `next dev`: one route whose payload references a CSS chunk (ETag-aware) and an HMR socket. Like Turbopack,
// it can hold CSS it compiled (`compiled`) until the page is requested, and end every page request with a `built`.
const cssHref = '/_next/static/chunks/%5Broot-of-the-server%5D__x._.css';
let css = '.a{color:red}';
let compiled: string | null = null;
let builtOnRequest = false;
// a chunk an edit added to the route (a CSS file it now imports): named by the payload from then on
const extraHref = '/_next/static/chunks/extra._.css';
let extraChunk = false;
const hmrClients: WebSocketConnection[] = [];
// Turbopack (`turbopack`): a client is told so when it connects, may subscribe to a chunk, and gets a `turbopack-message`
// for it when the chunk's CSS changes (`updateChunk`); the chunk file then has it with no page request
const subscriptions = new Map<WebSocketConnection, Set<string>>();
const updateChunk = (next: string) => {
  css = next;
  const path = decodeURIComponent(cssHref).slice('/_next/'.length);
  for (const [c, paths] of subscriptions) if (paths.has(path)) c.send({ type: 'turbopack-message', data: [{ resource: { path, headers: null }, type: 'restart' }] });
};
// A delayed Webpack refresh must not count as a Turbopack page request.
function fakeNext(turbopack = false) {
  const next = Object.assign(http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    if (url.pathname === '/' && url.search === '?_rsc' && req.headers.rsc === '1') {
      next.pageRequests++;
      if (compiled !== null) [css, compiled] = [compiled, null];
      if (builtOnRequest) setTimeout(() => { for (const c of hmrClients) c.send({ type: 'built' }); }, 1);
      return res.writeHead(200, { 'content-type': 'text/x-component' }).end(`:HL["${cssHref}","style"]\n${extraChunk ? `:HL["${extraHref}","style"]\n` : ''}0:{"b":"dev"}\n`);
    }
    if (url.pathname === extraHref) return res.writeHead(200, { 'content-type': 'text/css' }).end('.extra{color:gold}');
    if (url.pathname === cssHref) {
      const etag = `W/"${css.length}-${css}"`;
      if (req.headers['if-none-match'] === etag) return res.writeHead(304).end();
      return res.writeHead(200, { 'content-type': 'text/css', etag }).end(css);
    }
    if (url.pathname === '/_next/static/media/f.woff2') return res.writeHead(200, { 'content-type': 'font/woff2' }).end('FONT');
    res.writeHead(404).end();
  }), { pageRequests: 0 });
  next.on('upgrade', (req, socket, head) => {
    const c = acceptUpgrade(req, socket, head)!;
    hmrClients.push(c);
    if (!turbopack) return;
    subscriptions.set(c, new Set());
    c.on('close', () => subscriptions.delete(c));
    c.on('message', (m) => {
      const msg = JSON.parse(m) as { type: string; path: string };
      if (msg.type === 'turbopack-subscribe') subscriptions.get(c)!.add(msg.path);
    });
    c.send({ type: 'turbopack-connected', data: { sessionId: 1 } });
  });
  return next;
}
const next = fakeNext();

// A stub compiler: records conversions; the islands "build" writes a file and exposes its rebuild and patch hooks.
const conversions: string[][] = [];
let rebuildIslands: (r: { ok: boolean; ms: number; error?: string }) => void = () => {};
let patchIslands: (p: { modules: string[]; code: string; ms: number }) => void = () => {};
const compiler: Pick<Compiler, 'convertStyles' | 'cssHrefs' | 'buildIslands' | 'buildModuleMap' | 'buildRouting' | 'readServerReferences' | 'watchWebIslands' | 'webIslandsCss'> = {
  convertStyles: (inputs, o) => {
    conversions.push(inputs.map((i) => i.css));
    return { table: { css: inputs.map((i) => i.css), font: o?.rewriteUrl?.('/_next/static/media/f.woff2') }, warnings: [] };
  },
  cssHrefs: (payload) => [...payload.matchAll(/:HL\["([^"]+)","style"/g)].map((m) => m[1]),
  buildIslands: async (o) => {
    fs.mkdirSync(path.dirname(o.outFile), { recursive: true });
    fs.writeFileSync(o.outFile, 'globalThis.islands = 1;');
    rebuildIslands = o.onRebuild!;
    patchIslands = o.onPatch!;
    // what the dev engine does: bring the file up to date with the patches before it is served
    return { ok: true, bytes: 23, ms: 1, latest: async () => fs.writeFileSync(o.outFile, `globalThis.islands = ${patches};`),
      // the watch build's answer (compiler islands-dev.ts, tested in compiler/test/dev-first-visit.test.ts)
      ensure: async (id: string) => (id.startsWith('[project]/node_modules/pkg/') ? { present: true } : { present: false, error: `nothing names ${id}` }) };
  },
  buildModuleMap: async () => ({ '1': { path: '[project]/app/x.tsx', builtin: null, internal: null } }),
  buildRouting: () => ({ pages: [{ page: '/', segments: [], layouts: [0], loading: [] }] }),
  readServerReferences: (_dir, mode) => ({ '[project]/app/actions.ts#save': mode === 'dev' ? '40'.padEnd(42, 'a') : 'release' }),
  webIslandsCss: (chunks) => chunks.map((c) => c.css).join('\n'),
  // writes the page, then "rebuilds" whenever the test calls rebuildWeb
  watchWebIslands: (o, onBuild) => {
    const write = (n: number) => {
      fs.mkdirSync(path.join(o.outDir, 'web'), { recursive: true });
      fs.writeFileSync(path.join(o.outDir, 'web/index.html'), `<!doctype html><!-- ${o.modules.map((m) => m.key).join()} build ${n} -->`);
      fs.writeFileSync(path.join(o.outDir, 'web/islands.css'), o.css);
      onBuild({ ok: true, ms: 1 });
    };
    let builds = 0;
    setTimeout(() => write(builds++));
    rebuildWeb = () => write(builds++);
    return { close: async () => {} };
  },
};
let rebuildWeb = () => {};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-companion-'));
fs.mkdirSync(path.join(dir, 'public'));
fs.writeFileSync(path.join(dir, 'public/next.svg'), '<svg/>');
fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ name: 'Test App', ios: { bundleId: 'dev.test' }, updates: { ios: { appStoreId: '1234567890' }, graceWeeks: 2 } }));

let companion: Companion;
let device: WebSocket;
const deviceMessages: { type: string; reqId?: string; method?: string; params?: unknown; modules?: string[]; code?: string; message?: string }[] = [];
let patches = 1;
const get = (p: string) => fetch(companion.origin + p);
const until = async (cond: () => boolean) => {
  for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(cond(), 'condition not reached within 2 s');
};

before(async () => {
  // Start the companion before `next dev` listens, as `dev ios` does: its HMR socket must reconnect.
  await new Promise<void>((r) => next.listen(0, r));
  const port = (next.address() as AddressInfo).port;
  await new Promise((r) => next.close(r));
  companion = await startCompanion({ project: loadProject(dir), nextOrigin: `http://localhost:${port}`, compiler, port: 0, islandsFile: path.join(dir, '.next-native/dev/islands.js') });
  await new Promise<void>((r) => next.listen(port, r));
  device = new WebSocket(`${companion.origin.replace('http', 'ws')}/__nn/ws?role=device&id=sim-1`);
  device.onmessage = (e) => {
    const msg = JSON.parse(e.data as string);
    deviceMessages.push(msg);
    // Behave like the shell's automation channel.
    if (msg.type === 'agent') {
      const result = msg.method === 'screenshot' ? { png: Buffer.from('PNG!').toString('base64') } : { ok: true, echo: msg.params };
      device.send(JSON.stringify(msg.method === 'boom'
        ? { type: 'agent-result', reqId: msg.reqId, ok: false, error: 'kaboom' }
        : { type: 'agent-result', reqId: msg.reqId, ok: true, result }));
    }
  };
  await new Promise((r) => (device.onopen = r));
  device.send(JSON.stringify({ type: 'hello', device: 'iPhone 17 Pro', os: '26.4', app: 'dev.test', route: '/' }));
  await until(() => companion.hub.list()[0]?.device === 'iPhone 17 Pro');
});

after(async () => {
  device.close();
  await companion.close();
  for (const c of hmrClients) c.close();
  next.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('manifest describes the dev bundle', async () => {
  const m = await (await get('/__nn/manifest.json')).json();
  assert.equal(m.mode, 'dev');
  assert.equal(m.islands, 'islands.js');
  assert.deepEqual(m.app, { name: 'Test App', bundleId: 'dev.test' });
  // @next-native/core/app-store's storeUrl() reads the running bundle's updates.ios.appStoreId (NNAppConfig.appStoreId):
  // a dev session has it as a release build does; nothing else of `updates` (OTA and the update gate are release-only)
  assert.deepEqual(m.updates, { ios: { appStoreId: '1234567890' } });
  assert.deepEqual(m.routing.pages.map((p: { page: string }) => p.page), ['/'], 'the route table of the app directory');
});

test('islands, module map, public files and fonts are served', async () => {
  assert.equal(await (await get('/__nn/islands.js')).text(), 'globalThis.islands = 1;');
  assert.equal((await (await get('/__nn/module-map.json')).json())['1'].path, '[project]/app/x.tsx');
  assert.equal(await (await get('/__nn/public/next.svg')).text(), '<svg/>');
  assert.equal((await get('/__nn/public/../next-native.config.json')).status, 404);
  assert.equal(await (await get('/__nn/fonts/f.woff2')).text(), 'FONT');
  assert.deepEqual(await (await get('/__nn/server-references.json')).json(), { '[project]/app/actions.ts#save': '40'.padEnd(42, 'a') });
});

test('bundle files carry their hash as ETag: a shell that has them gets a 304 (a relaunch does not download islands again)', async () => {
  const sha = (body: string) => `"${createHash('sha256').update(body).digest('hex').slice(0, 32)}"`;
  for (const file of ['/__nn/islands.js', '/__nn/module-map.json', '/__nn/manifest.json', '/__nn/styles.json?route=%2F']) {
    const first = await get(file);
    const body = await first.text();
    assert.equal(first.headers.get('etag'), sha(body), file);
    const again = await fetch(companion.origin + file, { headers: { 'if-none-match': sha(body) } });
    assert.equal(again.status, 304, file);
    assert.equal(await again.text(), '');
    assert.equal((await fetch(companion.origin + file, { headers: { 'if-none-match': sha(body + 'x') } })).status, 200, `${file}: other bytes`);
  }
});

test('styles: converted from the payload CSS, cached, and pushed on change after an HMR build', async () => {
  const table = await (await get('/__nn/styles.json')).json();
  assert.deepEqual(table, { css: ['.a{color:red}'], font: 'fonts/f.woff2' });
  await get('/__nn/styles.json');
  assert.equal(conversions.length, 1, 'unchanged CSS is not reconverted');

  await until(() => hmrClients.length > 0);
  for (const c of hmrClients) c.send({ type: 'built' }); // nothing changed: no message
  css = '.a{color:blue}';
  for (const c of hmrClients) c.send({ type: 'serverComponentChanges' });
  await until(() => deviceMessages.some((m) => m.type === 'styles'));
  assert.equal(deviceMessages.filter((m) => m.type === 'styles').length, 1);
  assert.deepEqual((await (await get('/__nn/styles.json')).json()).css, ['.a{color:blue}']);
});

// Send the fake Next compile only after this companion has observed the single save. A second
// fs.watch can restart libuv's shared stream, and seeing an event there doesn't imply styles saw it.
async function saveSource(t: TestContext, c: Companion, file: string, text: string) {
  const edited = t.mock.method(c.styles, 'edited');
  // FSEvents can still deliver the project's creation and config write here.
  // Require the raw name when relying on events alone. Both polling modes
  // compare with a startup snapshot and can see the write without an event.
  const watcher = watches.mock.calls.findLast((call) => call.arguments[0] === path.dirname(file))?.result;
  let observed = watchMode() !== 'events';
  const changed = (_event: string, name: string | Buffer | null) => {
    if (String(name) === path.basename(file)) observed = true;
  };
  watcher?.on('change', changed);
  try {
    fs.writeFileSync(file, text);
    for (const start = Date.now(); !(observed && edited.mock.callCount()) && Date.now() - start < 20_000;)
      await new Promise((r) => setTimeout(r, 10));
    assert.ok(observed && edited.mock.callCount(), `the companion missed the save of ${file}`);
  } finally {
    watcher?.off('change', changed);
  }
}

test('styles: polling survives a symlink loop and still follows valid file links', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-companion-links-'));
  const before = process.env.NN_WATCH_POLLING;
  process.env.NN_WATCH_POLLING = '1';
  let c: Companion | undefined;
  try {
    fs.copyFileSync(path.join(dir, 'next-native.config.json'), path.join(root, 'next-native.config.json'));
    // The target is hidden from the scan. Only the visible link can report its edit.
    const target = path.join(root, '.source');
    fs.writeFileSync(target, 'a {}');
    fs.symlinkSync('.source', path.join(root, 'linked.css'));
    c = await startCompanion({ project: loadProject(root), port: 0, nextOrigin: companion.origin,
      compiler: { ...compiler, basePath: () => new Promise<null>(() => {}), buildIslands: async () => ({ ok: true, bytes: 0, ms: 0 }) },
      islandsFile: path.join(root, '.next-native/islands.js') });
    const edited = t.mock.method(c.styles, 'edited');
    fs.symlinkSync('loop', path.join(root, 'loop'));
    fs.writeFileSync(path.join(root, 'page.tsx'), 'export default function Page() { return null; }');
    await until(() => edited.mock.callCount() === 1);
    fs.writeFileSync(target, 'a { color: red }');
    await until(() => edited.mock.callCount() === 2);
  } finally {
    if (before === undefined) delete process.env.NN_WATCH_POLLING;
    else process.env.NN_WATCH_POLLING = before;
    await c?.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('styles: after an edit, the visited pages are requested (next dev writes their CSS then), without a request loop', async (t) => {
  await until(() => hmrClients.length > 0);
  await (await get('/__nn/styles.json')).text(); // visit the page even when this test runs alone
  const pushes = () => deviceMessages.filter((m) => m.type === 'styles').length;
  const before = pushes();
  // A missed save must not leave the fake server sending the next test a
  // spurious `built` that releases its patch before its CSS arrives.
  t.after(() => { builtOnRequest = false; compiled = null; });
  builtOnRequest = true;
  compiled = '.a{color:green}'; // a class added in a component: compiled, not yet in the chunk file
  for (const c of hmrClients) c.send({ type: 'built' }); // a recompile with no edit: the chunk alone is refetched
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(pushes(), before, 'no edit seen: the page is not requested');
  await saveSource(t, companion, path.join(dir, 'page.tsx'), 'export default function Page() { return null; }');
  for (const c of hmrClients) c.send({ type: 'built' });
  await until(() => pushes() > before);
  assert.deepEqual((await (await get('/__nn/styles.json')).json()).css, ['.a{color:green}']);
  const requests = next.pageRequests;
  await new Promise((r) => setTimeout(r, 1500)); // the page request's own `built` must not request it again
  assert.ok(next.pageRequests - requests <= 1, `${next.pageRequests - requests} page requests after the edit's refresh`);
  assert.equal(pushes(), before + 1);
});

test('islands rebuilds are pushed to devices', async (t) => {
  const lines: string[] = [];
  t.mock.method(log, 'step', (msg: string) => lines.push(msg));
  rebuildIslands({ ok: true, ms: 12 });
  await until(() => deviceMessages.some((m) => m.type === 'islands'));
  assert.ok(lines.includes('islands rebuilt in 12 ms → 1 connected app'));
});

test('Fast Refresh: patches and build errors are pushed; islands.js includes the patches', async () => {
  patches = 2;
  patchIslands({ modules: ['app/x.tsx'], code: 'registerFactory()', ms: 20 });
  await until(() => deviceMessages.some((m) => m.type === 'islands-patch'));
  assert.deepEqual(deviceMessages.find((m) => m.type === 'islands-patch'), { type: 'islands-patch', modules: ['app/x.tsx'], code: 'registerFactory()', url: 'next-native://hot-update-1.js' });
  assert.equal(await (await get('/__nn/islands.js')).text(), 'globalThis.islands = 2;');

  rebuildIslands({ ok: false, ms: 0, error: 'app/x.tsx: Unexpected token' });
  await until(() => deviceMessages.some((m) => m.type === 'islands-error'));
  assert.equal(deviceMessages.find((m) => m.type === 'islands-error')?.message, 'app/x.tsx: Unexpected token');
  patchIslands({ modules: ['app/x.tsx'], code: 'fixed()', ms: 20 });
  await until(() => deviceMessages.some((m) => m.code === 'fixed()'));
  assert.equal((await get('/__nn/islands.js')).status, 200, 'the fix brings islands.js back');
});

test('a rebuild during boot reports the app connection separately from device discovery', async (t) => {
  const lines: string[] = [];
  t.mock.method(log, 'step', (msg: string) => lines.push(msg));
  const send = t.mock.method(companion.hub, 'broadcast', () => 0);
  rebuildIslands({ ok: true, ms: 12 });
  patchIslands({ modules: ['app/x.tsx'], code: 'registerFactory()', ms: 20 });
  await until(() => lines.some((line) => line.startsWith('fast refresh')));
  assert.ok(lines.includes('islands rebuilt in 12 ms · waiting for an app to connect'));
  assert.ok(lines.includes('fast refresh app/x.tsx (20 ms after save) · waiting for an app to connect'));
  send.mock.mockImplementation(() => 2);
  rebuildIslands({ ok: true, ms: 13 });
  assert.ok(lines.includes('islands rebuilt in 13 ms → 2 connected apps'));
});

test('dev-first-visit: a shell asks for a client module its islands lack; the answer waits for the rebuild that adds it', async () => {
  // the dev log's lines are collected, not printed: printed here they broke node --test's reading of this file's
  // results now and then ("Unable to deserialize cloned data")
  const lines: string[] = [], print = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.join(' '));
  try {
    const ask = async (module: string) => (await get(`/__nn/islands/ensure?module=${encodeURIComponent(module)}`)).json();
    assert.deepEqual(await ask('[project]/node_modules/pkg/link.js [app-client] (ecmascript)'), { present: true });
    assert.deepEqual(await ask('[project]/app/gone.tsx'), { present: false, error: 'nothing names [project]/app/gone.tsx' });
    assert.equal((await get('/__nn/islands/ensure')).status, 400);
  } finally {
    console.log = print;
  }
  assert.ok(lines.some((l) => l.includes('a screen waits for [project]/node_modules/pkg/link.js')), lines.join('\n'));
  assert.ok(lines.some((l) => /\[project\]\/app\/gone\.tsx: missing \(nothing names/.test(l)), lines.join('\n'));
});

test('agent relay: devices, calls, errors, screenshot', async () => {
  const devices = await (await get('/__nn/agent/devices')).json();
  assert.equal(devices[0].id, 'sim-1');

  const tap = await fetch(`${companion.origin}/__nn/agent/tap`, { method: 'POST', body: JSON.stringify({ text: 'Open camera' }) });
  assert.deepEqual(await tap.json(), { ok: true, result: { ok: true, echo: { text: 'Open camera' } } });

  const boom = await fetch(`${companion.origin}/__nn/agent/boom`, { method: 'POST' });
  assert.equal(boom.status, 502);
  assert.equal((await boom.json()).error, 'kaboom');

  const missing = await fetch(`${companion.origin}/__nn/agent/tree?device=nope`, { method: 'POST' });
  assert.equal(missing.status, 404);

  const png = await get('/__nn/agent/screenshot.png?scale=0.5');
  assert.equal(png.headers.get('content-type'), 'image/png');
  assert.equal(await png.text(), 'PNG!');
  assert.deepEqual(deviceMessages.find((m) => m.method === 'screenshot')?.params, { scale: 0.5 });
});

// preview-package-smoke: --port P --companion-port P+1 with both taken by other apps: next dev moves to the next free
// port (P+2) but does not listen yet when the companion looks for one; the companion skipped to that same P+2, so next dev
// failed EADDRINUSE three times and the session never started. The companion never takes next dev's port.
test('a busy companion port does not move the companion onto next dev\'s port', async () => {
  const taken = http.createServer();
  await new Promise<void>((r) => taken.listen(0, r));
  const busy = (taken.address() as AddressInfo).port;
  // The next port is intentionally unreserved. Hold HMR until close so its
  // handshake cannot reach another test's listener (e.g. the Hermes CDP agent).
  let release!: () => void;
  const base = new Promise<null>((resolve) => (release = () => resolve(null)));
  let c: Companion | undefined;
  try {
    c = await startCompanion({ project: loadProject(dir), nextOrigin: `http://localhost:${busy + 1}`,
      compiler: { ...compiler, basePath: () => base }, port: busy, islandsFile: path.join(dir, 'ports-islands.js') });
    assert.notEqual(Number(new URL(c.origin).port), busy + 1);
  } finally {
    await c?.close();
    release();
    await new Promise((r) => taken.close(r));
  }
});

// dev-shell-reconnect: a shell closed (killed from the app switcher) or relaunched without the CLI's environment is not
// connected; `next-native reload` then launches the session's shells again, as dev did, and answers once one says hello
test('reload with no shell connected relaunches the session\'s shells; with no launcher it says so', async () => {
  const c = await startCompanion({ project: loadProject(dir), nextOrigin: 'http://localhost:9', compiler, port: 0, islandsFile: path.join(dir, 'relaunch-islands.js') });
  let shell: WebSocket | undefined;
  try {
    const none = await fetch(`${c.origin}/__nn/agent/reload`, { method: 'POST' });
    assert.equal(none.status, 404);
    assert.equal((await none.json()).error, 'no device connected');
    let launches = 0;
    c.hub.launchers.push(async () => {
      launches++;
      shell = new WebSocket(`${c.origin.replace('http', 'ws')}/__nn/ws?role=device&id=sim-2`);
      shell.onopen = () => shell!.send(JSON.stringify({ type: 'hello', device: 'iPhone 17 Pro', app: 'dev.test', route: '/' }));
    });
    const res = await fetch(`${c.origin}/__nn/agent/reload`, { method: 'POST' });
    assert.deepEqual(await res.json(), { ok: true, result: { relaunched: ['iPhone 17 Pro'] } });
    assert.equal(launches, 1);
    // connected now: `reload` goes to the shell, no second launch
    shell!.onmessage = (e) => {
      const m = JSON.parse(e.data as string);
      if (m.type === 'agent') shell!.send(JSON.stringify({ type: 'agent-result', reqId: m.reqId, ok: true, result: { reloaded: m.method } }));
    };
    const again = await fetch(`${c.origin}/__nn/agent/reload`, { method: 'POST' });
    assert.deepEqual(await again.json(), { ok: true, result: { reloaded: 'reload' } });
    assert.equal(launches, 1);
  } finally {
    shell?.close();
    await c.close();
  }
});

// dev-shell-reconnect-fix: a shell remembers the servers of its last session and names its app directory (NN_DEV_APP);
// reopened while another app's session runs on those ports, it is refused (409 with why, no socket, so no agent call
// reaches it) instead of drawing that app's pages under its own id. This app's shell, of another next-native, is served.
test('a shell of another app directory gets 409 and no socket; this app\'s shell is served', async () => {
  const c = await startCompanion({ project: loadProject(dir), nextOrigin: 'http://localhost:9', compiler, port: 0, islandsFile: path.join(dir, 'foreign-islands.js') });
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-other-app-'));
  const open = (app: string) => new Promise<boolean>((resolve) => {
    const ws = new WebSocket(`${c.origin.replace('http', 'ws')}/__nn/ws?role=device&id=sim-${app}&app=${app}`);
    ws.onopen = () => { ws.send(JSON.stringify({ type: 'hello', device: 'iPhone 17 Pro', app: 'dev.test', route: '/' })); resolve(true); };
    ws.onerror = () => resolve(false);
  });
  try {
    const foreign = devAppKey(other, '0.1.0');
    const refused = await fetch(`${c.origin}/__nn/manifest.json`, { headers: { 'X-NN-App': foreign } });
    assert.equal(refused.status, 409);
    assert.match(await refused.text(), /serves another app: .+ \(/);
    assert.equal(await open(foreign), false);
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(c.hub.list(), []);
    const own = devAppKey(dir, '0.0.1+other@2026-01-01'); // this app, another package stamp
    assert.notEqual((await fetch(`${c.origin}/__nn/manifest.json`, { headers: { 'X-NN-App': own } })).status, 409);
    assert.equal(await open(own), true);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(c.hub.list().length, 1);
  } finally {
    fs.rmSync(other, { recursive: true, force: true });
    await c.close();
  }
});

// a raw request (fetch cannot set Host)
function request(p: string, o: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(companion.origin + p, { method: o.method ?? 'GET', headers: o.headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode!, body }));
    });
    req.on('error', reject);
    req.end(o.body);
  });
}

test('web pages cannot drive or read the app: DNS rebinding, cross-site requests and sockets are refused', async () => {
  const port = new URL(companion.origin).port;
  const tapsBefore = deviceMessages.filter((m) => m.method === 'tap').length;
  const csrf = await request('/__nn/agent/tap', { method: 'POST', headers: { 'content-type': 'text/plain', origin: 'http://evil.example', 'sec-fetch-site': 'cross-site' }, body: '{"text":"Delete"}' });
  assert.equal(csrf.status, 403, csrf.body);
  const oldBrowser = await request('/__nn/agent/tap', { method: 'POST', headers: { origin: 'http://evil.example' }, body: '{}' });
  assert.equal(oldBrowser.status, 403, 'Origin alone (no Sec-Fetch-Site) is enough');
  const rebound = await request('/__nn/agent/tree', { method: 'POST', headers: { host: `rebind.evil.example:${port}`, origin: `http://rebind.evil.example:${port}` } });
  assert.equal(rebound.status, 403, rebound.body);
  assert.equal((await request('/__nn/logs', { headers: { host: `rebind.evil.example:${port}` } })).status, 403);
  assert.equal((await request('/__nn/islands.js', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403, 'an <img>/<script> on another site');
  assert.equal(deviceMessages.filter((m) => m.method === 'tap').length, tapsBefore, 'no tap reached the device');
  // what keeps working: the CLI and MCP (Node), the shell (no Origin), a browser tab on the companion itself
  assert.equal((await request('/__nn/agent/devices', { headers: { host: `127.0.0.1:${port}` } })).status, 200);
  assert.equal((await request('/__nn/agent/devices', { headers: { 'sec-fetch-site': 'none' } })).status, 200);
  assert.equal((await request('/__nn/web/index.html', { headers: { origin: 'nn-web://app' } })).status !== 403, true, 'web island pages load their files');
  assert.equal((await request('/__nn/agent/devices', { headers: { origin: 'nn-web://app' } })).status, 403, 'but nothing else');

  const evil = new WebSocket(`${companion.origin.replace('http', 'ws')}/__nn/ws?role=device&id=evil`, { headers: { origin: 'http://evil.example' } } as unknown as string[]);
  const outcome = await new Promise((r) => { evil.onopen = () => r('open'); evil.onerror = () => r('refused'); });
  assert.equal(outcome, 'refused');
  assert.deepEqual(companion.hub.list().map((d) => d.id), ['sim-1']);
});

test('styles.json only converts routes of next dev', async () => {
  for (const route of ['http://127.0.0.1:9/x', '//127.0.0.1:9/x', '/\\127.0.0.1:9/x', 'blog']) {
    assert.equal((await get(`/__nn/styles.json?route=${encodeURIComponent(route)}`)).status, 400, route);
  }
});

test('other machines (dev --device) only load the dev bundle, with the session token', () => {
  const req = (remoteAddress: string, path: string, headers: Record<string, string> = {}) =>
    ({ socket: { remoteAddress }, headers: { host: '192.168.1.5:3101', ...headers }, method: 'GET' }) as unknown as http.IncomingMessage;
  const url = (p: string) => new URL(p, 'http://companion');
  const lan = { token: 't0k3n', host: 'mini.local' };
  const named = { host: 'mini.local:3101' };
  assert.equal(refusal(req('192.168.1.9', '/', named), url('/__nn/ws?token=t0k3n'), lan), null);
  assert.match(refusal(req('192.168.1.9', '/', named), url('/__nn/ws'), lan)!, /needs the session token/);
  assert.match(refusal(req('192.168.1.9', '/', named), url('/__nn/logs?token=t0k3n'), lan)!, /only available on this Mac/);
  assert.match(refusal(req('127.0.0.1', '/', named), url('/__nn/logs'), lan)!, /not allowed/);
  assert.match(refusal(req('192.168.1.9', '/', { host: 'other.local:3101' }), url('/__nn/ws?token=t0k3n'), lan)!, /not allowed/);
  assert.match(refusal(req('192.168.1.9', '/'), url('/__nn/manifest.json'), undefined)!, /only accepts connections from this Mac/);
  assert.equal(refusal(req('192.168.1.9', '/'), url('/__nn/manifest.json?token=t0k3n'), lan), null);
  assert.equal(refusal(req('::ffff:192.168.1.9', '/', { 'x-nn-token': 't0k3n' }), url('/__nn/islands.js'), lan), null);
  assert.match(refusal(req('192.168.1.9', '/'), url('/__nn/manifest.json'), lan)!, /needs the session token/);
  assert.match(refusal(req('192.168.1.9', '/'), url('/__nn/ws?token=t0k3x'), lan)!, /needs the session token/);
  for (const p of ['/__nn/agent/tap', '/__nn/agent/screenshot.png', '/__nn/logs', '/__nn/status']) {
    assert.match(refusal(req('192.168.1.9', p), url(`${p}?token=t0k3n`), lan)!, /only available on this Mac/, p);
    assert.equal(refusal(req('::ffff:127.0.0.1', p, { host: 'localhost:3101' }), url(p), lan), null, p);
  }
});

test('logs: device log messages and pushed lines, filtered by seq', async () => {
  device.send(JSON.stringify({ type: 'log', level: 'error', msg: 'island crashed' }));
  await until(() => companion.logs.since().some((e) => e.msg === 'island crashed'));
  companion.logs.push({ source: 'next', level: 'info', msg: '\x1b[32m✓\x1b[39m Compiled' });
  const { entries } = await (await get('/__nn/logs')).json();
  const [shell, nextLine] = entries.slice(-2);
  assert.deepEqual([shell.source, shell.device, shell.level, shell.msg], ['device', 'iPhone 17 Pro', 'error', 'island crashed']);
  assert.equal(nextLine.msg, '✓ Compiled', 'ANSI codes are stripped');
  assert.deepEqual((await (await get(`/__nn/logs?since=${shell.seq}`)).json()).entries.map((e: { msg: string }) => e.msg), ['✓ Compiled']);
});

test('a server-only app serves islands.js exactly when instrumentation needs it', async () => {
  let instrumentation = false;
  const empty = await startCompanion({
    project: loadProject(dir),
    nextOrigin: 'http://localhost:9',
    compiler: { ...compiler, buildIslands: async (o) => {
      fs.writeFileSync(o.outFile, '');
      return { ok: true, bytes: 0, ms: 0, modules: [], get instrumentation() { return instrumentation; } };
    } },
    port: 0,
    islandsFile: path.join(dir, 'empty-islands.js'),
  });
  try {
    assert.equal((await (await fetch(`${empty.origin}/__nn/manifest.json`)).json()).islands, null);
    assert.equal((await fetch(`${empty.origin}/__nn/islands.js`)).status, 404);
    instrumentation = true;
    const manifest = await (await fetch(`${empty.origin}/__nn/manifest.json`)).json();
    assert.equal(manifest.islands, 'islands.js');
    assert.equal(manifest.instrumentation, true);
    assert.equal((await fetch(`${empty.origin}/__nn/islands.js`)).status, 200);
  } finally {
    await empty.close();
  }
});

// juno-gap-tooling (dev-session-under-load): on a loaded Mac the first islands build takes minutes; the shell's bundle
// request times out (60 s), its error stays up and nothing retried it once the build was done. MAIN: no message.
test('a bundle request the shell gave up on: once its answer is ready, the shells are told to reload', async () => {
  let built: () => void = () => {};
  const done = new Promise<void>((r) => (built = r));
  const c = await startCompanion({
    project: loadProject(dir),
    nextOrigin: 'http://localhost:9',
    compiler: { ...compiler, buildIslands: async (o) => { await done; fs.writeFileSync(o.outFile, 'globalThis.islands = 1;'); return { ok: true, bytes: 23, ms: 1, modules: ['x'] }; } },
    port: 0,
    islandsFile: path.join(dir, 'slow-islands.js'),
  });
  const shell = new WebSocket(`${c.origin.replace('http', 'ws')}/__nn/ws?role=device&id=slow-1`);
  const got: { type: string }[] = [];
  shell.onmessage = (e) => got.push(JSON.parse(e.data as string));
  try {
    await new Promise((r) => (shell.onopen = r));
    // the shell's timeout, shortened: the manifest waits for the islands build
    const gaveUp = await fetch(`${c.origin}/__nn/manifest.json`, { signal: AbortSignal.timeout(150) }).then(() => 'answered', (e: Error) => e.name);
    assert.equal(gaveUp, 'TimeoutError');
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(got, [], 'nothing while the build runs');
    built();
    await until(() => got.length > 0);
    assert.deepEqual(got, [{ type: 'reload' }]);
    // the shell's next request: answered at once; a request that waited for its answer brings no reload
    assert.equal((await (await fetch(`${c.origin}/__nn/manifest.json`)).json()).islands, 'islands.js');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(got.length, 1);
  } finally {
    shell.close();
    await c.close();
  }
});

// dev-first-build-wait skeptic: a shell asking with X-NN-Wait that leaves during the 1 s wait (killed, relaunched by
// dev) got its 202 written to a closed request, and the rule above took it for the ready answer: `manifest.json is
// ready … → reload` while the build ran. Such a shell never gives up: its abandoned request brings no reload.
test('a shell asking with X-NN-Wait that leaves mid-wait: no reload, neither at its 202 nor when the build ends', async () => {
  let built: () => void = () => {};
  const done = new Promise<void>((r) => (built = r));
  const c = await startCompanion({
    project: loadProject(dir),
    nextOrigin: 'http://localhost:9',
    compiler: { ...compiler, buildIslands: async (o) => { await done; fs.writeFileSync(o.outFile, 'globalThis.islands = 1;'); return { ok: true, bytes: 23, ms: 1, modules: ['x'] }; } },
    port: 0,
    islandsFile: path.join(dir, 'left-islands.js'),
  });
  const shell = new WebSocket(`${c.origin.replace('http', 'ws')}/__nn/ws?role=device&id=left-1`);
  const got: { type: string }[] = [];
  shell.onmessage = (e) => got.push(JSON.parse(e.data as string));
  try {
    await new Promise((r) => (shell.onopen = r));
    const left = await fetch(`${c.origin}/__nn/manifest.json`, { headers: { 'X-NN-Wait': 'progress' }, signal: AbortSignal.timeout(200) }).then(() => 'answered', (e: Error) => e.name);
    assert.equal(left, 'TimeoutError');
    await new Promise((r) => setTimeout(r, 1300)); // past the 1 s wait: the 202 is written
    assert.deepEqual(got, [], 'no reload at the 202');
    built();
    assert.equal((await (await fetch(`${c.origin}/__nn/manifest.json`)).json()).islands, 'islands.js');
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(got, [], 'no reload when the build ends');
  } finally {
    built(); // (a failed check: the held build would keep close() waiting)
    shell.close();
    await c.close();
  }
});

test('a big app\'s first build: a shell asking with X-NN-Wait gets 202s saying what is built, then the answer; others wait (dev-first-build-wait)', async () => {
  let built: () => void = () => {};
  const done = new Promise<void>((r) => (built = r));
  // next dev's render of the route: as slow as the test says
  let rendered: () => void = () => {};
  const render = new Promise<void>((r) => (rendered = r));
  const slowNext = http.createServer(async (_req, res) => {
    await render;
    res.writeHead(200, { 'content-type': 'text/x-component' }).end('0:{"b":"dev"}\n');
  });
  await new Promise<void>((r) => slowNext.listen(0, r));
  const c = await startCompanion({
    project: loadProject(dir),
    nextOrigin: `http://localhost:${(slowNext.address() as AddressInfo).port}`,
    compiler: { ...compiler, buildIslands: async (o) => {
      for (const id of ['a', 'b', 'a']) o.onModule?.(id); // (an id the second pass parses again counts once)
      await done;
      fs.writeFileSync(o.outFile, 'globalThis.islands = 1;');
      return { ok: true, bytes: 23, ms: 1, modules: ['x'] };
    } },
    port: 0,
    islandsFile: path.join(dir, 'wait-islands.js'),
  });
  const ask = (p: string) => fetch(`${c.origin}/__nn/${p}`, { headers: { 'X-NN-Wait': 'progress' } });
  try {
    const t0 = performance.now();
    const first = await ask('manifest.json');
    assert.equal(first.status, 202);
    assert.match((await first.json()).wait, /^Building your app… \d+ s · 2 modules$/);
    assert.ok(performance.now() - t0 >= 900, 'held a second before the 202');
    const plain = fetch(`${c.origin}/__nn/manifest.json`); // (no header: waits, as before)
    const second = ask('manifest.json'); // the shell's next ask takes the answer the moment it is ready
    await new Promise((r) => setTimeout(r, 100));
    built();
    const answer = await second;
    assert.equal(answer.status, 200);
    assert.equal((await answer.json()).islands, 'islands.js');
    assert.equal((await (await plain).json()).islands, 'islands.js');
    // the style table waits for next dev's first render of the route
    const styled = await ask('styles.json?route=%2F');
    assert.equal(styled.status, 202);
    assert.match((await styled.json()).wait, /^Building your app… \d+ s · Next\.js renders \/$/);
    rendered();
    const table = await ask('styles.json?route=%2F');
    assert.equal(table.status, 200);
    assert.ok(table.headers.get('etag'));
  } finally {
    rendered();
    await c.close();
    slowNext.close();
  }
});

test('the style table\'s first read of the launch route takes the CLI\'s warm-up payload: no second render by next dev (dev-first-build-wait)', async () => {
  const asked: string[] = [];
  const own = http.createServer((req, res) => {
    asked.push(req.url!);
    res.writeHead(req.url === '/x.css' ? 200 : 404, { 'content-type': 'text/css' }).end('.w{color:teal}');
  });
  await new Promise<void>((r) => own.listen(0, r));
  const warm = { path: '/', status: 200, contentType: 'text/x-component', body: ':HL["/x.css","style"]\n0:{"b":"dev"}\n' };
  const c = await startCompanion({ project: loadProject(dir), nextOrigin: `http://localhost:${(own.address() as AddressInfo).port}`, compiler, port: 0,
    islandsFile: path.join(dir, '.next-native/dev/seed-islands.js'), firstPayload: Promise.resolve(warm) });
  try {
    const table = await (await fetch(`${c.origin}/__nn/styles.json?route=%2F`)).json();
    assert.deepEqual(table.css, ['.w{color:teal}'], 'the warm-up payload\'s chunk');
    assert.deepEqual(asked.filter((u) => !u.startsWith('/_next/')), ['/x.css'], 'next dev was not asked for / again');
  } finally {
    await c.close();
    own.close();
  }
});

test('the style table reads a route with the shell\'s cookies: a page behind a sign-in has its own CSS, not the sign-in page\'s (edge-logged-in)', async () => {
  const asked: { url: string; cookie: string }[] = [];
  // signed out, /account redirects to /login (Edge's proxy); signed in, it names its own chunk
  const own = http.createServer((req, res) => {
    asked.push({ url: req.url!, cookie: req.headers.cookie ?? '' });
    const signedIn = /(^|; )session=ok(;|$)/.test(req.headers.cookie ?? '');
    if (req.url!.startsWith('/account?')) {
      if (!signedIn) return void res.writeHead(307, { location: '/login?from=%2Faccount' }).end();
      return void res.writeHead(200, { 'content-type': 'text/x-component' }).end(':HL["/account.css","style"]\n0:{"b":"dev"}\n');
    }
    if (req.url!.startsWith('/login?')) return void res.writeHead(200, { 'content-type': 'text/x-component' }).end(':HL["/login.css","style"]\n0:{"b":"dev"}\n');
    res.writeHead(200, { 'content-type': 'text/css' }).end(req.url === '/account.css' ? '.dock{color:teal}' : '.form{color:red}');
  });
  await new Promise<void>((r) => own.listen(0, r));
  // the warm-up asked without cookies: its answer is not the signed-in shell's
  const warm = { path: '/account', status: 200, contentType: 'text/x-component', body: ':HL["/login.css","style"]\n0:{"b":"dev"}\n' };
  const c = await startCompanion({ project: loadProject(dir), nextOrigin: `http://localhost:${(own.address() as AddressInfo).port}`, compiler, port: 0,
    islandsFile: path.join(dir, '.next-native/dev/cookie-islands.js'), firstPayload: Promise.resolve(warm) });
  const table = async (cookie?: string) =>
    (await (await fetch(`${c.origin}/__nn/styles.json?route=%2Faccount`, { headers: cookie ? { cookie } : {} })).json()).css as string[];
  try {
    assert.ok((await table('session=ok; theme=dark')).includes('.dock{color:teal}'), 'the signed-in page\'s chunk');
    assert.ok(asked.some((a) => a.url.startsWith('/account?') && a.cookie === 'session=ok; theme=dark'), 'next dev got the shell\'s cookies');
    // the same cookies again: no second render; signed out and in again: read again
    const reads = () => asked.filter((a) => a.url.startsWith('/account?')).length;
    const before = reads();
    await table('session=ok; theme=dark');
    assert.equal(reads(), before, 'same cookies: the route is not read again');
    await table();
    assert.equal(reads(), before + 1, 'other cookies (signed out): read again');
  } finally {
    await c.close();
    own.close();
  }
});

test('the style table has the sheets of next/dynamic imports next dev lists for a page, after the route\'s own (edge-logged-in)', async () => {
  // Edge's phone workspace: `dynamic(() => import('foldable-workspace'), { ssr: false })` imports foldable-workspace.css;
  // the payload names no such chunk (Chrome links it when the import loads): next dev lists it in the page's
  // react-loadable-manifest.json, beside its client reference manifest, as next build does
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-companion-loadable-'));
  fs.cpSync(dir, proj, { recursive: true, filter: (s) => !s.includes(`${path.sep}.next`) && !s.includes('.next-native') });
  const page = path.join(proj, '.next/dev/server/app/(app)/workspace/[id]/page');
  fs.mkdirSync(page, { recursive: true });
  fs.writeFileSync(page + '_client-reference-manifest.js', 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n'
    + 'globalThis.__RSC_MANIFEST["/(app)/workspace/[id]/page"] = {"clientModules":{},"entryCSSFiles":{},"entryJSFiles":{"[project]/app/(app)/workspace/[id]/page":["static/chunks/page.js"]}};\n');
  fs.writeFileSync(path.join(page, 'react-loadable-manifest.json'), JSON.stringify({
    '[project]/components/foldable-workspace.tsx [app-client] (ecmascript, next/dynamic entry)': { id: 1, files: ['static/chunks/foldable.js', 'static/chunks/foldable.css'] },
  }));
  // a `next build` before: its root manifest names release chunks next dev does not serve
  fs.writeFileSync(path.join(proj, '.next/react-loadable-manifest.json'), JSON.stringify({ x: { id: 2, files: ['static/chunks/release-only.css'] } }));
  const asked: string[] = [];
  const own = http.createServer((req, res) => {
    asked.push(req.url!);
    if (req.url!.startsWith('/workspace/w1?')) return void res.writeHead(200, { 'content-type': 'text/x-component' }).end(':HL["/_next/static/chunks/app.css","style"]\n0:{"b":"dev"}\n');
    if (req.url === '/_next/static/chunks/app.css') return void res.writeHead(200, { 'content-type': 'text/css' }).end('.shell{color:red}');
    if (req.url === '/_next/static/chunks/foldable.css') return void res.writeHead(200, { 'content-type': 'text/css' }).end('.foldable-workspace{display:grid}');
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => own.listen(0, r));
  const { devLoadableCssHrefs } = await import('../../compiler/next-output.ts');
  const c = await startCompanion({ project: loadProject(proj), nextOrigin: `http://localhost:${(own.address() as AddressInfo).port}`,
    compiler: { ...compiler, devLoadableCssHrefs }, port: 0, islandsFile: path.join(proj, '.next-native/dev/loadable-islands.js') });
  try {
    const css = (await (await fetch(`${c.origin}/__nn/styles.json?route=%2Fworkspace%2Fw1`)).json()).css as string[];
    assert.deepEqual(css, ['.shell{color:red}', '.foldable-workspace{display:grid}'], 'the route\'s sheet, then the import\'s');
    assert.ok(!asked.includes('/_next/static/chunks/release-only.css'), 'not an earlier next build\'s');
  } finally {
    await c.close();
    own.close();
    fs.rmSync(proj, { recursive: true, force: true });
  }
});

test('close() ends every socket: a shell that stays connected, and one that reconnects while the CLI stops', { timeout: 10_000 }, async (t) => {
  let islandsClosing: () => void = () => {};
  const c = await startCompanion({
    project: loadProject(dir),
    nextOrigin: 'http://localhost:9',
    // the islands engine takes a moment to stop, as Rolldown's does: a shell's reconnect lands in that window
    compiler: { ...compiler, buildIslands: async (o) => (fs.writeFileSync(o.outFile, ''), {
      ok: true, bytes: 0, ms: 0, modules: [], close: () => new Promise<void>((r) => { islandsClosing(); setTimeout(r, 150); }) }) },
    port: 0,
    islandsFile: path.join(dir, 'close-islands.js'),
  });
  const url = `${c.origin.replace('http', 'ws')}/__nn/ws?role=device&id=`;
  let closing = false;
  let late: WebSocket | undefined;
  const staying = new WebSocket(url + 'stay');
  // An unsuccessful first connection used to strand the test and leave its server listening.
  t.after(async () => {
    staying.close();
    late?.close();
    if (!closing) await c.close();
  });
  await new Promise<void>((resolve, reject) => {
    staying.onopen = () => resolve();
    staying.onerror = () => reject(new Error('the initial shell could not connect to ' + c.origin));
  });
  const ended = new Promise((r) => (staying.onclose = r));
  let lateOpened = false;
  let lateRefused: Promise<unknown> | undefined;
  islandsClosing = () => {
    late = new WebSocket(url + 'late');
    late.onopen = () => (lateOpened = true);
    lateRefused = new Promise((r) => { late!.onerror = r; late!.onclose = r; }); // undici reports a refusal as an error only
  };
  closing = true;
  const done = await Promise.race([c.close().then(() => 'closed'), new Promise((r) => setTimeout(() => r('timeout'), 3000))]);
  assert.equal(done, 'closed', 'close() resolves although sockets were open');
  await ended;
  assert.ok(late && lateRefused, 'a socket tried to connect while closing');
  await lateRefused;
  assert.equal(lateOpened, false, 'no socket opens while closing');
});

test('web islands: the manifest lists them, /__nn/web/ serves their page, rebuilds tell devices', async () => {
  const web = [{ key: '[project]/app/chart.tsx', file: path.join(dir, 'app/chart.tsx'), reason: 'use web', why: 'use web' }];
  const c = await startCompanion({
    project: loadProject(dir),
    nextOrigin: 'http://localhost:9',
    compiler: { ...compiler, buildIslands: async (o) => (fs.writeFileSync(o.outFile, '/* islands */'), { ok: true, bytes: 13, ms: 0, modules: ['[project]/app/x.tsx'], web }) },
    port: 0,
    islandsFile: path.join(dir, 'web-test-islands.js'),
  });
  const shell = new WebSocket(`${c.origin.replace('http', 'ws')}/__nn/ws?role=device&id=web-1`);
  const received: string[] = [];
  shell.onmessage = (e) => received.push(JSON.parse(e.data as string).type);
  try {
    await new Promise((r) => (shell.onopen = r));
    assert.deepEqual((await (await fetch(`${c.origin}/__nn/manifest.json`)).json()).web, { preload: 'lazy', modules: { '[project]/app/chart.tsx': 'use web' } });
    const page = await fetch(`${c.origin}/__nn/web/index.html`);
    assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.match(await page.text(), /\[project\]\/app\/chart\.tsx build 0/);
    assert.equal((await fetch(`${c.origin}/__nn/web/missing.js`)).status, 404);
    assert.equal(received.length, 0, 'the first build is not a change');
    rebuildWeb();
    await until(() => received.includes('web'));
    assert.match(await (await fetch(`${c.origin}/__nn/web/index.html`)).text(), /build 1/);
  } finally {
    shell.close();
    await c.close();
  }
});

test('web islands: their page builds from the DOM scan, while the islands bundle builds, not on the first request after it (dev-island-latency)', async () => {
  const web = [{ key: '[project]/app/banner.tsx', file: path.join(dir, 'app/banner.tsx'), reason: 'auto', why: 'auto: app/banner.tsx uses document' }];
  let bundle!: () => void;
  const bundled = new Promise<void>((r) => (bundle = r));
  let pageBuilds = 0;
  const c = await startCompanion({
    project: loadProject(dir),
    nextOrigin: 'http://localhost:9',
    compiler: {
      ...compiler,
      buildIslands: async (o) => {
        o.onWeb?.({ web, webDeps: undefined }); // the scan, then the dev engine's first bundle (held until bundle())
        await bundled;
        fs.writeFileSync(o.outFile, '/* islands */');
        return { ok: true, bytes: 13, ms: 0, modules: ['[project]/app/x.tsx'], web };
      },
      watchWebIslands: (o, onBuild) => (compiler.watchWebIslands(o, (r) => (pageBuilds++, onBuild(r)))),
    },
    port: 0,
    islandsFile: path.join(dir, 'early-web-islands.js'),
  });
  try {
    await until(() => pageBuilds === 1); // no shell asked yet, the bundle not done
    assert.match(fs.readFileSync(path.join(dir, 'web-islands/web/index.html'), 'utf8'), /\[project\]\/app\/banner\.tsx build 0/);
    bundle();
    assert.deepEqual((await (await fetch(`${c.origin}/__nn/manifest.json`)).json()).web?.modules, { '[project]/app/banner.tsx': 'auto: app/banner.tsx uses document' });
    assert.match(await (await fetch(`${c.origin}/__nn/web/index.html`)).text(), /banner\.tsx build 0/);
    assert.equal(pageBuilds, 1, 'the bundle with the same web islands builds no other page');
  } finally {
    await c.close();
  }
});

test('web islands: the same islands given more client modules (a route compiled after the early page): only those keys (dev-island-latency)', () => {
  const banner = [{ key: '[project]/app/banner.tsx', file: '/a/app/banner.tsx', reason: 'auto', why: 'auto' }];
  const none = { deps: {}, locals: {}, client: {} };
  const routed = { deps: {}, locals: {}, client: { '[project]/app/badge.tsx': '/a/app/badge.tsx' } };
  assert.deepEqual(depsAdded(banner, none, banner, routed), ['[project]/app/badge.tsx']);
  assert.equal(depsAdded(banner, routed, banner, none), null, 'a key gone: the whole page');
  assert.equal(depsAdded(banner, none, banner, { ...routed, locals: { '/a/app/x.tsx': ['X'] } }), null, 'new locals: the whole page');
  assert.equal(depsAdded(banner, none, [...banner, { ...banner[0], key: '[project]/app/map.tsx' }], routed), null, 'another island set');
  assert.equal(depsAdded(banner, routed, banner, routed), null);
});

test('web islands: a new web island as an islands patch: `web` names it, the other islands keep their pages (dev-dom-modules)', async () => {
  const chart = { key: '[project]/app/chart.tsx', file: path.join(dir, 'app/chart.tsx'), reason: 'use web', why: 'use web' };
  const map = { key: '[project]/app/map.tsx', file: path.join(dir, 'app/map.tsx'), reason: 'auto', why: 'auto: app/map.tsx uses document' };
  let web = [chart];
  let patched: (r: { ms: number; modules: string[] }) => void = () => {};
  const c = await startCompanion({
    project: loadProject(dir),
    nextOrigin: 'http://localhost:9',
    compiler: { ...compiler, buildIslands: async (o) => {
      fs.writeFileSync(o.outFile, '/* islands */');
      patched = o.onPatched!;
      return { ok: true, bytes: 13, ms: 0, modules: ['[project]/app/x.tsx'], get web() { return web; } };
    } },
    port: 0,
    islandsFile: path.join(dir, 'web-added-islands.js'),
  });
  const shell = new WebSocket(`${c.origin.replace('http', 'ws')}/__nn/ws?role=device&id=web-2`);
  const received: { type: string; modules?: string[] }[] = [];
  shell.onmessage = (e) => received.push(JSON.parse(e.data as string));
  try {
    await new Promise((r) => (shell.onopen = r));
    await fetch(`${c.origin}/__nn/web/index.html`); // the page's first build
    web = [chart, map];
    patched({ ms: 1, modules: ['[project]/app/x.tsx', map.key] });
    await until(() => received.some((m) => m.type === 'web'));
    assert.deepEqual(received.filter((m) => m.type === 'web'), [{ type: 'web', modules: [map.key] }]);
    // island-page-white-flash: the shells hear first that the page is being built for map.tsx (a held push naming it
    // waits), then that the build ended
    const pending = () => received.filter((m) => m.type === 'web' || m.type === 'web-pending');
    await until(() => pending().length >= 3);
    assert.deepEqual(pending(), [{ type: 'web-pending', modules: [map.key] }, { type: 'web', modules: [map.key] }, { type: 'web-pending', modules: [] }]);
    assert.match(await (await fetch(`${c.origin}/__nn/web/index.html`)).text(), /map\.tsx/);
    // a set that changed otherwise (a module gone): every island reloads
    web = [map];
    patched({ ms: 1, modules: ['[project]/app/x.tsx', map.key] });
    await until(() => received.filter((m) => m.type === 'web').length === 2);
    assert.deepEqual(received.filter((m) => m.type === 'web')[1], { type: 'web' });
    assert.equal(received.filter((m) => m.type === 'web-pending').length, 2, 'a whole new page: no modules to wait for');
  } finally {
    shell.close();
    await c.close();
  }
});

test('web islands: the CSS chunks of routes styled after the page started reach it', async () => {
  const web = [{ key: '[project]/app/chart.tsx', file: path.join(dir, 'app/chart.tsx'), reason: 'use web', why: 'use web' }];
  const c = await startCompanion({
    project: loadProject(dir),
    nextOrigin: `http://localhost:${(next.address() as AddressInfo).port}`,
    compiler: { ...compiler, buildIslands: async (o) => (fs.writeFileSync(o.outFile, '/* islands */'), { ok: true, bytes: 13, ms: 0, modules: ['[project]/app/x.tsx'], web }) },
    port: 0,
    islandsFile: path.join(dir, 'web-css-islands.js'),
  });
  try {
    await fetch(`${c.origin}/__nn/web/index.html`); // the page builds before any route's styles were requested
    assert.equal(await (await fetch(`${c.origin}/__nn/web/islands.css`)).text(), '');
    await fetch(`${c.origin}/__nn/styles.json?route=/`);
    const sheet = async () => (await fetch(`${c.origin}/__nn/web/islands.css`)).text();
    for (let i = 0; i < 400 && (await sheet()) === ''; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(await sheet(), css);
  } finally {
    await c.close();
  }
});

test('web islands: a route styled while the page\'s first build runs still reaches it (npm-sample-leftovers)', async () => {
  // the real watcher writes islands.css after its env / module root resolve (compiler web-islands.ts prepare): CSS a
  // route brought in meanwhile was dropped (no file yet) and the build then wrote the CSS it started with
  const web = [{ key: '[project]/app/map.tsx', file: path.join(dir, 'app/map.tsx'), reason: 'use web', why: 'use web' }];
  let started = false;
  const c = await startCompanion({
    project: loadProject(dir),
    nextOrigin: `http://localhost:${(next.address() as AddressInfo).port}`,
    compiler: {
      ...compiler,
      buildIslands: async (o) => (fs.writeFileSync(o.outFile, '/* islands */'), { ok: true, bytes: 13, ms: 0, modules: ['[project]/app/x.tsx'], web }),
      watchWebIslands: (o, onBuild) => {
        started = true;
        setTimeout(() => {
          fs.mkdirSync(path.join(o.outDir, 'web'), { recursive: true });
          fs.writeFileSync(path.join(o.outDir, 'web/index.html'), '<!doctype html>');
          fs.writeFileSync(path.join(o.outDir, 'web/islands.css'), o.css);
          onBuild({ ok: true, ms: 1 });
        }, 150);
        return { close: async () => {} };
      },
    },
    port: 0,
    islandsFile: path.join(fs.mkdtempSync(path.join(dir, 'web-css-race-')), 'islands.js'),
  });
  try {
    const page = fetch(`${c.origin}/__nn/web/index.html`); // the page's first request starts its build
    await until(() => started);
    await fetch(`${c.origin}/__nn/styles.json?route=/`); // the route's CSS while that build runs
    await page;
    const sheet = async () => (await fetch(`${c.origin}/__nn/web/islands.css`)).text();
    for (let i = 0; i < 400 && (await sheet()) === ''; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(await sheet(), css);
  } finally {
    await c.close();
  }
});

test('next.config basePath: the manifest carries it; route payloads and the HMR socket are requested below it', async () => {
  // a next dev of a `basePath: '/docs'` app: `/?_rsc` and `/_next/hmr` are 404 there (Next serves them below /docs)
  const seen: string[] = [];
  const sockets: WebSocketConnection[] = [];
  const docs = http.createServer((req, res) => {
    seen.push(req.url!);
    if (req.url === '/docs?_rsc') return res.writeHead(200, { 'content-type': 'text/x-component' }).end(`:HL["/docs${cssHref}","style"]\n0:{"b":"dev"}\n`);
    if (req.url === `/docs${cssHref}`) return res.writeHead(200, { 'content-type': 'text/css' }).end('.docs{color:blue}');
    res.writeHead(404).end();
  });
  docs.on('upgrade', (req, socket, head) => {
    seen.push('ws ' + req.url);
    if (req.url !== '/docs/_next/hmr') return socket.destroy();
    sockets.push(acceptUpgrade(req, socket, head)!);
  });
  await new Promise<void>((r) => docs.listen(0, r));
  const base = { path: '/docs', trailingSlash: false };
  const c = await startCompanion({ project: loadProject(dir), nextOrigin: `http://localhost:${(docs.address() as AddressInfo).port}`,
    compiler: { ...compiler, basePath: async () => base }, port: 0, islandsFile: path.join(dir, '.next-native/dev-docs/islands.js') });
  try {
    assert.deepEqual((await (await fetch(`${c.origin}/__nn/manifest.json`)).json()).basePath, base, 'the shells set NNBasePath from it');
    const table = await (await fetch(`${c.origin}/__nn/styles.json?route=%2F`)).text();
    assert.ok(seen.includes('/docs?_rsc') && !seen.includes('/?_rsc'), `the route's payload below the basePath: ${seen.join(', ')}`);
    assert.match(table, /docs\{color:blue\}/, "the route's CSS is in the table");
    await until(() => sockets.length > 0);
    assert.ok(!seen.includes('ws /_next/hmr'), 'no socket outside the basePath');
  } finally {
    await c.close();
    for (const s of sockets) s.close();
    docs.close();
  }
});

// The suite's Webpack companion may still request pages a second after a save.
// Give Turbopack its own project and server so the request count belongs to this test.
async function turbopackProject(t: TestContext) {
  const next = fakeNext(true);
  await new Promise<void>((resolve) => next.listen(0, resolve));
  t.after(() => { next.close(); });
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-companion-turbo-'));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  fs.copyFileSync(path.join(dir, 'next-native.config.json'), path.join(project, 'next-native.config.json'));
  return { dir: project, next };
}

test('Turbopack HMR subscribes without a global WebSocket (Node 20)', async (t) => {
  const { dir, next } = await turbopackProject(t);
  const port = (next.address() as AddressInfo).port;
  const original = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: undefined });
  try {
    const c = await startCompanion({ project: loadProject(dir), nextOrigin: `http://localhost:${port}`, compiler, port: 0, islandsFile: path.join(dir, 'islands.js') });
    t.after(() => c.close());
    await (await fetch(`${c.origin}/__nn/styles.json`)).text();
    const chunk = decodeURIComponent(cssHref).slice('/_next/'.length);
    await until(() => [...subscriptions.values()].some((s) => s.has(chunk)));
  } finally {
    if (original) Object.defineProperty(globalThis, 'WebSocket', original);
    else Reflect.deleteProperty(globalThis, 'WebSocket');
  }
});

test('Turbopack: the companion subscribes to the CSS chunks; a save requests no page; a patch with a new class waits for its CSS (dev-save-overhead)', async (t) => {
  const { dir, next } = await turbopackProject(t);
  // a loaded host (load 700) took longer than `until`'s 2 s here
  const waitFor = async (cond: () => boolean) => {
    for (const t0 = Date.now(); !cond() && Date.now() - t0 < 20_000;) await new Promise((r) => setTimeout(r, 10));
    assert.ok(cond(), 'condition not reached within 20 s');
  };
  const port = (next.address() as AddressInfo).port;
  const c = await startCompanion({ project: loadProject(dir), nextOrigin: `http://localhost:${port}`, compiler, port: 0, islandsFile: path.join(dir, '.next-native/dev/turbo-islands.js') });
  const shell = new WebSocket(`${c.origin.replace('http', 'ws')}/__nn/ws?role=device&id=turbo-1`);
  const got: { type: string; code?: string }[] = [];
  shell.onmessage = (e) => got.push(JSON.parse(e.data as string));
  try {
    await new Promise((r) => (shell.onopen = r));
    await (await fetch(`${c.origin}/__nn/styles.json`)).text();
    const path0 = decodeURIComponent(cssHref).slice('/_next/'.length);
    await waitFor(() => [...subscriptions.values()].some((s) => s.has(path0)));
    const socket = [...subscriptions.keys()].find((k) => subscriptions.get(k)!.has(path0))!;

    // a save that adds a class: no page is requested; next dev's chunk update is converted and pushed
    const requests = next.pageRequests;
    await saveSource(t, c, path.join(dir, 'turbo.tsx'), 'export const x = 1;');
    socket.send({ type: 'built' });
    updateChunk('.a{color:teal}');
    await waitFor(() => got.some((m) => m.type === 'styles'));
    assert.deepEqual((await (await fetch(`${c.origin}/__nn/styles.json`)).json()).css, ['.a{color:teal}']);
    assert.ok(next.pageRequests - requests <= 1, `${next.pageRequests - requests} page requests (the shell's own table request after the edit may read its route again)`);

    // a patch using a class the table lacks waits for its CSS: the styles go first, then the patch
    got.length = 0;
    patchIslands({ modules: ['app/x.tsx'], code: 'jsx("div", { className: "p-2 bg-new-300" })', ms: 0 });
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!got.some((m) => m.type === 'islands-patch'), 'held for its CSS');
    updateChunk('.a{color:teal}.bg-new-300{color:red}');
    await waitFor(() => got.some((m) => m.type === 'islands-patch'));
    assert.deepEqual(got.map((m) => m.type), ['styles', 'islands-patch']);

    // one that lacks none goes at once; a word that is no class waits once, until the compile ends with no CSS change
    got.length = 0;
    patchIslands({ modules: ['app/x.tsx'], code: 'jsx("div", { children: "plain text" })', ms: 0 });
    await waitFor(() => got.some((m) => m.type === 'islands-patch'));
    got.length = 0;
    patchIslands({ modules: ['app/x.tsx'], code: 'jsx("div", { "aria-label": "x" })', ms: 0 });
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(!got.some((m) => m.type === 'islands-patch'), 'held: aria-label might be a class');
    socket.send({ type: 'built' });
    await waitFor(() => got.some((m) => m.type === 'islands-patch'));
    got.length = 0;
    patchIslands({ modules: ['app/x.tsx'], code: 'jsx("div", { "aria-label": "y" })', ms: 0 });
    await waitFor(() => got.some((m) => m.type === 'islands-patch')); // judged: no wait
  } finally {
    shell.close();
    await c.close();
  }
});

test('a styles push: the shell gets the rebuilt table without a page request; the route read after it pushes again when it adds a chunk (antigravity-round-1)', async (t) => {
  const { dir, next } = await turbopackProject(t);
  const waitFor = async (cond: () => boolean) => {
    for (const t0 = Date.now(); !cond() && Date.now() - t0 < 20_000;) await new Promise((r) => setTimeout(r, 10));
    assert.ok(cond(), 'condition not reached within 20 s');
  };
  const port = (next.address() as AddressInfo).port;
  const c = await startCompanion({ project: loadProject(dir), nextOrigin: `http://localhost:${port}`, compiler, port: 0, islandsFile: path.join(dir, '.next-native/dev/push-islands.js') });
  const shell = new WebSocket(`${c.origin.replace('http', 'ws')}/__nn/ws?role=device&id=push-1`);
  const got: { type: string }[] = [];
  shell.onmessage = (e) => got.push(JSON.parse(e.data as string));
  try {
    await new Promise((r) => (shell.onopen = r));
    await (await fetch(`${c.origin}/__nn/styles.json?route=%2F`)).text();
    const path0 = decodeURIComponent(cssHref).slice('/_next/'.length);
    await waitFor(() => [...subscriptions.values()].some((s) => s.has(path0)));
    const socket = [...subscriptions.keys()].find((k) => subscriptions.get(k)!.has(path0))!;
    // a save that changes a class and imports a new CSS file: next dev updates the subscribed chunk
    await saveSource(t, c, path.join(dir, 'push.tsx'), 'export const y = 1;');
    extraChunk = true;
    socket.send({ type: 'built' });
    updateChunk('.a{color:navy}');
    await waitFor(() => got.some((m) => m.type === 'styles'));
    const requests = next.pageRequests;
    const table = await (await fetch(`${c.origin}/__nn/styles.json?route=%2F&push=1`)).json();
    assert.deepEqual(table.css, ['.a{color:navy}'], 'the rebuilt table');
    assert.equal(next.pageRequests, requests, 'answered before the route is read');
    // then the route is read: its new chunk changes the table, and the shells are told again
    await waitFor(() => got.filter((m) => m.type === 'styles').length === 2);
    assert.equal(next.pageRequests, requests + 1);
    assert.deepEqual((await (await fetch(`${c.origin}/__nn/styles.json?route=%2F&push=1`)).json()).css, ['.a{color:navy}', '.extra{color:gold}']);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(got.filter((m) => m.type === 'styles').length, 2, 'no push loop');
    assert.equal(next.pageRequests, requests + 1, 'a fresh route is not read again');
  } finally {
    extraChunk = false;
    shell.close();
    await c.close();
  }
});
