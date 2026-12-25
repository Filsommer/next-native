// Scroll-driven animations (juno-gap-scroll-driven-animations): what the converter writes for `animation-timeline`,
// `animation-range` and `scroll-timeline`, the `animation` shorthand's reset of the timeline, `@supports` and the
// islands' `CSS.supports` (scroll(), view() and named timelines; view-timelines: named ranges, view-timeline, timeline-scope). The runtimes play them (ios/Tests/DOM SDA,
// android/tests/kotlin/AnimationTests.kt).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convertStyles } from '../index.ts';
import { CSS } from '../../runtime/web/css.js';

const css = `@keyframes fade{from{opacity:0}to{opacity:1}}
.a{animation:fade linear both;animation-timeline:scroll();animation-range:0 120px}
.b{animation:fade linear both;animation-timeline:scroll(root x), --list;animation-range-start:20%;animation-range-end:normal}
.c{scroll-timeline:--list y}.d{scroll-timeline-name:--x;scroll-timeline-axis:inline}
.s{timeline-scope:--Chat, --b}.s2{timeline-scope:all}.s3{timeline-scope:chat}
.e{animation-timeline:view();animation-range:entry 10% exit 90%}
.f{animation-timeline:scroll();animation:fade 1s}
@supports (animation-timeline: scroll()) {.g{opacity:.5}}
@supports (animation-timeline: view()) {.h{opacity:.5}}`;

test('scroll-driven animation declarations convert to per-animation lists', () => {
  const { table, warnings } = convertStyles([{ href: 'a.css', css }] as never) as unknown as { table: { classes: Record<string, [number, string, Record<string, unknown>][]> }; warnings: string[] };
  const props = (k: string) => table.classes[k]?.[0]?.[2] ?? {};
  assert.deepEqual(props('a').animationTimeline, [['scroll', 'nearest', 'block']]);
  assert.deepEqual([props('a').animationRangeStart, props('a').animationRangeEnd], [[0], [120]]);
  assert.deepEqual(props('b').animationTimeline, [['scroll', 'root', 'x'], '--list']);
  assert.deepEqual([props('b').animationRangeStart, props('b').animationRangeEnd], [['20%'], ['normal']]);
  assert.deepEqual([props('c').scrollTimelineName, props('c').scrollTimelineAxis], ['--list', 'y']);
  assert.deepEqual([props('d').scrollTimelineName, props('d').scrollTimelineAxis], ['--x', 'inline']);
  // timeline-scope (§4.2): names as written, `all`; a name without its dashes is invalid (warned, dropped)
  assert.deepEqual([props('s').timelineScope, props('s2').timelineScope, props('s3').timelineScope], [['--Chat', '--b'], 'all', undefined]);
  assert.ok(warnings.some((w) => /timeline-scope: chat/.test(w)));
  // view() timelines and named ranges (view-timelines)
  assert.deepEqual(props('e').animationTimeline, [['view', 'block', 'auto', 'auto']]);
  assert.deepEqual([props('e').animationRangeStart, props('e').animationRangeEnd], [[['entry', '10%']], [['exit', '90%']]]);
  assert.ok(!warnings.some((w) => /view\(\) timelines are not supported|named ranges/.test(w)));
  // the shorthand after the timeline resets it (CSS Animations 2 §3), as Chrome
  assert.deepEqual(props('f').animationTimeline, ['auto']);
  assert.equal(props('g').opacity, 0.5);
  assert.equal(props('h').opacity, 0.5);
});

