// Style converter conformance: the boilerplate's prod CSS chunk is converted, resolved with the reference resolver
// (the algorithm the Swift runtime ports) and compared with Chrome's computed styles recorded in
// test-fixtures/styles/conformance (33 properties x 16 elements x 4 environments).
// Run: node --experimental-strip-types --no-warnings src/compiler/test/styles.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { convertStyles, type StyleTable } from '../index.ts';
import { bundleStyles } from '../bundle.ts';
import { loadableCssFiles, loadableSheets, manifestCssHrefs, sheetScopes } from '../next-output.ts';
import { linearEasing } from '../styles/props.ts';
import os from 'node:os';
import { IGNORE_PROPS, INHERITED, KNOWN_PROPS, NATIVE_PROP_KEYS, RUNTIME_KEYS } from '../styles/ua.ts';
import { computeTree, lineHeightPx } from '../test-fixtures/styles/resolve-reference.mjs';
import { cheapest, giga } from './work.ts';
import { fixtureTable, inlineParityCases } from './write-overlay-fixture.ts';
import { shopThemeCss } from './shop-theme.ts';

const FIXTURES = fileURLToPath(new URL('../test-fixtures/styles/', import.meta.url));
const css = fs.readFileSync(path.join(FIXTURES, 'boilerplate.css'), 'utf8');
const input = [{ href: '/_next/static/chunks/3u8s9abyu1iga.css', css }];

type Node = { tag: string; cls: string[]; expected: Record<string, any>; computed?: Record<string, any>; style?: Record<string, unknown>; children: Node[] };

/** compare one computed value with the browser's, with the tolerances of the spike's conformance.mjs */
function same(p: string, ours: any, theirs: any, c: Record<string, any>): boolean {
  // a UA system colour (html-elements-3: `html { color: CanvasText }`) is a light-dark template the runtimes resolve by
  // the used color-scheme: the fixture pages set none (normal = light)
  if (typeof ours === 'string' && ours.startsWith('light-dark(')) ours = ours.slice(11, ours.indexOf(','));
  const px = (s: string) => (s === 'normal' || s === 'none' || s === 'auto' ? s : parseFloat(s));
  if (/color/i.test(p)) {
    const h = typeof ours === 'string' && ours.startsWith('#') ? [0, 2, 4, 6].map((i) => (i < ours.length - 1 ? parseInt(ours.slice(1).slice(i, i + 2), 16) : 255)) : [0, 0, 0, 0];
    return (h[3] === 0 && theirs[3] === 0) || h.every((x, i) => Math.abs(x - theirs[i]) <= 3);
  }
  if (p === 'fontFamily') {
    const first = theirs.split(',')[0].trim().replace(/^"|"$/g, '');
    const generic: Record<string, string> = { 'ui-monospace': 'system-mono', '-apple-system': 'system', 'system-ui': 'system', monospace: 'monospace', Times: 'Times New Roman' };
    const mine = String(ours).split(',')[0]; // the first of the list (resolveFontFamily keeps the stack's families)
    return mine === first || mine === generic[first];
  }
  if (p === 'lineHeight') { const l = lineHeightPx(c); return l == null ? theirs === 'normal' : Math.abs(l - Number(px(theirs))) < 0.05; }
  if (p === 'letterSpacing') return ours === 'normal' ? theirs === 'normal' || px(theirs) === 0 : Math.abs(ours - Number(px(theirs))) < 0.01;
  if (p === 'borderTopLeftRadius') return (ours >= 1e6 ? 'inf' : ours) === (Number(px(theirs)) >= 1e6 ? 'inf' : px(theirs));
  if (p === 'filter') return (!ours?.length ? 'none' : ours.map(([f, a]: [string, number]) => `${f}(${a})`).join(' ')) === theirs;
  if (p === 'minHeight' && ours === 'auto') return theirs === 'auto' || theirs === '0px';
  if (typeof ours === 'number') return Math.abs(ours - Number(px(theirs))) < 0.01;
  return String(ours) === String(theirs);
}

test('converts the boilerplate CSS fast and without warnings', async () => {
  const first = convertStyles(input);
  assert.deepEqual(first.warnings, []);
  for (let i = 0; i < 20; i++) convertStyles(input); // V8 tiers the converter up: the guard is for warm conversions
  // In retired instructions (test/work.ts), the cheapest of ten: the wall clock (a median under 20 ms until
  // 2026-11-04) grew with the host's load. Node 22.9 retires 0.085 G (Node 24 the same, 2026-11-04): the budget
  // keeps the old guard's headroom (20 ms over a typical 8.5 ms, 2.35×).
  const runs = await cheapest(10, () => convertStyles(input));
  console.log(`convertStyles: first ${first.timings.total} ms, warm ${giga(runs.instructions)} (wall ${runs.all.map((r) => r.ms.toFixed(1)).join(', ')} ms)`);
  assert.ok(runs.instructions < 0.2e9, `warm conversion < 0.2 G instructions (cheapest ${giga(runs.instructions)})`);
});

test('table matches Chrome computed styles (2112 values)', () => {
  const { table } = convertStyles(input);
  let total = 0;
  const diffs: string[] = [];
  for (const f of fs.readdirSync(path.join(FIXTURES, 'conformance'))) {
    const { env, tree } = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'conformance', f), 'utf8')) as { env: any; tree: Node };
    // the runtime turns the `hidden` attribute and next/image's style="color:transparent" into inline props;
    // the fixtures only keep their effect
    const prep = (n: Node) => {
      if (n.expected.display === 'none') n.style = { display: 'none' };
      if (n.tag === 'img') n.style = { color: '#00000000' };
      n.children.forEach(prep);
    };
    prep(tree);
    computeTree(tree, table satisfies StyleTable, { ...env, canHover: false });
    const walk = (n: Node, at: string) => {
      for (const [p, theirs] of Object.entries(n.expected)) {
        total++;
        if (!same(p, n.computed![p], theirs, n.computed!)) diffs.push(`${env.name} ${at} ${p}: ours=${JSON.stringify(n.computed![p])} chrome=${JSON.stringify(theirs)}`);
      }
      n.children.forEach((c, i) => walk(c, `${at}>${c.tag}[${i}]`));
    };
    walk(tree, 'html');
  }
  console.log(`conformance: ${total - diffs.length}/${total} computed values match Chrome`);
  assert.equal(total, 2112);
  assert.deepEqual(diffs, []);
});

test('view transitions: ::view-transition-* as the overlay\'s tags with name / class classes, Chrome\'s UA rules, view-transition-name/-class', () => {
  const css = '::view-transition{pointer-events:none}::view-transition-group(site-header){z-index:100;animation:none}' +
    ':root::view-transition-old(.slide-down){animation:.15s ease-out both fade reverse}::view-transition-new(*){animation-duration:0s}' +
    '::view-transition-image-pair(a.b){isolation:isolate}html.dark::view-transition-old(x){opacity:0}.h{view-transition-name:site-header;view-transition-class:a b}' +
    '@keyframes fade{from{opacity:0}}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const author = (rows: StyleTable['tags'][string] = []) => rows.filter((e) => e[0] >= (table.ua ?? 0));
  assert.deepEqual(author(table.tags['nn-vt-root']).map((e) => e[2]), [{ pointerEvents: 'none' }]);
  assert.deepEqual(table.classes['-nn-vtn-site-header'].map((e) => [e[2].zIndex, e[2].animationName, e[3]]), [[100, ['none'], { t: 'nn-vt-group' }]]);
  assert.deepEqual(table.classes['-nn-vtc-slide-down'].map((e) => [e[2].animationName, e[3]]), [[['fade'], { t: 'nn-vt-old' }]]);
  assert.deepEqual(author(table.tags['nn-vt-new']).map((e) => e[2]), [{ animationDuration: [0] }]);
  // a name and a class: one entry indexed by one of them, matching the other
  assert.ok([...(table.classes['-nn-vtn-a'] ?? []), ...(table.classes['-nn-vtc-b'] ?? [])].some((e) => e[2].isolation === 'isolate'));
  assert.deepEqual(table.classes.h.map((e) => e[2]), [{ viewTransitionName: 'site-header', viewTransitionClass: 'a b' }]);
  // Chrome's UA rules (ua.ts UA_VT_CSS) and keyframes
  assert.deepEqual(table.tags['nn-vt-group'][0][2].animationDuration, [0.25]);
  for (const k of ['-ua-view-transition-group-anim', '-ua-view-transition-group-move', '-ua-view-transition-fade-in', '-ua-view-transition-fade-out', '-ua-mix-blend-mode-plus-lighter']) assert.ok(table.keyframes[k], k);
  // `html.dark::view-transition-old(x)` needs the root's class: not supported (warned, never applied)
  assert.equal(table.classes['-nn-vtn-x'], undefined);
  assert.ok(warnings.some((w) => /view-transition-old on an element other than the root/.test(w)), warnings.join('\n'));
});

test('newer text properties as Chrome 157 parses them: text-underline-position, text-autospace, font-variant-emoji, math-depth, font-size: math', () => {
  const css = '.a{text-underline-position:from-font;text-autospace:normal;font-variant-emoji:emoji;math-depth:add(-2);font-size:math}' +
    '.b{text-underline-position:left under;text-autospace:no-autospace;font-variant-emoji:unicode;math-depth:3}' +
    '.c{text-underline-position:right;math-depth:auto-add;font-variant-emoji:inherit}.d{text-underline-position:from-font left;text-autospace:unset}' +
    '.e{text-underline-position:under from-font;text-autospace:auto;font-variant-emoji:color;math-depth:1.5;text-fit:grow}' +
    '.f{font:12px serif}.g{text-decoration-thickness:from-font}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual(props('a'), { textUnderlinePosition: 'from-font', textAutospace: 'normal', fontVariantEmoji: 'emoji', mathDepth: 'add(-2)', fontSize: 'math' });
  assert.deepEqual(props('b'), { textUnderlinePosition: 'under', textAutospace: 'no-autospace', fontVariantEmoji: 'unicode', mathDepth: 3 });
  assert.deepEqual(props('c'), { textUnderlinePosition: 'auto', mathDepth: 'auto-add', fontVariantEmoji: 'inherit' });
  assert.deepEqual(props('d'), { textUnderlinePosition: 'from-font', textAutospace: 'inherit' });
  assert.deepEqual(props('e'), {}); // invalid in Chrome 157 (text-fit is not taken)
  assert.equal(props('f').fontVariantEmoji, 'normal'); // the font shorthand resets it
  assert.deepEqual(props('g'), { textDecorationThickness: 'from-font' });
  for (const t of ['text-underline-position: under from-font', 'text-autospace: auto', 'font-variant-emoji: color', 'math-depth: 1.5', 'text-fit: grow'])
    assert.ok(warnings.some((w) => w.includes(`unsupported property ${t}`)), t);
  for (const k of ['textUnderlinePosition', 'textAutospace', 'fontVariantEmoji', 'mathDepth']) assert.ok(table.inherited.includes(k), k);
});

test('zoom as Chrome 157 parses it: a number or percentage ≥ 0 (0 is 1), normal; not inherited (edge-logged-in)', () => {
  const css = '.a{zoom:0.3}.b{zoom:50%}.c{zoom:normal}.d{zoom:0}.e{zoom:-1}.f{zoom:reset}.g{zoom:inherit}.h{zoom:2.5}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...(table.classes[c] ?? []).map((e) => e[2]));
  assert.deepEqual([props('a'), props('b'), props('c'), props('d'), props('g'), props('h')],
    [{ zoom: 0.3 }, { zoom: 0.5 }, { zoom: 1 }, { zoom: 1 }, { zoom: 'inherit' }, { zoom: 2.5 }]);
  assert.deepEqual([props('e'), props('f')], [{}, {}]);
  for (const t of ['zoom: -1', 'zoom: reset']) assert.ok(warnings.some((w) => w.includes(`unsupported property ${t}`)), t);
  assert.ok(!warnings.some((w) => w.includes('unsupported property zoom: 0.3')));
  assert.ok(!table.inherited.includes('zoom'));
});

test('list hints: content-visibility, contain-intrinsic-size (width, height), line-clamp', () => {
  const css = '.a{content-visibility:auto;contain-intrinsic-size:auto 88px}.b{contain-intrinsic-size:300px 7.5rem}' +
    '.c{contain-intrinsic-height:auto 64px}.d{contain-intrinsic-size:none}.f{contain-intrinsic-width:40px}.g{contain-intrinsic-inline-size:auto 2rem}.e{overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual(props('a'), { contentVisibility: 'auto', containIntrinsicWidth: 88, containIntrinsicHeight: 88 });
  assert.deepEqual(props('b'), { containIntrinsicWidth: 300, containIntrinsicHeight: 120 });
  assert.deepEqual(props('c'), { containIntrinsicHeight: 64 });
  assert.deepEqual(props('d'), { containIntrinsicWidth: 'none', containIntrinsicHeight: 'none' });
  assert.deepEqual(props('e'), { overflow: 'hidden', display: '-webkit-box', boxOrient: 'vertical', numberOfLines: 2 });
  assert.deepEqual(props('f'), { containIntrinsicWidth: 40 });
  assert.deepEqual(props('g'), { containIntrinsicWidth: 32 });
  assert.deepEqual(warnings, []);
});

test('SVG filter properties: flood-color, flood-opacity (numbers, percentages), color-interpolation-filters (inherited)', () => {
  const css = '.a{flood-color:#16a34a;flood-opacity:50%}.b{flood-color:currentColor;flood-opacity:.25}.c{color-interpolation-filters:sRGB}' +
    '.d{color-interpolation-filters:linearRGB}.e{flood-color:var(--x)}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual(props('a'), { floodColor: '#16a34a', floodOpacity: 0.5 });
  assert.deepEqual(props('b'), { floodColor: 'currentColor', floodOpacity: 0.25 });
  assert.deepEqual(props('c'), { colorInterpolationFilters: 'sRGB' });
  assert.deepEqual(props('d'), { colorInterpolationFilters: 'linearRGB' });
  assert.deepEqual(props('e'), { floodColor: { $css: 'var(--x)' } });
  assert.ok(table.inherited.includes('colorInterpolationFilters') && !table.inherited.includes('floodColor'));
  assert.deepEqual(warnings, []);
});

test('scroll snap: snap-x reads the strictness var snap-mandatory sets (composed), align, scroll padding, scroll margin', () => {
  const css = '@property --tw-scroll-snap-strictness{syntax:"*";inherits:false;initial-value:proximity}' +
    '.snap-x{scroll-snap-type:x var(--tw-scroll-snap-strictness)}.snap-mandatory{--tw-scroll-snap-strictness:mandatory}' +
    '.snap-center{scroll-snap-align:center}.scroll-px-4{scroll-padding-inline:1rem}.snap-y{scroll-snap-type:y mandatory}.scroll-p-2{scroll-padding:8px}' +
    '.scroll-mt-20{scroll-margin-top:calc(var(--spacing) * 20)}.scroll-m-2{scroll-margin:8px}:root{--spacing:.25rem}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual(props('snap-x'), { scrollSnapType: { $css: 'x var(--tw-scroll-snap-strictness)' } });
  assert.deepEqual(props('snap-mandatory'), { '--tw-scroll-snap-strictness': 'mandatory' });
  assert.deepEqual(props('snap-center'), { scrollSnapAlign: 'center' });
  assert.deepEqual(props('scroll-px-4'), { scrollPaddingLeft: 16, scrollPaddingRight: 16 });
  assert.deepEqual(props('snap-y'), { scrollSnapType: { $css: 'y mandatory' } });
  assert.deepEqual(props('scroll-p-2'), { scrollPadding: 8 });
  assert.deepEqual(props('scroll-mt-20'), { scrollMarginTop: 80 }); // a fragment's target under a sticky header
  assert.deepEqual(props('scroll-m-2'), { scrollMargin: 8 });
  assert.equal(table.initial?.['--tw-scroll-snap-strictness'], 'proximity');
  assert.deepEqual(warnings, []);
});

test('SVG paint: fill and stroke colors, none and currentColor (Tailwind fill-*, stroke-*)', () => {
  const css = ':root{--color-rating:#f59e0b}.fill-rating{fill:var(--color-rating)}.fill-none{fill:none}.stroke-current{stroke:currentColor}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual(props('fill-rating'), { fill: '#f59e0b' });
  assert.deepEqual(props('fill-none'), { fill: 'none' });
  assert.deepEqual(props('stroke-current'), { stroke: 'currentColor' });
  assert.deepEqual(warnings, []);
});

test('root vars for touch devices apply natively, those for a fine pointer do not (a touch type scale)', () => {
  const css = ':root{--text-sm:.875rem;--gap:1px}@media (pointer:coarse){:root{--text-sm:1rem}}@media (hover:hover){:root{--gap:9px}}'
    + '.text-sm{font-size:var(--text-sm)}.gap{row-gap:var(--gap)}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.equal(parseFloat(String(props('text-sm').fontSize)), 16, JSON.stringify(props('text-sm')));
  assert.equal(parseFloat(String(props('gap').rowGap)), 1, JSON.stringify(props('gap')));
  assert.deepEqual(warnings, []);
});

// CSS Transitions 2 (starting-style-B): `@starting-style` rules are entries with the `starting` atom, in the cascade as
// written (the runtimes apply them only to an element's starting style); `transition-behavior` and the shorthand's
// `allow-discrete` (which lightningcss 1.32 leaves untyped) are `transitionBehavior`, matched to transition-property by index
test('@starting-style entries carry the `starting` atom; transition-behavior and allow-discrete in the shorthand', () => {
  const { table, warnings } = convertStyles([{ href: '/x.css', css: fs.readFileSync(path.join(FIXTURES, 'starting-style.css'), 'utf8') }]);
  const entries = (c: string) => table.classes[c].map((e) => [e[1], e[2]]);
  assert.deepEqual(entries('b')[1], ['starting', { opacity: 0, scale: { $css: '0.5 0.5' } }], 'top level: the rule inside the at-rule');
  assert.deepEqual(entries('n')[1], ['starting', { opacity: 0.2, translate: { $css: '96px 0px' } }], 'nested: the at-rule inside the rule');
  assert.ok(table.classes.b[1][0] > table.classes.b[0][0], 'same specificity: source order, so the later starting rule wins');
  // specificity as outside the at-rule: `.spec.spec` (starting 0.5) sorts after `.spec` (starting 0), written later
  const spec = table.classes.spec.map((e) => [e[0], e[1], e[2].opacity]);
  assert.deepEqual(spec.map((e) => e.slice(1)), [['starting', 0], ['', 1], ['starting', 0.5]]);
  assert.deepEqual(entries('m'), [['w>=600+starting', { opacity: 0.25 }]], 'inside @media: both conditions');
  const backdrop = table.classes.dl.map((e) => e[1]);
  assert.deepEqual(backdrop, ['backdrop', 'backdrop', 'backdrop+starting'], 'on a pseudo-element');
  const props = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual([props('c').transitionProperty, props('c').transitionBehavior, props('c').transitionDuration],
    [['opacity', 'display', 'overlay'], ['normal', 'allow-discrete', 'allow-discrete'], 0.2]);
  assert.deepEqual(props('d').transitionBehavior, 'allow-discrete', 'the longhand (Tailwind transition-discrete)');
  assert.deepEqual([props('e').transitionProperty, props('e').transitionBehavior], [['all'], 'allow-discrete']);
  assert.equal(props('f').transitionBehavior, 'normal', 'the shorthand resets it (written in sheets that use the property)');
  assert.deepEqual([props('g').transitionProperty, props('g').transitionBehavior, props('g').transitionDelay, props('g').transitionTimingFunction],
    [['display', 'opacity'], ['normal', 'allow-discrete'], [0.1, 0], ['ease', ['linear', 0, 0, 0.5, 0.2, 1, 1]]], 'with a linear() easing');
  assert.deepEqual(props('h').transitionBehavior, ['normal', 'allow-discrete']);
  assert.deepEqual(props('plain'), { opacity: 0.8 }, '`overlay` itself is the user agent\'s to set: dropped quietly');
  assert.deepEqual(warnings, []);
  // a sheet without transition-behavior: the shorthand's entry is as before (no `transitionBehavior` key)
  const plain = convertStyles([{ href: '/x.css', css: '.a{transition:opacity .2s}.z{transition:opacity .2s bogus-word}' }]);
  assert.ok(!('transitionBehavior' in plain.table.classes.a[0][2]));
});

// ua-dialog-compat: binaries built before starting-style (dec02ba2) set only `:modal` on a modal dialog, never
// `:in-top-layer`, and adopt newer tables (NN_ABI 1, SPEC §15.4): the UA's modal placement must reach them too
test('the UA modal dialog rule also matches on `:modal` alone (older runtimes), with the same declarations', () => {
  const { table } = convertStyles([{ href: '/x.css', css: '' }]);
  const on = (attr: string) => table.tags.dialog.filter((e) => JSON.stringify(e[3]?.a) === JSON.stringify([[attr]])).map((e) => e[2]);
  assert.equal(on(':in-top-layer').length, 1);
  assert.deepEqual(on(':modal'), on(':in-top-layer'), 'dialog:modal next to dialog:-internal-dialog-in-top-layer');
  assert.equal(on(':modal')[0].position, 'fixed');
});

test('transitions: the shorthand sets (and resets) the delay; per-property timings as lists matched by index', () => {
  const css = '.a{transition:opacity 200ms ease 100ms}.b{transition-delay:1s;transition:opacity .2s}' +
    '.c{transition:opacity 200ms,transform 500ms ease-in 50ms}.d{transition-property:height,width;transition-duration:.2s,.4s}' +
    '.e{transition:opacity .2s,transform .2s,opacity .2s}' +
    '.f{height:calc-size(auto, size);interpolate-size:allow-keywords}' +
    '.g{transition:opacity .2s linear,transform .2s ease,opacity .2s ease}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.equal(props('a').transitionDelay, 0.1);
  assert.equal(props('b').transitionDelay, 0, 'the shorthand resets an earlier transition-delay');
  assert.deepEqual([props('c').transitionProperty, props('c').transitionDuration, props('c').transitionTimingFunction, props('c').transitionDelay],
    [['opacity', 'transform'], [0.2, 0.5], ['ease', 'ease-in'], [0, 0.05]]);
  assert.deepEqual([props('d').transitionProperty, props('d').transitionDuration], [['height', 'width'], [0.2, 0.4]]);
  assert.deepEqual([props('e').transitionProperty, props('e').transitionDuration], [['opacity', 'transform'], 0.2], 'one timing: no repeats');
  assert.deepEqual([props('f').height, props('f').interpolateSize], ['auto', 'allow-keywords'], 'calc-size(auto, size) lays out as auto');
  // a list of easings starting with the keyword `linear` is a list (not one `linear()`): opacity's last entry is ease
  assert.deepEqual([props('g').transitionProperty, props('g').transitionTimingFunction],
    [['opacity', 'transform', 'opacity'], ['linear', 'ease', 'ease']]);
  assert.deepEqual(warnings, []);
});

test('nesting: &.modifier keeps the extra class as a condition, like the flat .btn.active', () => {
  const nested = convertStyles([{ href: '/x.css', css: '.btn { color: blue; &.active { color: red } &.a.b:hover { color: green } }' }]);
  assert.deepEqual(nested.table.classes.btn.map((e) => [e[1], e[2], e[3]]),
    [['', { color: '#0000ff' }, undefined], ['', { color: '#ff0000' }, { c: ['active'] }], ['hover', { color: '#008000' }, { c: ['a', 'b'] }]]);
  assert.deepEqual(nested.warnings, []);
});

test('tables: display types, border model and spacing, layout, vertical alignment, captions, tabular figures', () => {
  const css = '@property --tw-border-spacing-x{syntax:"<length>";inherits:false;initial-value:0}' +
    '.a{display:table-row-group}.b{display:inline-table}.c{border-collapse:separate;table-layout:fixed;caption-side:bottom}' +
    '.d{--tw-border-spacing-x:calc(.25rem*2);--tw-border-spacing-y:4px;border-spacing:var(--tw-border-spacing-x) var(--tw-border-spacing-y)}' +
    '.e{vertical-align:middle}.f{vertical-align:-2px}' +
    '.g{--tw-numeric-spacing:tabular-nums;font-variant-numeric:var(--tw-ordinal,) var(--tw-numeric-spacing,) var(--tw-numeric-fraction,)}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...table.classes[c].filter((e) => e.length === 3).map((e) => e[2]));
  assert.deepEqual(props('a'), { display: 'table-row-group' });
  assert.deepEqual(props('b'), { display: 'inline-table' });
  assert.deepEqual(props('c'), { borderCollapse: 'separate', tableLayout: 'fixed', captionSide: 'bottom' });
  assert.deepEqual([props('d').borderSpacingX, props('d').borderSpacingY], [8, 4]);
  assert.deepEqual(props('e'), { verticalAlign: 'middle' });
  assert.deepEqual(props('f'), { verticalAlign: -2 }); // inline text: a baseline shift
  assert.equal(props('g').fontVariantNumeric, 'tabular-nums');
  const tag = (t: string) => Object.assign({}, ...table.tags[t].map((e) => e[2]));
  assert.equal(tag('table').display, 'table');
  assert.equal(tag('tbody').verticalAlign, 'middle');
  assert.deepEqual([tag('td').display, tag('td').verticalAlign], ['table-cell', 'inherit']);
  // a row directly in a table (HTML §15.3.8 `table > tr`; React's <table><tr> without a <tbody>): middle, as in a tbody
  assert.ok(table.tags.tr.some((e) => e[2].verticalAlign === 'middle' && JSON.stringify(e[3]) === '{"r":[">",{"t":"table"}]}'), JSON.stringify(table.tags.tr));
  for (const p of ['borderCollapse', 'borderSpacingX', 'borderSpacingY', 'captionSide']) assert.ok(table.inherited.includes(p), p);
  assert.deepEqual(warnings, []);
});

test('env(safe-area-inset-*) inside calc(), max() and min() stays a string the runtime evaluates', () => {
  const css = '.a{bottom:calc(max(env(safe-area-inset-bottom),.75rem) + 4.25rem)}.b{padding-bottom:max(env(safe-area-inset-bottom),.75rem)}' +
    '.c{padding-top:calc(env(safe-area-inset-top) + 1.5rem)}.d{bottom:calc(env(safe-area-inset-bottom) + 16px)}' +
    '.e{padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}' +
    '.f{margin-top:calc(-1 * env(safe-area-inset-top))}.g{--x:env(safe-area-inset-bottom);bottom:var(--x)}' +
    '.h{width:calc(100% - env(safe-area-inset-left) - env(safe-area-inset-right))}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual(props('a'), { bottom: 'calc(68px + max(env(safe-area-inset-bottom), 12px))' });
  assert.deepEqual(props('b'), { paddingBottom: 'max(env(safe-area-inset-bottom), 12px)' });
  assert.deepEqual(props('c'), { paddingTop: 'calc(24px + env(safe-area-inset-top))' });
  assert.deepEqual(props('d'), { bottom: 'calc(16px + env(safe-area-inset-bottom))' });
  assert.deepEqual(props('e'), { paddingTop: 'env(safe-area-inset-top)', paddingRight: 'env(safe-area-inset-right)', paddingBottom: 'env(safe-area-inset-bottom)', paddingLeft: 'env(safe-area-inset-left)' });
  assert.deepEqual(props('f'), { marginTop: '-env(safe-area-inset-top)' });
  assert.deepEqual(props('g'), { '--x': 'env(safe-area-inset-bottom)', bottom: 'env(safe-area-inset-bottom)' });
  // a box length's percentage: the runtime keeps it apart and NNYoga resolves it against the containing block
  assert.deepEqual(props('h'), { width: 'calc(100% + -env(safe-area-inset-left) + -env(safe-area-inset-right))' });
  assert.deepEqual(warnings, []);
});

// wpt-values: font-relative units are the runtime's (from the element's font: NNFontUnits), in calc() too; a percentage
// with them or with px is resolved by the runtime only in a box length (NNProp.boxLengths), so elsewhere it warns
test('text-indent hanging (wpt-ext-text-2): textIndentLines with every text-indent, each-line warned', () => {
  const css = '.a{text-indent:2ch hanging}.b{text-indent:-10% hanging}.c{text-indent:1em}.d{text-indent:inherit}.e{text-indent:3px each-line hanging}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual(props('a'), { textIndent: '2ch', textIndentLines: 'hanging' });
  assert.deepEqual(props('b'), { textIndent: '-10%', textIndentLines: 'hanging' });
  assert.deepEqual(props('c'), { textIndent: '1em', textIndentLines: 'normal' }); // resets an inherited or earlier hanging
  assert.deepEqual(props('d'), { textIndent: 'inherit', textIndentLines: 'inherit' });
  assert.deepEqual(props('e'), { textIndent: 3, textIndentLines: 'hanging' });
  assert.deepEqual(warnings.map((w) => w.replace(/ @.*/, '')), ['[property] text-indent each-line not supported']);
  assert.ok(table.inherited.includes('textIndentLines'));
});

test('font-relative units and calc() the runtime finishes', () => {
  const css = '.a{max-width:65ch}.b{width:calc(100% - 4ch);margin-left:calc(10% + 1em)}.c{height:calc(16px + 1em)}.d{padding-top:2lh;text-indent:calc(2ex + 1px)}' +
    '.e{text-indent:calc(50% - 3px)}.f{width:calc(50% + max(2px, 1em))}.g{width:3rlh}.h{inset-inline-start:calc(50% + 1cap)}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual(props('a'), { maxWidth: '65ch' });
  assert.deepEqual(props('b'), { width: 'calc(100% + -4ch)', marginLeft: 'calc(10% + 1em)' });
  assert.deepEqual(props('c'), { height: 'calc(16px + 1em)' });
  assert.deepEqual(props('d'), { paddingTop: '2lh', textIndent: 'calc(1px + 2ex)', textIndentLines: 'normal' });
  assert.deepEqual(props('h'), { insetInlineStart: 'calc(50% + 1cap)' }); // a logical key, mapped by direction at run time
  assert.deepEqual(props('g'), { width: '3rlh' }); // the root font units: the root element's font (NNFontContext.rootUnits)
  // wpt-values-cascade-3: text-indent's %/px sum is the text layout's (NNTextLayout indentPercent): no warning
  assert.deepEqual(props('e'), { textIndent: 'calc(50% + -3px)', textIndentLines: 'normal' });
  assert.deepEqual(warnings, []);
});

// wpt-values-2: min()/max()/clamp() of a percentage in a box length (flex-basis too) is the runtime's: NNEnvLength keeps
// the expression, NNYoga compares it against the containing block (chatbot's `max-w-[min(80%,56ch)]`)
test('box lengths: min()/max()/clamp() of a percentage kept for the layout', () => {
  const css = '.a{max-width:min(80%,56ch)}.b{width:min(320px,calc(100% - 32px))}.c{width:clamp(200px,50%,600px)}' +
    '.d{flex:1 1 calc(50% - 8px)}.e{padding:max(1rem,10%)}.f{border-radius:min(10%,8px)}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual(props('a'), { maxWidth: 'calc(min(80%, 56ch))' });
  assert.deepEqual(props('b'), { width: 'calc(min(320px, calc(100% + -32px)))' });
  assert.deepEqual(props('c'), { width: 'calc(max(200px, calc(min(50%, 600px))))' });
  assert.deepEqual(props('d'), { flexGrow: 1, flexShrink: 1, flexBasis: 'calc(50% + -8px)' });
  assert.deepEqual(props('e'), { padding: 'calc(max(16px, 10%))' });
  // a corner radius keeps it too (wpt-paint-4: NNCorners resolves it against the border box)
  assert.deepEqual(props('f'), { borderRadius: 'calc(min(10%, 8px))' });
  assert.deepEqual(warnings.filter((w) => w.includes('min(10%')).length, 0);
});

