// Tailwind 4 utilities and variants the converter dropped or mis-resolved:
// the CSS is Tailwind 4.3.3's own output for the classes named in each test.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/tailwind-coverage.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convertStyles } from '../index.ts';

const convert = (css: string) => convertStyles([{ href: 'tw.css', css }]);
const entries = (css: string, cls: string) => convert(css).table.classes[cls] ?? [];

test('inset-bs-* / inset-be-* (inset-block-start / -end) are top / bottom', () => {
  const r = convert('.inset-bs-4{inset-block-start:calc(var(--spacing) * 4)}.inset-be-0{inset-block-end:0px}:root{--spacing:.25rem}');
  assert.deepEqual(r.table.classes['inset-bs-4'].map((e) => e[2]), [{ top: 16 }]);
  assert.deepEqual(r.table.classes['inset-be-0'].map((e) => e[2]), [{ bottom: 0 }]);
  assert.equal(r.warnings.filter((w) => /inset-block/.test(w)).length, 0);
});

test('aspect-auto resets a ratio set by another class (aspect-square md:aspect-auto)', () => {
  const css = '.aspect-square{aspect-ratio:1}@media (width>=48rem){.md\\:aspect-auto{aspect-ratio:auto}}.r{aspect-ratio:auto 4/3}';
  assert.deepEqual(entries(css, 'md:aspect-auto').map((e) => [e[1], e[2]]), [['w>=768', { aspectRatio: 'auto' }]]);
  // `auto <ratio>`: `[auto, r]`, which the runtimes resolve per element (DOM/NNAutoRatio; Tailwind never writes it)
  assert.deepEqual(entries(css, 'r').map((e) => e[2]), [{ aspectRatio: ['auto', 4 / 3] }]);
});

test('grid-flow-dense and negative grid lines (-col-start-1: calc(1 * -1))', () => {
  const css = '.grid-flow-dense{grid-auto-flow:dense}.-col-start-1{grid-column-start:calc(1 * -1)}.-row-end-2{grid-row-end:calc(2 * -1)}';
  const r = convert(css);
  assert.deepEqual(r.table.classes['grid-flow-dense'][0][2], { gridAutoFlow: 'dense' });
  assert.deepEqual(r.table.classes['-col-start-1'][0][2], { gridColumnStart: -1 });
  assert.deepEqual(r.table.classes['-row-end-2'][0][2], { gridRowEnd: -2 });
  assert.equal(r.warnings.length, 0, r.warnings.join('\n'));
});

test('required: / optional: match form fields by their required attribute (also in peer-, has-, not-)', () => {
  const css = '.required\\:p-1:required{padding:4px}.optional\\:p-2:optional{padding:8px}'
    + '.peer-required\\:p-3:is(:where(.peer):required ~ *){padding:12px}.has-required\\:p-4:has(:required){padding:16px}'
    + '.not-required\\:p-5:not(:required){padding:20px}input.x:required{padding:1px}';
  const r = convert(css);
  assert.equal(r.warnings.length, 0, r.warnings.join('\n'));
  const m = (cls: string) => r.table.classes[cls].map((e) => e[3]);
  assert.deepEqual(m('required:p-1'), ['input', 'select', 'textarea'].map((t) => ({ a: [['required']], t })));
  assert.deepEqual(m('optional:p-2'), ['input', 'select', 'textarea'].map((t) => ({ a: [['!required']], t })));
  assert.deepEqual(m('peer-required:p-3').map((x: any) => x.r[1].t), ['input', 'select', 'textarea']);
  assert.deepEqual(m('has-required:p-4').map((x: any) => x.h[1]), ['input', 'select', 'textarea'].map((t) => ({ t, a: [['required']], q: `${t}[required]` })));
  assert.deepEqual(m('not-required:p-5'), [{ n: ['input', 'select', 'textarea'].map((t) => ({ t, a: [['required']] })) }]);
  // `input.x:required`: only the input alternative applies (quietly); the pseudo-class keeps Chrome's specificity (0,2,1)
  assert.deepEqual(m('x'), [{ a: [['required']], t: 'input' }]);
});

