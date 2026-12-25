// External security review 2: the
// JS runtime bugs it lists, each reproduced here first, then
// fixed (bugs-after.txt). Runtime files are loaded as the other runtime tests load them: the ES module with stub natives
// (host-config.test.ts, dom.test.ts), or the source with stub imports (sec-island-bridge-js.test.ts).
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/js-runtime-bugs.test.ts
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire, register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const g = globalThis as Any;
const require = createRequire(import.meta.url);
const RUNTIME = new URL('../../runtime/', import.meta.url);
const read = (file: string) => fs.readFileSync(new URL(file, RUNTIME), 'utf8');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-jrf-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** How `p` settled within `ms` ('never': still pending, what a lost bridge answer leaves forever). */
const NEVER = 'never settled';
const outcome = (p: Promise<unknown>, ms = 50) => Promise.race([
  p.then((value) => ({ ok: true, value }), (error) => ({ ok: false, error })),
  new Promise((r) => setTimeout(() => r(NEVER), ms)),
]) as Promise<typeof NEVER | { ok: true; value: unknown } | { ok: false; error: Error }>;
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
/** __nnWeb with the text codecs every web/ module reaches (encoding.js) and `natives`. */
const web = (natives: object) => { g.__nnWeb = { utf8Encode: (s: string) => new TextEncoder().encode(s), utf8Decode: (b: Uint8Array) => new TextDecoder().decode(b), ...natives }; };
/** Runs `f` with unhandled rejections (where a lost error goes on MAIN) collected, not failing the test by themselves:
 *  its assertions say what the lost error left undone. */
async function collectingRejections(f: (unhandled: unknown[]) => Promise<void>) {
  const unhandled: unknown[] = [];
  const runner = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection');
  process.on('unhandledRejection', (e) => unhandled.push(e));
  try { await f(unhandled); } finally {
    await tick(5);
    process.removeAllListeners('unhandledRejection');
    for (const l of runner) process.on('unhandledRejection', l);
  }
}

// ---- 1. web/document.js: <html> / <body> classList.contains and React's singletons ---------------------------------

test('1. document-lite: <html> contains the classes React rendered on <html>, <body> those on <body> (not <html>\'s)', async () => {
  web({ setRootTheme() {} });
  // a client root layout's React DOM singletons (host-config.js place: globalThis.__nnSingletons)
  g.__nnSingletons = { html: { localName: 'html', props: { className: 'dark html-react' } }, body: { localName: 'body', props: { className: 'body-react' } } };
  try {
    const { document } = await import('../../runtime/web/document.js');
    const html = document.documentElement, body = document.body as Any;
    html.classList.add('js-html');
    body.classList.add('js-body');
    assert.equal(html.className, 'dark html-react js-html', '<html> className: React\'s classes, then what JS added');
    assert.equal(html.getAttribute('class'), 'dark html-react js-html');
    assert.equal(html.classList.contains('dark'), true, '<html>.classList.contains reads React\'s <html> class as className does');
    assert.equal(html.classList.contains('js-html'), true);
    assert.equal(body.classList.contains('dark'), false, '<body>.classList.contains must not read <html>\'s class');
    assert.equal(body.classList.contains('body-react'), true, '<body>.classList.contains reads React\'s <body> class');
    assert.equal(body.classList.contains('js-body'), true);
    assert.equal(body.className, 'body-react js-body', '<body> className: React\'s classes, then what JS added');
    html.classList.remove('js-html');
    body.classList.remove('js-body');
  } finally { delete g.__nnSingletons; }
});

// ---- 2. host-config.js removeChildFromContainer: the container's TARGET ---------------------------------------------

