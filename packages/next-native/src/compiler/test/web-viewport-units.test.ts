// whole-page-island-blank-fix: viewport units in a web island page's inline styles and in the rules it adds at run time
// read the app window (`--nn-vh` / `--nn-vw`, viewport.js `units`), as the build's islands.css does. The engine's are
// the WebView's, as tall as the island's content: an inline `min-height: 100vh` grew the island without end on iOS.
// On a stub page: a MutationObserver whose records the test delivers, CSSStyleDeclarations of a few properties.
import assert from 'node:assert/strict';
import test from 'node:test';

class Style {
  props = new Map<string, [string, string]>();
  constructor(init: Record<string, string> = {}) { for (const [k, v] of Object.entries(init)) this.props.set(k, [v, '']); }
  get length() { return this.props.size; }
  get cssText() { return [...this.props].map(([k, [v, p]]) => `${k}: ${v}${p ? ' !' + p : ''};`).join(' '); }
  getPropertyValue(k: string) { return this.props.get(k)?.[0] ?? ''; }
  getPropertyPriority(k: string) { return this.props.get(k)?.[1] ?? ''; }
  setProperty(k: string, v: string, p = '') { this.props.set(k, [v, p]); sets.push(k); }
  [i: number]: string;
}
const sets: string[] = [];
const indexed = (s: Style) => new Proxy(s, { get: (t, k) => typeof k === 'string' && /^\d+$/.test(k) ? [...t.props.keys()][+k] : (t as any)[k] });
class El {
  tagName = 'DIV'; nodeType = 1; style: Style; firstElementChild = null;
  constructor(init: Record<string, string>) { this.style = indexed(new Style(init)); }
  hasAttribute(n: string) { return n === 'style' && this.style.length > 0; }
  matches() { return false; }
}
const rule = (init: Record<string, string>) => ({ style: indexed(new Style(init)) });
let deliver: (records: unknown[]) => void = () => {};
const g = globalThis as any;
g.MutationObserver = class { constructor(f: typeof deliver) { deliver = f; } observe() {} };
class CSSStyleSheet {
  cssRules: unknown[] = [];
  ownerNode: unknown;
  constructor(owner: unknown) { this.ownerNode = owner; }
  insertRule(r: unknown, i = 0) { this.cssRules.splice(i, 0, r); return i; }
}
const html = { style: new Style(), matches: () => false };
const builtSheet = new CSSStyleSheet({ isConnected: true, matches: (s: string) => s.includes('islands.css') });
builtSheet.cssRules.push(rule({ 'min-height': 'calc(100svh - 15rem)' })); // (the build's: compiler/web-islands.ts made it the window's)
const win = new EventTarget() as any;
Object.defineProperty(win, "innerWidth", { configurable: true, get: () => 402 });
Object.defineProperty(win, "innerHeight", { configurable: true, get: () => 3430 }); // (the page's own: the WebView as tall as its content)
win.CSSStyleSheet = CSSStyleSheet;
win.document = { documentElement: html, styleSheets: [builtSheet], querySelectorAll: () => [] };
g.window = win;

test('inline styles and run-time rules: their viewport units are the window\'s', async () => {
  const { units, setViewport } = await import('../../runtime/webview/viewport.js');
  assert.equal(units('100vh'), 'calc(var(--nn-vh, 1vh) * 100)');
  assert.equal(units('calc(100dvh - 20px)'), 'calc(calc(var(--nn-vh, 1vh) * 100) - 20px)');
  assert.equal(units('max(10vmin, 50svw)'), 'max(calc(min(var(--nn-vw, 1vw), var(--nn-vh, 1vh)) * 10), calc(var(--nn-vw, 1vw) * 50))');
  assert.equal(units(units('-50lvh')), units('-50lvh'), 'its own form (and the build\'s) stays as it is');
  assert.equal(units('h100vh 1px'), 'h100vh 1px', 'not a number before the unit');

  // a rule Emotion inserts before the mount (the window not known yet: its media later, its units now)
  const emotion = new CSSStyleSheet({ isConnected: true, matches: () => false });
  win.CSSStyleSheet.prototype.insertRule.call(emotion, rule({ 'min-height': '100vh', 'color': 'red' }));
  assert.equal((emotion.cssRules[0] as any).style.getPropertyValue('min-height'), 'calc(var(--nn-vh, 1vh) * 100)');
  assert.equal((emotion.cssRules[0] as any).style.getPropertyValue('color'), 'red');

  setViewport([402, 778]);
  assert.equal(html.style.getPropertyValue('--nn-vh'), '7.78px');
  assert.equal((builtSheet.cssRules[0] as any).style.getPropertyValue('min-height'), 'calc(100svh - 15rem)', 'the build\'s sheet is not walked');

  // React's inline style on a new element (set before it is inserted) and a later change of it (an attribute record)
  const hero = new El({ 'min-height': '100vh', 'padding': '2rem' });
  deliver([{ type: 'childList', target: {}, addedNodes: [hero] }]);
  assert.equal(hero.style.getPropertyValue('min-height'), 'calc(var(--nn-vh, 1vh) * 100)');
  hero.style.setProperty('height', 'calc(50dvh + 1px)', 'important');
  sets.length = 0;
  deliver([{ type: 'attributes', attributeName: 'style', target: hero }]);
  assert.equal(hero.style.getPropertyValue('height'), 'calc(calc(var(--nn-vh, 1vh) * 50) + 1px)');
  assert.equal(hero.style.getPropertyPriority('height'), 'important', 'its priority kept');
  assert.deepEqual(sets, ['height'], 'only the declaration with a unit is set again');
  sets.length = 0;
  deliver([{ type: 'attributes', attributeName: 'style', target: hero }]); // (the record of that change)
  assert.deepEqual(sets, [], 'its own change: nothing to do (no loop)');

  // a rule inserted after the mount
  win.CSSStyleSheet.prototype.insertRule.call(emotion, rule({ 'height': '100lvh' }), 1);
  assert.equal((emotion.cssRules[1] as any).style.getPropertyValue('height'), 'calc(var(--nn-vh, 1vh) * 100)');
});

