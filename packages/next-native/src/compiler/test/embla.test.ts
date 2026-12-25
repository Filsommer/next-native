// The Embla shim of the islands bundle (src/runtime/shims/embla.js): its geometry is Embla 8.6's. The fixture is real
// Embla run on the same rects.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/embla.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import * as shim from '../../runtime/shims/embla.js';
import { areOptionsEqual } from '../../runtime/shims/embla-react.js';
import { emblaEnginePlugin } from '../dom.ts';
import { runtime } from '../../runtime/forms.js';

const { geometry, nearestSnap, inView, counter, defaultOptions } = shim as any;
type Case = { name: string; view: number; widths: number[]; gap: number; x0: number; opts: any; loop: boolean; scrollSnaps: number[];
  snapList: number[]; limit: [number, number]; registry: number[][]; start: number; after: { to: number; selected: number; location: number; progress: number }[] };
const cases: Case[] = JSON.parse(fs.readFileSync(new URL('../test-fixtures/embla-geometry.json', import.meta.url), 'utf8'));
const r3 = (v: number) => +v.toFixed(3), r4 = (v: number) => +v.toFixed(4);

function rects(k: Case, vertical: boolean) {
  const rect = (x: number, y: number, w: number, h: number) => ({ left: x, top: y, width: w, height: h, right: x + w, bottom: y + h });
  let x = k.x0;
  const slides = k.widths.map((w) => { const r = vertical ? rect(0, x, 300, w) : rect(x, 0, w, 200); x += w + k.gap; return r; });
  return { container: vertical ? rect(0, k.x0, 300, k.view) : rect(k.x0, 0, k.view, 200), slides };
}

for (const k of cases) {
  test(`geometry as Embla's: ${k.name}`, () => {
    const opts = { ...defaultOptions, ...k.opts, align: k.opts.align === 'fn:0.1' ? (view: number) => view * 0.1 : k.opts.align ?? defaultOptions.align };
    const { container, slides } = rects(k, opts.axis === 'y');
    const geo = geometry(opts, container, slides);
    assert.equal(geo.loop, k.loop, 'loops');
    assert.deepEqual(geo.scrollSnaps.map(r3), k.scrollSnaps);
    assert.deepEqual(geo.scrollSnapList.map(r4), k.snapList);
    assert.deepEqual([r3(geo.limit.min), r3(geo.limit.max)], k.limit);
    assert.deepEqual(geo.slideRegistry, k.registry);
    const index = counter(geo.scrollSnaps.length - 1, opts.startIndex, geo.loop);
    assert.equal(index.get(), k.start, 'start index');
    for (const a of k.after) {
      const i = index.set(a.to).get();
      assert.equal(i, a.selected);
      const loc = geo.scrollSnaps[i];
      assert.equal(r3(loc), a.location);
      assert.equal(r4(geo.progress(loc)), a.progress);
      assert.equal(geo.scrollSnaps[nearestSnap(geo, loc)], geo.scrollSnaps[i], 'the snap at a location is that snap (keepSnaps: the first of equal ones)');
      if (geo.loop) assert.equal(nearestSnap(geo, loc - geo.contentSize * 3 + 1), i, 'a loop: whatever period');
    }
  });
}

test('slidesInView: overlap with the viewport, edge-adjacent counts at threshold 0, a loop tiles around the view', () => {
  const k = cases.find((c) => c.name.startsWith('shadcn default'))!;
  const { container, slides } = rects(k, false);
  const geo = geometry({ ...defaultOptions }, container, slides);
  // the viewport is 320 px (container 336 at -16): at rest on slide 1 slide 1 fills it, 0 and 2 touch its edges
  assert.deepEqual(inView(geo, -336, 0, 320, -16), [1, 2], 'slide 2 starts at the edge (its padding) … ');
  assert.deepEqual(inView(geo, -336, 0.5, 320, -16), [1]);
  const loop = geometry({ ...defaultOptions, loop: true }, container, slides);
  assert.deepEqual(inView(loop, 0, 0.1, 320, -16), [0], 'at the first slide');
  assert.deepEqual(inView(loop, -168, 0.1, 320, -16).sort(), [0, 1]);
  assert.deepEqual(inView(loop, 168, 0.1, 320, -16).sort(), [0, 4], 'before the first slide: the last one, tiled before it');
});

