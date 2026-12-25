// The web island page's half of window events and localStorage across contexts (src/runtime/webview/window-events.js;
// island-window-events): what it sends native and what it does with native's, over Node's EventTarget and a fake
// Storage (the native half: jsc/window-events.js in web.test.ts).
// Run: node --experimental-strip-types --no-warnings src/compiler/test/window-events.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

class Storage {
  #map = new Map<string, string>();
  get length() { return this.#map.size; }
  key(i: number) { return [...this.#map.keys()][i] ?? null; }
  getItem(k: string) { return this.#map.get(String(k)) ?? null; }
  setItem(k: string, v: string) { this.#map.set(String(k), String(v)); }
  removeItem(k: string) { this.#map.delete(String(k)); }
  clear() { this.#map.clear(); }
}
class StorageEvent extends Event {
  key: string | null; oldValue: string | null; newValue: string | null; url: string; storageArea: Storage | null;
  constructor(type: string, init: any = {}) {
    super(type, init);
    ({ key: this.key = null, oldValue: this.oldValue = null, newValue: this.newValue = null, url: this.url = '', storageArea: this.storageArea = null } = init);
  }
}
const win = new EventTarget();
const g = globalThis as any;
Object.assign(g, { window: win, Storage, StorageEvent, localStorage: new Storage(), sessionStorage: new Storage(), location: { href: 'nn-web://app/__nn/web/index.html' } });
const posted: any[] = [], logged: string[] = [];
const { watchWindowEvents } = await import('../../runtime/webview/window-events.js');
const page = watchWindowEvents((m: any) => posted.push(m), (_level: number, m: string) => logged.push(m));
const sent = () => posted.splice(0).map((m) => (m.type === 'event' ? { ...m, event: JSON.parse(m.event) } : m));

test('the page\'s window events go to native: app Events / CustomEvents on window, in order, nothing else', () => {
  const heard: Event[] = [];
  win.addEventListener('cookie-consent-update', (e) => heard.push(e));
  win.dispatchEvent(new CustomEvent('cookie-consent-update', { detail: 'all' }));
  win.dispatchEvent(new Event('plain', { bubbles: true }));
  assert.equal(heard.length, 1, 'the page\'s own listener still gets it');
  assert.deepEqual(sent(), [
    { type: 'event', event: { type: 'cookie-consent-update', bubbles: false, cancelable: false, custom: true, detail: 'all' } },
    { type: 'event', event: { type: 'plain', bubbles: true, cancelable: false } },
  ]);
  win.dispatchEvent(new Event('resize')); // viewport.js' own, and a type browsers fire
  new EventTarget().dispatchEvent(new CustomEvent('x'));
  win.dispatchEvent(new StorageEvent('local-storage', { key: 'k' }));
  const cyclic: any = {}; cyclic.self = cyclic;
  win.dispatchEvent(new CustomEvent('cyclic', { detail: cyclic }));
  assert.deepEqual(sent(), []);
  assert.match(logged.join('\n'), /the "cyclic" event stays in this context/);
});

// A bare dispatchEvent(e) is window.dispatchEvent in every browser; the release island page is an ES module (strict),
// so the patch sees this === undefined there (it crossed in dev's sloppy IIFE and natively: island-window-events-skeptic M1)
test('a bare dispatchEvent(e) (no receiver, strict code) goes to native like window.dispatchEvent', () => {
  const heard: Event[] = [];
  win.addEventListener('sk-bare', (e) => heard.push(e));
  const bare = EventTarget.prototype.dispatchEvent; // the patched one, as the global dispatchEvent resolves to it
  assert.equal(bare(new CustomEvent('sk-bare', { detail: 1 })), true);
  assert.equal(heard.length, 1, 'dispatched on the page\'s window');
  assert.deepEqual(sent(), [{ type: 'event', event: { type: 'sk-bare', bubbles: false, cancelable: false, custom: true, detail: 1 } }]);
});

test('native\'s window event is dispatched on the page\'s window and not sent back', () => {
  const heard: any[] = [];
  win.addEventListener('from-native', (e) => heard.push(e));
  page.event(JSON.stringify({ type: 'from-native', bubbles: false, cancelable: true, custom: true, detail: { a: [1, null] } }));
  assert.equal(heard.length, 1);
  assert.ok(heard[0] instanceof CustomEvent && heard[0].cancelable);
  assert.deepEqual(heard[0].detail, { a: [1, null] });
  assert.deepEqual(sent(), []);
  win.dispatchEvent(heard[0]); // a listener dispatching it again
  assert.deepEqual(sent(), [], 'an arrived event stays here');
});

test('the page\'s localStorage writes go to native; native\'s come in with a storage event, not sent back', () => {
  const ls = g.localStorage as Storage;
  ls.setItem('cookie-consent', 'all');
  ls.setItem('cookie-consent', 'all'); // unchanged: nothing, as browsers fire no storage event
  ls.removeItem('missing');
  ls.removeItem('cookie-consent');
  new Storage().setItem('other', '1'); // not localStorage nor sessionStorage
  ls.clear(); // empty: nothing
  ls.setItem('a', '1');
  ls.clear();
  assert.deepEqual(sent(), [
    { type: 'storage', key: 'cookie-consent', oldValue: null, newValue: 'all' },
    { type: 'storage', key: 'cookie-consent', oldValue: 'all', newValue: null },
    { type: 'storage', key: 'a', oldValue: null, newValue: '1' },
    { type: 'storage', key: null, oldValue: null, newValue: null },
  ]);
  const events: StorageEvent[] = [];
  win.addEventListener('storage', (e) => events.push(e as StorageEvent));
  ls.setItem('consent-source', 'banner');
  posted.length = 0;
  page.storage(JSON.stringify({ key: 'consent-source', value: 'native' }));
  page.storage(JSON.stringify({ key: 'consent-source', value: 'native' })); // already so: nothing
  assert.equal(ls.getItem('consent-source'), 'native');
  assert.deepEqual(events.map((e) => [e.key, e.oldValue, e.newValue, e.storageArea === ls]), [['consent-source', 'banner', 'native', true]]);
  page.storage(JSON.stringify({ key: null, value: null }));
  assert.equal(ls.length, 0);
  assert.equal(events.length, 2);
  assert.deepEqual(sent(), [], 'native\'s writes are not sent back');
});

// Chrome: one tab, one sessionStorage for every script of the page. Natively each web island has its own page (opened
// from the host page: WebKit copies the opener's sessionStorage at that moment, later writes stay apart), so Edge's
// "continue on this phone" (sessionStorage) was lost on the next route's island page: the gate came back on every
// layout switch (edge-logged-in). The pages' writes go to native (the app's one session area, native JS's too), numbered;
// native sends every change it takes to every page (the writer's as own), and the whole area when a page is ready: no
// storage event (same document in Chrome), not sent back.
test('the page\'s sessionStorage writes go to native, numbered; native\'s changes and area come in silently', () => {
  const ss = g.sessionStorage as Storage;
  ss.setItem('edge-phone-continue', '1');
  ss.setItem('edge-phone-continue', '1'); // unchanged: nothing
  ss.removeItem('edge-phone-continue');
  ss.setItem('a', '1');
  ss.clear();
  assert.deepEqual(sent(), [
    { type: 'storage', area: 'session', key: 'edge-phone-continue', oldValue: null, newValue: '1', n: 1 },
    { type: 'storage', area: 'session', key: 'edge-phone-continue', oldValue: '1', newValue: null, n: 2 },
    { type: 'storage', area: 'session', key: 'a', oldValue: null, newValue: '1', n: 3 },
    { type: 'storage', area: 'session', key: null, oldValue: null, newValue: null, n: 4 },
  ]);
  for (const n of [1, 2, 3, 4]) page.session(JSON.stringify({ key: n === 4 ? null : n === 3 ? 'a' : 'edge-phone-continue', value: null, own: n }));
  const events: Event[] = [];
  const on = (e: Event) => events.push(e);
  win.addEventListener('storage', on);
  ss.setItem('stale', 'copied at window.open');
  posted.length = 0;
  page.session(JSON.stringify({ key: 'stale', value: null, own: 5 })); // native took it (and a removal since)
  page.session(JSON.stringify([['edge-phone-continue', '1'], ['wizard-step', '2']])); // the page is ready
  assert.deepEqual([ss.length, ss.getItem('edge-phone-continue'), ss.getItem('wizard-step'), ss.getItem('stale')], [2, '1', '2', null]);
  page.session(JSON.stringify({ key: 'wizard-step', value: '3' }));
  page.session(JSON.stringify({ key: 'edge-phone-continue', value: null }));
  assert.deepEqual([ss.length, ss.getItem('wizard-step')], [1, '3']);
  page.session(JSON.stringify({ key: null, value: null }));
  assert.equal(ss.length, 0);
  win.removeEventListener('storage', on);
  assert.deepEqual(events, [], 'no storage event: one document in Chrome');
  assert.deepEqual(sent(), [], 'native\'s changes are not sent back');
});

// edge-logged-in-skeptic must-fix 1: native answered a page's write with the whole area, which replaced every other
// page's copy, so a page lost a write native had not taken yet (two islands writing 50 ms apart: iOS, the second read
// back a wrong value 59 of 59 times) and its named properties. Here: pages of their own (each a context with its own
// Storage, as a WebView), native's area, and messages both ways delivered late and out of step, as two pages and a
// main thread interleave. In Chrome a script reads what it wrote last, and in the end every copy is the one area.
test('two pages writing at once: each reads its own last write, a named property stays, every copy ends as native\'s', async () => {
  const vm = await import('node:vm');
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../../runtime/webview/window-events.js', import.meta.url), 'utf8')
    .replace(/^import .*$/m, 'const incoming = () => new Event("x"), outgoing = () => null;').replace('export function', 'function');
  let seed = 7;
  const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) % n);
  const area = new Map<string, string>(); // native's (NNWebStorage.session / NNWebBridge's)
  const toNative: [number, any][] = [];
  type Page = { ss: Storage; api: any; inbox: string[]; ctx: any };
  const pages: Page[] = [];
  const take = () => { // native takes the oldest message (in order per page, as one WebView's posts)
    const [from, m] = toNative.shift()!;
    m.key === null ? area.clear() : m.newValue === null ? area.delete(m.key) : area.set(m.key, m.newValue);
    const value = m.key === null ? null : area.get(m.key) ?? null;
    pages.forEach((p, i) => p.inbox.push(JSON.stringify(i === from ? { key: m.key, value, own: m.n } : { key: m.key, value })));
  };
  // a Storage whose named properties are its entries, as the DOM's (sessionStorage.np = "kept" stores, not setItem)
  const page = `class Storage {
    constructor() { this._m = new Map(); }
    get length() { return this._m.size; }
    key(i) { return [...this._m.keys()][i] ?? null; }
    getItem(k) { return this._m.get(String(k)) ?? null; }
    setItem(k, v) { this._m.set(String(k), String(v)); }
    removeItem(k) { this._m.delete(String(k)); }
    clear() { this._m.clear(); }
  }
  const named = (s) => new Proxy(s, { get: (t, k) => (k in t ? t[k] : t._m.get(k)), set: (t, k, v) => ((k in t ? (t[k] = v) : t._m.set(k, String(v))), true) });
  this.Storage = Storage; this.window = this; this.localStorage = named(new Storage()); this.sessionStorage = named(new Storage());
  ${src}; this.watch = watchWindowEvents;`;
  for (let i = 0; i < 2; i++) {
    const ctx: any = vm.createContext({ EventTarget, Event, CustomEvent, StorageEvent, location: { href: '' } });
    vm.runInContext(page, ctx);
    pages.push({ ss: ctx.sessionStorage, ctx, inbox: [], api: ctx.watch((m: any) => toNative.push([i, m]), () => {}) });
  }
  const deliver = (p: Page, all = false) => { while (p.inbox.length && (all || rand(3) === 0)) p.api.session(p.inbox.shift()!); };
  vm.runInContext('sessionStorage.np = "kept"', pages[1].ctx); // not sent: it stays in this page, as in Chrome
  let wrong = 0;
  for (let n = 1; n <= 60; n++) {
    for (const [i, p] of pages.entries()) {
      p.ss.setItem(`r${i}`, String(n));
      if (n % 7 === 0) p.ss.setItem('shared', `${i}:${n}`); // one key both write
      if (n === 40 && i === 0) {
        while (toNative.length) take();
        for (const q of pages) deliver(q, true);
        assert.equal(pages[1].ss.getItem('np'), 'kept', 'another page\'s writes leave it');
        p.ss.clear(); p.ss.setItem('r0', String(n));
      }
      while (toNative.length && rand(4) !== 0) take();
      deliver(pages[rand(2)]);
      if (p.ss.getItem(`r${i}`) !== String(n)) wrong++;
    }
  }
  assert.equal(wrong, 0, 'each page read back its last write');
  while (toNative.length) take();
  for (const p of pages) deliver(p, true);
  const copy = (p: Page) => Object.fromEntries([...Array(p.ss.length).keys()].map((i) => p.ss.key(i)!).map((k) => [k, p.ss.getItem(k)]));
  assert.deepEqual(copy(pages[0]), Object.fromEntries(area));
  assert.deepEqual(copy(pages[1]), Object.fromEntries(area));
  assert.equal(area.get('r0'), '60');
  assert.equal(area.get('r1'), '60');
  assert.equal(pages[1].ss.getItem('np'), null, 'a clear() in another page removes it, as in Chrome');
});

test('the Vela banner: its write reaches native before its event', () => {
  (g.localStorage as Storage).setItem('cookie-consent', 'all');
  win.dispatchEvent(new CustomEvent('cookie-consent-update', { detail: 'all' }));
  assert.deepEqual(sent().map((m) => m.type), ['storage', 'event']);
});

// Android's __nnWeb has only the natives nn_js_host.c lists (WEB_NAMES): without "windowEvent" there, native's window
// events silently reached no page (`?.()`; found on the emulator, island-window-events §2)
test('both twins expose __nnWeb.windowEvent and route the page messages', async () => {
  const fs = await import('node:fs');
  const read = (f: string) => fs.readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8');
  assert.match(read('android/runtime/js/nn_js_host.c').match(/WEB_NAMES\[\] = \{[\s\S]*?\};/)![0], /"windowEvent"/);
  assert.match(read('android/runtime/kotlin/dev/nextnative/js/NNWebBridge.kt'), /"windowEvent" ->/);
  assert.match(read('ios/Runtime/JS/Web/NNWebHost.swift'), /add\("windowEvent"/);
  for (const f of ['ios/Runtime/WebIslands/NNWebIslandView.swift', 'android/runtime/kotlin/dev/nextnative/web/NNWebIslandView.kt'])
    assert.match(read(f), /"event"[\s\S]{0,200}"storage"/, f);
  // sessionStorage (edge-logged-in): a page's write is the session area's, and a page gets the area when it is ready
  for (const f of ['ios/Runtime/WebIslands/NNWebIslandView.swift', 'android/runtime/kotlin/dev/nextnative/web/NNWebIslandView.kt'])
    assert.match(read(f), /"storage"[\s\S]{0,200}"session"[\s\S]{0,120}pageWroteSession/, f);
  for (const f of ['ios/Runtime/WebIslands/NNWebIslands.swift', 'android/runtime/kotlin/dev/nextnative/web/NNWebIslands.kt']) {
    assert.match(read(f), /"ready"[\s\S]{0,600}sendSessionArea\(/, f);
    assert.match(read(f), /__nnWebIsland\.session/, f);
  }
});
