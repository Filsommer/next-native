// CSS anchor positioning in the style converter (styles/anchor.ts) and the COMPAT row `next-native check` names for a
// property the converter drops (compat.ts compatRow). The runtimes' side: the DOM suite's "css-anchor-positioning"
// block and android/tests/host-dom/Anchors.kt.
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/anchor-positioning.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convertStyles } from '../index.ts';
import { compatRow, cssStatus } from '../compat.ts';

const convert = (css: string) => {
  const { table, warnings } = convertStyles([{ href: 'a.css', css }]);
  const props = (cls: string) => Object.assign({}, ...(table.classes[cls] ?? []).map(([, , p]) => p));
  const conditions = (cls: string) => (table.classes[cls] ?? []).map(([, c]) => c);
  return { table, warnings, props, conditions };
};

test('anchor() / anchor-size() keep their text; logical insets and sizes map to physical ones; rem is px', () => {
  const { props, warnings } = convert(`.t{position:absolute;position-anchor:--a;inset-block-start:anchor(bottom);
    left:calc(anchor(--b center) - 1rem);inline-size:anchor-size(width);margin-left:anchor-size(height);inset-inline:anchor(right) auto}`);
  assert.deepEqual(warnings, []);
  assert.deepEqual(props('t'), {
    position: 'absolute', positionAnchor: '--a', top: 'anchor(bottom)', left: 'anchor(right)', right: 'auto',
    width: 'anchor-size(width)', marginLeft: 'anchor-size(height)',
  });
});

test('anchor() outside an inset is dropped (invalid, as on the web)', () => {
  assert.equal(convert('.t{width:anchor(left)}').props('t').width, undefined);
});

test('the anchor properties, @position-try rules and anchored container queries', () => {
  const { props, conditions, table, warnings } = convert(`.a{anchor-name:--a,--b;anchor-scope:all}
    .t{position:fixed;position-area:block-end span-inline-end;position-try:most-height flip-block, --up;
      position-visibility:anchors-visible no-overflow;justify-self:anchor-center;container-type:anchored}
    @position-try --up{top:auto;bottom:anchor(top);color:red}
    @container anchored(fallback: --up flip-inline){.c{width:1px}}
    @container not anchored(fallback: flip-block){.d{width:2px}}`);
  assert.deepEqual(props('a'), { anchorName: '--a, --b', anchorScope: 'all' });
  assert.deepEqual(props('t'), {
    position: 'fixed', positionArea: 'block-end span-inline-end', positionTryOrder: 'most-height', positionTryFallbacks: 'flip-block, --up',
    positionVisibility: 'anchor-visible no-overflow', justifySelf: 'anchor-center', containerType: 'anchored',
  });
  assert.deepEqual(table.positionTry, { '--up': { top: 'auto', bottom: 'anchor(top)' } }); // (color: not a try property)
  assert.ok(warnings.some((w) => /color/.test(JSON.stringify(w))), 'a non-try property in @position-try is named');
  assert.deepEqual(conditions('c'), ['@anchored=--up/flip-inline']);
  assert.deepEqual(conditions('d'), ['@anchored!=flip-block']);
});

test('the typed attr() names of anchored-auto-layout resolve at run time', () => {
  const { props } = convert('.t{position:absolute;position-anchor:attr(data-x type(<custom-ident>));top:anchor(attr(data-x type(<custom-ident>)) bottom)}');
  assert.deepEqual(props('t'), { position: 'absolute', positionAnchor: 'attr(data-x)', top: 'anchor(attr(data-x) bottom)' });
});

test('invalid anchor values warn and are dropped', () => {
  const { props, warnings } = convert('.t{position-area:top top;position-try-fallbacks:flip-diagonal;anchor-name:a}');
  assert.deepEqual(props('t'), {});
  assert.equal(warnings.length, 3);
});

test('COMPAT: the anchor row is supported; a dropped property names its row', () => {
  assert.match(compatRow('anchor-name') ?? '', /^COMPAT › CSS › CSS anchor positioning: .* ✅$/);
  assert.match(compatRow('position-try-fallbacks') ?? '', /anchor positioning.*✅$/);
  assert.equal(compatRow('zoom-ish'), 'COMPAT › CSS › Any other property not listed below ❌');
  assert.equal(compatRow('-webkit-box-reflect'), 'COMPAT › CSS › `-webkit-` properties without a standard twin ❌');
  assert.equal(compatRow(undefined), undefined);
  assert.equal(cssStatus('.a{anchor-name:--a}.b{position:absolute;top:anchor(--a bottom)}').status, 'supported');
});
