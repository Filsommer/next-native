// Writes the converter's tables the Swift and Kotlin style runtimes are tested on (styles.test.ts checks that they are
// current):
//   ios/Tests/Style/fixtures/overlay-animations.json  test-fixtures/styles/overlay-animations.css (OverlayAnimations.swift)
//   ios/Tests/Style/fixtures/html-batch.json          test-fixtures/styles/html-batch.css (HTMLBatch.swift, golden dumps):
//                                                     /html-lab's Tailwind classes plus hand-written container queries
//   ios/Tests/Style/fixtures/css-next.json            test-fixtures/styles/css-next.css (HTMLBatch.swift cssNextChecks,
//                                                     golden dumps): opacity modifiers, ::before/::after, backgrounds
//   ios/Tests/Style/fixtures/cascade-themes.json      test-fixtures/styles/cascade-themes.css (HTMLBatch.swift
//                                                     cascadeChecks): ancestor-class rules, theme presets, root vars
//   ios/Tests/Style/fixtures/cascade-3.json           test-fixtures/styles/cascade-3.css (HTMLBatch.swift cascadeChecks: wpt-cascade-3)
//   ios/Tests/Style/fixtures/corpus-depth.json        test-fixtures/styles/corpus-depth.css (HTMLBatch.swift cascadeChecks:
//                                                     corpus-depth: em custom properties in calc(), shadcn/typeset)
//   ios/Tests/Style/fixtures/starting-style.json      test-fixtures/styles/starting-style.css (HTMLBatch.swift startingStyleChecks:
//                                                     @starting-style entries, transition-behavior)
//   ios/Tests/Style/fixtures/cascade-2.json           test-fixtures/styles/cascade-2.css (HTMLBatch.swift cascadeChecks):
//                                                     nesting, layers, custom properties at computed time, attribute flags
//   ios/Tests/Style/fixtures/rtl-logical.json         test-fixtures/styles/rtl-logical.css (HTMLBatch.swift cascadeChecks):
//                                                     logical properties mapped by direction at run time (rtl-bidi)
//   ios/Tests/Style/fixtures/script-vars.json         test-fixtures/styles/script-vars.css (HTMLBatch.swift cascadeChecks:
//                                                     custom properties a script sets, scriptVars)
//   ios/Tests/Style/fixtures/script-sh.json / -tm.json test-fixtures/styles/script-sh.css / -tm.css (cascadeChecks and
//                                                     scriptSwitchChecks: its skeptic's shorthands beside longhands; times,
//                                                     em and number templates)
//   ios/Tests/Style/fixtures/shop-theme.json          test-fixtures/styles/shop-theme.css (the DOM suite's
//                                                     root-media-custom-properties block, host-dom/ShopDark.kt): the Shop's
//                                                     globals.css as Tailwind compiles it (shop-theme.ts writes the CSS first)
//   ios/Tests/Style/fixtures/dark-bits-*.json         test-fixtures/styles/dark-bits-class.css / -attr / -cs / -df.css (the DOM suite's
//                                                     dark-scheme-bits-split block, host-dom/DarkBits.kt): media vs theme
//   ios/Tests/Style/fixtures/light-dark-registered.json test-fixtures/styles/light-dark-registered.css (the DOM suite's
//                                                     light-dark-registered-property block, host-dom/LightDarkRegistered.kt)
//   ios/Tests/Style/fixtures/inline-parity.json       test-fixtures/styles/inline-parity.css (InlineParity.swift, golden
//   ios/Tests/Style/fixtures/inline-parity-cases.json dumps): every declaration also as a React inline style, with the
//                                                     converter's warnings for it (the runtimes must type it the same)
// Run: node --experimental-strip-types --no-warnings src/compiler/test/write-overlay-fixture.ts
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { convertStyles } from '../index.ts';
import { shopThemeCss } from './shop-theme.ts';

