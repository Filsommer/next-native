// The motion / framer-motion shim of the islands bundle (src/runtime/shims/motion.js): elements render at the state
// they animate to. Run: node --experimental-strip-types --no-warnings src/compiler/test/motion-shim.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as motionShim from '../../runtime/shims/motion.js';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

// a plain JS runtime module: its inferred types are not Motion's
const { motion, m, AnimatePresence, LazyMotion, domAnimation, useMotionValue, animate, div } = motionShim as any;

const T = (...entries: string[]) => `transition:${entries.join(', ')}`;
const EASE_OUT = 'cubic-bezier(0, 0, 0.58, 1)';

test('motion components render their element: at `initial` first, then `animate` by a CSS transition', () => {
  // the first commit (what renderToStaticMarkup sees) is the entrance's start: native plays the transition to `animate`
  const html = renderToStaticMarkup(h(LazyMotion, { features: domAnimation }, h(AnimatePresence, null,
    h(motion.div, { initial: { opacity: 0 }, animate: { opacity: 0.5, x: 10, scale: [1, 1.2] }, exit: { opacity: 0 }, whileTap: { scale: 0.9 },
      transition: { duration: 1 }, layout: true, className: 'card', onClick() {} }, 'hi'))));
  assert.equal(html, `<div class="card" style="opacity:0;transform:translateX(0px) scale(1);${T(`opacity 1s ${EASE_OUT} 0s`, `transform 1s ${EASE_OUT} 0s`)}">hi</div>`);
  // BlurFade: what native does not interpolate (filter) is at its end from the first frame
  assert.equal(renderToStaticMarkup(h(motion.div, { initial: { opacity: 0, y: -6, filter: 'blur(6px)' }, animate: { opacity: 1, y: 0, filter: 'blur(0px)' },
    transition: { delay: 0.04, duration: 0.4, ease: 'easeOut' } })),
    `<div style="opacity:0;filter:blur(0px);transform:translateY(-6px);${T(`opacity 0.4s ${EASE_OUT} 0.04s`, `transform 0.4s ${EASE_OUT} 0.04s`)}"></div>`);
  const variants = { open: { height: 'auto', rotate: 180 }, closed: { height: 0 } };
  assert.match(renderToStaticMarkup(h(m.span, { variants, initial: 'closed', animate: 'open' })), /^<span style="height:0;transform:rotate\(0deg\);transition:height 0.3s cubic-bezier\(0.25, 0.1, 0.35, 1\) 0s, transform [\d.]+s linear\(0, [^)]*, 1\) 0s"><\/span>$/,
    'no transition: Motion\'s defaults (a 0.3 s ease; a spring for a transform, as a linear() easing); rotate starts at identity');
  assert.equal(renderToStaticMarkup(h(div, { initial: false, animate: { opacity: 1 } })), `<div style="opacity:1;${T(`opacity 0.3s cubic-bezier(0.25, 0.1, 0.35, 1) 0s`)}"></div>`, 'motion/react-m tags; initial false: no entrance');
  const Card = (p: { label: string }) => h('b', null, p.label);
  assert.equal(renderToStaticMarkup(h(motion.create(Card), { label: 'x', animate: { opacity: 1 } })), '<b>x</b>');
});

test('transform applies clamp and easing options in immediate and returned functions', () => {
  const { transform } = motionShim;
  const square = (p: number) => p * p;
  const input = [0, 1], output = [0, 10];
  assert.equal(transform(2, input, output), 10);
  assert.equal(transform(2, input, output, { clamp: false }), 20);
  assert.equal(transform(input, output, { clamp: false })(-1), -10);
  assert.equal(transform(0.5, input, output, { ease: square }), 2.5);
  assert.equal(transform(input, output, { ease: square })(0.5), 2.5);
  const piecewise = transform([0, 1, 2], [0, 10, 20], { ease: [square, (p: number) => 1 - square(1 - p)] });
  assert.equal(piecewise(0.5), 2.5);
  assert.equal(piecewise(1.5), 17.5);
  assert.equal(transform(2, [1, 0], [10, 0], { clamp: false }), 20);
});

test('mix returns a reusable function or the value at a supplied numeric progress', () => {
  const { mix } = motionShim as any;
  const blend = mix(0, 20);
  assert.equal(blend(0.5), 10);
  assert.equal(blend(1.25), 25);
  assert.equal(mix(4, 8, 0), 4);
  assert.equal(mix(4, 8, 0.25), 5);
  assert.equal(mix("0px", "20px")(0.5), "10px");
});