test('autofill: never matches natively and not-autofill: always does (as :visited)', () => {
  const r = convert('.autofill\\:p-1:autofill{padding:4px}.not-autofill\\:p-2:not(:autofill){padding:8px}');
  assert.equal(r.warnings.length, 0, r.warnings.join('\n'));
  assert.deepEqual(r.table.classes['autofill:p-1'] ?? [], []);
  assert.deepEqual(r.table.classes['not-autofill:p-2'].map((e) => [e[1], e[2], e[3]]), [['', { padding: 8 }, undefined]]);
});

test('media features fixed in an app (as media.js answers them): quiet when false, and their not-* forms apply', () => {
  const css = [
    '@media (forced-colors:active){.forced-colors\\:p-1{padding:1px}}', '@media not (forced-colors:active){.not-forced-colors\\:p-2{padding:2px}}',
    '@media (inverted-colors:inverted){.inverted-colors\\:p-3{padding:3px}}', '@media not (inverted-colors:inverted){.not-inverted-colors\\:p-4{padding:4px}}',
    '@media (scripting:none){.noscript\\:p-5{padding:5px}}', '@media not (scripting:none){.not-noscript\\:p-6{padding:6px}}',
    '@media (any-pointer:coarse){.any-pointer-coarse\\:p-7{padding:7px}}', '@media (any-pointer:fine){.any-pointer-fine\\:p-8{padding:8px}}',
    '@media (pointer:none){.pointer-none\\:p-9{padding:9px}}', '@media not (pointer:none){.not-pointer-none\\:p-10{padding:10px}}',
    '@media (prefers-contrast:less){.contrast-less\\:p-11{padding:11px}}', '@media not (prefers-contrast:less){.not-contrast-less\\:p-12{padding:12px}}',
    '@media (display-mode:standalone){.standalone\\:p-13{padding:13px}}', '@media (any-hover:none){.any-hover-none\\:p-14{padding:14px}}',
    '@media (color-gamut:srgb){.srgb\\:p-15{padding:15px}}', '@media (dynamic-range:high){.hdr\\:p-17{padding:17px}}', '@media (forced-colors:active) and (width>=40rem){.both\\:p-16{padding:16px}}',
  ].join('');
  const r = convert(css);
  assert.deepEqual(r.warnings, []);
  const c = (cls: string) => r.table.classes[cls]?.map((e) => e[1]) ?? [];
  for (const cls of ['hdr:p-17', 'forced-colors:p-1', 'inverted-colors:p-3', 'noscript:p-5', 'pointer-none:p-9', 'contrast-less:p-11', 'both:p-16']) assert.deepEqual(c(cls), [], cls);
  for (const cls of ['not-forced-colors:p-2', 'not-inverted-colors:p-4', 'not-noscript:p-6', 'not-pointer-none:p-10', 'not-contrast-less:p-12', 'standalone:p-13', 'srgb:p-15'])
    assert.deepEqual(c(cls), [''], cls);
  assert.deepEqual(c('any-pointer-coarse:p-7'), ['no-hover']);
  assert.deepEqual(c('any-pointer-fine:p-8'), ['can-hover']);
  assert.deepEqual(c('any-hover-none:p-14'), ['no-hover']);
});

