// The sonner shim (src/runtime/shims/sonner.js): a toast card is as wide as its toaster. sonner's stylesheet makes
// every `[data-sonner-toast]` `box-sizing: border-box`; the shim's card has `width: 100%`, padding 16 and a 1 px
// border, so without it the card was 34 px wider than the toaster (npm-sample-leftovers: 404 pt on a 402 pt iPhone,
// Chrome 370). Run: node --experimental-strip-types --no-warnings src/compiler/test/sonner-shim.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Toaster, toast } from '../../runtime/shims/sonner.js';

test('a toast card is border-box (its width includes padding and border, as sonner\'s CSS has it)', () => {
  const quiet = console.error; console.error = () => {}; // (React DOM's warnings about the shim's `$nn…` props)
  try {
    toast('My first toast');
    toast.custom(() => h('b', null, 'custom'));
    const html = renderToStaticMarkup(h(Toaster));
    const cards = [...html.matchAll(/<li [^>]*style="([^"]*)"/g)].map((m) => m[1]);
    assert.equal(cards.length, 2, html);
    for (const style of cards) assert.match(style, /(^|;)box-sizing:border-box/, style);
    assert.match(cards.find((s) => s.includes('padding'))!, /width:100%/);
    // the mobile toaster: inset by 16 on both sides (sonner's mobile offset), no width of its own
    assert.match(html, /<ol [^>]*style="[^"]*left:16px;right:16px/);
    // and no UA list margins / padding: sonner's own `margin: 0; padding: 0` (sample-handovers: the UA's 1em margin put
    // the stack 32px above the viewport's bottom natively, sonner 16)
    const ol = html.match(/<ol [^>]*style="([^"]*)"/)![1];
    assert.match(ol, /(^|;)margin:0(;|$)/, ol);
    assert.match(ol, /(^|;)padding:0(;|$)/, ol);
  } finally { console.error = quiet; }
});

// ---- contrarian-review-2 (cr2-sec): toastClosed (native: a card's exit animation ended, NNToast.swift / NNToastLayer.kt)
// drives what JS drops, in a client render with the islands' host config ----
import { createRequire, register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  return next(s === 'react-reconciler/constants' ? 'react-reconciler/constants.js' : s, c);
}`));
let fresh = 0;
async function toaster(props: Record<string, unknown> = {}) {
  const g = globalThis as { addEventListener?: unknown; removeEventListener?: unknown };
  g.addEventListener ??= () => {}; g.removeEventListener ??= () => {}; // (useViewportWidth: the window's resize)
  const { createHostConfig } = await import('../../runtime/host-config.js');
  const sonner = await import(`../../runtime/shims/sonner.js?cr2=${fresh++}`); // (its toasts are module state)
  const host = createHostConfig({ commit() {} });
  const reconciler = createRequire(import.meta.url)('react-reconciler')(host.config);
  const r = reconciler.createContainer({ rootId: -1 }, 1, null, false, null, '', console.error, console.error, console.error, () => {});
  const act = (fn: () => void) => { reconciler.flushSyncFromReconciler(fn); reconciler.flushSyncWork(); reconciler.flushPassiveEffects(); reconciler.flushSyncWork(); };
  act(() => reconciler.updateContainerSync(h(sonner.Toaster, props), r, null, null));
  type Inst = { localName: string; props: Record<string, any> };
  const all = () => [...(host.instances as Map<number, Inst>).values()];
  /** the cards native has: id -> ending */
  const cards = () => Object.fromEntries(all().filter((i) => i.props.$nnToast).map((i) => [i.props.$nnToast.id, i.props.$nnToast.ending]));
  const closed = (id: string) => act(() => all().find((i) => i.localName === 'nn-toaster')!.props.onToastClosed({ id }));
  return { toast: sonner.toast, act, cards, closed };
}

// A toast shown again under its id after its dismissal, per delay, as Chrome 158 shows it with sonner 2.0.8
// (dom-restyle-after-move-skeptic data/chrome-toast: 0 ms shown, 50-200 ms lost, from 250 ms shown). 0 ms: the toast on
// screen, updated. 50-200 ms: web sonner merges it into the leaving card, so it is lost (dom-restyle-after-move's
// shim showed it: the check that failed before its skeptic fix). 250-300 ms: web sonner has unmounted the old card, a
// new toast; natively the old card's 400 ms exit still runs and its toastClosed dropped the new toast (MAIN before
// dom-restyle-after-move); a toast that is not leaving keeps its card and native shows it once the exit ends
// (NNToastLayer.kt arrange after the exit, NNToast.swift's flush after it).
for (const [delay, shown] of [[0, true], [50, false], [100, false], [200, false], [250, true], [300, true]] as const) {
  test(`a toast shown again ${delay} ms after its dismissal is ${shown ? 'shown' : 'lost'} (Chrome)`, async (t) => {
    const quiet = console.error; console.error = () => {};
    try {
      t.mock.timers.enable({ apis: ['setTimeout', 'Date'] }); // (frames: setTimeout 16 ms without requestAnimationFrame)
      const { toast, act, cards, closed } = await toaster();
      act(() => toast('saved', { id: 'save', duration: Infinity }));
      act(() => toast.dismiss('save'));
      assert.deepEqual(cards(), { save: true }, 'leaving');
      for (let ms = 0; ms < delay; ms += 10) act(() => t.mock.timers.tick(10));
      act(() => toast('saved again', { id: 'save', duration: Infinity })); // while native slides the old card out
      assert.deepEqual(cards(), { save: !shown });
      closed('save'); // the old card's exit ended
      assert.deepEqual(cards(), shown ? { save: false } : {}, shown ? 'the toast shown again is there' : 'gone, as on the web');
      if (!shown) return;
      act(() => toast.dismiss('save'));
      closed('save');
      assert.deepEqual(cards(), {}, 'its own exit then drops it');
    } finally { console.error = quiet; }
  });
}

test('a leaving card stays until native says its exit ended, however long the card\'s transition', async (t) => {
  const quiet = console.error; console.error = () => {};
  try {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    // native's exit lasts the card's transition-duration (NNToast.swift exit: timing.duration; NNToastLayer.kt
    // duration * 1000): an app's toastOptions.style can make it 1.5 s
    const { toast, act, cards, closed } = await toaster({ toastOptions: { style: { transitionDuration: '1500ms' } } });
    act(() => toast('slow', { id: 'slow', duration: Infinity }));
    act(() => toast.dismiss('slow'));
    act(() => t.mock.timers.tick(1200));
    assert.deepEqual(cards(), { slow: true }, 'still leaving at 1.2 s: its element (what native animates) is kept');
    closed('slow');
    assert.deepEqual(cards(), {});
  } finally { console.error = quiet; }
});
