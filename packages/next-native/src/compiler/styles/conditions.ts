// @media -> condition atoms, @supports evaluation, condition keys.
// Atoms (runtime contract):
//   dark | light                    prefers-color-scheme
//   w>=N | w>N | w<N | w<=N | w=N   viewport width in pt (CSS px); same with h
//   portrait | landscape | reduce-motion | motion-ok | contrast-more | contrast-normal | reduce-transparency | transparency-ok
//   can-hover | no-hover
//   ios | android | native          the platform (`@next-native/core/tailwind.css` variants on [data-nn-platform]; never on the web)
//   device-<kind> | no-device-<kind>   form factor ([data-nn-device], e.g. ios:tablet:)
//   glass | no-glass                native-glass renders as Liquid Glass (iOS 26+; the `glass:` variant on [data-nn-glass])
//   hover | active | focus | focus-visible | focus-within | disabled | enabled | checked   element states
//   read-only | placeholder-shown | indeterminate | valid | invalid | user-valid | user-invalid | default | in-range |
//   out-of-range                    form states
//                                   (Selectors 4 §14; `:read-write` is `!read-only`; "!x": not in the state)
//   placeholder                     the ::placeholder of a form control
//   marker                          the ::marker of a list item
//   details-content                 the ::details-content box of a details (its body)
//   @w>=N | @name:w>=N | @h<N …     @container size queries: the content box of the nearest query container (named:
//                                   the nearest with that container-name), in CSS px; evaluated by the runtime after
//                                   the container is laid out
import { transform } from 'lightningcss';
import { ANCHORED_PROP, anchoredOption } from './anchor.ts';
import type { Ast, Conversion } from './context.ts';
import { KNOWN_PROPS } from './ua.ts';

/** `atoms`: the query holds while all of them hold (none: always). `drop`: the rule is left out; `never` = the feature has
 *  a fixed value in an app that the query does not ask for (quiet, and `not` of it always holds); else unsupported (warned). */
export type MediaEval = { atoms: string[] } | { drop: string; never?: true };
const ALWAYS: MediaEval = { atoms: [] };
const never = (what: string): MediaEval => ({ drop: what, never: true });
/** Media features whose value is fixed in a native app, as the runtimes' matchMedia (src/runtime/web/media.js) and
 *  `<source media>` (NNImageSource) answer them: an app is `standalone`, has scripting, a fast update, no forced or
 *  inverted colors, standard dynamic range, no grid output. `[]` lists the values that match. (`color-gamut` depends on
 *  the platform: mediaCondition.) */
const FIXED: Record<string, string[]> = {
  'display-mode': ['standalone'], scripting: ['enabled'], update: ['fast'], 'forced-colors': ['none'], 'inverted-colors': ['none'],
  'dynamic-range': ['standard'], 'video-dynamic-range': ['standard'],
};

function lengthToPx(cx: Conversion, v: Ast): number | null {
  const d = v?.type === 'value' ? v.value : v; // {type:'value', value:{unit,value}} or {unit,value}
  if (!d || typeof d.value !== 'number') return null;
  switch (d.unit) {
    case 'px': return d.value;
    case 'rem': case 'em': return d.value * cx.rootFontPx;
    case 'pt': return (d.value * 4) / 3;
    // the other absolute units (CSS Values 4 §6.2: 1in = 96px = 2.54cm = 6pc)
    case 'in': return d.value * 96;
    case 'pc': return d.value * 16;
    case 'cm': return (d.value * 96) / 2.54;
    case 'mm': return (d.value * 96) / 25.4;
    case 'q': case 'Q': return (d.value * 96) / 101.6;
    default: return null;
  }
}

const RANGE_OPS: Record<string, string> = { 'greater-than-equal': '>=', 'greater-than': '>', 'less-than': '<', 'less-than-equal': '<=', equal: '=' };

