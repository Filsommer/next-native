// A web island's overlays (src/runtime/webview/overlays.js, SPEC §12): what its portals and fixed boxes draw on screen
// moves the page over the screen; only what takes touches gets them there. On a stub DOM (computed styles and rects
// given): an invisible, click-through backdrop (`opacity-0 pointer-events-none`, a closed fade menu) is no overlay; a
// drawn click-through box is drawn but takes no touches; a fade that runs is drawn; a class change re-checks
// (the skeptic's /fade).
import assert from 'node:assert/strict';
import test from 'node:test';

type Box = { left: number; top: number; width: number; height: number };
class El {
  tagName = 'DIV';
  children: El[] = [];
  parentElement: El | null = null;
  textContent = '';
  anims: unknown[] = [];
  cs: Record<string, string>;
  rect: Box;
  constructor(cs: Record<string, string>, rect: Box = { left: 0, top: 0, width: 0, height: 0 }) { this.cs = cs; this.rect = rect; }
  get childElementCount() { return this.children.length; }
  add(...kids: El[]) { for (const k of kids) { k.parentElement = this; this.children.push(k); } return this; }
  contains(x: El): boolean { return x === this || this.children.some((c) => c.contains(x)); }
  getBoundingClientRect() { const r = this.rect; return { ...r, right: r.left + r.width, bottom: r.top + r.height }; }
  getAnimations() { return this.anims; }
  trigger = false; // names a popup (aria-haspopup / role=combobox)
  role = '';
  id = '';
  getAttribute(name: string) { return name === 'role' ? this.role || null : null; }
  querySelectorAll(sel: string): El[] {
    assert.match(sel, /^input:is\(.*role="combobox"/);
    return this.children.flatMap(c => c.tagName === 'INPUT' && c.role === 'combobox' ? [c] : c.querySelectorAll(sel));
  }
  closest(_sel: string): El | null { for (let e: El | null = this; e; e = e.parentElement) if (e.trigger) return e; return null; }
  style = { setProperty() {}, removeProperty(_key: string) {} };
}
const css = (o: Record<string, string> = {}) => ({ display: 'block', visibility: 'visible', opacity: '1', pointerEvents: 'auto',
  position: 'static', backgroundImage: 'none', backgroundColor: 'rgba(0, 0, 0, 0)', backdropFilter: 'none', ...o });
const screen = { left: 0, top: 0, width: 402, height: 874 };

let observers: ((records: { target: El }[]) => void)[] = [];
let listeners: Record<string, ((e: any) => void)[]> = {};
function page(body: El) {
  observers = [];
  const g = globalThis as any;
  g.document = { body, createTreeWalker: (root: El) => {
    const all: El[] = [];
    const walk = (e: El) => { for (const c of e.children) { all.push(c); walk(c); } };
    walk(root);
    let i = 0;
    return { nextNode: () => all[i++] ?? null };
  } };
  g.NodeFilter = { SHOW_ELEMENT: 1 };
  g.getComputedStyle = (e: El) => e.cs;
  listeners = {};
  g.addEventListener = (type: string, f: (e: any) => void) => { (listeners[type] ??= []).push(f); };
  g.Element = El;
  g.requestAnimationFrame = (f: () => void) => f();
  g.innerHeight = 874;
  g.screen = { width: 402, height: 874 };
  g.MutationObserver = class { constructor(f: any) { observers.push(f); } observe() {} };
}
async function watch(body: El, container: El, reportField?: () => void) {
  page(body);
  const { watchOverlays } = await import('../../runtime/webview/overlays.js' as string);
  const posted: any[] = [];
  const o = watchOverlays(container, (m: any) => posted.push(m), reportField);
  o.check();
  return { o, posted, last: () => posted.at(-1) };
}

test('web island overlays: drawn boxes, the ones that take touches', async () => {
  // the skeptic's /fade: a closed fade menu's backdrop, `fixed inset-0 bg-black/50 opacity-0 pointer-events-none`
  const backdrop = new El(css({ position: 'fixed', opacity: '0', pointerEvents: 'none', backgroundColor: 'rgba(0, 0, 0, 0.5)' }), screen);
  const container = new El(css(), { left: 0, top: 0, width: 402, height: 40 }).add(new El(css(), { left: 0, top: 0, width: 80, height: 40 }), backdrop);
  const body = new El(css()).add(container);
  const fade = await watch(body, container);
  assert.deepEqual([fade.last().rects, fade.last().drawn], [[], false], 'an invisible, click-through backdrop is no overlay');

  // opened: the class change re-checks; while its fade runs it is drawn (opacity still 0 in its first frame)
  backdrop.cs = { ...backdrop.cs, pointerEvents: 'auto' };
  backdrop.anims = [{}];
  for (const f of observers) f([{ target: backdrop }]);
  assert.deepEqual([fade.last().rects, fade.last().drawn], [[[0, 0, 402, 874]], true], 'a class change re-checks; a running fade is drawn');
  // the fade ended at opacity 1; closed again: its fade out ends at 0, click-through
  backdrop.anims = [];
  backdrop.cs = { ...backdrop.cs, opacity: '0', pointerEvents: 'none' };
  for (const f of observers) f([{ target: backdrop }]);
  assert.equal(fade.last().drawn, false, 'closed again: no overlay');

  // a toast that lets touches through (`pointer-events-none`) is drawn and takes none
  const toast = new El(css({ position: 'fixed', pointerEvents: 'none', backgroundColor: 'rgb(0, 0, 0)' }), { left: 16, top: 800, width: 370, height: 48 });
  const c2 = new El(css(), { left: 0, top: 0, width: 402, height: 40 }).add(toast);
  const t = await watch(new El(css()).add(c2), c2);
  assert.deepEqual([t.last().rects, t.last().drawn], [[], true], 'a click-through box is drawn, takes no touches');

  // Radix's modal: the body and the portal's wrapper click-through, the dialog `pointer-events: auto` takes them
  const dialog = new El(css({ position: 'fixed', backgroundColor: 'rgb(255, 255, 255)' }), { left: 20, top: 300, width: 362, height: 200 });
  const portal = new El(css({ pointerEvents: 'none' })).add(dialog);
  const c3 = new El(css(), { left: 0, top: 0, width: 402, height: 40 });
  const r = await watch(new El(css({ pointerEvents: 'none' })).add(c3, portal), c3);
  assert.deepEqual([r.last().rects, r.last().drawn], [[[20, 300, 362, 200]], true], 'a click-through wrapper: its child that takes touches');

  // a fixed box inside a faded-out (opacity 0) wrapper of the island draws nothing
  const inner = new El(css({ position: 'fixed', backgroundColor: 'rgb(0, 0, 0)' }), screen);
  const c4 = new El(css(), { left: 0, top: 0, width: 402, height: 40 }).add(new El(css({ opacity: '0' })).add(inner));
  const w = await watch(new El(css()).add(c4), c4);
  assert.deepEqual([w.last().rects, w.last().drawn], [[], false], 'a fixed box in a faded-out wrapper is no overlay');

  // the skeptic's /fab: an always-present floating button is drawn and takes touches (the page stays in the layer)
  const fab = new El(css({ position: 'fixed', backgroundColor: 'rgb(0, 0, 0)' }), { left: 300, top: 790, width: 78, height: 48 });
  fab.textContent = 'FAB';
  const c5 = new El(css(), { left: 0, top: 0, width: 402, height: 90 }).add(fab);
  const f = await watch(new El(css()).add(c5), c5);
  assert.deepEqual([f.last().rects, f.last().drawn], [[[300, 790, 78, 48]], true], 'a floating button is an overlay');
});

test('web island overlays: boxes never on screen are none (recharts\' measurement span, sr-only live regions)', async () => {
  // shadcn-showcase (2026-11-06): recharts appends `<span id="recharts_measurement_span">` with text at `top: -20000px`
  // to <body> under every chart: the chart's page took the screen-sized overlay layer (a page-sized WebView over the
  // page, every touch a press outside for the chart)
  const span = new El(css({ position: 'absolute' }), { left: 0, top: -20000, width: 30, height: 14 });
  span.textContent = 'May';
  const live = new El(css({ position: 'absolute' }), { left: 0, top: 0, width: 1, height: 1 }); // an sr-only announcer
  live.textContent = 'Copied';
  const chart = new El(css(), { left: 0, top: 0, width: 387, height: 192 }).add(new El(css({ backgroundColor: 'rgb(255, 255, 255)' }), { left: 0, top: 0, width: 387, height: 192 }));
  const c = await watch(new El(css()).add(chart, span, live), chart);
  assert.deepEqual([c.last().rects, c.last().drawn], [[], false], 'off-screen and visually hidden boxes draw nothing on screen');
  // a popup just above its trigger at the island's top is on screen (negative, within a screen)
  const tip = new El(css({ position: 'absolute', backgroundColor: 'rgb(0, 0, 0)' }), { left: 10, top: -40, width: 120, height: 32 });
  const c2 = new El(css(), { left: 0, top: 0, width: 387, height: 40 });
  const t = await watch(new El(css()).add(c2, tip), c2);
  assert.deepEqual([t.last().rects, t.last().drawn], [[[10, -40, 120, 32]], true], 'a tooltip above the box is an overlay');
});

test('web island outset: in-flow content drawn outside the box (a carousel\'s -left-12 buttons)', async () => {
  // shadcn's Carousel: the viewport clips its slides (`overflow-hidden`); the prev/next buttons are `absolute -left-12`
  // / `-right-12` of the 192 px root: the page grows by 48 px on both sides, those rects take touches
  const vis = { overflowX: 'visible', overflowY: 'visible' };
  const slides = new El(css({ ...vis, backgroundColor: 'rgb(255, 255, 255)' }), { left: -100, top: 0, width: 900, height: 224 });
  const viewport = new El(css({ overflowX: 'hidden', overflowY: 'hidden' }), { left: 0, top: 0, width: 192, height: 224 }).add(slides);
  const prev = new El(css({ ...vis, position: 'absolute', backgroundColor: 'rgb(255, 255, 255)' }), { left: -48, top: 98, width: 28, height: 28 });
  const next = new El(css({ ...vis, position: 'absolute', opacity: '0.5', backgroundColor: 'rgb(255, 255, 255)' }), { left: 212, top: 98, width: 28, height: 28 });
  const gone = new El(css({ ...vis, position: 'absolute', opacity: '0', backgroundColor: 'rgb(0, 0, 0)' }), { left: -300, top: 0, width: 10, height: 10 });
  const root = new El(css(vis), { left: 0, top: 0, width: 192, height: 224 }).add(viewport, prev, next, gone);
  const container = new El(css(vis), { left: 0, top: 0, width: 192, height: 224 }).add(root);
  const { posted } = await watch(new El(css()).add(container), container);
  const outset = posted.filter((m) => m.type === 'outset').at(-1);
  assert.deepEqual(outset.ink, [48, 0, 48, 0], 'the buttons\' ink; not the clipped slides, not the transparent box');
  assert.deepEqual(outset.rects, [[-48, 98, 28, 28], [212, 98, 28, 28]], 'their rects (container coordinates) take touches');
  // a board overflowing 1250 px to the right (shadcn-admin's kanban): content, not decoration: no outset on that side
  const board = new El(css({ ...vis, backgroundColor: 'rgb(255, 255, 255)' }), { left: 0, top: 0, width: 1440, height: 224 });
  const root2 = new El(css(vis), { left: 0, top: 0, width: 192, height: 224 }).add(board, new El(css({ ...vis, backgroundColor: 'rgb(255, 255, 255)' }), { left: -48, top: 0, width: 28, height: 28 }));
  const c2 = new El(css(vis), { left: 0, top: 0, width: 192, height: 224 }).add(root2);
  const w2 = await watch(new El(css()).add(c2), c2);
  const o2 = w2.posted.filter((m) => m.type === 'outset').at(-1);
  assert.deepEqual([o2.ink, o2.rects], [[48, 0, 0, 0], [[-48, 0, 28, 28]]], 'a side past 96 px is not outset, its rects dropped');
});

test('web island overlays: the copies of the island\'s ancestors around the container are no portal', async () => {
  // island.js nests the container in display: contents copies of its ancestors (a body child that is not the container):
  // they hold only the container; read as a portal, every such island moved to the overlay layer (base-ui docs' code
  // blocks drawn at stale places on Android)
  const container = new El(css(), { left: 0, top: 0, width: 402, height: 40 }).add(new El(css({ backgroundColor: 'rgb(255, 255, 255)' }), { left: 0, top: 0, width: 80, height: 40 }));
  const wrapper = new El(css({ display: 'contents' })).add(new El(css({ display: 'contents' })).add(container));
  const { last } = await watch(new El(css()).add(wrapper), container);
  assert.equal(last().drawn, false, 'no overlay drawn');
});

test('web island overlays: a press on a popup\'s trigger moves the page to the layer before the popup opens', async () => {
  // shadcn-leftovers-2: Base UI's Combobox opened above its input, 85 px tall: positioned in the island-sized viewport,
  // it kept that side (lazyFlip) once the page grew. A press's end on a trigger holds the layer a moment (no portal yet)
  const input = new El(css({ backgroundColor: 'rgb(255, 255, 255)' }), { left: 0, top: 50, width: 350, height: 36 });
  input.trigger = true;
  const label = new El(css(), { left: 0, top: 0, width: 80, height: 20 });
  label.textContent = 'Framework';
  const container = new El(css(), { left: 0, top: 0, width: 350, height: 86 }).add(label, input);
  const { last, o } = await watch(new El(css()).add(container), container);
  assert.equal(last().drawn, false, 'at rest: no overlay');
  for (const f of listeners.pointerup) f({ target: label });
  assert.equal(last().drawn, false, 'a press on what names no popup: none');
  for (const f of listeners.pointerup) f({ target: input });
  assert.deepEqual([last().drawn, last().rects, last().promoted], [true, [], false], 'a press on the combobox: the layer, nothing takes touches yet');
  o.promote({ x: 20, y: 64, width: 350, height: 86 });
  assert.deepEqual([last().drawn, last().promoted], [true, true], 'held in the layer');
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(last().drawn, false, 'nothing opened: back in the box after the hold');
  for (const f of listeners.pointerup) f({ target: input });
  assert.equal(last().drawn, false, 'a press while in the layer adds no hold (promoted)');
});

test('web island overlays: an open popup rendered in place past the ink allowance is an overlay (starter-blog\'s theme menu)', async () => {
  // Headless UI's MenuItems without `anchor`: `absolute right-0 mt-2 w-32` under its 24 px button, ~130 px tall. Past the
  // 96 px allowance it was clipped at the box (nothing opened on Android); now it shows as a portal does, its rect takes
  // touches, and it is no outset of the box
  const vis = { overflowX: 'visible', overflowY: 'visible' };
  const button = new El(css({ ...vis, backgroundColor: 'rgb(255, 255, 255)' }), { left: 340, top: 50, width: 24, height: 24 });
  const menu = new El(css({ ...vis, position: 'absolute', backgroundColor: 'rgb(255, 255, 255)' }), { left: 236, top: 82, width: 128, height: 130 });
  menu.role = 'menu';
  menu.add(new El(css({ ...vis, backgroundColor: 'rgb(255, 255, 255)' }), { left: 240, top: 86, width: 120, height: 36 }));
  const root = new El(css({ ...vis, position: 'relative' }), { left: 340, top: 50, width: 24, height: 24 }).add(button, menu);
  const container = new El(css(vis), { left: 340, top: 50, width: 24, height: 24 }).add(root);
  const { posted, last } = await watch(new El(css()).add(container), container);
  assert.deepEqual([last().drawn, last().rects], [true, [[236, 82, 128, 130]]], 'drawn in the layer, the menu takes touches');
  assert.deepEqual(posted.filter((m) => m.type === 'outset').at(-1).ink, [0, 0, 0, 0], 'no outset for it');
  // the same box past the allowance without a popup role (a decoration): clipped as before
  menu.role = '';
  const w2 = await watch(new El(css()).add(container), container);
  assert.equal(w2.last().drawn, false, 'not a popup: no overlay');
});

test('web island outset: the container takes the box\'s width as native sends it (chakra-ui.com\'s docs)', async () => {
  // a whole-page island whose content draws 1 px left of its box: the ink came while the box was 385 px wide (the page
  // 386), the box then widened to 402 with no resize the page heard; the container stayed 386 - 1 = 385 px
  // (island-page-geometry: the whole page 17 px too narrow on iOS)
  const set: Record<string, string> = {};
  const container = new El(css(), { left: 0, top: 0, width: 385, height: 4583 });
  container.style = { setProperty(p: string, v: string) { set[p] = v; }, removeProperty(p: string) { delete set[p]; } } as any;
  const body = new El(css()).add(container);
  const { o } = await watch(body, container);
  const g = globalThis as any;
  g.innerWidth = 386;
  o.box(4583, 385);
  o.outset([1, 0, 0, 0]);
  assert.deepEqual([set.position, set.left, set.width], ['absolute', '1px', '385px'], 'at the ink\'s left, the box\'s width');
  o.box(4583, 402); // (native sends it as it grows the WebView: WebKit's viewport follows the frame late, still 386)
  assert.equal(set.width, '402px', 'the box widened: the container with it');
  g.innerWidth = 403;
  o.outset([0, 0, 0, 0]);
  assert.equal(set.width, undefined, 'no ink: the container\'s own width');
});

test('fixed web controls report a shared stacking level, including changes with identical bounds', async () => {
  const button = new El(css({ position: 'fixed', zIndex: '30' }), { ...screen, height: 50 });
  button.textContent = 'Action';
  const container = new El(css(), screen).add(button);
  const body = new El(css()).add(container);
  const { o, last, posted } = await watch(body, container);
  assert.equal(last().fixedZ, 30);
  const count = posted.length;
  button.cs.zIndex = '70';
  o.check();
  assert.equal(posted.length, count + 1);
  assert.equal(last().fixedZ, 70);
  o.check();
  assert.equal(posted.length, count + 1);
  button.cs.pointerEvents = 'none';
  o.check();
  assert.equal(last().fixedZ, 70);
  assert.deepEqual(last().rects, []);
  const portal = new El(css({ position: 'fixed', zIndex: '3' }), screen);
  portal.textContent = 'Popup';
  body.add(portal);
  o.check();
  assert.equal(last().fixedZ, undefined, 'portals stay in the overlay layer');
  portal.cs.display = 'none';
  o.check();
  assert.equal(last().fixedZ, 70);
  button.role = 'dialog';
  o.check();
  assert.equal(last().fixedZ, undefined, 'dialog still opens above ordinary controls');
  button.role = '';
  button.tagName = 'DIALOG';
  o.check();
  assert.ok(!('fixedZ' in last()), 'HTML dialogs need no explicit role');
  button.tagName = 'DIV';
  (globalThis as any).innerWidth = screen.width;
  button.rect = screen;
  o.check();
  assert.ok(!('fixedZ' in last()), 'a backdrop must block pans on the page behind it');
  button.rect = { ...screen, height: 50 };
  button.cs.zIndex = 'auto';
  o.check();
  assert.equal(last().fixedZ, undefined, 'no explicit order');
});

test('web overlays use one shared fixed level only while all visible controls agree', async () => {
  const button = (zIndex: string) => {
    const el = new El(css({ position: 'fixed', zIndex }), { ...screen, height: 50 });
    el.textContent = 'Button';
    return el;
  };
  const top = button('0'), bottom = button('0');
  const container = new El(css(), screen).add(top, bottom);
  const { o, last } = await watch(new El(css()).add(container), container);
  assert.equal(last().fixedZ, 0);
  top.cs.zIndex = '-1';
  o.check();
  assert.ok(!('fixedZ' in last()), 'one WebView cannot interleave two different levels');
  bottom.cs.opacity = '0';
  o.check();
  assert.equal(last().fixedZ, -1, 'a faded control has no paint order');
  bottom.cs.opacity = '1';
  bottom.cs.zIndex = '-1';
  bottom.role = 'menu';
  o.check();
  assert.ok(!('fixedZ' in last()), 'a visible menu needs the popup layer');
});

test('web overlays clip the existing scroll ancestor without moving fixed controls or reparenting content', async () => {
  const button = new El(css({ position: 'fixed', zIndex: '20' }), { left: 32, top: 750, width: 140, height: 50 });
  button.textContent = 'Save';
  const container = new El(css(), { ...screen, height: 1800 }).add(button);
  const props: Record<string, string> = {};
  container.style = {
    setProperty(key: string, value: string) { props[key] = value; },
    removeProperty(key: string) { delete props[key]; },
  } as typeof container.style;
  const port = new El(css({ display: 'contents' })).add(container);
  const body = new El(css()).add(port);
  const { o, last } = await watch(body, container);
  const style = port.style as typeof port.style & { cssText: string };
  const position = { x: 25, y: -290, width: 360, height: 1800 };
  o.promote({ ...position, clip: [25, 30, 360, 550] });
  assert.equal(container.parentElement, port);
  assert.match(style.cssText, /overflow:clip/);
  assert.match(style.cssText, /height:550px/);
  assert.deepEqual([props.left, props.top], ['0px', '-320px']);
  assert.deepEqual(last().rects, [[32, 750, 140, 50]]);
  o.promote({ ...position, clip: [25, 30, 360, 280] });
  assert.match(style.cssText, /height:280px/);
  o.promote(position);
  assert.equal(style.cssText, 'display:contents!important');
  assert.deepEqual([props.left, props.top], ['25px', '-290px']);
  o.promote(null);
  assert.equal(props.position, undefined);
});

test('WebKit tracks the fixed viewport until demotion, including a late return to the old size', async t => {
  const g = globalThis as any;
  const before = { window: g.window, ResizeObserver: g.ResizeObserver };
  t.after(() => {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete g[k];
      else g[k] = v;
    }
  });
  const button = new El(css({ position: 'fixed', zIndex: '70' }), { left: 24, top: 2018, width: 354, height: 62 });
  button.textContent = 'Save';
  const container = new El(css(), { ...screen, height: 2100 }).add(button);
  const body = new El(css()).add(container);
  g.window = { webkit: { messageHandlers: {} } };
  let resize!: () => void, disconnected = false;
  const viewport = Object.assign(new El(css({ visibility: 'hidden' })), {
    setAttribute() {},
    remove() { body.children = body.children.filter(el => el !== viewport); },
  });
  g.ResizeObserver = class {
    constructor(fn: () => void) { resize = fn; }
    observe(el: El) { assert.equal(el, viewport); }
    disconnect() { disconnected = true; }
  };
  const { o, last } = await watch(body, container);
  g.document.createElement = () => viewport;
  Object.assign(body, { appendChild: (node: El) => body.add(node) });
  const box = { x: 0, y: 0, width: 402, height: 2100 };
  o.promote(box);
  o.promote({ ...box, y: -120 });
  assert.equal(body.childElementCount, 2, 'scrolling does not duplicate the observer target');
  for (const y of [696, 2018, 696]) {
    button.rect.top = y;
    resize();
    assert.deepEqual(last().rects, [[24, y, 354, 62]]);
    assert.equal(last().fixedZ, 70);
  }
  o.promote(null);
  assert.equal(disconnected, true);
  assert.deepEqual(body.children, [container]);
});