test('options compare as embla-carousel-reactive-utils', () => {
  assert.equal(areOptionsEqual({ loop: true }, { loop: true }), true);
  assert.equal(areOptionsEqual({ loop: true }, { loop: false }), false);
  assert.equal(areOptionsEqual({ breakpoints: { '(min-width: 768px)': { align: 'start' } } }, { breakpoints: { '(min-width: 768px)': { align: 'start' } } }), true);
});

test('the DOM scan: an Embla plugin that drives the engine is a DOM use (its importer a web island); the native ones are not', () => {
  assert.equal(emblaEnginePlugin('/app/node_modules/embla-carousel-fade/esm/embla-carousel-fade.esm.js'), true);
  assert.equal(emblaEnginePlugin('/app/node_modules/embla-carousel-wheel-gestures/dist/index.js'), true);
  for (const p of ['embla-carousel-autoplay', 'embla-carousel-auto-scroll', 'embla-carousel-class-names', 'embla-carousel-react', 'embla-carousel'])
    assert.equal(emblaEnginePlugin(`/app/node_modules/${p}/esm/index.js`), false, p);
});

// carousel-fixes: the shim's events against real Embla 8.6 ( runs
// Embla's DragHandler and animation loop on fake elements), over a fake native bridge: `rect` gives the offset*
// boxes and the scroll offset / target / held state, `scrollTo` moves it (duration 0) or sets the target.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function fakeCarousel(widths: number[], view: number, opts: any, plugins: any[] = [], slot = false) {
  const nat = { scroll: 0, target: null as number | null, held: false, props: null as any };
  const rects = new Map<number, number[]>();
  const node = (id: number, r: number[], children: any[] = []) => {
    rects.set(id, r);
    const ls: Record<string, ((e?: any) => void)[]> = {};
    return { nnId: id, children, style: {} as any, ls, querySelector: () => null, querySelectorAll: () => [],
      addEventListener: (t: string, h: any) => { (ls[t] ||= []).push(h); }, removeEventListener: (t: string, h: any) => { ls[t] = (ls[t] || []).filter((x) => x !== h); } };
  };
  let x = 0;
  const slides = widths.map((w, i) => { const s = node(10 + i, [x, 0, w, 200]); x += w; return s; });
  // slot: the slides are a Server Component's children, in their holder (nn-slot) as the islands' DOM has them
  const kids = slot ? [Object.assign(node(3, [0, 0, x, 200], slides), { localName: 'nn-slot' })] : slides;
  const container = node(2, [0, 0, view, 200], kids), root = node(1, [0, 0, view, 200], [container]);
  (globalThis as any).__nn = { formOp(name: string, id: number, arg: string) {
    const a = arg ? JSON.parse(arg) : {};
    if (name === 'rect') { const [l, t, w, h] = rects.get(id)!; return JSON.stringify({ offsetLeft: l, offsetTop: t, offsetWidth: w, offsetHeight: h,
      scrollLeft: id === 1 ? nat.scroll : 0, scrollTarget: id === 1 ? nat.target : null, scrollHeld: id === 1 && nat.held }); }
    if (name === 'scrollTo') { if (a.duration) nat.target = a.x; else { nat.scroll = a.x; nat.target = null; } }
    return '';
  } };
  (runtime as any).host = { updateProps: (_: any, p: any) => { nat.props = p.$nnCarousel; } };
  const api = (shim as any).default(root, { ...opts }, plugins);
  const log: string[] = [];
  for (const e of ['select', 'pointerDown', 'pointerUp', 'settle']) api.on(e, () => log.push(e));
  const fire = (t: string) => (root.ls[t] || []).slice().forEach((h) => h({ type: t }));
  // native moves to `to` (scroll offset) in a few scroll events, its target set until the last
  const glide = (to: number) => { const from = nat.scroll; for (const f of [0.3, 0.7]) { nat.scroll = from + (to - from) * f; fire('scroll'); } nat.target = null; nat.scroll = to; fire('scroll'); };
  return { api, nat, fire, glide, log };
}