function mediaCondition(cx: Conversion, c: Ast): MediaEval {
  if (!c) return { atoms: [] };
  if (c.type === 'operation') {
    if (c.operator !== 'and') return { drop: `media "${c.operator}" operator` };
    const atoms: string[] = [];
    let dropped: MediaEval | null = null;
    for (const sub of c.conditions) {
      const r = mediaCondition(cx, sub);
      if ('drop' in r) { if (r.never) return r; dropped ??= r; continue; } // a part that never holds decides the conjunction
      atoms.push(...r.atoms);
    }
    return dropped ?? { atoms };
  }
  if (c.type === 'not') {
    const r = mediaCondition(cx, c.value);
    if ('drop' in r) return r.never ? ALWAYS : r;
    const not = negated(r.atoms);
    return not.length === 1 ? not[0] : { drop: 'media "not" of a conjunction' };
  }
  if (c.type !== 'feature') return { drop: `media condition ${c.type}` };
  const f = c.value;
  if (f.type === 'plain' || f.type === 'boolean') {
    const val = f.value?.value;
    const fixed = Object.hasOwn(FIXED, f.name) ? FIXED[f.name] : undefined; // own keys only: `(toString)`, `(constructor)` are unknown features
    // `(scripting)` alone holds unless the fixed value is `none`
    if (fixed) return (val === undefined ? fixed[0] !== 'none' : fixed.includes(val)) ? ALWAYS : never(`${f.name}:${val ?? ''}`);
    switch (f.name) {
      // a gamut matches when the screen covers it (as Safari / Chrome answer): iOS draws Display P3 (`p3` holds there), the
      // Android runtime draws sRGB (render/NNColors.kt clips P3, as Chrome answers on that surface): a P3 palette under
      // `(color-gamut: p3)` (Radix Themes) is iOS's, Android keeps the sRGB hex values
      case 'color-gamut': return val === 'p3' ? { atoms: ['ios'] } : val === 'srgb' || val === undefined ? ALWAYS : never(`color-gamut:${val}`);
      case 'prefers-color-scheme': return val === 'dark' || val === 'light' ? { atoms: [val] } : { drop: `prefers-color-scheme:${val}` };
      // the `any-` forms answer as the primary input does (media.js): a touch screen, or a pointer that can hover (iPad)
      case 'hover': case 'any-hover':
        return val === 'hover' || val === undefined ? { atoms: ['can-hover'] } : val === 'none' ? { atoms: ['no-hover'] } : { drop: `${f.name}:${val}` };
      case 'pointer': case 'any-pointer':
        return val === 'fine' ? { atoms: ['can-hover'] } : val === 'coarse' ? { atoms: ['no-hover'] } : val === 'none' ? never(`${f.name}:none`)
          : val === undefined ? ALWAYS : { drop: `${f.name}:${val}` };
      case 'orientation': return val === 'portrait' || val === 'landscape' ? { atoms: [val] } : val === undefined ? ALWAYS : { drop: `orientation:${val}` };
      case 'prefers-reduced-motion': return { atoms: [val === 'reduce' ? 'reduce-motion' : 'motion-ok'] };
      // `less` and `custom` (forced colors) are never set on iOS / Android: `(prefers-contrast)` alone is `more`, and
      // `no-preference` its negation (`contrast-normal`), as Chrome on a phone answers them
      case 'prefers-contrast': return val === 'more' || val === undefined ? { atoms: ['contrast-more'] } : val === 'no-preference' ? { atoms: ['contrast-normal'] }
        : val === 'less' || val === 'custom' ? never(`prefers-contrast:${val}`) : { drop: `prefers-contrast:${val}` };
      case 'monochrome': return val === undefined ? never('monochrome') : { drop: `monochrome:${val}` };
      case 'grid': return val === undefined ? never('grid') : { drop: `grid:${val}` };
      case 'prefers-reduced-transparency': return { atoms: [val === 'reduce' ? 'reduce-transparency' : 'transparency-ok'] };
      default: return { drop: `media feature (${f.name}${val ? ':' + val : ''})` };
    }
  }
  if (f.type === 'range') {
    const dim = f.name === 'width' ? 'w' : f.name === 'height' ? 'h' : null;
    if (!dim) return { drop: `media range feature ${f.name}` };
    const px = lengthToPx(cx, f.value?.value);
    if (px == null) return { drop: `media range value ${JSON.stringify(f.value)}` };
    return { atoms: [`${dim}${RANGE_OPS[f.operator]}${+px.toFixed(3)}`] };
  }
  return { drop: `media feature type ${f.type}` };
}

