// Run-time stylesheets (ui-sdk-native-gaps): `<style>` elements a script creates and puts in <head> / <body>
// (runtime/web/document.js) reach the natives as style-table entries (runtime/web/sheets.js → formOp "runtimeSheets"),
// filed as the converter files a build sheet's rules and placed in its cascade by the table's `cascade` runs. The
// natives' merge and the computed values vs Chrome: ios/Tests/Style (runtime-sheets fixture) and android/tests (StyleTests).
// Run: node --experimental-strip-types --no-warnings src/compiler/test/runtime-sheets.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convertStyles } from '../styles/index.ts';
import { mediaAtoms, readSheet, runtimeEntries, selectorList, supports, topLevelRules } from '../../runtime/web/sheets.js';

// (document-lite loads sheets.js with require(), which the islands' bundler makes lazy; Node 22.9 cannot require() an
// ES module: hand it the module)
const sheetsModule = await import('../../runtime/web/sheets.js');
(globalThis as { require?: unknown }).require = (spec: string) => { if (spec === './sheets.js') return sheetsModule; throw new Error(`require(${spec})`); };

const build = `@layer base, ui;
@layer ui { .btn { color: red } [data-slot][hidden] { display: none !important } }
.card { color: blue } .card .t { color: green } .imp { color: red !important }`;
const { table } = convertStyles([{ href: 'a.css', css: build }]);
const cascade = table.cascade!;

test('authored :scope in :has() stays a root test in both stylesheet readers', () => {
  const css = '.a:has(> .cold + .e, /* anchor */ :ScOpE > .hot + .e){opacity:.25}' +
    '.b:has(:scope .hot + .e){opacity:.5}.literal:has([title=":scope > .hot"]){opacity:.5}' +
    '.escaped:has(> .x\\:scope){opacity:.5}';
  const built = convertStyles([{ href: 'scope.css', css }], { debug: true });
  assert.deepEqual(built.warnings, []);
  assert.equal(built.debug!.rules[built.table.classes.b[0][0]][0], '.b:has(:scope .hot + .e)');
  for (const classes of [built.table.classes, runtimeEntries([{ css, before: false }], cascade).classes]) {
    assert.equal(classes.a[0][3].h[0], '>');
    assert.deepEqual(classes.a[1][3].h[1].p, ['root']);
    assert.deepEqual(classes.b[0][3].h[1].p, ['root']);
    assert.equal(classes.literal[0][3].h[1].a[0][2], ':scope > .hot');
    assert.deepEqual(classes.escaped[0][3].h[1].c, ['x:scope']);
  }
});

test(':has() lists take the maximum specificity once, even under :not()', () => {
  const competitor = '.r > .a:first-child:not(.disabled){opacity:1}';
  for (const [selector, order] of [
    ['.a:not(:has(> .hot + .e, > .x + .y))', [.25, 1]],
    ['.a:has(> .hot + .e, > #never + .e)', [1, .25, .25]],
    ['.a:has(> #never + .e, > .hot + .e)', [1, .25, .25]],
    ['.a:not(:has(> .hot + .e)):not(:has(> .x + .y))', [1, .25]],
    ['.a:not(:where(:has(> #never + .e, > .hot + .e)))', [.25, 1]],
    ['.a:has(> :is(.hot, #never) + .e)', [1, .25, .25]],
    ['.a:has(> .hot + .e), .a:has(> #never + .e)', [.25, 1, .25]],
    ['.a:not(.b.c, .d.e)', [.25, 1]],
  ] as const) {
    const css = selector + '{opacity:.25}' + competitor;
    const built = convertStyles([{ href: 'list.css', css }]);
    assert.deepEqual(built.warnings, []);
    assert.deepEqual(built.table.classes.a.map(e => e[2].opacity), order, selector);
    const entries = runtimeEntries([{ css, before: false }], cascade).classes.a;
    entries.sort((a, b) => a[0] - b[0] || a[4] - b[4]);
    assert.deepEqual(entries.map(e => Number(e[2].$inline[0][1])), order, selector);
  }
});