// wpt-values-2: an untyped value with a unit CSS does not have is invalid at parse time (dropped: the earlier declaration
// applies, css-values angle-units-001); display-p3-linear (newer than lightningcss) is typed as the same display-p3 color
test('invalid units drop the declaration; display-p3-linear', () => {
  const css = '.t{background-image:linear-gradient(green,green);background-image:linear-gradient(90degree,red,red);background-image:linear-gradient(0.25turns,red,red)}' +
    '.p{background-color:color(display-p3-linear 0.2 0.5 0.1)}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual(props('t'), { backgroundImage: { $css: 'linear-gradient(to bottom, #008000, #008000)' } });
  assert.deepEqual(props('p'), { backgroundColor: '#66be49' });
  assert.deepEqual(warnings.map((w) => w.replace(/ @.*/, '')), ['[invalid] background-image: unknown unit degree (invalid in CSS too, dropped)',
    '[invalid] background-image: unknown unit turns (invalid in CSS too, dropped)']);
});

// wpt-values-2: a %/px calc() in a composed property's text is kept (NNCSSText adds the parts against the box), and in
// transform-origin (NNTransform.length); one the runtime cannot take still becomes 0 with a warning
test('calc() of % and px in composed values and transform-origin', () => {
  const css = '.a{translate:calc(50% + 2px)}.b{background-image:radial-gradient(circle at calc(50px + 50%) calc(100% - 30px),red,green)}' +
    '.c{transform-origin:calc(50px + 50%) calc(100% - 30px)}.d{translate:calc(10% + 1em)}.e{translate:calc(10vw + 1px)}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual(props('a'), { translate: { $css: 'calc(50% + 2px) 0px' } });
  assert.deepEqual(props('b'), { backgroundImage: { $css: 'radial-gradient(circle farthest-corner at calc(50% + 50px) calc(100% + -30px), #ff0000, #008000)' } });
  assert.deepEqual(props('c'), { transformOrigin: ['calc(50% + 50px)', 'calc(100% + -30px)'] });
  assert.deepEqual(props('d'), { translate: { $css: 'calc(10% + 1em) 0px' } });
  assert.deepEqual(warnings, ['[calc] calc() in a composed property: using 0']);
});

// wpt-values / wpt-flexgrid: the sizing keywords the runtimes lay out are kept: shrink-to-fit where the box would be
// stretched (NNDocument.placement), the intrinsic widths (NNIntrinsic.applySizingKeywords), a height's and a min-/max-
// height's min-/max-/fit-content (the content height; wpt-layout-flexgrid-8: NNYoga.intrinsicHeightLimit); stretch is
// kept too; fit-content(<length>) (invalid outside grid tracks in Chrome 156) stays dropped with a warning
test('sizing keywords: fit-content and min-/max-content widths kept, the rest warned', () => {
  const css = '.a{width:fit-content}.b{max-width:max-content}.c{height:fit-content;max-height:fit-content}.d{inline-size:fit-content}' +
    '.e{width:max-content}.f{min-width:min-content}.g{min-height:fit-content}.h{width:fit-content(100px)}.i{max-width:fit-content(50%)}' +
    '.j{min-width:fit-content}.k{height:max-content}.l{width:stretch}' +
    '.m{height:-webkit-fill-available}.n{min-height:100vh;min-height:-webkit-fill-available}.o{max-width:-moz-available}' +
    '.p{min-height:min-content;max-height:min-content}.q{min-block-size:max-content}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...(table.classes[c] ?? []).map((e) => e[2]));
  assert.deepEqual(props('a'), { width: 'fit-content' });
  assert.deepEqual(props('b'), { maxWidth: 'max-content' });
  assert.deepEqual(props('c'), { height: 'fit-content', maxHeight: 'fit-content' });
  assert.deepEqual(props('d'), { width: 'fit-content' });
  assert.deepEqual(props('e'), { width: 'max-content' });
  assert.deepEqual(props('f'), { minWidth: 'min-content' });
  assert.deepEqual(props('j'), { minWidth: 'fit-content' });
  assert.deepEqual(props('k'), { height: 'max-content' });
  assert.deepEqual(props('l'), { width: 'stretch' });
  assert.deepEqual(props('m'), { height: 'stretch' });
  assert.deepEqual(props('n'), { minHeight: 'stretch' }); // the fallback before it is dropped: the runtime takes stretch
  assert.deepEqual(props('o'), { maxWidth: 'stretch' });
  assert.deepEqual(props('g'), { minHeight: 'fit-content' });
  assert.deepEqual(props('p'), { minHeight: 'min-content', maxHeight: 'min-content' });
  assert.deepEqual(props('q'), { minHeight: 'max-content' });
  for (const c of ['h', 'i']) assert.deepEqual(props(c), {}, c);
  assert.deepEqual(warnings, ['[sizing] fit-content-function sizing not supported natively (dropped)']);
});

// wpt-flexgrid-4: values lightningcss 1.32 leaves untyped: a content-based flex basis (Flexbox §7.2) and the `grid` shorthand's
// rows / columns form with `subgrid` (Grid 2 §9; the implicit grid reset as by the shorthand)
test('flex-basis: content and grid: subgrid / <tracks>', () => {
  const css = '.a{flex:0 0 content}.b{flex-basis:content}.c{flex:content}.d{grid:subgrid/100px}.e{grid:auto / subgrid}.f{grid:100px auto/100px}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...(table.classes[c] ?? []).map((e) => e[2]));
  assert.deepEqual(props('a'), { flexGrow: 0, flexShrink: 0, flexBasis: 'content' });
  assert.deepEqual(props('b'), { flexBasis: 'content' });
  assert.deepEqual(props('c'), { flexGrow: 1, flexShrink: 1, flexBasis: 'content' });
  const reset = { gridTemplateAreas: [], gridAutoFlow: 'row', gridAutoRows: [], gridAutoColumns: [] };
  assert.deepEqual(props('d'), { ...reset, gridTemplateRows: 'subgrid', gridTemplateColumns: [100] });
  assert.deepEqual(props('e'), { ...reset, gridTemplateRows: ['auto'], gridTemplateColumns: 'subgrid' });
  assert.deepEqual(props('f'), { ...reset, gridTemplateRows: [100, 'auto'], gridTemplateColumns: [100] }); // typed by lightningcss, the same keys
  assert.deepEqual(warnings, []);
});

// wpt-values: CSS Color 4's predefined RGB spaces (§10.5–10.7) and the system colors (§6.2, the deprecated ones as their
// replacements), as Chrome 156 computes them in each scheme
test('a98-rgb, prophoto-rgb, rec2020 and system colors', () => {
  const css = '.a{color:color(a98-rgb 0.281363 0.498012 0.116746)}.b{color:color(prophoto-rgb 0.230479 0.395789 0.129968)}' +
    '.c{color:color(rec2020 0.235202 0.431704 0.085432)}.d{color:CanvasText;background-color:Canvas}.e{color:MenuText;border-color:ThreeDHighlight}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const by = (c: string, scheme: string) => Object.assign({}, ...table.classes[c].filter((e) => e[1] === '' || e[1] === scheme).map((e) => e[2]));
  for (const c of ['a', 'b', 'c']) assert.deepEqual(by(c, 'light'), { color: '#008000' }, c);
  // system colors resolve by the element's used color-scheme (wpt-cascade-3): both sides, light first
  assert.deepEqual(by('d', 'light'), { color: { $css: 'light-dark(#000000, #ffffff)' }, backgroundColor: { $css: 'light-dark(#ffffff, #121212)' } });
  assert.deepEqual(by('d', 'dark'), by('d', 'light'));
  assert.deepEqual(by('e', 'light').color, { $css: 'light-dark(#000000, #ffffff)' });
  assert.deepEqual(by('e', 'light').borderColor, { $css: 'light-dark(#000000, #ffffff)' });
  assert.deepEqual(warnings, []);
  // CSS Color 4 §9: Lab/LCH lightness above 100 (OKLab/OKLCH above 1) is clamped, a negative chroma is 0
  const clamp = convertStyles([{ href: '/y.css', css: '.a{color:lch(150% 50 20)}.b{color:lch(100% 50 20)}.c{color:oklch(1.5 0.1 200)}.d{color:oklch(1 0.1 200)}.e{color:lch(50% -10 20)}.f{color:lch(50% 0 20)}' }]).table;
  const color = (c: string) => JSON.stringify(clamp.classes[c][0][2]);
  assert.equal(color('a'), color('b'));
  assert.equal(color('c'), color('d'));
  assert.equal(color('e'), color('f'));
});

test('@supports: Tailwind supports-backdrop-filter (prefixed and standard folded into one test) applies; prefixed-only does not', () => {
  // Tailwind v4 emits this for shadcn's overlay scrim `supports-backdrop-filter:backdrop-blur-xs`
  const css = '@supports ((-webkit-backdrop-filter:var(--tw)) or (backdrop-filter:var(--tw))){.s{backdrop-filter:blur(4px)}}' +
    '@supports (-webkit-backdrop-filter:blur(1px)){.w{color:red}}@supports (backdrop-filter:blur(1px)){.b{color:red}}' +
    '@supports not (backdrop-filter:blur(1px)){.n{color:red}}';
  const { table } = convertStyles([{ href: '/x.css', css }]);
  assert.ok(table.classes.s, 'supports-backdrop-filter: block is kept');
  assert.ok(table.classes.b, 'standard property');
  // false blocks keep their classes known, with no entries (no "unknown class" in dev)
  assert.deepEqual(table.classes.w, [], 'a -webkit- only test is false natively');
  assert.deepEqual(table.classes.n, [], 'not (supported) is false');
});

test('font urls go through rewriteUrl, latin subset first', () => {
  const { table } = convertStyles(input, { rewriteUrl: (u) => u.replace('/_next/static/media/', 'fonts/') });
  const geist = table.fonts.Geist.faces[0];
  assert.deepEqual(geist.weight, [100, 900]);
  assert.match(geist.files[0].url, /^fonts\/caa3a2e1cccd8315-s\.p\.\w+\.woff2$/);
  assert.match(geist.files[0].range!, /^U\+0-FF,/);
  assert.deepEqual(table.fonts['Geist Fallback'].fallbackFor, ['Arial']);
});

// Phase 4: what Tailwind v4 variants and composed utilities convert to (styles.md §4).
const LAB_CSS = `
@layer theme{:root{--spacing:.25rem;--color-blue-500:#3080ff;--color-zinc-200:#e4e4e7;--animate-spin:spin 1s linear infinite}}
@layer utilities{
.grid{display:grid}.grid-cols-3{grid-template-columns:repeat(3,minmax(0,1fr))}.col-span-2{grid-column:span 2/span 2}
.grid-cols-\\[72px_1fr_auto\\]{grid-template-columns:72px 1fr auto}.auto-rows-\\[72px\\]{grid-auto-rows:72px}
.grid-cols-subgrid{grid-template-columns:subgrid}
:where(.space-y-2>:not(:last-child)){--tw-space-y-reverse:0;margin-block-start:calc(calc(var(--spacing)*2)*var(--tw-space-y-reverse));margin-block-end:calc(calc(var(--spacing)*2)*calc(1 - var(--tw-space-y-reverse)))}
:is(.\\*\\:rounded-full>*){border-radius:3.40282e38px}
.ring-2{--tw-ring-shadow:var(--tw-ring-inset,) 0 0 0 calc(2px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow),var(--tw-inset-ring-shadow),var(--tw-ring-offset-shadow),var(--tw-ring-shadow),var(--tw-shadow)}
.ring-blue-500{--tw-ring-color:var(--color-blue-500)}
.rotate-45{rotate:45deg}
.animate-spin{animation:var(--animate-spin)}
.odd\\:bg-zinc-200:nth-child(odd){background-color:var(--color-zinc-200)}
.data-\\[state\\=open\\]\\:bg-zinc-200[data-state=open]{background-color:var(--color-zinc-200)}
.has-\\[img\\]\\:p-2:has(:is(img)){padding:.5rem}
.has-\\[\\>svg\\]\\:px-3:has(>svg){padding-inline:.75rem}
.dark\\:bg-zinc-200:where(.dark, .dark *){background-color:var(--color-zinc-200)}
.has-\\[\\>svg\\]\\:has-data-\\[slot\\=alert-action\\]\\:grid-cols-3:has(>svg):has([data-slot=alert-action]){grid-template-columns:repeat(3,minmax(0,1fr))}
.group-has-\\[\\>svg\\]\\/alert\\:col-start-2:is(:where(.group\\/alert):has(>svg) *){grid-column-start:2}
:is(.has-data-\\[slot\\=alert-title\\]\\:\\*\\:\\[svg\\]\\:row-span-2:has([data-slot=alert-title])>*):is(svg){grid-row:span 2/span 2}
@media (hover:hover){.group-hover\\:text-blue-500:is(:where(.group):hover *){color:var(--color-blue-500)}}
.peer-checked\\:hidden:is(:where(.peer):checked~*){display:none}
}
@property --tw-ring-offset-width{syntax:"<length>";inherits:false;initial-value:0}
@property --tw-ring-shadow{syntax:"*";inherits:false;initial-value:0 0 #0000}
@property --tw-shadow{syntax:"*";inherits:false;initial-value:0 0 #0000}
@property --tw-inset-shadow{syntax:"*";inherits:false;initial-value:0 0 #0000}
@property --tw-inset-ring-shadow{syntax:"*";inherits:false;initial-value:0 0 #0000}
@property --tw-ring-offset-shadow{syntax:"*";inherits:false;initial-value:0 0 #0000}
@property --tw-ring-color{syntax:"*";inherits:false}
@property --tw-ring-inset{syntax:"*";inherits:false}
@property --tw-space-y-reverse{syntax:"*";inherits:false;initial-value:0}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes bounce{0%,to{animation-timing-function:cubic-bezier(.8,0,1,1);transform:translateY(-25%)}50%{animation-timing-function:cubic-bezier(0,0,.2,1);transform:none}}
`;

test('grid, structural selectors and attribute/relation variants', () => {
  const { table, warnings } = convertStyles([{ href: '/lab.css', css: LAB_CSS }]);
  assert.deepEqual(warnings, []);
  const props = (k: string, bucket: 'classes' | 'children' = 'classes') => table[bucket][k].map((e) => e[2]);
  assert.deepEqual(props('grid'), [{ display: 'grid' }]);
  assert.deepEqual(props('grid-cols-3')[0].gridTemplateColumns, Array(3).fill({ min: 0, max: '1fr' }));
  assert.deepEqual(props('grid-cols-[72px_1fr_auto]')[0].gridTemplateColumns, [72, '1fr', 'auto']);
  assert.deepEqual(props('grid-cols-subgrid'), [{ gridTemplateColumns: 'subgrid' }], 'the parent grid\'s columns (NNGridLayout)');
  assert.deepEqual(props('col-span-2'), [{ gridColumnStart: { span: 2 }, gridColumnEnd: { span: 2 } }]);
  assert.deepEqual(props('auto-rows-[72px]'), [{ gridAutoRows: [72] }]);
  // `.space-y-2 > :not(:last-child)` is filed under the parent's class, for its children
  assert.deepEqual(table.children['space-y-2'].map((e) => [e[2], e[3]]), [[{ marginTop: 0, marginBottom: 8 }, { p: ['!last'] }]]);
  assert.deepEqual(table.classes['space-y-2'], []);
  assert.deepEqual(props('*:rounded-full', 'children'), [{ borderRadius: 1e9 }]);
  const entry = (k: string) => table.classes[k][0];
  assert.deepEqual(entry('odd:bg-zinc-200').slice(1), ['', { backgroundColor: '#e4e4e7' }, { p: ['nth:2:1'] }]);
  assert.deepEqual(entry('data-[state=open]:bg-zinc-200')[3], { a: [['data-state', '=', 'open']] });
  assert.deepEqual(entry('has-[img]:p-2')[3], { h: [' ', { t: 'img', q: 'img' }] });
  assert.deepEqual(entry('has-[>svg]:px-3')[3], { h: ['>', { t: 'svg', q: 'svg' }] }, 'shadcn\'s has-[>svg]: (lightningcss reads `:has(:scope > svg)`)');
  // shadcn's Alert: several :has() on one element, :has() on the related element (group-has-*, *: under has-*)
  assert.deepEqual(entry('has-[>svg]:has-data-[slot=alert-action]:grid-cols-3')[3], { h: [['>', { t: 'svg', q: 'svg' }], [' ', { a: [['data-slot', '=', 'alert-action']], q: '[data-slot="alert-action"]' }]] });
  assert.deepEqual(entry('group-has-[>svg]/alert:col-start-2')[3], { r: [' ', { c: ['group/alert'], h: ['>', { t: 'svg', q: 'svg' }] }] });
  assert.deepEqual(table.tags.svg.find((e) => e[3]?.r)?.[3],
    { r: ['>', { c: ['has-data-[slot=alert-title]:*:[svg]:row-span-2'], h: [' ', { a: [['data-slot', '=', 'alert-title']], q: '[data-slot="alert-title"]' }] }] });
  assert.ok('group/alert' in table.classes, 'the group class is known');
  // a selector list in :where() is one entry per alternative: the class-based `dark:` variant (`.dark` on <html>)
  assert.deepEqual(table.classes['dark:bg-zinc-200'].map((e) => e[3]), [{ c: ['dark'] }, { r: [' ', { c: ['dark'] }] }]);
  // the (hover:hover) gate folds into the ancestor's :hover (a press is a hover on touch screens)
  assert.deepEqual(entry('group-hover:text-blue-500').slice(1), ['', { color: '#3080ff' }, { r: [' ', { c: ['group'], s: ['hover'] }] }]);
  assert.deepEqual(entry('peer-checked:hidden')[3], { r: ['~', { c: ['peer'], s: ['checked'], q: '.peer:checked' }] });
});

test('form states (Selectors 4 §14): condition atoms, negations, relations, vendor forms', () => {
  // form-state-selectors: radix-themes' TextField, park-ui's Field, @tailwindcss/forms, Tailwind's variants. MAIN: every
  // one of these was skipped (the entry never applied), `:enabled` became an atom the runtimes never matched.
  const { table } = convertStyles([{ href: '/forms.css', css: `
    .rt-in:where(:disabled,:read-only){color:red}
    .rt-in:where(:-moz-read-only){color:blue}
    .rt-root:where(:has(.rt-in:where(:autofill,[data-filled]):not(:disabled,:read-only))){color:green}
    .rw:read-write{color:red} .nrw:not(:read-write){color:red}
    .ps:placeholder-shown{color:red}
    .pk:is(:user-invalid,[data-invalid]){color:red}
    [type=checkbox].ind:indeterminate{color:red}
    .v:valid{color:red} .uv:user-valid{color:red}
    form:invalid .note{color:red}
    .d:default{color:red} .rq:required{color:red}` }]);
  const atoms = (k: string) => table.classes[k].map((e) => e[1]);
  assert.deepEqual(atoms('rt-in'), ['disabled', 'read-only'], ':where() alternatives; Firefox\'s :-moz-read-only dropped, as Chrome does');
  assert.deepEqual(table.classes['rt-root'].map((e) => e[3]), [{ h: [' ', { c: ['rt-in'], s: ['!disabled', '!read-only'], a: [['data-filled']], q: '.rt-in:not(:disabled):not(:read-only)[data-filled]' }] }],
    ':autofill never matches natively (dropped); :not(:disabled, :read-only) is both negated states');
  assert.deepEqual([atoms('rw'), atoms('nrw')], [['!read-only'], ['read-only']], ':read-write is the negated read-only');
  assert.deepEqual([atoms('ps'), atoms('pk'), atoms('v'), atoms('uv')], [['placeholder-shown'], ['user-invalid', ''], ['valid'], ['user-valid']]);
  assert.deepEqual(table.classes.ind.map((e) => [e[1], e[3]]), [['indeterminate', { a: [['type', '=', 'checkbox']] }]]);
  assert.deepEqual(table.classes.note.map((e) => e[3]), [{ r: [' ', { t: 'form', s: ['invalid'] }] }], 'a form\'s :invalid on a relation');
  assert.deepEqual(atoms('d'), ['default'], ':default is a form state (tw-states-and-atoms)');
  // :required: a form field with the attribute, one entry per element (tailwind-utility-coverage)
  assert.deepEqual(table.classes.rq.map((e) => e[3]), ['input', 'select', 'textarea'].map((t) => ({ a: [['required']], t })));
});

test('composed values: templates over element-local vars, initial values, keyframes, animations', () => {
  const { table } = convertStyles([{ href: '/lab.css', css: LAB_CSS }]);
  const [ring] = table.classes['ring-2'];
  assert.equal(ring[2]['--tw-ring-shadow'], 'var(--tw-ring-inset,) 0 0 0 calc(2px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor)');
  assert.deepEqual(ring[2].boxShadow, { $css: 'var(--tw-inset-shadow),var(--tw-inset-ring-shadow),var(--tw-ring-offset-shadow),var(--tw-ring-shadow),var(--tw-shadow)' });
  assert.deepEqual(table.classes['ring-blue-500'][0][2], { '--tw-ring-color': '#3080ff' }); // theme var resolved, color normalized
  assert.equal(table.initial['--tw-ring-offset-width'], '0px');
  assert.equal(table.initial['--tw-shadow'], '0 0 #00000000');
  assert.equal(table.initial['--tw-ring-color'], undefined); // no initial value: the var() fallback applies
  assert.deepEqual(table.classes['rotate-45'][0][2], { rotate: { $css: '45deg' } });
  assert.deepEqual(table.classes['animate-spin'][0][2], {
    animationName: ['spin'], animationDuration: [1], animationTimingFunction: ['linear'], animationDelay: [0],
    animationIterationCount: ['infinite'], animationDirection: ['normal'], animationFillMode: ['none'], animationPlayState: ['running'],
  });
  assert.deepEqual(table.keyframes.spin, [[1, { transform: { $css: 'rotate(360deg)' } }]]);
  assert.deepEqual(table.keyframes.bounce.map((k) => [k[0], k[1].animationTimingFunction]), [
    [0, [[0.8, 0, 1, 1]]], [0.5, [[0, 0, 0.2, 1]]], [1, [[0.8, 0, 1, 1]]],
  ]);
});

test('animation-play-state and linear() easings (CSS Easing 2: canonical points, the shorthands typed again)', () => {
  const css = `.a{transition:opacity 150ms linear(0, 0.25 25%, 1),transform 300ms ease-out}.b{transition-timing-function:linear(0,.5 30% 40%,1)}
.c{animation:x 1s linear(0,1.2 80%,1) 2,y 2s ease paused}.d{animation-play-state:paused,running}.e{transition-timing-function:linear(0,oops)}
.f{transition-timing-function:linear(0,.2,.4 80%,.6,1 50%)}`;
  const { table, warnings } = convertStyles([{ href: '/t.css', css }]);
  // each transition its own easing (lists matched to transition-property by index)
  assert.deepEqual(table.classes.a[0][2].transitionTimingFunction, [['linear', 0, 0, 0.25, 0.25, 1, 1], 'ease-out']);
  assert.deepEqual(table.classes.a[0][2].transitionProperty, ['opacity', 'transform']);
  assert.deepEqual(table.classes.b[0][2].transitionTimingFunction, ['linear', 0, 0, 0.5, 0.3, 0.5, 0.4, 1, 1]);
  assert.deepEqual(table.classes.c[0][2].animationTimingFunction, [['linear', 0, 0, 1.2, 0.8, 1, 1], 'ease']);
  assert.deepEqual(table.classes.c[0][2].animationPlayState, ['running', 'paused']);
  assert.deepEqual(table.classes.d[0][2], { animationPlayState: ['paused', 'running'] });
  assert.deepEqual(table.classes.e, []);
  assert.ok(warnings.some((w) => /could not type transition-timing-function: linear\(0, ?oops\)/.test(w)));
  // a run without inputs is spaced evenly; an input below an earlier one takes that one; the last is at least 100%
  assert.deepEqual(linearEasing('0, .2, .4 80%, .6, 1 50%'), ['linear', 0, 0, 0.2, 0.4, 0.4, 0.8, 0.6, 0.8, 1, 0.8]);
  assert.deepEqual(linearEasing('0, 1'), ['linear', 0, 0, 1, 1]);
  assert.equal(linearEasing('0'), null);
});

test('--native-* custom properties: every rule target, per color scheme; prefers-reduced-transparency', () => {
  const css = ':root{--m:glass;--native-presentation:sheet}@media (prefers-color-scheme:dark){:root{--m:blur}}' +
    '.a{--native-material:var(--m);background:#fff}.b{--native-material:none}' +
    '@media (prefers-reduced-transparency:reduce){.rt{background-color:#fff}}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  assert.deepEqual(warnings, []);
  assert.deepEqual(table.tags[':root'].map((e) => e[2]), [{ '--native-presentation': 'sheet' }]);
  assert.deepEqual(table.classes.a.map(([, cond, props]) => [cond, props]),
    [['', { backgroundColor: '#ffffff', backgroundImage: 'none', backgroundOrigin: ['padding-box'], backgroundClip: ['border-box'] }], ['light', { '--native-material': 'glass' }], ['dark', { '--native-material': 'blur' }]]);
  assert.equal(table.vars.light['--native-material'], undefined, 'a class setting a --native-* property is not a global var');
  assert.deepEqual(table.classes.rt.map((e) => e[1]), ['reduce-transparency']);
});

test('legacy menu utility accepts @apply without setting a presentation', async () => {
  const { compile } = await import('tailwindcss');
  const utilities = fs.readFileSync(new URL('../../../tailwind.css', import.meta.url), 'utf8');
  const compiler = await compile(`${utilities}\n.choices { @apply native-menu; color: red; }`);
  const css = compiler.build([]);
  assert.match(css, /color: red/);
  assert.doesNotMatch(css, /--native-presentation/);
});

test('@next-native/core/tailwind.css: each utility sets its --native-* property, variants apply', async () => {
  const { compile } = await import('tailwindcss');
  const twDir = path.dirname(fileURLToPath(import.meta.resolve('tailwindcss/package.json')));
  const utilities = fs.readFileSync(fileURLToPath(new URL('../../../tailwind.css', import.meta.url)), 'utf8');
  const compiler = await compile(`@import "tailwindcss/theme.css";\n@tailwind utilities;\n${utilities}`, {
    base: twDir,
    loadStylesheet: async () => ({ path: 'theme.css', base: twDir, content: fs.readFileSync(path.join(twDir, 'theme.css'), 'utf8') }),
  });
  assert.doesNotMatch(compiler.build(['native-menu']), /--native-presentation:\s*menu/);
  const expected: Record<string, string> = {
    'native-system': 'presentation:system', 'native-sheet': 'presentation:sheet', 'native-popover': 'presentation:popover', 'native-modal': 'presentation:modal',
    'native-menu': 'legacy-menu:initial', 'native-callout': 'presentation:callout', 'native-inline': 'presentation:inline',
    'native-glass': 'material:glass', 'native-glass-clear': 'material:glass-clear', 'native-blur': 'material:blur',
    'native-material-none': 'material:none', 'native-tabbar': 'tabbar:system', 'native-tabbar-sidebar': 'tabbar:sidebar',
    'native-tabbar-minimize': 'tabbar-minimize:on-scroll-down', 'native-tabbar-minimize-up': 'tabbar-minimize:on-scroll-up',
    'native-tabbar-minimize-auto': 'tabbar-minimize:automatic', 'native-tabbar-minimize-none': 'tabbar-minimize:never',
    'native-tabbar-transition-none': 'tabbar-transition:none', 'native-tabbar-transition-fade': 'tabbar-transition:fade',
    'native-tabbar-transition-slide': 'tabbar-transition:slide',
    'native-segment-transition-slide': 'segment-transition:slide', 'native-segment-transition-fade': 'segment-transition:fade',
    'native-segment-transition-none': 'segment-transition:none',
    'native-edge-soft': 'scroll-edge:soft', 'native-edge-hard': 'scroll-edge:hard', 'native-edge-none': 'scroll-edge:none',
    'native-look-platform': 'look:platform', 'native-look-web': 'look:web',
    'native-picker-compact': 'picker-style:compact', 'native-picker-inline': 'picker-style:inline', 'native-picker-wheels': 'picker-style:wheels',
    'native-haptic': 'haptic:light', ...Object.fromEntries(['medium', 'heavy', 'soft', 'rigid', 'selection', 'success', 'warning', 'error', 'none']
      .map((k) => [`native-haptic-${k}`, `haptic:${k}`])),
    'native-refresh': 'refresh:auto',
    'native-ripple': 'ripple:auto', 'native-ripple-none': 'ripple:none',
    'native-virtual-list': 'virtual-list:on', 'native-virtual-list-off': 'virtual-list:off',
  };
  assert.deepEqual([...utilities.matchAll(/@utility ([\w-]+)/g)].map((m) => m[1]).sort(), Object.keys(expected).sort());
  const variants = ['phone:block', 'ios:tablet:hidden', 'android:foldable:dark:flex', 'not-desktop:hidden', 'ios:hidden', 'android:flex', 'native:hidden', 'ios:dark:bg-black', 'md:native:p-4', 'native:hover:underline',
    'ios:group-hover:block', 'native:native-edge-soft', 'ios:native-tabbar-transition-slide', 'motion-reduce:native-segment-transition-none', 'not-ios:hidden', 'not-android:flex', 'not-native:hidden', 'md:not-ios:dark:p-4',
    'ios:@md:flex', 'glass:bg-white/40', 'dark:glass:text-black', 'not-glass:bg-black', 'glass:group-hover:block'];
  const css = compiler.build([...Object.keys(expected), 'md:native-popover', 'dark:native-blur', 'data-[open]:native-sheet', ...variants]);
  const { table, warnings } = convertStyles([{ href: '/tw.css', css }]);
  assert.deepEqual(warnings, []);
  for (const [name, decl] of Object.entries(expected)) {
    const [prop, value] = decl.split(':');
    assert.deepEqual(table.classes[name].map((e) => e.slice(1)), [['', { [`--native-${prop}`]: value }]], name);
  }
  assert.deepEqual(table.classes['md:native-popover'][0].slice(1), ['w>=768', { '--native-presentation': 'popover' }]);
  assert.deepEqual(table.classes['dark:native-blur'][0].slice(1), ['dark', { '--native-material': 'blur' }]);
  assert.deepEqual(table.classes['data-[open]:native-sheet'][0].slice(1), ['', { '--native-presentation': 'sheet' }, { a: [['data-open']] }]);
  // platform variants (SPEC §10.0 item 3): global atoms that combine with any other variant, never relations
  const entry = (c: string) => table.classes[c].map((e) => e.slice(1));
  assert.deepEqual(entry('phone:block'), [['device-phone', { display: 'block' }]]);
  assert.deepEqual(entry('ios:tablet:hidden'), [['device-tablet+ios', { display: 'none' }]]);
  assert.deepEqual(entry('android:foldable:dark:flex'), [['dark+android+device-foldable', { display: 'flex' }]]);
  assert.deepEqual(entry('not-desktop:hidden'), [['no-device-desktop', { display: 'none' }]]);
  assert.deepEqual(entry('ios:hidden'), [['ios', { display: 'none' }]]);
  assert.deepEqual(entry('android:flex'), [['android', { display: 'flex' }]]);
  assert.deepEqual(entry('native:hidden'), [['native', { display: 'none' }]]);
  assert.deepEqual(entry('ios:dark:bg-black'), [['dark+ios', { backgroundColor: '#000000' }]]);
  assert.deepEqual(entry('md:native:p-4'), [['w>=768+native', { padding: 16 }]]);
  assert.deepEqual(entry('native:hover:underline')[0][0], 'hover+native');
  assert.deepEqual(entry('ios:group-hover:block'), [['ios', { display: 'block' }, { r: [' ', { c: ['group'], s: ['hover'] }] }]]);
  assert.deepEqual(entry('native:native-edge-soft'), [['native', { '--native-scroll-edge': 'soft' }]]);
  assert.deepEqual(entry('ios:native-tabbar-transition-slide'), [['ios', { '--native-tabbar-transition': 'slide' }]]);
  assert.deepEqual(entry('motion-reduce:native-segment-transition-none'), [['reduce-motion', { '--native-segment-transition': 'none' }]]);
  // not-*: an app is either platform (not-ios = android, not-android = ios); not-native never applies natively
  assert.deepEqual(entry('not-ios:hidden'), [['android', { display: 'none' }]]);
  assert.deepEqual(entry('not-android:flex'), [['ios', { display: 'flex' }]]);
  assert.deepEqual(table.classes['not-native:hidden'], [], 'not-native: is the web\'s: a known class without entries, no warning');
  assert.deepEqual(entry('md:not-ios:dark:p-4'), [['dark+w>=768+android', { padding: 16 }]]);
  // with a container query: the platform atom, then the container's (atom order: conditions.ts atomRank)
  assert.deepEqual(entry('ios:@md:flex'), [['ios+@w>=448', { display: 'flex' }]]);
  // glass: (Liquid Glass drawn: iOS 26+) is a global atom too; not-glass: its negation
  assert.deepEqual(entry('glass:bg-white/40'), [['glass', { backgroundColor: '#ffffff66' }]]);
  assert.deepEqual(entry('dark:glass:text-black'), [['dark+glass', { color: '#000000' }]]);
  assert.deepEqual(entry('not-glass:bg-black'), [['no-glass', { backgroundColor: '#000000' }]]);
  assert.deepEqual(entry('glass:group-hover:block'), [['glass', { display: 'block' }, { r: [' ', { c: ['group'], s: ['hover'] }] }]]);
});

test('platform attribute selectors as written by hand: the variants\' forms are atoms, others stay relations', () => {
  const css = '.a:where([data-nn-platform=ios] *){color:red}.b:where([data-nn-platform]){color:red}' +
    '[data-nn-platform=android] .c{color:red}.d:where([data-nn-platform=ios],[data-nn-platform=android] *){color:red}';
  const { table } = convertStyles([{ href: '/x.css', css }]);
  assert.equal(table.classes.a[0][1], 'ios');
  assert.equal(table.classes.b[0][1], 'native');
  assert.deepEqual(table.classes.c[0].slice(1), ['', { color: '#ff0000' }, { r: [' ', { a: [['data-nn-platform', '=', 'android']] }] }]);
  assert.ok(!table.classes.d?.length, 'two platforms in one :where() list: skipped');
  const glass = convertStyles([{ href: '/y.css', css: '.e:where([data-nn-glass] *){color:red}.f:where([data-nn-glass=x]){color:red}' }]).table;
  assert.equal(glass.classes.e[0][1], 'glass');
  assert.ok(!glass.classes.f?.length || glass.classes.f[0][1] !== 'glass', 'a value test is not the variant');
});

test('env(keyboard-inset-height) stays a string the runtime evaluates, inside calc() and max() too', () => {
  const css = '.a{bottom:env(keyboard-inset-height)}.b{bottom:calc(env(keyboard-inset-height, 0px) + 1rem)}' +
    '.c{padding-bottom:max(env(keyboard-inset-height),env(safe-area-inset-bottom))}.d{--kb:env(keyboard-inset-height);height:var(--kb)}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual(props('a'), { bottom: 'env(keyboard-inset-height)' });
  assert.deepEqual(props('b'), { bottom: 'calc(16px + env(keyboard-inset-height))' });
  assert.deepEqual(props('c'), { paddingBottom: 'max(env(keyboard-inset-height), env(safe-area-inset-bottom))' });
  assert.deepEqual(props('d'), { '--kb': 'env(keyboard-inset-height)', height: 'env(keyboard-inset-height)' });
  assert.deepEqual(warnings, []);
});

// Phase 7: shadcn's overlay animations. tw-animate-css keyframes read element-local
// vars other classes set, `animate-in` reads `--tw-duration`/`--tw-ease`, Base UI's parts read vars its inline styles
// (or native positioning) set: those declarations become runtime templates; the vars they read are emitted.
test('overlay animations: runtime templates for keyframes, animation shorthands and element vars', () => {
  const css = fs.readFileSync(path.join(FIXTURES, 'overlay-animations.css'), 'utf8');
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  assert.deepEqual(warnings, []);
  const props = (k: string) => table.classes[k].map((e) => e[2]);
  // minified `var(…)var(…)` is a token sequence: the shorthand is kept whole for the runtime, never `0.15sease`
  assert.deepEqual(props('data-open:animate-in')[1], { animation: { $css: 'enter var(--tw-animation-duration,var(--tw-duration,0.15s))var(--tw-ease,ease)var(--tw-animation-delay,0s)var(--tw-animation-iteration-count,1)var(--tw-animation-direction,normal)var(--tw-animation-fill-mode,none)' } });
  assert.deepEqual(table.classes['data-open:animate-in'][1][3], { a: [['data-open'], ['!data-open', '=', 'false']] });
  // the vars keyframes and animations read are emitted where classes set them
  assert.deepEqual(props('data-open:fade-in-0')[1], { '--tw-enter-opacity': '0' });
  assert.deepEqual(props('duration-100'), [{ '--tw-duration': '0.1s', transitionDuration: 0.1 }]);
  assert.deepEqual(props('ease-in-out'), [{ '--tw-ease': 'cubic-bezier(0.4,0,0.2,1)', transitionTimingFunction: [0.4, 0, 0.2, 1] }]);
  assert.deepEqual(props('data-[side=bottom]:slide-in-from-top-2'), [{ '--tw-enter-translate-y': 'calc(2*4px*-1)' }]);
  assert.deepEqual(table.keyframes.enter, [[0, {
    opacity: { $css: 'var(--tw-enter-opacity,1)' },
    transform: { $css: 'translate3d(var(--tw-enter-translate-x,0),var(--tw-enter-translate-y,0),0)scale3d(var(--tw-enter-scale,1),var(--tw-enter-scale,1),var(--tw-enter-scale,1))' },
  }]]);
  assert.equal(table.initial['--tw-enter-opacity'], '1');
  assert.ok(table.local!.includes('--tw-enter-opacity') && table.local!.includes('--tw-duration') && !table.local!.includes('--closed-transform'));
  // without vars the shorthand is typed as before
  assert.deepEqual(props('animate-none')[0].animationName, ['none']);
  assert.deepEqual(table.classes['motion-reduce:animate-none'][0][1], 'reduce-motion');
  // vars nothing at build time defines: kept for the element (Base UI's inline styles, native positioning)
  assert.deepEqual(props('origin-(--transform-origin)'), [{ transformOrigin: { $css: 'var(--transform-origin)' } }]);
  assert.deepEqual(props('max-h-(--available-height)'), [{ maxHeight: { $css: 'var(--available-height)' } }]);
  assert.deepEqual(props('p-(--gap)_auto'), [{ padding: { $css: 'var(--gap) 0' } }]);
  assert.deepEqual(props('data-ending-style:duration-[calc(var(--drawer-swipe-strength)*400ms)]'),
    [{ '--tw-duration': 'calc(var(--drawer-swipe-strength)*0.4s)', transitionDuration: { $css: 'calc(var(--drawer-swipe-strength)*0.4s)' } }]);
  assert.deepEqual(props('opacity-[max(var(--drawer-overlay-min-opacity,0),calc(1-var(--drawer-swipe-progress)))]'),
    [{ opacity: { $css: 'max(var(--drawer-overlay-min-opacity,0),calc(1 - var(--drawer-swipe-progress)))' } }]);
  // a library's var with a fallback is looked up on the element too (Base UI sets some inline); env() stays for the runtime
  assert.deepEqual(props('m-(--drawer-inset,0px)'), [{ margin: { $css: 'var(--drawer-inset,0px)' } }]);
  assert.deepEqual(props('pb-[max(env(safe-area-inset-bottom),var(--drawer-snap-point-offset,0px))]'),
    [{ paddingBottom: { $css: 'max(env(safe-area-inset-bottom),var(--drawer-snap-point-offset,0px))' } }]);
  // class vars: conditional ones, ones reading element vars, and ones several classes set differently stay per element
  assert.deepEqual(props('h-(--drawer-content-height)'), [{ height: { $css: 'var(--drawer-content-height)' } }]);
  assert.deepEqual(props('[--drawer-content-height:var(--drawer-height,auto)]'), [{ '--drawer-content-height': 'var(--drawer-height,auto)' }]);
  assert.deepEqual(props('transform-[scale(var(--stack-scale))]'), [{ transform: { $css: 'scale(var(--stack-scale))' } }]);
  assert.deepEqual(props('[--stack-progress:clamp(0,var(--drawer-swipe-progress),1)]'), [{ '--stack-progress': 'clamp(0,var(--drawer-swipe-progress),1)' }]);
  assert.deepEqual([props('[--peek:1rem]')[0]['--peek'], props('[--peek:0.75rem]')[0]['--peek']], ['1rem', '0.75rem']);
  assert.equal(table.vars.light['--peek'], undefined);
  assert.deepEqual(props('data-starting-style:transform-(--closed-transform)'), [{ transform: { $css: 'var(--closed-transform)' } }]);
  assert.deepEqual(props('data-[swipe-direction=down]:[--closed-transform:translate3d(0,calc(100%+var(--drawer-inset,0px)+2px),0)]'),
    [{ '--closed-transform': 'translate3d(0,calc(100% + var(--drawer-inset,0px) + 2px),0)' }]);
  // the Swift runtime is tested on this table (ios/Tests/Style/fixtures/overlay-animations.json, OverlayAnimations.swift)
  const fixture = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../../ios/Tests/Style/fixtures/overlay-animations.json', import.meta.url)), 'utf8'));
  assert.deepEqual(fixture, JSON.parse(JSON.stringify(table)), 'regenerate it: node --experimental-strip-types src/compiler/test/write-overlay-fixture.ts');
});

// Tailwind's `supports-backdrop-filter:` variant: lightningcss folds `(-webkit-backdrop-filter: x) or
// (backdrop-filter: x)` into one declaration with a list of vendor prefixes; the unprefixed alternative is supported.
// Classes behind a false @supports (iOS Safari's -webkit-touch-callout) are known, with no entries.
test('@supports: folded vendor-prefix alternatives, false blocks keep their classes known', () => {
  const css = '@supports ((-webkit-backdrop-filter:var(--tw)) or (backdrop-filter:var(--tw))){.supports-backdrop-filter\\:backdrop-blur-xs{backdrop-filter:blur(4px)}}' +
    '@supports (-webkit-touch-callout:none){.supports-\\[-webkit-touch-callout\\:none\\]\\:absolute{position:absolute}}' +
    '@supports (-webkit-backdrop-filter:blur(1px)){.webkit-only{opacity:.5}}';
  const { table } = convertStyles([{ href: '/x.css', css }]);
  assert.deepEqual(table.classes['supports-backdrop-filter:backdrop-blur-xs'].map((e) => e[2]), [{ backdropFilter: { $css: 'blur(4px)' } }]);
  assert.deepEqual(table.classes['supports-[-webkit-touch-callout:none]:absolute'], []);
  assert.deepEqual(table.classes['webkit-only'], []);
});

// wpt-values: a custom property takes any <declaration-value>, and a declaration with a var() is valid until computed
// time (CSS Variables 1 §2–3); a top-level `;` or `!` (but a trailing !important), also in a var() fallback, is not
test('@supports: custom properties and var() values', () => {
  const yes = ['color:var(--a)', 'color: var( --a ) ', 'color:var(--a,)', 'color:VAR(--a)', 'color:1px var(--a)', 'color:var(--a) !important',
    'color:{ [ var(--a) ] }', 'color:[;] var(--a)', 'color:var(--a,(;))', 'color:var(--a) <!--', 'background:var(--a)', 'margin:var(--a)',
    '--a:var(--b)', '--a:a', '--a: ', '--0:a', '--a:var(--b, var(--c, black))'];
  const no = ['color:var(--a,!)', 'color:var(--a,!important)', 'color:var(--a) !important !important', 'color:var(--a);x', 'color:var(--a,;)',
    '--a:var(--b,!)', '--:a', 'nonsense-prop:var(--a)', '-webkit-touch-callout:var(--a)'];
  const css = [...yes, ...no].map((d, i) => `@supports (${d}){.s${i}{opacity:.5}}`).join('');
  const { table } = convertStyles([{ href: '/x.css', css }]);
  yes.forEach((d, i) => assert.equal(table.classes[`s${i}`]?.length, 1, `supported: ${d}`));
  no.forEach((d, i) => assert.deepEqual(table.classes[`s${yes.length + i}`], [], `not supported: ${d}`));
});

test('HTML batch: list markers, ::marker, inline vertical-align, text wrapping, UA rules for phrasing elements', () => {
  const css = '.a{list-style:square inside}.b{list-style-type:"→ "}.c{list-style-type:lower-roman;list-style-position:outside}' +
    '.marker\\:text-red-500 ::marker{color:#ef4444}.marker\\:text-red-500::marker{color:#ef4444}li::marker{content:"* "}' +
    '.d{vertical-align:super}.e{vertical-align:-.25em}.f{vertical-align:20%}' +
    '.g{word-break:break-all;overflow-wrap:anywhere;-webkit-hyphens:auto;hyphens:auto;text-indent:2rem}' +
    '.h{text-wrap:balance}.i{text-wrap:pretty}.j{text-wrap:nowrap}.k{quotes:"«" "»" "‹" "›"}.l{quotes:none}.m{display:block list-item}' +
    '.n{display:inline-flex}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual(props('a'), { listStyleType: 'square', listStylePosition: 'inside', listStyleImage: 'none' }); // the shorthand resets the image
  assert.deepEqual(props('b'), { listStyleType: '"→ "' });
  assert.deepEqual(props('c'), { listStyleType: 'lower-roman', listStylePosition: 'outside' });
  // Tailwind's marker: variant (`.x ::marker`, `.x::marker`): filed under li, resolved as the ::marker pseudo-element
  const marker = table.tags.li.filter((e) => e[1] === 'marker');
  assert.ok(marker.some((e) => e[2].color === '#ef4444' && JSON.stringify(e[3]) === '{"r":[" ",{"c":["marker:text-red-500"]}]}'));
  assert.ok(marker.some((e) => e[2].content === '"* "'));
  assert.ok(table.classes['marker:text-red-500'].some((e) => e[1] === 'marker' && e[2].color === '#ef4444'));
  assert.deepEqual([props('d').verticalAlign, props('e').verticalAlign, props('f').verticalAlign], ['super', '-0.25em', '20%']);
  assert.deepEqual(props('g'), { wordBreak: 'break-all', overflowWrap: 'anywhere', hyphens: 'auto', textIndent: 32, textIndentLines: 'normal' });
  assert.deepEqual([props('h'), props('i'), props('j')],
    [{ textWrapMode: 'wrap', textWrapStyle: 'balance' }, { textWrapMode: 'wrap', textWrapStyle: 'pretty' }, { textWrapMode: 'nowrap' }]);
  assert.deepEqual([props('k').quotes, props('l').quotes], [['«', '»', '‹', '›'], 'none']);
  assert.deepEqual([props('m').display, props('n').display], ['list-item', 'inline-flex']);
  for (const p of ['listStyleType', 'listStylePosition', 'textIndent', 'textIndentLines', 'wordBreak', 'overflowWrap', 'hyphens', 'textWrapMode', 'textWrapStyle', 'quotes'])
    assert.ok(table.inherited.includes(p), p);
  // UA: li is a list item; ul/ol counter styles; sub/sup, del/ins, mark, abbr[title]; block search/hgroup; indents
  const tag = (t: string, cond = '') => Object.assign({}, ...table.tags[t].filter((e) => e[1] === cond && !e[3]).map((e) => e[2]));
  assert.equal(tag('li').display, 'list-item');
  assert.deepEqual([tag('ul').listStyleType, tag('ol').listStyleType, tag('menu').listStyleType], ['disc', 'decimal', 'disc']);
  assert.ok(table.tags.ul.some((e) => e[2].listStyleType === 'circle' && JSON.stringify(e[3]) === '{"r":[" ",{"t":"ul"}]}'));
  assert.deepEqual([tag('sub').verticalAlign, tag('sub').fontSize, tag('sup').verticalAlign], ['sub', '0.8333em', 'super']);
  assert.deepEqual([tag('del').textDecorationLine, tag('s').textDecorationLine, tag('ins').textDecorationLine, tag('u').textDecorationLine],
    ['line-through', 'line-through', 'underline', 'underline']);
  assert.deepEqual([tag('mark').backgroundColor, tag('mark').color], ['#ffff00', '#000000']);
  assert.ok(table.tags.abbr.some((e) => e[2].textDecorationLine === 'underline' && e[2].textDecorationStyle === 'dotted' && JSON.stringify(e[3]) === '{"a":[["title"]]}'));
  assert.deepEqual([tag('search').display, tag('hgroup').display], ['block', 'block']);
  assert.equal(tag('marquee').display, 'inline-block'); // (HTML 15.5.11; WPT positioned-grid-items-023's 50 % box)
  // HTML's presentational hint for <br clear> (WPT grid-empty-floating-positioned-and-inline-001's `<br clear=all>`)
  assert.deepEqual(table.tags.br.filter((e) => e[3]).map((e) => [e[2].clear, JSON.stringify(e[3])]),
    [['left', '{"a":[["clear","=","left","i"]]}'], ['right', '{"a":[["clear","=","right","i"]]}'], ['both', '{"a":[["clear","=","all","i"]]}'], ['both', '{"a":[["clear","=","both","i"]]}']]);
  assert.deepEqual([tag('blockquote').marginLeft, tag('figure').marginRight, tag('dd').marginInlineStart], [40, 40, 40]);
  // a rendered legend is shrink-to-fit (HTML 15.3.13; next-learn NL-12: 137 px in Chrome, the fieldset's width natively)
  assert.deepEqual([tag('legend').display, tag('legend').width, tag('legend').paddingLeft], ['block', 'fit-content', 2]);
  assert.deepEqual(tag('li', 'marker'), { unicodeBidi: 'isolate', fontVariantNumeric: 'tabular-nums', whiteSpace: 'pre', textTransform: 'none', content: '"* "' });
  assert.deepEqual(warnings, []);
});

test('@media not (Tailwind 4 max-* variants): the condition negated, one entry per negated atom; not print always matches', () => {
  const css = '@media not all and (min-width: 48rem){.max-md\\:sr-only{position:absolute}}@media not all and (width >= 40rem) and (prefers-color-scheme: dark){.both{color:red}}' +
    '@media not print{.np{color:blue}}@media (not (hover: hover)){.nh{color:green}}@media not all and (width = 10px){.eq{color:red}}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const entries = (c: string) => (table.classes[c] ?? []).map((e) => [e[1], e[2]]);
  assert.deepEqual(entries('max-md:sr-only'), [['w<768', { position: 'absolute' }]]);
  assert.deepEqual(entries('both'), [['w<640', { color: '#ff0000' }], ['light', { color: '#ff0000' }]]);
  assert.deepEqual(entries('np'), [['', { color: '#0000ff' }]]);
  assert.deepEqual(entries('nh'), [['no-hover', { color: '#008000' }]]);
  assert.deepEqual(entries('eq'), [], 'not of an equality has no atom: dropped');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /dropped @media rule: media "not" of w=10/);
});