register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  return next(s === 'react-reconciler/constants' ? 'react-reconciler/constants.js' : s, c);
}`));

test('2. host-config: removing a portal\'s content from a page element (#modal-root) binds the container first (TARGET), as appending does', async () => {
  const { createHostConfig } = await import('../../runtime/host-config.js');
  const Reconciler = require('react-reconciler') as (c: unknown) => Any;
  const commits: unknown[][] = [];
  // native as NNDocument resolves a portal container: a JS id bound by TARGET in the commit that uses it (the page may have
  // re-rendered since: the binding of an earlier commit is not trusted)
  const missing: string[] = [];
  const host = createHostConfig({ commit(payload: string) {
    const ops = JSON.parse(payload) as unknown[];
    commits.push(ops);
    const bound = new Set<number>();
    for (let i = 0; i < ops.length;) {
      const op = ops[i] as number;
      if (op === 10) bound.add(ops[i + 1] as number);
      if (op === 3 || op === 4 || op === 5) { const p = ops[i + 1] as number; if (p === portal.rootId && !bound.has(p)) missing.push(`op ${op} into #${p}`); }
      i += op === 1 || op === 4 ? 4 : 3;
    }
  } });
  const reconciler = Reconciler(host.config);
  const r = reconciler.createContainer({ rootId: -1 }, 1, null, false, null, '', console.error, console.error, console.error, () => {});
  const portal = host.portalContainer({ __nnDomId: 'modal-root', id: 'modal-root', nodeType: 1 }) as { rootId: number };
  const Modal = () => reconciler.createPortal(React.createElement('div', { className: 'backdrop' }, 'x'), portal, null, null);
  const render = (el: React.ReactNode) => { reconciler.updateContainerSync(el, r, null, null); reconciler.flushSyncWork(); };
  render(React.createElement('main', null, React.createElement(Modal)));
  render(React.createElement('main', null));
  const last = commits.at(-1)!;
  assert.ok(last.some((v, i) => v === 5 && last[i + 1] === portal.rootId), `the unmount removes from the portal container: ${JSON.stringify(last)}`);
  assert.deepEqual(missing, [], `every op into the page element's container comes after its TARGET in that commit: ${JSON.stringify(commits)}`);
});

// ---- 3. server-refs.js: bound Server Actions ------------------------------------------------------------------------

test('3. server-refs: the review\'s $$typeof/$$id/$$bound are server-side; React\'s Flight client references have none and bind as plain functions', async () => {
  // the Flight client the islands bundle uses (compiler/islands.ts flightClient)
  const client = require(path.join(path.dirname(require.resolve('next/package.json')), 'dist/compiled/react-server-dom-turbopack/cjs/react-server-dom-turbopack-client.browser.production.js'));
  const calls: unknown[] = [];
  const callServer = async (id: string, args: unknown[]) => { calls.push([id, args]); return null; };
  const { startActions } = await import('../../runtime/server-refs.js');
  startActions({ modules: {}, idMap: {} }, () => ({ createServerReference: (id: string) => client.createServerReference(id, callServer) }));
  const plain = client.createServerReference('abc', callServer);
  for (const k of ['$$typeof', '$$id', '$$bound']) assert.equal(k in plain, false, `React's client reference has no ${k} (Chrome's Next: the same build)`);
  assert.equal(plain.bind, Function.prototype.bind, 'and no own bind: a client .bind() is a plain bound function on the web too');
  // native's bound action (a server component's action.bind(null, 1)): its bound arguments go first, as on the web
  const bound = g.__nnServerReference('abc', [1, '$D2020-01-01T00:00:00.000Z']);
  await bound('x');
  assert.deepEqual(calls.at(-1), ['abc', [1, new Date('2020-01-01T00:00:00.000Z'), 'x']]);
  await bound.bind(null, 2)('y');
  assert.deepEqual(calls.at(-1), ['abc', [1, new Date('2020-01-01T00:00:00.000Z'), 2, 'y']], 'a client .bind() concatenates after the server\'s bound arguments');
  delete g.__nnServerReference; delete g.__turbopack_require__; delete g.__turbopack_load_by_url__;
});

// ---- 4. bridge promises that never settle ---------------------------------------------------------------------------

