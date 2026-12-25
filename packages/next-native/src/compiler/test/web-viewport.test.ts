// A web island's page sees the app window's viewport (src/runtime/webview/viewport.js, SPEC §12; island-viewport-media):
// its `@media` width / height / aspect-ratio / orientation conditions, matchMedia (with change events), innerWidth /
// innerHeight / <html>'s clientWidth and a resize event on a change, while the page's own size stays what overlays.js
// sizes by. On a stub window: the engine's matchMedia answers only the constant features the substitution writes.
import assert from 'node:assert/strict';
import test from 'node:test';

const TRUE = '(min-width: 0px)', FALSE = '(min-width: 1000000px)';
// the engine: the page's own viewport is the island's box (300 × 500); a query is one of the constants, or a feature
// it evaluates against the box
const box = { w: 300, h: 500 };
const counts = { calls: 0, attached: 0 }; // engine matchMedia calls, engine change listeners attached
type EngineList = { media: string; matches: boolean; addEventListener(): void; removeEventListener(): void };
const engine = (q: string): EngineList => {
  counts.calls++;
  const one = (s: string): boolean => {
    s = s.trim();
    if (s === TRUE) return true;
    if (s === FALSE) return false;
    if (s.startsWith('not all and ')) return !one(s.slice('not all and '.length));
    const m = /^\(min-width: (\d+)px\)$/.exec(s);
    if (m) return box.w >= +m[1];
    if (s === '(prefers-color-scheme: dark)') return false;
    return s.split(' and ').length > 1 ? s.split(' and ').every(one) : false;
  };
  return { media: q, matches: q.split(',').some(one), addEventListener() { counts.attached++; }, removeEventListener() { counts.attached--; } };
};
class Rule {
  media: { mediaText: string };
  cssRules: Rule[];
  parentStyleSheet: unknown = null;
  constructor(media: string | null, kids: Rule[] = []) { this.media = media === null ? (undefined as any) : { mediaText: media }; this.cssRules = kids; }
}
const sm = new Rule('(min-width: 640px)'), v4 = new Rule('(width >= 40rem)'), range = new Rule('(48rem <= width < 64rem)');
const maxSm = new Rule('not all and (min-width: 640px)'), mixed = new Rule('(min-width: 768px) and (prefers-color-scheme: dark)');
const land = new Rule('(orientation: landscape)'), device = new Rule('(min-device-width: 640px)'), print = new Rule('print');
const layer = new Rule(null, [sm, new Rule(null, [v4])]); // @layer utilities { … .x { @media … } }
const sheet = { cssRules: [layer, range, maxSm, mixed, land, device, print], ownerNode: { isConnected: true } };
const events: string[] = [];
const html = { style: { props: {} as Record<string, string>, setProperty(k: string, v: string) { this.props[k] = v; } } };
Object.defineProperty(html, 'clientWidth', { configurable: true, get: () => box.w });
Object.defineProperty(html, 'clientHeight', { configurable: true, get: () => box.h });
const g = globalThis as any;
const HOLD = 300; // viewport.js: how long a window change's resize waits for the WebView's own
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const win = new EventTarget() as any;
Object.defineProperty(win, 'innerWidth', { configurable: true, get: () => box.w });
Object.defineProperty(win, 'innerHeight', { configurable: true, get: () => box.h });
win.matchMedia = engine;
win.addEventListener('resize', () => events.push('resize'));
win.document = { documentElement: html, styleSheets: [sheet] };
g.window = win;