test('an absolute control alone in a zero-height island can draw and take taps', async () => {
  const button = new El(css({ position: 'absolute' }), { left: 310, top: 300, width: 72, height: 40 });
  button.textContent = 'Theme';
  const container = new El(css(), { ...screen, height: 0 }).add(button);
  const w = await watch(new El(css()).add(container), container);
  assert.deepEqual(w.last().rects, [[310, 300, 72, 40]]);
  assert.equal(w.last().drawn, true);
  let width = '';
  Object.assign(container.style, { setProperty(k: string, v: string) { if (k === 'width') width = v; } });
  w.o.promote({ x: 0, y: 0, width: 0, height: 0 });
  assert.equal(width, '100%', 'right offsets use the page even when the flow box has no width');
  button.cs.display = 'none';
  w.o.check();
  assert.equal(w.last().drawn, false);
});

test('transparent fixed canvas and animated overflow from a zero-sized origin need the full viewport', async () => {
  const canvas = new El(css({ position: 'fixed', pointerEvents: 'none' }), screen);
  canvas.tagName = 'CANVAS';
  const origin = new El(css({ position: 'relative', overflowX: 'visible', overflowY: 'visible' })).add(new El(css()));
  const container = new El(css(), screen).add(origin);
  const body = new El(css()).add(container, canvas);
  const w = await watch(body, container);
  assert.deepEqual([w.last().drawn, w.last().rects], [true, []]);
  body.children.pop();
  w.o.check();
  assert.equal(w.last().drawn, false);
  origin.anims = [Object.assign(new EventTarget(), { playState: 'running' })];
  w.o.check();
  assert.deepEqual([w.last().drawn, w.last().rects], [true, []]);
  origin.anims = [{ playState: 'finished' }];
  w.o.check();
  assert.equal(w.last().drawn, false);
});