test('container queries: container-type/name, @container size conditions (Tailwind v4 @sm:, @max-md:, named), cq units', () => {
  const css = '.\\@container\\/main{container-type:inline-size;container-name:main}.\\@container{container-type:inline-size}' +
    '.box{container:card / size}.normal{container-type:normal}' +
    '@container (width < 28rem){.\\@max-md\\:hidden{display:none}}@container (width >= 24rem){.\\@sm\\:flex{display:flex}}' +
    '@container main (width >= 28rem){.\\@md\\/main\\:p-4{padding:1rem}}' +
    '@container card (min-width: 400px) and (max-height: 30em){.both{color:red}}@container not (width < 20rem){.neg{color:blue}}' +
    '@container style(--x: y){.styleq{color:red}}@container (orientation: landscape){.orient{color:red}}' +
    '@media (prefers-color-scheme: dark){@container (width >= 40rem){.dk{color:#fff}}}' +
    '.w{width:50cqw}.t{font-size:5cqi}.c{width:calc(50cqw - 2rem)}.cl{font-size:clamp(1rem,5cqi,3rem)}.vh{height:calc(100vh - 4rem)}' +
    '@supports (container-type: inline-size){.sup{color:green}}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const entries = (c: string) => table.classes[c].map((e) => [e[1], e[2]]);
  assert.deepEqual(entries('@container/main'), [['', { containerType: 'inline-size', containerName: 'main' }]]);
  assert.deepEqual(entries('@container'), [['', { containerType: 'inline-size' }]]);
  assert.deepEqual(entries('box'), [['', { containerType: 'size', containerName: 'card' }]]);
  assert.deepEqual(entries('@max-md:hidden'), [['@w<448', { display: 'none' }]]);
  assert.deepEqual(entries('@sm:flex'), [['@w>=384', { display: 'flex' }]]);
  assert.deepEqual(entries('@md/main:p-4'), [['@main:w>=448', { padding: 16 }]]);
  assert.deepEqual(entries('both'), [['@card:h<=480+@card:w>=400', { color: '#ff0000' }]]);
  assert.deepEqual(entries('neg'), [['@w>=320', { color: '#0000ff' }]]);
  assert.deepEqual(entries('dk'), [['dark+@w>=640', { color: '#ffffff' }]]);
  assert.deepEqual([entries('styleq'), entries('orient')], [[], []]); // known classes, dropped with a warning
  assert.deepEqual([entries('w')[0][1], entries('t')[0][1], entries('c')[0][1], entries('cl')[0][1], entries('vh')[0][1]],
    [{ width: '50cqw' }, { fontSize: '5cqi' }, { width: 'calc(-32px + 50cqw)' }, { fontSize: 'max(16px, min(5cqi, 48px))' }, { height: 'calc(-64px + 100vh)' }]);
  assert.deepEqual(entries('sup'), [['', { color: '#008000' }]]);
  assert.deepEqual(warnings.map((w) => w.replace(/ @\/x\.css:\d+:\d+$/, '')).sort(),
    ['[container] dropped @container rule: container feature (orientation:landscape)', '[container] dropped @container rule: container style() query']);
  // the Swift runtime and the golden dumps resolve /html-lab's classes from this table (ios/Tests/Style/HTMLBatch.swift)
  const fixture = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../../ios/Tests/Style/fixtures/html-batch.json', import.meta.url)), 'utf8'));
  const css2 = fs.readFileSync(path.join(FIXTURES, 'html-batch.css'), 'utf8');
  const html = convertStyles([{ href: '/x.css', css: css2 }]);
  assert.deepEqual(html.warnings, []);
  assert.deepEqual(fixture, JSON.parse(JSON.stringify(html.table)), 'regenerate it: node --experimental-strip-types src/compiler/test/write-overlay-fixture.ts');
});

test(':is()/:where() selector lists: Tailwind open:, group-open:, peer-open:, in-open:, not-open: (one entry per alternative)', () => {
  // Tailwind 4.3's output: `:is([open], :popover-open, :open)`; `:open` is `[open]` natively, `:popover-open` the
  // attribute the runtime sets on a showing popover (DOM/NNTopLayer)
  const css = '.open\\:rotate-180:is([open], :popover-open, :open){rotate:180deg}' +
    '.group-open\\:rotate-180:is(:where(.group):is([open], :popover-open, :open) *){rotate:180deg}' +
    '.group-open\\/item\\:font-bold:is(:where(.group\\/item):is([open], :popover-open, :open) *){font-weight:700}' +
    '.peer-open\\:font-bold:is(:where(.peer):is([open], :popover-open, :open) ~ *){font-weight:700}' +
    ':where(:is([open], :popover-open, :open)) .in-open\\:font-bold{font-weight:700}' +
    '.not-open\\:hidden:not(:is([open], :popover-open, :open)){display:none}' +
    '.group-not-open\\:hidden:is(:where(.group):not(:is([open], :popover-open, :open)) *){display:none}' +
    '.x:is(.a, .b .c){color:blue}details:open > summary{color:red}.pop:popover-open{color:red}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const match = (c: string) => table.classes[c].map((e) => e[3]);
  assert.deepEqual(match('open:rotate-180'), [{ a: [['open']] }, { a: [[':popover-open']] }]);
  assert.deepEqual(match('group-open:rotate-180'), [{ r: [' ', { c: ['group'], a: [['open']] }] }, { r: [' ', { c: ['group'], a: [[':popover-open']] }] }]);
  assert.deepEqual(match('group-open/item:font-bold'), [{ r: [' ', { c: ['group/item'], a: [['open']] }] }, { r: [' ', { c: ['group/item'], a: [[':popover-open']] }] }]);
  assert.deepEqual(match('peer-open:font-bold'), [{ r: ['~', { c: ['peer'], a: [['open']], q: '.peer[open]' }] }, { r: ['~', { c: ['peer'], a: [[':popover-open']], q: '.peer:popover-open' }] }]);
  assert.deepEqual(match('in-open:font-bold'), [{ r: [' ', { a: [['open']] }] }, { r: [' ', { a: [[':popover-open']] }] }]);
  assert.deepEqual(match('not-open:hidden'), [{ a: [['!open']], n: [{ a: [[':popover-open']] }] }]);
  assert.deepEqual(match('group-not-open:hidden'), [{ r: [' ', { c: ['group'], a: [['!open']], n: [{ a: [[':popover-open']] }] }] }]);
  assert.deepEqual(match('x'), [{ c: ['a'] }, { c: ['c'], r: [' ', { c: ['b'] }] }]);
  assert.ok(table.tags.summary.some((e) => e[2].color === '#ff0000' && JSON.stringify(e[3]) === '{"r":[">",{"t":"details","a":[["open"]]}]}'));
  assert.deepEqual(warnings, []);
  assert.deepEqual(match('pop'), [{ a: [[':popover-open']] }]);
});

test('selector lists: every alternative is filed, chains of combinators included (Rallly\'s dark:*:)', () => {
  // `.x:where(.dark) > *` and `.dark .x > *` (two combinators: a relation chain on the parent)
  const css = ':is(.dark\\:\\*\\:text-blue-100:where(.dark, .dark *) > *){color:#dbeafe}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  assert.deepEqual(table.children['dark:*:text-blue-100'].map((e) => e[3]), [{ r: ['>', { c: ['dark'] }] }, { r: ['>', { r: [' ', { c: ['dark'] }] }] }]);
  assert.deepEqual(warnings, []);
});

test('class-based dark mode: a .dark block of vars is the dark scheme (darkRoot), also next to prefers-color-scheme root vars', () => {
  const base = ':root{--bg:#ffffff}.dark{--bg:#000000}.bg{background-color:var(--bg)}';
  const { table } = convertStyles([{ href: '/x.css', css: base }]);
  assert.deepEqual(table.darkRoot, ['class', 'dark']);
  assert.deepEqual(table.classes.bg.map((e) => [e[1], e[2]]), [['light', { backgroundColor: '#ffffff' }], ['dark', { backgroundColor: '#000000' }]]);
  // the chatbot (G7): create-next-app's media block left in a shadcn sheet. The class block stays the dark scheme; the
  // media block follows the system's appearance (Chrome), as <html>'s `os-dark` entry, read where the var is used
  const media = convertStyles([{ href: '/x.css', css: base + '@media (prefers-color-scheme: dark){:root{--bg:#111111}}' }]);
  assert.deepEqual(media.table.darkRoot, ['class', 'dark']);
  assert.deepEqual(media.table.tags[':root'].map((e) => [e[1], e[2]]), [['os-dark', { '--bg': '#111111' }]]);
  assert.deepEqual(media.table.classes.bg.map((e) => e[2]), [{ backgroundColor: { $css: 'var(--bg)' } }]);
  // before :root's own definition: never applies (a later rule of the same specificity wins)
  const before = convertStyles([{ href: '/x.css', css: '@media (prefers-color-scheme: dark){:root{--bg:#111111}}' + base }]);
  assert.deepEqual([before.table.tags[':root'], before.table.classes.bg.map((e) => [e[1], e[2]])],
    [undefined, [['light', { backgroundColor: '#ffffff' }], ['dark', { backgroundColor: '#000000' }]]]);
});

test('an appearance setting (juno-gap-system-dark-class-vars): with dark mode themed on <html>, prefers-color-scheme follows the system', () => {
  // light / dark / system: `:root.system` tokens under the media query apply with the OS dark, whatever the theme class
  const app = ':root{--surface:#ffffff}:root.dark{--surface:#141414}@media (prefers-color-scheme: dark){:root.system{--surface:#141414}}' +
    '.swatch{background-color:var(--surface)}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css: app }]);
  assert.deepEqual([table.darkRoot, warnings], [['class', 'dark'], []]);
  assert.deepEqual(table.tags[':root'].map((e) => e.slice(1)), [['os-dark', { '--surface': '#141414' }, { c: ['system'] }]]);
  // the swatch reads <html>'s value at run time, also where it equals the dark theme's (the entry applies in either scheme)
  assert.deepEqual(table.classes.swatch.map((e) => e[2]), [{ backgroundColor: { $css: 'var(--surface)' } }]);
  // a later dark theme block wins while <html> has the theme: the media block's var stays for the light scheme only
  const later = convertStyles([{ href: '/x.css', css: ':root{--bg:#ffffff}@media (prefers-color-scheme: dark){:root{--bg:#111111;--x:1px}}.dark{--bg:#000000}' }]);
  assert.deepEqual(later.table.tags[':root'].map((e) => [e[1], e[2]]), [['os-dark', { '--x': '1px' }], ['light+os-dark', { '--bg': 'rgb(17 17 17 / 1)' }]]);
  // also with the dark theme's own value (system dark = the dark theme, the usual case): a class reading the var reads
  // <html>'s value at run time, as the inline styles do (folded per scheme, it stayed light in OS dark without a class)
  const equal = convertStyles([{ href: '/x.css', css: ':root{--bg:#ffffff;--fg:#000000}@media (prefers-color-scheme: dark){:root{--bg:#000000}}' +
    '.dark{--bg:#000000;--fg:#fafafa}.bg{background-color:var(--bg);color:var(--fg)}' }]);
  assert.deepEqual([equal.table.darkSystem, equal.table.tags[':root'].map((e) => e.slice(1)), equal.table.classes.bg.map((e) => e.slice(1, 3))],
    [undefined, [['light+os-dark', { '--bg': '#000000' }]], [['', { backgroundColor: { $css: 'var(--bg)' } }], ['light', { color: '#000000' }], ['dark', { color: '#fafafa' }]]]);
  const guarded = convertStyles([{ href: '/x.css', css: ':root{--bg:#ffffff}@media (prefers-color-scheme: dark){:root:not(.light){--bg:#000000}}:root.dark{--bg:#000000}.bg{background-color:var(--bg)}' }]);
  assert.deepEqual([guarded.table.tags[':root'].map((e) => e.slice(1)), guarded.table.classes.bg.map((e) => e.slice(1, 3))],
    [[['light+os-dark', { '--bg': '#000000' }, { n: [{ c: ['light'] }] }]], [['', { backgroundColor: { $css: 'var(--bg)' } }]]]);
  // a later light theme block beats the media block while <html> has it (the user chose Light on a dark phone): still
  // darkSystem (folded per scheme), and `lightRoot` names that theme: the system's dark is the scheme only without it
  for (const [light, dark, root] of [[':root.light', ':root.dark', ['class', 'light']], ['[data-theme=light]', '[data-theme=dark]', ['data-theme', 'light']]] as const) {
    const sheet = `:root{--bg:#ffffff}@media (prefers-color-scheme: dark){:root{--bg:#000000}}${light}{--bg:#ffffff}${dark}{--bg:#000000}.bg{background-color:var(--bg)}`;
    const t = convertStyles([{ href: '/x.css', css: sheet }]).table;
    assert.deepEqual([t.darkSystem, t.lightRoot, t.tags[':root'], t.classes.bg.map((e) => e.slice(1, 3))],
      [true, root, undefined, [['light', { backgroundColor: '#ffffff' }], ['dark', { backgroundColor: '#000000' }]]]);
  }
  // also a light theme of another attribute than the dark theme's (dark-scheme-bits-split: `[data-theme=light]` beside
  // `.dark`; the runtimes re-read the scheme at every flush)
  assert.deepEqual(convertStyles([{ href: '/x.css', css: ':root{--bg:#ffffff}@media (prefers-color-scheme: dark){:root{--bg:#000000}}[data-theme=light]{--bg:#ffffff}:root.dark{--bg:#000000}' }]).table.lightRoot, ['data-theme', 'light']);
  // media `dark:` / `light:` utilities follow the system too (`os-dark`, `os-light`); without a theme block, `dark` as before
  const utils = '@media (prefers-color-scheme: dark){.u{color:red}}@media (prefers-color-scheme: light){.u{color:blue}}';
  assert.deepEqual(convertStyles([{ href: '/x.css', css: ':root{--bg:#fff}.dark{--bg:#000}' + utils }]).table.classes.u.map((e) => e[1]), ['os-dark', 'os-light']);
  assert.deepEqual(convertStyles([{ href: '/x.css', css: ':root{--bg:#fff}' + utils }]).table.classes.u.map((e) => e[1]), ['dark', 'light']);
});

test('the same tokens in a theme block and a media block (Tailwind `@custom-variant dark` over both, the Shop): darkSystem', () => {
  // `:root { @variant dark {…} }` with `@custom-variant dark { @media (prefers-color-scheme: dark) { @slot } &:where(.dark, .dark *) { @slot } }`
  const shop = ':root{--bg:#ffffff}@media (prefers-color-scheme: dark){:root{--bg:#0a0a0a}}:root:where(.dark,.dark *){--bg:#0a0a0a}' +
    '.bg{background-color:var(--bg)}@media (prefers-color-scheme: dark){.u{color:red}}.u:where(.dark,.dark *){color:red}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css: shop }]);
  // the vars' dark scheme is the theme or the system, folded per scheme; a media utility reads the system only
  // (dark-scheme-bits-split: `os-dark`, so its media twin applies under `.light` on a dark system, as in Chrome)
  assert.deepEqual([table.darkRoot, table.darkSystem, table.tags[':root'], warnings], [['class', 'dark'], true, undefined, []]);
  assert.deepEqual(table.classes.bg.map((e) => [e[1], e[2]]), [['light', { backgroundColor: '#ffffff' }], ['dark', { backgroundColor: '#0a0a0a' }]]);
  assert.deepEqual(table.classes.u[0][1], 'os-dark');
  // another token in either block: two conditions (os-dark), no darkSystem
  const other = convertStyles([{ href: '/x.css', css: shop.replace(':root:where(.dark,.dark *){--bg:#0a0a0a}', ':root:where(.dark,.dark *){--bg:#000000}') }]).table;
  assert.deepEqual([other.darkSystem, other.tags[':root'].map((e) => e[1]), other.classes.u[0][1]], [undefined, ['light+os-dark'], 'os-dark']);
  // a light theme block that loses to the media block in CSS (same specificity, before it): no lightRoot; `:root.light`
  // (0,2,0) before it still wins (specificity, the Shop's `:root, :root.light`): lightRoot, the tokens still folded
  const lost = convertStyles([{ href: '/x.css', css: '.light{--bg:#ffffff}' + shop }]).table, won = convertStyles([{ href: '/x.css', css: ':root.light{--bg:#ffffff}' + shop }]).table;
  assert.deepEqual([lost.darkSystem, lost.lightRoot, won.darkSystem, won.lightRoot, won.classes.bg.map((e) => e[1])], [true, undefined, true, ['class', 'light'], ['light', 'dark']]);
});