test('a web island page: viewport media, matchMedia, innerWidth and vw/vh follow the window, the page keeps its size', async () => {
  const { setViewport, substitute, page } = await import('../../runtime/webview/viewport.js');
  // before the mount: the page's own
  assert.equal(win.innerWidth, 300);
  const md = win.matchMedia('(min-width: 768px)');
  const changes: boolean[] = [];
  md.addEventListener('change', (e: any) => changes.push(e.matches));
  assert.equal(md.matches, false);
  assert.equal(win.matchMedia('(prefers-color-scheme: dark)').media, '(prefers-color-scheme: dark)', 'other queries are the engine\'s own');

  setViewport([820, 1180]); // the iPad's portrait window
  assert.equal(win.innerWidth, 820);
  assert.equal(win.innerHeight, 1180);
  assert.equal((html as any).clientHeight, 1180, 'a fixed canvas reads the viewport before overlay promotion');
  assert.equal((html as any).clientWidth, 820, 'innerWidth - clientWidth stays 0 (scroll locks pad by it)');
  assert.deepEqual([page.width(), page.height()], [300, 500], 'overlays.js sizes by the page\'s own');
  assert.equal(html.style.props['--nn-vw'], '8.2px');
  assert.equal(html.style.props['--nn-vh'], '11.8px');
  assert.deepEqual(
    [sm, v4, range, maxSm, mixed, land, device, print].map((r) => r.media.mediaText),
    [TRUE, TRUE, `${TRUE}`, `not all and ${TRUE}`, `${TRUE} and (prefers-color-scheme: dark)`, FALSE, '(min-device-width: 640px)', 'print'],
    'nested rules too; device-* and other features stay the engine\'s');
  assert.equal(md.matches, true);
  assert.deepEqual(changes, [true], 'a list watched before the mount gets its change');
  assert.deepEqual(events, [], 'no resize at the mount');

  setViewport([1180, 820]); // landscape: 48rem <= 1180 < 64rem is false (1024)
  assert.equal(range.media.mediaText, FALSE);
  assert.equal(land.media.mediaText, TRUE);
  assert.equal(sm.media.mediaText, TRUE);
  assert.deepEqual(events, [], 'the window\'s resize waits for the WebView\'s own (the box at its new size)');
  await sleep(HOLD + 50);
  assert.deepEqual(events, ['resize'], 'a box that kept its size: the window\'s resize after the hold');
  setViewport([402, 874]); // a phone-width window: the breakpoints above it go off
  assert.deepEqual([sm, v4, maxSm].map((r) => r.media.mediaText), [FALSE, FALSE, `not all and ${FALSE}`]);
  assert.deepEqual(changes, [true, false]);
  assert.equal(win.matchMedia('(max-width: 639px)').matches, true);
  let fired = 0;
  const lg = win.matchMedia('(min-width: 1024px)');
  lg.onchange = () => fired++;
  setViewport([1366, 1024]);
  assert.equal(fired, 1, 'onchange');

  assert.equal(substitute('(min-width: 30em) and (max-aspect-ratio: 16/9), (height < 600px)'), `${TRUE} and ${TRUE}, ${FALSE}`);
  assert.equal(substitute('(width: calc(100px + foo))'), '(width: calc(100px + foo))', 'not understood: the engine\'s');
  assert.equal(substitute('(400px < width) and (orientation)'), `${TRUE} and ${TRUE}`);
  setViewport([426.6666666666667, 876]); // the Pixel 9 Pro's
  assert.deepEqual([win.innerWidth, (html as any).clientWidth], [427, 427], 'whole px, as Chrome\'s');
});

test('innerHeight: the page\'s own when it is taller than the window (it is never scrolled)', async () => {
  const { setViewport } = await import('../../runtime/webview/viewport.js');
  setViewport([427, 876]);
  assert.equal(win.innerHeight, 876, 'an island shorter than the window: the window\'s');
  box.h = 10000; // useWindowVirtualizer's getTotalSize() div: scrollY stays 0, no scroll events reach the page
  assert.equal(win.innerHeight, 10000, 'rows past the first screen must render (MAIN: 876, 23 of 200 rows)');
  box.h = 500;
});