for (const event of ['finish', 'cancel']) test(`Web Animation ${event} releases the layer without a DOM mutation`, async () => {
  const origin = new El(css({ position: 'relative', overflowX: 'visible', overflowY: 'visible' })).add(new El(css()));
  const container = new El(css(), screen).add(origin);
  const animation = Object.assign(new EventTarget(), { playState: 'running' });
  origin.anims = [animation];
  const w = await watch(new El(css()).add(container), container);
  assert.equal(w.last().drawn, true);
  w.o.promote(screen);
  animation.playState = event === 'finish' ? 'finished' : 'idle';
  animation.dispatchEvent(new Event(event));
  assert.equal(w.last().drawn, false);
});

test('a touched row becoming a fixed, click-through drag preview keeps its starting coordinates in WebKit', async () => {
  const row = new El(css({ backgroundColor: 'red' }), { left: 10, top: 10, width: 120, height: 40 });
  const container = new El(css(), screen).add(row);
  const g = globalThis as any;
  const previous = g.window;
  g.window = { webkit: { messageHandlers: {} } };
  try {
    const { o, last } = await watch(new El(css()).add(container), container);
    for (const f of listeners.touchstart ?? []) f({ target: row });
    Object.assign(row.cs, { position: 'fixed', pointerEvents: 'none' });
    o.check();
    assert.equal(last().drawn, false, 'moving the page now would shift clientY mid-drag');
    for (const f of listeners.touchend ?? []) f({ target: row });
    o.check();
    assert.equal(last().drawn, false, 'the drop animation also stays in place');
    row.cs.position = 'static';
    o.check();
    row.cs.position = 'fixed';
    o.check();
    assert.equal(last().drawn, true, 'an unrelated fixed box still promotes');
  } finally { g.window = previous; }
});

