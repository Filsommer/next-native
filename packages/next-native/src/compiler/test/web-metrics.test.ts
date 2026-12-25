// A web island's metrics (src/runtime/webview/island.js islandMetrics, SPEC §12) on a stub DOM (computed styles and
// rects given, as headless Chrome laid them out): `margins` are the space above the first in-flow root's border box and
// below the last one's for a block-level root only. An inline root's space is its line box's (half-leading, the strut):
// Chrome gives [3, 3] for a 16px/24px <span> and [1, 7] for a 16 px <svg>; as margins native would collapse them with a
// margined sibling's and the island would lose 6-8 px (corpus-gaps-4 fix, the skeptic's).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../../runtime/webview/island.js', import.meta.url), 'utf8');
const start = source.indexOf('function islandMetrics(');
const islandMetrics = new Function('getComputedStyle', 'document', `${source.slice(start, source.indexOf('\n}\n', start) + 2)}; return islandMetrics;`);

type Rect = { top: number; height: number };
class Node {
  nodeType = 1;
  childNodes: Node[] = [];
  cs: Record<string, string>;
  rect: Rect;
  constructor(cs: Record<string, string>, rect: Rect, kids: Node[] = []) { this.cs = cs; this.rect = rect; this.childNodes = kids; }
  getBoundingClientRect() { const r = this.rect; return { left: 0, right: 402, width: 402, top: r.top, height: r.height, bottom: r.top + r.height }; }
  style = { getPropertyValue: () => '', getPropertyPriority: () => '', setProperty() {}, removeProperty() {} };
}
const css = (o: Record<string, string> = {}) => ({ display: 'block', position: 'static', flexDirection: 'row', flexGrow: '0',
  marginRight: '0px', marginBottom: '0px', ...o });
const margins = (container: Node) => islandMetrics((n: Node) => n.cs, {})(container, new Set()).margins;

test('web island metrics: an inline root\'s line-box space is no margin; a block root\'s margins are', () => {
  // <span> 16px/24px: its box 3..21 in the 24 px line box (Chrome)
  const span = new Node(css({ display: 'inline' }), { top: 3, height: 18 });
  assert.deepEqual(margins(new Node(css(), { top: 0, height: 24 }, [span])), [0, 0]);
  // a 16 px <svg>: 1..17 in its 24 px line box (Chrome)
  const svg = new Node(css({ display: 'inline' }), { top: 1, height: 16 });
  assert.deepEqual(margins(new Node(css(), { top: 0, height: 24 }, [svg])), [0, 0]);
  const pill = new Node(css({ display: 'inline-flex' }), { top: 2, height: 20 });
  assert.deepEqual(margins(new Node(css(), { top: 0, height: 24 }, [pill])), [0, 0]);
  // base-ui's Demo: a block root with margin-bottom 24 px keeps it as the box's margin
  const demo = new Node(css({ marginBottom: '24px' }), { top: 0, height: 100 });
  assert.deepEqual(margins(new Node(css(), { top: 0, height: 124 }, [demo])), [0, 24]);
  // a block first root and an inline last one: the top margin only
  const head = new Node(css(), { top: 8, height: 40 }), tail = new Node(css({ display: 'inline' }), { top: 51, height: 18 });
  assert.deepEqual(margins(new Node(css(), { top: 0, height: 72 }, [head, tail])), [8, 0]);
});

// islands-depth: the probes lay the container out at other sizes (its height auto, 4000 px); WebKit clamps a scroller
// inside at once in such a layout, so chatbot's stick-to-bottom message list (`absolute inset-0 overflow-y-auto` in a
// `flex-1` root) went back to the top on iOS with each streamed chunk. The scrollers the page scrolled get their
// positions back.
test('web island metrics: the probes put a scroller\'s position back (WebKit clamps it in their layouts)', () => {
  const heights: string[] = [];
  const list = { isConnected: true, scrollTop: 114, scrollLeft: 0, scrollTo(left: number, top: number) { this.scrollLeft = left; this.scrollTop = top; } };
  const root = new Node(css({ flexGrow: '1' }), { top: 0, height: 548 });
  const container = new Node(css({ display: 'flex', flexDirection: 'column' }), { top: 0, height: 548 }, [root]);
  container.style = { getPropertyValue: () => '', getPropertyPriority: () => '', removeProperty() {},
    setProperty(p: string, v: string) { if (p === 'height') { heights.push(v); if (v === 'auto') list.scrollTop = 0; } } } as any;
  (container as any).contains = (el: unknown) => el === list;
  const m = islandMetrics((n: Node) => n.cs, {})(container, new Set([list]));
  assert.ok(heights.includes('auto'), 'a probe laid the container out at its auto height (the clamp)');
  assert.equal(list.scrollTop, 114, 'the list keeps its position');
  assert.equal(m.grow, 1);
});