test('Radix Themes: the P3 palette under @media (color-gamut: p3) is iOS\'s; Android keeps the sRGB hex (it draws sRGB, as Chrome answers there)', () => {
  // tw-converter-fixes-on-device-skeptic §4.1: an unconditional P3 palette came out clipped on Android (amber-9 (255, 193, 0)
  // where Chrome on the same screen shows the hex (255, 197, 61))
  const css = ':root{--red-9:#e5484d}.dark{--red-9:#ff0000}@supports (color: color(display-p3 1 1 1)){@media (color-gamut: p3){:root{--red-9:color(display-p3 1 0 0)}'
    + '.dark{--red-9:color(display-p3 0 1 0)}}}.box{background-color:var(--red-9)}@media (color-gamut: p3){.q{color:color(display-p3 1 0 0)}}'
    + '@media not (color-gamut: p3){.r{padding:1px}}@media (color-gamut: srgb){.s{padding:2px}}@media (color-gamut: rec2020){.t{padding:3px}}';
  const r = convert(css);
  assert.deepEqual(r.warnings, []);
  // the global values (what an Android element reads) are the hex ones, in both schemes
  assert.deepEqual([r.table.vars.light['--red-9'], r.table.vars.dark['--red-9']], ['#e5484d', '#ff0000']);
  // no entry holds a P3 value unless the platform is iOS
  for (const [cls, es] of Object.entries(r.table.classes)) for (const e of es) {
    if (JSON.stringify(e[2]).includes('display-p3') || JSON.stringify(e[2]).includes('"p3"')) assert.ok(String(e[1]).split('+').includes('ios'), `${cls}: ${JSON.stringify(e)}`);
  }
  assert.deepEqual(r.table.classes.q.map((e) => [e[1], e[2]]), [['ios', { color: { p3: [1, 0, 0, 1] } }]]);
  assert.deepEqual(r.table.classes.dark.map((e) => e[1]), ['ios']); // the .dark P3 block: iOS only
  assert.deepEqual(['r', 's'].map((c) => r.table.classes[c].map((e) => e[1])), [['android'], ['']]);
  assert.deepEqual(r.table.classes.t ?? [], []);
});

test('dialog @keyframes inside @media apply', () => {
  const css = ''
    + '@media (prefers-reduced-motion: no-preference){@keyframes rt-dialog-content-show{from{opacity:0}to{opacity:1}}'
    + '.rt-BaseDialogContent{animation:rt-dialog-content-show .2s}}'
    + '@keyframes kept{from{opacity:0}to{opacity:1}}@media (width>=40rem){@keyframes kept{from{opacity:.5}to{opacity:1}}}';
  const r = convert(css);
  assert.deepEqual(Object.keys(r.table.keyframes).filter((k) => !k.startsWith('-ua-')).sort(), ['kept', 'rt-dialog-content-show']);
  assert.deepEqual(r.table.classes['rt-BaseDialogContent'].map((e) => e[1]), ['motion-ok']);
  // a conditional @keyframes whose name an unconditional one already has stays out (warned)
  assert.deepEqual(r.warnings, ['[at-rule] @keyframes kept inside @media ignored (an unconditional one has the name) @tw.css:1:238']);
  assert.equal(JSON.stringify(r.table.keyframes.kept).includes('0.5'), false);
});

// tw-converter-fixes-on-device-skeptic §4.2: Chrome lays a 160 px wide `aspect-video` box out 90 px high; the ratio rounded to
// 1.7778 gave 89.9989 px, every box below sat 0.0011 px off the pixel grid, and one text box ~1,000 px further down came
// out 1-3 device px taller (the build report's "24.67 px", on both twins)
test('aspect-video keeps enough digits for a 160 px box to be 90 px high', () => {
  const r = convert('.aspect-video{aspect-ratio:16/9}.aspect-\\[4\\/3\\]{aspect-ratio:4/3}.r{aspect-ratio:auto 16/9}');
  for (const [cls, exact, width] of [['aspect-video', 16 / 9, 160], ['aspect-[4/3]', 4 / 3, 402]] as const) {
    const ratio = r.table.classes[cls][0][2].aspectRatio as number;
    // within Yoga's pixel-grid tolerance (0.0001 device px at 3x) for a box of this width
    assert.ok(Math.abs(width / ratio - width / exact) * 3 < 1e-4, `${cls}: ${ratio} gives ${width / ratio} px, not ${width / exact}`);
  }
  assert.deepEqual(r.table.classes.r[0][2].aspectRatio, ['auto', 16 / 9]);
});

test('other engines\' prefixed properties (scrollbar-hide\'s -ms-overflow-style) and page-break-* drop quietly, as in Chrome', () => {
  const r = convert('.no-scrollbar{-ms-overflow-style:none;scrollbar-width:none}.b{-moz-column-break-inside:avoid;page-break-inside:avoid}.c{-webkit-text-stroke:1px red}');
  assert.deepEqual(r.table.classes['no-scrollbar'].map((e) => e[2]), [{ scrollbarWidth: 'none' }]);
  assert.deepEqual(r.warnings.map((w) => w.replace(/ @.*$/, '')), ['[property] unsupported property -webkit-text-stroke: 1px red']);
});