test('4a. modules.js: a native answer that is not JSON rejects the call (ok and failure answers); a throwing native call rejects', async () => {
  let id = 0;
  g.__nnHost = { callModule: (_m: string, _f: string, _a: string, cb: number) => { id = cb; } };
  await import(String('../../runtime/modules.js')); // (a script: it sets __nnModules / __nnResolve)
  for (const ok of [true, false]) {
    const p = g.__nnModules.call('Camera', 'take');
    try { g.__nnResolve(id, ok, '{not json'); } catch { /* MAIN: the native callback throws, the call is lost */ }
    const r = await outcome(p);
    assert.notEqual(r, NEVER, `ok=${ok}: the call settles`);
    assert.equal((r as Any).ok, false, `ok=${ok}: rejected`);
  }
  g.__nnHost = { callModule() { throw new Error('bridge gone'); } };
  const r = await outcome(g.__nnModules.call('Camera', 'take'));
  assert.notEqual(r, NEVER);
  assert.match(String((r as Any).error?.message), /bridge gone/);
  delete g.__nnHost;
});

/** actions.js's source with stub imports (react-server-dom-turbopack/client is the islands bundle's). */
function actionsModule() {
  const body = read('actions.js').replace(/^import [\s\S]*? from .*$/gm, '').replace(/^export const /gm, 'const ') + '\nreturn { nativeCall };';
  return new Function('createFromReadableStream', 'createReference', 'createTemporaryReferenceSet', 'encodeReply', 'blobBytes', body)(
    () => null, () => null, () => new Map(), async () => '', () => new Uint8Array()) as { nativeCall: (r: object) => Promise<unknown> };
}

test('4b. actions.js: a Server Action answer that is not JSON rejects the call; a throwing native call rejects', async () => {
  let id = 0;
  g.__nn = { callServer: (cb: number) => { id = cb; } };
  const { nativeCall } = actionsModule();
  for (const ok of [true, false]) {
    const p = nativeCall({ id: 'x', body: '[]' });
    try { g.__nnServerDone(id, ok, '<html>502</html>'); } catch { /* MAIN: lost */ }
    const r = await outcome(p);
    assert.notEqual(r, NEVER, `ok=${ok}: the call settles`);
    assert.equal((r as Any).ok, false);
  }
  g.__nn = { callServer() { throw new Error('bridge gone'); } };
  const r = await outcome(nativeCall({ id: 'x', body: '[]' }));
  assert.notEqual(r, NEVER);
  assert.match(String((r as Any).error?.message), /bridge gone/);
  delete g.__nn; delete g.__nnServerDone;
});

test('4c. web-proxy.js: a web island\'s call whose result cannot cross as JSON (BigInt, a cycle) is answered (an error), not left waiting', async () => {
  const source = read('web-proxy.js');
  const start = source.indexOf('function call(props, e)');
  const replies: [number, boolean, string][] = [];
  const env = { __nn: { webReply: (_v: number, callId: number, ok: boolean, json: string) => replies.push([callId, ok, json]) }, __nnServerReference: () => async () => 10n };
  const call = new Function('g', 'revive', 'idKey', `${source.slice(start, source.indexOf('\n}\n', start) + 2)}; return call;`)(env, (a: unknown) => a, String);
  const cyclic: Any = {}; cyclic.self = cyclic;
  await collectingRejections(async (unhandled) => {
    call({ big: () => 1n }, { target: { nnId: 1 }, callId: 1, fn: 'big', args: [] });
    call({ cyclic: async () => cyclic }, { target: { nnId: 1 }, callId: 2, fn: 'cyclic', args: [] });
    call({}, { target: { nnId: 1 }, callId: 3, fn: '$nnAction', args: ['key', []] });
    call({ fine: () => 4 }, { target: { nnId: 1 }, callId: 4, fn: 'fine', args: [] });
    await tick(10);
    assert.deepEqual(replies.map(([id, ok]) => [id, ok]).sort(), [[1, false], [2, false], [3, false], [4, true]], `every call answered: ${JSON.stringify(replies)} (MAIN: lost ${unhandled})`);
  });
  assert.match(replies.find(([id]) => id === 1)![2], /TypeError/, 'the serialization error crosses as its class');
});