test('dsbs-fix-2: a theme block with color-scheme beside its tokens is a theme; a light theme block with other tokens than :root is a class', () => {
  // the fixtures the twins render (the DOM suite's dark-scheme-bits-split block, host-dom/DarkBits.kt; Chrome 158:
  // m3-chrome.json)
  for (const name of ['dark-bits-cs', 'dark-bits-df']) {
    const json = JSON.parse(fs.readFileSync(fileURLToPath(new URL(`../../../ios/Tests/Style/fixtures/${name}.json`, import.meta.url)), 'utf8'));
    assert.deepEqual(json, JSON.parse(JSON.stringify(fixtureTable(name))), 'regenerate: node --experimental-strip-types --no-warnings src/compiler/test/write-overlay-fixture.ts');
  }
  // `color-scheme` (any other declaration) beside the theme's tokens: the theme (+ darkSystem / lightRoot beside the media
  // block) and a class rule with the declaration; also in the media block and on :root
  const W = '--surface:#ffffff', D = '--surface:#141414', media = `@media (prefers-color-scheme: dark){:root{${D}}}`, s = '.s{background-color:var(--surface)}';
  const cs = fixtureTable('dark-bits-cs');
  assert.deepEqual([cs.darkRoot, cs.darkSystem, cs.lightRoot, cs.classes.dark.map((e) => e[2]), cs.classes.light.map((e) => e[2])],
    [['class', 'dark'], true, ['class', 'light'], [{ colorScheme: 'dark' }], [{ colorScheme: 'light' }]]);
  const all = convertStyles([{ href: '/x.css', css: `:root{${W};color-scheme:light}@media (prefers-color-scheme: dark){:root{${D};color-scheme:dark}}.dark{${D};color-scheme:dark}.light{${W};color-scheme:light}${s}` }]).table;
  assert.deepEqual([all.darkRoot, all.darkSystem, all.lightRoot], [['class', 'dark'], true, ['class', 'light']]);
  const attr = convertStyles([{ href: '/x.css', css: `:root{${W}}${media}[data-theme=dark]{${D};accent-color:red}${s}` }]).table;
  assert.deepEqual([attr.darkRoot, attr.darkSystem], [['data-theme', 'dark'], true]);
  // dark first: `.light` sets other tokens than :root's, so it is a class on <html> (the var is the runtime's there),
  // not the light scheme: without a class the page has :root's dark tokens in either appearance
  const df = fixtureTable('dark-bits-df');
  assert.deepEqual([df.darkRoot, df.lightRoot, df.vars.light['--surface'], df.classes.light.map((e) => e[2]), df.classes.s.map((e) => e.slice(1, 3))],
    [['class', 'dark'], undefined, '#141414', [{ '--surface': '#ffffff' }], [['', { backgroundColor: { $css: 'var(--surface)' } }]]]);
  for (const sel of ['.light', ':root.light', '[data-theme=light]']) {
    const t = convertStyles([{ href: '/x.css', css: `:root{${D}}${sel}{${W}}${s}` }]).table;
    assert.deepEqual([t.vars.light['--surface'], t.lightRoot], ['#141414', undefined], sel);
  }
  // the Shop's `:root, :root.light` (and Next's lab() copies of both under @supports): still the light scheme
  const shop = convertStyles([{ href: '/x.css', css: `:root,:root.light{${W}}@supports (color:lab(0% 0 0)){:root,:root.light{--surface:lab(100% 0 0)}}${media}:root:where(.dark,.dark *){${D}}${s}` }]).table;
  assert.deepEqual([shop.darkSystem, shop.lightRoot, shop.classes.s.map((e) => e[1])], [true, ['class', 'light'], ['light', 'dark']]);
});

test('dark-scheme-bits-split: under darkSystem a prefers-color-scheme utility reads the system, a theme-class one <html>', () => {
  // the fixtures the twins render in OS light / dark x <html> none / light / dark (the DOM suite's dark-scheme-bits-split
  // block, host-dom/DarkBits.kt; Chrome 157:)
  const regenerate = 'regenerate: node --experimental-strip-types --no-warnings src/compiler/test/write-overlay-fixture.ts (commit dark-bits-*.json only)';
  for (const [name, lightRoot] of [['dark-bits-class', ['class', 'light']], ['dark-bits-attr', ['data-theme', 'light']]] as const) {
    const t = fixtureTable(name);
    const json = JSON.parse(fs.readFileSync(fileURLToPath(new URL(`../../../ios/Tests/Style/fixtures/${name}.json`, import.meta.url)), 'utf8'));
    assert.deepEqual(json, JSON.parse(JSON.stringify(t)), regenerate);
    assert.deepEqual([t.darkRoot, t.darkSystem, t.lightRoot], [['class', 'dark'], true, lightRoot], name);
    // the tokens folded per scheme (the vars' scheme); the media utilities under the system's appearance, one reading a
    // token split per scheme within it; the class variant a selector of `.dark`
    assert.deepEqual(t.classes.s.map((e) => e[1]), ['light', 'dark'], name);
    assert.deepEqual([t.classes.m.map((e) => e[1]), t.classes.t.map((e) => e[1]), t.classes.mv.map((e) => e[1])],
      [['', 'os-dark'], ['', 'os-dark', '', ''], ['', 'light+os-dark', 'dark+os-dark']], name);
    assert.deepEqual(t.classes.c.map((e) => [e[1], e[3]]), [['', undefined], ['', { c: ['dark'] }], ['', { r: [' ', { c: ['dark'] }] }]], name);
  }
});

test('ui-sdk-shim-visual-parity: a lowered light-dark() in a box-shadow list reads `--lightningcss-light: initial` as invalid (its fallback)', () => {
  // @ui-sdk/core/web.css as Next ships it: `color-scheme: light dark` on `:where(:root, :host)` puts the lightningcss vars
  // in the scheme's root vars only (not on <html>'s entry), and `--ui-shadow` / `--ui-ring` reach box-shadow, a composed
  // template. MAIN kept `var(--lightningcss-light,#0000000f)` for the runtime, which substituted the root text `initial`:
  // no colour, so currentColor (#0a0a0a) — every popup's heavy black shadow, the focus ring's black 3 px ring
  const css = `@layer ui-sdk { :where(:root, :host) { --lightningcss-light: initial; --lightningcss-dark: ; color-scheme: light dark;
    --ui-shadow: 0 1px 2px var(--lightningcss-light, #0000000f) var(--lightningcss-dark, #0006),
      0 8px 24px -8px var(--lightningcss-light, #00000029) var(--lightningcss-dark, #0009);
    --ui-ring: var(--lightningcss-light, #e2e2e2) var(--lightningcss-dark, #363636) }
  @media (prefers-color-scheme: dark) { :where(:root, :host) { --lightningcss-light: ; --lightningcss-dark: initial } }
  .pop { box-shadow: var(--ui-shadow) } .ring { box-shadow: 0 0 0 3px var(--ui-ring) } }`;
  const t = convertStyles([{ href: '/x.css', css }]).table;
  const shadow = (cls: string, scheme: string) => {
    const v = t.classes[cls].find((e) => e[1] === scheme)![2].boxShadow as { $css: string };
    return v.$css.replace(/\s+/g, ' ').replace(/ ,/g, ',').trim();
  };
  assert.equal(shadow('pop', 'light'), '0 1px 2px #0000000f, 0 8px 24px -8px #00000029');
  assert.equal(shadow('pop', 'dark'), '0 1px 2px #00000066, 0 8px 24px -8px #00000099');
  assert.equal(shadow('ring', 'light'), '0 0 0 3px #e2e2e2');
  assert.equal(shadow('ring', 'dark'), '0 0 0 3px #363636');
});

test('light-dark-registered-property: the twins\' fixture table (registered vars set to lowered light-dark() beside a light scheme)', () => {
  // the table the DOM suite's light-dark-registered-property block and host-dom/LightDarkRegistered.kt render (Chrome 158:
  //)
  const t = fixtureTable('light-dark-registered');
  const json = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../../ios/Tests/Style/fixtures/light-dark-registered.json', import.meta.url)), 'utf8'));
  assert.deepEqual(json, JSON.parse(JSON.stringify(t)), 'regenerate: node --experimental-strip-types --no-warnings src/compiler/test/write-overlay-fixture.ts (commit light-dark-registered.json only)');
  const p = (cls: string) => t.classes[cls][0][2] as Record<string, unknown>;
  assert.equal(p('sq')['--t'], 'var(--lightningcss-light,#ff0000) var(--lightningcss-dark,#008000)');
  // MAIN: `rgb(0 255 0 / 1) red` and `red green` (the lightningcss fallbacks)
  assert.equal(p('lt')['--v'], 'var(--lightningcss-light,#00ff00) var(--lightningcss-dark,#ff0000)');
  assert.equal(p('st')['--s'], 'var(--lightningcss-light,#ff0000) var(--lightningcss-dark,#008000)');
  assert.equal(p('bad')['--u'], 'var(--a,#0000ff) var(--b, )');
  // the real-app shape (`:root { color-scheme: light }` + `.dark { color-scheme: dark }`): MAIN `rgb(255 255 255 / 1) rgb(0 0 0 / 1)`
  assert.equal(p('card')['--c'], 'var(--lightningcss-light,#ffffff) var(--lightningcss-dark,#000000)');
  assert.deepEqual(t.syntax, { '--c': 'color', '--t': 'color', '--u': 'color', '--v': 'color' });
});

// root-media-custom-properties: the Shop's real theme (examples/shop/app/globals.css through Tailwind) is what the twins
// check in OS light / dark and live (the DOM suite's root-media-custom-properties block, host-dom/ShopDark.kt): the
// committed CSS and table must be the Shop's sheet and this converter's output now
test('shop-theme fixture is the Shop\'s globals.css as Tailwind compiles it, and this converter\'s table of it', async () => {
  const regenerate = 'regenerate: node --experimental-strip-types --no-warnings src/compiler/test/write-overlay-fixture.ts (commit shop-theme.css / .json only)';
  const css = fs.readFileSync(path.join(FIXTURES, 'shop-theme.css'), 'utf8');
  assert.equal(css, await shopThemeCss(), regenerate);
  const json = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../../ios/Tests/Style/fixtures/shop-theme.json', import.meta.url)), 'utf8'));
  assert.deepEqual(json, JSON.parse(JSON.stringify(fixtureTable('shop-theme'))), regenerate);
});

test('theme blocks on <html> are root vars only: no entries of their own; class custom properties per scheme (dark-vars)', () => {
  // shadcn v4 + next-themes: `.dark { --border: oklch(…) }`. As a class entry on <html> its vars reached every element
  // ahead of the table's dark vars, as lightningcss text (lab(), oklch()) resolved in light mode (`--ring: var(--brand)`
  // took the light --brand); inline color styles and SVG attributes read those and drew black in dark mode
  const css = ':root{--border:oklch(0.85 0 0);--brand:#2563eb;--ring:var(--brand)}%{--border:oklch(0.45 0 0);--brand:#f59e0b;--ring:var(--brand)}' +
    '.x{--color-desktop:var(--brand)}.y{--a:var(--ring);--b:4px}';
  for (const [sel, root] of [['.dark', ['class', 'dark']], ['html.dark', ['class', 'dark']], [':root.dark', ['class', 'dark']],
    ['[data-theme=dark]', ['data-theme', 'dark']]] as const) {
    const { table, warnings } = convertStyles([{ href: '/x.css', css: css.replace('%', sel) }]);
    assert.deepEqual([table.darkRoot, warnings], [root, []], sel);
    assert.deepEqual([table.vars.light['--ring'], table.vars.dark['--ring'], table.vars.dark['--border']], ['#2563eb', '#f59e0b', '#555555'], sel);
    // no entry sets the theme's vars on an element: `.dark` is known (no unknown-class report) and empty
    const setters = [table.tags, table.classes, table.children].flatMap((b) => Object.entries(b))
      .filter(([, entries]) => entries.some((e) => '--border' in e[2] || '--ring' in e[2])).map(([k]) => k);
    assert.deepEqual(setters, [], sel);
    if (root[0] === 'class') assert.deepEqual(table.classes.dark, [], sel);
    // a class's custom property reading a theme var: its value per scheme (it was the light one in both)
    assert.deepEqual(table.classes.x.map((e) => [e[1], e[2]]), [['light', { '--color-desktop': 'rgb(37 99 235 / 1)' }], ['dark', { '--color-desktop': 'rgb(245 158 11 / 1)' }]], sel);
    assert.deepEqual(table.classes.y.map((e) => [e[1], e[2]]), [['', { '--b': '4px' }], ['light', { '--a': 'rgb(37 99 235 / 1)' }], ['dark', { '--a': 'rgb(245 158 11 / 1)' }]], sel);
  }
  // a sheet with prefers-color-scheme root vars too: the class block is still the dark scheme, the media block's vars
  // are <html>'s entry under the system's appearance (the chatbot, G7)
  const media = convertStyles([{ href: '/x.css', css: css.replace('%', '.dark') + '@media (prefers-color-scheme: dark){:root{--brand:#111111}}' }]);
  assert.deepEqual([media.table.darkRoot, media.table.classes.dark, media.table.vars.dark['--brand'], media.table.vars.dark['--border'], media.table.tags[':root'].map((e) => [e[1], e[2]])],
    [['class', 'dark'], [], '#f59e0b', '#555555', [['os-dark', { '--brand': 'rgb(17 17 17 / 1)' }]]]);
});

test('dark mode on <html>: :root.dark, html.dark, [data-theme=dark], Mantine\'s :root[data-mantine-color-scheme] (darkRoot)', () => {
  // the playbook's pre-trial probe: `:root.dark` was skipped, `html.dark` ignored, and `[data-…=dark]` blocks folded into
  // the light vars (light mode got the dark values); now each is the dark scheme, keyed by what <html> must carry
  const base = ':root{--c:#000000}.t{color:var(--c)}';
  for (const [sel, root] of [[':root.dark', ['class', 'dark']], ['html.dark', ['class', 'dark']], [':root[data-theme=dark]', ['data-theme', 'dark']],
    ['[data-theme="dark"]', ['data-theme', 'dark']], ['html[data-mantine-color-scheme=dark]', ['data-mantine-color-scheme', 'dark']]] as const) {
    const { table, warnings } = convertStyles([{ href: '/x.css', css: `${base}${sel}{--c:#ffffff}` }]);
    assert.deepEqual([table.darkRoot, table.vars.light['--c'], table.vars.dark['--c'], warnings], [root, '#000000', '#ffffff', []], sel);
  }
  // Mantine 9: the dark block before the light one, both on :root with the attribute; light values only from the light block
  const mantine = ":root{--mantine-radius:4px}:root[data-mantine-color-scheme='dark']{--body:#242424;--text:#c9c9c9}" +
    ":root[data-mantine-color-scheme='light']{--body:#ffffff;--text:#000000}.m_body{background-color:var(--body);color:var(--text)}" +
    "[data-mantine-color-scheme='dark'] .m_x{color:red}";
  const m = convertStyles([{ href: '/m.css', css: mantine }]);
  assert.deepEqual(m.table.darkRoot, ['data-mantine-color-scheme', 'dark']);
  assert.deepEqual(m.table.classes.m_body.map((e) => [e[1], e[2]]),
    [['light', { backgroundColor: '#ffffff', color: '#000000' }], ['dark', { backgroundColor: '#242424', color: '#c9c9c9' }]]);
  assert.deepEqual(m.table.classes.m_x[0][3], { r: [' ', { a: [['data-mantine-color-scheme', '=', 'dark']] }] }, 'component variants test <html>');
  // a root block under another class or attribute (Inbox Zero's `html[data-mac-desktop]`, shadcn-admin's
  // `:root[data-theme-preset=x]`) is <html>'s entry: its vars reach elements by inheritance when <html> has it, so a
  // declaration reading them is finished at run time
  const other = convertStyles([{ href: '/x.css', css: base + 'html[data-mac-desktop]{--c:#ff0000}:root.dark{background-color:#000}' }]);
  assert.deepEqual([other.table.vars.light['--c'], other.table.darkRoot, other.warnings], ['#000000', undefined, []]);
  assert.deepEqual(other.table.tags.html.at(-1)?.slice(2), [{ '--c': '#ff0000' }, { a: [['data-mac-desktop']] }]);
  assert.deepEqual(other.table.classes.t[0][2], { color: { $css: 'var(--c)' } });
  assert.deepEqual(other.table.tags[':root'].at(-1)?.[3], { c: ['dark'] }, ':root.dark rules are conditions on <html>');
});

test('gradients: literal linear-/radial-gradient() in background-image and the background shorthand (the converter threw)', () => {
  const css = '.a{background-image:linear-gradient(to bottom, red, blue)}.b{background:radial-gradient(circle at center, red 0%, blue 100%)}' +
    '.c{background-image:linear-gradient(45deg, #fff 25%, transparent 25%)}.d{background-image:radial-gradient(farthest-side at top right, red, blue)}' +
    '.e{background-image:radial-gradient(900px 500px at 0% 110%, red, transparent 55%)}.f{background-image:radial-gradient(at right 10px bottom 20%, red, blue)}' +
    '.g{background-image:-webkit-linear-gradient(top, red, blue)}.h{background-image:url(x.png), linear-gradient(to right top, red, blue)}' +
    '.i{background-image:conic-gradient(red, blue)}.j{background-image:radial-gradient(closest-side, red, blue)}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const img = (c: string) => (table.classes[c][0]?.[2].backgroundImage as { $css: string } | undefined)?.$css;
  assert.equal(img('a'), 'linear-gradient(to bottom, #ff0000, #0000ff)');
  assert.equal(img('b'), 'radial-gradient(circle farthest-corner at 50% 50%, #ff0000 0%, #0000ff 100%)');
  assert.equal(table.classes.b[0][2].backgroundColor, '#00000000', 'the shorthand resets the color');
  assert.equal(img('c'), 'linear-gradient(45deg, #ffffff 25%, #00000000 25%)');
  assert.equal(img('d'), 'radial-gradient(ellipse farthest-side at 100% 0%, #ff0000, #0000ff)');
  assert.equal(img('e'), 'radial-gradient(ellipse 900px 500px at 0% 110%, #ff0000, #00000000 55%)');
  assert.equal(img('f'), 'radial-gradient(ellipse farthest-corner at calc(100% - 10px) 80%, #ff0000, #0000ff)');
  assert.equal(img('g'), 'linear-gradient(to bottom, #ff0000, #0000ff)', 'the legacy -webkit- syntax names the side it starts from');
  assert.equal(img('h'), 'url("/x.png"), linear-gradient(to top right, #ff0000, #0000ff)', 'url() layers resolved against their sheet (drawn natively since css-next-2)');
  assert.equal(img('j'), 'radial-gradient(ellipse closest-side at 50% 50%, #ff0000, #0000ff)');
  assert.equal(img('i'), 'conic-gradient(from 0deg at 50% 50%, #ff0000, #0000ff)');
  assert.deepEqual(warnings, []);
});