/** One result per query in the list (a comma list is an OR: each query becomes its own set of entries). */
export function evalMediaQueryList(cx: Conversion, q: Ast): MediaEval[] {
  return q.mediaQueries.flatMap((mq: Ast): MediaEval[] => {
    // the app is on a screen: `all` and `screen` match, `print` and any other type (`tv`, an unknown one) never do
    const type = typeof mq.mediaType === 'string' ? mq.mediaType : String(mq.mediaType?.custom ?? mq.mediaType?.value ?? 'unknown');
    const screen = type === 'all' || type === 'screen';
    // `not print` (`not unknown`) always matches; `not all and (width >= 48rem)` (Tailwind 4's max-md:) is the condition negated
    if (mq.qualifier === 'not') {
      if (!screen) return [{ atoms: [] }];
      const r = mediaCondition(cx, mq.condition);
      return 'drop' in r ? [r.never ? ALWAYS : r] : negated(r.atoms);
    }
    if (!screen) return [{ drop: type === 'print' ? 'print' : `media type ${type}` }];
    return [mediaCondition(cx, mq.condition)];
  });
}

const OPPOSITE: Record<string, string> = { dark: 'light', light: 'dark', portrait: 'landscape', landscape: 'portrait',
  'reduce-motion': 'motion-ok', 'motion-ok': 'reduce-motion', 'can-hover': 'no-hover', 'no-hover': 'can-hover',
  'reduce-transparency': 'transparency-ok', 'transparency-ok': 'reduce-transparency', 'contrast-more': 'contrast-normal',
  'contrast-normal': 'contrast-more', ios: 'android', android: 'ios' };

/** not (a and b …) = (not a) or (not b) …: one entry per negated atom; an atom without a negation drops the query, and
 *  `not` of no condition (`not all`) never matches (dropped). */
function negated(atoms: string[]): MediaEval[] {
  if (!atoms.length) return [never('media "not all"')];
  const out: MediaEval[] = [];
  for (const a of atoms) {
    const range = /^([wh])(>=|>|<=|<)(.+)$/.exec(a);
    const not = range ? range[1] + INVERT[range[2]] + range[3] : Object.hasOwn(OPPOSITE, a) ? OPPOSITE[a] : undefined;
    if (!not) return [{ drop: `media "not" of ${a}` }];
    out.push({ atoms: [not] });
  }
  return out;
}

const INVERT: Record<string, string> = { '>=': '<', '>': '<=', '<': '>=', '<=': '>' };

/** `@container [name] <condition>` → atoms (`@w>=384`, `@card:h<480`). Size features (width, height, inline-size,
 *  block-size) joined by `and`, or one negated range; style() queries, orientation/aspect-ratio and `or` are dropped. */
export function evalContainerCondition(cx: Conversion, name: string | null, c: Ast): MediaEval {
  const prefix = name ? `@${name}:` : '@';
  const one = (f: Ast, negate: boolean): MediaEval => {
    if (f?.type !== 'feature') return { drop: `container condition ${f?.type}` };
    const v = f.value;
    if (v.type !== 'range') return { drop: `container feature (${v.name}${v.value?.value ? ':' + v.value.value : ''})` };
    const dim = v.name === 'width' || v.name === 'inline-size' ? 'w' : v.name === 'height' || v.name === 'block-size' ? 'h' : null;
    if (!dim) return { drop: `container range feature ${v.name}` };
    const px = lengthToPx(cx, v.value?.value);
    if (px == null) return { drop: `container range value ${JSON.stringify(v.value)}` };
    let op = RANGE_OPS[v.operator];
    if (negate) { if (!INVERT[op]) return { drop: 'container "not" of an equality' }; op = INVERT[op]; }
    return { atoms: [`${prefix}${dim}${op}${+px.toFixed(3)}`] };
  };
  // `anchored(fallback: <option>)` (CSS Anchor Positioning 1 §6; anchor.ts rewrote it as a style() query): the option the
  // nearest anchored query container chose (`@anchored=flip-block`, `@anchored!=…` for `not`; `none`: its own style)
  const anchoredQuery = (q: Ast, negate: boolean): MediaEval | null => {
    const d = q.value?.type === 'declaration' ? q.value.value : null;
    if (d?.property !== 'custom' || d.value?.name !== ANCHORED_PROP) return null;
    const text = (d.value.value ?? []).map((t: Ast) => (t.type === 'token' ? (t.value.type === 'white-space' ? ' ' : String(t.value.value ?? '')) : t.type === 'dashed-ident' ? String(t.value) : '')).join('');
    return { atoms: [`${prefix}anchored${negate ? '!=' : '='}${anchoredOption(text)}`] };
  };
  if (!c) return { drop: 'empty container condition' };
  if (c.type === 'not' && c.value?.type !== 'style') return one(c.value, true);
  if (c.type === 'operation') {
    if (c.operator !== 'and') return { drop: `container "${c.operator}" operator` };
    const atoms: string[] = [];
    for (const sub of c.conditions) {
      const r = sub.type === 'not' ? one(sub.value, true) : one(sub, false);
      if ('drop' in r) return r;
      atoms.push(...r.atoms);
    }
    return { atoms };
  }
  if (c.type === 'style') return anchoredQuery(c, false) ?? { drop: 'container style() query' };
  if (c.type === 'not' && c.value?.type === 'style') return anchoredQuery(c.value, true) ?? { drop: 'container style() query' };
  return one(c, false);
}