test("app-leftovers: slides passed from a Server Component (in their nn-slot holder) are the slot's islands: shadcn's loop carousel loops (MAIN: one 1370 px slide, both arrows off)", () => {
  const k = fakeCarousel(Array(5).fill(274), 274, { loop: true }, [], true);
  assert.equal(k.api.slideNodes().length, 5, 'five slides, not the holder');
  assert.equal(k.api.internalEngine().options.loop, true, 'it loops');
  assert.deepEqual([k.api.scrollSnapList().length, k.api.canScrollPrev(), k.api.canScrollNext()], [5, true, true], 'as Chrome: both arrows on');
  k.api.scrollPrev(true);
  assert.equal(k.api.selectedScrollSnap(), 4, 'Previous from the first slide: the last (Chrome: Slide 5)');
});

test('keepSnaps: a scrollTo onto the second of a repeated snap keeps the index asked for (Embla: 7 from 5, 1 from 3; MAIN re-selected 6, 0)', async () => {
  const k = fakeCarousel(Array(8).fill(322 / 3), 322, { align: 'center', containScroll: 'keepSnaps' });
  const snaps = k.api.internalEngine().scrollSnaps;
  assert.equal(snaps[0], snaps[1]); assert.equal(snaps[6], snaps[7]);
  for (const [from, to] of [[5, 7], [3, 1]]) {
    k.api.scrollTo(from, true); k.fire('scroll');
    k.api.scrollTo(to);
    k.glide(k.nat.target!);
    await sleep(160);
    assert.equal(k.api.selectedScrollSnap(), to, `scrollTo(${to}) from ${from}`);
  }
  assert.deepEqual([k.api.canScrollPrev(), k.api.canScrollNext()], [true, true], 'at 1: as Embla');
});

test('a touch the carousel does not take (pointercancel: the page scrolls) ends with pointerUp and no settle, as Embla up() on a cross-axis move', async () => {
  const k = fakeCarousel(Array(5).fill(336), 336, {});
  k.fire('pointerdown'); k.nat.held = true; k.fire('pointercancel');
  await sleep(160);
  assert.equal(k.log.includes('pointerUp'), false, 'not while the finger is down');
  k.nat.held = false;
  await sleep(400);
  // Embla 8.6 (oracle): pointerDown,pointerUp and no settle 120 frames later (its scrollTo at distance 0 starts no animation)
  assert.deepEqual(k.log, ['pointerDown', 'pointerUp']);
  assert.equal(k.api.internalEngine().dragging, false);
  // a glide still settles; a cross-axis touch right after it, before the settle check, keeps that settle
  k.api.scrollTo(1); k.glide(k.nat.target!); k.log.length = 0;
  k.fire('pointerdown'); k.fire('pointercancel');
  await sleep(400);
  assert.deepEqual(k.log, ['pointerDown', 'pointerUp', 'settle']);
});

test("internalEngine for Embla's tween examples: slideLooper.loopPoints (where the tiling puts each slide), target; a throwing scroll listener does not stop settle", async () => {
  const k = fakeCarousel(Array(8).fill(112), 336, { loop: true, align: 'start' });
  const e = k.api.internalEngine();
  k.api.scrollTo(7, true); k.fire('scroll');
  const points = Object.fromEntries(e.slideLooper.loopPoints.map((p: any) => [p.index, p.target()]));
  assert.deepEqual([points[0], points[1], points[6], points[7]], [896, 896, 0, 0], 'at the last slide the first two come after it (Embla 896, 896)');
  assert.equal(e.target.get(), e.location.get());
  k.api.on('scroll', () => { throw new Error('a tween'); });
  k.nat.scroll += 5;
  assert.throws(() => k.fire('scroll'));
  await sleep(200);
  assert.equal(k.log.at(-1), 'settle');
});