test('the converter emits the cascade runs run-time rules are placed by', () => {
  assert.deepEqual(cascade.layers, ['base', 'ui']);
  assert.equal(cascade.runs.length % 5, 0);
  assert.equal(cascade.end, Math.max(...Object.values(table.classes).flat().map((e) => e[0] as number)) + 1 > cascade.end ? -1 : cascade.end);
  // runs ascend by (rank, specificity), their first orders by order
  for (let i = 5; i < cascade.runs.length; i += 5) {
    assert.ok(cascade.runs[i] > cascade.runs[i - 5], 'first orders ascend');
    const a = cascade.runs.slice(i - 4, i), b = cascade.runs.slice(i + 1, i + 5);
    assert.ok(a.some((x, k) => x !== b[k]) && (a.findIndex((x, k) => x !== b[k]) < 0 || a[a.findIndex((x, k) => x !== b[k])] < b[a.findIndex((x, k) => x !== b[k])]), `keys ascend: ${a} < ${b}`);
  }
});

test('reading: blocks, at-rules, declarations, selectors as lightningcss writes them', () => {
  const rules = readSheet('/* c */ @charset "utf-8"; @layer a, b; @layer a { .x { color: red; --v: 1px !important } } @media (min-width: 40rem) { .y { margin: 0 } } .z { background: url("a;b.png") }');
  assert.deepEqual(rules.map((r) => r.declare ?? r.selector), ['a', 'b', '.x', '.y', '.z']);
  assert.deepEqual(rules[2].decls, [['color', 'red', false], ['--v', '1px', true]]);
  assert.equal(rules[2].layer, 'a');
  assert.deepEqual(rules[3].atoms, ['w>=640']);
  assert.deepEqual(rules[4].decls, [['background', 'url("a;b.png")', false]]);
  assert.deepEqual(selectorList(':where([data-slot][hidden]:not([hidden="until-found"]))'), [[{ type: 'pseudo-class', kind: 'where', selectors: [[
    { type: 'attribute', namespace: null, name: 'data-slot', operation: null }, { type: 'attribute', namespace: null, name: 'hidden', operation: null },
    { type: 'pseudo-class', kind: 'not', selectors: [[{ type: 'attribute', namespace: null, name: 'hidden', operation: { operator: 'equal', value: 'until-found', caseSensitivity: 'case-sensitive' } }]] }]] }]]);
  assert.deepEqual(selectorList('.a > .b:hover::before'), [[{ type: 'class', name: 'a' }, { type: 'combinator', value: 'child' }, { type: 'class', name: 'b' },
    { type: 'pseudo-class', kind: 'hover' }, { type: 'pseudo-element', kind: 'before', vendorPrefix: [] }]]);
  assert.deepEqual(selectorList('li:nth-child(2n+1 of .x)')?.[0][1], { type: 'pseudo-class', kind: 'nth-child', a: 2, b: 1, of: [[{ type: 'class', name: 'x' }]] });
  assert.deepEqual(selectorList(':has(> svg)')?.[0][0], { type: 'pseudo-class', kind: 'has', selectors: [[{ type: 'pseudo-class', kind: 'scope' }, { type: 'combinator', value: 'child' }, { type: 'type', name: 'svg' }]] });
  assert.equal(selectorList('.a >'), null, 'a dangling combinator drops the rule');
  assert.deepEqual([mediaAtoms('(max-width: 600px) and (prefers-color-scheme: dark)'), mediaAtoms('print'), mediaAtoms('not print'), mediaAtoms('screen and (width >= 40rem)'), mediaAtoms('(color-gamut: p3)')],
    [['w<=600', 'dark'], false, [], ['w>=640'], null]);
  assert.deepEqual([supports('(display: grid)'), supports('(display: grid) and (gap: 1px)'), supports('not (-webkit-box-reflect: below)'), supports('(nonsense: 1)'), supports('selector(:has(a))'), supports('(a: b) or (color: red)')],
    [true, true, true, false, true, true]);
  assert.deepEqual(topLevelRules('.a{color:red} @media print { .b { color: blue } } @import "x.css";'), ['.a {color:red}', '@media print { .b { color: blue } }', '@import "x.css";']);
});