// @supports asks "does the *native runtime* support this?". Colors we compute at build time are supported, so
// Tailwind's lab()/color-mix() overrides win over their hex fallbacks (keeps wide gamut as P3).
const COLOR_FN = /^(color-mix|lab|lch|oklab|oklch|color|hwb|hsla?|rgba?)\(/i;

// lightningcss folds `(-webkit-backdrop-filter: x) or (backdrop-filter: x)` (Tailwind's supports-backdrop-filter:)
// into one declaration whose `vendor_prefix` lists the alternatives ("none" = unprefixed): any of them may answer.
// Vendor-prefixed properties are not supported natively, as in Chrome; that includes `-webkit-touch-callout`,
// iOS Safari's own (shadcn's `supports-[-webkit-touch-callout:none]:absolute` works around Safari's fixed
// positioning, which the native fixed layer does not share).
function supportsDecl(propertyId: Ast, value: string): boolean {
  const prefixes: string[] = propertyId.vendor_prefix?.length ? propertyId.vendor_prefix : ['none'];
  return prefixes.some((p) => supportsProp((p === 'none' ? '' : `-${p}-`) + propertyId.property, value));
}

function supportsProp(prop: string, value: string): boolean {
  // a custom property takes any <declaration-value>, and a declaration whose value has a var() is valid until computed
  // time (CSS Variables 1 §2, §3): what the runtimes resolve, whatever the vars hold
  if (prop.startsWith('--')) return prop !== '--' && declarationValue(value); // `--` alone is reserved
  if (prop.startsWith('-webkit-') || prop.startsWith('-moz-') || prop.startsWith('-ms-') || prop.startsWith('-o-') || prop === 'margin-trim') return false;
  // a declaration as it would be written in a rule: a value (`(margin: )` has none), one declaration (`(margin: 0;)`,
  // `(margin: 0 or padding: 0)` are not), `!important` allowed (CSS Conditional 3 §2.1)
  const v = value.replace(/!\s*important\s*$/i, '').trim();
  if (!v || !declarationValue(value)) return false;
  // what lightningcss leaves `unparsed` but Chrome parses: a var() or env() (substituted at computed time; the
  // runtimes read the safe-area insets), a CSS-wide keyword alone, `subgrid` with its line names (the runtimes lay it out)
  if (/\b(var|env)\(/i.test(v) || /^(inherit|initial|unset|revert|revert-layer)$/i.test(v)) return KNOWN_PROPS.has(prop) || /(^|-)color$/.test(prop) || prop === 'background';
  if (prop === 'grid-template-columns' || prop === 'grid-template-rows') if (/^subgrid(\s*\[[^[\]]*\])*$/i.test(v)) return true;
  if (/(^|-)color$/.test(prop) || prop === 'fill' || prop === 'stroke') {
    if (/\bfrom\b/.test(v)) return false; // relative color syntax: not yet
    return (COLOR_FN.test(v) || /^#|^[a-z]+$/i.test(v)) && typedValue(prop, v);
  }
  if (prop === 'background' && /\bfrom\b/.test(v)) return false;
  return (KNOWN_PROPS.has(prop) || prop === 'background') && typedValue(prop, v);
}

/** Whether lightningcss types the value for the property (an invalid one is `unparsed`); properties it does not model
 *  (`custom`) cannot be checked and count as valid. Memoized. */
const typedCache = new Map<string, boolean>();
function typedValue(prop: string, value: string): boolean {
  // syntax the runtimes read that lightningcss leaves untyped: `calc-size()` (box sizes, css-anim-layout) and a
  // gradient's interpolation space (Tailwind 4's `@supports (background-image: linear-gradient(in lab, red, red))`)
  if (/\bcalc-size\(/i.test(value) || /gradient\(\s*(?:[^,()]*\s)?in\s+[a-z-]+/i.test(value)) return true;
  const key = prop + ':' + value;
  let ok = typedCache.get(key);
  if (ok === undefined) {
    let decls: Ast[] = [];
    try {
      transform({ filename: 'supports.css', code: Buffer.from(`.x{${key}}`), errorRecovery: true,
        visitor: { Rule: { style(r: Ast) { decls = r.value.declarations?.declarations ?? []; } } } });
    } catch { decls = []; }
    ok = decls.length > 0 && decls.every((d) => d.property !== 'unparsed');
    typedCache.set(key, ok);
  }
  return ok;
}

// pseudo-classes and -elements Chrome parses that lightningcss does not know (it reads them as `custom`)
const KNOWN_CUSTOM_PSEUDOS = new Set(['scroll-marker', 'scroll-marker-group', 'scroll-button']);

/** `selector(S)`: S parses as one complex selector (CSS Conditional 4 §3; a list is not): non-forgiving, so an unknown pseudo-class or -element
 *  anywhere (`:is(:foo, .a)` too) makes it false, as does a namespace prefix the sheet did not declare. */
function supportsSelector(text: string, namespaces: Map<string, string>): boolean {
  let sels: Ast = null;
  const decl = [...namespaces].map(([prefix, url]) => `@namespace ${prefix ? prefix + ' ' : ''}${JSON.stringify(url)};`).join('');
  try {
    const r = transform({ filename: 'supports.css', code: Buffer.from(`${decl}${text}{color:red}`), errorRecovery: true,
      visitor: { Rule: { style(r: Ast) { sels = r.value.selectors; } } } });
    if (r.warnings?.some((w: Ast) => !/Unknown pseudo/i.test(w.message))) return false;
  } catch { return false; }
  if (sels?.length !== 1) return false; // one <complex-selector>: `selector(div, div)` is not one
  let ok = true;
  const visit = (x: Ast) => {
    if (!ok || x == null || typeof x !== 'object') return;
    if (Array.isArray(x)) { x.forEach(visit); return; }
    if ((x.type === 'pseudo-class' || x.type === 'pseudo-element') && (x.kind === 'custom' || x.kind === 'custom-function')
      && !KNOWN_CUSTOM_PSEUDOS.has(String(x.name))) { ok = false; return; }
    if (x.type === 'namespace' && x.kind === 'named' && !namespaces.has(x.prefix)) { ok = false; return; }
    for (const v of Object.values(x)) visit(v);
  };
  visit(sels);
  return ok;
}

/** The at-rules the converter reads (`at-rule(@media)`, CSS Conditional 5 §2). */
const AT_RULES = new Set(['media', 'supports', 'container', 'layer', 'keyframes', 'font-face', 'property', 'import', 'namespace', 'charset', 'scope', 'starting-style', 'counter-style', 'font-feature-values', 'page']);
/** What the runtimes load (CSS Conditional 5 §2.4): CoreText and Android's Typeface read these formats and techs. */
const FONT_FORMATS = new Set(['collection', 'opentype', 'truetype', 'woff', 'woff2']);
const FONT_TECHS = new Set(['features-opentype', 'features-aat', 'color-colrv0', 'color-sbix', 'color-cbdt', 'variations', 'palettes']);

/** `at-rule()`, `font-format()`, `font-tech()` (lightningcss leaves them `unknown`): one keyword argument each. */
function supportsFunction(text: string): boolean {
  const m = /^\s*(at-rule|font-format|font-tech)\(\s*([^()]*?)\s*\)\s*$/i.exec(text);
  if (!m) return false;
  const [, fn, arg] = m;
  if (fn.toLowerCase() === 'at-rule') return /^@[a-z-]+$/i.test(arg) && AT_RULES.has(arg.slice(1).toLowerCase());
  if (!/^[a-z0-9-]+$/i.test(arg)) return false; // one keyword: not a string, a list or nothing
  return (fn.toLowerCase() === 'font-format' ? FONT_FORMATS : FONT_TECHS).has(arg.toLowerCase());
}

/** A <declaration-value> (CSS Syntax 3 §8.2) with an optional trailing `!important`: no `;` or `!` at its top level,
 *  nor at the top level of a var()'s fallback (also a <declaration-value>). Strings, comments and CDO tokens are skipped. */
function declarationValue(value: string): boolean {
  const v = value.replace(/!\s*important\s*$/i, '');
  const stack: string[] = []; // open blocks; 'v' is a var( whose fallback is checked like the top level
  for (let i = 0; i < v.length; i++) {
    const ch = v[i];
    if (ch === '"' || ch === "'") { const end = v.indexOf(ch, i + 1); if (end < 0) return true; i = end; continue; }
    if (ch === '/' && v[i + 1] === '*') { const end = v.indexOf('*/', i + 2); if (end < 0) return true; i = end + 1; continue; }
    if (ch === '\\') { i++; continue; }
    if (v.startsWith('<!--', i)) { i += 3; continue; } // a CDO token, not a `!`
    if (ch === '(' || ch === '[' || ch === '{') { stack.push(ch === '(' && /var$/i.test(v.slice(Math.max(0, i - 3), i)) ? 'v' : ch); continue; }
    if (ch === ')' || ch === ']' || ch === '}') { stack.pop(); continue; }
    if ((ch === ';' || ch === '!') && (stack.length === 0 || stack[stack.length - 1] === 'v')) return false;
  }
  return true;
}

/** Where an @supports condition holds: a mask of the platforms (SUPPORTS_IOS | SUPPORTS_ANDROID; 0 = false). */
export const SUPPORTS_IOS = 1, SUPPORTS_ANDROID = 2, SUPPORTS_ALL = 3;
/** WebKit's text-style font keywords (Safari answers `@supports (font: -apple-system-body)` true; Chrome false). */
const TEXT_STYLE = /^-apple-system-(short-|tall-)?(headline|body|subheadline|footnote|caption[12]|title[0-4])$/i;
const isTextStyleTest = (c: Ast) => c.type === 'declaration' && c.propertyId.property === 'font' && !c.propertyId.vendor_prefix?.length && TEXT_STYLE.test(String(c.value).trim());

/** `namespaces`: the sheet's valid @namespace prefixes ("" = the default namespace) and their URLs, for selector().
 *  Safari's Dynamic Type opt-in tests `(font: -apple-system-body)` (the runtimes' `ios` entry: props.ts) hold on iOS
 *  only; in an `and` with one, `(-webkit-touch-callout: none)` (the idiom's "iOS, not macOS Safari") does too. */
export function evalSupports(c: Ast, namespaces: Map<string, string> = new Map()): number {
  switch (c.type) {
    case 'not': return SUPPORTS_ALL & ~evalSupports(c.value, namespaces);
    case 'and': {
      const textStyle = c.value.some(isTextStyleTest);
      return c.value.reduce((m: number, x: Ast) => m & (textStyle && x.type === 'declaration' && x.propertyId.property === '-webkit-touch-callout'
        ? SUPPORTS_IOS : evalSupports(x, namespaces)), SUPPORTS_ALL);
    }
    case 'or': return c.value.reduce((m: number, x: Ast) => m | evalSupports(x, namespaces), 0);
    case 'declaration': return isTextStyleTest(c) ? SUPPORTS_IOS : supportsDecl(c.propertyId, c.value) ? SUPPORTS_ALL : 0;
    case 'selector': return supportsSelector(String(c.value), namespaces) ? SUPPORTS_ALL : 0;
    case 'unknown': return supportsFunction(String(c.value)) ? SUPPORTS_ALL : 0;
    default: return 0;
  }
}

export { condKey } from './cond-key.ts';