test('WebKit keeps the hit rect of a persistent fixed control inside a click-through wrapper', async () => {
  const button = new El(css(), { left: 16, top: 700, width: 100, height: 40 });
  button.textContent = 'Save';
  const wrapper = new El(css({ pointerEvents: 'none' }), screen).add(button);
  const container = new El(css(), screen).add(wrapper);
  const g = globalThis as any;
  const previous = g.window;
  g.window = { webkit: { messageHandlers: {} } };
  try {
    const { o, last } = await watch(new El(css()).add(container), container);
    for (const f of listeners.touchstart) f({ target: button });
    wrapper.cs.position = 'fixed';
    o.check();
    assert.deepEqual(last().rects, [[16, 700, 100, 40]], 'the touched button still takes taps');
    for (const f of listeners.touchend) f({ target: button });
    o.check();
    assert.equal(last().drawn, true);
    assert.deepEqual(last().rects, [[16, 700, 100, 40]], 'the control stays available after release');
  } finally { g.window = previous; }
});

test('promotion waits for the page to lay out at the host size, even if the portal rect is unchanged', async () => {
  const trigger = new El(css(), { ...screen, width: 328, height: 44 });
  const portal = new El(css({ backgroundColor: 'black' }), screen);
  const { o, last } = await watch(new El(css()).add(trigger, portal), trigger);
  const g = globalThis as any;
  const frames: (() => void)[] = [];
  g.requestAnimationFrame = (f: () => void) => frames.push(f);
  const tick = () => frames.splice(0).forEach(f => f());
  g.innerWidth = 328;
  g.innerHeight = 589;
  o.promote({ x: 37, y: 251, width: 328, height: 44, viewport: [402, 874] });
  tick(); tick();
  assert.equal(last().promoted, false, 'still at the reach size');
  g.innerWidth = 402;
  g.innerHeight = 874;
  o.check();
  tick(); tick();
  assert.equal(last().promoted, true, 'ready after layout');
  o.promote(null);
  tick();
  assert.equal(last().promoted, false);
});