test('a web island cannot overwrite native state with a null placeholder for an updater', async () => {
  const { callArgs } = await import('../../runtime/webview/args.js');
  const page = read('webview/island.js');
  const start = page.indexOf('  const fn = (path)');
  const end = page.indexOf('  watchDownloads(', start);
  assert.ok(start > 0 && end > start);
  const calls = new Map<number, Any>();
  const writes: unknown[] = [];
  let active = 0;
  let offline = false;
  const post = ({ callId, args }: { callId: number; args: unknown[] }) => {
    if (offline) throw new Error('bridge closed');
    writes.push(args[0]);
    const call = calls.get(callId);
    calls.delete(callId);
    call.answered();
    call.resolve(args[0]);
  };
  const factory = new Function('post', 'calls', 'calling', 'callArgs', 'now', 'log',
    `const functions = new Map(); let nextCall = 1; ${page.slice(start, end)}; return fn;`);
  const fn = factory(post, calls, () => { active++; return () => { active--; }; }, callArgs, Date.now, () => {});
  const set = fn('setCount');
  assert.equal(fn('setCount'), set);
  assert.equal(await set(3), 3);
  const cycle: Any = {}; cycle.self = cycle;
  for (const arg of [(n: number) => n + 1, { value: [() => 5] }, cycle, 1n]) {
    await assert.rejects(set(arg), TypeError);
    assert.deepEqual(writes, [3]);
    assert.equal(calls.size, 0);
    assert.equal(active, 0);
  }
  offline = true;
  await assert.rejects(set(7), /bridge closed/);
  assert.equal(calls.size, 0);
  assert.equal(active, 0);
  offline = false;
  assert.equal(await set(null), null);
  assert.deepEqual(writes, [3, null]);
});

test('4d. webview/island.js: a native reply that is not JSON rejects the page\'s call', async () => {
  const page = read('webview/island.js');
  const at = page.indexOf('    reply(callId, ok, json) {');
  const end = page.indexOf('\n    },\n', at) + 7;
  const calls = new Map<number, Any>();
  const reply = new Function('calls', 'rejection', `return { ${page.slice(at, end)} }.reply;`)(calls, (v: Any) => new Error(String(v?.message ?? v)));
  for (const ok of [true, false]) {
    const p = new Promise((resolve, reject) => calls.set(1, { resolve, reject, answered() {} }));
    try { reply(1, ok, 'undefined'); } catch { /* MAIN: lost */ }
    const r = await outcome(p);
    assert.notEqual(r, NEVER, `ok=${ok}: the call settles`);
    assert.equal((r as Any).ok, false);
  }
});

test('4e. web/fetch.js: fetch() rejects when the native fetch call throws (it waited forever)', async () => {
  web({ fetch() { throw new Error('native fetch threw'); }, fetchAbort() {} });
  const { fetch } = await import('../../runtime/web/fetch.js');
  await collectingRejections(async (unhandled) => {
    const r = await outcome(fetch('https://example.com/x'));
    assert.notEqual(r, NEVER, `settles (MAIN: the error is lost: ${unhandled})`);
    assert.match(String((r as Any).error), /native fetch threw/);
  });
  delete g.__nnWeb;
});

