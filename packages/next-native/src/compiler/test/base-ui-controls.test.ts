// Base UI control shims (src/runtime/shims/base-ui/controls.js) render the elements Base UI renders (shadcn-compare):
// Checkbox, Switch and Radio roots are a `<span>` with `aria-disabled` unless `nativeButton`, so `peer-disabled:` and
// `disabled:` styles match natively only where they match on the web (shadcn's Label beside a disabled Checkbox).
// Run: node --experimental-strip-types --no-warnings src/compiler/test/base-ui-controls.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as controls from '../../runtime/shims/base-ui/controls.js';

const { Checkbox, Switch, Radio, RadioGroup } = controls as any;

test('Checkbox / Switch / Radio roots: <span> with aria-disabled, as Base UI (nativeButton: <button disabled>)', () => {
  const box = renderToStaticMarkup(h(Checkbox.Root, { id: 'terms', disabled: true, className: 'peer' }));
  assert.match(box, /^<span /, box);
  assert.match(box, /aria-disabled="true"/);
  assert.doesNotMatch(box, / disabled=""/);
  assert.match(renderToStaticMarkup(h(Checkbox.Root, { defaultChecked: true })), /^<span [^>]*tabindex="0"[^>]*data-checked=""/);
  assert.match(renderToStaticMarkup(h(Switch.Root, {})), /^<span [^>]*role="switch"/);
  assert.match(renderToStaticMarkup(h(RadioGroup, { defaultValue: 'a' }, h(Radio.Root, { value: 'a' }))), /<span [^>]*role="radio"/);
  const native = renderToStaticMarkup(h(Checkbox.Root, { nativeButton: true, disabled: true }));
  assert.match(native, /^<button type="button" disabled=""/, native);
});

// shadcn-compare fix: a <label> wrapping the control (Base UI's Checkbox demo, shadcn's checkbox card) clicks Base UI's
// hidden <input> on the web; natively the <span> root is marked `$nnLabelable` (NNForms.activateLabel, both twins, and
// iOS DOM "a wrapping label clicks a Base UI checkbox/switch/radio shim root"). A `nativeButton` root is a labelable <button>.
test('Checkbox / Switch / Radio <span> roots are $nnLabelable for a wrapping <label>; nativeButton roots are buttons', () => {
  const props: Record<string, any> = {};
  const render = (key: string) => (p: any) => { props[key] = p; return h('i'); };
  renderToStaticMarkup(h(Checkbox.Root, { render: render('checkbox') }));
  renderToStaticMarkup(h(Switch.Root, { render: render('switch') }));
  renderToStaticMarkup(h(RadioGroup, { defaultValue: 'a' }, h(Radio.Root, { value: 'a', render: render('radio') })));
  renderToStaticMarkup(h(Checkbox.Root, { nativeButton: true, render: render('button') }));
  assert.deepEqual([props.checkbox.$nnLabelable, props.switch.$nnLabelable, props.radio.$nnLabelable], [true, true, true]);
  assert.equal(props.button.$nnLabelable, undefined);
  assert.equal(props.button.type, 'button');
});
