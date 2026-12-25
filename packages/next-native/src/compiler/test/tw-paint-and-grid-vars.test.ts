// Tailwind / Radix Themes values the runtimes finish per element: the CSS is
// Tailwind 4.3.3's own output for the classes named in each test (Radix Themes 3.3.0's for grid-area).
// Run: node --experimental-strip-types --no-warnings src/compiler/test/tw-paint-and-grid-vars.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convertStyles } from '../index.ts';

const convert = (css: string) => convertStyles([{ href: 'tw.css', css }]);
const MIX = 'color-mix(in oklab, currentcolor 50%, transparent)';
const SUPPORTS = '@supports (color: color-mix(in lab, red, red))';

test('fill-current/50, stroke-current/50, a stop-color mix of currentcolor: templates, not the opaque fallback', () => {
  const css = `.fill-current\\/50{fill:currentcolor;${SUPPORTS}{fill:${MIX}}}.stroke-current\\/50{stroke:currentcolor;${SUPPORTS}{stroke:${MIX}}}`
    + `.s{stop-color:${MIX}}.t{stop-color:currentcolor}.f{fill:currentcolor}`;
  const r = convert(css);
  assert.deepEqual(r.table.classes['fill-current/50'].map((e) => e[2]), [{ fill: { $css: MIX } }]);
  assert.deepEqual(r.table.classes['stroke-current/50'].map((e) => e[2]), [{ stroke: { $css: MIX } }]);
  assert.deepEqual(r.table.classes.s[0][2], { stopColor: { $css: MIX } });
  assert.deepEqual(r.table.classes.t[0][2], { stopColor: 'currentColor' });
  assert.deepEqual(r.table.classes.f[0][2], { fill: 'currentColor' });
  assert.equal(r.warnings.length, 0, r.warnings.join('\n'));
});

test('border-x-current/50, border-y-current/50: the template on the physical keys, replacing the opaque fallback', () => {
  const css = `.border-x-current\\/50{border-inline-color:currentcolor;${SUPPORTS}{border-inline-color:${MIX}}}`
    + `.border-y-current\\/50{border-block-color:currentcolor;${SUPPORTS}{border-block-color:${MIX}}}`;
  const r = convert(css);
  assert.deepEqual(r.table.classes['border-x-current/50'].map((e) => e[2]), [{ borderLeftColor: { $css: MIX }, borderRightColor: { $css: MIX } }]);
  assert.deepEqual(r.table.classes['border-y-current/50'].map((e) => e[2]), [{ borderTopColor: { $css: MIX }, borderBottomColor: { $css: MIX } }]);
});

test('border-spacing-x-* with border-spacing-y-* on one table: a template the runtime finishes with both vars', () => {
  const css = '@property --tw-border-spacing-x{syntax:"<length>";inherits:false;initial-value:0}'
    + '@property --tw-border-spacing-y{syntax:"<length>";inherits:false;initial-value:0}:root{--spacing:.25rem}'
    + '.border-spacing-x-4{--tw-border-spacing-x:calc(var(--spacing) * 4);border-spacing:var(--tw-border-spacing-x) var(--tw-border-spacing-y)}'
    + '.border-spacing-y-1{--tw-border-spacing-y:calc(var(--spacing) * 1);border-spacing:var(--tw-border-spacing-x) var(--tw-border-spacing-y)}'
    + '.border-spacing-2{--tw-border-spacing-x:calc(var(--spacing) * 2);--tw-border-spacing-y:calc(var(--spacing) * 2);border-spacing:var(--tw-border-spacing-x) var(--tw-border-spacing-y)}';
  const r = convert(css);
  const tpl = { $css: 'var(--tw-border-spacing-x) var(--tw-border-spacing-y)' };
  // y-1 reads x's var, which x-4 (an earlier rule) may set on the same table; x-4 alone is 16 x 0 at build time (with
  // y-1 on the table, y-1's later declaration wins border-spacing anyway)
  assert.deepEqual(r.table.classes['border-spacing-y-1'].at(-1)![2].borderSpacing, tpl);
  assert.deepEqual([r.table.classes['border-spacing-x-4'][0][2].borderSpacingX, r.table.classes['border-spacing-x-4'][0][2].borderSpacingY], [16, 0]);
  assert.equal(r.warnings.filter((w) => /border-spacing/.test(w)).length, 0, r.warnings.join('\n'));
});

