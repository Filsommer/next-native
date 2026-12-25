// Focus between a web island's page and the native page (src/runtime/webview/focus.js, island.js `blur`): the page
// reports whether it has a focused element, and a tap on native content blurs it, as a tap outside a field does in
// Chrome / Safari (the field's focusout runs, the keyboard goes). On MAIN a native tap left the island's field focused
// with the keyboard up (web-island-focus-keyboard (c)). Stub DOM: focusin / focusout listeners, activeElement, blur().
import assert from 'node:assert/strict';
import test from 'node:test';

const listeners = new Map<string, ((e: unknown) => void)[]>();
const body = { id: 'body', blur() {} };
const doc = { body, documentElement: { id: 'html' }, activeElement: body as unknown };
class FakeField {
  id: string; blurs = 0;
  constructor(id: string) { this.id = id; }
  focus() { doc.activeElement = this; fire('focusin', { target: this }); }
  blur() { this.blurs++; doc.activeElement = body; fire('focusout', { target: this }); }
  getBoundingClientRect() { return { left: 1, top: 2, width: 3, height: 4 }; }
}
const g = globalThis as Record<string, unknown>;
Object.assign(g, {
  document: doc,
  addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
});
const fire = (type: string, e: Record<string, unknown>) => (listeners.get(type) ?? []).forEach((fn) => fn(e));
const tick = () => new Promise((r) => setTimeout(r, 5));
const { watchFocus } = await import('../../runtime/webview/focus.js');
const posted: { type: string; on: boolean }[] = [];
const blur = watchFocus((m: { type: string; on: boolean }) => posted.push(m));

test('web island focus: the page reports a focused element once, and a native tap blurs it', async () => {
  blur(); // nothing focused: no-op
  assert.deepEqual(posted, []);
  const a = new FakeField('a'), b = new FakeField('b');
  a.focus();
  assert.deepEqual(posted, [{ type: 'focused', on: true }]);
  // focus moving on inside the page (a -> b): no message
  a.blur(); b.focus(); await tick();
  assert.deepEqual(posted, [{ type: 'focused', on: true }]);
  // the native tap: b blurs (its focusout runs), the page reports none
  blur(); await tick();
  assert.equal(b.blurs, 1);
  assert.equal(doc.activeElement, body);
  assert.deepEqual(posted, [{ type: 'focused', on: true }, { type: 'focused', on: false }]);
});

// a11y-keyboard-reach: hardware Tab at the island's place in the native order (DOM/NNFocus, both twins). Native drives
// every Tab: `enter(forward)` focuses the page's first (last) stop, `tab(forward)` the next one after a Tab keydown the
// page may prevent (its own focus trap), and past the ends (or with no stop) the page blurs and posts `tabOut`.
// MAIN: no enter / tab (Tab never entered an island's page).
test('web island Tab: enter, tab through the stops, out at either end, a prevented keydown keeps focus', () => {
  class Stop extends FakeField {
    keydowns = 0; prevent = false;
    dispatchEvent() { this.keydowns++; return !this.prevent; }
  }
  (globalThis as Record<string, unknown>).KeyboardEvent = class { type: string; constructor(type: string) { this.type = type; } };
  const x = new Stop('x'), y = new Stop('y');
  let list: Stop[] = [x, y];
  const out: { type: string; forward?: boolean }[] = [];
  const f = watchFocus((m: { type: string; forward?: boolean }) => { if (m.type === 'tabOut') out.push(m); }, () => list);
  f.enter(true);
  assert.equal(doc.activeElement, x, 'Tab into the island: its first stop');
  f.tab(true);
  assert.equal(doc.activeElement, y);
  f.tab(true);
  assert.deepEqual(out, [{ type: 'tabOut', forward: true }], 'past the last: out, forward');
  assert.equal(doc.activeElement, body, 'the page blurred');
  f.enter(false);
  assert.equal(doc.activeElement, y, 'Shift-Tab into the island: its last stop');
  y.prevent = true;
  f.tab(false);
  assert.equal(doc.activeElement, y, 'a prevented Tab keydown: the page moved focus itself (or kept it)');
  y.prevent = false;
  f.tab(false); f.tab(false);
  assert.deepEqual(out.at(-1), { type: 'tabOut', forward: false }, 'before the first: out, backward');
  list = [];
  f.enter(true);
  assert.equal(out.length, 3, 'no stop: passed on at once');
});