test('placement: a rule before or after the build\'s rules of its run, by layer, importance and specificity', () => {
  const e = runtimeEntries([
    { css: '@layer ui { :where([data-slot][hidden]:not([hidden="until-found"])) { display: none !important } .btn { color: pink } }', before: true },
    { css: '.card { color: pink } @layer zz { .q { color: red } }', before: false },
  ], cascade);
  const card = table.classes.card[0][0] as number, btn = table.classes.btn[0][0] as number;
  const [rtCard] = e.classes.card, [rtBtn] = e.classes.btn;
  assert.equal(rtBtn[0], btn, 'a ui-layer .btn of a sheet before the build: at the build .btn\'s run…');
  assert.ok((rtBtn[4] as number) < 0, '…before it (the build\'s wins)');
  assert.equal(rtCard[0], card, 'an unlayered .card of a sheet after the build: at its run');
  assert.ok((rtCard[4] as number) > 0, '…after it (wins)');
  assert.deepEqual(rtCard[2], { $inline: [['color', 'pink']] });
  const [hidden] = e.tags['*'];
  assert.equal(hidden[5], 1, 'its !important');
  assert.equal(hidden[1], '');
  assert.deepEqual(hidden[3], { a: [['data-slot'], ['hidden'], ['!hidden', '=', 'until-found']] });
  // a layer the build has not (after its sheets): above the build's layers, below the unlayered rules
  const [q] = e.classes.q;
  assert.ok((q[0] as number) >= btn && (q[0] as number) < card, `new layer zz: ${q[0]} between ${btn} and ${card}`);
});

test('a folded :root var: a run-time rule on <html> before the build\'s declaration loses it, after it and elsewhere keeps it', () => {
  const { table: t } = convertStyles([{ href: 'a.css', css: '@layer theme { :root { --lay: red } } :root { --brand: red; --pad: 4px } .uses { color: var(--brand) }' }]);
  const c = t.cascade!;
  assert.deepEqual([...c.rootVars!].sort(), ['--brand', '--lay', '--pad']);
  const e = runtimeEntries([
    { css: ':root { --brand: green; --pad: 1px; --other: 1px } html { --brand: blue } .scope { --brand: green }', before: true },
    { css: ':root { --pad: 14px } :root { --lay: green }', before: false },
    { css: '@layer x { :root { --brand: pink } }', before: false },
  ], c);
  assert.deepEqual(e.tags[':root'].map((x) => x[2]), [{ $inline: [['--other', '1px']] }, { $inline: [['--pad', '14px']] }, { $inline: [['--lay', 'green']] }],
    'prepended: the build\'s :root wins; appended: the run-time one (unlayered over the build\'s theme layer)');
  assert.equal(e.tags.html, undefined, 'a prepended html rule of a :root var only: no entry');
  assert.deepEqual(e.classes.scope[0][2], { $inline: [['--brand', 'green']] }, 'not on <html>: kept (it overrides the inherited value)');
  // an appended layered rule: below the build's unlayered :root (a new layer after the build's layers, before unlayered)
  assert.ok(!e.tags[':root'].some((x) => JSON.stringify(x[2]).includes('pink')), 'an appended @layer :root under the build\'s unlayered one loses');
});

