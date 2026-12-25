// @next-native/core/secure-store's web build (modules/secure-store/index.web.ts) and the web island bridge it uses
// (webview/island.js `__nnModules`): in a browser setItem rejects E_UNAVAILABLE unless the app opted in to the
// plaintext localStorage fallback (allowPlaintextWebStorage(): prefixed, isSecure false); in a
// next-native web island every call goes to the native SecureStore module as a {type: "module"} message, and a native
// failure keeps its code. The native modules themselves are checked on a simulator and an emulator
//.
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/secure-store.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const g = globalThis as unknown as Record<string, unknown>;
const web = await import('../../../modules/secure-store/index.web.ts');

test('secure-store web: a browser has no protected store: setItem rejects E_UNAVAILABLE and writes nothing by default', async () => {
  const items = new Map<string, string>([['next-native-secure-store:old', 'plain']]);
  g.window = {};
  g.localStorage = { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v), removeItem: (k: string) => void items.delete(k) };
  try {
    assert.equal(await web.isSecure(), false);
    await assert.rejects(web.setItem('token', 'abc'), (e: Error & { code?: string }) => e.code === 'E_UNAVAILABLE' && /allowPlaintextWebStorage/.test(e.message));
    assert.deepEqual([...items], [['next-native-secure-store:old', 'plain']], 'nothing written in plain text');
    assert.equal(await web.getItem('token'), null);
    assert.equal(await web.getItem('old'), null, 'a value an older version left in plain text is not read back');
    await web.removeItem('old');
    assert.equal(items.size, 0, 'removeItem still clears what an older version left');
    await assert.rejects(web.setItem('token', 5 as unknown as string), TypeError);
  } finally {
    delete g.window;
    delete g.localStorage;
  }
  await assert.rejects(web.getItem('token'), /not available on the server/);
});

test('secure-store web: allowPlaintextWebStorage() opts in to prefixed localStorage (isSecure stays false)', async () => {
  const items = new Map<string, string>();
  g.window = {};
  g.localStorage = { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v), removeItem: (k: string) => void items.delete(k) };
  try {
    web.allowPlaintextWebStorage();
    assert.equal(await web.isSecure(), false);
    await web.setItem('token', 'abc');
    assert.deepEqual([...items], [['next-native-secure-store:token', 'abc']]);
    assert.equal(await web.getItem('token'), 'abc');
    await web.removeItem('token');
    assert.equal(items.size, 0);
  } finally {
    web.allowPlaintextWebStorage(false);
    delete g.window;
    delete g.localStorage;
  }
});

test('secure-store web: in a web island the calls go to the native module, not localStorage', async () => {
  const calls: unknown[][] = [];
  const values = new Map<string, string>();
  g.window = { __nnModules: { call: async (m: string, f: string, ...a: string[]) => {
    calls.push([m, f, ...a]);
    if (f === 'setItem') values.set(a[0], a[1]);
    if (f === 'removeItem') values.delete(a[0]);
    return f === 'getItem' ? values.get(a[0]) ?? null : null;
  } } };
  try {
    assert.equal(await web.isSecure(), true);
    await web.setItem('t', 'v');
    assert.equal(await web.getItem('t'), 'v');
    await web.removeItem('t');
    assert.deepEqual(calls, [['SecureStore', 'setItem', 't', 'v'], ['SecureStore', 'getItem', 't'], ['SecureStore', 'removeItem', 't']]);
  } finally {
    delete g.window;
  }
});

test('web island page: __nnModules.call posts {type: "module"} and a reply settles it; a failure keeps its code', async () => {
  const page = readFileSync(new URL('../../runtime/webview/island.js', import.meta.url), 'utf8');
  const at = page.indexOf('  window.__nnModules = {');
  assert.ok(at >= 0, 'island.js defines window.__nnModules');
  const block = page.slice(at, page.indexOf('\n  };\n', at) + 5);
  const r = page.indexOf('  function rejection(v) {');
  const rejection = page.slice(r, page.indexOf('\n  }\n', r) + 4);
  const posted: { callId: number }[] = [];
  const window: { __nnModules?: { call(...a: unknown[]): Promise<unknown> } } = {};
  const reply = new Function('window', 'post', `let nextCall = 1; const calls = new Map(); ${block}
    ${rejection}
    return (callId, ok, json) => { const call = calls.get(callId); calls.delete(callId); call?.answered(); if (call) ok ? call.resolve(JSON.parse(json)) : call.reject(rejection(JSON.parse(json))); };`)(
    window, (m: { callId: number }) => posted.push(m)) as (id: number, ok: boolean, json: string) => void;
  const ok = window.__nnModules!.call('SecureStore', 'getItem', 'token');
  assert.deepEqual(posted[0], { type: 'module', module: 'SecureStore', method: 'getItem', args: ['token'], callId: 1 });
  reply(1, true, '"abc"');
  assert.equal(await ok, 'abc');
  const failed = window.__nnModules!.call('SecureStore', 'setItem', 'k', 'v');
  reply(2, false, '{"code":"E_UNAVAILABLE","message":"locked"}');
  await assert.rejects(failed, (e: Error & { code?: string }) => e.message === 'SecureStore.setItem: locked' && e.code === 'E_UNAVAILABLE');
});