test('media feature names / values that are Object.prototype members are unknown, not table hits', () => {
  // `(toString: none)` threw (FIXED[name] found the inherited function); `(constructor)` and `not (orientation: constructor)` applied always
  for (const q of ['(toString: none)', '(valueOf: 1)', '(constructor)', '(hasOwnProperty)', '(__proto__)', '(orientation: toString)', 'not (orientation: constructor)']) {
    const r = convert(`@media ${q}{.a{padding:1px}}`);
    assert.deepEqual(r.table.classes.a ?? [], [], q);
    assert.equal(r.warnings.length, 1, `${q}: ${r.warnings.join('\n')}`);
    assert.match(r.warnings[0], /^\[media\] dropped @media rule/, q);
  }
  // the real values still convert; `(orientation)` alone always holds
  const r = convert('@media (orientation: portrait){.p{padding:1px}}@media not (orientation: landscape){.q{padding:1px}}@media (orientation){.o{padding:1px}}');
  assert.deepEqual(['p', 'q', 'o'].map((c) => r.table.classes[c].map((e) => e[1])), [['portrait'], ['portrait'], ['']]);
});

test('touch-action (touch-none, touch-pan-*, touch-manipulation) is a native key: the pans a touch may start', () => {
  // Tailwind 4.3.3's output for touch-pan-left touch-pan-x touch-pan-y touch-pinch-zoom touch-manipulation touch-none,
  // with its @property rules (non-inherited --tw-pan-*: an element's template sees only its own classes' vars)
  const T = 'touch-action:var(--tw-pan-x,) var(--tw-pan-y,) var(--tw-pinch-zoom,)';
  const tw = '@layer properties{@supports ((-webkit-hyphens:none) and (not (margin-trim:inline))) or ((-moz-orient:inline) and (not (color:rgb(from red r g b)))){'
    + '*,::before,::after,::backdrop{--tw-pan-x:initial;--tw-pan-y:initial;--tw-pinch-zoom:initial}}}'
    + `@layer utilities{.touch-pan-left{--tw-pan-x:pan-left;${T}}.touch-pan-x{--tw-pan-x:pan-x;${T}}.touch-pan-y{--tw-pan-y:pan-y;${T}}`
    + `.touch-pinch-zoom{--tw-pinch-zoom:pinch-zoom;${T}}.touch-manipulation{touch-action:manipulation}.touch-none{touch-action:none}}`
    + '@property --tw-pan-x{syntax:"*";inherits:false}@property --tw-pan-y{syntax:"*";inherits:false}@property --tw-pinch-zoom{syntax:"*";inherits:false}';
  const css = tw + '.a{touch-action:PAN-LEFT  pan-up}.b{touch-action:pan-x pan-left}.c{touch-action:inherit}';
  const r = convert(css);
  const v = (cls: string) => r.table.classes[cls]?.map((e) => e[2]);
  assert.deepEqual(v('touch-none'), [{ touchAction: 'none' }]);
  assert.deepEqual(v('touch-manipulation'), [{ touchAction: 'manipulation' }]);
  // each touch-pan-* sets its own var and keeps the template, which the runtimes finish per element (NNCSSText.plain):
  // touch-pan-x alone -> `pan-x`, with touch-pan-y -> `pan-x pan-y` (DOM suite: "Tailwind touch-pan-x / ...")
  const tmpl = { $css: 'var(--tw-pan-x,) var(--tw-pan-y,) var(--tw-pinch-zoom,)' };
  assert.deepEqual(v('touch-pan-x'), [{ '--tw-pan-x': 'pan-x', touchAction: tmpl }]);
  assert.deepEqual(v('touch-pan-y'), [{ '--tw-pan-y': 'pan-y', touchAction: tmpl }]);
  assert.deepEqual(v('touch-pinch-zoom'), [{ '--tw-pinch-zoom': 'pinch-zoom', touchAction: tmpl }]);
  // the first rule of the group folds to its own value (the other vars are initial there): right alone, and any other
  // touch-pan-* on the element comes later and brings the template back
  assert.deepEqual(v('touch-pan-left'), [{ '--tw-pan-x': 'pan-left', touchAction: 'pan-left' }]);
  const order = (cls: string) => r.table.classes[cls][0][0] as number;
  assert.ok(['touch-pan-x', 'touch-pan-y', 'touch-pinch-zoom'].every((c) => order(c) > order('touch-pan-left')));
  assert.deepEqual(v('a'), [{ touchAction: 'pan-left pan-up' }]);
  assert.deepEqual(v('b') ?? [], []); // two horizontal values: invalid, dropped as Chrome drops it
  assert.deepEqual(v('c'), [{ touchAction: 'inherit' }]);
  assert.deepEqual(r.warnings.filter((w) => /touch|pan/.test(w) && !/pan-x pan-left/.test(w)), []);
});