test('matchMedia lists are unwatched when their last listener goes (MUI useMediaQuery / shadcn useIsMobile unmounts)', async () => {
  const { setViewport } = await import('../../runtime/webview/viewport.js');
  setViewport([820, 1180]);
  const attached = counts.attached;
  const f = () => {};
  for (let i = 0; i < 1000; i++) {
    const list = win.matchMedia('(min-width: 768px)');
    list.addEventListener('change', f);
    list.removeEventListener('change', f);
    const old = win.matchMedia('(max-width: 767px)');
    old.addListener(f);
    old.removeListener(f);
    const on = win.matchMedia('(min-width: 1024px)');
    on.onchange = f;
    on.onchange = null;
  }
  assert.equal(counts.attached, attached, 'no engine listener left');
  counts.calls = 0;
  setViewport([1180, 820]);
  assert.ok(counts.calls < 50, `a viewport change re-evaluates only the watched lists (${counts.calls} engine calls; MAIN 6000+)`);

  // once / signal / a duplicate add / handleEvent objects
  const list = win.matchMedia('(min-width: 1024px)'); // true at 1180
  const seen: string[] = [];
  const g = () => seen.push('g');
  list.addEventListener('change', g);
  list.addEventListener('change', g); // the same listener: once
  list.addEventListener('change', () => seen.push('once'), { once: true });
  const ac = new AbortController();
  list.addEventListener('change', { handleEvent: () => seen.push('signal') }, { signal: ac.signal });
  const before = counts.attached;
  setViewport([820, 1180]);
  assert.deepEqual(seen, ['g', 'once', 'signal']);
  ac.abort();
  setViewport([1180, 820]);
  assert.deepEqual(seen, ['g', 'once', 'signal', 'g']);
  list.removeEventListener('change', g);
  assert.equal(counts.attached, before - 1, 'the last listener gone: its engine listener too');
  counts.calls = 0;
  setViewport([820, 1180]);
  assert.equal(seen.length, 4);
  assert.ok(counts.calls < 10, `${counts.calls}`);
});

// island-media-leftovers: calc() values, @import <media>, the media / sizes attributes of <link> / <style> / <source> /
// <img>, and the WebView's own resize events
test('calc() / min() / max() / clamp() values in a media feature', async () => {
  const { setViewport, substitute } = await import('../../runtime/webview/viewport.js');
  setViewport([820, 1128]);
  assert.equal(substitute('(min-width: calc(767px + 1px))'), TRUE);
  assert.equal(substitute('(width >= calc(40rem + 1px))'), TRUE);
  assert.equal(substitute('(max-width: calc(48em - 0.02px))'), FALSE);
  assert.equal(substitute('((min-width: 1px) and (max-width: clamp(100px, 50vw, 1000px)))'), `(${TRUE} and ${FALSE})`, '50vw = 410');
  assert.equal(substitute('screen and (min-width: max(500px, 2 * 300px))'), `screen and ${TRUE}`);
  assert.equal(substitute('(min-width: calc((100px + 20px) * 7))'), FALSE, '840 px > 820');
  assert.equal(substitute('(min-width: calc(-1 * -800px))'), TRUE);
});

test('@import url() <media> and the rules of the imported sheet', async () => {
  const { setViewport } = await import('../../runtime/webview/viewport.js');
  const inner = new Rule('(min-width: 1024px)');
  const imported = Object.assign(new Rule(null), { media: { mediaText: '(min-width: 768px)' }, styleSheet: { cssRules: [inner] }, cssRules: undefined as any });
  win.document.styleSheets.push({ cssRules: [imported], ownerNode: { isConnected: true } });
  setViewport([900, 1128]);
  assert.deepEqual([imported.media.mediaText, inner.media.mediaText], [TRUE, FALSE]);
  setViewport([1180, 820]);
  assert.deepEqual([imported.media.mediaText, inner.media.mediaText], [TRUE, TRUE], 'their own texts kept');
  setViewport([402, 874]);
  assert.deepEqual([imported.media.mediaText, inner.media.mediaText], [FALSE, FALSE]);
});