test('returning an island to its card covers the first paint and cancels a stale return on reopen', async () => {
  const card = new El(css(), { ...screen, width: 328, height: 44 });
  const { o, posted } = await watch(new El(css()).add(card), card);
  const frames: (() => void)[] = [];
  (globalThis as any).requestAnimationFrame = (f: () => void) => frames.push(f);
  const tick = () => frames.splice(0).forEach(f => f());
  const returns = () => posted.filter(m => m.type === 'inFlow').map(m => m.id);
  o.promote(screen);
  o.promote(null, 1);
  tick();
  assert.deepEqual(returns(), []);
  o.promote(screen);
  tick(); tick();
  assert.deepEqual(returns(), [], 'the island reopened before paint');
  o.promote(null, 2);
  tick();
  assert.deepEqual(returns(), []);
  tick();
  assert.deepEqual(returns(), [2]);
});

test('returning a focused field replaces its screen rect before the next keyboard adjustment', async () => {
  const field = new El(css(), { left: 225, top: 136.66, width: 440, height: 32 });
  const card = new El(css()).add(field);
  let top = field.rect.top;
  const { o } = await watch(new El(css()).add(card), card, () => { top = field.rect.top; });
  (globalThis as any).document.activeElement = field;
  o.promote({ x: 224, y: 134.66, width: 502, height: 120 });
  card.style.removeProperty = (key: string) => { if (key === 'top') field.rect.top = 2; };
  o.promote(null);
  assert.equal(top, 2, 'clear must not add the card offset to a stale screen coordinate');
});