/** webview/bodies.js's XMLHttpRequest wrapper over a fake XHR (its fetch / sendBeacon / form parts absent). */
function bodiesModule(o: { Request: Any; post?: (m: unknown) => void }) {
  const sent: unknown[] = [];
  class XHR { open() {} setRequestHeader() {} send(body: unknown) { sent.push(body); } }
  const body = read('webview/bodies.js').replace(/^import [\s\S]*? from .*$/gm, '').replace(/^const g = globalThis;$/m, '')
    .replace(/^export function /gm, 'function ') + '\nreturn { connectBodies };';
  const location = new URL('https://appassets.example/page');
  const m = new Function('g', 'cookiesPending', 'location', 'Request', body)({ XMLHttpRequest: XHR }, () => false, location, o.Request);
  if (o.post) m.connectBodies(o.post);
  return { sent, xhr: () => new (XHR as Any)() };
}

test('4f. webview/bodies.js: an XHR whose Blob body cannot be read or stashed still goes out (it never sent: no load, no error)', async () => {
  const blob = new Blob(['x']);
  // the body cannot be encoded (Request#arrayBuffer rejects)
  const a = bodiesModule({ Request: class { headers = new Headers(); arrayBuffer() { return Promise.reject(new TypeError('unreadable')); } } });
  const x1 = a.xhr(); x1.open('POST', '/api'); x1.send(blob);
  // the bridge to the shell throws (stash)
  const b = bodiesModule({ Request, post() { throw new Error('bridge gone'); } });
  const x2 = b.xhr(); x2.open('POST', '/api'); x2.send(blob);
  await tick(20);
  assert.deepEqual(a.sent, [blob], 'the request is sent as the WebView would send it (its own error if the Blob is unreadable)');
  assert.deepEqual(b.sent, [blob]);
  // unchanged: a readable body is stashed and sent as bytes
  const posted: Any[] = [];
  const c = bodiesModule({ Request, post: (m) => posted.push(m) });
  const x3 = c.xhr(); x3.open('POST', '/api'); x3.send(blob);
  await tick(20);
  assert.equal(posted.length, 1);
  assert.ok(c.sent[0] instanceof ArrayBuffer);
});

// ---- 5. web/opfs.js: a writable's writes, its lock and its close ----------------------------------------------------

/** __nnWeb.opfs over a Map (NNWebFileSystem's ops, as opfs.js documents them). */
function memoryFs() {
  const files = new Map<string, Uint8Array>(), dirs = new Set<string>();
  const parent = (p: string) => p.slice(0, p.lastIndexOf('/'));
  const text = (p: string) => new TextDecoder().decode(files.get(p));
  return Object.assign((op: string, a: string, b: string, n: number, bytes: Uint8Array | null) => {
    switch (op) {
      case 'stat': return dirs.has(a) ? 'd' : files.has(a) ? `f ${files.get(a)!.length} 0` : '';
      case 'list': return dirs.has(a) ? JSON.stringify([...[...dirs].filter((d) => parent(d) === a).map((d) => [d.slice(a.length + 1), 'd']),
        ...[...files.keys()].filter((f) => parent(f) === a).map((f) => [f.slice(a.length + 1), 'f'])]) : '';
      case 'mkdir': dirs.add(a); return '';
      case 'touch': if (!files.has(a)) files.set(a, new Uint8Array(0)); return '';
      case 'remove': for (const k of [...files.keys(), ...dirs]) if (k === a || k.startsWith(a + '/')) { files.delete(k); dirs.delete(k); } return '';
      case 'move': if (!files.has(a)) return 'NotFound'; files.set(b, files.get(a)!); files.delete(a); return '';
      case 'copy': files.set(b, (files.get(a) ?? new Uint8Array(0)).slice()); return '';
      case 'write': { const f = files.get(a) ?? new Uint8Array(0); const out = new Uint8Array(Math.max(f.length, n + bytes!.length)); out.set(f); out.set(bytes!, n); files.set(a, out); return ''; }
      case 'truncate': { const f = files.get(a) ?? new Uint8Array(0); const out = new Uint8Array(n); out.set(f.subarray(0, n)); files.set(a, out); return ''; }
      case 'read': return files.get(a) ?? null;
      case 'usage': return '0';
      default: throw new Error(op);
    }
  }, { text });
}