test('useTransform clamps beyond its stops as Motion does; springs sample to linear()', () => {
  const { interpolate, springEasing } = motionShim as any;
  assert.equal(interpolate([-100, 0, 100], [40, 60, 40], Infinity), 40, 'the Dock without a pointer: 40, not 60');
  assert.equal(interpolate([-100, 0, 100], [40, 60, 40], -Infinity), 40);
  assert.equal(interpolate([-100, 0, 100], [40, 60, 40], 50), 50);
  assert.equal(interpolate([0, 1], [10, 20], 2), 20);
  const s = springEasing({ stiffness: 100, damping: 10, mass: 1 });
  assert.ok(s.duration > 0.5 && s.duration < 3 && /^linear\(0, .*, 1\)$/.test(s.easing) && s.easing.includes('1.'), `${s.duration} ${s.easing}`);
});

test('useSpring options: `duration` in ms (Motion hands them to its spring generator as they are), visualDuration in s', () => {
  const { useSpring, findSpring } = motionShim as any;
  const springOf = (options: object) => {
    let p: number[] = [];
    const Probe = () => { const v = useMotionValue(0); p = useSpring(v, options).nnSpring.p; return null; };
    renderToStaticMarkup(h(Probe));
    return p;
  };
  // useSpring(v, { duration: 800, bounce: 0.25 }): Motion's findSpring(800 ms) — at rest by ~0.9 s in Chrome; MAIN read
  // 800 s (capped at a 10 s spring: 241 px of a 300 px jump after 2.5 s)
  const want = findSpring(0.8, 0.25), got = springOf({ duration: 800, bounce: 0.25 });
  assert.ok(Math.abs(got[0] - want.stiffness) < 1e-9 && Math.abs(got[1] - want.damping) < 1e-9 && got[2] === 1, `${got} vs ${JSON.stringify(want)}`);
  const def = springOf({ bounce: 0.25 });
  assert.ok(Math.abs(def[0] - want.stiffness) < 1e-9, 'no duration: Motion\'s 800 ms');
  const visual = springOf({ visualDuration: 0.5, bounce: 0.25 }), root = (2 * Math.PI) / 0.6;
  assert.ok(Math.abs(visual[0] - root * root) < 1e-9 && Math.abs(visual[1] - 2 * 0.75 * root) < 1e-9, `visualDuration ${visual}`);
});

test('without frames (server rendering) animate() on a motion value settles at once', () => {
  let seen: number[] = [];
  function Probe() {
    const v = useMotionValue(0);
    v.on('change', (x: number) => seen.push(x));
    animate(v, [0, 50, 100]);
    return h('i', null, String(v.get()));
  }
  assert.equal(renderToStaticMarkup(h(Probe)), '<i>100</i>');
  assert.deepEqual(seen, [100]);
});

test('synchronous CSS delays preserve the requested stagger when the clock advances during setup', (t) => {
  let ms = 0;
  t.mock.method(performance, 'now', () => ms += 6);
  const items = Array.from({ length: 3 }, () => ({ style: { transition: '' } }));
  const controls = animate(items, { opacity: 1 }, { duration: 0.5, delay: motionShim.stagger(0.1) });
  try {
    assert.deepEqual(items.map((el) => el.style.transition),
      [0, 0.1, 0.2].map((delay) => `opacity 0.5s ${EASE_OUT} ${delay}s`));
  } finally { controls.cancel(); }
});