test('let the backdrop paint out before native captures the returning card', async () => {
  const card = new El(css(), { ...screen, width: 328, height: 44 });
  const backdrop = new El(css({ backgroundColor: 'black' }), screen);
  const { o, last } = await watch(new El(css()).add(card, backdrop), card);
  o.promote(screen);
  const frames: (() => void)[] = [];
  (globalThis as any).requestAnimationFrame = (f: () => void) => frames.push(f);
  const tick = () => frames.splice(0).forEach(f => f());
  backdrop.cs.display = 'none';
  o.check();
  assert.equal(last().drawn, true);
  backdrop.cs.display = 'block';
  tick(); tick();
  assert.equal(last().drawn, true, 'a reopened popup keeps the host');
  backdrop.cs.display = 'none';
  o.check();
  tick();
  assert.equal(last().drawn, true);
  tick();
  assert.equal(last().drawn, false);
});

test('a combobox filtering an already visible inline list stays in its card', async () => {
  const input = new El(css(), { ...screen, height: 32 });
  input.trigger = true;
  input.role = 'combobox';
  const list = new El(css(), { ...screen, top: 40, height: 160 });
  list.role = 'listbox';
  list.id = 'results';
  const card = new El(css(), screen).add(input, list);
  const { last } = await watch(new El(css()).add(card), card);
  input.getAttribute = name => name === 'aria-controls' ? list.id : name === 'role' ? input.role : null;
  (globalThis as any).document.getElementById = (id: string) => id === list.id ? list : null;
  for (const f of listeners.pointerdown) f({ target: input });
  assert.equal(last().drawn, false);
  list.rect.height = 0;
  for (const f of listeners.pointerdown) f({ target: input });
  assert.equal(last().drawn, true, 'a hidden popup can still open on press');
});

test('return waits for the real card viewport, including its outsets', async () => {
  const card = new El(css(), { ...screen, width: 328, height: 44 });
  const { o, posted } = await watch(new El(css()).add(card), card);
  const frames: (() => void)[] = [];
  const g = globalThis as any;
  g.requestAnimationFrame = (f: () => void) => frames.push(f);
  const tick = () => frames.splice(0).forEach(f => f());
  const returned = () => posted.some(m => m.type === 'inFlow');
  g.innerWidth = 402;
  o.box(44, 328);
  o.outset([4, 0, 4, 0]);
  o.promote(screen);
  o.promote(null, 7);
  tick(); tick(); tick();
  assert.equal(returned(), false, 'full-screen width would clip the card');
  g.innerWidth = 336;
  tick(); tick();
  assert.equal(returned(), true);
});