// whole-page-island-scroll: an island taller than the screen has its document scrolled with the native page; a probe's
// short layout (max-content width) clamps it, and the page jumped to its top with each re-measure. It gets it back.
test('web island metrics: the probes put the document\'s scroll position back', () => {
  const page = { scrollTop: 1500, scrollLeft: 0, scrollTo(left: number, top: number) { this.scrollLeft = left; this.scrollTop = top; } };
  const root = new Node(css(), { top: 0, height: 3430 });
  const container = new Node(css(), { top: 0, height: 3430 }, [root]);
  container.style = { getPropertyValue: () => '', getPropertyPriority: () => '', removeProperty() {},
    setProperty(p: string, v: string) { if (p === 'width' && v === 'max-content') page.scrollTop = 0; } } as any;
  const restored = new Map();
  islandMetrics((n: Node) => n.cs, { scrollingElement: page })(container, Object.assign(new Set(), { restored }));
  assert.equal(page.scrollTop, 1500, 'the document keeps its position');
  assert.deepEqual(restored.get(page) ?? [...restored.values()][0], [1500, 0], 'its scroll event is the probes\'');
});

// corpus-new-apps: MUI's Next.js example is one whole-page web island (its providers wrap the page). The native <body>
// has no CssBaseline (Emotion's runtime CSS), so the text the island inherited, put on the container inside the page's
// <body>, beat CssBaseline's `body { font-family: Roboto }` and the about link drew in the UA's serif. A whole-page
// island's inherited text goes to <html> in the first cascade layer; its box CSS stays on the container.
const splitStart = source.indexOf('const INHERITED =');
const splitHostStyle = new Function(`${source.slice(splitStart, source.indexOf('\nfunction hostStyle(', splitStart))}; return splitHostStyle;`)();
const parse = (css: string) => css.split(';').filter(Boolean).map((d) => {
  const [n, ...v] = d.split(':'); const value = v.join(':').trim();
  return [n.trim(), value.replace(/\s*!important$/, ''), /!important$/.test(value)];
});

test('web island host style: a whole-page island\'s inherited text goes to <html> (its page\'s body rules win), others keep it on the container', () => {
  const css = 'display:block;width:100%;font-family:Times;font-size:16px;line-height:normal;color:rgb(0, 0, 0);flex-grow:1;-webkit-font-smoothing:auto';
  assert.deepEqual(splitHostStyle(css, false, parse), { own: css, root: '' }, 'an island with native ancestors: unchanged (MAIN)');
  assert.deepEqual(splitHostStyle(css, true, parse), {
    own: 'display:block;width:100%;flex-grow:1',
    root: 'font-family:Times;font-size:16px;line-height:normal;color:rgb(0, 0, 0);-webkit-font-smoothing:auto',
  });
  assert.equal(splitHostStyle('visibility:hidden!important', true, parse).root, 'visibility:hidden!important');
});