test('*-safe alignment (Tailwind 4.1: safe center / safe end) keeps safe; unsafe and a safe start are the plain keyword', () => {
  // Tailwind 4.3.3's output for justify-center-safe items-center-safe items-end-safe self-end-safe content-center-safe
  // place-content-center-safe place-items-end-safe justify-items-center-safe
  const css = '.justify-center-safe{justify-content:safe center}.items-center-safe{align-items:safe center}'
    + '.items-end-safe{align-items:safe flex-end}.self-end-safe{align-self:safe flex-end}.content-center-safe{align-content:safe center}'
    + '.place-content-center-safe{place-content:safe center}.place-items-end-safe{place-items:safe end}'
    + '.justify-items-center-safe{justify-items:safe center}.u{justify-content:unsafe center}.s{align-items:safe start}';
  const r = convert(css);
  assert.equal(r.warnings.length, 0, r.warnings.join('\n'));
  const v = (cls: string) => r.table.classes[cls][0][2];
  assert.deepEqual(v('justify-center-safe'), { justifyContent: 'safe center' });
  assert.deepEqual(v('items-center-safe'), { alignItems: 'safe center' });
  assert.deepEqual(v('items-end-safe'), { alignItems: 'safe flex-end' });
  assert.deepEqual(v('self-end-safe'), { alignSelf: 'safe flex-end' });
  assert.deepEqual(v('content-center-safe'), { alignContent: 'safe center' });
  assert.deepEqual(v('place-content-center-safe'), { alignContent: 'safe center', justifyContent: 'safe center' });
  assert.deepEqual(v('place-items-end-safe'), { alignItems: 'safe flex-end', justifyItems: 'safe flex-end' });
  assert.deepEqual(v('justify-items-center-safe'), { justifyItems: 'safe center' });
  assert.deepEqual(v('u'), { justifyContent: 'center' });
  assert.deepEqual(v('s'), { alignItems: 'flex-start' });
});