for (const engine of ['WebKit', 'Chromium']) test(`${engine} promotion skips the portal position transition, keeping its entrance`, async t => {
  const g = globalThis as any;
  if (engine === 'WebKit') {
    g.window = { webkit: { messageHandlers: {} } };
    g.ResizeObserver = class { observe() {} };
    t.after(() => { delete g.window; delete g.ResizeObserver; });
  }
  const card = new El(css(), { ...screen, width: 328, height: 44 });
  const portal = new El(css({ position: 'fixed' }), { left: 0, top: 38, width: 328, height: 160 });
  const list = new El(css(), portal.rect);
  list.role = 'listbox';
  portal.add(list);
  card.trigger = true;
  card.add(portal); // a top-layer popover still belongs to the card in the DOM
  const { o } = await watch(new El(css()).add(card), card);
  for (const f of listeners.pointerdown) f({ target: card });
  g.document.createElement = () => Object.assign(new El(css(), screen), { setAttribute() {} });
  g.document.body.appendChild = (el: El) => g.document.body.add(el);
  const finished: string[] = [];
  const transitions = ['top', 'left', 'opacity'].map(transitionProperty => ({
    transitionProperty, effect: { target: portal }, finish: () => finished.push(transitionProperty),
  }));
  g.innerWidth = screen.width;
  portal.anims = transitions;
  Object.assign(portal, { querySelector: () => list });
  const start = () => {
    for (const a of transitions) {
      for (const f of listeners.transitionrun ?? []) f({ target: portal, propertyName: a.transitionProperty });
    }
  };
  start();
  assert.deepEqual(finished, [], 'ordinary transitions are untouched');
  o.promote({ x: 37, y: 241, width: 328, height: 44, viewport: [402, 874] });
  start(); // a positioning observer can run after the viewport was confirmed
  assert.deepEqual(finished, ['top', 'left']);
});

test('web island outset includes a transitioning shadow on an empty box without extending hit testing', async () => {
  const box = { left: 0, top: 0, width: 32, height: 32 };
  const slot = new El(css({ boxShadow: 'none' }), box);
  const container = new El(css(), { ...box, width: 160 }).add(slot);
  const { posted, o } = await watch(new El(css()).add(container), container);
  const outset = () => posted.filter((m) => m.type === 'outset').at(-1);
  const ring = 'rgba(0, 0, 0, 0) 0px 0px 0px 0px, oklab(0.56 0 0 / 0.5) 0px 0px 0px 3px, black 0px 0px 0px 9px inset';
  slot.anims = [{ transitionProperty: 'box-shadow', effect: { getKeyframes: () => [{ boxShadow: 'none' }, { boxShadow: ring }] } }];
  for (const f of listeners.transitionrun) f({ target: slot, propertyName: 'box-shadow' });
  assert.deepEqual(outset().ink, [3, 3, 0, 3], 'reserve the end value even on the first frame');
  assert.deepEqual(outset().rects, []);
  slot.anims = [];
  slot.cs.boxShadow = ring;
  for (const f of listeners.transitionend) f({ target: slot, propertyName: 'box-shadow' });
  o.check();
  assert.deepEqual(outset().ink, [3, 3, 0, 3]);
  slot.cs.boxShadow = 'none';
  o.check();
  assert.deepEqual(outset().ink, [0, 0, 0, 0]);
});

test('WebKit has room for a popup field’s ring before the first focused paint', async () => {
  const box = { ...screen, width: 328, height: 32 };
  const input = new El(css(), { ...box, left: 1, top: 1, width: 280, height: 30 });
  input.tagName = 'INPUT';
  input.role = 'combobox';
  const group = new El(css({ overflowX: 'visible', overflowY: 'visible' }), box).add(input);
  const card = new El(css(), box).add(group);
  const g = globalThis as any;
  const previous = g.window;
  g.window = { webkit: { messageHandlers: {} } };
  try {
    const { o, posted } = await watch(new El(css()).add(card), card);
    const outset = () => posted.filter(m => m.type === 'outset').at(-1);
    const before = outset();
    for (let i = 0; i < 2; i++) {
      g.document.activeElement = input;
      group.cs.boxShadow = 'black 0px 0px 0px 3px';
      o.check();
      assert.ok(before.ink.every((v: number) => v >= 3), 'the first paint still uses the unfocused viewport');
      assert.deepEqual(outset().ink, before.ink, 'no late change of origin before the popup opens');
      assert.deepEqual(outset().rects, []);
      g.document.activeElement = null;
      group.cs.boxShadow = 'none';
      o.check();
    }
  } finally { g.window = previous; }
});

test('a focused popup sends late ring bounds before the return snapshot', async () => {
  const box = { ...screen, width: 328, height: 44 };
  const field = new El(css(), box);
  const card = new El(css(), box).add(field);
  const popup = new El(css({ backgroundColor: 'white' }), box);
  const { o, posted } = await watch(new El(css()).add(card, popup), card);
  o.promote(screen);
  (globalThis as any).document.activeElement = field;
  field.cs.boxShadow = 'black 0px 0px 0px 4px';
  o.check();
  popup.cs.display = 'none';
  o.check();
  assert.equal(posted.at(-1).drawn, false);
  assert.deepEqual(posted.at(-2).ink, [4, 4, 4, 4]);
});