test('document-lite: <style> elements in <head> and <body> reach the natives as entries, a microtask after a change', async () => {
  const ops: [string, unknown][] = [];
  (globalThis as { __nnWeb?: unknown }).__nnWeb = {};
  (globalThis as { __nn?: unknown }).__nn = {
    formOp(name: string, _id: number, arg: string) {
      if (name === 'styleCascade') return JSON.stringify(cascade);
      if (name === 'runtimeSheets') ops.push([name, JSON.parse(arg)]);
      return '';
    },
  };
  const { document } = await import('../../runtime/web/document.js');
  const tick = () => new Promise((r) => setTimeout(r, 0));
  // UI SDK's appendStyle: by id, `:scope > style[id^="ui-sdk-"]`, prepend / after
  const write = (id: string, css: string) => {
    const existing = document.getElementById(id);
    if (existing) { existing.textContent = css; return existing; }
    const style = document.createElement('style');
    style.id = id;
    style.textContent = css;
    const ours = document.head.querySelectorAll(':scope > style[id^="ui-sdk-"]');
    if (ours.length) ours[ours.length - 1].after(style); else document.head.prepend(style);
    return style;
  };
  const a = write('ui-sdk-a', '.btn { color: pink }');
  write('ui-sdk-b', '.card { color: pink }');
  assert.equal(ops.length, 0, 'not before the microtask');
  await tick();
  assert.equal(ops.length, 1, 'one sync for both');
  const sent = ops[0][1];
  assert.deepEqual(sent, runtimeEntries([{ css: '.btn { color: pink }', before: true, media: '' }, { css: '.card { color: pink }', before: true, media: '' }], cascade));
  assert.deepEqual([...document.head.querySelectorAll(':scope > style[id^="ui-sdk-"]')].map((s) => s.id), ['ui-sdk-a', 'ui-sdk-b'], 'in document order');
  assert.equal(document.getElementById('ui-sdk-a'), a);
  // its text changes, insertRule (Emotion's speedy mode), body styles, removal
  write('ui-sdk-a', '.btn { color: navy }');
  const s = document.createElement('style');
  document.head.appendChild(s);
  s.sheet!.insertRule('.z { color: red }', 0);
  s.sheet!.insertRule('.y { color: blue }', 1);
  assert.deepEqual([...s.sheet!.cssRules].map((r) => r.cssText), ['.z { color: red }', '.y { color: blue }']);
  const b = document.createElement('style');
  b.textContent = '.u { padding-top: 5px }';
  document.body.appendChild(b);
  await tick();
  type Entries = Record<'tags' | 'classes' | 'children' | 'descendants', Record<string, unknown[][]>>;
  const last = ops.at(-1)![1] as Entries;
  assert.deepEqual(Object.keys(last.classes).sort(), ['btn', 'card', 'u', 'y', 'z']);
  assert.deepEqual(last.classes.btn[0][2], { $inline: [['color', 'navy']] });
  const sheets = document.styleSheets, sheet = s.sheet!, rules = sheet.cssRules, nodes = s.childNodes;
  assert.equal(sheet, s.sheet);
  assert.equal(sheets.item(2), sheet);
  assert.equal(s.textContent, '', 'CSSOM changes leave text children alone');
  assert.equal(sheet.insertRule('.first { color: red }'), 0);
  assert.equal(rules.item(1)!.cssText, '.z { color: red }');
  sheet.deleteRule(1);
  assert.equal(rules.length, 2);
  assert.throws(() => sheet.deleteRule(2), { name: 'IndexSizeError' });
  assert.throws(() => sheet.insertRule('b{}', -1), { name: 'IndexSizeError' });
  assert.throws(() => sheet.insertRule('a{} b{}'), { name: 'SyntaxError' });
  sheet.replaceSync('.one{color:green}.two{color:blue}');
  assert.equal(rules.length, 2);
  await tick();
  assert.deepEqual(Object.keys((ops.at(-1)![1] as Entries).classes).sort(), ['btn', 'card', 'one', 'two', 'u']);
  const t = document.createTextNode('.text{color:red}');
  s.appendChild(t);
  assert.equal(nodes.item(0), t, 'live list kept by a text-mode sheet');
  assert.equal(sheet.ownerNode, null);
  sheet.insertRule('.stale{color:pink}');
  assert.equal(sheets.item(2), s.sheet);
  assert.equal(s.sheet!.cssRules.length, 1);
  s.prepend(document.createTextNode('.early{}'));
  assert.equal(nodes[1], t);
  b.replaceChildren(t);
  assert.equal(nodes.length, 1);
  t.data = '.moved{color:blue}';
  await tick();
  assert.deepEqual(Object.keys((ops.at(-1)![1] as Entries).classes).sort(), ['btn', 'card', 'moved']);
  a.remove(); s.remove(); b.remove(); document.getElementById('ui-sdk-b')!.remove();
  await tick();
  assert.deepEqual(ops.at(-1)![1], { tags: {}, classes: {}, children: {}, descendants: {} }, 'all removed: no entries');
  assert.throws(() => document.head.appendChild({ nodeType: 1 }), /takes only <style>/);
});

// antigravity-security M15: a run-time sheet's class / tag named like an Object.prototype member gets its own bucket, and
// a CSS escape past U+10FFFF is U+FFFD (CSS Syntax §4.3.7) (MAIN: `.constructor` / `.__proto__` threw "push is not a
// function" for the whole sheet set; `\110000` threw a RangeError)
test('run-time sheets: classes named constructor / __proto__ / toString, escapes past U+10FFFF', () => {
  const e = runtimeEntries([{ css: '.constructor { color: red } .__proto__ { color: blue } .toString { color: green } .\\110000 { color: pink }', before: false }], cascade);
  assert.deepEqual(['constructor', '__proto__', 'toString', '�'].map((k) => Object.hasOwn(e.classes, k) && (e.classes as Record<string, unknown[][]>)[k][0][2]),
    [{ $inline: [['color', 'red']] }, { $inline: [['color', 'blue']] }, { $inline: [['color', 'green']] }, { $inline: [['color', 'pink']] }]);
});