test('5. OPFS: writes queued behind a slow one (another writer\'s too) land in order before close; the file stays locked and unchanged until then (not reproduced: nothing to fix)', async () => {
  const disk = memoryFs();
  web({ opfs: disk });
  const { getDirectory } = await import('../../runtime/web/opfs.js');
  const root = await getDirectory();
  const file = await root.getFileHandle('f.txt', { create: true });
  const w = await file.createWritable();
  class SlowBlob extends Blob { async arrayBuffer() { await tick(20); return super.arrayBuffer(); } }
  const first = w.write(new SlowBlob(['first-'])); // its bytes come after a wait: the writer's lock is released now (File System Standard: write() releases at once)
  assert.equal(w.locked, false);
  const second = w.write('second');
  const writer = w.getWriter(); // a second writer while the first write is pending
  const third = writer.write('-third');
  writer.releaseLock();
  const closed = w.close();
  await tick(5); // the first write is waiting for its bytes
  const during = disk.text('opfs/f.txt'); // the file meanwhile: as it was (a getFile() reads it)
  await assert.rejects(root.removeEntry('f.txt'), { name: 'NoModificationAllowedError' }, 'the file stays locked while its writes are pending');
  await Promise.all([first, second, third, closed]);
  assert.equal(during, '');
  assert.equal(disk.text('opfs/f.txt'), 'first-second-third', 'in the order written, every write before the close');
  await root.removeEntry('f.txt'); // unlocked once closed
  delete g.__nnWeb;
});

// ---- 6. web/websocket.js: a Blob whose bytes cannot be read ---------------------------------------------------------

test('6. WebSocket: a Blob that cannot be read fails the connection (error + close 1006) as Chrome does, instead of wedging every later send', async () => {
  const sent: unknown[] = [], closes: unknown[] = [];
  let id = 0;
  web({ wsOpen: (i: number) => { id = i; }, wsSend: (_i: number, m: unknown) => sent.push(m), wsClose: (_i: number, code: number) => closes.push(code) });
  const { WebSocket } = await import('../../runtime/web/websocket.js');
  const open = () => { const ws = new WebSocket('wss://example.com/s'); g.__nnWebSocket(id, 'open', '', ''); return ws; };
  // unchanged: a Blob read later goes out in order with what was sent after it
  const ok = open();
  ok.send(new Blob(['a']));
  ok.send('b');
  await tick(10);
  assert.deepEqual(sent.map((m) => (typeof m === 'string' ? m : new TextDecoder().decode(m as Uint8Array))), ['a', 'b']);
  sent.length = 0;
  const ws = open();
  const events: string[] = [];
  ws.addEventListener('error', () => events.push('error'));
  ws.addEventListener('close', (e: Any) => events.push(`close ${e.code} ${e.wasClean}`));
  const unreadable = { [Symbol.toStringTag]: 'Blob', size: 3, type: '', arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) };
  await collectingRejections(async () => {
    ws.send(unreadable);
    ws.send('after');
    await tick(10);
  });
  assert.deepEqual(events, ['error', 'close 1006 false'], `MAIN: no event, readyState ${ws.readyState} with every later send queued forever`);
  assert.equal(ws.readyState, 3, 'CLOSED');
  assert.deepEqual(closes, [-1], 'the native socket is dropped');
  assert.deepEqual(sent, [], 'nothing after the failed message (a message stream has no holes)');
  delete g.__nnWeb; delete g.__nnWebSocket;
});

// ---- 7. splash/parts.tsx: sessionStorage --------------------------------------------------------------------------