// presses and AnimatePresence exits in JavaScriptCore, driven as native drives them (test/jsc/motion.js). Each lab runs
// twice: reactStrictMode: false, and under <StrictMode> (next dev's default, as Next's app router: renders and effects
// run twice; the shim's render must restart nothing then: strict-safe-shims; MAIN's shim failed motion-layout and
// motion-repeat there)
async function jscLab(fixture: string, scenario: string, env?: Record<string, string>) {
  const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
  const lab = fs.readFileSync(fileURLToPath(new URL(`./jsc/${fixture}`, import.meta.url)), 'utf8');
  for (const strict of [false, true]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-motion-'));
    after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
    const files: Record<string, string> = {
      ...(strict ? { 'app/lab-inner.tsx': lab, 'next.config.js': 'module.exports = {};\n',
        'app/lab.tsx': '"use client";\nimport { StrictMode } from "react";\nimport Lab from "./lab-inner";\nexport default function StrictLab() { return <StrictMode><Lab /></StrictMode>; }\n' }
        : { 'app/lab.tsx': lab, 'next.config.js': 'module.exports = { reactStrictMode: false };\n' }),
      'package.json': '{"name":"motion-lab","private":true}',
      // a stand-in for the package: every module of it resolves to the shim (compiler/islands.ts PACKAGE_SHIMS)
      'vendor/node_modules/motion/package.json': JSON.stringify({ name: 'motion', version: '12.0.0', main: 'react.js' }),
      'vendor/node_modules/motion/react.js': 'export const motion = () => { document.body.getBoundingClientRect(); };\n',
      'tsconfig.json': JSON.stringify({ compilerOptions: { jsx: 'preserve', paths: { 'motion/react': ['./vendor/node_modules/motion/react.js'] } } }),
    };
    for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
    const outFile = path.join(dir, 'islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web, [], 'no web island');
    const s = env ? runScenario(outFile, scenario, env) : runScenario(outFile, scenario);
    assert.ok(s.ok, `${strict ? 'strict' : 'reactStrictMode: false'}: ${s.output}`);
  }
}
test('whileTap/whileFocus/whileHover and AnimatePresence exits (sync, wait, popLayout, nested, custom) in JavaScriptCore', () => jscLab('motion-lab.tsx.fixture', 'motion-shim.js'));
// layout animations: the `$layout` prop native plays them from (test/jsc/motion-layout.js)
test('layout / layoutId / LayoutGroup / Reorder: the $layout prop, its tick and a shared exit held for native in JavaScriptCore', () => jscLab('motion-layout-lab.tsx.fixture', 'motion-layout.js'));
// drag: the `$drag` / `$mv` props native plays it from, its events (test/jsc/motion-drag.js)
test('drag / whileDrag / useDragControls: the $drag and $mv props and native\'s drag events in JavaScriptCore', () => jscLab('motion-drag-lab.tsx.fixture', 'motion-drag.js'));
// useScroll graphs: the `$mv` sources native draws them from, identity in the CSS, no re-render per scroll (test/jsc/motion-scroll.js;
//)
test('useScroll → useTransform / useSpring: the $mv sources native draws from, JS listeners still hear the scroll in JavaScriptCore', () => jscLab('motion-scroll-lab.tsx.fixture', 'motion-scroll.js'));
// a binary built before motion-scroll-units-rotate (no "motionDraws" answer): rotate and unit steps stay JS's
test('both twins tell the shim they draw rotate and unit steps (formOp "motionDraws", shims/motion.js nativeDraws)', () => {
  for (const f of ['../../../ios/Runtime/Forms/NNFormsBridge.swift', '../../../android/runtime/kotlin/dev/nextnative/forms/NNFormsBridge.kt']) {
    const src = fs.readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8');
    assert.match(src, /"motionDraws"\)? \{? ?return "rotate units"/, f);
  }
});
test('useScroll graphs on an older binary: rotate and unit steps on the JS path, number maps native\'s', () => jscLab('motion-scroll-lab.tsx.fixture', 'motion-scroll-old-binary.js', { NN_MOTION_DRAWS: '' }));
// whileInView / useInView, variants' orchestration, animation controls, useAnimate / animate() (test/jsc/motion-orch.js;
//)
test('whileInView, staggered / orchestrated variants, controls and imperative animate() in JavaScriptCore', () => jscLab('motion-orch-lab.tsx.fixture', 'motion-orch.js', { NN_DRAIN_MS: '3000' }));

// repeat / repeatType / repeatDelay, keyframes with times, per-key transform timings: the CSS animations the shim emits
// (an inline `animation` over keyframes defined at run time), evaluated as native runs them (Web Animations: delay,
// iterations, direction, fill, each stop's easing; a later active animation over an earlier one), against the track
// of each value (Motion's JSAnimation: checks those).
test('repeating and per-key animations: emitted CSS animations play each value\'s Motion track', () => {
  const { __nnTracks: { makeTrack, trackAt, emitTracks }, cubicBezier } = motionShim as any;
  const ease = (css: string) => {
    if (!css || css === 'linear') return (p: number) => p;
    const b = /^cubic-bezier\(([^)]*)\)$/.exec(css);
    if (b) return cubicBezier(...b[1].split(',').map(Number));
    const pts = /^linear\(([^)]*)\)$/.exec(css)![1].split(',').map(Number), n = pts.length - 1;
    return (p: number) => { const i = Math.min(n - 1, Math.floor(p * n)); return pts[i] + (pts[i + 1] - pts[i]) * (p * n - i); };
  };
  const nums = (v: unknown) => (String(v).match(/-?[\d.]+(e-?\d+)?/g) || []).map(Number);
  /** The value of each property at `t` s (after the emission) as native plays `out`. */
  function play(out: { animation: string; keyframes: string }, t: number) {
    const frames = JSON.parse(out.keyframes), shown: Record<string, number[]> = {};
    for (const a of out.animation.split(', ')) {
      const [name, dur, , delay, iter, dir, fill] = a.split(' ');
      const D = parseFloat(dur), local = t - parseFloat(delay), N = iter === 'infinite' ? Infinity : +iter;
      let p: number, it = 0;
      if (local < 0) { if (fill !== 'both' && fill !== 'backwards') continue; p = 0; }
      else if (local >= D * N) { if (fill !== 'both' && fill !== 'forwards') continue; it = Math.ceil(N) - 1; p = N - Math.floor(N) || 1; if (N % 1) it = Math.floor(N); }
      else { const o = local / D; it = Math.floor(o); p = o - it; }
      if (dir === 'alternate' && it % 2) p = 1 - p;
      const stops: [number, Record<string, string>][] = frames[name];
      let j = 0;
      while (j < stops.length - 2 && p > stops[j + 1][0]) j++;
      const [o0, s0] = stops[j], [o1, s1] = stops[j + 1];
      const u = o1 > o0 ? ease(s0.animationTimingFunction)((Math.min(Math.max(p, o0), o1) - o0) / (o1 - o0)) : 1;
      for (const k in s1) if (k !== 'animationTimingFunction') { const x = nums(s0[k]), y = nums(s1[k]); shown[k] = x.map((v, i) => v + (y[i] - v) * u); }
    }
    return shown;
  }
  type Case = [string, [string, unknown, Record<string, unknown>, number?][], number];
  const cases: Case[] = [
    ['spinner', [['rotate', 360, { duration: 1, ease: 'linear', repeat: Infinity }]], 0],
    ['pulse reverse + delay', [['opacity', 0.2, { duration: 0.6, ease: 'easeIn', repeat: 3, repeatType: 'reverse', repeatDelay: 0.25 }, 1]], 0],
    ['keyframes mirror', [['scale', [1, 1.3, 0.9], { duration: 0.8, times: [0, 0.25, 1], ease: ['easeOut', 'easeIn'], repeat: Infinity, repeatType: 'mirror' }, 1]], 0],
    ['x and scale timed apart', [['x', 100, { duration: 0.3, ease: 'easeOut' }], ['scale', 1.5, { duration: 0.6, ease: 'easeInOut' }, 1]], 0],
    ['x then a spinner, half a turn in', [['x', 80, { duration: 0.4, delay: 0.1 }], ['rotate', 360, { duration: 1, ease: 'linear', repeat: Infinity }]], 0.5],
    ['opacity + y loop with repeatDelay', [['opacity', [0, 1], { duration: 0.5, repeat: 2, repeatDelay: 0.3 }], ['y', [10, 0], { duration: 0.5, repeat: 2, repeatDelay: 0.3 }]], 0],
  ];
  for (const [name, defs, phase] of cases) {
    const tracks = new Map(), vals: Record<string, unknown> = {};
    for (const [k, raw, t, from] of defs) tracks.set(k, makeTrack(k, raw, t, from ?? (k === 'opacity' ? 1 : 0), 1, 0));
    const tkeys = new Set(defs.map((d) => d[0]).filter((k) => k !== 'opacity'));
    const T = phase * 1000, out = emitTracks(tracks, vals, tkeys, T, 1);
    assert.ok(out.animation && !/NaN|Infinity/.test(out.animation), `${name}: ${out.animation}`);
    for (let ms = 7; ms <= 2600; ms += 40) { // (off the iteration boundaries: CSS shows the next start, Motion the end)
      const shown = play(out, ms / 1000);
      const want: Record<string, number> = {};
      for (const [k] of defs) want[k] = trackAt(tracks.get(k), phase + ms / 1000);
      if (shown.opacity) assert.ok(Math.abs(shown.opacity[0] - want.opacity) < 0.01, `${name} @${ms}: opacity ${shown.opacity[0]} vs ${want.opacity}`);
      if (shown.transform) { // in Motion's order: translateX, translateY, scale, rotate
        const order = ['x', 'y', 'scale', 'rotate'].filter((k) => tkeys.has(k));
        order.forEach((k, i) => assert.ok(Math.abs(shown.transform[i] - want[k]) < (k === 'rotate' ? 1.5 : k === 'scale' ? 0.01 : 0.6),
          `${name} @${ms}: ${k} ${shown.transform[i]} vs ${want[k]} (${out.animation})`));
      }
    }
  }
});
// repeat, keyframes with times, per-key timings and stop() on components, variants, controls and animate()
// (test/jsc/motion-repeat.js)
test('repeat / repeatType / repeatDelay, per-key transform timing and stop() in JavaScriptCore', () => jscLab('motion-repeat-lab.tsx.fixture', 'motion-repeat.js', { NN_DRAIN_MS: '3000' }));