// edge-sileo-native: a run-time sheet's @keyframes (sileo's header blur-fade and spinner) reach the natives as the JSON
// text an inline style's `$keyframes` is (NNStyleTable.define(keyframes:)): by name, the last in document order winning;
// a prepended sheet's apart (`keyframesBefore`: they lose to the build's of the same name); under @media or in a sheet
// with a media attribute, left out (a dev warning)
test('run-time sheets: @keyframes by name, from / to / percentages, one offset\'s blocks cascading, !important ignored', () => {
  const css = '@keyframes sileo-spin{to{transform:rotate(360deg)}}'
    + '@keyframes "fade"{from,50%{opacity:0;filter:blur(6px)}50%{opacity:.5 !important;filter:blur(2px)}to{opacity:1;animation-timing-function:ease-in}120%{opacity:9}}'
    + '@-webkit-keyframes old{0%{margin-left:0}100%{margin-left:10px}}@keyframes none{to{opacity:0}}'
    + '@media (min-width: 1px){@keyframes nested{to{opacity:0}}}.x{animation:sileo-spin 1s linear infinite}';
  const out = runtimeEntries([{ css, before: false, media: '' }, { css: '@keyframes fade{to{opacity:.25}}@keyframes pre{to{opacity:0}}', before: true, media: '' },
    { css: '@keyframes print{to{opacity:0}}', before: false, media: 'print' }], cascade) as Record<string, unknown>;
  assert.deepEqual(JSON.parse(out.keyframes as string), {
    'sileo-spin': [[1, { transform: 'rotate(360deg)' }]],
    fade: [[0, { opacity: '0', filter: 'blur(6px)' }], [0.5, { opacity: '0', filter: 'blur(2px)' }], [1, { opacity: '1', animationTimingFunction: 'ease-in' }]],
    old: [[0, { marginLeft: '0' }], [1, { marginLeft: '10px' }]],
  });
  assert.deepEqual(JSON.parse(out.keyframesBefore as string), { fade: [[1, { opacity: '.25' }]], pre: [[1, { opacity: '0' }]] });
  assert.equal((out.classes as Record<string, unknown[]>).x.length, 1, 'the style rule beside them filed as before');
  const none = runtimeEntries([{ css: '.y{color:red}', before: false, media: '' }], cascade) as Record<string, unknown>;
  assert.ok(!('keyframes' in none) && !('keyframesBefore' in none), 'no @keyframes: no fields');
});

test('wholeText spans all adjacent style text, even before attachment', async () => {
  const { document } = await import('../../runtime/web/document.js');
  const tag = document.createElement('style');
  const first = document.createTextNode('blue'), last = document.createTextNode('berry');
  tag.append(first, last);
  assert.equal(first.wholeText, 'blueberry');
  assert.equal(last.wholeText, 'blueberry');
  first.data = 'black';
  assert.equal(last.wholeText, 'blackberry');
  first.remove();
  assert.equal(first.wholeText, 'black');
  assert.equal(last.wholeText, 'berry');
});

test('a replaced sheet retains its original rules even on first read', async () => {
  const { document } = await import('../../runtime/web/document.js');
  const tag = document.createElement('style');
  tag.textContent = '.old{color:red}';
  document.head.appendChild(tag);
  const old = tag.sheet!;
  tag.textContent = '.new{color:blue}';
  tag.remove();
  assert.equal(old.cssRules[0].cssText, '.old {color:red}');
});

test('a later invalid spacing declaration leaves the fallback in the cascade', () => {
  const css = '.a{padding-top:15px;padding-top:bogus!important;padding:-2px;margin:0 auto;margin:3qu;' +
    'padding-inline:1rem 2%;padding-inline:1px 2px 3px;--value:bogus}';
  assert.deepEqual(readSheet(css)[0].decls, [
    ['padding-top', '15px', false], ['margin', '0 auto', false], ['padding-inline', '1rem 2%', false], ['--value', 'bogus', false],
  ]);
  const rules = runtimeEntries([{ css: '.b{color:red;color:var(--ink);padding:0;padding:2px}', before: false }], cascade).classes.b;
  assert.deepEqual(rules.map(r => r[2].$inline), [[['color', 'red']], [['color', 'var(--ink)'], ['padding', '0']], [['padding', '2px']]]);
});