test('a focused popup returning to its card keeps the ring space on blur', async () => {
  const box = { left: 0, top: 0, width: 328, height: 120 };
  const input = new El(css(), { ...box, left: 1, top: 2, width: 280, height: 32 });
  const group = new El(css({ overflowX: 'visible', overflowY: 'visible' }), { ...box, height: 32 }).add(input);
  const extra = new El(css({ boxShadow: 'black 0px 0px 0px 4px' }), { left: 300, top: 90, width: 28, height: 28 });
  const addon = new El(css({ backgroundColor: 'black' }), { left: 300, top: -2, width: 28, height: 36 });
  group.add(addon);
  const card = new El(css(), box).add(group, extra);
  const body = new El(css()).add(card);
  const { o, posted } = await watch(body, card);
  const outset = () => posted.filter(m => m.type === 'outset').at(-1);
  const doc = (globalThis as any).document;
  doc.activeElement = input;
  group.cs.boxShadow = 'rgba(0, 0, 0, 0.5) 0px 0px 0px 3px';
  o.check();
  assert.deepEqual(outset().ink, [3, 3, 4, 2]);
  o.outset(outset().ink);
  o.promote(screen);
  o.promote(null, 1); // selection closes the popup but leaves the keyboard up
  doc.activeElement = body;
  group.cs.boxShadow = 'none';
  o.check();
  assert.deepEqual(outset().ink, [3, 3, 4, 2], 'moving native before the new CSS offset paints shifts the field and label');
  assert.deepEqual(outset().rects, [[300, -2, 28, 36]], 'only the addon intercepts touches');
  extra.cs.boxShadow = 'none';
  o.check();
  assert.deepEqual(outset().ink, [3, 3, 3, 0], 'other decorations still shrink');
  group.cs.display = 'none';
  o.check();
  assert.deepEqual(outset().ink, [0, 0, 0, 0], 'no reservation for hidden controls');
});

test('a late promotion finishes positioning before reveal even without a transitionrun event', async () => {
  const card = new El(css(), { ...screen, height: 120 });
  const list = new El(css({ position: 'fixed' }), { left: 14, top: 61, width: 365, height: 103 });
  list.role = 'listbox';
  list.textContent = 'Options';
  const { o, posted } = await watch(new El(css()).add(card, list), card);
  const g = globalThis as any;
  g.innerWidth = screen.width;
  const frames: (() => void)[] = [];
  g.requestAnimationFrame = (f: () => void) => frames.push(f);
  const tick = () => frames.splice(0).forEach(f => f());
  const move = { transitionProperty: 'top', effect: { target: list }, finish() { list.rect.top = 159; list.anims = []; } };
  g.document.getAnimations = () => list.anims;
  o.promote({ x: 37, y: 119, width: 392, height: 120, viewport: [402, 874] });
  tick();
  list.anims = [move]; // the positioning observer ran between measurement and confirmation
  tick(); tick(); tick();
  assert.equal(posted.find(m => m.promoted)?.rects[0][1], 159, 'the first revealed list must clear the field');
});

test('a keyboard covering an opening popup reveals space on the native page before showing it', async t => {
  const g = globalThis as any;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const before = { innerWidth: g.innerWidth, innerHeight: g.innerHeight, visualViewport: g.visualViewport };
  t.after(() => Object.assign(g, before));
  async function open(top: number, height: number, content = 184, pan = 0, canScroll = true) {
    const input = new El(css(), { left: 38, top: top - pan, width: 362, height: 32 });
    input.tagName = 'INPUT';
    input.getAttribute = name => name === 'aria-controls' ? 'options' : name === 'aria-expanded' ? 'true' : null;
    const card = new El(css(), { left: 37, top: top - 2 - pan, width: 392, height: 120 }).add(input);
    const list = Object.assign(new El(css({ position: 'fixed' }), { left: 38, top: 44, width: 390, height: 139 }),
      { role: 'listbox', textContent: 'Options', scrollHeight: content });
    g.visualViewport = { width: 466, height, offsetTop: pan, scale: 1, addEventListener() {} };
    const { o, posted } = await watch(new El(css()).add(card, list), card);
    Object.assign(g.document, {
      activeElement: input,
      dispatchEvent: (e: Event) => posted.push({ type: e.type }),
      getElementById: (id: string) => id === 'options' ? list : null,
    });
    const frames: FrameRequestCallback[] = [];
    g.requestAnimationFrame = (f: FrameRequestCallback) => frames.push(f);
    g.innerWidth = 466;
    g.innerHeight = 678;
    const box = { x: 37, y: top - 2, width: 392, height: 120, viewport: [466, 678] };
    o.promote(box);
    frames.shift()!(0);
    if (posted.some(m => m.type === 'reveal')) {
      // Mutation checks and animation frames can overtake the native scroll.
      o.check();
      for (let i = 1; i <= 3; i++) frames.splice(0).forEach(f => f(i * 16));
      assert.equal(posted.some(m => m.promoted), false, 'the old anchor cannot confirm the popup');
      if (canScroll) o.promote({ ...box, y: box.y - 20 });
      else t.mock.timers.tick(250);
    }
    for (let i = 1; i <= 3; i++) frames.splice(0).forEach(f => f(i * 16));
    o.check();
    return posted.filter(m => m.type === 'reveal' || m.type === 'scroll' || m.promoted);
  }
  const events = await open(189, 306);
  assert.deepEqual(events[0], { type: 'reveal', popup: true, rect: [1, 2, 362, 185] });
  assert.deepEqual((await open(189, 306, 184, 143))[0], events[0], 'temporary WebView pan does not change the native rect');
  assert.equal(events[1].type, 'scroll', 'positioners hear the native scroll before the popup is shown');
  assert.equal(events[2].promoted, true);
  assert.equal(events.filter(m => m.type === 'reveal').length, 1, 'no chasing the field as the page scrolls');
  assert.ok((await open(189, 306, 184, 0, false))[1].promoted, 'a page at its scroll limit still uncovers the popup');
  assert.ok((await open(189, 678))[0].promoted, 'no keyboard');
  assert.ok((await open(189, 306, 52))[0].promoted, 'short popup already fits');
  assert.ok((await open(520, 600))[0].promoted, 'more room above even before the keyboard');
  assert.ok((await open(137, 306))[0].promoted, 'field already centered');
  assert.ok((await open(280, 306))[0].promoted, 'native keyboard handling reveals a covered field');
});
