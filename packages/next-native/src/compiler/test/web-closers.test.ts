// Android Back in a web island's page (src/runtime/webview/closers.js, island.js `closeRequest`): Chrome on Android
// sends Back to the page as a close request (HTML's close requests): the newest open modal dialog, auto popover or
// CloseWatcher closes. On MAIN the app's Back never reached an island's page: a dialog opened from a WebView stayed
// open and the app closed under it (ui-sdk-compat). The page reports whether it has one, so native's Back decides at
// once. Stub DOM: toggle / close events as Chrome fires them, a CloseWatcher with requestClose / destroy.
import assert from 'node:assert/strict';
import test from 'node:test';

const listeners = new Map<string, ((e: unknown) => void)[]>();
class FakeElement {
  localName: string; popover: string | null; modal = false; isConnected = true; log: string[] = [];
  attrs: Record<string, string> = {};
  constructor(localName: string, popover: string | null = null, attrs: Record<string, string> = {}) {
    this.localName = localName; this.popover = popover; this.attrs = attrs;
  }
  getAttribute(name: string) { return this.attrs[name] ?? null; }
  matches(sel: string) {
    if (sel === ':modal') return this.modal;
    return this.popover !== null && this.popover !== 'manual' && this.popover !== 'hint';
  }
  requestClose() { this.log.push('requestClose'); }
  close() { this.log.push('close'); }
  hidePopover() { this.log.push('hidePopover'); }
}
class FakeWatcher {
  handlers: ((e: unknown) => void)[] = []; log: string[] = [];
  constructor(_options?: unknown) {}
  addEventListener(type: string, fn: (e: unknown) => void) { if (type === 'close') this.handlers.push(fn); }
  requestClose() { this.log.push('requestClose'); this.handlers.forEach((h) => h({})); }
  destroy() { this.log.push('destroy'); }
  close() { this.handlers.forEach((h) => h({})); }
}
const g = globalThis as Record<string, unknown>;
Object.assign(g, {
  Element: FakeElement,
  window: g,
  CloseWatcher: FakeWatcher,
  addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
});
const fire = (type: string, e: Record<string, unknown>) => (listeners.get(type) ?? []).forEach((fn) => fn(e));
const { watchClosers } = await import('../../runtime/webview/closers.js');
const posted: { type: string; on: boolean }[] = [];
const closeRequest = watchClosers((m: { type: string; on: boolean }) => posted.push(m));
const Watcher = g.CloseWatcher as new () => FakeWatcher;

test('web island close requests: Back closes the newest of modal dialog, auto popover and CloseWatcher', () => {
  assert.equal(closeRequest(), false, 'nothing open: Back goes on (history)');
  const dialog = new FakeElement('dialog'); dialog.modal = true;
  fire('toggle', { target: dialog, newState: 'open' });
  assert.deepEqual(posted.at(-1), { type: 'closeable', on: true });
  const menu = new FakeElement('div', 'auto');
  fire('toggle', { target: menu, newState: 'open' });
  const watcher = new Watcher();
  // the newest first: the watcher (a library's own, as UI SDK makes on Android), then the popover, then the dialog
  assert.equal(closeRequest(), true);
  assert.deepEqual(watcher.log, ['requestClose']);
  assert.equal(closeRequest(), true);
  assert.deepEqual(menu.log, ['hidePopover']);
  fire('toggle', { target: menu, newState: 'closed' });
  assert.equal(closeRequest(), true);
  assert.deepEqual(dialog.log, ['requestClose']);
  fire('close', { target: dialog });
  assert.deepEqual(posted.at(-1), { type: 'closeable', on: false }, 'all closed: native hears it once');
  assert.equal(posted.filter((m) => m.on).length, 1, 'one message per change of state');
  assert.equal(closeRequest(), false);
});

test('web island close requests: what Back does not close in Chrome is not reported', () => {
  const before = posted.length;
  const nonModal = new FakeElement('dialog'); // show(): not modal
  fire('toggle', { target: nonModal, newState: 'open' });
  const manual = new FakeElement('div', 'manual');
  fire('toggle', { target: manual, newState: 'open' });
  assert.equal(posted.length, before);
  assert.equal(closeRequest(), false);
  // a destroyed watcher and a removed element are skipped
  const w = new Watcher(); w.destroy();
  const gone = new FakeElement('div', 'auto');
  fire('toggle', { target: gone, newState: 'open' });
  gone.isConnected = false;
  assert.equal(closeRequest(), false);
  assert.deepEqual(gone.log, []);
  assert.deepEqual(posted.at(-1), { type: 'closeable', on: false });
});

// skeptic (ui-sdk-compat): Chrome on Android, emulator-5580, 156.0.8078.79
test('web island close requests: a dialog\'s closedby state decides, as in Chrome on Android', () => {
  // modal + closedby="none": Back leaves the page, the dialog stays (MAIN of this branch closed it: requestClose)
  const none = new FakeElement('dialog', null, { closedby: 'none' }); none.modal = true;
  fire('toggle', { target: none, newState: 'open' });
  assert.deepEqual(posted.at(-1), { type: 'closeable', on: false });
  assert.equal(closeRequest(), false);
  assert.deepEqual(none.log, []);
  fire('close', { target: none });
  // non-modal + closedby="any" (and "closerequest"): Back closes it (cancel, close) instead of leaving
  for (const v of ['any', 'closeRequest']) {
    const d = new FakeElement('dialog', null, { closedby: v });
    fire('toggle', { target: d, newState: 'open' });
    assert.deepEqual(posted.at(-1), { type: 'closeable', on: true }, v);
    assert.equal(closeRequest(), true);
    assert.deepEqual(d.log, ['requestClose']);
    fire('close', { target: d });
    assert.deepEqual(posted.at(-1), { type: 'closeable', on: false });
  }
  // modal + closedby="any": closes too
  const any = new FakeElement('dialog', null, { closedby: 'any' }); any.modal = true;
  fire('toggle', { target: any, newState: 'open' });
  assert.equal(closeRequest(), true);
  fire('close', { target: any });
});

test('web island close requests: an element removed while open is not a close request (Back goes on at once)', () => {
  // React's {open && <dialog/>}: unmounted while open, no toggle / close event; MAIN of this branch kept it, the next
  // Back did nothing. Now closeRequest answers false (native goes on with the same Back) and native hears off.
  for (const make of [() => { const d = new FakeElement('dialog'); d.modal = true; return d; }, () => new FakeElement('div', 'auto')]) {
    const el = make();
    fire('toggle', { target: el, newState: 'open' });
    assert.deepEqual(posted.at(-1), { type: 'closeable', on: true });
    el.isConnected = false;
    assert.equal(closeRequest(), false, el.localName);
    assert.deepEqual(el.log, []);
    assert.deepEqual(posted.at(-1), { type: 'closeable', on: false });
  }
  // under one still open: that one closes, the removed one is skipped
  const below = new FakeElement('div', 'auto');
  fire('toggle', { target: below, newState: 'open' });
  const removed = new FakeElement('div', 'auto');
  fire('toggle', { target: removed, newState: 'open' });
  removed.isConnected = false;
  assert.equal(closeRequest(), true);
  assert.deepEqual(below.log, ['hidePopover']);
  assert.deepEqual(removed.log, []);
  fire('toggle', { target: below, newState: 'closed' });
  assert.deepEqual(posted.at(-1), { type: 'closeable', on: false });
});
