// The client's onNotificationClick against a stand-in of PushModule.swift's click state (PushCenter.didReceive:
// lastClicked + clickSeen = false, then the nn-push:click event on window; takeClick: the click once, if unseen).
// Native calls settle in call order (the module's calls run on the main queue). Skeptic finding: a tap that running
// listeners got live was replayed to a listener added later.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

const native = { lastClicked: null, clickSeen: true, takes: 0 };
globalThis.__nnPushTestNative = native;
let queue = Promise.resolve();
globalThis.__nnPushTestCall = (module, method) => {
  const run = () => {
    if (method !== 'takeClick') throw new Error(`unexpected ${module}.${method}`);
    native.takes++;
    if (native.clickSeen) return null;
    native.clickSeen = true;
    return native.lastClicked;
  };
  // after a macrotask, in call order (a main-queue hop)
  const p = queue.then(() => new Promise((r) => setTimeout(r, 1))).then(run);
  queue = p.catch(() => {});
  return p;
};
const platform = `export const platform = 'ios';
export const hasNative = () => true;
export const callNative = (...a) => globalThis.__nnPushTestCall(...a);
export const callNativeSync = () => { throw new Error('no sync calls in this test'); };`;
register(`data:text/javascript,${encodeURIComponent(`export async function resolve(specifier, context, next) {
  if (specifier === '@next-native/core/platform') return { url: ${JSON.stringify(`data:text/javascript,${encodeURIComponent(platform)}`)}, shortCircuit: true };
  return next(specifier, context);
}`)}`);
globalThis.window = new EventTarget();
const { push } = await import('../src/client.native.js');

/** PushCenter.didReceive: a tap; `running`: a page's JS gets the event (false: a cold launch's tap before the page ran). */
function tap(title, running = true) {
  const info = { id: title, title, action: 'default', opened: true };
  native.lastClicked = info;
  native.clickSeen = false;
  if (running) window.dispatchEvent(new CustomEvent('nn-push:click', { detail: info }));
}
const settle = () => new Promise((r) => setTimeout(r, 30));

test('a tap running listeners got live is not replayed to a listener added later (warm tap)', async () => {
  const got = [];
  const offA = push.onNotificationClick((n) => got.push(`A ${n.title}`));
  await settle();
  tap('Warm 5');
  const offLate = push.onNotificationClick((n) => got.push(`late ${n.title}`)); // added right after the tap
  await settle();
  const offLater = push.onNotificationClick((n) => got.push(`later ${n.title}`)); // 6 s later in the skeptic's probe
  await settle();
  assert.deepEqual(got, ['A Warm 5']);
  tap('Warm 6');
  await settle();
  assert.deepEqual(got, ['A Warm 5', 'A Warm 6', 'late Warm 6', 'later Warm 6']);
  offA(); offLate(); offLater();
  await settle();
});

test('a tap no listener got (a cold launch\'s, or one before any listener) is replayed once, to the first listener', async () => {
  for (const running of [false, true]) {
    const got = [];
    tap(`Cold ${running}`, running);
    await settle();
    const off1 = push.onNotificationClick((n) => got.push(`first ${n.title}`));
    await settle();
    const off2 = push.onNotificationClick((n) => got.push(`second ${n.title}`));
    await settle();
    assert.deepEqual(got, [`first Cold ${running}`]);
    off1(); off2();
  }
});