test('media / sizes attributes: <link> / <style> / <source media>, <img sizes>, the page\'s later changes', async () => {
  const { setViewport, sizes } = await import('../../runtime/webview/viewport.js');
  class El {
    tagName: string; attrs: Record<string, string>; isConnected = true; writes = 0;
    constructor(tag: string, attrs: Record<string, string>) { this.tagName = tag; this.attrs = attrs; }
    getAttribute(n: string) { return n in this.attrs ? this.attrs[n] : null; }
    setAttribute(n: string, v: string) { this.attrs[n] = v; this.writes++; }
    hasAttribute(n: string) { return n in this.attrs; }
  }
  const link = new El('LINK', { media: '(min-width: 768px)' }), source = new El('SOURCE', { media: 'not all and (max-width: 767px)', sizes: '50vw' });
  const img = new El('IMG', { sizes: '(min-width: 768px) 50vw, calc(100vw - 2rem)' }), print = new El('STYLE', { media: 'print' });
  win.document.querySelectorAll = () => [link, source, img, print];
  setViewport([820, 1128]);
  assert.deepEqual([link.attrs.media, source.attrs.media, source.attrs.sizes, img.attrs.sizes, print.attrs.media],
    [TRUE, `not all and ${FALSE}`, '410px', `${TRUE} 410px, calc(820px - 2rem)`, 'print']);
  assert.equal(print.writes, 0);
  setViewport([402, 874]);
  assert.deepEqual([link.attrs.media, img.attrs.sizes], [FALSE, `${FALSE} 201px, calc(402px - 2rem)`], 'from the page\'s own text');
  link.attrs.media = '(min-width: 300px)'; // React updated the attribute: its new own text
  setViewport([500, 874]);
  assert.equal(link.attrs.media, TRUE);
  setViewport([200, 874]);
  assert.equal(link.attrs.media, FALSE);
  assert.equal(sizes('auto'), 'auto');
  assert.equal(sizes('(max-width: 640px) 100svw, 33.3vmin'), `${TRUE} 200px, 66.6px`, "200 x 874: 200 <= 640, vmin 200");
  delete win.document.querySelectorAll;
});

test('resize: the WebView\'s own events reach the page only when innerWidth / innerHeight changed', async () => {
  const { setViewport, resized, page } = await import('../../runtime/webview/viewport.js');
  setViewport([820, 1128]);
  await sleep(HOLD + 50);
  let own = 0;
  page.onResize(() => own++);
  const fire = (isTrusted = true) => { let stopped = false; resized({ isTrusted, stopImmediatePropagation() { stopped = true; } }); return stopped; };
  box.h = 600;
  assert.equal(fire(), true, 'the box\'s layout (600 px tall, under the window): Chrome fires none');
  assert.equal(fire(), true);
  assert.equal(fire(false), false, 'the page\'s own dispatchEvent(new Event("resize")) passes');
  box.h = 2000;
  assert.equal(fire(), false, 'innerHeight is now the page\'s 2000 (window virtualizers read it)');
  assert.equal(fire(), true);
  assert.equal(own, 4, 'overlays.js hears every own resize');
  box.h = 500;
  setViewport([1180, 820]);
  assert.equal(fire(), false, 'the WebView\'s own after a window change carries it (the box at its new size)');
  assert.equal(fire(), true, 'a rotation\'s later steps');
});

// island-media-leftovers-finish (skeptic): native sends the window's viewport during its style flush, before the WebView
// resizes; a listener measuring its own element on window resize (ECharts chart.resize(), Leaflet trackResize, Plotly
// responsive) must read the box at its new size, as in Chrome (the element follows the window before the event)
test('resize after a window change: the page\'s listeners read their elements at the new size, once', async () => {
  const { setViewport, resized } = await import('../../runtime/webview/viewport.js');
  box.w = 395;
  setViewport([427, 876]); // the Pixel 9 Pro portrait, a w-full island (16 px margins)
  await sleep(HOLD + 50);
  const reads: number[] = [];
  const on = () => reads.push(box.w); // el.clientWidth
  win.addEventListener('resize', on);
  // the WebView's own resize: viewport.js's capture listener, then (unless stopped) the page's
  const webView = () => { let stopped = false; resized({ isTrusted: true, stopImmediatePropagation() { stopped = true; } }); if (!stopped) on(); };
  setViewport([900, 351]); // rotated: the viewport message first (NNWebIslandView.update during the style flush)
  assert.deepEqual(reads, [], 'nothing before the box follows (before: 395, the old size)');
  box.w = 868;
  webView(); // the WebView resizes to the new box
  assert.deepEqual(reads, [868]);
  await sleep(HOLD + 50);
  assert.deepEqual(reads, [868], 'one resize per rotation');
  setViewport([427, 876]); // back
  box.w = 395;
  webView();
  webView(); // a later layout of the same size
  await sleep(HOLD + 50);
  assert.deepEqual(reads, [868, 395]);
  box.w = 868; webView(); // the box first (the window message comes later): stopped, the window's own follows
  assert.deepEqual(reads, [868, 395]);
  setViewport([900, 351]);
  await sleep(HOLD + 50);
  assert.deepEqual(reads, [868, 395, 868]);
  win.removeEventListener('resize', on);
  box.w = 300; box.h = 500;
});