// islands-depth fix (the skeptic's): the page's own stylesheet (web-islands.ts `#nn-page`: html,body{margin:0!important})
// made the whole-page island's <body> margin always [0, 0, 0, 0], so the native body lost an app's real margin (the UA's
// 8 px, body{margin:24px}). The read turns that stylesheet off (and on again); headless Chrome on the real page:
//.
test('web island body margin and background: the page\'s own override is off for the read', () => {
  const fn = source.slice(source.indexOf('function pageBody('), source.indexOf('\n}\n', source.indexOf('function pageBody(')) + 2);
  assert.ok(fn.startsWith('function pageBody('), 'island.js reads the body margin and background in pageBody');
  const own = { disabled: false };
  const reads: boolean[] = [];
  const doc = { body: {}, getElementById: (id: string) => (id === 'nn-page' ? own : null) };
  let bg = 'rgb(18, 18, 18)';
  const cs = () => { reads.push(own.disabled); const v = own.disabled ? '24px' : '0px';
    return { marginTop: v, marginRight: '16px', marginBottom: v, marginLeft: '16px', backgroundColor: own.disabled ? bg : 'rgba(0, 0, 0, 0)' }; };
  const pageBody = new Function('getComputedStyle', 'document', `${fn}; return pageBody;`)(cs, doc);
  // app-leftovers: MUI's palette background (#121212 after its mode switch) is Emotion's runtime CSS too
  assert.deepEqual(pageBody(), [[24, 16, 24, 16], 'rgb(18, 18, 18)']);
  assert.deepEqual(reads, [true], 'read with the override off');
  assert.equal(own.disabled, false, 'the override is on again');
  bg = 'rgba(0, 0, 0, 0)';
  assert.deepEqual(pageBody(), [[24, 16, 24, 16], undefined], 'a transparent body: no background (the native one stays)');
  const page = readFileSync(new URL('../web-islands.ts', import.meta.url), 'utf8');
  assert.match(page, /<style id="nn-page">html,body\{margin:0!important.*background:transparent!important/, 'the page stylesheet island.js turns off');
});

// island-page-white-flash: islands.css holds every route's sheets, another root layout's too (the repro's landing.css
// `body { background: #10110e }` on /login, whose own sheet says #0b0d11): the page's <body> background goes to the
// native <body> only when something besides that built CSS sets it. MAIN: always (the /login canvas the landing's). And
// the read never turns islands.css off: that style recalc started Edge's input transitions (white flashes on /login).
test('web island body background: the built CSS alone says nothing; runtime CSS or an attribute the page set still does', () => {
  const fn = source.slice(source.indexOf('function pageBody('), source.indexOf('\n}\n', source.indexOf('function pageBody(')) + 2);
  const rt = source.slice(source.indexOf('function pageRuntimeRule('), source.indexOf('\n}\n', source.indexOf('function pageRuntimeRule(')) + 2);
  const own = { disabled: false };
  let toggled = 0;
  const built = { get disabled() { return false; }, set disabled(_v: boolean) { toggled++; },
    cssRules: [{ selectorText: 'body', style: ['background-color'] }] };
  const hostText = { disabled: false, cssRules: [{ cssRules: [{ selectorText: 'html', style: ['--nn-x', 'color'] }] }] };
  const runtime = { disabled: false, cssRules: [] as unknown[] }; // Emotion's <style>
  const el = (tag: string) => ({ matches: (sel: string) => { if (sel.includes('::')) throw new Error('pseudo'); return sel.split(',').some((s) => s.trim() === tag); } });
  const doc = { body: el('body'), documentElement: el('html'), styleSheets: [built, hostText, runtime],
    getElementById: (id: string) => (id === 'nn-page' ? own : null),
    querySelectorAll: (sel: string) => (sel.includes('islands.css') ? [{ sheet: own }, { sheet: hostText }, { sheet: built }] : []) };
  const cs = () => ({ marginTop: '0px', marginRight: '0px', marginBottom: '0px', marginLeft: '0px',
    backgroundColor: !own.disabled ? 'rgba(0, 0, 0, 0)' : 'rgb(16, 17, 14)' });
  const pageBody = new Function('getComputedStyle', 'document', `${fn}\n${rt}; return pageBody;`)(cs, doc);
  let attrs = 'class=dark|class=';
  const read = (given?: string) => pageBody(given, () => attrs)[1];
  assert.equal(read('class=dark|class='), undefined, 'the built CSS alone (and next-native\'s own sheets): none (the native <body> takes its own)');
  assert.equal(read(), 'rgb(16, 17, 14)', 'no attributes recorded (before the mount): as MAIN');
  attrs = 'class=dark|class= data-mui-color-scheme=dark';
  assert.equal(read('class=dark|class='), 'rgb(16, 17, 14)', 'an attribute the page set since: its background');
  attrs = 'class=dark|class=';
  runtime.cssRules = [{ selectorText: '.a::before', style: ['background'] }, { selectorText: '.MuiButton', style: ['background-color'] },
    { selectorText: 'body', style: ['margin'] }];
  assert.equal(read('class=dark|class='), undefined, 'runtime rules on other elements, or on <body> without a background: none');
  runtime.cssRules.push({ cssRules: [{ selectorText: 'html, body', style: ['--mui-palette-background-default'] }] });
  assert.equal(read('class=dark|class='), 'rgb(16, 17, 14)', 'runtime CSS on <html>/<body> (MUI\'s palette variables, in a @layer): its background');
  assert.equal(toggled, 0, 'islands.css never turned off for the read (its style recalc starts the page\'s transitions)');
  assert.match(source, /given = pageAttrs\(\);\n      overlays\.place\(\);/, 'mount records the attributes native gave');
});

// app-leftovers fix (the skeptic's): a whole-page island's <body> background (MUI's palette, #121212 in dark) was read
// on the container's resize and on content mutations only, so the system appearance (MUI's System mode: a
// prefers-color-scheme rule) and a class/attribute on <html>/<body> (next-themes, data-mui-color-scheme) left the native
// body at the old color (white text on white). watchPage re-runs layout() on both.
test('web island page watch: <html>/<body> attributes and the system appearance re-run the body read', () => {
  const start = source.indexOf('function watchPage(');
  assert.ok(start >= 0, 'island.js watches the page in watchPage');
  const fn = source.slice(start, source.indexOf('\n}\n', start) + 2);
  const html = { name: 'html' }, body = { name: 'body' };
  const observed: [string, Record<string, boolean>][] = [];
  const queries: Record<string, () => void> = {};
  class MO { cb: () => void; constructor(cb: () => void) { this.cb = cb; } observe(t: { name: string }, o: Record<string, boolean>) { observed.push([t.name, o]); } }
  const matchMedia = (q: string) => ({ addEventListener: (type: string, f: () => void) => { assert.equal(type, 'change'); queries[q] = f; } });
  const watchPage = new Function('document', 'MutationObserver', 'matchMedia', `${fn}; return watchPage;`)({ documentElement: html, body }, MO, matchMedia);
  let calls = 0;
  watchPage(() => calls++);
  assert.ok(observed.some(([t, o]) => t === 'body' && o.childList && o.subtree && o.characterData), 'the content');
  assert.ok(observed.some(([t, o]) => t === 'html' && o.attributes), '<html> attributes (next-themes\' class)');
  assert.ok(observed.some(([t, o]) => t === 'body' && o.attributes), '<body> attributes');
  assert.ok(!observed.some(([, o]) => o.attributes && o.subtree), 'no attribute watch on the whole tree (each inline style)');
  const appearance = queries['(prefers-color-scheme: dark)'];
  assert.ok(appearance, 'the system appearance');
  appearance();
  assert.equal(calls, 1);
});

// install-dx-leftovers F10: a root its parent centres (`items-center`: the container takes the parent's align-items)
// moves right when the probe widens the box by 512 px, without growing. The probe compares the content's span with its
// max-content width, not its right edge: a 240 x 80 <canvas> (+ 1 px border) was taken for filling and stretched to the
// column (274 x 93 on an iPhone, 298.7 x 101 on a Pixel; Chrome 242 x 82). A `w-full` root still fills.
test('web island metrics: a centred root does not fill; a full-width one does', () => {
  const probe = (fills: boolean) => {
    let width = 'auto';
    const canvas = new Node(css(), { top: 0, height: 82 });
    canvas.getBoundingClientRect = () => {
      const box = width.endsWith('px') ? parseFloat(width) : 242;
      const w = fills && width.endsWith('px') ? box : 242, left = (box - w) / 2;
      return { left, right: left + w, width: w, top: 0, height: 82, bottom: 82 };
    };
    const container = new Node(css({ display: 'flex', flexDirection: 'column' }), { top: 0, height: 82 }, [canvas]);
    container.getBoundingClientRect = () => ({ left: 0, right: 0, width: 0, top: 0, height: 82, bottom: 82 });
    container.style = { getPropertyValue: () => '', getPropertyPriority: () => '', removeProperty() {},
      setProperty(p: string, v: string) { if (p === 'width') width = v; } } as any;
    return islandMetrics((n: Node) => n.cs, {})(container, new Set());
  };
  const centred = probe(false);
  assert.equal(centred.width, 242);
  assert.equal(centred.fillsWidth, false, 'a centred 242 px canvas does not fill its box');
  assert.equal(probe(true).fillsWidth, true, 'a root as wide as its box fills it');
});

// edge-appshell-and-island-geometry: Edge's /login form is a web island whose root is `w-full max-w-[384px]` in a
// `justify-center` row. It fills its box, so native gave the box the whole 402 px row and the 384 px form sat at the
// box's left edge (the inputs at the screen's edge, an 18 px margin on the right; Safari: 9 px on both sides). A
// filling root that stops growing reports where (`maxWidth`): native caps the box there and the parent centres it. A
// percentage root grows on (no cap); a full-width one too.
test('web island metrics: a filling root capped by max-width reports the cap', () => {
  const probe = (rule: (box: number) => number) => {
    let width = 'auto';
    const form = new Node(css(), { top: 0, height: 600 });
    form.getBoundingClientRect = () => {
      const w = width.endsWith('px') ? rule(parseFloat(width)) : 300; // (max-content: the form's own 300 px)
      return { left: 0, right: w, width: w, top: 0, height: 600, bottom: 600 };
    };
    const container = new Node(css({ display: 'flex', flexDirection: 'column' }), { top: 0, height: 600 }, [form]);
    container.getBoundingClientRect = () => ({ left: 0, right: 0, width: 0, top: 0, height: 600, bottom: 600 });
    container.style = { getPropertyValue: () => '', getPropertyPriority: () => '', removeProperty() {},
      setProperty(p: string, v: string) { if (p === 'width') width = v; } } as any;
    return islandMetrics((n: Node) => n.cs, {})(container, new Set());
  };
  const capped = probe((box) => Math.min(box, 384));
  assert.equal(capped.fillsWidth, true);
  assert.equal(capped.maxWidth, 384, 'w-full max-w-[384px]: capped at 384');
  const half = probe((box) => box / 2);
  assert.equal(half.fillsWidth, true);
  assert.equal(half.maxWidth, 0, 'w-1/2 grows on');
  assert.equal(probe((box) => box).maxWidth, 0, 'w-full: no cap');
});

// edge-appshell-and-island-geometry: no back swipe started over any web island on iOS (NNRouter.contentSwipeTakes), so
// a page that is mostly one (Edge's /login) went back only from the screen's first 2-3 pt. The page now reports where a
// swipe must not start, as over native boxes: a `touch-action` without pan-x, a horizontal scroller, a range input, an
// element with its own non-passive touch listener; the rest of the page lets it start. (Before: no such report.)
test('web island swipe holds: touch-action, scrollers, range inputs and own touch drags; nothing else', () => {
  const start = source.indexOf('const touchOwners = new Set();');
  assert.ok(start > 0, 'island.js has watchSwipeHolds');
  const fn = source.slice(start, source.indexOf('\nfunction pansY', start));
  type El = { tagName: string; type?: string; cs: Record<string, string>; rect: number[]; children: El[]; scrollWidth?: number; clientWidth?: number;
    getBoundingClientRect(): { left: number; top: number; width: number; height: number } };
  const el = (cs: Record<string, string>, rect: number[], children: El[] = [], more: Partial<El> = {}): El => ({ tagName: 'DIV', cs: { display: 'block', touchAction: 'auto', overflowX: 'visible', ...cs },
    rect, children, scrollWidth: rect[2], clientWidth: rect[2], getBoundingClientRect() { return { left: rect[0], top: rect[1], width: rect[2], height: rect[3] }; }, ...more });
  const map = el({ touchAction: 'none' }, [0, 100, 402, 200], [el({}, [0, 100, 50, 50])]);
  const strip = el({ overflowX: 'auto' }, [0, 320, 402, 80], [], { scrollWidth: 900 });
  const clipped = el({ overflowX: 'hidden' }, [0, 400, 402, 40], [], { scrollWidth: 900 });
  const range = el({}, [20, 450, 200, 20], [], { tagName: 'INPUT', type: 'range' });
  const carousel = el({ touchAction: 'pan-y pinch-zoom' }, [0, 480, 402, 100]);
  const pager = el({ touchAction: 'pan-x' }, [0, 600, 402, 100]);
  const drag = el({}, [0, 720, 100, 40]);
  const hidden = el({ display: 'none', touchAction: 'none' }, [0, 0, 0, 0]);
  const form = el({}, [9, 20, 384, 60], [el({ touchAction: 'manipulation' }, [9, 20, 384, 60])]);
  const body = el({}, [0, 0, 402, 800], [form, map, strip, clipped, range, carousel, pager, drag, hidden]);
  const posts: any[] = [];
  let timer: (() => void) | null = null;
  const api = new Function('getComputedStyle', 'document', 'addEventListener', 'setTimeout', `${fn}; return { watchSwipeHolds, touchOwners };`)(
    (e: El) => e.cs, { body }, () => {}, (f: () => void) => { timer = f; return 1; });
  api.touchOwners.add(drag);
  const soon = api.watchSwipeHolds((m: unknown) => posts.push(m));
  soon();
  timer!();
  assert.deepEqual(posts, [{ type: 'holds', rects: [[0, 100, 402, 200], [0, 320, 402, 80], [20, 450, 200, 20], [0, 480, 402, 100], [0, 720, 100, 40]] }]);
  soon();
  timer!();
  assert.equal(posts.length, 1, 'sent again only when they change');
  // The native mirror can have overscroll containment but no scroll range. It
  // must leave horizontal drags with the port inside the WebView while it scrolls.
  const rowPosts: { scrollPort?: boolean }[] = [];
  const row = api.watchSwipeHolds((m: { scrollPort?: boolean }) => rowPosts.push(m), () => strip);
  row();
  timer!();
  assert.equal(rowPosts.at(-1)?.scrollPort, true);
  strip.scrollWidth = strip.clientWidth;
  row();
  timer!();
  assert.equal(rowPosts.length, 2);
  assert.ok(!rowPosts[1].scrollPort);
});

// eag-fix (the skeptic's must-fix 2): a capped island (`w-full max-w-[200px]`) whose root's max-width grows with no
// resize and no content change (a class toggle to `max-w-[360px]`, `focus-within:max-w-[360px]`) kept its 200 px box:
// once native applies the cap the page cannot grow inside it to trigger a measure. watchRoots re-reads the roots'
// computed sizing on their attribute changes and on focus / input / transition ends in the container, and measures again
// when it changed; an attribute change that leaves the sizing alone (an inline transform) measures nothing.
test('web island roots watch: a root\'s max-width that grows by a class or a focus style measures the island again', () => {
  const start = source.indexOf('function watchRoots(');
  assert.ok(start > 0, 'island.js watches the roots\' sizing (watchRoots)');
  const fn = source.slice(start, source.indexOf('\n}\n', start) + 2);
  const root = { cs: { display: 'block', position: 'static', width: '200px', minWidth: '0px', maxWidth: '200px', flexGrow: '0', flexShrink: '1', flexBasis: 'auto', marginLeft: '0px', marginRight: '0px', transform: 'none' } };
  const listeners: Record<string, () => void> = {};
  const container = { children: [root], addEventListener: (t: string, f: () => void) => { listeners[t] = f; } };
  const observers: { cb: () => void; targets: unknown[] }[] = [];
  class MO { cb: () => void; targets: unknown[] = []; constructor(cb: () => void) { this.cb = cb; observers.push(this); } observe(t: unknown, o: Record<string, boolean>) { assert.ok(o.attributes && !o.subtree); this.targets.push(t); } disconnect() { this.targets = []; } }
  const frames: (() => void)[] = [];
  let timer: (() => void) | null = null;
  const watchRoots = new Function('getComputedStyle', 'MutationObserver', 'requestAnimationFrame', 'setTimeout', 'clearTimeout', `${fn}; return watchRoots;`)(
    (n: typeof root) => n.cs, MO, (f: () => void) => frames.push(f), (f: () => void) => { timer = f; return 1; }, () => { timer = null; });
  let measured = 0;
  const seen = watchRoots(container, () => { measured++; seen(); });
  seen(); // layout() after the first measure
  assert.deepEqual(observers[0].targets, [root], 'the roots\' own attributes');
  const flush = () => { while (frames.length) frames.shift()!(); const t = timer; timer = null; t?.(); };
  // an inline transform each frame (an animation): no measure
  root.cs.transform = 'translateX(4px)';
  observers[0].cb(); flush();
  assert.equal(measured, 0);
  // the class toggle: max-width 200 -> 360
  root.cs.maxWidth = '360px';
  observers[0].cb(); observers[0].cb(); flush();
  assert.equal(measured, 1, 'measured once (one frame)');
  // focus inside: `focus-within:max-w-[480px]`
  root.cs.maxWidth = '480px';
  for (const t of ['focusin', 'focusout', 'input', 'change', 'transitionend', 'animationend']) assert.ok(listeners[t], t);
  listeners.focusin(); flush();
  assert.equal(measured, 2);
  listeners.focusout(); flush();
  assert.equal(measured, 2, 'nothing changed');
  // iOS: the frame right after a tap's focusin can still have the old style; the later read sees `:focus-within`
  listeners.focusin();
  while (frames.length) frames.shift()!();
  assert.equal(measured, 2, 'the frame read the old style');
  root.cs.maxWidth = '360px';
  timer!();
  assert.equal(measured, 3, 'the later read measured');
});