test('7. Splash.Root web="once": a sessionStorage that throws (storage disabled, quota) does not break the splash\'s exit', async () => {
  const ts = require('typescript');
  const code = ts.transpileModule(fs.readFileSync(fileURLToPath(new URL('../../splash/parts.tsx', import.meta.url)), 'utf8'),
    { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const effects: (() => void)[] = [];
  let gone = false;
  const hooks = { useEffect: (f: () => void) => effects.push(f), useRef: () => ({ current: { hidden: false } }), useState: () => [false, (v: boolean) => { gone = v; }] };
  const exports: Any = {};
  new Function('require', 'exports', code)((m: string) => (m === 'react' ? hooks : require(m)), exports);
  const before = { sessionStorage: g.sessionStorage, window: g.window };
  g.window = { addEventListener() {}, removeEventListener() {} };
  try {
    for (const storage of [{ setItem() { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); } }, undefined]) {
      gone = false; effects.length = 0;
      if (storage) g.sessionStorage = storage; else delete g.sessionStorage;
      exports.Root({ web: 'once', until: 'content', exit: 'none' });
      let cleanup: Any;
      assert.doesNotThrow(() => { cleanup = effects[0](); }, storage ? 'setItem throws' : 'no sessionStorage');
      assert.equal(gone, true, 'the splash left');
      cleanup?.();
    }
  } finally { g.sessionStorage = before.sessionStorage; g.window = before.window; if (before.sessionStorage === undefined) delete g.sessionStorage; if (before.window === undefined) delete g.window; }
});

// ---- 8. the default bundle id -------------------------------------------------------------------------------------

test('8. one default bundle id: the CLI\'s (the app it builds), the compiler\'s config and @next-native/core/next agree (dev.nextnative.app, as the README says)', async () => {
  const { readConfig } = await import('../config.ts');
  const { loadProject } = await import('../../cli/project.ts');
  const next = require('../../next.cjs');
  const dir = fs.mkdtempSync(path.join(tmp, 'ids-'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  const keys = ['NEXT_NATIVE_IOS_BUNDLE_ID', 'NEXT_NATIVE_ANDROID_APPLICATION_ID', 'NEXT_NATIVE_SCHEME', 'NN_APP'];
  const env = keys.map((k) => process.env[k]);
  for (const k of keys) delete process.env[k];
  try {
    const cli = loadProject(dir).config.ios.bundleId;
    assert.equal(cli, 'dev.nextnative.app', 'README: "with the id `dev.nextnative.app`"');
    const c = readConfig(dir);
    assert.deepEqual([c.ios.bundleId, c.android.applicationId], [cli, cli], 'compiler/config.ts (the bundle manifest\'s app.bundleId)');
    assert.deepEqual(next.appIds(dir), { NEXT_NATIVE_IOS_BUNDLE_ID: cli, NEXT_NATIVE_ANDROID_APPLICATION_ID: cli }, 'next.cjs (@next-native/push\'s ids)');
    assert.equal(next.signInScheme(dir), `nn-${cli}`, 'next.cjs (the sign-in return scheme the app registers)');
  } finally { keys.forEach((k, i) => { if (env[i] === undefined) delete process.env[k]; else process.env[k] = env[i]; }); }
});

// ---- 9. next.cjs: the app's folder, not the cwd -------------------------------------------------------------------

test('9. withNextNative reads the app\'s next-native.config.json from next.config\'s folder when next runs from another cwd (`next build apps/web`)', () => {
  const repo = fs.mkdtempSync(path.join(tmp, 'mono-'));
  const app = path.join(repo, 'apps/web');
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(path.join(app, 'next-native.config.json'), JSON.stringify({ ios: { bundleId: 'com.example.web' } }));
  const nextCjs = fileURLToPath(new URL('../../next.cjs', import.meta.url));
  fs.writeFileSync(path.join(app, 'next.config.mjs'), `import nn from ${JSON.stringify(nextCjs)};\nexport default nn.withNextNative({});\n`);
  fs.writeFileSync(path.join(app, 'next.config.cjs'), `module.exports = require(${JSON.stringify(nextCjs)}).withNextNative(async () => ({}));\n`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NEXT_NATIVE_') && k !== 'NEXT_PRIVATE_OUTPUT_TRACE_ROOT'));
  const load = (script: string) => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const mjs = load(`const c = (await import(${JSON.stringify(path.join(app, 'next.config.mjs'))})).default; console.log(JSON.stringify(c.env));`);
  assert.equal(mjs.NEXT_NATIVE_IOS_BUNDLE_ID, 'com.example.web', 'next.config.mjs (cwd: the repository root)');
  assert.equal(mjs.NEXT_NATIVE_SCHEME, 'nn-com.example.web');
  const fn = load(`import { createRequire } from 'node:module'; const c = createRequire(import.meta.url)(${JSON.stringify(path.join(app, 'next.config.cjs'))}); console.log(JSON.stringify((await c('phase-production-build', {})).env));`);
  assert.equal(fn.NEXT_NATIVE_IOS_BUNDLE_ID, 'com.example.web', 'a config function (next.config.cjs), called later by Next');
  // Next's own loader (`next build apps/web`): next.config.ts, compiled by Next where Node does not strip types
  const ts = path.join(repo, 'apps/ts');
  fs.mkdirSync(ts);
  fs.writeFileSync(path.join(ts, 'next-native.config.json'), JSON.stringify({ ios: { bundleId: 'com.example.ts' } }));
  fs.writeFileSync(path.join(ts, 'next.config.ts'), `import nn from ${JSON.stringify(nextCjs)};\nexport default nn.withNextNative({});\n`);
  const loader = path.join(path.dirname(require.resolve('next/package.json')), 'dist/server/config.js');
  const viaNext = load(`import { createRequire } from 'node:module'; const c = await createRequire(import.meta.url)(${JSON.stringify(loader)}).default('phase-production-build', ${JSON.stringify(ts)}); console.log(JSON.stringify(c.env));`);
  assert.equal(viaNext.NEXT_NATIVE_IOS_BUNDLE_ID, 'com.example.ts', 'next.config.ts through Next\'s loadConfig');
});

// ---- 10. server-actions.ts: what a "use server" module exports ------------------------------------------------------

test('10. "use server" exports: destructured ones become actions; export class / export * fail the build with Next\'s message', async () => {
  const { exportNames, serverActions, webServerActionStubs } = await import('../server-actions.ts');
  assert.deepEqual(exportNames('"use server";\nexport const { a, b: renamed, c: { d }, ...rest } = o;\nexport const [e, , f = 1, ...g] = list;\n', 'x.ts'),
    ['a', 'renamed', 'd', 'rest', 'e', 'f', 'g'], 'every binding of a destructuring export (Next makes each an action)');
  assert.deepEqual(exportNames('export class K {}\nexport async function f() {}\n', 'x.ts'), ['K', 'f'], 'a class is an export');
  const dir = fs.mkdtempSync(path.join(tmp, 'actions-'));
  const file = (name: string, code: string) => { const f = path.join(dir, name); fs.writeFileSync(f, code); return f; };
  const destructured = file('d.ts', '"use server";\nconst o = { a: async () => 1, b: async () => 2 };\nexport const { a, b } = o;\n');
  const native = serverActions({ projectDir: dir, mode: 'dev', runtime: 'rt' }) as Any;
  const stub = native.load(destructured) as string;
  assert.match(stub, /export const a = .*createServerReference\(".*d\.ts#a"\)/);
  assert.match(stub, /export const b = .*createServerReference\(".*d\.ts#b"\)/);
  const web = webServerActionStubs(dir) as Any;
  assert.match(web.load(destructured), /export const b = /);
  // Next's server actions transform (its SWC, client layer): "Only async functions are allowed to be exported in a "use server" file."
  for (const code of ['export class K {}\n', "export * from './d';\n", "export * as ns from './d';\n"]) {
    const f = file('bad.ts', `"use server";\n${code}export async function ok() {}\n`);
    assert.throws(() => native.load(f), /Only async functions are allowed to be exported in a "use server" file/, code);
    assert.throws(() => web.load(f), /Only async functions are allowed to be exported in a "use server" file/, code);
  }
});