test("grid-area: var(--grid-area) (Radix Themes' gridArea prop) and [grid-area:var(--x)]: a template, not dropped", () => {
  const css = '.rt-r-ga{grid-area:var(--grid-area)}@media (min-width:520px){.xs\\:rt-r-ga{grid-area:var(--grid-area-xs)}}'
    + '.p{grid-area:2/1/3/3}';
  const r = convert(css);
  assert.deepEqual(r.table.classes['rt-r-ga'][0][2], { gridArea: { $css: 'var(--grid-area)' } });
  assert.deepEqual(r.table.classes['xs:rt-r-ga'][0][2], { gridArea: { $css: 'var(--grid-area-xs)' } });
  assert.deepEqual(r.table.classes.p[0][2], { gridRowStart: 2, gridColumnStart: 1, gridRowEnd: 3, gridColumnEnd: 3 });
  assert.equal(r.warnings.length, 0, r.warnings.join('\n'));
});

test('a grid-area template after a longhand of the rule replaces it (the runtime expands shorthands first)', () => {
  const r = convert('.a{grid-row-start:4;grid-area:var(--g)}');
  assert.deepEqual(r.table.classes.a[0][2], { gridArea: { $css: 'var(--g)' } });
});

// tw-paint-and-grid-vars-fix: NN_ABI 1 binaries built before the
// borderSpacing template key skip it; the typed pair the table had then comes first, in an entry of the same order and
// condition (they keep it; a newer runtime lets the template's entry after it win)
test('a border-spacing template keeps the typed pair before it for older runtimes (Tailwind 3 and 4)', () => {
  const tpl = { $css: 'var(--tw-border-spacing-x) var(--tw-border-spacing-y)' };
  const BS = 'border-spacing:var(--tw-border-spacing-x) var(--tw-border-spacing-y)';
  const v4 = '@property --tw-border-spacing-x{syntax:"<length>";inherits:false;initial-value:0}'
    + '@property --tw-border-spacing-y{syntax:"<length>";inherits:false;initial-value:0}:root{--spacing:.25rem}'
    + `.border-spacing-0{--tw-border-spacing-x:0px;--tw-border-spacing-y:0px;${BS}}`
    + `.border-spacing-2{--tw-border-spacing-x:calc(var(--spacing) * 2);--tw-border-spacing-y:calc(var(--spacing) * 2);${BS}}`
    + `.border-spacing-x-4{--tw-border-spacing-x:calc(var(--spacing) * 4);${BS}}`
    + `@media (min-width:768px){.md\\:border-spacing-2{--tw-border-spacing-x:calc(var(--spacing) * 2);--tw-border-spacing-y:calc(var(--spacing) * 2);${BS}}}`;
  const v3 = '*,::before,::after{--tw-border-spacing-x:0;--tw-border-spacing-y:0}'
    + `.border-spacing-0{--tw-border-spacing-x:0px;--tw-border-spacing-y:0px;${BS}}.border-spacing-2{--tw-border-spacing-x:0.5rem;--tw-border-spacing-y:0.5rem;${BS}}`;
  const pairs = (css: string, cls: string) => convert(css).table.classes[cls].map((e) => [e[0], e[1], e[2].borderSpacing ?? [e[2].borderSpacingX, e[2].borderSpacingY]]);
  const r4 = convert(v4).table.classes;
  for (const [cls, want] of [['border-spacing-x-4', [16, 0]], ['border-spacing-2', [8, 8]], ['md:border-spacing-2', [8, 8]]] as const) {
    const [o, cond] = r4[cls].at(-1)!;
    assert.deepEqual(pairs(v4, cls), [[o, cond, want], [o, cond, tpl]], cls);
  }
  assert.deepEqual(pairs(v3, 'border-spacing-0').map((e) => e[2]), [[0, 0], tpl]);
  assert.deepEqual(pairs(v3, 'border-spacing-2').map((e) => e[2]), [[8, 8], tpl]);
});