// ---- contrarian-review-2 (cr2-sec): client renders with the islands' host config (react-reconciler in Node) ----
import { createRequire, register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  return next(s === 'react-reconciler/constants' ? 'react-reconciler/constants.js' : s, c);
}`));
function clientRoot(commit: (ops: unknown) => void = () => {}) {
  const Reconciler = createRequire(import.meta.url)('react-reconciler');
  return import('../../runtime/host-config.js').then(({ createHostConfig }) => {
    const host = createHostConfig({ commit });
    const reconciler = Reconciler(host.config);
    const errors: unknown[] = [];
    const r = reconciler.createContainer({ rootId: -1 }, 1, null, false, null, '', (e: unknown) => errors.push(e), (e: unknown) => errors.push(e), (e: unknown) => errors.push(e), () => {});
    const render = (el: unknown) => { reconciler.updateContainerSync(el, r, null, null); reconciler.flushSyncWork(); };
    const flush = (n = 20) => { for (let i = 0; i < n; i++) { reconciler.flushPassiveEffects(); reconciler.flushSyncWork(); } };
    const act = (fn: () => void) => { reconciler.flushSyncFromReconciler(fn); reconciler.flushSyncWork(); };
    return { render, flush, act, errors, host };
  });
}

test('drag with a dragConstraints ref to an object without a view (an imperative handle): renders settle', async () => {
  const { Profiler } = await import('react');
  const { render, flush } = await clientRoot();
  let commits = 0;
  const handle = { current: { scrollTo() {} } }; // a ref holding no island element: no nnId
  const quiet = console.error; console.error = () => {}; // (MAIN: React's "Maximum update depth exceeded")
  try {
    render(h(Profiler, { id: 'drag', onRender() { commits++; } }, h(motion.div, { drag: 'x', dragConstraints: handle })));
    flush(5);
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5)); // (passive effects' renders: React's scheduler)
  } finally { console.error = quiet; }
  const seen = commits;
  render(null); // (MAIN: the loop would keep the process alive)
  assert.ok(seen <= 3, `${seen} commits in 100 ms: an effect re-rendered the component after every commit`);
});

test('useCycle: two cycles in one event, and a cycle function kept from an earlier render, advance as Motion\'s', async () => {
  const { useCycle } = motionShim as any;
  const { render, act } = await clientRoot();
  let cycle: (n?: number) => void = () => {}, shown: unknown, first: ((n?: number) => void) | null = null;
  const Probe = () => { const [v, c] = useCycle('a', 'b', 'c', 'd'); cycle = c; first ??= c; shown = v; return null; };
  render(h(Probe));
  act(() => { cycle(); cycle(); });
  assert.equal(shown, 'c', 'two cycles in one event: two steps (Motion keeps the index in a ref)');
  act(() => first!());
  act(() => first!());
  assert.equal(shown, 'a', 'the first render\'s cycle function steps from the current item, not from its render\'s');
});

test('useReducedMotion re-renders when the setting changes; MotionConfig reducedMotion="user" keeps the hooks\' order', async () => {
  const { useReducedMotion, MotionConfig } = motionShim as any;
  const g = globalThis as { matchMedia?: unknown };
  const had = g.matchMedia;
  let reduce = false;
  const listeners = new Set<() => void>();
  g.matchMedia = (q: string) => ({ media: q, get matches() { return q.includes('reduced-motion') && reduce; },
    addEventListener: (_: string, l: () => void) => listeners.add(l), removeEventListener: (_: string, l: () => void) => listeners.delete(l) });
  try {
    const { render, act, errors } = await clientRoot();
    let seen: boolean | null = null;
    const Probe = () => { seen = useReducedMotion(); return null; };
    render(h(Probe));
    assert.equal(seen, false);
    act(() => { reduce = true; listeners.forEach((l) => l()); });
    assert.equal(seen, true, 'the setting changed: the component re-rendered with it');
    // a layoutId that comes and goes (a selected tab's underline) under MotionConfig reducedMotion="user"
    const Tab = ({ on }: { on: boolean }) => h(MotionConfig, { reducedMotion: 'user' }, h(motion.div, { layoutId: on ? 'underline' : undefined }));
    render(h(Tab, { on: false }));
    render(h(Tab, { on: true }));
    render(h(Tab, { on: false }));
    assert.deepEqual(errors.map(String), [], 'no hook-order error');
  } finally { g.matchMedia = had; }
});

// docs/guides/reorder.md "Animation options": `transition={{ layout: { duration: 0 } }}` on a Reorder.Item swaps the
// neighbours instantly (native's layout animation "i"), the default slides them; `layout={false}` is not the option.
test('Reorder animation options: an instant layout transition, the default slide', () => {
  const { layoutTiming } = motionShim as any;
  assert.deepEqual(layoutTiming({ layout: { duration: 0 } }), { k: 'i' });
  assert.deepEqual(layoutTiming({ layout: { type: false } }), { k: 'i' });
  assert.equal(layoutTiming(undefined).k, 'e');
  assert.equal(layoutTiming({ layout: { type: 'spring', stiffness: 500, damping: 40 } }).k, 's');
});

// dnd-animate-and-drop: Motion's Reorder.Group gives its items a new context value each render, so every item re-renders
// with the group (a memo'd row too) and its layout is measured: the rows a re-order moves animate. The shim's stable
// value left memo'd rows unrendered, their `$layout` tick unchanged: native moved them without an animation (a jump).
// The first fix re-rendered every item (20 ms of JavaScript, 34 kB to native a re-order of 100 rows in JavaScriptCore
// without a JIT: the skeptic); the fix round ticks the group's element once (`$layoutTick`): native measures its items
// as if each re-rendered (NNLayoutProjection.groupTicked; the DOM suite's and LayoutOverlap.kt's "group tick" checks).
test('Reorder: a re-order ticks its group\'s layout once, memo\'d items do not re-render, nothing else is sent', async () => {
  const { Profiler, memo } = await import('react');
  const { Reorder } = motionShim as any;
  const sent: string[] = [];
  const { render, flush } = await clientRoot((ops) => { sent.push(typeof ops === 'string' ? ops : JSON.stringify(ops ?? null)); });
  const renders: Record<string, number> = {};
  const Item = memo(({ v }: { v: string }) => h(Profiler, { id: v, onRender() { renders[v] = (renders[v] || 0) + 1; } }, h(Reorder.Item, { value: v }, v)));
  const List = ({ order }: { order: string[] }) => h(Reorder.Group, { axis: 'y', values: order, onReorder() {} } as any, order.map((v) => h(Item, { key: v, v })));
  render(h(List, { order: ['a', 'b', 'c'] }));
  flush();
  const ticks = (s: string) => [...s.matchAll(/"\$layoutTick":(\d+)/g)].map((m) => +m[1]);
  const first = ticks(sent.join(''));
  for (const k of Object.keys(renders)) renders[k] = 0;
  sent.length = 0;
  render(h(List, { order: ['b', 'a', 'c'] }));
  flush();
  const out = sent.join('');
  assert.deepEqual(renders, { a: 0, b: 0, c: 0 }, 'no item re-rendered');
  assert.equal(first.length, 1);
  assert.deepEqual(ticks(out), [first[0] + 1], 'the group\'s element: a new tick');
  assert.ok(!/"\$(layout|mv|drag)"/.test(out), 'no item\'s $layout, $mv or $drag again: ' + out.slice(0, 300));
});