test('gradients: authored non-legacy stops without a method name Oklab (their stops are written as hex / display-p3)', () => {
  // css-small-leftovers (d): CSS Images 4 §3.5 / CSS Color 4 §12.1, Chrome 157 (probe /d): oklch() stops, directly or
  // through :root vars, interpolate in Oklab; legacy stops only (hex, rgb(), hsl(), named) or a given method: as written
  const css = ':root{--p1:oklch(0.488 0.243 264.376);--p2:oklch(0.696 0.17 162.48);--h:#123456}' +
    '.a{background-image:linear-gradient(to right, oklch(0.488 0.243 264.376), oklch(0.696 0.17 162.48))}' +
    '.b{background-image:linear-gradient(to right, var(--p1), var(--p2))}.c{background-image:linear-gradient(var(--p1), var(--h))}' +
    '.d{background-image:radial-gradient(circle at top, lab(50 10 10), red)}.e{background-image:conic-gradient(red, color(display-p3 0 1 0))}' +
    '.f{background-image:linear-gradient(to right, red, var(--h))}.g{background-image:linear-gradient(to right in srgb, var(--p1), var(--p2))}' +
    '.h{background-image:linear-gradient(to right in hsl, oklch(0.5 0.2 30), red)}' +
    // the skeptic's review: sizes in any unit (a text regex knew px/% only) and a first stop with a position stay apart
    '.i{background-image:radial-gradient(50vw 30vh at 50% 50%, var(--p1), var(--p2))}.j{background-image:radial-gradient(10em 5em at center, var(--p1), var(--p2))}' +
    '.k{background-image:linear-gradient(var(--p1) 10%, var(--p2))}.l{background-image:radial-gradient(ellipse 2rem 1rem, oklch(0.5 0.2 30), red)}' +
    '.m{background-image:linear-gradient(currentcolor, var(--p1))}.n{background-image:linear-gradient(transparent, var(--p1))}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const img = (c: string) => (table.classes[c][0]?.[2].backgroundImage as { $css: string } | undefined)?.$css ?? '';
  assert.match(img('a'), /^linear-gradient\(in oklab to right, #1447e6, color\(display-p3 /);
  assert.match(img('b'), /^linear-gradient\(in oklab to right, #1447e6, color\(display-p3 /, 'through :root vars');
  assert.equal(img('c'), 'linear-gradient(in oklab, #1447e6, #123456)', 'no direction: the method is a group of its own');
  assert.match(img('d'), /^radial-gradient\(in oklab circle farthest-corner at 50% 0%, /);
  assert.match(img('e'), /^conic-gradient\(in oklab from 0deg at 50% 50%, /);
  assert.equal(img('f'), 'linear-gradient(to right, #ff0000, #123456)', 'legacy stops: sRGB, as written');
  assert.match(img('g'), /^linear-gradient\(to right in srgb, /, 'a given method stays');
  assert.doesNotMatch(img('h'), /oklab/, 'a given method stays (typed path)');
  assert.match(img('i'), /^radial-gradient\(in oklab 50vw 30vh at 50% 50%, #1447e6, /, 'a vw/vh size keeps its group');
  assert.match(img('j'), /^radial-gradient\(in oklab 10em 5em at center, #1447e6, /, 'an em size keeps its group');
  assert.match(img('k'), /^linear-gradient\(in oklab, #1447e6 10%, /, 'a first stop with a position');
  assert.match(img('l'), /^radial-gradient\(in oklab ellipse 32px 16px at 50% 50%, /, 'a rem size (typed path)');
  assert.match(img('m'), /^linear-gradient\(in oklab, currentcolor, /, 'currentcolor opens a stop');
  assert.match(img('n'), /^linear-gradient\(in oklab, #00000000, /, 'a named colour opens a stop');
  assert.deepEqual(warnings, []);
});

test('Tailwind 3: space-*/divide-* (`.x > :not([hidden]) ~ :not([hidden])`) and rgb(… / var(--tw-*-opacity)) colors', () => {
  // Tailwind 3.4's output: the sibling form is filed under the parent's class with the `~` relation on the child
  const css = '.space-y-4>:not([hidden])~:not([hidden]){--tw-space-y-reverse:0;margin-top:calc(1rem * calc(1 - var(--tw-space-y-reverse)));margin-bottom:calc(1rem * var(--tw-space-y-reverse))}' +
    '.space-x-2>:not([hidden])~:not([hidden]){--tw-space-x-reverse:0;margin-right:calc(.5rem * var(--tw-space-x-reverse));margin-left:calc(.5rem * calc(1 - var(--tw-space-x-reverse)))}' +
    '.divide-y>:not([hidden])~:not([hidden]){--tw-divide-y-reverse:0;border-top-width:calc(1px * calc(1 - var(--tw-divide-y-reverse)));border-bottom-width:calc(1px * var(--tw-divide-y-reverse))}' +
    '.divide-gray-200>:not([hidden])~:not([hidden]){--tw-divide-opacity:1;border-color:rgb(229 231 235 / var(--tw-divide-opacity))}' +
    '@media (min-width:768px){.md\\:space-y-0>:not([hidden])~:not([hidden]){margin-top:0px}}' +
    '.bg-white{--tw-bg-opacity:1;background-color:rgb(255 255 255 / var(--tw-bg-opacity))}.text-gray-500{--tw-text-opacity:1;color:rgb(107 114 128 / var(--tw-text-opacity))}' +
    '.bg-sky-50{--tw-bg-opacity:1;background-color:hsl(204 100% 97% / var(--tw-bg-opacity))}' +
    '.dark .dark\\:divide-gray-700>:not([hidden])~:not([hidden]){border-color:#374151}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const sibling = { a: [['!hidden']], r: ['~', { a: [['!hidden']], q: ':not([hidden])' }] };
  assert.deepEqual(table.children['space-y-4'], [[table.children['space-y-4'][0][0], '', { marginTop: 16, marginBottom: 0 }, sibling]]);
  assert.deepEqual(table.children['space-x-2'][0].slice(2), [{ marginRight: 0, marginLeft: 8 }, sibling]);
  assert.deepEqual(table.children['divide-y'][0].slice(2), [{ borderTopWidth: 1, borderBottomWidth: 0 }, sibling]);
  assert.deepEqual(table.children['divide-gray-200'][0][2], { borderColor: '#e5e7eb' });
  assert.deepEqual(table.children['md:space-y-0'][0].slice(1, 3), ['w>=768', { marginTop: 0 }]);
  // the colors were transparent (lightningcss's unresolved rgb() was serialized as `transparent`, without a warning)
  assert.equal(table.classes['bg-white'][0][2].backgroundColor, '#ffffff');
  assert.equal(table.classes['text-gray-500'][0][2].color, '#6b7280');
  assert.equal(table.classes['bg-sky-50'][0][2].backgroundColor, '#f0f9ff');
  // the dark: variant's four compounds (`.dark .x > A ~ B`): filed under .x's children, the chain continues from it
  assert.deepEqual(table.children['dark:divide-gray-700'][0].slice(2),
    [{ borderColor: '#374151' }, { a: [['!hidden']], r: ['~', { a: [['!hidden']], r: ['>', { r: [' ', { c: ['dark'] }] }], q: '.dark * > :not([hidden])' }] }]);
  assert.deepEqual(warnings, []);
});

test('not-has-*: a negated :has() (shadcn v4\'s Alert without an action), on the subject and on a related element', () => {
  const css = '.not-has-data-\\[slot\\=alert-action\\]\\:items-start:not(:has([data-slot=alert-action])){align-items:flex-start}' +
    '.not-has-\\[\\>svg\\]\\:p-2:not(:has(>svg)){padding:.5rem}' +
    ':is(.not-has-x\\:\\*\\:\\[svg\\]\\:translate-y-0\\.5:not(:has([data-slot=alert-action]))>*):is(svg){--tw-translate-y:2px;translate:0 var(--tw-translate-y)}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  assert.deepEqual(warnings, []);
  assert.deepEqual(table.classes['not-has-data-[slot=alert-action]:items-start'][0].slice(2), [{ alignItems: 'flex-start' }, { h: ['! ', { a: [['data-slot', '=', 'alert-action']], q: '[data-slot="alert-action"]' }] }]);
  assert.deepEqual(table.classes['not-has-[>svg]:p-2'][0][3], { h: ['!>', { t: 'svg', q: 'svg' }] });
  assert.deepEqual(table.tags.svg.find((e) => e[3]?.r)?.[3], { r: ['>', { c: ['not-has-x:*:[svg]:translate-y-0.5'], h: ['! ', { a: [['data-slot', '=', 'alert-action']], q: '[data-slot="alert-action"]' }] }] });
});

test('Tailwind 3 opacity modifiers: a var another class sets stays var() (bg-, text-, border-, divide-, ring-, placeholder-opacity-*)', () => {
  // Tailwind 3.4's exact output: each color utility sets --tw-*-opacity: 1 and reads it, the modifier sets it alone
  const css = '.bg-white{--tw-bg-opacity:1;background-color:rgb(255 255 255 / var(--tw-bg-opacity))}.bg-black{--tw-bg-opacity:1;background-color:rgb(0 0 0 / var(--tw-bg-opacity))}' +
    '.bg-opacity-50{--tw-bg-opacity:0.5}.hover\\:bg-opacity-75:hover{--tw-bg-opacity:0.75}' +
    '.text-white{--tw-text-opacity:1;color:rgb(255 255 255 / var(--tw-text-opacity))}.text-opacity-50{--tw-text-opacity:0.5}' +
    '.border-red-500{--tw-border-opacity:1;border-color:rgb(239 68 68 / var(--tw-border-opacity))}.border-opacity-25{--tw-border-opacity:0.25}' +
    '.divide-red-500>:not([hidden])~:not([hidden]){--tw-divide-opacity:1;border-color:rgb(239 68 68 / var(--tw-divide-opacity))}' +
    '.divide-opacity-50>:not([hidden])~:not([hidden]){--tw-divide-opacity:0.5}' +
    '.ring-blue-500{--tw-ring-opacity:1;--tw-ring-color:rgb(59 130 246 / var(--tw-ring-opacity))}.ring-opacity-50{--tw-ring-opacity:0.5}' +
    '.ring-2{--tw-ring-shadow:0 0 0 2px var(--tw-ring-color);box-shadow:var(--tw-ring-shadow)}' +
    '.placeholder-gray-400::placeholder{--tw-placeholder-opacity:1;color:rgb(156 163 175 / var(--tw-placeholder-opacity))}.placeholder-opacity-50::placeholder{--tw-placeholder-opacity:0.5}' +
    '.space-y-4>:not([hidden])~:not([hidden]){--tw-space-y-reverse:0;margin-top:calc(1rem * calc(1 - var(--tw-space-y-reverse)));margin-bottom:calc(1rem * var(--tw-space-y-reverse))}' +
    '.space-y-reverse>:not([hidden])~:not([hidden]){--tw-space-y-reverse:1}' +
    '.bg-gray-100{--tw-bg-opacity:1;background-color:rgb(243 244 246 / var(--tw-bg-opacity))}.text-gray-900{--tw-text-opacity:1;color:rgb(17 24 39 / var(--tw-text-opacity))}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  assert.deepEqual(warnings, []);
  const p = (k: string) => table.classes[k][0][2];
  assert.deepEqual(p('bg-white'), { '--tw-bg-opacity': '1', backgroundColor: { $css: 'rgb(255 255 255 / var(--tw-bg-opacity))' } });
  assert.deepEqual(p('bg-opacity-50'), { '--tw-bg-opacity': '0.5' });
  assert.deepEqual(table.classes['hover:bg-opacity-75'][0].slice(1, 3), ['hover', { '--tw-bg-opacity': '0.75' }]);
  assert.deepEqual(p('text-white').color, { $css: 'rgb(255 255 255 / var(--tw-text-opacity))' });
  assert.deepEqual(p('border-red-500').borderColor, { $css: 'rgb(239 68 68 / var(--tw-border-opacity))' });
  assert.deepEqual(table.children['divide-red-500'][0][2].borderColor, { $css: 'rgb(239 68 68 / var(--tw-divide-opacity))' });
  assert.deepEqual(table.children['divide-opacity-50'][0][2], { '--tw-divide-opacity': '0.5' }, 'the child rule was empty');
  assert.equal(p('ring-blue-500')['--tw-ring-color'], 'rgb(59 130 246 / var(--tw-ring-opacity))', 'a var read through another var is per element');
  assert.deepEqual(table.classes['placeholder-gray-400'][0].slice(1, 3), ['placeholder', { '--tw-placeholder-opacity': '1', color: { $css: 'rgb(156 163 175 / var(--tw-placeholder-opacity))' } }]);
  // P7: space-y-reverse sets the var space-y-4 reads
  assert.deepEqual(table.children['space-y-4'][0][2].marginTop, { $css: 'calc(16px * calc(1 - var(--tw-space-y-reverse)))' });
  // the same var read by a rule no other rule contests stays a build-time value
  const plain = convertStyles([{ href: '/x.css', css: '.bg-white{--tw-bg-opacity:1;background-color:rgb(255 255 255 / var(--tw-bg-opacity))}.bg-gray-100{--tw-bg-opacity:1;background-color:rgb(243 244 246 / var(--tw-bg-opacity))}' }]).table;
  assert.equal(plain.classes['bg-white'][0][2].backgroundColor, '#ffffff');
});

test('contested element-local vars: a later rule that sets the property itself needs no template (Tailwind 4 border, outline, leading)', () => {
  const css = '@property --tw-border-style{syntax:"*";inherits:false;initial-value:solid}@property --tw-leading{syntax:"*";inherits:false}' +
    '@property --tw-outline-style{syntax:"*";inherits:false;initial-value:solid}' +
    '.outline-hidden{--tw-outline-style:none;outline-style:none}.border{border-style:var(--tw-border-style);border-width:1px}' +
    '.border-t{border-top-style:var(--tw-border-style);border-top-width:1px}.border-dashed{--tw-border-style:dashed;border-style:dashed}' +
    '.outline{outline-style:var(--tw-outline-style);outline-width:1px}' +
    '.text-sm{font-size:.875rem;line-height:var(--tw-leading,calc(1.25/.875))}.leading-6{--tw-leading:1.5rem;line-height:1.5rem}' +
    '@media (min-width:768px){.md\\:text-lg{font-size:1.125rem;line-height:var(--tw-leading,calc(1.75/1.125))}.md\\:border-r{border-right-style:var(--tw-border-style);border-right-width:1px}}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  assert.deepEqual(warnings, []);
  const p = (k: string) => table.classes[k][0][2];
  assert.deepEqual(p('border'), { borderStyle: 'solid', borderWidth: 1 }, 'border-dashed comes later and sets border-style');
  assert.deepEqual(p('border-t'), { borderTopStyle: 'solid', borderTopWidth: 1 }, 'border-dashed comes later and sets border-top-style too');
  assert.deepEqual(p('text-sm'), { fontSize: 14, lineHeight: '1.4286' });
  // in CSS `leading-6 md:text-lg` keeps leading-6's line height: the media rule comes later, its line-height reads the var
  assert.deepEqual(p('md:text-lg').lineHeight, { $css: 'var(--tw-leading,calc(1.75/1.125))' });
  assert.deepEqual(p('md:border-r').borderRightStyle, { $css: 'var(--tw-border-style)' });
  // `outline outline-hidden`: outline-hidden comes first, so `outline` must read the var
  assert.deepEqual(p('outline').outlineStyle, { $css: 'var(--tw-outline-style)' });
  assert.deepEqual(p('leading-6'), { '--tw-leading': '24px', lineHeight: 24 }, 'the vars templates read are emitted where classes set them');
  assert.equal(table.initial['--tw-border-style'], 'solid');
});

test('::before / ::after: filed with the pseudo-element\'s atom, content strings, attr(), counters, quotes; preflight sets no content', () => {
  const css = '@property --tw-content{syntax:"*";inherits:false;initial-value:""}' +
    '@layer base{*,:after,:before,::backdrop{box-sizing:border-box;border:0 solid;margin:0;padding:0}}' +
    '@layer utilities{.before\\:absolute:before{content:var(--tw-content);position:absolute}.after\\:inset-0:after{content:var(--tw-content);inset:0}' +
    '.after\\:content-\\[\\\'\\*\\\'\\]:after{--tw-content:\'*\';content:var(--tw-content)}' +
    '.hover\\:after\\:bg-red-500:hover:after{content:var(--tw-content);background-color:#ef4444}' +
    '.group:hover .group-hover\\:before\\:opacity-100:before{content:var(--tw-content);opacity:1}' +
    '.\\[\\&_\\.empty\\]\\:before\\:content-\\[attr\\(data-placeholder\\)\\] .empty:before{--tw-content:attr(data-placeholder);content:var(--tw-content)}}' +
    '.q:before{content:open-quote}.lbl:after{content:" (" attr(data-unit) ")"}.step:before{content:counter(step, upper-roman) ". "}' +
    '.sep:after{content:counters(item, ".")}.alt:before{content:"\\2605" / "star"}.img:before{content:url(x.svg)}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const e = (k: string) => table.classes[k].map((x) => x.slice(1, 4));
  assert.deepEqual(e('before:absolute'), [['before', { content: '""', position: 'absolute' }]]);
  assert.deepEqual(e('after:inset-0'), [['after', { content: '""', top: 0, right: 0, bottom: 0, left: 0 }]]);
  assert.deepEqual(e('after:content-[\'*\']'), [['after', { '--tw-content': '"*"', content: '"*"' }]]);
  // content-['*'] comes earlier and sets the var: a later after: rule reads it at runtime
  assert.deepEqual(e('hover:after:bg-red-500'), [['after+hover', { content: { $css: 'var(--tw-content)' }, backgroundColor: '#ef4444' }]]);
  // the `[&_.empty]:before:content-[…]` rule (lower specificity, earlier) sets the var too: read at runtime
  assert.deepEqual(e('group-hover:before:opacity-100'), [['before', { content: { $css: 'var(--tw-content)' }, opacity: 1 }, { r: [' ', { c: ['group'], s: ['hover'] }] }]]);
  assert.deepEqual(e('empty'), [['before', { '--tw-content': 'attr(data-placeholder)', content: [['attr', 'data-placeholder']] },
    { r: [' ', { c: ['[&_.empty]:before:content-[attr(data-placeholder)]'] }] }]]);
  // (the UA's `::backdrop` and `[popover]` rules: top-layer elements, DOM/NNTopLayer)
  assert.deepEqual(table.tags['*'].filter((x) => !x[3] && x[1] !== 'backdrop').map((x) => x[1]), ['', 'after', 'before'], 'preflight: the pseudo-elements\' box model, no content');
  assert.ok(table.tags['*'].every((x) => !('content' in x[2])));
  assert.deepEqual(e('q'), [['before', { content: ['open-quote'] }]]);
  assert.deepEqual(e('lbl'), [['after', { content: ['" ("', ['attr', 'data-unit'], '")"'] }]]);
  assert.deepEqual(e('step'), [['before', { content: [['counter', 'step', 'upper-roman'], '". "'] }]]);
  assert.deepEqual(e('sep'), [['after', { content: [['counters', 'item', '"."', 'decimal']] }]]);
  assert.deepEqual(e('alt'), [['before', { content: '"★"' }]], 'alternative text after / is dropped');
  assert.deepEqual(e('img'), [['before', { content: [['url', '/x.svg']] }]], 'an image: resolved against its sheet (wpt-content-2)');
  assert.deepEqual(warnings.map((w) => w.replace(/ @.*$/, '')), []);
});

test('background-attachment: fixed per layer (Tailwind bg-fixed, the shorthand); local is drawn as scroll, with a warning', () => {
  const { table, warnings } = convertStyles([{ href: '/x.css', css: '.bg-fixed{background-attachment:fixed}' +
    '.h{background:url(a.png) fixed, linear-gradient(red,blue)}.l{background-attachment:local,fixed}.s{background-attachment:scroll}' }]);
  const p = (k: string) => table.classes[k][0][2];
  assert.deepEqual(p('bg-fixed'), { backgroundAttachment: ['fixed'] });
  assert.deepEqual(p('h').backgroundAttachment, ['fixed', 'scroll']);
  assert.deepEqual(p('l'), { backgroundAttachment: ['scroll', 'fixed'] });
  assert.deepEqual(p('s'), { backgroundAttachment: ['scroll'] });
  assert.deepEqual(warnings.map((w) => w.replace(/ @.*$/, '')), ['[background] background-attachment: local not supported (scroll used)']);
});

test('backgrounds: layers, repeating and conic gradients, size/position/repeat/clip/origin per layer, the shorthand', () => {
  const css = '.a{background:url(a.png) right 10px top / 20px auto no-repeat content-box, linear-gradient(red,blue) red}' +
    '.c{background-image:repeating-linear-gradient(-45deg, #e5e7eb 0 2.5px, #d1d5db 2.5px 6.5px)}' +
    '.d{background-size:16px 16px;background-position:center;background-repeat:repeat-x;background-clip:padding-box;background-origin:border-box}' +
    '.e{background-image:linear-gradient(rgba(255,255,255,.6),rgba(255,255,255,.6)),linear-gradient(to right,#ef4444,#3b82f6)}' +
    '.f{background:var(--x)}.g{background-size:cover,auto;background-position:right 4px bottom 10%,25% 0}' +
    '.h{background-image:repeating-conic-gradient(from 45deg at 25% 50%, #000 0 25%, #fff 0 50%)}' +
    '.i{background-image:repeating-radial-gradient(circle, red 0 4px, blue 4px 8px)}.j{background-image:conic-gradient(red 90deg, blue 0.5turn)}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const p = (k: string) => table.classes[k][0][2];
  assert.deepEqual(p('a'), {
    backgroundColor: '#ff0000', backgroundImage: { $css: 'url("/a.png"), linear-gradient(to bottom, #ff0000, #0000ff)' },
    backgroundSize: [[20, 'auto'], 'auto'], backgroundPosition: [[100, -10, 0, 0], [0, 0, 0, 0]],
    backgroundRepeat: [['no-repeat', 'no-repeat'], ['repeat', 'repeat']], backgroundOrigin: ['content-box', 'padding-box'],
    backgroundClip: ['content-box', 'border-box'], backgroundAttachment: ['scroll', 'scroll'],
  });
  assert.deepEqual(p('c').backgroundImage, { $css: 'repeating-linear-gradient(-45deg, #e5e7eb 0px, #e5e7eb 2.5px, #d1d5db 2.5px, #d1d5db 6.5px)' });
  assert.deepEqual(p('d'), { backgroundSize: [[16, 16]], backgroundPosition: [[50, 0, 50, 0]], backgroundRepeat: [['repeat', 'no-repeat']],
    backgroundClip: ['padding-box'], backgroundOrigin: ['border-box'] });
  assert.equal((p('e').backgroundImage as { $css: string }).$css, 'linear-gradient(to bottom, #ffffff99, #ffffff99), linear-gradient(to right, #ef4444, #3b82f6)');
  assert.deepEqual(p('f'), { background: { $css: 'var(--x)' } }, 'the shorthand is expanded by the runtime');
  assert.deepEqual(p('g'), { backgroundSize: ['cover', 'auto'], backgroundPosition: [[100, -4, 90, 0], [25, 0, 0, 0]] });
  // lightningcss does not type a conic stop at a unitless 0: kept as written (the runtime reads `0` as 0deg)
  assert.equal((p('h').backgroundImage as { $css: string }).$css, 'repeating-conic-gradient(from 45deg at 25% 50%, #000000 0 25%, #ffffff 0 50%)');
  assert.equal((p('j').backgroundImage as { $css: string }).$css, 'conic-gradient(from 0deg at 50% 50%, #ff0000 90deg, #0000ff 180deg)');
  assert.equal((p('i').backgroundImage as { $css: string }).$css, 'repeating-radial-gradient(circle farthest-corner at 50% 50%, #ff0000 0px, #ff0000 4px, #0000ff 4px, #0000ff 8px)');
  assert.deepEqual(warnings, []);
});

test('grid shorthands: grid-template and grid (rows / columns, the implicit grid reset), the legacy gutter aliases', () => {
  const css = '.a{grid:40px / 40px}.b{grid-template:100px / minmax(auto, 100px)}.c{grid-gap:100px}' +
    '.d{grid-row-gap:10px;grid-column-gap:5px}.e{grid:auto-flow dense / 1fr 1fr}.f{grid-template:"x y" 10px / 1fr 1fr}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const p = (k: string) => table.classes[k][0][2];
  assert.deepEqual(p('a'), { gridTemplateRows: [40], gridTemplateColumns: [40], gridTemplateAreas: [], gridAutoRows: [], gridAutoColumns: [], gridAutoFlow: 'row' });
  assert.deepEqual(p('b'), { gridTemplateRows: [100], gridTemplateColumns: [{ min: 'auto', max: 100 }], gridTemplateAreas: [] });
  assert.deepEqual(p('c'), { gap: 100 });
  assert.deepEqual(p('d'), { rowGap: 10, columnGap: 5 });
  assert.deepEqual(p('e'), { gridTemplateRows: [], gridTemplateColumns: ['1fr', '1fr'], gridTemplateAreas: [], gridAutoRows: [], gridAutoColumns: [], gridAutoFlow: 'row dense' });
  assert.deepEqual(p('f'), { gridTemplateRows: [10], gridTemplateColumns: ['1fr', '1fr'], gridTemplateAreas: ['x y'] });
  assert.deepEqual(warnings, []);
});

// layout-small-crashes §4: a repeat() count is capped at the grid engine's 10000 tracks (MAIN: RangeError, Invalid array
// length, on repeat(1e20, 1fr): the build failed); the runtimes' NNCSSText caps the same
test('grid repeat() counts are capped at 10000 tracks', () => {
  const { table } = convertStyles([{ href: '/x.css', css: '.x{grid-template-columns:repeat(100000000000000000000,1fr)}.y{grid-template-rows:repeat(20000,[a] 1px)}.z{grid-template-columns:repeat(3,1px)}' }]);
  const p = (k: string) => table.classes[k][0][2] as Record<string, unknown[]>;
  assert.equal(p('x').gridTemplateColumns.length, 10000);
  assert.equal(p('y').gridTemplateRows.length, 20000); // 10000 × ({names}, 1px)
  assert.deepEqual(p('z').gridTemplateColumns, [1, 1, 1]);
});

// wpt-flexgrid-2: named lines and areas (Grid §7.2.2, §7.3, §8.3), resolved by the runtime (NNGridNames) against the
// container's names: line names are {names} entries of the track list, areas their rows, named lines objects
test('named grid lines and areas: line names in track lists, grid-template-areas, named placements', () => {
  const css = '.t{grid-template-columns:[full-start] 1fr [content-start] repeat(2, [c] 100px [d]) [content-end] 1fr [full-end]}' +
    '.r{grid-template-rows:repeat(auto-fill, [x] 10px [y])}' +
    '.a{grid-template-areas:"head head" "nav main" ". foot"}.an{grid-template-areas:none}' +
    '.g{grid-template:[top] "a b" 40px [mid] "c c" 1fr / auto 1fr}' +
    '.i{grid-area:main}.j{grid-column:content-start / span 2 c;grid-row:2 x / -1}.k{grid-row-end:span foo}' +
    '.l{grid-area:1 / x / 3 / y 2}.m{grid-column:content}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const p = (k: string) => table.classes[k][0][2];
  assert.deepEqual(p('t').gridTemplateColumns, [{ names: ['full-start'] }, '1fr', { names: ['content-start', 'c'] }, 100, { names: ['d', 'c'] }, 100,
    { names: ['d', 'content-end'] }, '1fr', { names: ['full-end'] }]);
  assert.deepEqual(p('r').gridTemplateRows, [{ repeat: 'auto-fill', tracks: [{ names: ['x'] }, 10, { names: ['y'] }] }]);
  assert.deepEqual(p('a'), { gridTemplateAreas: ['head head', 'nav main', '. foot'] });
  assert.deepEqual(p('an'), { gridTemplateAreas: [] });
  assert.deepEqual(p('g'), { gridTemplateRows: [{ names: ['top'] }, 40, { names: ['mid'] }, '1fr'], gridTemplateColumns: ['auto', '1fr'], gridTemplateAreas: ['a b', 'c c'] });
  assert.deepEqual(p('i'), { gridRowStart: { name: 'main' }, gridColumnStart: { name: 'main' }, gridRowEnd: { name: 'main' }, gridColumnEnd: { name: 'main' } });
  assert.deepEqual(p('j'), { gridColumnStart: { name: 'content-start' }, gridColumnEnd: { span: 2, name: 'c' }, gridRowStart: { name: 'x', index: 2 }, gridRowEnd: -1 });
  assert.deepEqual(p('k'), { gridRowEnd: { span: 1, name: 'foo' } });
  assert.deepEqual(p('l'), { gridRowStart: 1, gridColumnStart: { name: 'x' }, gridRowEnd: 3, gridColumnEnd: { name: 'y', index: 2 } });
  assert.deepEqual(p('m'), { gridColumnStart: { name: 'content' }, gridColumnEnd: { name: 'content' } });
  assert.deepEqual(warnings, []);
});

test('order: Tailwind 4 order-* (an <integer>; calc(), ∓infinity clamped), from a var() by the runtime', () => {
  const css = '.order-2{order:2}.-order-1{order:calc(1 * -1)}.order-first{order:calc(-infinity)}.order-last{order:calc(infinity)}' +
    '.order-none{order:0}.v{order:var(--o)}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const p = (k: string) => table.classes[k][0][2];
  assert.deepEqual(p('order-2'), { order: 2 });
  assert.deepEqual(p('-order-1'), { order: -1 });
  assert.deepEqual(p('order-first'), { order: -2147483648 });
  assert.deepEqual(p('order-last'), { order: 2147483647 });
  assert.deepEqual(p('order-none'), { order: 0 });
  assert.deepEqual(p('v'), { order: { $css: 'var(--o)' } });
  assert.deepEqual(warnings, []);
});

test('calc() lightningcss leaves untyped: Tailwind 4 negative z-index (also on ::before/::after), negative offsets, line clamps', () => {
  // Tailwind 4.3's output for -z-10, -z-[5], z-[calc(1+1)], before:-z-10, -outline-offset-2, -underline-offset-2,
  // line-clamp-[calc(1+1)]; z-(--z) reads a root var holding a calc()
  const css = '@property --tw-content{syntax:"*";inherits:false;initial-value:""}:root{--z:calc(3 * -1)}' +
    '.-z-10{z-index:calc(10 * -1)}.-z-\\[5\\]{z-index:calc(5 * -1)}.z-\\[calc\\(1\\+1\\)\\]{z-index:calc(1 + 1)}.z-\\[2\\.5\\]{z-index:calc(2.5)}' +
    '.before\\:-z-10::before{content:var(--tw-content);z-index:calc(10 * -1)}.z-\\(--z\\){z-index:var(--z)}' +
    '.-outline-offset-2{outline-offset:calc(2px * -1)}.-underline-offset-2{text-underline-offset:calc(2px * -1)}' +
    '.outline-offset-2{outline-offset:2px}.lc{-webkit-line-clamp:calc(1 + 1)}' +
    '.z-\\[calc\\(infinity\\)\\]{z-index:calc(infinity)}.z-auto{z-index:auto}' +
    '.oi{outline-offset:inherit}.ou{outline-offset:unset}.ui{text-underline-offset:unset}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const p = (k: string) => table.classes[k][0][2];
  assert.deepEqual(p('-z-10'), { zIndex: -10 });
  assert.deepEqual(p('-z-[5]'), { zIndex: -5 });
  assert.deepEqual(p('z-[calc(1+1)]'), { zIndex: 2 });
  assert.deepEqual(p('z-[2.5]'), { zIndex: 3 }, 'an <integer> calc() rounds to the nearest integer, halves up');
  assert.deepEqual(table.classes['before:-z-10'][0].slice(1, 3), ['before', { content: '""', zIndex: -10 }]);
  assert.deepEqual(p('z-(--z)'), { zIndex: -3 });
  assert.deepEqual(p('-outline-offset-2'), { outlineOffset: -2 });
  assert.deepEqual(p('-underline-offset-2'), { textUnderlineOffset: -2 });
  assert.deepEqual(p('outline-offset-2'), { outlineOffset: 2 });
  assert.deepEqual(p('lc'), { numberOfLines: 2 });
  // css-next-2: infinity clamps to the largest integer (was JSON's null); `auto` is not 0 (no stacking context)
  assert.deepEqual(p('z-[calc(infinity)]'), { zIndex: 2147483647 });
  assert.deepEqual(p('z-auto'), { zIndex: 'auto' });
  // CSS-wide keywords stay keywords (wpt-layout-4, WPT outline-010: `inherit` was 0); unset: initial / inherit
  assert.deepEqual(p('oi'), { outlineOffset: 'inherit' });
  assert.deepEqual(p('ou'), { outlineOffset: 'initial' });
  assert.deepEqual(p('ui'), { textUnderlineOffset: 'inherit' });
  assert.deepEqual(warnings, []);
});

// css-fix-3 (C12): what makes a stacking context without being drawn natively is kept as `isolation: isolate`, so a box's
// negative z-index children still paint above its background (Tailwind's will-change-transform, mix-blend-*, a clip-path
// or mask shape, mask-image); the others are not markers. grid-area sets the four grid lines (a React `gridArea: 2` too).
test('stacking contexts not drawn natively become isolation: isolate; grid-area', () => {
  const css = '.wct{will-change:transform}.wco{will-change:opacity,scroll-position}.wcs{will-change:scroll-position}.mix{mix-blend-mode:multiply}' +
    '.mixn{mix-blend-mode:normal}.cp{clip-path:inset(0 round 8px)}.cpu{clip-path:url(#c)}.cpn{clip-path:none}.mi{mask-image:linear-gradient(#000,#000)}' +
    '.min{mask-image:none}.m{mask:linear-gradient(#000,transparent)}.mu{mask:url(#m)}.ga{grid-area:2}.ga4{grid-area:1 / 2 / span 2 / 4}' +
    '.gan{grid-area:item}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const p = (k: string) => table.classes[k][0]?.[2];
  assert.deepEqual(p('gan'), { gridRowStart: { name: 'item' }, gridColumnStart: { name: 'item' }, gridRowEnd: { name: 'item' }, gridColumnEnd: { name: 'item' } },
    'a named area: its four edges (wpt-flexgrid-2)');
  for (const k of ['wct', 'wco', 'mix', 'cp', 'mi', 'm']) assert.equal(p(k)?.isolation, 'isolate', k);
  for (const k of ['wcs', 'mixn', 'cpu', 'cpn', 'min', 'mu']) assert.equal(p(k)?.isolation, undefined, k);
  assert.deepEqual(p('cpu'), { clipPath: 'url(#c)' });
  // wpt-paint-6: will-change is kept (Filter Effects 2 §3: `will-change: mask` makes a Backdrop Root; wpt-effects
  // c116fd52 drew invert() backdrops through such boxes red, WPT backdrop-filter-backdrop-root-mask)
  assert.deepEqual([p('wct')?.willChange, p('wco')?.willChange, p('wcs')?.willChange], ['transform', 'opacity scroll-position', 'scroll-position']);
  assert.ok(!('willChange' in (p('mix') ?? {})));
  const wc = convertStyles([{ href: '/w.css', css: '.a{will-change:Mask, mask-image}.b{will-change:auto}.c{will-change:none}.d{will-change:mask,auto}.e{will-change:12px}' }]).table;
  const q = (k: string) => wc.classes[k][0]?.[2];
  assert.deepEqual([q('a'), q('b')], [{ isolation: 'isolate', willChange: 'mask mask-image' }, { willChange: 'auto' }]);
  for (const k of ['c', 'd', 'e']) assert.equal(q(k), undefined, `${k}: invalid, dropped`);
  assert.deepEqual(p('ga'), { gridRowStart: 2, gridColumnStart: 'auto', gridRowEnd: 'auto', gridColumnEnd: 'auto' });
  assert.deepEqual(p('ga4'), { gridRowStart: 1, gridColumnStart: 2, gridRowEnd: { span: 2 }, gridColumnEnd: 4 });
});

// wpt-paint: clip-path basic shapes and geometry boxes on boxes become CSS text with px lengths (NNClipShape draws them);
// rect()/xywh()/path(), which lightningcss does not type, pass through as written.
test('clip-path basic shapes and geometry boxes', () => {
  const css = '.c{clip-path:circle(50% at 10px 20%) padding-box}.cs{clip-path:circle()}.e{clip-path:ellipse(closest-side farthest-side at right 10px bottom)}' +
    '.p{clip-path:polygon(evenodd,0 0,100% 0,50% 1rem)}.i{clip-path:inset(10px 20% round 5px 1rem / 3px)}.i0{clip-path:inset(1px)}.b{clip-path:content-box}' +
    '.r{clip-path:rect(10px 20px 30px 40px round 5px)}.x{clip-path:xywh(1px 2px 3px 4px)}.pa{clip-path:path("M0 0 L10 10Z")}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const p = (k: string) => table.classes[k][0]?.[2]?.clipPath;
  assert.equal(p('c'), 'circle(50% at 10px 20%) padding-box');
  assert.equal(p('cs'), 'circle(closest-side at 50% 50%)');
  assert.equal(p('e'), 'ellipse(closest-side farthest-side at calc(100% - 10px) 100%)');
  assert.equal(p('p'), 'polygon(evenodd, 0px 0px, 100% 0px, 50% 16px)');
  assert.equal(p('i'), 'inset(10px 20% 10px 20% round 5px 16px 5px 16px / 3px 3px 3px 3px)');
  assert.equal(p('i0'), 'inset(1px 1px 1px 1px)');
  assert.equal(p('b'), 'content-box');
  assert.equal(p('r'), 'rect(10px 20px 30px 40px round 5px)');
  assert.equal(p('x'), 'xywh(1px 2px 3px 4px)');
  assert.equal(p('pa'), 'path("M0 0 L10 10Z")');
  assert.deepEqual(warnings.filter((w) => w.includes('clip-path')), []);
});

// wpt-paint: mask-image layers like background layers (alpha masks); url(#id) stays SVG content's `mask`.
// wpt-paint: `border-style` reading a var stays the all-sides template (the runtime splits its 1-4 values per side).
// wpt-paint: mask images resolve against their sheet like background images (Turbopack writes `url(../media/x.svg)`).
test('mask-image url()s resolve against the sheet', () => {
  const { table } = convertStyles([{ href: '/_next/static/chunks/a.css', css: '.m{mask-image:url(../media/x.svg)}.n{mask:url(../media/y.png) no-repeat}.o{mask:url(#m)}' }]);
  assert.deepEqual(table.classes.m[0][2].maskImage, { $css: 'url("/_next/static/media/x.svg")' });
  assert.deepEqual(table.classes.n[0][2].maskImage, { $css: 'url("/_next/static/media/y.png")' });
  assert.equal(table.classes.o[0][2].mask, 'url(#m)');
});

// wpt-paint-svg-content-11: a url()'s fragment is kept when it is resolved (an SVG stack: `url(icons.svg#cart)` shows the
// file with #cart as its :target, NNSVG.urlFragment)
test('url() images keep their fragment', () => {
  const { table } = convertStyles([{ href: '/_next/static/chunks/a.css', css: '.a{background:url(../media/i.svg#cart) no-repeat}.b{mask-image:url(/i.svg?v=2#x)}' }]);
  assert.deepEqual(table.classes.a[0][2].backgroundImage, { $css: 'url("/_next/static/media/i.svg#cart")' });
  assert.deepEqual(table.classes.b[0][2].maskImage, { $css: 'url("/i.svg?v=2#x")' });
});

test('border-style with a var() is a runtime template under borderStyle', () => {
  const { table, warnings } = convertStyles([{ href: '/x.css', css: '.x{border-style:var(--s)}.y{border-style:solid var(--s)}' }]);
  assert.deepEqual(table.classes.x[0][2], { borderStyle: { $css: 'var(--s)' } });
  assert.deepEqual(table.classes.y[0][2], { borderStyle: { $css: 'solid var(--s)' } });
  assert.deepEqual(warnings, []);
});

test('mask layers: mask-image, its longhands and the mask shorthand', () => {
  const css = '.a{mask-image:linear-gradient(black,transparent),url(m.svg);mask-size:50% 25%,contain;mask-position:left 40% bottom 60%;' +
    'mask-repeat:no-repeat space;mask-origin:fill-box;mask-clip:no-clip}.b{-webkit-mask-image:linear-gradient(to right,#000,#0000)}' +
    '.c{mask:url(m.png) center/10px no-repeat content-box}.d{mask:url(#m)}.e{mask-image:url(#m)}.f{mask-image:none}' +
    '.g{mask-image:linear-gradient(#000,#000);mask-mode:luminance;mask-composite:intersect}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const p = (k: string) => table.classes[k][0]?.[2];
  assert.deepEqual(p('a').maskImage, { $css: 'linear-gradient(to bottom, #000000, #00000000), url("/m.svg")' });
  assert.deepEqual(p('a').maskSize, [['50%', '25%'], 'contain']);
  assert.deepEqual(p('a').maskRepeat, [['no-repeat', 'space']]);
  assert.deepEqual(p('a').maskOrigin, ['fill-box']); // kept for SVG content; a CSS box paints it as its content box
  assert.deepEqual(p('a').maskClip, ['no-clip']);
  assert.equal(p('a').isolation, 'isolate');
  assert.ok((p('b').maskImage as { $css: string }).$css.startsWith('linear-gradient('));
  assert.deepEqual([p('c').maskSize, p('c').maskRepeat, p('c').maskOrigin, p('c').maskClip], [[[10, 'auto']], [['no-repeat', 'no-repeat']], ['content-box'], ['content-box']]);
  assert.equal(p('d').mask, 'url(#m)');
  assert.equal(p('e').mask, 'url(#m)');
  assert.equal(p('f').maskImage, 'none');
  // mask-mode and mask-composite per layer (wpt-paint-3: drawn by the runtimes' NNMaskComposite / ImageLayers.drawMask)
  assert.deepEqual([p('g').maskMode, p('g').maskComposite], [['luminance'], ['intersect']]);
  assert.deepEqual(p('c').maskMode, ['alpha']); // match-source of an image: alpha
  assert.deepEqual(warnings.map((w) => w.replace(/ @.*$/, '')).filter((w) => w.includes('mask')), []);
});

test('3D transforms, blend modes, text fill (wpt-paint-3): the converter types them', () => {
  const css = '.a{perspective:200px;perspective-origin:left 30%;transform-style:preserve-3d;backface-visibility:hidden;transform-origin:100% 0 10px}' +
    '.b{transform-style:flat;transform-origin:left top 5px;mix-blend-mode:multiply;background-blend-mode:screen,normal}' +
    '.c{-webkit-text-fill-color:transparent}.d{-webkit-text-fill-color:currentcolor;perspective:none}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const p = (k: string) => table.classes[k][0]?.[2];
  assert.deepEqual([p('a').perspective, p('a').perspectiveOrigin, p('a').transformStyle, p('a').backfaceVisibility, p('a').transformOrigin],
    [200, ['0%', '30%'], 'preserve-3d', 'hidden', ['100%', 0, 10]]);
  assert.deepEqual([p('b').transformStyle, p('b').transformOrigin, p('b').mixBlendMode, p('b').backgroundBlendMode, p('b').isolation],
    ['flat', ['0%', '0%', 5], 'multiply', ['screen', 'normal'], 'isolate']);
  assert.deepEqual([p('c').textFillColor, p('d').textFillColor, p('d').perspective], ['transparent', 'currentColor', 'none']);
  assert.deepEqual(warnings, []);
});

test('corner-shape and border-image (Borders 4 §5.3, Backgrounds 3 §6): superellipse parameters, border-image longhands', () => {
  const css = '.a{corner-shape:bevel superellipse(-infinity) squircle}.b{corner-top-left-shape:superellipse(0.5);corner-end-start-shape:notch}' +
    '.c{corner-shape:wobbly}.d{border:red solid 40px;border-image-source:url(i/a.png);border-image-slice:27 30% fill;' +
    'border-image-width:5 auto 10px 20%;border-image-outset:1 2px;border-image-repeat:round stretch}' +
    '.e{border-image:linear-gradient(red,blue) 10 / 20px repeat}.f{background-position:left -1em top 2em}';
  const { table, warnings } = convertStyles([{ href: '/x/y.css', css }]);
  const p = (k: string) => table.classes[k][0]?.[2] ?? {};
  assert.deepEqual([p('a').cornerTopLeftShape, p('a').cornerTopRightShape, p('a').cornerBottomRightShape, p('a').cornerBottomLeftShape], [0, -1e9, 2, -1e9]);
  assert.deepEqual([p('b').cornerTopLeftShape, p('b').cornerEndStartShape], [0.5, -1e9]);
  assert.equal(p('c').cornerTopLeftShape, undefined);
  assert.ok(warnings.some((w) => w.includes('corner-shape: wobbly')));
  assert.deepEqual(p('d').borderImageSource, { $css: 'url("/x/i/a.png")' });
  assert.deepEqual(p('d').borderImageSlice, [27, '30%', 27, '30%', 'fill']);
  assert.deepEqual(p('d').borderImageWidth, ['5x', 'auto', 10, '20%']);
  assert.deepEqual(p('d').borderImageOutset, ['1x', 2, '1x', 2]);
  assert.deepEqual(p('d').borderImageRepeat, ['round', 'stretch']);
  assert.ok((p('e').borderImageSource as { $css: string }).$css.startsWith('linear-gradient('));
  assert.deepEqual([p('e').borderImageSlice, p('e').borderImageRepeat], [[10, 10, 10, 10], ['repeat', 'repeat']]);
  assert.deepEqual(p('f').backgroundPosition, [[0, '-1em', 0, '2em']]);
});

test('runtime templates under keys the runtime does not know are warned, not dropped silently; the key list matches NNProp', () => {
  const css = '.a{writing-mode:var(--w)}.b{cursor:var(--c)}.c{border-inline-start:1px solid var(--b)}.d{-webkit-line-clamp:var(--l)}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  assert.deepEqual(table.classes.a, []);
  assert.deepEqual(table.classes.b, [], 'cursor has no native meaning: ignored quietly');
  assert.deepEqual(table.classes.c[0][2], { borderInlineStart: { $css: '1px solid var(--b)' } });
  assert.deepEqual(table.classes.d[0][2], { lineClamp: { $css: 'var(--l)' } });
  assert.deepEqual(warnings.map((w) => w.replace(/ @.*$/, '')), ['[property] unsupported property writing-mode (a var() value)']);
  // the property names the converter emits are the runtimes' NNProp cases (Swift and Kotlin)
  const swift = fs.readFileSync(fileURLToPath(new URL('../../../ios/Runtime/Style/NNProp.swift', import.meta.url)), 'utf8')
    .split('public static let count')[0].split('\n').filter((l) => /^\s+case /.test(l)).flatMap((l) => l.replace(/^\s+case /, '').split(',').map((x) => x.trim())).filter(Boolean);
  const kotlin = fs.readFileSync(fileURLToPath(new URL('../../../android/runtime/kotlin/dev/nextnative/style/NNProp.kt', import.meta.url)), 'utf8')
    .split('enum class NNProp {')[1].replace(/\/\*\*[\s\S]*?\*\//g, '').split(';')[0].split(/[,\s]+/).filter(Boolean);
  assert.deepEqual([...NATIVE_PROP_KEYS], swift.filter((k) => k !== 'colorFilter')); // colorFilter: computed, not a table key
  assert.deepEqual(swift, kotlin);
});

test('one named-color table per runtime, shared by CSS text, inline styles and SVG: Swift == Kotlin == lightningcss (148 names)', () => {
  const runtime = (rel: string) => fileURLToPath(new URL(`../../../${rel}`, import.meta.url));
  // the table's "name hex name hex …" text, from the string literals between its declaration and the split
  const pairs = (file: string, decl: string) => {
    const src = fs.readFileSync(runtime(file), 'utf8');
    const body = src.slice(src.indexOf(decl)).split('.split(')[0];
    const words = [...body.matchAll(/"([^"]*)"/g)].map((m) => m[1]).join('').split(/\s+/).filter(Boolean);
    return Object.fromEntries(words.flatMap((w, i) => (i % 2 ? [] : [[w, '#' + words[i + 1]]])));
  };
  const swift = pairs('ios/Runtime/Style/NNColorMath.swift', 'static let named');
  const kotlin = pairs('android/runtime/kotlin/dev/nextnative/style/NNColorMath.kt', 'val namedColors');
  assert.equal(Object.keys(swift).length, 148);
  assert.deepEqual(kotlin, swift);
  const names = Object.keys(swift);
  const { table } = convertStyles([{ href: '/x.css', css: names.map((n, i) => `.c${i}{color:${n}}`).join('') }]);
  assert.deepEqual(Object.fromEntries(names.map((n, i) => [n, table.classes[`c${i}`][0][2].color])), swift);
  // and no second copy (the svg engine had brought its own): one file per runtime spells the names
  const holders = (dir: string): string[] => fs.readdirSync(runtime(dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? holders(`${dir}/${e.name}`) : /\.(swift|kt)$/.test(e.name) &&
      fs.readFileSync(runtime(`${dir}/${e.name}`), 'utf8').includes('lightgoldenrodyellow') ? [`${dir}/${e.name}`] : []);
  assert.deepEqual([...holders('ios/Runtime'), ...holders('android/runtime/kotlin')],
    ['ios/Runtime/Style/NNColorMath.swift', 'android/runtime/kotlin/dev/nextnative/style/NNColorMath.kt']);
});

// css-next-2: React inline styles are author text the runtimes parse themselves; every declaration of the
// inline-parity corpus must compute the same as the converter's class (InlineParity.swift, its Kotlin twin). The fixtures
// they read must be this converter's output.
test('inline-parity fixtures are current (table and cases)', () => {
  const read = (name: string) => JSON.parse(fs.readFileSync(fileURLToPath(new URL(`../../../ios/Tests/Style/fixtures/${name}.json`, import.meta.url)), 'utf8'));
  const regenerate = 'regenerate them: node --experimental-strip-types --no-warnings src/compiler/test/write-overlay-fixture.ts';
  assert.deepEqual(read('inline-parity'), JSON.parse(JSON.stringify(fixtureTable('inline-parity'))), regenerate);
  const cases = inlineParityCases();
  assert.deepEqual(read('inline-parity-cases'), cases, regenerate);
  assert.ok(cases.length > 400 && cases.filter((c) => c.warned).length < 30, `${cases.length} cases, ${cases.filter((c) => c.warned).length} warned`);
  // css-fix-3: React number values (`style={{gridRow: 2}}`), checked against what React DOM writes for them
  assert.ok(cases.filter((c) => typeof c.value === 'number').length >= 70, 'React number cases');
});

// wpt-style-attr-fix: a CSS-wide keyword alone on any property the converter knows (ua.ts KNOWN_PROPS and the
// inline-parity corpus's) is that keyword on keys the runtimes read (RUNTIME_KEYS): not a camel-case shorthand key they
// drop (`placeItems`, `listStyle`), not a template they parse as a value (`textShadow: {"$css": "inherit"}`); and a
// property one of whose corpus values types (`text-wrap: balance`) types its keywords too (ignored ones aside: `will-change` only makes a stacking context)
test('inherit / initial / unset on every known property: the keyword on runtime keys', () => {
  const corpus = fs.readFileSync(fileURLToPath(new URL('../test-fixtures/styles/inline-parity.css', import.meta.url)), 'utf8');
  const decls = [...corpus.matchAll(/\{\s*([a-z-]+)\s*:([^}]*)\}/g)].map((m) => [m[1], m[2].trim()]);
  const names = new Set([...KNOWN_PROPS, ...decls.map(([p]) => p)]);
  const typed = (css: string) => { const { table, warnings } = convertStyles([{ href: '/x.css', css: `.x { ${css} }` }]); return warnings.length ? {} : Object.assign({}, ...(table.classes.x ?? []).map((e) => e[2])); };
  const types = new Set(decls.filter(([p, v]) => !/^(inherit|initial|unset)$/i.test(v) && Object.keys(typed(`${p}: ${v}`)).length).map(([p]) => p));
  const bad: string[] = [];
  for (const kw of ['inherit', 'initial', 'unset']) {
    for (const p of [...names].sort()) {
      const props = typed(`${p}: ${kw}`);
      const want = (k: string, v: unknown) => v === kw || (kw === 'unset' && v === (INHERITED.includes(k) ? 'inherit' : 'initial'));
      const ok = Object.entries(props).every(([k, v]) => RUNTIME_KEYS.has(k) && want(k, v)) && (!types.has(p) || IGNORE_PROPS.has(p) || Object.keys(props).length > 0);
      if (!ok) bad.push(`${p}: ${kw} -> ${JSON.stringify(props)}`);
    }
  }
  assert.ok(names.size > 300 && types.size > 250, `${names.size} properties, ${types.size} typed`);
  assert.deepEqual(bad, []);
});

test('#id selectors, chains of combinators, :not(S), structural pseudo-classes, :nth-child(… of S), :lang()', () => {
  const css = '#a{color:#000001}.x#b{color:#000002}#c>.y{color:#000003}.z:not(#q){color:#000004}.k{color:#000005}#m.k{color:#000006}' +
    '.a>.b .c~.d{color:#000007}.e:not(.f):not(div){color:#000008}.e:not(.g .h){color:#000009}' +
    '.i:nth-last-child(2n+1):first-of-type:last-of-type:only-of-type:nth-of-type(3):nth-last-of-type(odd):empty{color:#00000a}' +
    'div:nth-child(even of .j, #k){color:#00000b}.l:not(:nth-last-child(1 of .m)){color:#00000c}.n:lang(en, "*-CH"){color:#00000d}' +
    ':root > .o{color:#00000e}#p .q #r{color:#00000f}.s:not(:hover){color:#000010}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const at = (k: string, i = 0) => table.classes[k][i].slice(2);
  // an id is the attribute condition [id=x] with an ID's specificity: `#m.k` beats `.k` and `.z:not(#q)` beats `.y`
  assert.deepEqual(table.tags['*'].filter((e) => e[2].color === '#000001')[0].slice(2), [{ color: '#000001' }, { a: [['id', '=', 'a']] }]);
  assert.deepEqual(at('x'), [{ color: '#000002' }, { a: [['id', '=', 'b']] }]);
  assert.deepEqual(at('y'), [{ color: '#000003' }, { r: ['>', { a: [['id', '=', 'c']] }] }]);
  assert.deepEqual(at('z'), [{ color: '#000004' }, { a: [['!id', '=', 'q']] }]);
  assert.deepEqual(table.classes.k.map((e) => e[2].color), ['#000005', '#000006']);
  assert.ok(table.classes.z[0][0] > table.classes.y[0][0] && table.classes.k[1][0] > table.classes.z[0][0], 'cascade order by specificity');
  // several combinators: the relation's compound carries the rest of the chain
  assert.deepEqual(at('d'), [{ color: '#000007' }, { r: ['~', { c: ['c'], r: [' ', { c: ['b'], r: ['>', { c: ['a'] }] }], q: '.a > .b .c' }] }]);
  assert.deepEqual(at('e', 0), [{ color: '#000008' }, { n: [{ c: ['f'] }, { t: 'div' }] }]);
  assert.deepEqual(at('e', 1), [{ color: '#000009' }, { n: [{ c: ['h'], r: [' ', { c: ['g'] }] }] }]);
  assert.deepEqual(at('i'), [{ color: '#00000a' }, { p: ['nth-last:2:1', 'nth-type:0:1', 'nth-last-type:0:1', 'only-type', 'nth-type:0:3', 'nth-last-type:2:1', 'empty'] }]);
  assert.deepEqual(table.tags.div.find((e) => e[2].color === '#00000b')?.[3], { o: [['nth:2:0', [{ c: ['j'] }, { a: [['id', '=', 'k']] }]]] });
  assert.deepEqual(at('l'), [{ color: '#00000c' }, { o: [['!nth-last:0:1', [{ c: ['m'] }]]] }]);
  assert.deepEqual(at('n'), [{ color: '#00000d' }, { p: ['lang:en,*-CH'] }]);
  assert.deepEqual(at('o'), [{ color: '#00000e' }, { r: ['>', { p: ['root'] }] }]);
  // a subject without class or type below an ancestor's class is filed under that class's descendants (not `*`)
  assert.deepEqual(table.descendants?.q.find((e) => e[2].color === '#00000f')?.[3], { a: [['id', '=', 'r']], r: [' ', { c: ['q'], r: [' ', { a: [['id', '=', 'p']] }] }] });
  // counters: the pairs as written (the runtime fills in the defaults); reversed() is not supported
  const counters = convertStyles([{ href: '/c.css', css: '.c{counter-reset:c 98 d;counter-increment:list-item -2;counter-set:x}.r{counter-reset:reversed(x)}.n{counter-reset:none}' }]);
  assert.deepEqual(counters.table.classes.c[0][2], { counterReset: 'c 98 d', counterIncrement: 'list-item -2', counterSet: 'x' });
  assert.deepEqual(counters.table.classes.n[0][2], { counterReset: 'none' });
  assert.deepEqual(counters.warnings.map((w) => w.replace(/ @.*$/, '')), ['[property] unsupported property counter-reset: reversed(x)']);
  // an invalid counter name (a CSS-wide keyword, none) invalidates the declaration, as browsers drop it
  const invalid = convertStyles([{ href: '/i.css', css: '.a:after{content:" is " counter(inherit)}.b{counter-increment:inherit 2}.c:after{content:counter(x, upper-roman)}' }]);
  assert.equal(invalid.table.classes.a?.[0]?.[2]?.content, undefined);
  assert.deepEqual(invalid.table.classes.c[0][2].content, [['counter', 'x', 'upper-roman']]);
  // @counter-style: its descriptors for the runtimes (Style/NNCounterStyle)
  const cs = convertStyles([{ href: '/s.css', css: `@counter-style my { system: fixed 3; symbols: "\\25E6" a 'b'; suffix: " "; additive-symbols: 10 X, 5 V; range: 1 10, 20 infinite; pad: 3 "0"; negative: "(" ")"; fallback: lower-roman; }
    @counter-style ext { system: extends decimal; prefix: "#"; } @counter-style img { system: cyclic; symbols: url(a.png); }` }]);
  assert.deepEqual(cs.table.counterStyles, {
    my: { system: 'fixed 3', symbols: ['\u25E6', 'a', 'b'], suffix: ' ', additive: [[10, 'X'], [5, 'V']], range: [[1, 10], [20, null]], pad: [3, '0'], negative: ['(', ')'], fallback: 'lower-roman' },
    ext: { system: 'extends decimal', prefix: '#' },
  });
  assert.deepEqual(cs.warnings.filter((w) => w.startsWith('[at-rule]')).map((w) => w.split(':')[0]), ['[at-rule] @counter-style img']);
  // revert-layer rolls back below its layer's normal declarations (also from !important, as Chrome), revert below every
  // author rule; a rule with one is not merged into the rule before it
  const rv = convertStyles([{ href: '/r.css', css: '@layer a,b;@layer a{.r{color:green}}@layer b{.r{color:red;color:revert-layer}.s{color:revert-layer!important}}.t{display:revert}' }]);
  const authorStart = Math.min(...Object.values(rv.table.classes).flat().map((e) => e[0]).filter((o) => o >= (rv.table.ua ?? 0)));
  assert.deepEqual(rv.table.classes.r.map((e) => e[2]), [{ color: '#008000' }, { color: `revert-layer:${rv.table.classes.r[1][0]}` }]);
  assert.deepEqual(rv.table.classes.s[0][2], { color: `revert-layer:${rv.table.classes.r[1][0]}` });
  assert.deepEqual(rv.table.classes.t[0][2], { display: `revert-layer:${authorStart}` });
  // :link / :any-link: an <a> or <area> with an href; :visited never matches (no history), quietly; :not(:visited) holds
  const links = convertStyles([{ href: '/l.css', css: 'a:link{color:#000011}a:visited{color:#000012}.v:not(:visited){color:#000013}:any-link{color:#000014}' }]);
  assert.deepEqual(links.table.tags.a.filter((e) => e[3] && !isDeepStrictEqual(e[2].color, UA_LINK) && e[2].color !== 'inherit').map((e) => e.slice(2)), [[{ color: '#000011' }, { p: ['link'] }]]);
  assert.deepEqual(links.table.classes.v[0].slice(2), [{ color: '#000013' }]);
  assert.deepEqual(links.table.tags['*'].find((e) => e[2].color === '#000014')?.[3], { p: ['link'] });
  assert.deepEqual(links.warnings, []);
  // ::first-letter: entries with the first-letter atom (::first-line is still dropped quietly)
  const fl = convertStyles([{ href: '/f.css', css: 'p::first-letter{color:green;font-size:2em}.x::first-line{color:red}' }]);
  assert.deepEqual(fl.table.tags.p.find((e) => e[1] === 'first-letter')?.[2], { color: '#008000', fontSize: '2em' });
  assert.deepEqual(fl.warnings, []);
  // `all`: every native property takes the keyword (unset: inherit or initial); a later shorthand of the rule wins over
  // the longhands it set (the runtime expands shorthands first)
  const all = convertStyles([{ href: '/a.css', css: '.u{all:unset;margin:4px;color:red}.i{all:initial}' }]);
  const u = all.table.classes.u[0][2];
  assert.deepEqual([u.display, u.fontSize, u.margin, u.marginTop, u.color, u.paddingTop], ['initial', 'inherit', 4, undefined, '#ff0000', 'initial']);
  assert.equal(all.table.classes.i[0][2].color, 'initial');
  assert.deepEqual(all.warnings, []);
  // a state alone inside :not() is a negated state atom (wpt-cascade-2): restyled when the state changes, as `:hover`
  assert.deepEqual(table.classes.s?.find((e) => e[2].color === '#000010')?.[1], '!hover');
  assert.deepEqual(warnings, []);
});

// the UA's link colour: LinkText, a light-dark template (html-elements-3)
const UA_LINK = { $css: 'light-dark(#0000ee, #9e9eff)' } as unknown as string;
test('corpus-gaps-3: :not(:where(X)) has no specificity (Tailwind Typography); the UA link style is for links only', () => {
  // `.prose :where(p):not(:where([class~=not-prose], …))` is (0,1,0): `.pw p` (0,1,1) wins, as in Chrome (MAIN counted the
  // attribute: (0,2,0) won)
  const css = '.prose :where(p):not(:where([class~=not-prose],[class~=not-prose] *)){margin-top:20px}.pw p{margin-top:0}';
  const { table } = convertStyles([{ href: '/x.css', css }]);
  const order = (decl: (d: Record<string, unknown>) => boolean) => table.tags.p.find((e) => decl(e[2]))![0];
  assert.ok(order((d) => d.marginTop === 0) > order((d) => d.marginTop === 20), 'the prose rule sorts below .pw p');
  // an <a> without href is not a link (HTML's rendering: `:any-link`, i.e. `a[href]`, is blue and underlined): it
  // inherits its color. An attribute condition, not `:any-link`: a pseudo-class makes every link restyle with its siblings
  const ua = convertStyles([]).table;
  assert.deepEqual(ua.tags.a.filter((e) => isDeepStrictEqual(e[2].color, UA_LINK)).map((e) => e[3]), [{ a: [['href']] }]);
  // wpt-svg-content: HTML's UA sheet is for HTML elements (html.css's default namespace): an SVG <a> is neither blue nor
  // underlined (WPT svg/text/reftests/opacity); the SVG link restates the defaults, author rules still win
  const svgLink = ua.tags.a.find((e) => e[2].textDecorationLine === 'none');
  assert.deepEqual(svgLink?.[3], { a: [['href']], r: [' ', { t: 'svg' }] });
  assert.ok(svgLink![0] > ua.tags.a.find((e) => isDeepStrictEqual(e[2].color, UA_LINK))![0], 'the SVG link rule sorts above the HTML link rule');
});

test('corpus-cascade-themes: ancestor-class rules, several relations, :has(A, B), @supports/media evaluation, runtime root vars', () => {
  // `.x *` and Tailwind 4's `**:` variants are filed under the ancestor's class; dark: next to another relation keeps both
  const sel = convertStyles([{ href: '/s.css', css: '.katex *{color:#000001}:is(.\\*\\*\\:h-4 *)[data-slot=sep]{height:16px}' +
    '[data-slot=tip] .x:is(.dark *){color:#000002}.h:has(>a,>button){color:#000003}.n:not(:has(>a,>button)){color:#000004}' }]);
  assert.deepEqual(sel.warnings, []);
  assert.deepEqual(sel.table.descendants?.katex[0].slice(2), [{ color: '#000001' }, { r: [' ', { c: ['katex'] }] }]);
  assert.deepEqual(sel.table.descendants?.['**:h-4'][0].slice(2), [{ height: 16 }, { a: [['data-slot', '=', 'sep']], r: [' ', { c: ['**:h-4'] }] }]);
  assert.deepEqual(sel.table.classes.x[0][3], { r: [[' ', { a: [['data-slot', '=', 'tip']] }], [' ', { c: ['dark'] }]] });
  assert.deepEqual(sel.table.classes.h.map((e) => e[3]), [{ h: ['>', { t: 'a', q: 'a' }] }, { h: ['>', { t: 'button', q: 'button' }] }]);
  assert.deepEqual(sel.table.classes.n[0][3], { h: [['!>', { t: 'a', q: 'a' }], ['!>', { t: 'button', q: 'button' }]] });
  assert.deepEqual(sel.table.classes.katex, [], 'the ancestor class is known');
  // @supports as Chrome answers it (WPT css-conditional): one valid declaration, !important allowed, selector() without
  // unknown pseudos or undeclared namespaces, at-rule(), font-format(), font-tech()
  const supports = (cond: string, ns = '') => convertStyles([{ href: '/c.css', css: `${ns}.k{color:red}@supports ${cond}{.k{color:green}}` }])
    .table.classes.k.some((e) => e[2].color === '#008000');
  for (const [cond, want] of [['(margin: )', false], ['(margin: 0;)', false], ['(margin: 0 or padding: 0)', false], ['(background: url(x.png))', true],
    ['(color: green !important)', true], ['(display: foo)', false], ['(width: calc-size(auto, size))', true], ['(color: color-mix(in lab, red, red))', true],
    ['(background-image: linear-gradient(in lab, red, red))', true], ['selector(::before)', true], ['selector(:is(:foo, .a))', false], ['selector(div, div)', false],
    ['selector(input::details-content)', true], ['at-rule(@media)', true], ['at-rule(@foo)', false], ['font-format(woff2)', true],
    ['font-format("woff")', false], ['font-tech(color-COLRv0)', true], ['font-tech(features-opentype color-COLRv1)', false]] as const) {
    assert.equal(supports(cond), want, cond);
  }
  // declarations lightningcss leaves untyped that Chrome supports: env() (read like var()), CSS-wide keywords, subgrid
  for (const [cond, want] of [['(padding-bottom: env(safe-area-inset-bottom))', true], ['(padding: max(env(safe-area-inset-bottom), 1rem))', true],
    ['(padding-top: env(safe-area-inset-top, 20px))', true], ['(grid-template-columns: subgrid)', true], ['(grid-template-rows: subgrid [a] [b])', true],
    ['(display: grid) and (grid-template-rows: subgrid)', true], ['(color: inherit)', true], ['(color: initial)', true], ['(display: unset)', true],
    ['(margin: revert)', true], ['(width: inherit)', true], ['(display: revert-layer)', true], ['(display: inherit block)', false],
    ['(grid-template-columns: subgrid 1fr)', false], ['(foo: env(x))', false]] as const) {
    assert.equal(supports(cond), want, cond);
  }
  const ns = '@namespace x "http://www.w3.org/1999/xlink";@supports (color: red) {}@namespace y "http://www.w3.org/1999/xlink";';
  assert.deepEqual([supports('selector(x|a)', ns), supports('selector(y|a)', ns)], [true, false], 'a @namespace after other rules is invalid');
  // media types: the app is on a screen
  const media = (q: string) => convertStyles([{ href: '/m.css', css: `.k{color:red}@media ${q}{.k{color:green}}` }]).table.classes.k.some((e) => e[2].color === '#008000');
  assert.deepEqual(['all', 'not unknown', 'unknown', 'not all', 'print', 'not print'].map(media), [true, true, false, false, false, true]);
  // root vars: a class overriding one (next/font on <body>) makes reads runtime templates; a root var reading a class
  // var is kept as text for <html>; `font-family: inherit` is the keyword
  const vars = convertStyles([{ href: '/v.css', css: ':root{--font-sans:system-ui;--d:var(--fc)}.v_variable{--font-sans:"Geist"}.fc_variable{--fc:Georgia}' +
    '.font-sans{font-family:var(--font-sans)}html{font-family:var(--d,Arial)}button{font-family:inherit}' }]);
  assert.deepEqual(vars.table.classes['font-sans'][0][2], { fontFamily: { $css: 'var(--font-sans)' } });
  assert.deepEqual([vars.table.vars.light['--d'], vars.table.vars.light['--fc']], ['var(--fc)', undefined]);
  assert.deepEqual(vars.table.tags.html.at(-1)?.[2], { fontFamily: { $css: 'var(--d,Arial)' } });
  assert.equal(vars.table.tags.button.at(-1)?.[2].fontFamily, 'inherit');
  // the default fixed font's 13 px is the bare generic's only (Blink, WebKit): normalize.css's `monospace, monospace`,
  // `monospace, serif` and an uninstalled family before it keep the font at 16 px, so they stay lists
  const mono = convertStyles([{ href: '/mono.css', css: '.a{font-family:monospace}.b{font-family:monospace,monospace}.c{font-family:monospace,serif}' +
    '.d{font-family:Consolas,monospace}.e{font:12px monospace,monospace}.f{font-family:Menlo,monospace}' }]).table.classes;
  assert.deepEqual(['a', 'b', 'c', 'd', 'f'].map((k) => mono[k][0][2].fontFamily), ['monospace', 'monospace,monospace', 'monospace,monospace',
    'monospace,monospace', 'Menlo,monospace']);
  assert.equal(mono.e[0][2].fontFamily, 'monospace,monospace');
  // the generic serif stays a keyword of its own (its CJK fallback under a content language is the language's serif
  // face, a named Times' the standard one: Chrome's per-script fonts; wpt-text-5-resume fix)
  const serif = convertStyles([{ href: '/serif.css', css: '.a{font-family:serif}.b{font-family:Georgia,serif}' +
    '.c{font-family:Georgia,"Times New Roman",serif}.d{font-family:"Times New Roman"}' }]).table.classes;
  assert.deepEqual(['a', 'b', 'c', 'd'].map((k) => serif[k][0][2].fontFamily), ['serif', 'Georgia,serif', 'Georgia,Times New Roman,serif',
    'Times New Roman']);
  // the browsers' default font (`-webkit-standard`, the UA's <html> family and the initial one): `standard`, which the
  // runtimes resolve per content language (wpt-text-7); a source that cannot load (an empty data: URI) is skipped
  const std = convertStyles([{ href: '/std.css', css: '.a{font-family:-webkit-standard}.b{font-family:initial}' +
    '@font-face{font-family:W;src:url("data:,") format("woff2"),url(/w.woff) format("woff")}.c{font-family:W}' }]).table;
  assert.deepEqual(['a', 'b'].map((k) => std.classes[k][0][2].fontFamily), ['standard', 'initial']);
  assert.deepEqual(std.fonts.W.faces[0].files.map((f) => f.url), ['/w.woff']);
  // default-font: a stack with nothing available (an unknown name alone, uninstalled names) keeps its names, which each
  // runtime draws in its browser's fallback font (Times New Roman in Mobile Safari, Roboto in Chrome on Android); the
  // generic sans-serif is its own keyword (Helvetica in Mobile Safari, not system-ui's SF), a trailing one after a named
  // family the implied fallback as before; Apple's ui-serif / ui-monospace / ui-rounded do not end the list (Chrome on
  // Android skips them); `:host` matches nothing (preflight's `html, :host` is <html>'s at (0,0,1))
  const dfc = convertStyles([{ href: '/df.css', css: '.a{font-family:Foo}.b{font-family:"Foo Bar",Baz}.c{font-family:sans-serif}' +
    '.d{font-family:Foo,sans-serif}.e{font-family:Arial,Helvetica,sans-serif}.f{font-family:system-ui}.g{font-family:ui-sans-serif,system-ui,sans-serif}' +
    '.h{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,"Liberation Mono","Courier New",monospace}.i{font-family:ui-serif}' +
    '@layer base{html,:host{font-family:system-ui;line-height:1.5}}:root,:host{--v:1px}@layer base{html{font-family:var(--font-mono)}}' }]).table;
  const df = dfc.classes;
  assert.deepEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((k) => df[k][0][2].fontFamily),
    ['Foo', 'Foo Bar,Baz', 'sans-serif', 'sans-serif', 'Arial,Helvetica', 'system', 'system', 'system-mono,Menlo,Monaco,Consolas,Liberation Mono,Courier New,monospace', 'system-serif']);
  // default-font fix: after an Apple-only generic, names iOS lacks are kept for Android's font map (fonts.xml's `monaco`
  // is monospace in Chrome on Android, not Courier New); before one, still dropped (iOS would reach them)
  assert.equal(convertStyles([{ href: '/m.css', css: '.m{font-family:Monaco,ui-monospace,Consolas,monospace}' }]).table.classes.m[0][2].fontFamily,
    'system-mono,Consolas,monospace');
  assert.equal(dfc.tags[':root'], undefined);
  assert.deepEqual(dfc.tags.html.at(-1)?.[2].fontFamily, { $css: 'var(--font-mono)' });
  assert.equal(dfc.vars.light['--v'], 1);
  // the font and text-decoration shorthands reading such a var: runtime templates the runtimes expand after substitution
  const sh = convertStyles([{ href: '/f.css', css: ':root{--v:Georgia;--c:red}.ovr{--v:Courier;--c:blue}.k{font:14px/1.5 var(--v)}.u{text-decoration:underline var(--c)}' }]);
  assert.deepEqual(sh.warnings, []);
  assert.deepEqual([sh.table.classes.k[0][2], sh.table.classes.u[0][2]], [{ font: { $css: '14px/1.5 var(--v)' } }, { textDecoration: { $css: 'underline var(--c)' } }]);
  // a shorthand the runtimes do not expand keeps what the build knows: :root's value (as before such vars were runtime)
  const pl = convertStyles([{ href: '/p.css', css: ':root{--p:center}.ovr{--p:start}.k{place-items:var(--p)}' }]);
  assert.deepEqual(pl.table.classes.k[0][2], { alignItems: 'center', justifyItems: 'center' });
});

test('floats: float and clear keep their keywords (logical ones too); an invalid value warns', () => {
  const css = '.a{float:left;clear:both}.b{float:inline-end;clear:inline-start}.c{float:right;clear:none}.d{float:initial}.e{float:top}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...(table.classes[c] ?? []).map((e) => e[2]));
  assert.deepEqual([props('a').float, props('a').clear], ['left', 'both']);
  assert.deepEqual([props('b').float, props('b').clear], ['inline-end', 'inline-start']);
  assert.deepEqual([props('c').float, props('c').clear], ['right', 'none']);
  assert.equal(props('d').float, 'initial'); // a CSS-wide keyword (the runtimes' initial float, none)
  assert.equal(props('e').float, undefined);
  assert.deepEqual(warnings.map(String).filter((w) => /float/.test(w)).length, 1, JSON.stringify(warnings));
});

test('margin-trim: the trimmed sides as written; an invalid value warns', () => {
  const css = '.a{margin-trim:block}.b{margin-trim:block-start  inline-end}.c{margin-trim:none}.d{margin-trim:block none}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...(table.classes[c] ?? []).map((e) => e[2]));
  assert.deepEqual([props('a').marginTrim, props('b').marginTrim, props('c').marginTrim, props('d').marginTrim], ['block', 'block-start inline-end', 'none', undefined]);
  assert.equal(warnings.map(String).filter((w) => /margin-trim/.test(w)).length, 1, JSON.stringify(warnings));
});

test('wpt-cascade-2: nesting with relations, layer order, custom properties at computed time, attribute flags, :dir()', () => {
  const css = '.Link{text-decoration:underline;.Arrow{opacity:0}}.Code{color:blue;p &[data-inline]{letter-spacing:2px}}' +
    '.a .b{.d &{color:#000001}> .c{color:#000002}}' +
    '@layer x{@layer y{.nl{color:#000003}}.nl{color:#000004}}' +
    '.vu{--u:unset;color:var(--u,#000005)}.vc{--c:var(--c,red);color:var(--c,#000006)}.vb{color:red;--d:10px;color:var(--d)}' +
    '[data-k="AbC" i]{color:#000007}.s:dir(rtl){color:#000008}.np:not(:has(:is(.p,.q))){color:#000009}' +
    '.bg{background-color:red;background:revert-layer}' +
    '.vr{--r:revert;color:var(--r,#00000a)}@layer l1{.vl{--r:green}}@layer l2{.vl{--r:revert-layer}}' +
    ':root{--rg:#00000b}.rk{--rg:inherit;color:var(--rg)}';
  const { table, warnings } = convertStyles([{ href: '/c2.css', css }]);
  const c = table.classes as Record<string, unknown[][]>;
  // `&` spliced into a one-compound parent; a complex parent is :is(parent): its relation stays its own element
  assert.deepEqual(c.Arrow[0][3], { r: [' ', { c: ['Link'] }] });
  assert.deepEqual(c.Code[1][3], { a: [['data-inline']], r: [' ', { t: 'p' }] });
  assert.deepEqual(c.b.find((e) => (e[2] as Record<string, unknown>).color === '#000001')?.[3], { r: [[' ', { c: ['d'] }], [' ', { c: ['a'] }]] });
  assert.deepEqual(c.c[0][3], { r: ['>', { c: ['b'], r: [' ', { c: ['a'] }] }] });
  // a layer's own rules come after its sublayers'
  assert.deepEqual(c.nl.map((e) => (e[2] as Record<string, unknown>).color), ['#000003', '#000004']);
  // `--u: unset` has no inherited value: the fallback; a cycle is invalid: the fallback; an invalid substitution: unset
  assert.equal((c.vu[0][2] as Record<string, unknown>).color, '#000005');
  assert.equal((c.vc[0][2] as Record<string, unknown>).color, '#000006');
  assert.equal((c.vb[0][2] as Record<string, unknown>).color, 'inherit');
  assert.equal(table.vars?.light?.['--u'], undefined); // a keyword is never a global value
  assert.deepEqual((table.tags as Record<string, unknown[][]>)['*'].find((e) => (e[2] as Record<string, unknown>).color === '#000007')?.[3], { a: [['data-k', '=', 'AbC', 'i']] });
  assert.deepEqual(c.s[0][3], { p: ['dir:rtl'] });
  assert.deepEqual(c.np[0][3], { h: [['! ', { c: ['p'], q: '.p' }], ['! ', { c: ['q'], q: '.q' }]] });
  // a later background shorthand replaces the rule's longhands
  assert.match(String((c.bg[0][2] as Record<string, unknown>).background), /^revert-layer:\d+$/);
  assert.equal(Object.keys(c.bg[0][2] as object).length, 1);
  // a custom property's revert stays a keyword (the runtime inherits: the user agent sets none); its revert-layer rolls
  // back to the earlier layers' entries, as another property's
  assert.equal((c.vr[0][2] as Record<string, unknown>)['--r'], 'revert');
  assert.equal((c.vl[1][2] as Record<string, unknown>)['--r'], `revert-layer:${c.vl[1][0]}`);
  // a :root var only `--a: inherit` (unset, revert…) overrides is :root's value there: resolved at build time
  assert.equal((c.rk[0][2] as Record<string, unknown>).color, '#00000b');
  assert.deepEqual(warnings.filter((w) => !w.startsWith('[unparsed] could not type color: 10px')), []);
});

test('@property with an <angle>, <time> or <resolution> initial value: var() reads it (shadcn-v4 shimmer `calc(90deg + var(--shimmer-angle))`)', () => {
  const css = '@property --shimmer-angle{syntax:"<angle>";inherits:true;initial-value:20deg}@property --t{syntax:"<time>";inherits:false;initial-value:2s}' +
    '@property --r{syntax:"<resolution>";inherits:false;initial-value:2dppx}' +
    '.sh{background-image:linear-gradient(calc(90deg + var(--shimmer-angle)),red,blue)}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = Object.assign({}, ...table.classes['sh'].map((e) => e[2]));
  assert.deepEqual(props.backgroundImage, { $css: 'linear-gradient(calc(90deg + 20deg),#ff0000,#0000ff)' });
  assert.deepEqual(warnings, []);
});

test('wpt-cascade-3: light-dark() and system colors per element, color-scheme, scrollbars, !important order, selector flags', () => {
  const css = '.a{color-scheme:dark light;color:light-dark(#010101,#020202)}.b{color:light-dark(#030303,#030303)}' +
    '.c{color:CanvasText;background:Canvas;color:GrayText}.d{border-top-color:light-dark(var(--x),blue)}' +
    ':root{--ld:light-dark(#050505,#060606)}.e{scrollbar-width:none}.f::-webkit-scrollbar{display:none}' +
    '.g::-webkit-scrollbar-thumb{background:red}.h,.i::-webkit-scrollbar{width:0}::-webkit-scrollbar{display:none}' +
    '.j{padding:1px!important}.k{margin:1px}.sf[data-s=b s]{color:red}:scope{--sc:#070707}';
  const { table, warnings } = convertStyles([{ href: '/c3.css', css }]);
  const c = table.classes as Record<string, unknown[][]>;
  const props = (k: string, i = 0) => c[k][i][2] as Record<string, unknown>;
  // both sides as a runtime template (resolved by the element's used scheme), one color when they agree
  assert.deepEqual(props('a'), { colorScheme: 'light dark', color: { $css: 'light-dark(#010101, #020202)' } });
  assert.equal(props('b').color, '#030303');
  assert.deepEqual(props('c').backgroundColor, { $css: 'light-dark(#ffffff, #121212)' });
  assert.equal(props('c').color, '#808080'); // GrayText is the same in both schemes
  assert.deepEqual(props('d').borderTopColor, { $css: 'light-dark(var(--x), #0000ff)' });
  assert.equal(table.vars?.light?.['--ld'], 'light-dark(#050505, #060606)');
  // scrollbar-width; ::-webkit-scrollbar and -thumb rules filed on their element (the runtimes decide: hidesScrollbars),
  // other parts ignored quietly
  assert.equal(props('e').scrollbarWidth, 'none');
  assert.deepEqual(props('f'), { webkitScrollbar: 'custom', webkitScrollbarDisplay: 'none' });
  assert.deepEqual(props('g'), { webkitScrollbarThumb: 'visible' });
  assert.deepEqual(props('i'), { webkitScrollbar: 'custom' });
  assert.deepEqual(props('h'), { width: 0 });
  assert.ok((table.tags as Record<string, unknown[][]>)['*'].some((e) => (e[2] as Record<string, unknown>).webkitScrollbarDisplay === 'none'));
  // the author's !important entries close the order: above the style attribute and running animations
  assert.equal(table.important, c.j[0][0]);
  assert.ok((c.k[0][0] as number) < (table.important as number));
  // `[a=b s]`: dropped, as Chrome 156; `:scope` without @scope is :root
  assert.ok(!warnings.some((w) => w.includes('flag s'))); // quiet: Chrome drops it too
  assert.equal(c.sf, undefined);
  assert.equal(table.vars?.light?.['--sc'], '#070707');
  assert.ok(!warnings.some((w) => w.includes('webkit-scrollbar') || w.includes('color-scheme')), warnings.join('\n'));
});

test('wpt-cascade-3 fix: ::-webkit-scrollbar rules hide nothing by themselves; a painted thumb and scrollbar-width/-color stay', () => {
  // chatbot's global bar with a painted thumb (Chrome draws a 4px thumb), tailadmin's .custom-scrollbar, shadcn-admin's
  // two classes; `.box`: an explicit scrollbar-width turns the ::-webkit-scrollbar rule off in Chrome (121+)
  const css = '::-webkit-scrollbar{width:4px;height:4px}::-webkit-scrollbar-track{background:0 0}' +
    '::-webkit-scrollbar-thumb{background:#0000001f;border-radius:9999px}::-webkit-scrollbar-thumb:hover{background:#00000040}' +
    '.custom-scrollbar::-webkit-scrollbar{width:6px}.custom-scrollbar::-webkit-scrollbar-thumb{background-color:var(--g,#eee)}' +
    '.w1::-webkit-scrollbar{width:4px}.bgb::-webkit-scrollbar-thumb{background-color:#e5e5e5}' +
    '.box{scrollbar-width:thin}.box::-webkit-scrollbar{width:8px}.sc{scrollbar-color:red blue}' +
    '.tr::-webkit-scrollbar-thumb{background:0 0}.u::-webkit-scrollbar{display:none!important}.lone::-webkit-scrollbar-thumb{background-image:none}';
  const { table, warnings } = convertStyles([{ href: '/sb.css', css }]);
  const c = table.classes as Record<string, unknown[][]>;
  const entries = (k: string) => c[k].map((e) => e[2] as Record<string, unknown>);
  const all = Object.values({ ...table.classes, ...table.tags } as Record<string, unknown[][]>).flat().map((e) => e[2] as Record<string, unknown>);
  assert.ok(!all.some((p) => p.scrollbarWidth === 'none'), 'no rule here hides scrollbars by itself');
  const star = (table.tags as Record<string, unknown[][]>)['*'].map((e) => e[2] as Record<string, unknown>);
  assert.ok(star.some((p) => p.webkitScrollbar === 'custom' && p.webkitScrollbarThumb === 'visible'));
  assert.deepEqual(entries('custom-scrollbar'), [{ webkitScrollbar: 'custom', webkitScrollbarThumb: 'visible' }]);
  assert.deepEqual(entries('w1'), [{ webkitScrollbar: 'custom' }]);
  assert.deepEqual(entries('bgb'), [{ webkitScrollbarThumb: 'visible' }]);
  assert.deepEqual(entries('box'), [{ scrollbarWidth: 'thin', webkitScrollbar: 'custom' }]);
  assert.deepEqual(entries('sc'), [{ scrollbarColor: 'custom' }]);
  assert.deepEqual(entries('tr'), [{ webkitScrollbarThumb: 'none' }]);
  // `display: none !important` stays important (the rule's other declarations are not)
  assert.deepEqual(entries('u'), [{ webkitScrollbar: 'custom' }, { webkitScrollbarDisplay: 'none' }]);
  assert.ok((c.u[1][0] as number) >= (table.important as number));
  assert.equal(c.lone, undefined); // background-image: none paints nothing: no entry
  assert.deepEqual(warnings, []);
  assert.ok((table.inherited as string[]).includes('scrollbarColor'));
});

test('route-scoped-css: a route-scoped sheet\'s entries carry its index; its root vars are <html> entries; global entries unchanged', () => {
  const globals = ':root{--g:red}.scoped{background:var(--scope-bg,#eee);padding:16px}body{margin:0}';
  const plain = convertStyles([{ href: '/_next/static/chunks/g.css', css: globals }]).table;
  const { table, warnings } = convertStyles([
    { href: '/_next/static/chunks/g.css', css: globals },
    { href: '/_next/static/chunks/a.css?dpl=x', css: ':root{--scope-bg:#fecaca;--own:#00f}.a{color:red}.own{color:var(--own)}', scope: 'route' },
    { href: '/_next/static/chunks/b.css', css: ':root{--scope-bg:#bbf7d0}@media (prefers-color-scheme:dark){:root{--scope-bg:#111}}body{margin:4px}', scope: 'root' },
  ]);
  assert.deepEqual(warnings, []);
  assert.deepEqual(table.sheets, ['static/chunks/a.css', 'static/chunks/b.css']);
  assert.deepEqual(table.rootSheets, [1]);
  const tags = table.tags as Record<string, unknown[][]>;
  // the scoped root vars: <html> (:root) entries of their sheets, never the global env
  assert.equal((table.vars.light as Record<string, unknown>)['--scope-bg'], undefined);
  assert.deepEqual(tags[':root'].map((e) => [e[1], (e[2] as Record<string, unknown>)['--scope-bg'], e[3], e[4]]),
    [['', '#fecaca', null, 0], ['', '#bbf7d0', null, 1], ['dark', '#111111', null, 1]]);
  assert.deepEqual((table.classes as Record<string, unknown[][]>).a.map((e) => e.slice(1)), [['', { color: '#ff0000' }, null, 0]]);
  // a var only its own sheet sets and reads stays global (resolved at build time, as on MAIN)
  assert.equal((table.vars.light as Record<string, unknown>)['--own'], '#0000ff');
  assert.deepEqual((table.classes as Record<string, unknown[][]>).own.map((e) => e.slice(1)), [['', { color: '#0000ff' }, null, 0]]);
  assert.deepEqual(tags.body.at(-1)!.slice(1), ['', { margin: 4 }, null, 1]);
  // the var the scoped sheets set is resolved per element (a template), the global entries keep their shape
  assert.deepEqual((table.classes as Record<string, unknown[][]>).scoped[0].length, 3);
  assert.deepEqual(plain.sheets, undefined);
  assert.equal(plain.groups, undefined);
  // the cascade groups: ascending first orders; the two scoped :root entries share one (only source order separates them)
  const groups = table.groups!;
  assert.ok(groups[0] === 0 && groups.every((g, i) => i === 0 || g > groups[i - 1]));
  const groupOf = (o: number) => groups.filter((g) => g <= o).length;
  assert.equal(groupOf(tags[':root'][0][0] as number), groupOf(tags[':root'][1][0] as number));
  assert.deepEqual(plain.tags.body, tags.body.slice(0, -1));
});

test('route-scoped-css: sheetScopes reads the manifests: root layouts\' shared sheets global, the others root or route', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-scopes-'));
  const write = (rel: string, route: string, css: Record<string, string[]>) => {
    const file = path.join(dir, '.next/server/app', rel, 'page_client-reference-manifest.js');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const entryCSSFiles = Object.fromEntries(Object.entries(css).map(([k, v]) => [k, v.map((p) => ({ path: p, inlined: false }))]));
    fs.writeFileSync(file, `globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});globalThis.__RSC_MANIFEST[${JSON.stringify(route)}] = ${JSON.stringify({ clientModules: {}, entryCSSFiles })};`);
  };
  try {
    // two root layouts ((docs), (site)) sharing g.css; (docs)/x has its own layout sheet; a page's CSS module; Next's builtin
    write('(docs)/x', '/(docs)/x/page', { '[project]/app/(docs)/layout': ['static/chunks/g.css', 'static/chunks/d.css'],
      '[project]/app/(docs)/x/layout': ['static/chunks/g.css', 'static/chunks/d.css', 'static/chunks/x.css'],
      '[project]/app/(docs)/x/page': ['static/chunks/m.css'], '[project]/node_modules/next/dist/client/components/builtin/global-error': ['static/chunks/g.css'] });
    write('(site)', '/(site)/page', { '[project]/app/(site)/layout': ['static/chunks/g.css', 'static/chunks/s.css'], '[project]/app/(site)/page': [] });
    // a third root layout without CSS changes nothing
    write('(private)', '/(private)/page', { '[project]/app/(private)/layout': [], '[project]/app/(private)/page': [] });
    assert.deepEqual(Object.fromEntries(sheetScopes(dir)), { 'static/chunks/d.css': 'root', 'static/chunks/x.css': 'route', 'static/chunks/m.css': 'route', 'static/chunks/s.css': 'root' });
    // one root layout: its sheets are global
    fs.rmSync(path.join(dir, '.next/server/app/(site)'), { recursive: true });
    assert.deepEqual(Object.fromEntries(sheetScopes(dir)), { 'static/chunks/x.css': 'route', 'static/chunks/m.css': 'route' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('npm-sample-3: the CSS of next/dynamic imports (react-loadable-manifest.json) is in the release build\'s sheets, after the entry CSS', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-loadable-'));
  try {
    const page = path.join(dir, '.next/server/app/p/map/page');
    fs.mkdirSync(page, { recursive: true });
    fs.writeFileSync(path.join(page + '_client-reference-manifest.js'), `globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});globalThis.__RSC_MANIFEST["/p/map/page"] = ${JSON.stringify({ clientModules: {}, entryCSSFiles: { '[project]/app/layout': [{ path: 'static/chunks/g.css', inlined: false }] } })};`);
    // react-leaflet's map behind dynamic(() => import("../lib/leaflet-map"), { ssr: false }): its chunks, leaflet.css's among them
    fs.writeFileSync(path.join(page, 'react-loadable-manifest.json'), JSON.stringify({ 501202: { id: 501202, files: ['static/chunks/m.js', 'static/chunks/leaflet.css'] } }));
    assert.deepEqual(manifestCssHrefs(dir), ['/_next/static/chunks/g.css', '/_next/static/chunks/leaflet.css']);
    // a webpack build's single manifest in .next
    fs.writeFileSync(path.join(dir, '.next/react-loadable-manifest.json'), JSON.stringify({ 'components/x.tsx -> ../lib/y': { id: 7, files: ['static/chunks/7.js', 'static/css/7.css'] } }));
    assert.deepEqual(loadableCssFiles(dir), ['static/css/7.css', 'static/chunks/leaflet.css']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// npm-sample-3 fix (the skeptic's repro): a next/dynamic import's CSS (h1 { color: red }) was a global sheet, styling every
// route natively, where Chrome 157 never loads it on a cold load of a route without the import: it is route-scoped now,
// applied once a shown payload has the chunks of a page that loads it (its own entry JS: the page segment's <script>s)
test('npm-sample-3: next/dynamic CSS is route-scoped to the pages that load it (sheetChunks)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-loadable-scope-'));
  const write = (route: string, js: Record<string, string[]>, loadable?: string[]) => {
    const base = path.join(dir, '.next/server/app', route.slice(0, -'/page'.length), 'page');
    fs.mkdirSync(base, { recursive: true });
    const entryCSSFiles = Object.fromEntries(Object.keys(js).map((k) => [k, k.endsWith('/layout') || k.endsWith('/page') ? [{ path: 'static/chunks/g.css', inlined: false }] : []]));
    fs.writeFileSync(base + '_client-reference-manifest.js', `globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});globalThis.__RSC_MANIFEST[${JSON.stringify(route)}] = ${JSON.stringify({ clientModules: {}, entryCSSFiles, entryJSFiles: js })};`);
    fs.writeFileSync(path.join(base, 'react-loadable-manifest.json'), JSON.stringify(loadable ? { 26213: { id: 26213, files: loadable } } : {}));
  };
  const LAYOUT = { '[project]/app/layout': ['static/chunks/r.js'], '[project]/node_modules/next/dist/client/components/builtin/global-error': ['static/chunks/r.js'] };
  try {
    write('/page', { ...LAYOUT, '[project]/app/page': ['static/chunks/r.js'] });
    write('/dyn/page', { ...LAYOUT, '[project]/app/dyn/page': ['static/chunks/r.js', 'static/chunks/d.js'] }, ['static/chunks/x.css', 'static/chunks/y.js']);
    write('/other/page', { ...LAYOUT, '[project]/app/other/page': ['static/chunks/r.js', 'static/chunks/o.js'] }, ['static/chunks/x.css']);
    // a page with no chunk of its own to tell it by: its import's sheet stays global
    write('/bare/page', { ...LAYOUT, '[project]/app/bare/page': ['static/chunks/r.js'] }, ['static/chunks/s.css']);
    const chunks = path.join(dir, '.next/static/chunks');
    fs.mkdirSync(chunks, { recursive: true });
    fs.writeFileSync(path.join(chunks, 'g.css'), '.g { color: rgb(0, 0, 255); }');
    fs.writeFileSync(path.join(chunks, 'x.css'), 'h1 { color: rgb(255, 0, 0); } .probe-p { background-color: rgb(255, 255, 0); }');
    fs.writeFileSync(path.join(chunks, 's.css'), 'h2 { color: rgb(0, 128, 0); }');
    assert.deepEqual(Object.fromEntries(loadableSheets(dir)), { 'static/chunks/x.css': [['static/chunks/d.js'], ['static/chunks/o.js']], 'static/chunks/s.css': null });
    assert.deepEqual(Object.fromEntries(sheetScopes(dir, loadableSheets(dir))), { 'static/chunks/x.css': 'route' });
    const outDir = path.join(dir, 'out');
    fs.mkdirSync(outDir);
    await bundleStyles({ projectDir: dir, outDir, hrefs: manifestCssHrefs(dir), release: true, platform: 'android' });
    const table: StyleTable = JSON.parse(fs.readFileSync(path.join(outDir, 'styles.json'), 'utf8'));
    assert.deepEqual(table.sheets, ['static/chunks/x.css']);
    assert.deepEqual(table.sheetChunks, [['static/chunks/x.css', 'static/chunks/d.js'], ['static/chunks/x.css', 'static/chunks/o.js']]);
    const author = (list: unknown[][]) => list.filter((e) => (e[0] as number) >= (table.ua ?? 0));
    assert.deepEqual(author(table.tags.h1).map((e) => e[4]), [0], 'h1 { color: red } applies with its sheet only');
    assert.deepEqual(author(table.classes['probe-p']).map((e) => e[4]), [0]);
    assert.deepEqual(author(table.tags.h2).map((e) => e[4]), [undefined], 'a page without chunks of its own: global');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// client-page-leftovers: with no root layout that loads CSS, a sheet loaded below it is `route`, not global (Chrome loads
// it with its route only; it was applied to every route natively: ios-blank-client-pages §5)
test('route-scoped-css: no CSS-bearing root layout: the sheets below it are route', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-scopes-'));
  const write = (rel: string, route: string, css: Record<string, string[]>) => {
    const file = path.join(dir, '.next/server/app', rel, 'page_client-reference-manifest.js');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const entryCSSFiles = Object.fromEntries(Object.entries(css).map(([k, v]) => [k, v.map((p) => ({ path: p, inlined: false }))]));
    fs.writeFileSync(file, `globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});globalThis.__RSC_MANIFEST[${JSON.stringify(route)}] = ${JSON.stringify({ clientModules: {}, entryCSSFiles })};`);
  };
  try {
    // a plain root layout; /a's page and /b's nested layout load their own sheets; Next's builtin left out
    write('a', '/a/page', { '[project]/app/layout': [], '[project]/app/a/page': ['static/chunks/a.css'],
      '[project]/node_modules/next/dist/client/components/builtin/global-error': ['static/chunks/n.css'] });
    write('b', '/b/page', { '[project]/app/layout': [], '[project]/app/b/layout': ['static/chunks/b.css'], '[project]/app/b/page': [] });
    assert.deepEqual(Object.fromEntries(sheetScopes(dir)), { 'static/chunks/a.css': 'route', 'static/chunks/b.css': 'route' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// client-page-leftovers (skeptic): next-intl's pass-through root layout (app/layout.js returns children) under
// app/[lang]/layout.js's globals.css (cpl-pass): the sheet every page links stays global (its html { font-size } sets
// rem: route-scoped it gave rem 16 for 20), a page's own sheet stays route; Next's _not-found / _global-error and route
// handlers do not count as pages
test('route-scoped-css: no CSS-bearing root layout: the sheets every page links stay global', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-scopes-'));
  const write = (rel: string, route: string, css: Record<string, string[]>) => {
    const file = path.join(dir, '.next/server/app', rel, route.endsWith('/route') ? 'route_client-reference-manifest.js' : 'page_client-reference-manifest.js');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const entryCSSFiles = Object.fromEntries(Object.entries(css).map(([k, v]) => [k, v.map((p) => ({ path: p, inlined: false }))]));
    fs.writeFileSync(file, `globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});globalThis.__RSC_MANIFEST[${JSON.stringify(route)}] = ${JSON.stringify({ clientModules: {}, entryCSSFiles })};`);
  };
  const ge = '[project]/node_modules/next/dist/client/components/builtin/global-error';
  try {
    write('_not-found', '/_not-found/page', { '[project]/app/layout': [], [ge]: [] });
    write('_global-error', '/_global-error/page', { [ge]: [] });
    write('[lang]', '/[lang]/page', { '[project]/app/layout': [], [ge]: [], '[project]/app/[lang]/layout': ['static/chunks/g.css'],
      '[project]/app/[lang]/page': ['static/chunks/g.css', 'static/chunks/m.css'] });
    write('[lang]/c', '/[lang]/c/page', { '[project]/app/layout': [], [ge]: [], '[project]/app/[lang]/layout': ['static/chunks/g.css'],
      '[project]/app/[lang]/c/page': ['static/chunks/g.css'] });
    write('api', '/api/route', {});
    assert.deepEqual(Object.fromEntries(sheetScopes(dir)), { 'static/chunks/m.css': 'route' });
    // a page outside app/[lang] that links no sheet (cpl-scope's shape): every sheet is route again
    write('', '/page', { '[project]/app/layout': [], [ge]: [], '[project]/app/page': [] });
    assert.deepEqual(Object.fromEntries(sheetScopes(dir)), { 'static/chunks/g.css': 'route', 'static/chunks/m.css': 'route' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// wpt-layout-5: `display: math` / `block math` compute to flow on non-MathML elements (CSS Display 3 §2.2)
test('display: [inline | block] math as inline / block', () => {
  const { table, warnings } = convertStyles([{ href: '/x.css', css: '.a::before{content:"m";display:block math}.b{display:math}.c{display:inline math}' }]);
  const props = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.equal(props('a').display, 'block');
  assert.equal(props('b').display, 'inline');
  assert.equal(props('c').display, 'inline');
  assert.deepEqual(warnings, []);
});

test('stylex-lab: a registered element-local var no rule sets and without an initial value is read from the element (StyleX dynamic styles)', () => {
  // what @stylexjs/postcss-plugin emits for `box: (w) => ({ width: w, color: … })`: the value only comes from the
  // element's style attribute (style="--x-width: 42%"), so the declaration stays a runtime var() lookup
  const css = '@property --x-width{syntax:"*";inherits:false}@property --x-color{syntax:"*";inherits:false}' +
    '@property --set{syntax:"*";inherits:false}@property --init{syntax:"*";inherits:false;initial-value:5px}' +
    '@property --fb{syntax:"*";inherits:false}' +
    '.x5lhr3w{width:var(--x-width)}.x14rh7hd{color:var(--x-color)}.xs{--set:7px}.xu{height:var(--set)}.xi{height:var(--init)}' +
    '.xf{height:var(--fb,4px)}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual(props('x5lhr3w').width, { $css: 'var(--x-width)' });
  assert.deepEqual(props('x14rh7hd').color, { $css: 'var(--x-color)' });
  assert.equal(props('xi').height, 5); // an initial value still resolves at build time
  assert.equal(props('xf').height, 4); // so does a fallback (Tailwind's `var(--tw-rotate-x,)`)
  assert.deepEqual(warnings.filter((w) => w.includes('undefined var')), []);
});

test(':host matches nothing in a page: preflight `html, :host` does not outrank an author `html` rule (shadcn-compare)', () => {
  // Tailwind 4: preflight and the app's base rules share @layer base; the app's later `html { @apply font-mono }` wins in
  // Chrome. MAIN gave the :host alternative <html>'s entry with :host's specificity (0,1,0): preflight's font won.
  const css = `@layer base { html, :host { font-family: var(--default-font-family, sans-serif); line-height: 1.5 } }
@layer base { html { font-family: var(--font-mono) } }
:root, :host { --x: 1px }`;
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  assert.deepEqual(warnings, []);
  const fonts = Object.values(table.tags).flat().filter((e) => 'fontFamily' in e[2]).sort((a, b) => a[0] - b[0]);
  assert.equal(JSON.stringify(fonts.at(-1)![2].fontFamily), JSON.stringify({ $css: 'var(--font-mono)' }), JSON.stringify(fonts));
  assert.equal(Object.keys(table.tags).includes(':root') && table.tags[':root'].some((e) => 'fontFamily' in e[2]), false);
  assert.ok(table.vars.light['--x'] !== undefined, 'the :root alternative of `:root, :host` keeps its vars');
});

test('a class variable without a fallback applies only under its setter', () => {
  const css = '.dense{--step:30px} .tall{height:var(--step)} .wide{width:calc(10px + var(--step))}';
  const { table } = convertStyles([{ href: '/scope.css', css }]);
  for (const scheme of [table.vars.light, table.vars.dark]) assert.equal(scheme['--step'], undefined);
  for (const dark of [false, true]) {
    const row: Node = { tag: 'div', cls: ['tall', 'wide'], expected: {}, children: [] };
    const scope = { tag: 'div', cls: ['dense'], children: [row] };
    for (const present of [true, false, true]) {
      scope.cls = present ? ['dense'] : [];
      computeTree(scope, table, { width: 400, height: 700, canHover: false, dark });
      assert.deepEqual([row.computed!.height, row.computed!.width], present ? ['30px', 'calc(10px + 30px)'] : ['auto', 'auto']);
    }
  }
});

test('ordinary declarations on the root can also read a class variable', () => {
  for (const selector of ['html', ':root']) {
    const css = '.dense{--step:30px}' + selector + '{height:var(--step)}';
    const { table } = convertStyles([{ href: '/scope.css', css }]);
    // The reference resolver looks up the literal table key for each root selector.
    const root: Node = { tag: selector, cls: [], expected: {}, children: [] };
    for (const present of [false, true, false]) {
      root.cls = present ? ['dense'] : [];
      computeTree(root, table, { width: 400, height: 700, canHover: false, dark: false });
      assert.equal(root.computed!.height, present ? '30px' : 'auto', selector);
    }
  }
});

test('a class-only variable cannot replace a fallback on an unrelated element', () => {
  const css = `.thumbnail { --glow: .15; --gap: 2px }
    .panel { opacity: var(--glow, 1); width: calc(10px + var(--gap, 4px)) }
    :root { --theme: .8 }
    .banner { opacity: var(--theme, 1) }`;
  const { table } = convertStyles([{ href: '/x.css', css }]);
  for (const scheme of [table.vars.light, table.vars.dark]) {
    assert.equal(scheme['--glow'], undefined);
    assert.equal(scheme['--gap'], undefined);
  }
  const panel = (): Node => ({ tag: 'div', cls: ['panel'], expected: {}, children: [] });
  const inside = panel(), outside = panel();
  const tree = { tag: 'body', cls: [], children: [{ tag: 'div', cls: ['thumbnail'], children: [inside] }, outside] };
  computeTree(tree, table, { width: 400, height: 700, canHover: false, dark: false });
  assert.deepEqual([inside.computed!.opacity, inside.computed!.width], ['0.15', 'calc(10px + 2px)']);
  assert.deepEqual([outside.computed!.opacity, outside.computed!.width], ['1', 'calc(10px + 4px)']);
  assert.equal(table.classes.banner[0][2].opacity, .8);
});

test('a root var reading a self-referencing theme var stays a runtime template (wpt-text-8: shadcn-v4 drew in the system font)', () => {
  // Tailwind 4's `@theme inline { --font-sans: var(--font-sans) }` emits `:root { --font-sans: var(--font-sans) }`: a
  // cycle, invalid at computed time, so :root does not define it; next/font's unlayered class on <html> does (Chrome:
  // Geist), and the app's theme classes set it too. MAIN resolved --default-font-family at build time: the cycle's fallback, `system`, on every page.
  const css = `@layer theme { :root, :host { --font-sans: var(--font-sans); --default-font-family: var(--font-sans) } }
@layer base { html, :host { font-family: var(--default-font-family, ui-sans-serif, system-ui, sans-serif) } }
.geist_variable { --font-sans: "Geist", "Geist Fallback" }
.theme-inter .theme-container { --font-sans: var(--font-inter) }`;
  const { table } = convertStyles([{ href: '/x.css', css }]);
  const html = Object.assign({}, ...table.tags.html.filter((e) => 'fontFamily' in e[2]).map((e) => e[2]));
  assert.deepEqual(html.fontFamily, { $css: 'var(--default-font-family,ui-sans-serif, system-ui, sans-serif)' }, JSON.stringify(html));
  assert.equal(table.vars.light['--default-font-family'], 'var(--font-sans)');
});

test('wpt-values-cascade-2: a universal subject behind a type-only relation is kept; absolute units in media ranges', () => {
  // `div *:not(:link)`, `p + *`: nothing to file them under but `*` (the relation is checked per element at runtime);
  // MAIN skipped them ("relation without a class to file it under")
  const a = convertStyles([{ href: '/x.css', css: 'div *:not(:link){background-color:green}p + *{color:red}' }]);
  const any = (a.table.tags['*'] ?? []).filter((e) => e[0] >= (a.table.ua ?? 0)); // the UA's own * entries left out
  assert.deepEqual(any.map((e) => e[3]), [{ r: ['+', { t: 'p', q: 'p' }] }, { p: ['!link'], r: [' ', { t: 'div' }] }]); // cascade order: specificity
  assert.ok(!a.warnings.some((w) => w.includes('relation without')), a.warnings.join('\n'));
  // 1in = 96px, 1cm = 96/2.54px, 1Q = 1/40cm (import-conditional-001's `(max-width: 40000in), nonsense`: the list matches)
  const m = convertStyles([{ href: '/m.css', css: '@media (min-width: 1px) and (max-width: 40000in), nonsense {.t{color:green}}@media (min-width: 2cm) and (max-width: 40Q){.u{color:red}}' }]);
  assert.deepEqual(m.table.classes.t.map((e) => e[1]), ['w<=3840000+w>=1']);
  assert.deepEqual(m.table.classes.u.map((e) => e[1]), ['w<=37.795+w>=75.591']);
});

test('wpt-text-9: @font-face size-adjust as a calc() of percentages and numbers', () => {
  // base-ui-docs' Paper Mono: `size-adjust: calc(100% * 13.5 / 14)`; MAIN read only a bare percentage, so the face drew
  // 3.7 % too large on both platforms (its code lines wider than Chrome's)
  const face = (v: string) => convertStyles([{ href: '/f.css', css: `@font-face{font-family:P;src:url(/p.woff2);size-adjust:${v}}.a{font-family:P}` }]).table.fonts.P.faces[0].sizeAdjust;
  assert.equal(face('calc(100% * 13.5 / 14)'), 13.5 / 14);
  assert.equal(face('calc(50% + 40%)'), 0.9);
  assert.equal(face('90%'), 0.9);
  assert.equal(face('100%'), undefined);
  assert.equal(face('calc(10% * 10%)'), undefined, 'a percentage times a percentage is invalid');
});

test('wpt-ext2-fonts: @font-face metrics overrides and font-feature-settings descriptors reach the face', () => {
  // CSS Fonts 4 §4.10 / §4.8 (WPT css-fonts/line-gap-override, font-feature-settings-descriptor-binary): MAIN dropped both
  const face = (d: string) => convertStyles([{ href: '/f.css', css: `@font-face{font-family:P;src:url(/p.woff2);${d}}.a{font-family:P}` }]).table.fonts.P.faces[0];
  const f = face('ascent-override:80%;descent-override:calc(10% + 10%);line-gap-override:100%;font-feature-settings:"smcp" 1, "liga" off');
  assert.deepEqual([f.ascentOverride, f.descentOverride, f.lineGapOverride, f.features], [0.8, 0.2, 1, '"smcp" 1, "liga" 0']);
  const n = face('ascent-override:normal;line-gap-override:-5%;font-feature-settings:normal');
  assert.deepEqual([n.ascentOverride, n.lineGapOverride, n.features], [undefined, undefined, undefined], 'normal and negative values are none');
  // next/font's metric fallback face (local() + overrides, no file) stays a fallbackFor family: the bundled face draws
  const fb = convertStyles([{ href: '/f.css', css: '@font-face{font-family:"P Fallback";src:local("Arial");ascent-override:90%;size-adjust:105%}.a{font-family:P}' }]).table.fonts['P Fallback'];
  assert.deepEqual([fb.faces.length, fb.fallbackFor], [0, ['Arial']]);
});

test('wpt-ext2-fonts: letter-spacing percentages reach the runtimes as written (CSS Text 4 §8.2)', () => {
  const { table, warnings } = convertStyles([{ href: '/x.css', css: '.a{letter-spacing:10%}.b{letter-spacing:calc(0.05em + 5%)}.c{letter-spacing:.1em}' }]);
  assert.deepEqual([table.classes.a[0][2].letterSpacing, table.classes.b[0][2].letterSpacing], ['10%', 'calc(0.05em + 5%)']);
  assert.ok(!warnings.some((w) => /letter-spacing/.test(w)), warnings.join('\n'));
});

// wpt-values-cascade-3: `overflow: overlay` is `auto` (CSS Overflow 3 §3.1's legacy alias; starter-blog), and a
// background/mask size's %/px sum is the runtimes' (NNCSSText.backgroundSize: against the positioning area): no warning
test('overflow overlay and %/px background sizes', () => {
  const css = '.a{overflow-y:overlay}.b{overflow:overlay}.c{overflow:hidden overlay}' +
    '.d{mask-size:100% calc(100% - 1px),100% 1px}.e{background-size:calc(50% + 2px) auto}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual(props('a'), { overflowY: 'auto' });
  assert.deepEqual(props('b'), { overflow: 'auto' });
  assert.deepEqual(props('c'), { overflowX: 'hidden', overflowY: 'auto' });
  assert.ok(String(JSON.stringify(props('d'))).includes('calc(100% + -1px)'), JSON.stringify(props('d')));
  assert.ok(String(JSON.stringify(props('e'))).includes('calc(50% + 2px)'), JSON.stringify(props('e')));
  assert.deepEqual(warnings, []);
});

// wpt-values-cascade-3: an untyped attr()'s fallback string in `content` (CSS Values 5 §7.7; WPT attr-style-sharing-5),
// and an <integer> calc() in @counter-style descriptors, clamped to their range (CSS Values 4 §10.12: additive-symbols'
// `calc(-1) 'X'` is a weight of 0; WPT negative-calc-to-non-negative-integer)
test('attr() fallback in content, calc() in counter-style descriptors', () => {
  const css = 'li.i::marker{content:attr(icon, "* ")}.a::before{content:attr(data-x)}' +
    '@counter-style foo{system:additive;additive-symbols:1 "I",calc(-1) "X";range:infinite infinite}' +
    '@counter-style bar{system:numeric;symbols:"0" "1";pad:calc(2 + 1) "0"}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const e = (k: string) => table.classes[k].map((x) => x.slice(1, 3));
  assert.deepEqual(e('i'), [['marker', { content: [['attr', 'icon', '"* "']] }]]);
  assert.deepEqual(e('a'), [['before', { content: [['attr', 'data-x']] }]]);
  assert.deepEqual(table.counterStyles?.foo.additive, [[1, 'I'], [0, 'X']]);
  assert.deepEqual(table.counterStyles?.bar.pad, [3, '0']);
  assert.deepEqual(warnings.map((w) => w.replace(/ @.*$/, '')), []);
});

// wpt-ext-paint-layout: font-relative / viewport offsets in positions (CSS Values 4 §6; WPT hyphens-none-015's
// `background: … 7ch 0 / 3ch 3ch`) stay text the runtimes compute per element (NNStyleResolver.listResolved), measured
// from the far edge term by term; a `<length>` property's calc() leaves (`calc(2ch + 1px)` in border-width, letter-spacing,
// shadows, filters) are typed, not JSON nor 0px
test('font-relative offsets in positions, calc() of <length> properties', () => {
  const css = '.a{background:green linear-gradient(red,red) 7ch 0/3ch 3ch no-repeat}' +
    '.b{background-position:right calc(10% + 2ch + 3px) bottom 1lh}.c{mask-position:calc(50% + 1ex) 2px}' +
    '.d{object-position:right 2ch bottom 1em}.e{border-width:calc(2ch + 1px);letter-spacing:calc(1em + 1px)}' +
    '.f{text-shadow:calc(1ch + 1px) 1px red;filter:blur(calc(1ch + 1px))}.g{border-spacing:calc(1vw + 1px)}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const p = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual(p('a').backgroundPosition, [[0, '7ch', 0, 0]]);
  assert.deepEqual(p('a').backgroundSize, [['3ch', '3ch']]);
  assert.deepEqual(p('b').backgroundPosition, [[90, 'calc(-3px + -2ch)', 100, '-1lh']]);
  assert.deepEqual(p('c').maskPosition, [[50, '1ex', 0, 2]]);
  assert.deepEqual(p('d').objectPosition, [100, '-2ch', 100, '-1em']);
  assert.deepEqual([p('e').borderWidth, p('e').letterSpacing], ['calc(1px + 2ch)', 'calc(1px + 1em)']);
  assert.deepEqual([p('f').textShadow, p('f').filter], [{ $css: 'calc(1px + 1ch) 1px 0px #ff0000' }, { $css: 'blur(calc(1px + 1ch))' }]);
  assert.deepEqual(p('g').borderSpacingX, 'calc(1px + 1vw)');
  assert.deepEqual(warnings.map((w) => w.replace(/ @.*$/, '')), []);
});

// wpt-ext-paint-layout: a conic gradient's colour stop at a unitless 0 (`conic-gradient(green 0 0)`, WPT
// border-image-outset-004; lightningcss 1.32 does not type a stop with two) is 0deg, in border-image and background
// layers alike; colours and the prelude's `at 0 0` position keep their zeros
test('conic-gradient stops at a unitless 0', () => {
  const css = '.a{border-image:conic-gradient(green 0 0) 1 fill / 10px / 10px}' +
    '.b{background:conic-gradient(rgba(255,0,0,.5) 0 0),conic-gradient(red 0 0)}.c{mask-image:repeating-conic-gradient(from 0 at 0 0,red 0 0,blue 0 25%)}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const p = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual(p('a').borderImageSource, { $css: 'conic-gradient(from 0deg at 50% 50%, #008000 0deg, #008000 0deg)' });
  assert.deepEqual(p('a').borderImageOutset, [10, 10, 10, 10]);
  assert.ok(String(p('b').backgroundImage.$css).includes('#ff000080 0deg, #ff000080 0deg'), JSON.stringify(p('b')));
  assert.deepEqual(p('c').maskImage, { $css: 'repeating-conic-gradient(from 0deg at 0px 0px, #ff0000 0deg, #ff0000 0deg, #0000ff 0deg, #0000ff 25%)' });
  assert.deepEqual(warnings.map((w) => w.replace(/ @.*$/, '')), []);
});

// wpt-ext-paint-layout: overflow-clip-margin's font-relative / viewport length kept for the runtimes (CSS Overflow 4 §3.3)
// control-default-sizes: the `border` shorthand resets border-image (Backgrounds 3 §4.4), so preflight's `*{border:0 solid}`
// or an author `border: 1px solid …` drops the UA's themed control frame (ua.ts); a side shorthand or a longhand keeps it
test('the border shorthand resets border-image (the UA control frame)', () => {
  const css = '.a{border-image:linear-gradient(red,red) 1;border:1px solid}.b{border-image:linear-gradient(red,red) 1;border-top:1px solid}' +
    '.c{border-image:linear-gradient(red,red) 1;border-width:1px}.d{border:2px solid;border-image:linear-gradient(red,red) 1/.5}';
  const { table } = convertStyles([{ href: '/x.css', css }]);
  const p = (c: string) => Object.assign({}, ...(table.classes[c] ?? []).map((e) => e[2]));
  assert.equal(p('a').borderImageSource, 'none');
  assert.notEqual(p('b').borderImageSource, 'none');
  assert.notEqual(p('c').borderImageSource, 'none');
  assert.notEqual(p('d').borderImageSource, 'none');
});

// wpt-ext2-paint: a negative margin is kept (Chrome 157 and WPT overflow-clip-margin-016/017 shrink the clip)
test('overflow-clip-margin in em and vw, negative ones', () => {
  const css = '.a{overflow-clip-margin:content-box 1em}.b{overflow-clip-margin:2vw}.c{overflow-clip-margin:-1em}' +
    '.d{overflow-clip-margin:-10px}.e{overflow-clip-margin:border-box -2px}.f{overflow-clip-margin:-1px -2px}';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const p = (c: string) => Object.assign({}, ...(table.classes[c] ?? []).map((e) => e[2]));
  assert.deepEqual(['a', 'b', 'c', 'd', 'e', 'f'].map((c) => p(c).overflowClipMargin),
    ['content-box 1em', 'padding-box 2vw', 'padding-box -1em', 'padding-box -10px', 'border-box -2px', undefined]);
  assert.equal(warnings.length, 1);
});

// wpt-ext-paint-layout: vertical-align's %/px sum (`calc(25px + 50%)`, WPT calc-vertical-align-1) kept for the runtimes (of
// the line height: NNLineBox.align), without a warning
test('vertical-align calc() of a percentage and a length', () => {
  const { table, warnings } = convertStyles([{ href: '/x.css', css: '.a{vertical-align:calc(25px + 50%)}.b{vertical-align:calc(150% / 2 - 30px)}' }]);
  const p = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual([p('a').verticalAlign, p('b').verticalAlign], ['calc(50% + 25px)', 'calc(75% + -30px)']);
  assert.deepEqual(warnings, []);
});

// wpt-ext-paint-layout: dashed counter names (`--`, `--a`: <custom-ident>s, as Chrome counts them)
test('counter names starting with --', () => {
  const { table, warnings } = convertStyles([{ href: '/x.css', css: '.a{counter-reset:-- --a -a}.b{counter-increment:--}.c::before{content:counter(--a)}' }]);
  const p = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual([p('a').counterReset, p('b').counterIncrement, p('c').content], ['-- --a -a', '--', [['counter', '--a', 'decimal']]]);
  assert.deepEqual(warnings, []);
});

// wpt-ext4-text: the legacy alias of CSS Text 3 §6.4 (WPT text-justify-distribute-001)
test('wpt-ext4-text: text-justify: distribute is inter-character', () => {
  const { table, warnings } = convertStyles([{ href: '/x.css', css: '.a{text-justify:distribute}.b{text-justify:inter-word}' }]);
  const p = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual([p('a').textJustify, p('b').textJustify, warnings.length], ['inter-character', 'inter-word', 0]);
});

// wpt-ext-text: a calc() of numbers in font-size-adjust's number (WPT font-size-adjust-010: `ch-width calc(1128 / 2048)`)
test('wpt-ext-text: font-size-adjust takes a calc() of numbers', () => {
  const adj = (v: string) => convertStyles([{ href: '/x.css', css: `.a{font-size-adjust:${v}}` }]).table.classes.a?.flatMap((e) => Object.values(e[2]))[0];
  assert.equal(adj('ch-width calc(1128 / 2048)'), 'ch-width 0.5508');
  assert.equal(adj('calc(0.25 + 0.25)'), 'ex-height 0.5');
  assert.equal(adj('ch-width calc(50% / 2)'), undefined, 'a percentage is not a number');
});

// wpt-ext-mixed: SVG 2 geometry properties x and y (a rect's and an image's position; WPT mask-repeat-2-svg's
// `rect.frame { x: -0.5px }`): a length or a percentage, not "unsupported property"
test('wpt-ext-mixed: x and y geometry properties', () => {
  const { table, warnings } = convertStyles([{ href: '/x.css', css: '.a{x:-0.5px;y:10%}.b{x:2em;y:0}' }]);
  const p = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual([p('a').x, p('a').y, p('b').x, p('b').y], [-0.5, '10%', '2em', 0]);
  assert.deepEqual(warnings, []);
});

test('root custom properties keep their declared text for islands\' getComputedStyle(<html>) (island-document-leftovers)', () => {
  // Chrome serializes an unregistered custom property as its declaration's tokens (var()s substituted, trimmed): the
  // typed root vars (colors as hex / p3, lengths as px) and re-serialized ones carry that text (vars.text), which
  // NNStyleTable customVar answers; ios/Tests/Style/fixtures/custom-vars.json is this conversion (the golden dumps'
  // customVars records, Swift == Kotlin)
  // registered properties no rule reads keep their initial value too (Chrome's getPropertyValue of one nothing sets:
  // "2px", "0"; island-document-leftovers-fix), one without an initial value has none ("")
  const css = '@property --tw-x{syntax:"*";inherits:false;initial-value:0}@property --reginit{syntax:"<length>";inherits:true;initial-value:2px}' +
    '@property --localinit{syntax:"*";inherits:false;initial-value:0}@property --noinit{syntax:"*";inherits:false}' +
    ':root{--radius:.625rem;--spacing:0.25rem;--n:1.5;--w:50%;--s:"a b";--hsl:12 76% 61%;--c:#E76E50;--named:rebeccapurple;' +
    '--chart-1:oklch(.646 .222 41.116);--chart-2:oklch(.6 .118 184.704);--wide:color(display-p3 1 0 0);--ring:var(--chart-1);--b:var(--missing,#fff);' +
    '--sh:0 1px 2px rgb(0 0 0/.1);--font-sans:ui-sans-serif,system-ui,sans-serif;--ease:cubic-bezier(.4,0,.2,1)}' +
    '.dark{--chart-1:oklch(.488 .243 264.376);--c:#111;--hsl:0 0% 3.9%}.x{border-radius:var(--radius);color:var(--c);translate:var(--tw-x)}';
  const { table, warnings } = convertStyles([{ href: '/custom-vars.css', css }]);
  assert.deepEqual(warnings, []);
  assert.deepEqual(table.vars.text, {
    light: { '--radius': '.625rem', '--spacing': '0.25rem', '--c': '#E76E50', '--named': 'rebeccapurple', '--chart-1': 'oklch(.646 .222 41.116)',
      '--chart-2': 'oklch(.6 .118 184.704)', '--wide': 'color(display-p3 1 0 0)', '--sh': '0 1px 2px rgb(0 0 0/.1)', '--ease': 'cubic-bezier(.4,0,.2,1)',
      '--ring': 'oklch(.646 .222 41.116)', '--b': '#fff' },
    dark: { '--c': '#111', '--chart-1': 'oklch(.488 .243 264.376)', '--ring': 'oklch(.488 .243 264.376)' },
  });
  assert.deepEqual(table.initial, { '--localinit': '0', '--reginit': '2px', '--tw-x': '0' });
  // untyped vars whose text is the value need none; a table without such vars has no `text`
  assert.equal(table.vars.light['--hsl'], '12 76% 61%');
  assert.equal(convertStyles([{ href: '/p.css', css: ':root{--hsl:12 76% 61%;--f:Inter}' }]).table.vars.text, undefined);
  const fixture = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../../ios/Tests/Style/fixtures/custom-vars.json', import.meta.url)), 'utf8'));
  assert.ok(isDeepStrictEqual(fixture, JSON.parse(JSON.stringify(table))), 'custom-vars.json is this conversion (rewrite it from `table`)');
});

// css-decisions-build (aspect-ratio): `auto <ratio>` (either order) kept as `['auto', r]` for the runtimes' style pass
// (NNAutoRatio: a replaced element's natural ratio, else the ratio in the content box); `auto` alone resets an earlier
// rule's ratio (Tailwind `aspect-video md:aspect-auto`); a degenerate ratio is `auto` (Sizing 4 §5.1)
test('aspect-ratio: auto <ratio>, auto, degenerate ratios', () => {
  const { table, warnings } = convertStyles([{ href: '/x.css', css: '.a{aspect-ratio:auto 16/9}.b{aspect-ratio:4/3 auto}.c{aspect-ratio:auto}.d{aspect-ratio:16/9}.e{aspect-ratio:1/0}.f{aspect-ratio:auto 0/1}' }]);
  const p = (c: string) => Object.assign({}, ...table.classes[c].map((e) => e[2]));
  assert.deepEqual(['a', 'b', 'c', 'd', 'e', 'f'].map((c) => p(c).aspectRatio), [['auto', 16 / 9], ['auto', 4 / 3], 'auto', 16 / 9, 'auto', 'auto']);
  assert.deepEqual(warnings, []);
});

// wpt-ext2-paint: a length after a lone vertical keyword (`top 100%`) or before a horizontal one is invalid (Transforms 1 §6)
test('transform-origin: a length beside a keyword of the other axis', () => {
  const css = '.a{transform-origin:top 100%}.b{transform-origin:10px left}.c{transform-origin:left 10px}.d{transform-origin:top left 5px}';
  const { table } = convertStyles([{ href: '/x.css', css }]);
  const p = (c: string) => Object.assign({}, ...(table.classes[c] ?? []).map((e) => e[2]));
  assert.deepEqual(['a', 'b', 'c'].map((c) => p(c).transformOrigin), [undefined, undefined, ['0%', 10]]);
});

// tw-states-and-atoms: `:default`, `:in-range` / `:out-of-range` as form-state atoms (also on relations and negated),
// `not (prefers-contrast: more)` / `no-preference` as `contrast-normal` (`(prefers-contrast)` alone is `more`), and
// `::details-content` as the pseudo atom of the details' body box. MAIN: all skipped (warned) or dropped.
test('default / in-range / out-of-range, contrast-normal, ::details-content', () => {
  const { table, warnings } = convertStyles([{ href: '/x.css', css: `
    .d:default{color:red} .nd:not(:default){color:red} .ir:in-range{color:red} .or:out-of-range{color:red}
    .p:is(:where(.peer):in-range ~ *){color:red}
    @media not (prefers-contrast: more){.nm{color:red}} @media (prefers-contrast: no-preference){.np{color:red}}
    @media (prefers-contrast){.pb{color:red}} @media not (prefers-contrast: no-preference){.nn{color:red}}
    .dc::details-content{height:0} .dc[open]::details-content{height:auto}` }]);
  const atoms = (k: string) => table.classes[k].map((e) => e[1]);
  assert.deepEqual([atoms('d'), atoms('nd'), atoms('ir'), atoms('or')], [['default'], ['!default'], ['in-range'], ['out-of-range']]);
  assert.deepEqual(table.classes.p.map((e) => e[3]), [{ r: ['~', { c: ['peer'], s: ['in-range'], q: '.peer:in-range' }] }]);
  assert.deepEqual([atoms('nm'), atoms('np'), atoms('pb'), atoms('nn')], [['contrast-normal'], ['contrast-normal'], ['contrast-more'], ['contrast-more']]);
  assert.deepEqual(table.classes.dc.map((e) => [e[1], e[2], e[3]]), [['details-content', { height: 0 }, undefined], ['details-content', { height: 'auto' }, { a: [['open']] }]]);
  assert.deepEqual(warnings, []);
});

// a11y-platform-semantics: Safari's Dynamic Type opt-in `font: -apple-system-<style>` is an `ios` entry of its own (the
// style's longhands, then the rule's later font longhands); the rule's entry keeps its other declarations, which Android
// applies as Chrome does (it drops the keyword); a later `font` shorthand in the rule ends the keyword
test('a11y-platform-semantics: font: -apple-system-body as an ios entry', () => {
  const { table, warnings } = convertStyles([{ href: '/x.css', css: '.a{font-size:20px;font:-apple-system-body}.b{font:-apple-system-headline;font-family:serif}.c{font:-apple-system-footnote;font:12px serif}.d{font:-apple-system-subheadline}' }]);
  const e = (c: string) => table.classes[c].map((x) => [x[1], x[2]]);
  assert.deepEqual(e('a'), [['', { fontSize: 20 }], ['ios', { fontFamily: 'system', fontSize: '-apple-system-body', fontWeight: 400, fontStyle: 'normal', lineHeight: 'normal', fontVariantCaps: 'normal' }]]);
  assert.deepEqual(e('b')[1], ['ios', { fontFamily: 'serif', fontSize: '-apple-system-headline', fontWeight: 590, fontStyle: 'normal', lineHeight: 'normal', fontVariantCaps: 'normal' }]);
  assert.deepEqual(e('c').map((x) => x[0]), [''], 'a later font shorthand replaces the keyword');
  assert.deepEqual(e('d').map((x) => [x[0], (x[1] as Record<string, unknown>).fontWeight]), [['ios', 400]], 'only the ios entry; subheadline is regular (Safari 400)');
  assert.deepEqual(warnings, []);
});

// aps-fix: the guarded opt-in sites use to give Safari alone the text style
// (`@supports (font: -apple-system-body) [and (-webkit-touch-callout: none)]`) holds on iOS only, as in Safari (true) and
// Chrome (false): an `ios` entry; its `not` branch an `android` one. A keyword Safari does not know and the callout test
// alone stay false (shadcn's Safari fixed-position workaround). MAIN: `.a []`, `.n` applied on both platforms.
test('aps-fix: @supports (font: -apple-system-body) holds on iOS only', () => {
  const css = '@supports (font: -apple-system-body) { .a { font: -apple-system-body } }' +
    '@supports (font: -apple-system-headline) and (-webkit-touch-callout: none) { .b { font: -apple-system-headline } }' +
    '@supports not (font: -apple-system-body) { .n { font-size: 20px } }' +
    '@supports (font: -apple-system-body) or (color: red) { .o { color: red } }' +
    '@supports (font: -apple-system-foo) { .f { color: red } }@supports (-webkit-touch-callout: none) { .t { position: absolute } }' +
    '@media (min-width: 1px) { @supports (font: -apple-system-body) { .m { font-size: 9px } } }';
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  const e = (c: string) => table.classes[c].map((x) => [x[1], x[2]]);
  assert.deepEqual(e('a'), [['ios', { fontFamily: 'system', fontSize: '-apple-system-body', fontWeight: 400, fontStyle: 'normal', lineHeight: 'normal', fontVariantCaps: 'normal' }]]);
  assert.deepEqual(e('b').map((x) => [x[0], (x[1] as Record<string, unknown>).fontSize]), [['ios', '-apple-system-headline']]);
  assert.deepEqual(e('n'), [['android', { fontSize: 20 }]]);
  assert.deepEqual(e('o'), [['', { color: '#ff0000' }]]);
  assert.deepEqual([e('f'), e('t')], [[], []]);
  assert.deepEqual(e('m').map((x) => x[0]), ['w>=1+ios']);
  assert.deepEqual(warnings, []);
});

// wpt-ext4-sizing: a negative flex-basis (also in the `flex` shorthand) and a non-integer `order` are invalid (Flexbox
// §7.2, §5.4: WPT flex-basis-004, flexbox_order-noninteger-invalid); calc()s clamp / round instead (CSS Values 4 §10.9)
test('flex-basis below 0 and a non-integer order are dropped', () => {
  const css = '.a{flex-basis:-50px}.b{flex:1 1 -5%}.c{order:1.5}.d{z-index:2.5}.e{order:calc(1.5)}.f{order:-2}.g{flex-basis:0}' +
    '.h{flex-basis:calc(10% - 20px)}.i{flex:0 0 -1em}.j{order:1e1}';
  const { table } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...(table.classes[c] ?? []).map((e) => e[2]));
  assert.deepEqual([props('a'), props('b'), props('c'), props('d'), props('i'), props('j')], [{}, {}, {}, {}, {}, {}]);
  assert.deepEqual(props('e'), { order: 2 });
  assert.deepEqual(props('f'), { order: -2 });
  assert.deepEqual(props('g'), { flexBasis: 0 });
  assert.ok(props('h').flexBasis !== undefined, JSON.stringify(props('h')));
});

// wpt-ext4-sizing (fix): a constant math function lightningcss folds below 0 clamps to 0 (CSS Values 4 §10.12; Chrome
// 158:); the literal beside it stays invalid
test('flex math functions that fold below 0 are clamped, not dropped', () => {
  const css = '.k{flex-basis:calc(10px - 50px)}.l{flex:1 1 calc(-5px)}.m{flex-basis:calc(-10%)}.n{flex-grow:calc(-1)}.o{flex:1 calc(-1) 50px}' +
    '.p{flex-basis:min(-5px, 3px)}.q{flex:-1 1 calc(-5px)}.r{--flex:calc(-5px);flex-basis:calc((10px - 20px) * (2 + (1)))!important}' +
    '.s{flex-basis:calc(-1em)}.t{flex-basis:calc(10px + 5px)}.u{flex-basis:-50px;flex:1 1 -5px}.flex:hover{margin-left:calc(-5px)}';
  const { table } = convertStyles([{ href: '/x.css', css }]);
  const props = (c: string) => Object.assign({}, ...(table.classes[c] ?? []).map((e) => e[2]));
  assert.deepEqual(props('k'), { flexBasis: 0 });
  assert.deepEqual(props('l'), { flexGrow: 1, flexShrink: 1, flexBasis: 0 });
  assert.deepEqual(props('m'), { flexBasis: '0%' });
  assert.deepEqual(props('n'), { flexGrow: 0 });
  assert.deepEqual(props('o'), { flexGrow: 1, flexShrink: 0, flexBasis: 50 });
  assert.deepEqual(props('p'), { flexBasis: 0 });
  assert.deepEqual(props('q'), {});
  assert.equal(props('r').flexBasis, 0);
  assert.deepEqual(props('s'), { flexBasis: 0 });
  assert.deepEqual(props('t'), { flexBasis: 15 });
  assert.deepEqual(props('u'), {});
  assert.deepEqual(props('flex'), { marginLeft: -5 });
});

// wpt-ext4-sizing: the any-namespace prefix `*|` matches as the bare selector (WPT nth-child-of-universal-selector)
test('*| (any namespace) selectors convert as without the prefix', () => {
  const plain = convertStyles([{ href: '/x.css', css: 'div:nth-child(even of *){color:red}.a *{color:blue}' }]).table;
  const ns = convertStyles([{ href: '/x.css', css: 'div:nth-child(even of *|*){color:red}.a *|*{color:blue}' }]).table;
  assert.deepEqual(JSON.parse(JSON.stringify(ns)), JSON.parse(JSON.stringify(plain)));
  const none = convertStyles([{ href: '/x.css', css: '|div{color:red}' }]).table;
  assert.equal(JSON.stringify(none).includes('#ff0000'), false);
});

// contrarian-review-merge sec (track 6's var() budget, tokens.ts / templates.ts): a custom property that doubles itself
// 13 deep is 2^13 values; before, the converter expanded all of them (MAIN: ~5 s, a 300 KB table from 400 bytes of
// CSS; 20 deep: no end in 180 s, 2.2 GB; track 6 as merged capped resolveList only, and the template path still made
// 134 MB at 24 deep). Now it stops at 4096 values with a warning; real tables reach 75 (-
// merge/sec/js/caps.txt). A wide but finite value and a 30-deep chain are untouched.
test('a var() that doubles itself stops at the expansion budget with a warning; wide and deep real chains convert', () => {
  let css = ':root{--l0:1px 1px;';
  for (let i = 1; i <= 13; i++) css += `--l${i}:var(--l${i - 1}) var(--l${i - 1});`;
  css += '--s:0 1px 2px #0000001a;--v0:3px;';
  for (let i = 1; i <= 30; i++) css += `--v${i}:var(--v${i - 1});`;
  css += `}.x{box-shadow:var(--l13);color:red}.w{box-shadow:${Array(200).fill('var(--s)').join(',')}}.d{padding-left:var(--v30)}`;
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  assert.ok(JSON.stringify(table.classes.x).length < 2000, `${JSON.stringify(table.classes.x).length} bytes for .x`);
  assert.ok(table.classes.x.some((e) => e[2].color === '#ff0000'));
  assert.ok(warnings.some((w) => /var\(\) expansion past 4096 values/.test(w)), warnings.join('\n'));
  assert.equal(JSON.stringify(table.classes.w).match(/0 1px 2px #0000001a/g)?.length, 200);
  assert.equal(table.classes.d[0][2].paddingLeft, 3);
});

// contrarian-review-merge fix (the skeptic's mustFix 1): the budget counted every token, so a 500-shadow box-shadow with
// one var() each (4 tokens per shadow) was dropped, as were a gradient of 1000 var() stops and calc() of 1000 var()s
// (paddingLeft 'initial'). It counts substitutions now, as the native twins (NNCSSText.substitute): ~2048 references.
// The gradient's colour-space walk (templates.ts nonLegacy) looks at each custom property once: 24 deep was 15 s.
test('the var() budget counts substitutions, not tokens: 2000 references convert, a doubling gradient is quick', () => {
  const n = 2000;
  const shadows = Array.from({ length: n }, (_, i) => `${i}px ${i % 7}px 0 var(--c)`).join(',');
  const stops = Array.from({ length: n }, (_, i) => `var(--c) ${(i / n * 100).toFixed(2)}%`).join(',');
  const css = `:root{--c:#112233;--u:1px}.w{box-shadow:${shadows}}.g{background-image:linear-gradient(90deg,${stops})}` +
    `.p{padding-left:calc(${Array(n).fill('var(--u)').join(' + ')})}`;
  const { table, warnings } = convertStyles([{ href: '/x.css', css }]);
  assert.equal(JSON.stringify(table.classes.w).match(/112233/g)?.length, n);
  assert.equal(JSON.stringify(table.classes.g).match(/112233/g)?.length, n);
  assert.equal(table.classes.p[0][2].paddingLeft, n);
  assert.ok(!warnings.some((w) => /expansion past/.test(w)), warnings.join('\n'));
  let chain = ':root{--l0:1px;';
  for (let i = 1; i <= 24; i++) chain += `--l${i}:var(--l${i - 1}) var(--l${i - 1});`;
  const t0 = performance.now();
  const r = convertStyles([{ href: '/x.css', css: `${chain}}.x{background-image:linear-gradient(var(--l24),red)}` }]);
  assert.ok(performance.now() - t0 < 3000, `${(performance.now() - t0).toFixed(0)} ms`);
  assert.ok(r.warnings.some((w) => /expansion past/.test(w)), r.warnings.join('\n'));
});

// contrarian-review-merge sec (track 6's selector caps, selectors.ts): `:is(.a, .b)` 12 times is 4096 selectors (MAIN
// filed them all; 18 times: no end in 180 s). Past 512 alternatives the rule is skipped with a warning (track 6 as merged
// dropped it quietly, as if it could never match). Track 6 also passed flatMap's index as expandSelector's depth in
// alternatives(): the 18th alternative of an `of S` list (index 17 > 16) was dropped from it.
test('a selector past 512 alternatives is skipped with a warning; an 18-item of-S list keeps every alternative', () => {
  const bomb = `.x${Array.from({ length: 12 }, (_, k) => `:is(.a${k}, .b${k})`).join('')}{color:red}`;
  const list = Array.from({ length: 18 }, (_, k) => `.a${k}`).join(', ');
  const { table, warnings } = convertStyles([{ href: '/x.css', css: `${bomb}.y:nth-child(odd of ${list}){color:blue}.z{color:green}` }]);
  assert.ok(warnings.some((w) => /skipped selector \(selector expands to over 512 alternatives/.test(w)), warnings.join('\n'));
  assert.ok(JSON.stringify(table).length < 200_000, `${JSON.stringify(table).length} bytes`);
  const y = JSON.stringify(table.classes.y);
  for (const k of [0, 16, 17]) assert.ok(y.includes(`"a${k}"`), `.y's of-list lost .a${k}: ${y}`);
  assert.equal(table.classes.z[0][2].color, '#008000');
});

test('route layers retain local first declarations, empty statements and dotted parents', () => {
  const { table } = convertStyles([
    { href: 'a.css', scope: 'route', css: '@layer base, theme;' },
    { href: 'b.css', scope: 'route', css: '@layer theme.low { h2 { color: blue } } @layer base { h2 { color: red } } @layer theme;' },
  ]);
  assert.deepEqual(table.cascade?.layers, ['base', 'theme.low', 'theme']);
  assert.deepEqual(table.layerDeclarations, [0, 0, -1, 0, 2, -1, 1, 2, -1, 1, 1, 2, 1, 0, -1]);
});