export const FIXTURE_TABLES = ['overlay-animations', 'html-batch', 'css-next', 'inline-parity', 'cascade-themes', 'cascade-2', 'rtl-logical', 'cascade-3', 'corpus-depth', 'starting-style', 'script-vars', 'script-sh', 'script-tm', 'shop-theme', 'dark-bits-class', 'dark-bits-attr', 'dark-bits-cs', 'dark-bits-df', 'light-dark-registered'];

const camel = (s: string) => s.replace(/^-(webkit|moz|ms)-/, '').replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

/** React DOM's unitless properties (react-dom 19 `unitlessNumbers`): it writes their numbers without `px`. */
export const REACT_UNITLESS = new Set(('animationIterationCount aspectRatio borderImageOutset borderImageSlice borderImageWidth boxFlex ' +
  'boxFlexGroup boxOrdinalGroup columnCount columns flex flexGrow flexPositive flexShrink flexNegative flexOrder gridArea gridRow ' +
  'gridRowEnd gridRowSpan gridRowStart gridColumn gridColumnEnd gridColumnSpan gridColumnStart fontWeight lineClamp lineHeight ' +
  'opacity order orphans scale tabSize widows zIndex zoom fillOpacity floodOpacity stopOpacity strokeDasharray strokeDashoffset ' +
  'strokeMiterlimit strokeOpacity strokeWidth WebkitAnimationIterationCount WebkitBoxFlex WebkitBoxOrdinalGroup WebkitColumnCount ' +
  'WebkitColumns WebkitFlex WebkitFlexGrow WebkitFlexPositive WebkitFlexShrink WebkitLineClamp').split(' '));

/** The inline-parity corpus: each class's declaration as a React style key and value, and whether the converter warns
 *  about it (then the runtimes need not agree with its table). `.n…` classes are React number values (css-fix-3): the
 *  class holds what React DOM writes for `style={{[key]: n}}` (no px for its unitless properties and 0), the case's value
 *  is the number (`label` names it for the golden dumps). */
export function inlineParityCases() {
  const css = fs.readFileSync(fileURLToPath(new URL('../test-fixtures/styles/inline-parity.css', import.meta.url)), 'utf8');
  return [...css.matchAll(/^\.([pn]\d+) \{ ([-a-z]+): (.+) \}$/gm)].map(([line, cls, prop, value]) => {
    const warned = convertStyles([{ href: '/x.css', css: line }]).warnings.length > 0;
    if (cls[0] === 'p') return { cls, key: camel(prop), value, warned };
    const key = prop.startsWith('-webkit-') ? 'Webkit' + camel(prop).replace(/^./, (c) => c.toUpperCase()) : camel(prop);
    const n = parseFloat(value);
    const written = REACT_UNITLESS.has(key) || n === 0 ? String(n) : `${n}px`;
    if (written !== value) throw new Error(`${cls}: React DOM writes ${key}: ${n} as "${written}", not "${value}"`);
    return { cls, key, value: n, label: `${n} (number)`, warned };
  });
}

export function fixtureTable(name: string) {
  const css = fs.readFileSync(fileURLToPath(new URL(`../test-fixtures/styles/${name}.css`, import.meta.url)), 'utf8');
  return convertStyles([{ href: '/x.css', css }]).table;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  fs.writeFileSync(fileURLToPath(new URL('../test-fixtures/styles/shop-theme.css', import.meta.url)), await shopThemeCss());
  for (const name of FIXTURE_TABLES) {
    const out = fileURLToPath(new URL(`../../../ios/Tests/Style/fixtures/${name}.json`, import.meta.url));
    fs.writeFileSync(out, JSON.stringify(fixtureTable(name), null, 1) + '\n');
    console.log('wrote', out);
  }
  const cases = fileURLToPath(new URL('../../../ios/Tests/Style/fixtures/inline-parity-cases.json', import.meta.url));
  fs.writeFileSync(cases, JSON.stringify(inlineParityCases(), null, 1) + '\n');
  console.log('wrote', cases);
}