// a11y-keyboard-reach skeptic §3.2: a stop that takes no focus (a button in a closed <details> where the list's test
// missed it, a disabled fieldset's control) is passed over, not the island's end; focus outside the list (a radio the
// arrows checked, tabindex -1) goes on from its place in the tree, not from the island's first stop. MAIN: Tab after
// `refuses` posted tabOut (forward: `late` unreachable; backward: `early`), and Tab from `minus` went back to `early`.
test('web island Tab: a stop refusing focus is passed over; focus outside the list goes on from its tree place', () => {
  const tree: Stop2[] = [];
  class Stop2 extends FakeField {
    refuse = false;
    constructor(id: string) { super(id); tree.push(this); }
    focus() { if (!this.refuse) super.focus(); }
    dispatchEvent() { return true; }
    compareDocumentPosition(other: Stop2) { return tree.indexOf(other) > tree.indexOf(this) ? 4 : 2; }
  }
  const early = new Stop2('early'), refuses = new Stop2('refuses'), minus = new Stop2('minus'), late = new Stop2('late');
  refuses.refuse = true;
  const list = [early, refuses, late]; // (minus: tabindex -1, focusable but not in the order)
  const out: { forward?: boolean }[] = [], reveals: unknown[] = [];
  const f = watchFocus((m: { type: string; forward?: boolean; rect?: number[] }) => { if (m.type === 'tabOut') out.push(m); if (m.type === 'reveal') reveals.push(m.rect); }, () => list);
  f.enter(true);
  assert.deepEqual(reveals, [[1, 2, 3, 4]], 'skeptic §3.4: the focused control\'s rect for native to scroll into view');
  f.tab(true);
  assert.equal(doc.activeElement, late, 'forward past the refusing stop');
  f.tab(false);
  assert.equal(doc.activeElement, early, 'backward past it');
  assert.equal(out.length, 0, 'no tabOut');
  minus.focus();
  f.tab(true);
  assert.equal(doc.activeElement, late, 'Tab from minus: the next stop after it in the tree');
  minus.focus();
  f.tab(false);
  assert.equal(doc.activeElement, early, 'Shift-Tab from minus: the stop before it');
  refuses.refuse = true; early.blur();
  const only = watchFocus((m: { type: string; forward?: boolean }) => { if (m.type === 'tabOut') out.push(m); }, () => [refuses]);
  only.enter(true);
  assert.deepEqual(out, [{ type: 'tabOut', forward: true }], 'every stop refuses: out');
});

// a11y-keyboard-reach skeptic §3.3 (iOS): WebKit delivers no hardware Space / arrows to a script-focused button or radio
// of an island's page, so native forwards them (`key`): a cancelable keydown at the focused element, then Chrome's
// default action (Space / Enter click a button, Space a checkbox), a prevented keydown nothing, an unused key a
// `keyScroll` for native (Space: PageDown, Shift-Space: PageUp), keyup after. MAIN: no `key` (nothing reached the page).
test('web island keys from native: keydown, Chrome\'s default action, unused keys scroll natively', () => {
  const events: string[] = [];
  class El extends FakeField {
    localName: string; type: string; prevent = false;
    constructor(id: string, localName: string, type = '') { super(id); this.localName = localName; this.type = type; }
    dispatchEvent(e: { type: string; key?: string; shiftKey?: boolean }) { events.push(`${e.type} ${e.key}${e.shiftKey ? ' shift' : ''}`); return !(this.prevent && e.type === 'keydown'); }
    click() { events.push('click ' + this.id); }
  }
  (globalThis as Record<string, unknown>).KeyboardEvent = class { type: string; key: string; shiftKey: boolean; constructor(type: string, init: { key: string; shiftKey: boolean }) { this.type = type; this.key = init.key; this.shiftKey = init.shiftKey; } };
  const posted: unknown[] = [];
  const f = watchFocus((m: { type: string }) => { if (m.type === 'keyScroll') posted.push(m); }, () => []);
  const button = new El('b', 'button'), link = new El('l', 'a');
  button.focus();
  f.key(' ', false);
  assert.deepEqual(events, ['keydown  ', 'click b', 'keyup  '], 'Space on a button: keydown, click, keyup');
  events.length = 0;
  f.key('ArrowDown', false);
  assert.deepEqual(posted, [{ type: 'keyScroll', key: 'ArrowDown' }], 'an arrow a button leaves unused: native scrolls');
  button.prevent = true; events.length = 0;
  f.key('Enter', false);
  assert.deepEqual(events, ['keydown Enter', 'keyup Enter'], 'a prevented keydown: no click (keyup still)');
  link.focus(); posted.length = 0;
  f.key(' ', true);
  assert.deepEqual(posted, [{ type: 'keyScroll', key: 'PageUp' }], 'Shift-Space on a link: a page up');
});