test('transitions of registered custom properties: transition-colors keeps --tw-gradient-from/via/to, non-legacy stops are color()', () => {
  // Tailwind 4.3.3's output, trimmed: the gradient stops are registered <color>s
  const css = ':root{--color-purple-600:oklch(55.8% .288 302.321);--color-white:#fff}'
    + '.bg-linear-to-r{--tw-gradient-position:to right in oklab;background-image:linear-gradient(var(--tw-gradient-stops))}'
    + '.from-purple-600{--tw-gradient-from:var(--color-purple-600);--tw-gradient-stops:var(--tw-gradient-via-stops,var(--tw-gradient-position), var(--tw-gradient-from) var(--tw-gradient-from-position), var(--tw-gradient-to) var(--tw-gradient-to-position))}'
    + '.via-white{--tw-gradient-via:var(--color-white);--tw-gradient-via-stops:var(--tw-gradient-position), var(--tw-gradient-from) var(--tw-gradient-from-position), var(--tw-gradient-via) var(--tw-gradient-via-position), var(--tw-gradient-to) var(--tw-gradient-to-position);--tw-gradient-stops:var(--tw-gradient-via-stops)}'
    + '.transition-colors{transition-property:color,background-color,--tw-gradient-from,--tw-gradient-via,--tw-gradient-to;transition-duration:.15s,.3s,.15s,.15s,.4s}'
    + '.t{transition:--My-Color 1s linear,opacity 2s allow-discrete}'
    + '@property --tw-gradient-from{syntax:"<color>";inherits:false;initial-value:#0000}@property --tw-gradient-via{syntax:"<color>";inherits:false;initial-value:#0000}'
    + '@property --tw-gradient-to{syntax:"<color>";inherits:false;initial-value:#0000}@property --tw-gradient-stops{syntax:"*";inherits:false}'
    + '@property --tw-gradient-via-stops{syntax:"*";inherits:false}@property --tw-gradient-position{syntax:"*";inherits:false}'
    + '@property --tw-gradient-from-position{syntax:"<length-percentage>";inherits:false;initial-value:0%}@property --tw-gradient-via-position{syntax:"<length-percentage>";inherits:false;initial-value:50%}'
    + '@property --tw-gradient-to-position{syntax:"<length-percentage>";inherits:false;initial-value:100%}';
  const r = convert(css);
  assert.equal(r.warnings.length, 0, r.warnings.join('\n'));
  // custom properties as written, in their place: the duration list stays matched by index (MAIN dropped them: the
  // fourth duration went to --tw-gradient-to's neighbor)
  assert.deepEqual(r.table.classes['transition-colors'][0][2], { transitionProperty: ['color', 'backgroundColor', '--tw-gradient-from', '--tw-gradient-via', '--tw-gradient-to'],
    transitionDuration: [0.15, 0.3, 0.15, 0.15, 0.4] });
  assert.deepEqual(r.table.classes.t[0][2].transitionProperty, ['--My-Color', 'opacity']);
  assert.deepEqual(r.table.classes.t[0][2].transitionBehavior, ['normal', 'allow-discrete']);
  // an oklch() stop (Tailwind's palette) in sRGB gamut: color(srgb …), so the runtimes mix it in Oklab as Chrome; a hex one stays
  assert.equal(r.table.classes['from-purple-600'][0][2]['--tw-gradient-from'], 'color(srgb 0.5961 0.0627 0.9804 / 1)');
  assert.equal(r.table.classes['via-white'][0][2]['--tw-gradient-via'], '#ffffff');
  assert.deepEqual(r.table.syntax, { '--tw-gradient-from': 'color', '--tw-gradient-to': 'color', '--tw-gradient-via': 'color' });
});

test('light-dark-registered-property: a registered var set to lowered light-dark() keeps the color-scheme vars in a table with both schemes', () => {
  // css-variables/registered-property-light-dark.html as Next lowers it (lightningcss, Safari 16.4 targets), with another
  // page's `color-scheme: light` rule in the same table (light-dark-inheritance.html): MAIN stored `red green` (both
  // fallbacks), which no element can compute to a colour; Chrome draws green
  const square = '.square{--lightningcss-light: ;--lightningcss-dark:initial;color-scheme:dark;--t:var(--lightningcss-light,red) var(--lightningcss-dark,green);background-color:var(--t)}';
  const light = '.container{--lightningcss-light:initial;--lightningcss-dark: ;color-scheme:light}';
  const kept = 'var(--lightningcss-light,#ff0000) var(--lightningcss-dark,#008000)';
  for (const reg of ['@property --t{syntax:"<color>";inherits:true;initial-value:red}', '@property --t{syntax:"*";inherits:true}', '']) {
    const t = convert(reg + square + light).table;
    const p = t.classes.square[0][2] as Record<string, unknown>;
    assert.equal(p['--t'], kept, reg || 'unregistered');
    assert.deepEqual(p.backgroundColor, { $css: 'var(--t)' }, reg || 'unregistered');
  }
  // the page alone (dark contexts only): the square stays a static green and --t is the same template
  const alone = convert('@property --t{syntax:"<color>";inherits:true;initial-value:red}' + square).table.classes.square[0][2] as Record<string, unknown>;
  assert.equal(alone.backgroundColor, '#008000');
  assert.equal(alone['--t'], kept);
  // a var nothing sets keeps resolving to its fallback at build time
  assert.equal((convert('@property --u{syntax:"<color>";inherits:true;initial-value:red}.u{--u:var(--nobody,blue)}').table.classes.u[0][2] as Record<string, unknown>)['--u'], 'blue');
});