test('<html>\'s style attribute rewritten (island.js theme: color-scheme): --nn-vw / --nn-vh come back', async () => {
  // scaffold-eth (island-page-geometry): next-themes' `style="color-scheme: light"` on <html> reached the island page
  // right after the mount and erased the window's units: `min-h-screen` fell back to the WebView's 1vh, 0 px on Android
  const { setViewport } = await import('../../runtime/webview/viewport.js');
  setViewport([427, 876]);
  assert.equal(html.style.getPropertyValue('--nn-vh'), '8.76px');
  html.style.props.clear(); // setAttribute('style', 'color-scheme: light')
  html.style.props.set('color-scheme', ['light', '']);
  deliver([{ type: 'attributes', attributeName: 'style', target: html }]);
  assert.deepEqual([html.style.getPropertyValue('--nn-vw'), html.style.getPropertyValue('--nn-vh'), html.style.getPropertyValue('color-scheme')],
    ['4.27px', '8.76px', 'light'], 'the window\'s units back, the page\'s own style kept');
  const n = sets.length;
  deliver([{ type: 'attributes', attributeName: 'style', target: html }]); // (the record of that change)
  assert.equal(sets.length, n, 'nothing set again: no loop');
});

test('fractional viewports settle when CSS serializes pixels with fewer digits', async () => {
  const { setViewport } = await import('../../runtime/webview/viewport.js');
  const width = 411.42857142857144, height = 866.2857142857143;
  const originals = html.style;
  class RoundedStyle extends Style {
    override getPropertyValue(k: string) {
      const v = super.getPropertyValue(k);
      // Actual CSSOM strings returned by Android WebView 109 on two fractional dimensions.
      if (v === width / 100 + 'px') return '4.11429px';
      if (v === height / 100 + 'px') return '8.66286px';
      return v;
    }
  }
  const changed = () => deliver([{ type: 'attributes', attributeName: 'style', target: html }]);
  html.style = new RoundedStyle();
  sets.length = 0;
  try {
    setViewport([width, height]);
    changed();
    assert.deepEqual(sets, ['--nn-vw', '--nn-vh'], 'observing our own writes must not schedule another style mutation');
    assert.equal(html.style.props.get('--nn-vw')?.[0], width / 100 + 'px', 'write the full precision value');
    sets.length = 0;
    html.style.props.delete('--nn-vh');
    changed();
    changed();
    assert.deepEqual(sets, ['--nn-vh'], 'restore just the missing unit once');
    html.style.props.set('--nn-vw', ['5px', '']);
    sets.length = 0;
    changed();
    changed();
    assert.deepEqual(sets, ['--nn-vw'], 'repair an overwritten unit once');
    sets.length = 0;
    setViewport([height, width]);
    changed();
    assert.deepEqual(sets, ['--nn-vw', '--nn-vh'], 'rotation replaces both units once');
    assert.equal(html.style.getPropertyValue('--nn-vh'), '4.11429px');
    assert.equal(html.style.getPropertyValue('--nn-vw'), '8.66286px');
  } finally {
    html.style = originals;
    sets.length = 0;
  }
});