test('view timelines: view() insets, view-timeline, timeline-scope, named ranges and their default offsets', () => {
  const { table, warnings } = convertStyles([{ href: 'v.css', css: `@keyframes f{to{opacity:0}}
.a{animation:f linear;animation-timeline:view(x 10px), view(20% auto), --c;animation-range-start:entry-crossing 25%;animation-range-end:exit}
.b{animation-range:entry;view-timeline:--c inline 5px 10%;timeline-scope:--c, --d}
.c{animation-range:contain 10% 200px;timeline-scope:all;view-timeline-name:--n;view-timeline-axis:y;view-timeline-inset:auto 20px}` }] as never) as unknown as { table: { classes: Record<string, [number, string, Record<string, unknown>][]> }; warnings: string[] };
  const props = (k: string) => table.classes[k]?.[0]?.[2] ?? {};
  assert.deepEqual(props('a').animationTimeline, [['view', 'x', 10, 10], ['view', 'block', '20%', 'auto'], '--c']);
  assert.deepEqual([props('a').animationRangeStart, props('a').animationRangeEnd], [[['entry-crossing', '25%']], [['exit', '100%']]]);
  assert.deepEqual([props('b').animationRangeStart, props('b').animationRangeEnd], [[['entry', '0%']], [['entry', '100%']]]);
  assert.deepEqual([props('b').viewTimelineName, props('b').viewTimelineAxis, props('b').viewTimelineInset, props('b').timelineScope], ['--c', 'inline', [5, '10%'], ['--c', '--d']]);
  assert.deepEqual([props('c').animationRangeStart, props('c').animationRangeEnd], [[['contain', '10%']], [200]]);
  assert.deepEqual([props('c').timelineScope, props('c').viewTimelineName, props('c').viewTimelineAxis, props('c').viewTimelineInset], ['all', '--n', 'y', ['auto', 20]]);
  assert.deepEqual(warnings.filter((w) => /timeline|range/.test(w)), []);
});

test('keyframe selectors with timeline range names keep their range for the runtimes to place', () => {
  // `entry 0%` … `exit 100%` (Scroll-driven Animations 1 §4.4.2): [name, fraction] offsets after the numeric ones, in
  // source order (MAIN: the parser's object, which the runtimes dropped: no animation)
  const { table } = convertStyles([{ href: 'k.css', css: `@keyframes io{entry 0%{opacity:0}exit-crossing 50%{opacity:.5}50%{opacity:.8}from{opacity:1}}
.k{animation:io linear both;animation-timeline:view()}` }] as never) as unknown as { table: { keyframes: Record<string, [unknown, Record<string, unknown>][]> } };
  assert.deepEqual(table.keyframes.io.map(([o, p]) => [o, p.opacity]), [[0, 1], [0.5, 0.8], [['entry', 0], 0], [['exit-crossing', 0.5], 0.5]]);
});

test('a sheet without animation-timeline keeps its animation shorthands as they were', () => {
  const { table } = convertStyles([{ href: 'b.css', css: '@keyframes s{to{opacity:0}}.x{animation:s 1s}' }] as never) as unknown as { table: { classes: Record<string, [number, string, Record<string, unknown>][]> } };
  assert.equal('animationTimeline' in table.classes.x[0][2], false);
});

test('CSS.supports answers the scroll-driven declarations the runtimes play', () => {
  assert.equal(CSS.supports('animation-timeline: scroll()'), true);
  assert.equal(CSS.supports('(animation-timeline: scroll(root block))'), true);
  assert.equal(CSS.supports('animation-timeline', '--nav'), true);
  assert.equal(CSS.supports('animation-range: 0 120px'), true);
  assert.equal(CSS.supports('scroll-timeline: --list y'), true);
  assert.equal(CSS.supports('timeline-scope: --chat, --b'), true);
  assert.equal(CSS.supports('timeline-scope', 'chat'), false);
  assert.equal(CSS.supports('animation-timeline: view()'), true);
  assert.equal(CSS.supports('animation-timeline: view(x 10px 20%)'), true);
  assert.equal(CSS.supports('animation-timeline: view(10px x 20%)'), false);
  assert.equal(CSS.supports('animation-range: entry 0%'), true);
  assert.equal(CSS.supports('animation-range: entry 10% exit'), true);
  assert.equal(CSS.supports('animation-range: entry 10% exit 90% 3px'), false);
  assert.equal(CSS.supports('animation-range-start: exit-crossing'), true);
  assert.equal(CSS.supports('view-timeline: --card block 10px'), true);
  assert.equal(CSS.supports('display: grid'), false);
});
