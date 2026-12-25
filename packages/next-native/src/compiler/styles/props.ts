// Typed lightningcss declaration -> native props (RN-style camelCase keys).
import { ANCHOR_FN, anchorKeyword, anchorProp, anchorValue } from './anchor.ts';
import { nativeColor } from './color.ts';
import type { Ast, Conversion, Scheme } from './context.ts';
import { typedText } from './templates.ts';
import { INVALID, resolveList } from './tokens.ts';
import { IGNORE_PROPS, INHERITED, NATIVE_PROP_KEYS, RUNTIME_KEYS } from './ua.ts';
import { calcNumberOrPercent, declaration, dim, fold, isRuntimeTerm, len, round, sides } from './values.ts';

type Props = Record<string, unknown>;

export const camel = (s: string) => s.replace(/^-(webkit|moz|ms)-/, '').replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/** An inline-axis pair (`margin-inline: a b`): physical when both sides are equal (direction-free), else the logical keys
 *  (`marginInlineStart`, `borderInlineEndWidth`) the runtimes map by the box's direction. */
function inlinePair(o: Props, prefix: string, suffix: string, start: unknown, end: unknown): void {
  const physical = prefix === 'inset' ? ['left', 'right'] : [`${prefix}Left${suffix}`, `${prefix}Right${suffix}`];
  if (JSON.stringify(start) === JSON.stringify(end)) { if (start != null) o[physical[0]] = start; if (end != null) o[physical[1]] = end; return; }
  if (start != null) o[`${prefix}InlineStart${suffix}`] = start;
  if (end != null) o[`${prefix}InlineEnd${suffix}`] = end;
}
const kw = (x: Ast): string => (typeof x === 'string' ? x : typeof x?.value === 'string' ? x.value : x?.type);
/** Other engines' prefixes (`-ms-overflow-style` in every scrollbar-hide utility, `-moz-column-break-inside`) and
 *  `page-break-*` (paged media only): Chrome drops them too (it knows no `-ms-` / `-moz-` property), so they go quietly. */
const otherEngine = (name: string) => /^-(ms|moz|o|khtml)-/.test(name) || /^page-break-/.test(name);
const GRID_LINES = new Set(['grid-row-start', 'grid-row-end', 'grid-column-start', 'grid-column-end']);
const ALIGN_TARGETS = new Set(['align-items', 'align-self', 'align-content', 'justify-content', 'justify-items', 'justify-self']);
/** `items`: align-items / align-self / justify-items / justify-self keep `normal`, which is not `stretch` for a grid's
 *  replaced items (Grid §6.2: an `<img>` under `justify-self: normal` sits at the start at its natural size; WPT
 *  grid-items-sizing-alignment-001); the runtimes lay a flex item's `normal` out as stretch (NNYoga.align). The content
 *  distributions' `normal` stays `stretch`. */
const alignKw = (x: Ast, items = false): string => {
  // `last baseline`: its fallback alignment, safe end (CSS Align 3 §4.2; no engine here aligns last baselines: WPT
  // grid-abspos-staticpos-*-rtl-last-baseline-*, Chrome puts the box at the end)
  if (x?.type === 'baseline-position') return x.value === 'last' ? 'flex-end' : 'baseline';
  const v = kw(x);
  return safe(x, v === 'start' || v === 'self-start' ? 'flex-start' : v === 'end' || v === 'self-end' ? 'flex-end' : v === 'normal' && !items ? 'stretch' : v);
};
/** `safe` overflow alignment (`justify-center-safe`, `items-end-safe`, Tailwind 4.1): `safe center` / `safe flex-end`,
 *  which the runtimes place at start when the content overflows (CSS Align 3 §4.4: NNYoga's safe mask, nn_grid.cpp);
 *  `unsafe` is the engines' default and a safe start is start: both go as the plain keyword. */
const safe = (x: Ast, v: string): string => (x?.overflow === 'safe' && v !== 'flex-start' && v !== 'start' ? `safe ${v}` : v);
/** justify-content keeps `start` / `end`: in a reversed flex container they are the other ends of flex-start / flex-end
 *  (CSS Align 3 §5.1; the runtimes resolve them, NNYoga.flexJustify; a runtime before that reads them as before). */
const justifyKw = (x: Ast): string => {
  const v = kw(x);
  return v === 'start' || v === 'end' ? safe(x, v) : alignKw(x);
};
const fontWeight = (w: Ast): number | string => {
  if (w.type !== 'absolute') return w.type; // bolder | lighter: relative to the parent, resolved by the runtime
  return w.value.type === 'weight' ? w.value.value : w.value.type === 'bold' ? 700 : 400;
};
/** The font-variant longhands the runtimes turn into OpenType features (NNFontFeatures), with their keyword groups (CSS
 *  Fonts 4 §6): a value is `normal`, `none` (ligatures only) or at most one keyword of each group. */
const FONT_VARIANTS: Record<string, string[][]> = {
  'font-variant-ligatures': [['common-ligatures', 'no-common-ligatures'], ['discretionary-ligatures', 'no-discretionary-ligatures'],
    ['historical-ligatures', 'no-historical-ligatures'], ['contextual', 'no-contextual']],
  'font-variant-caps': [['small-caps', 'all-small-caps', 'petite-caps', 'all-petite-caps', 'unicase', 'titling-caps']],
  'font-variant-numeric': [['lining-nums', 'oldstyle-nums'], ['proportional-nums', 'tabular-nums'], ['diagonal-fractions', 'stacked-fractions'],
    ['ordinal'], ['slashed-zero']],
  'font-variant-east-asian': [['jis78', 'jis83', 'jis90', 'jis04', 'simplified', 'traditional'], ['full-width', 'proportional-width'], ['ruby']],
  'font-variant-position': [['sub', 'super']],
};
/** A font-variant longhand's value as the table holds it (keywords in written order), null when invalid. */
function fontVariantValue(name: string, txt: string): string | null {
  const words = txt.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 1 && (words[0] === 'normal' || (words[0] === 'none' && name === 'font-variant-ligatures'))) return words[0];
  const groups = FONT_VARIANTS[name], seen = new Set<string[]>();
  for (const w of words) {
    const g = groups.find((x) => x.includes(w));
    if (!g || seen.has(g)) return null;
    seen.add(g);
  }
  return words.length ? words.join(' ') : null;
}
/** The `font-variant` shorthand: every longhand, the ones it does not name reset to `normal`; null when invalid. Its
 *  `font-variant-alternates` and `font-variant-emoji` keywords are accepted and not drawn. */
function fontVariant(txt: string): Props | null {
  const words = txt.toLowerCase().split(/\s+/).filter(Boolean);
  const o: Props = {};
  for (const n of Object.keys(FONT_VARIANTS)) o[camel(n)] = 'normal';
  o.fontVariantAlternates = words.includes('historical-forms') ? '"hist" 1' : 'normal'; // its functions are not taken here
  if (words.length === 1 && (words[0] === 'normal' || words[0] === 'none')) { o.fontVariantLigatures = words[0]; return o; }
  const parts: Record<string, string[]> = {};
  for (const w of words) {
    const n = Object.keys(FONT_VARIANTS).find((k) => FONT_VARIANTS[k].some((g) => g.includes(w)));
    if (n) (parts[n] ??= []).push(w);
    else if (!/^(historical-forms|emoji|text|unicode)$/.test(w)) return null;
  }
  for (const [n, ws] of Object.entries(parts)) {
    const v = fontVariantValue(n, ws.join(' '));
    if (v == null) return null;
    o[camel(n)] = v;
  }
  return o;
}
/** `font-feature-settings`: `normal`, or `"tag" value` items (on = 1, off = 0, no value = 1) joined by `, `; null when
 *  invalid (a tag is 4 printable ASCII characters). */
export function featureSettings(txt: string): string | null {
  if (txt.trim().toLowerCase() === 'normal') return 'normal';
  const items = txt.split(',').map((item) => {
    const m = /^\s*(["'])([\x20-\x7e]{4})\1\s*(on|off|\d+)?\s*$/i.exec(item);
    if (!m) return null;
    const v = m[3] == null || m[3].toLowerCase() === 'on' ? 1 : m[3].toLowerCase() === 'off' ? 0 : Number(m[3]);
    return `"${m[2]}" ${v}`;
  });
  return items.length && items.every(Boolean) ? items.join(', ') : null;
}
/** `font-stretch` / `font-width` keywords as percentages of the normal width (CSS Fonts 4 §2.3). */
const FONT_STRETCH: Record<string, number> = { 'ultra-condensed': 50, 'extra-condensed': 62.5, condensed: 75, 'semi-condensed': 87.5, normal: 100,
  'semi-expanded': 112.5, expanded: 125, 'extra-expanded': 150, 'ultra-expanded': 200 };
/** A typed font-stretch value (`{type: keyword}` / `{type: percentage}`) or its text as a percentage; null when invalid
 *  (negative percentages are). */
export function fontStretch(v: Ast | string): number | null {
  if (typeof v === 'string') {
    const t = v.trim().toLowerCase(), m = /^(\d+\.?\d*|\.\d+)%$/.exec(t);
    return m ? round(+m[1]) : FONT_STRETCH[t] ?? null;
  }
  return v?.type === 'percentage' ? (v.value >= 0 ? round(v.value * 100) : null) : FONT_STRETCH[v?.value] ?? null;
}
/** `font-size-adjust` (CSS Fonts 5 §2.6): `none`, or the metric and its aspect value (`from-font`: the first available
 *  font's own), as `ex-height 0.5` / `cap-height from-font`; null when invalid. The runtimes scale each font so that its
 *  metric is that many times the font size (NNFonts.adjustedSize). */
function fontSizeAdjust(txt: string): string | null {
  // a calc() of numbers is its value (`ch-width calc(1128 / 2048)`)
  txt = txt.replace(/calc\([^;]*\)$/i, (c) => { const v = calcNumberOrPercent(c); return v && !v[1] ? String(v[0]) : c; });
  const w = txt.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (w.length === 1 && w[0] === 'none') return 'none';
  const metric = w.length === 2 ? w[0] : 'ex-height', value = w[w.length - 1];
  if (w.length < 1 || w.length > 2 || !['ex-height', 'cap-height', 'ch-width', 'ic-width', 'ic-height'].includes(metric)) return null;
  if (value === 'from-font') return `${metric} from-font`;
  return /^(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/.test(value) ? `${metric} ${round(+value)}` : null;
}
/** Text properties lightningcss 1.32 does not type, by CSS name: their table key. */
const TEXT_KEYWORDS: Record<string, string> = {
  'text-underline-position': 'textUnderlinePosition', 'text-autospace': 'textAutospace', 'font-variant-emoji': 'fontVariantEmoji',
  'math-depth': 'mathDepth', 'zoom': 'zoom',
};
/** The value of a TEXT_KEYWORDS property (lowercased, single spaces) as the runtimes take it, null when Chrome 157 does
 *  not parse it (the declaration is dropped):
 *  - text-underline-position (CSS Text Decoration 4 §3.2): `auto`, `from-font` or `under`; `left` / `right` place the
 *    line in vertical text only, which the runtimes do not lay out (`under left` is `under`, `left` alone `auto`)
 *  - text-autospace (CSS Text 4 §6.4): `normal` or `no-autospace` (Chrome 157 parses no other value)
 *  - font-variant-emoji (CSS Fonts 4 §6.13): `normal`, `text`, `emoji`, `unicode`
 *  - math-depth (MathML Core §3.2): an integer (a number), `auto-add` or `add(<integer>)` (keywords, resolved by the
 *    runtimes against the parent's)
 *  - zoom (CSS Viewport 1 §5, not inherited: the runtimes multiply it down the tree): a number or percentage ≥ 0
 *    (a number; 0 is 1, as Chrome 157 takes it), `normal` (1)
 *  (text-fit, CSS Text 5, is not taken: a second layout pass at scaled fonts) */
function textKeyword(name: string, k: string): string | number | null {
  switch (name) {
    case 'text-underline-position': {
      if (k === 'auto' || k === 'from-font' || k === 'under') return k;
      const w = k.split(' ');
      const side = w.filter((x) => x === 'left' || x === 'right'), rest = w.filter((x) => x !== 'left' && x !== 'right');
      if (side.length !== 1 || rest.length > 1 || (rest.length && rest[0] !== 'under' && rest[0] !== 'from-font')) return null;
      if (rest[0] === 'from-font' && w[0] !== 'from-font') return null; // `left from-font` does not parse (Chrome 157)
      return rest[0] ?? 'auto';
    }
    case 'text-autospace': return k === 'normal' || k === 'no-autospace' ? k : null;
    case 'font-variant-emoji': return ['normal', 'text', 'emoji', 'unicode'].includes(k) ? k : null;
    case 'zoom': {
      if (k === 'normal') return 1;
      const m = /^(\d+\.?\d*|\.\d+)(%?)$/.exec(k);
      if (!m) return null;
      const z = m[2] ? +m[1] / 100 : +m[1];
      return z === 0 ? 1 : round(z);
    }
    case 'math-depth': {
      if (/^[-+]?\d+$/.test(k)) return Number(k);
      if (k === 'auto-add') return k;
      const m = /^add\(\s*([-+]?\d+)\s*\)$/.exec(k);
      return m ? `add(${Number(m[1])})` : null;
    }
  }
  return null;
}
/** `font-variant-alternates` (CSS Fonts 4 §6.8) as the features it turns on: `normal`, or `<features>[;<family>=<features>]…`
 *  with the family-independent ones (`historical-forms`: hist) first and, per @font-feature-values family (lowercased),
 *  its named alternates (stylistic: salt, styleset: ssNN, character-variant: cvNN, swash: swsh + cswh, ornaments: ornm,
 *  annotation: nalt), each `"tag" value, …`. The runtimes take the segment of the family a font is drawn in
 *  (NNFontFeatures.of). null when invalid. */
function fontVariantAlternates(cx: Conversion, txt: string): string | null {
  const t = txt.trim();
  if (/^normal$/i.test(t)) return 'normal';
  const re = /\s*(?:(historical-forms)|([a-z-]+)\(([^)]*)\))\s*/giy, items: [string, string[]][] = [];
  let hist = false;
  while (re.lastIndex < t.length) {
    const m = re.exec(t);
    if (!m) return null;
    if (m[1]) { if (hist) return null; hist = true; continue; }
    const fn = m[2].toLowerCase(), args = m[3].split(',').map((a) => a.trim()).filter(Boolean);
    const many = fn === 'styleset' || fn === 'character-variant';
    if (!['stylistic', 'styleset', 'character-variant', 'swash', 'ornaments', 'annotation'].includes(fn) || !args.length || (!many && args.length > 1)
      || items.some(([f]) => f === fn)) return null;
    items.push([fn, args]);
  }
  const segs = [hist ? '"hist" 1' : ''];
  for (const [family, types] of Object.entries(cx.featureValues)) {
    const f: string[] = [];
    for (const [fn, args] of items) {
      for (const name of args) {
        const vals = types[fn]?.[name];
        if (!vals?.length) continue;
        if (fn === 'styleset') for (const v of vals) { if (v >= 1 && v <= 99) f.push(`"ss${String(v).padStart(2, '0')}" 1`); }
        else if (fn === 'character-variant') { if (vals[0] >= 1 && vals[0] <= 99) f.push(`"cv${String(vals[0]).padStart(2, '0')}" ${vals[1] ?? 1}`); }
        else if (fn === 'swash') f.push(`"swsh" ${vals[0]}`, `"cswh" ${vals[0]}`);
        else f.push(`"${fn === 'stylistic' ? 'salt' : fn === 'ornaments' ? 'ornm' : 'nalt'}" ${vals[0]}`);
      }
    }
    if (f.length) segs.push(`${family}=${f.join(', ')}`);
  }
  return segs.length === 1 && !hist ? 'normal' : segs.join(';');
}
/** `font-variation-settings` (CSS Fonts 4 §7.4): `normal` or `"tag" number` items (a later tag wins at the runtimes), as
 *  `"wght" 650, "slnt" -10`; nil when invalid (the declaration is dropped). */
export function variationSettings(txt: string): string | null {
  if (txt.trim().toLowerCase() === 'normal') return 'normal';
  const items = txt.split(',').map((item) => {
    const m = /^\s*(["'])([\x20-\x7e]{4})\1\s*(-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?)\s*$/i.exec(item);
    return m ? `"${m[2]}" ${round(Number(m[3]))}` : null;
  });
  return items.length && items.every(Boolean) ? items.join(', ') : null;
}
/** `font-synthesis` and its longhands (CSS Fonts 4 §5.3): which faces the runtimes may synthesize (a bold from a lighter
 *  face, an oblique from an upright one, small capitals from capitals), each inherited `auto` or `none`; the shorthand
 *  lists the ones allowed (`position` is accepted and has no native meaning). */
const FONT_SYNTHESIS = ['fontSynthesisWeight', 'fontSynthesisStyle', 'fontSynthesisSmallCaps'];
function fontSynthesis(name: string, txt: string): Record<string, string | null> {
  const words = txt.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (name !== 'font-synthesis') return { [camel(name)]: words.length === 1 && (words[0] === 'auto' || words[0] === 'none') ? words[0] : null };
  const kinds = ['weight', 'style', 'small-caps', 'position'];
  const ok = words.length > 0 && (words.join(' ') === 'none' || (words.every((w) => kinds.includes(w)) && new Set(words).size === words.length));
  if (!ok) return { fontSynthesisWeight: null };
  return Object.fromEntries(FONT_SYNTHESIS.map((k, i) => [k, words.includes(kinds[i]) ? 'auto' : 'none']));
}
/** `text-emphasis-style` as the mark the runtimes draw over each character (CSS Text Decoration 3 §3.1: the shapes of
 *  horizontal text, `filled` and `circle` the defaults; a string's first character), or `none`. The inline parsers
 *  (NNInlineStyle.emphasisMark) map the same way. */
const EMPHASIS_MARKS: Record<string, [string, string]> = { dot: ['\u2022', '\u25E6'], circle: ['\u25CF', '\u25CB'], 'double-circle': ['\u25C9', '\u25CE'],
  triangle: ['\u25B2', '\u25B3'], sesame: ['\uFE45', '\uFE46'] };
function emphasisMark(v: Ast): string {
  if (v.type === 'none') return 'none';
  if (v.type === 'string') return [...String(v.value)][0] ?? 'none'; // its first code point
  return EMPHASIS_MARKS[v.shape ?? 'circle'][v.fill === 'open' ? 1 : 0];
}
const BORDER_KEYWORDS: Record<string, number> = { thin: 1, medium: 3, thick: 5 };
const ABSOLUTE_FONT_SIZES: Record<string, number> = { 'xx-small': 9, 'x-small': 10, small: 13, medium: 16, large: 18, 'x-large': 24, 'xx-large': 32, 'xxx-large': 48 };
const seconds = (t: Ast) => (t.type === 'seconds' ? round(t.value) : round(t.value / 1000));
const timing = (f: Ast) => (f.type === 'cubic-bezier' ? [f.x1, f.y1, f.x2, f.y2].map(round)
  : f.type === 'steps' ? ['steps', f.count, f.position?.type ?? 'end'] : f.type);
const animationName = (n: Ast) => (n.type === 'none' ? 'none' : String(n.value));
/** `linear(<stops>)` (CSS Easing 2 §2.1), which lightningcss does not type: `["linear", y0, x0, y1, x1, …]` with every
 *  point's input given (x in 0…1: the first 0, the last at least the largest before it, inputs never decreasing, runs
 *  without one spaced evenly between their neighbours; a stop with two percentages is two points). null: invalid. */
export function linearEasing(args: string): unknown[] | null {
  const pts: { y: number; x: number | null }[] = [];
  for (const stop of args.split(',')) {
    const parts = stop.trim().split(/\s+/).filter(Boolean);
    if (!parts.length || parts.length > 3 || !/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(parts[0])) return null;
    const y = +parts[0];
    const xs = parts.slice(1).map((t) => (/^[-+]?(\d+\.?\d*|\.\d+)%$/.test(t) ? +t.slice(0, -1) / 100 : NaN));
    if (xs.some(Number.isNaN)) return null;
    if (!xs.length) pts.push({ y, x: null });
    for (const x of xs) pts.push({ y, x });
  }
  if (pts.length < 2) return null;
  if (pts[0].x === null) pts[0].x = 0;
  const last = pts[pts.length - 1];
  if (last.x === null) last.x = Math.max(1, ...pts.map((q) => q.x ?? -Infinity));
  let max = -Infinity;
  for (const q of pts) if (q.x !== null) { q.x = Math.max(q.x, max); max = q.x; }
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].x !== null) continue;
    let j = i;
    while (pts[j].x === null) j++;
    const a = pts[i - 1].x as number, b = pts[j].x as number;
    for (let k = i; k < j; k++) pts[k].x = a + ((b - a) * (k - i + 1)) / (j - i + 1);
    i = j;
  }
  return ['linear', ...pts.flatMap((q) => [round(q.y), round(q.x as number)])];
}
/** Timing functions with `linear(…)`: the declaration typed again with a stand-in cubic-bezier per easing (lightningcss
 *  cannot type it), then the stand-ins replaced (`linearEasing`). */
/** One value when every item is the same, else the list (transition timings). */
const oneOrList = (items: any[]) => (items.length && items.every((x) => JSON.stringify(x) === JSON.stringify(items[0])) ? items[0] : items);
/** A list of easings (keywords and arrays), not one easing written as an array: `[x1, y1, x2, y2]`, `["steps", n, pos]`
 *  and `["linear", y0, x0, …]` always hold numbers (`["linear", "ease"]` is the keyword linear, then ease). */
const isTimingList = (t: any) => Array.isArray(t) && t.length > 0 && t.every((x) => Array.isArray(x) || typeof x === 'string');
const SIZE_TARGETS = new Set(['width', 'height', 'min-width', 'min-height', 'max-width', 'max-height', 'inline-size', 'block-size']);
const LINEAR_TARGETS = new Set(['transition', 'transition-timing-function', 'animation', 'animation-timing-function']);
function withLinearEasings(cx: Conversion, target: string, txt: string, scheme: Scheme, at: string): Props | null {
  const easings: unknown[][] = [];
  let bad = false;
  const text = txt.replace(/\blinear\(([^()]*)\)/gi, (_, args: string) => {
    const e = linearEasing(args);
    if (!e) bad = true;
    easings.push(e ?? []);
    return `cubic-bezier(0.1234, ${easings.length}, 0.5678, 0.9876)`;
  });
  if (bad || !easings.length) return null;
  const decl = cx.parse(`.x{${target}:${text}}`, at).rules?.[0]?.value?.declarations?.declarations?.[0];
  if (!decl || decl.property === 'unparsed') return null;
  const stand = (v: unknown): unknown => {
    if (Array.isArray(v) && v.length === 4 && v[0] === 0.1234 && v[2] === 0.5678 && v[3] === 0.9876 && easings[(v[1] as number) - 1]) return easings[(v[1] as number) - 1];
    return Array.isArray(v) && v.some(Array.isArray) ? v.map(stand) : v;
  };
  const out = toNative(cx, decl, scheme, at);
  for (const k of ['transitionTimingFunction', 'animationTimingFunction']) if (k in out) out[k] = stand(out[k]);
  return out;
}
/** `transition-behavior` (CSS Transitions 2 §2.5): one keyword per comma-separated item, null when one is neither. */
const BEHAVIORS = new Set(['normal', 'allow-discrete']);
export function transitionBehaviors(txt: string): string[] | null {
  const items = txt.split(',').map((x) => x.trim().toLowerCase());
  return items.every((x) => BEHAVIORS.has(x)) ? items : null;
}
/** The `transition` shorthand with `allow-discrete` / `normal` items, which lightningcss 1.32 does not type: the
 *  shorthand without them typed as before (its `linear()` easings too), plus `transitionBehavior` (one keyword when
 *  every item has the same, else a list matched to transition-property by index). */
function withBehaviors(cx: Conversion, txt: string, scheme: Scheme, at: string): Props | null {
  const items = splitTop(txt);
  const behaviors: string[] = [];
  const stripped = items.map((item) => {
    let b = 'normal';
    const rest = item.replace(/(^|\s)(allow-discrete|normal)(?=\s|$)/gi, (_, lead: string, k: string) => { b = k.toLowerCase(); return lead; });
    behaviors.push(b);
    return rest.trim();
  });
  const decl = cx.parse(`.x{transition:${stripped.join(',')}}`, at).rules?.[0]?.value?.declarations?.declarations?.[0];
  if (!decl) return null;
  const out = toNative(cx, decl, scheme, at);
  const names = out.transitionProperty;
  if (!Array.isArray(names)) return null;
  // one timing for all: the property list lost its repeats (the last item naming a property gives its behavior)
  const of = names.length === behaviors.length ? behaviors
    : names.map((n: string) => behaviors[stripped.findLastIndex((it) => it.split(/\s+/).some((w) => transitionName(w) === n))] ?? 'normal');
  out.transitionBehavior = oneOrList(of);
  return out;
}
/** A value split at its top-level commas. */
function splitTop(txt: string): string[] {
  const out: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i < txt.length; i++) {
    const c = txt[i];
    if (c === '(') depth++; else if (c === ')') depth--;
    else if (c === ',' && depth === 0) { out.push(txt.slice(from, i)); from = i + 1; }
  }
  out.push(txt.slice(from));
  return out;
}
/** A transition-property name as the runtimes match it: a property's camelCase key, a custom property as written. */
const transitionName = (name: string) => (name.startsWith('--') ? name : camel(name));
const iterations = (c: Ast) => (c.type === 'infinite' ? 'infinite' : round(c.value));
/** grid line (Grid §8.3): a line number, {span: n}, "auto", or a named line the runtime resolves against the container's
 *  names (NNGridNames): {name} (an area's edge, else the first line so named), {name, index}, {span, name} */
const gridLine = (l: Ast): unknown => {
  if (l.type === 'area') return { name: l.name };
  if (l.type === 'span') return l.name ? { span: l.index ?? 1, name: l.name } : { span: l.index ?? 1 };
  if (l.type === 'line') return l.name ? { name: l.name, index: l.index } : l.index;
  return 'auto';
};
/** grid-template-areas (Grid §7.3): its rows as strings, `.` an empty cell; [] for none */
const gridAreas = (v: Ast): string[] => {
  if (v?.type !== 'areas' || !v.columns) return [];
  const rows: string[] = [];
  for (let i = 0; i < v.areas.length; i += v.columns) rows.push(v.areas.slice(i, i + v.columns).map((a: string | null) => a ?? '.').join(' '));
  return rows;
};
/** origin keyword or length -> length ("50%" for center) */
const originAxis = (cx: Conversion, x: Ast): unknown => {
  if (x.type === 'center') return '50%';
  if (x.type === 'side') {
    if (x.offset) cx.warn('transform', 'transform-origin side offsets ignored');
    return x.side === 'left' || x.side === 'top' ? '0%' : '100%';
  }
  return len(cx, x.value);
};
/** A transform-origin lightningcss leaves untyped (three values, Transforms 2 §6.1): `x y [z]` -> lengths, null otherwise. */
function originText(cx: Conversion, txt: string): unknown[] | null {
  const words = txt.trim().split(/\s+/);
  if (words.length < 2 || words.length > 3) return null;
  // a length after a lone vertical keyword (`top 100%`) or before a horizontal one (`10px left`) is invalid (Transforms 1 §6)
  const [k0, k1] = [words[0].toLowerCase(), words[1].toLowerCase()];
  if ((['top', 'bottom'].includes(k0) && !(k1 in ORIGIN_KEYWORDS)) || (['left', 'right'].includes(k1) && !(k0 in ORIGIN_KEYWORDS))) return null;
  const out: unknown[] = [];
  for (const [i, w] of words.entries()) {
    const k = w.toLowerCase();
    if (i < 2 && k in ORIGIN_KEYWORDS) { out.push(ORIGIN_KEYWORDS[k]); continue; }
    const m = /^(-?(?:\d+\.?\d*|\.\d+))([a-z%]*)$/i.exec(w);
    if (!m || (m[2] === '%' && i === 2)) return null;
    out.push(m[2] === '%' ? `${round(+m[1])}%` : dim(cx, { unit: m[2].toLowerCase() || 'px', value: +m[1] }));
  }
  // a vertical keyword first (`top left 10px`): the axes swap
  if (['top', 'bottom'].includes(words[0].toLowerCase()) || ['left', 'right'].includes(words[1].toLowerCase())) [out[0], out[1]] = [out[1], out[0]];
  if (out.length === 3 && (out[2] === 0 || out[2] == null)) out.pop();
  return out.some((x) => x == null) ? null : out;
}
const ORIGIN_KEYWORDS: Record<string, string> = { left: '0%', center: '50%', right: '100%', top: '0%', bottom: '100%' };
/** Compositing and Blending 1 §5: the separable and non-separable blend modes (and plus-lighter, Compositing 2). */
const BLEND_MODES = new Set(['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light',
  'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity', 'plus-lighter']);
const TABLE_DISPLAYS = new Set(['table-row-group', 'table-header-group', 'table-footer-group', 'table-row', 'table-cell', 'table-caption', 'table-column', 'table-column-group']);
/** `touch-action` (Pointer Events 3 §11.1): `auto | none | [[pan-x | pan-left | pan-right] || [pan-y | pan-up | pan-down] ||
 *  pinch-zoom] | manipulation`, lower-case and single-spaced; null when invalid. */
export function touchAction(txt: string): string | null {
  const w = txt.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (w.length === 1 && (w[0] === 'auto' || w[0] === 'none' || w[0] === 'manipulation')) return w[0];
  const group = (k: string) => (/^pan-(x|left|right)$/.test(k) ? 'x' : /^pan-(y|up|down)$/.test(k) ? 'y' : k === 'pinch-zoom' ? 'z' : '');
  const seen = new Set(w.map(group));
  return w.length && w.length <= 3 && seen.size === w.length && !seen.has('') ? w.join(' ') : null;
}
const textDecorationLine = (v: Ast) => (Array.isArray(v) ? (v.length ? v.join(' ') : 'none') : v?.type ?? v);
/** global keywords: which native keys an `inherit`/`initial` on a shorthand fans out to (a property without an entry: its
 *  camel-case key, which must be a runtime key, RUNTIME_KEYS; the shorthands below have none: their longhands as the
 *  shorthand types them) */
const KEYWORD_TARGETS: Record<string, string[]> = { font: ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'fontStretch', 'fontSizeAdjust'],
  'text-emphasis': ['textEmphasisStyle', 'textEmphasisColor'], 'border-color': ['borderColor'],
  'line-clamp': ['numberOfLines'], '-webkit-line-clamp': ['numberOfLines'],
  'list-style': ['listStyleType', 'listStylePosition', 'listStyleImage'], 'flex-flow': ['flexDirection', 'flexWrap'],
  'place-items': ['alignItems', 'justifyItems'], 'place-content': ['alignContent', 'justifyContent'], 'place-self': ['alignSelf', 'justifySelf'],
  'border-spacing': ['borderSpacingX', 'borderSpacingY'], container: ['containerName', 'containerType'],
  'overscroll-behavior': ['overscrollBehaviorX', 'overscrollBehaviorY'], 'overscroll-behavior-inline': ['overscrollBehaviorX'], 'overscroll-behavior-block': ['overscrollBehaviorY'],
  'contain-intrinsic-size': ['containIntrinsicHeight', 'containIntrinsicWidth'], 'word-wrap': ['overflowWrap'], 'text-wrap': ['textWrapMode', 'textWrapStyle'],
  'text-indent': ['textIndent', 'textIndentLines'],
  'animation-range': ['animationRangeStart', 'animationRangeEnd'], 'scroll-timeline': ['scrollTimelineName', 'scrollTimelineAxis'],
  'view-timeline': ['viewTimelineName', 'viewTimelineAxis', 'viewTimelineInset'],
  'grid-area': ['gridRowStart', 'gridColumnStart', 'gridRowEnd', 'gridColumnEnd'],
  'grid-template': ['gridTemplateRows', 'gridTemplateColumns', 'gridTemplateAreas'],
  grid: ['gridTemplateRows', 'gridTemplateColumns', 'gridTemplateAreas', 'gridAutoRows', 'gridAutoColumns', 'gridAutoFlow'],
  'grid-gap': ['rowGap', 'columnGap'], 'grid-row-gap': ['rowGap'], 'grid-column-gap': ['columnGap'],
  'border-image': ['borderImageSource', 'borderImageSlice', 'borderImageWidth', 'borderImageOutset', 'borderImageRepeat'] };
const WIDE_KEYWORDS = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer']);
/** A CSS-wide keyword alone (Cascade 4 §7.3) on every native key the property sets: unset as inherit or initial. */
function wideKeyword(o: Props, target: string, only: string): Props {
  for (const k of KEYWORD_TARGETS[target] ?? [camel(target)]) // a key the runtimes do not read: nothing
    if (RUNTIME_KEYS.has(k)) o[k] = only === 'unset' ? (INHERITED.includes(k) ? 'inherit' : 'initial') : only;
  return o;
}

// iOS font family resolution (build time). Bundled = @font-face families with url() sources.
const IOS_FAMILIES = new Set(['Arial', 'Helvetica', 'Helvetica Neue', 'Times New Roman', 'Georgia', 'Courier', 'Courier New', 'Menlo', 'Verdana', 'Trebuchet MS', 'Avenir', 'Avenir Next', 'Futura', 'Gill Sans', 'Optima', 'Palatino', 'Baskerville', 'Didot', 'American Typewriter', 'Arial Rounded MT Bold', 'Chalkboard SE', 'Hoefler Text', 'Marker Felt', 'Noteworthy', 'Snell Roundhand', 'Zapfino', 'Damascus', 'Kailasa', 'Thonburi', 'PingFang SC', 'PingFang TC', 'Hiragino Sans', 'Apple SD Gothic Neo',
  // CJK faces iOS ships (wpt-text-7: a named Hiragino Kaku Gothic ProN fell to the system font's cascade)
  'Hiragino Kaku Gothic ProN', 'Hiragino Mincho ProN', 'PingFang HK']);
const GENERIC_FAMILIES: Record<string, string> = {
  'system-ui': 'system', '-apple-system': 'system', BlinkMacSystemFont: 'system', 'ui-sans-serif': 'system',
  // the generic `sans-serif` is not the system font in Mobile Safari: Helvetica (Chrome on Android: Roboto, the system's)
  'sans-serif': 'sans-serif',
  // the generic `monospace` is the browsers' default fixed font (Courier in Safari, Chrome on macOS; Android's monospace),
  // 13 px at `medium` (NNStyleResolver mediumFactor); ui-monospace is the system's (SF Mono)
  'ui-monospace': 'system-mono', 'SFMono-Regular': 'system-mono', monospace: 'monospace', 'SF Mono': 'system-mono',
  // the generic `serif` stays a keyword of its own (drawn in Times New Roman): under a CJK content language it is the
  // language's serif face on iOS (Chrome: Hiragino Mincho ProN, Songti SC/TC, AppleMyungjo; NNFonts.scriptFamily), a
  // named Times' fallback is the language's standard face (NNFonts.segments)
  'ui-serif': 'system-serif', serif: 'serif', 'ui-rounded': 'system-rounded', cursive: 'Snell Roundhand', fantasy: 'Papyrus',
  // the browsers' default font (WebKit's `-webkit-standard`; the initial family, the UA's on <html>): Times New Roman,
  // under a CJK content language the language's standard face on iOS (NNFonts.scriptFamily, Chrome's per-script fonts)
  '-webkit-standard': 'standard',
};

// Apple's own generics, which Chrome on Android does not have (it skips them as unknown names, then falls back to Roboto):
// they do not end the list, so the families after them reach the Android runtime (`ui-monospace, Menlo, "Courier New",
// monospace`); on iOS the first covers every character. After one, names iOS lacks are kept too (iOS never reads them):
// Android's font map may have them, as Chrome on Android does (fonts.xml's `monaco` is monospace: Tailwind's mono stack
// `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, …, "Courier New", monospace` is Droid Sans Mono, not Courier
// New's Cutive Mono); NNFonts.onDevice (Kotlin) skips those the device lacks
const APPLE_ONLY = new Set(['ui-serif', 'ui-monospace', 'ui-rounded', 'SFMono-Regular', 'SF Mono']);

/** A font-family stack -> the native families in order (CSS Fonts 4 §5: the runtimes take each character from the first
 *  that covers it, the line box from the first available font): bundled @font-face families and fonts shipped with iOS,
 *  up to the first generic family (it covers every character), comma-joined; a trailing `system` is implied (both
 *  runtimes fall back to the system font), so `Geist, ui-sans-serif, system-ui` stays `Geist`. Names neither bundled nor
 *  installed are skipped (kept after an Apple-only generic: APPLE_ONLY); none left keeps the names (the runtimes' fallback font). The runtimes' inline-style twin is NNInlineStyle.fontFamily. */
/** Safari's computed weight of a text style (Mobile Safari, iOS 27: headlines 590, the private title4 860). */
const textStyleWeight = (style: string) => /-system-(short-)?headline$/.test(style) ? 590 : style === '-apple-system-title4' ? 860 : 400;

/** The longhands `font: -apple-system-<style>` sets on iOS (WebKit: the style's system font, its weight, its size at
 *  the user's text size, which the runtime resolves from the keyword: NNStyleEnv.textStyleSize; line-height normal). */
export function textStyleProps(cx: Conversion, style: string): Record<string, unknown> {
  return { fontFamily: resolveFontFamily(cx, ['-apple-system']), fontSize: style, fontWeight: textStyleWeight(style),
    fontStyle: 'normal', lineHeight: 'normal', fontVariantCaps: 'normal' };
}

function resolveFontFamily(cx: Conversion, list: string[]): string {
  // the CSS-wide keywords, which lightningcss reads as a family name (preflight's `button { font-family: inherit }`)
  if (list.length === 1 && ['inherit', 'unset'].includes(String(list[0]))) return 'inherit';
  if (list.length === 1 && String(list[0]) === 'initial') return 'initial'; // the runtimes' initial family (Chrome's default)
  const bundled = new Set(cx.fontFaces.filter((f) => f.files.length).map((f) => f.family));
  // family names match ASCII case-insensitively (CSS Fonts 4 §5.1: `font\62` is @font-face `fontB`): the declared name
  const named = new Map<string, string>([...IOS_FAMILIES, ...bundled].map((n) => [n.toLowerCase(), n]));
  const out: string[] = [];
  for (const raw of list) {
    const f = GENERIC_FAMILIES[String(raw)] && !bundled.has(String(raw)) ? String(raw) : named.get(String(raw).toLowerCase()) ?? String(raw);
    const native = bundled.has(f) || IOS_FAMILIES.has(f) ? f : GENERIC_FAMILIES[f] ?? (out.some((n) => n.startsWith('system-')) && !f.includes(',') ? f : undefined);
    if (native && !out.includes(native)) out.push(native);
    if (GENERIC_FAMILIES[f] && !bundled.has(f) && !APPLE_ONLY.has(f)) break;
  }
  // nothing available: the names as given, which no runtime has: each falls back as its browser does (CSS Fonts 4 §5,
  // the UA's fallback font): Mobile Safari's default font (Times New Roman), Chrome on Android's system font (Roboto)
  if (!out.length) {
    cx.warn('font', `no iOS match for font-family ${list.join(', ')} - using the browsers' fallback font`);
    return list.map(String).filter((n) => !n.includes(',')).join(',') || 'standard';
  }
  // a trailing sans-serif after named families: the system font's cascade as before (the runtimes' implied fallback)
  if (out.length > 1 && ['system', 'sans-serif'].includes(out[out.length - 1])) out.pop();
  // Blink and WebKit size `medium` by the default fixed font (13 px) only for the bare generic: a longer list that
  // resolves to it (normalize.css's `monospace, monospace`, `monospace, serif`, `Consolas, monospace`) keeps 16 px,
  // so it stays a list (the runtimes' factor tests the keyword `monospace`)
  if (out.length === 1 && out[0] === 'monospace' && list.length > 1) return 'monospace,monospace';
  return out.join(',');
}

export function propName(d: Ast): string {
  if (d.property === 'unparsed') { const p = d.value.propertyId; return (p.vendor_prefix?.length ? `-${p.vendor_prefix[0]}-` : '') + p.property; }
  if (d.property === 'custom') return d.value.name;
  return (d.vendorPrefix?.length ? `-${d.vendorPrefix[0]}-` : '') + d.property;
}

/** `will-change` values that make a stacking context (Will Change §2.1: the properties whose non-initial values do). */
const STACKING_WILL_CHANGE = new Set(['opacity', 'transform', 'translate', 'rotate', 'scale', 'filter', 'backdrop-filter', 'perspective',
  'clip-path', 'mask', 'mask-image', 'mask-border', 'mix-blend-mode', 'isolation', 'contain']);

/** A declaration that makes its box a stacking context (CSS 2.1 §9.9.1, Compositing 1 §3.1, Masking 1 §5, Will Change §2.1)
 *  while the runtimes do not draw it: `will-change: transform` (silently ignored), `mix-blend-mode`, a `clip-path` or
 *  `mask` shape, `mask-image` (warned). The box is one all the same, so its negative z-index children paint above its
 *  background (C12): kept as `isolation: isolate`. `clip-path`/`mask` url()s are kept as such and read by the runtimes. */
function stackingMarker(name: string, p: string, v: Ast): boolean {
  if (name === 'will-change') return (v?.value ?? []).some((t: Ast) => t.type === 'token' && t.value?.type === 'ident' && STACKING_WILL_CHANGE.has(String(t.value.value).toLowerCase()));
  if (p === 'mix-blend-mode') return v !== 'normal';
  if (p === 'clip-path') return v?.type !== 'none' && v?.type !== 'url';
  if (p === 'mask-image') return (Array.isArray(v) ? v : [v]).some((l: Ast) => l?.type !== 'none');
  if (p === 'mask') {
    const layers = (Array.isArray(v) ? v : [v]) as Ast[];
    return !(layers.length === 1 && (layers[0]?.image?.type === 'url' || layers[0]?.image?.type === 'none'));
  }
  return false;
}

/** `will-change` (Will Change 1 §2: `auto | <animateable-feature>#`) as the runtimes read it: `auto`, or the features
 *  lower-cased and space-separated; null when invalid (an item that is not one identifier, a reserved word in a list). */
/** The legacy `clip` (CSS Masking 1 §8): `auto`, or `rect(<top>, <right>, <bottom>, <left>)` with lengths or `auto`
 *  (commas, or spaces throughout: not mixed) as `rect(t r b l)`, the clip-path rect() the runtimes draw (NNClipShape:
 *  each from the border box's top or left edge, `auto` its own edge); null when invalid. The runtimes' NNInlineStyle.legacyClip. */
export function legacyClip(text: string): string | null {
  const t = text.trim().toLowerCase();
  if (t === 'auto') return 'auto';
  const m = /^rect\((.*)\)$/.exec(t);
  if (!m) return null;
  const inner = m[1].trim();
  const parts = inner.includes(',') ? inner.split(',').map((p) => p.trim()) : inner.split(/\s+/);
  if (parts.length !== 4 || parts.some((p) => !/^(auto|0|-?(\d+\.?\d*|\.\d+)(px|em|rem|ex|ch|vw|vh|vmin|vmax|cm|mm|q|in|pt|pc))$/.test(p))) return null;
  return `rect(${parts.join(' ')})`;
}

export function willChangeKeywords(tokens: Ast[]): string | null {
  const items: string[][] = [[]];
  for (const t of tokens) {
    const k = t?.type === 'token' ? t.value?.type : t?.type;
    if (k === 'white-space') continue;
    if (k === 'comma') items.push([]);
    else if (k === 'ident') items[items.length - 1].push(String(t.value.value).toLowerCase());
    else return null;
  }
  if (items.some((i) => i.length !== 1)) return null;
  const words = items.map((i) => i[0]);
  if (words.length === 1 && words[0] === 'auto') return 'auto';
  if (words.some((w) => ['auto', 'none', 'all', 'will-change', 'initial', 'inherit', 'unset', 'revert', 'revert-layer', 'default'].includes(w))) return null;
  return words.join(' ');
}

/** `contain` (CSS Containment 2 §2) as the runtimes read it (NNContainment): `none`, or the containment types in the
 *  order size, inline-size, layout, style, paint, `strict` and `content` expanded; null for an invalid value. */
export function containKeywords(text: string): string | null {
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 1 && words[0] === 'none') return 'none';
  if (words.length === 1 && words[0] === 'strict') return 'size layout style paint';
  if (words.length === 1 && words[0] === 'content') return 'layout style paint';
  const order = ['size', 'inline-size', 'layout', 'style', 'paint'];
  if (!words.length || words.some((w, i) => !order.includes(w) || words.indexOf(w) !== i) || (words.includes('size') && words.includes('inline-size'))) return null;
  return order.filter((w) => words.includes(w)).join(' ');
}

/** `corner-shape` and its longhands (CSS Borders 4 §5.3) → the corners they set (top-left, top-right, bottom-right,
 *  bottom-left order for the shorthand; the logical corners as logical keys the runtimes map by direction). */
const CORNER_SHAPES: Record<string, string[]> = {
  'corner-shape': ['cornerTopLeftShape', 'cornerTopRightShape', 'cornerBottomRightShape', 'cornerBottomLeftShape'],
  'corner-top-left-shape': ['cornerTopLeftShape'], 'corner-top-right-shape': ['cornerTopRightShape'],
  'corner-bottom-right-shape': ['cornerBottomRightShape'], 'corner-bottom-left-shape': ['cornerBottomLeftShape'],
  'corner-start-start-shape': ['cornerStartStartShape'], 'corner-start-end-shape': ['cornerStartEndShape'],
  'corner-end-start-shape': ['cornerEndStartShape'], 'corner-end-end-shape': ['cornerEndEndShape'],
};
const CORNER_KEYWORDS: Record<string, number> = { round: 1, squircle: 2, bevel: 0, scoop: -1, square: 1e9, notch: -1e9 };

/** A `corner-shape` value as superellipse parameters, one per corner (`count` 4: 1–4 values like border-radius; ±infinity
 *  as ±1e9, which the runtimes read as the square and the notch); null when invalid. */
export function cornerShapeValues(text: string, count: number): number[] | null {
  const words = text.trim().toLowerCase().match(/superellipse\(\s*[^)]*\)|[^\s]+/g) ?? [];
  if (/^(initial|unset|revert|revert-layer)$/.test(words.join(' '))) return Array(count).fill(1);
  const k = words.map((w) => {
    if (w in CORNER_KEYWORDS) return CORNER_KEYWORDS[w];
    const m = /^superellipse\(\s*(-?infinity|[-+]?\d*\.?\d+(?:e[-+]?\d+)?)\s*\)$/.exec(w);
    if (!m) return null;
    return m[1] === 'infinity' ? 1e9 : m[1] === '-infinity' ? -1e9 : Math.max(-1e9, Math.min(1e9, Number(m[1])));
  });
  if (!k.length || k.length > count || k.includes(null)) return null;
  const v = k as number[];
  return count === 1 ? v : [v[0], v[1] ?? v[0], v[2] ?? v[0], v[3] ?? v[1] ?? v[0]];
}

/** `overflow-clip-margin` as the runtimes read it: `<box> <px>px` (the box `padding-box` when omitted); null when
 *  invalid (an unknown box, a unit the converter cannot resolve). A negative length shrinks the clip (Chrome 157 and WPT
 *  overflow-clip-margin-016/017 take it, though Overflow 4's grammar says `<length [0,∞]>`). */
export function clipMarginKeywords(text: string): string | null {
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const boxes = ['content-box', 'padding-box', 'border-box'];
  let box: string | null = null, px: number | null = null, rel: string | null = null;
  for (const w of words) {
    if (boxes.includes(w) && box == null) box = w;
    else if (/^-?\d*\.?\d+(px|rem)?$/.test(w) && px == null && rel == null && (/[a-z]$/.test(w) || parseFloat(w) === 0)) px = parseFloat(w) * (w.endsWith('rem') ? 16 : 1);
    // a font-relative or viewport length: computed by the runtimes from the element (NNStyleResolver)
    else if (/^-?\d*\.?\d+(em|ex|ch|cap|ic|lh|vw|vh|vmin|vmax)$/.test(w) && px == null && rel == null) rel = w;
    else return null;
  }
  if (box == null && px == null && rel == null) return null;
  return `${box ?? 'padding-box'} ${rel ?? `${px ?? 0}px`}`;
}

/** A negative length or percentage as `len` gives it (`-50` px, `'-2em'`, `'-10%'`; not a calc(): clampFlexMath). */
const negativeLength = (r: unknown) => typeof r === 'number' ? r < 0 : typeof r === 'string' && /^-\d|^-\.\d/.test(r);

export function toNative(cx: Conversion, d: Ast, scheme: Scheme, at: string): Props {
  const o: Props = {};
  const p: string = d.property;
  const v = d.value;
  const C = (c: Ast) => nativeColor(cx, c, scheme);
  const L = (x: Ast) => len(cx, x);
  const borderWidth = (x: Ast) => (x.type === 'length' ? L(x.value) : BORDER_KEYWORDS[x.type]);
  // `text-decoration-thickness` (its longhand and the shorthand's part): `auto` (absent: the initial), `from-font` or a length
  const decorationThickness = (t: Ast | undefined) => (!t || t.type === 'auto' || t.type === 'from-font' ? (t?.type ?? 'auto') : L(t.value));
  // a corner's horizontal and vertical radius (CSS Backgrounds 3 §5.1): one length when equal, else `{x, y}` (elliptical)
  const radius = (c: Ast) => {
    const x = L(c[0]), y = L(c[1]);
    return JSON.stringify(x) === JSON.stringify(y) ? x : { x, y };
  };
  const name = propName(d);
  cx.curProp = name;
  if (stackingMarker(name, p, v)) o.isolation = 'isolate';
  // Will Change 1 §2: the properties named, lower-case and space-separated (`auto`, the initial, names none); the
  // runtimes read a Backdrop Root from it (Filter Effects 2 §3: will-change of a property that would make one)
  if (name === 'will-change') {
    // a CSS-wide keyword alone (Cascade 4 §7.3) is the keyword, as on every runtime key (the inline parsers do the same)
    const ws = (v?.value ?? []).filter((t: Ast) => t?.type !== 'token' || t.value?.type !== 'white-space');
    const word = ws.length === 1 && ws[0]?.type === 'token' && ws[0].value?.type === 'ident' ? String(ws[0].value.value).toLowerCase() : '';
    if (WIDE_KEYWORDS.has(word)) return wideKeyword(o, name, word);
    const k = willChangeKeywords(v?.value ?? []); if (k) o.willChange = k; else delete o.isolation; return o;
  }
  if (IGNORE_PROPS.has(name) || IGNORE_PROPS.has(p)) { cx.ignored(name); return o; }

  // `all` (CSS Cascade §3.2): every property but direction and unicode-bidi (and custom properties) takes the keyword
  if (p === 'all') {
    const k = String(v);
    for (const key of NATIVE_PROP_KEYS) if (key !== 'direction' && key !== 'unicodeBidi') o[key] = k === 'unset' ? (INHERITED.includes(key) ? 'inherit' : 'initial') : k;
    return o;
  }
  if (p === 'unparsed') { // global keywords (inherit/initial/unset) or something lightningcss could not type
    const toks = v.value;
    const only = toks.length === 1 && toks[0].type === 'token' && toks[0].value.type === 'ident' ? toks[0].value.value : null;
    const target: string = v.propertyId.property;
    // revert / revert-layer: the cascade order they roll back below is filled in per rule (index.ts revertTo)
    if (WIDE_KEYWORDS.has(only)) return wideKeyword(o, target, only);
    // `grid-cols-subgrid`: the runtime lays the grid's items out on the parent grid's columns (NNGridLayout)
    if (only === 'subgrid' && (target === 'grid-template-columns' || target === 'grid-template-rows')) { o[camel(target)] = 'subgrid'; return o; }
    const txt = resolveList(cx, toks, null, new Map());
    // CSS Anchor Positioning: anchor-center, `container-type: anchored`, and insets / sizes / margins holding anchor() or
    // anchor-size(), as text the runtimes' anchor pass evaluates (anchor.ts)
    if (txt !== INVALID) {
      const k = anchorKeyword(target, txt);
      if (k) return Object.assign(o, k);
      if (ANCHOR_FN.test(txt)) { const a = anchorValue(cx, target, txt); if (a) return Object.assign(o, a); }
    }
    // Safari's Dynamic Type opt-in (`font: -apple-system-body`, `-apple-system-headline`…, WebKit's system font
    // keywords): an iOS text style's font at the user's text size. Chrome drops it as invalid, so it becomes an `ios`
    // entry of its own (index.ts textStyleVariants); Android keeps the rule's earlier font declarations
    if (target === 'font' && txt !== INVALID && /^-apple-system-[a-z0-9-]+$/i.test(txt.trim())) { o.$textStyle = txt.trim().toLowerCase(); return o; }
    // `display: [inline | block] math` (CSS Display 3 §2.2, MathML Core): `math` computes to `flow` on elements that are
    // not MathML ones, which are all the runtimes draw (WPT display-math-on-pseudo-elements-002)
    if (target === 'display' && txt !== INVALID && /^(?:(inline|block)\s+)?math$|^math\s+(inline|block)$/i.test(txt.trim())) {
      o.display = /block/i.test(txt) ? 'block' : 'inline'; return o;
    }
    // `font-size: math` (MathML Core §3.3): the parent's size scaled by the math-depth step (NNStyleResolver)
    if (target === 'font-size' && txt !== INVALID && /^\s*math\s*$/i.test(txt)) { o.fontSize = 'math'; return o; }
    // an <integer> calc() (Tailwind 4's `-z-10` is `z-index: calc(10 * -1)`), rounded to the nearest integer (CSS Values 4 §10.9)
    // (`order` too: Tailwind 4's `-order-1` is `calc(1 * -1)`, `order-first`/`order-last` are `calc(∓infinity)`)
    // (a bare non-integer number is no <integer>: `order: 1.5` is invalid, lightningcss leaves it untyped; only a calc() rounds)
    const n = (target === 'z-index' || target === 'order') && txt !== INVALID && !/^\s*[-+]?(\d*\.\d+|\d+\.?\d*)e?[-+]?\d*\s*$/i.test(txt) ? fold(txt, 'number') : null;
    // `calc(infinity)` (Tailwind's `z-[calc(infinity)]`) clamps to the largest integer, as browsers do (not JSON's null)
    if (typeof n === 'number') { o[camel(target)] = Math.max(-2147483648, Math.min(2147483647, Math.round(n))); return o; }
    // a grid line as an <integer> calc() (Tailwind 4's `-col-start-1` is `grid-column-start: calc(1 * -1)`): typed again as
    // the integer (0 is not a line: invalid, as in Chrome)
    const line = GRID_LINES.has(target) && txt !== INVALID ? fold(txt, 'number') : null;
    if (typeof line === 'number' && Number.isFinite(line) && Math.round(line) !== 0) {
      const d2 = declaration(target, String(Math.round(line)));
      if (d2) return Object.assign(o, toNative(cx, d2, scheme, at));
    }
    // `grid-auto-flow: dense` alone (= `row dense`, Grid 1 §7.7; lightningcss 1.32 types it only with a direction): as written,
    // as the runtimes' inline parser keeps it (NNGridCpp packs dense rows for it)
    if (target === 'grid-auto-flow' && /^\s*dense\s*$/i.test(String(txt))) { o.gridAutoFlow = 'dense'; return o; }
    if (target === 'transition' && txt !== INVALID && /(^|[\s,])(allow-discrete|normal)(?=[\s,]|$)/i.test(txt)) {
      const typed = withBehaviors(cx, txt, scheme, at);
      if (typed) return Object.assign(o, typed);
    }
    if (LINEAR_TARGETS.has(target) && txt !== INVALID && /\blinear\(/i.test(txt)) {
      const typed = withLinearEasings(cx, target, txt, scheme, at);
      if (typed) return Object.assign(o, typed);
    }
    // `background-clip: border-area` (Backgrounds 4 §2.1, newer than lightningcss 1.32): the layers' list as typed values
    if (target === 'background-clip' && txt !== INVALID) {
      const clips = txt.split(',').map((c) => c.trim().toLowerCase());
      if (clips.every((c) => ['border-box', 'padding-box', 'content-box', 'text', 'border-area'].includes(c))) { o.backgroundClip = clips; return o; }
    }
    // basic shapes lightningcss 1.32 does not type (Masking 1 / Shapes 1): the runtimes parse them (NNClipShape)
    if (target === 'clip-path' && txt !== INVALID && /^\s*(rect|xywh|path|shape)\(/i.test(txt)) { o.isolation = 'isolate'; o.clipPath = txt.trim(); return o; } // a stacking context (stackingMarker)
    // `color(display-p3-linear r g b)` (CSS Color 4 §10.4, newer than this lightningcss): the same color as display-p3
    // (the sRGB transfer function on each channel), typed again
    if (/(^|-)color$/.test(target) && txt !== INVALID && /color\(\s*display-p3-linear\s/i.test(txt)) {
      const encode = (v: number) => (Math.abs(v) > 0.0031308 ? Math.sign(v) * (1.055 * Math.abs(v) ** (1 / 2.4) - 0.055) : 12.92 * v);
      const p3 = txt.replace(/color\(\s*display-p3-linear\s+([^)/]*)(\/[^)]*)?\)/gi, (_m, ch: string, alpha?: string) =>
        `color(display-p3 ${ch.trim().split(/\s+/).map((c) => (c === 'none' ? c : String(encode(c.endsWith('%') ? parseFloat(c) / 100 : Number(c))))).join(' ')}${alpha ? ' ' + alpha.trim() : ''})`);
      const d2 = declaration(target, p3);
      if (d2) return Object.assign(o, toNative(cx, d2, scheme, at));
    }
    // a color computed from currentcolor (`::placeholder`'s color-mix, `fill-current/50`): finished by the runtime per
    // element (an SVG paint as a color; both sides of `border-inline-color` / `border-block-color` on their physical
    // keys, as a typed one with equal sides: inlinePair, so the template replaces the opaque fallback before it)
    if ((/(^|-)color$/.test(target) || target === 'fill' || target === 'stroke') && txt !== INVALID && /\bcurrentcolor\b/i.test(txt)) {
      const t = { $css: txt.trim() };
      if (target === 'border-inline-color') { o.borderLeftColor = t; o.borderRightColor = t; }
      else if (target === 'border-block-color') { o.borderTopColor = t; o.borderBottomColor = t; }
      else o[camel(target)] = t;
      return o;
    }
    // `calc-size(auto, size)` (CSS Values 5 §7): laid out as its basis keyword; in keyframes (runtime templates) the
    // runtimes keep it interpolable (NNLayoutAnimations)
    const calcSize = txt !== INVALID && SIZE_TARGETS.has(target) ? /^\s*calc-size\(\s*(auto|fit-content|min-content|max-content)\s*,\s*size\s*\)\s*$/i.exec(txt) : null;
    if (calcSize) { o[camel(target)] = calcSize[1].toLowerCase(); return o; }
    // 3D transforms (Transforms 2): lightningcss 1.32 types neither `transform-style` nor a three-value origin
    const style = txt === INVALID ? '' : String(txt).trim();
    if (target === 'transform-style' && (style === 'flat' || style === 'preserve-3d')) { o.transformStyle = style; return o; }
    // `letter-spacing: <length-percentage>` (CSS Text 4 §8.2, newer than lightningcss 1.32): a percentage or a calc() with
    // one as written: the runtimes keep the percentage (inherited as one) and resolve it against each element's font size
    if (target === 'letter-spacing' && /%/.test(style) && /^(-?(\d+\.?\d*|\.\d+)%|calc\([^;{}]*\))$/i.test(style)) { o.letterSpacing = style; return o; }
    // `image-rendering` (CSS Images 3 §5.4; lightningcss 1.32 does not type it): its keywords, the legacy
    // `optimizeSpeed` / `optimizeQuality` as `pixelated` / `smooth` and WebKit's `-webkit-optimize-contrast` as
    // `crisp-edges` (Chrome's mapping)
    if (target === 'image-rendering') {
      const k = style.toLowerCase();
      const t = ({ optimizespeed: 'pixelated', optimizequality: 'smooth', '-webkit-optimize-contrast': 'crisp-edges' } as Record<string, string>)[k] ?? k;
      if (['auto', 'smooth', 'high-quality', 'pixelated', 'crisp-edges'].includes(t)) { o.imageRendering = t; return o; }
      if (WIDE_KEYWORDS.has(k)) return wideKeyword(o, target, k);
    }
    // `text-justify: distribute` (CSS Text 3 §6.4): the legacy alias of inter-character, newer than lightningcss 1.32
    if (target === 'text-justify' && style.toLowerCase() === 'distribute') { o.textJustify = 'inter-character'; return o; }
    // `overlay` (starter-blog's `overflow-y: overlay`): a legacy value alias of `auto` (CSS Overflow 3 §3.1), typed again
    if (/^overflow(-[xy])?$/.test(target) && /\boverlay\b/i.test(style)) {
      const d2 = declaration(target, style.replace(/\boverlay\b/gi, 'auto'));
      if (d2) return Object.assign(o, toNative(cx, d2, scheme, at));
    }
    if (target === 'transform-origin' && txt !== INVALID) { const t = originText(cx, txt); if (t) { o.transformOrigin = t; return o; } }
    // `flex-basis: content` and `flex: <grow> <shrink>? content` (Flexbox §7.2, newer than lightningcss 1.32): the
    // content-based basis (the runtimes lay it out as an auto basis of the max-content size)
    if ((target === 'flex-basis' || target === 'flex') && txt !== INVALID) {
      const m = /^\s*(?:([\d.]+)\s+(?:([\d.]+)\s+)?)?content\s*$/i.exec(style);
      if (m && target === 'flex-basis' && m[1] === undefined) { o.flexBasis = 'content'; return o; }
      if (m && target === 'flex') { o.flexGrow = m[1] !== undefined ? Number(m[1]) : 1; o.flexShrink = m[2] !== undefined ? Number(m[2]) : 1; o.flexBasis = 'content'; return o; }
    }
    // `flow-start` / `flow-end` (the start and end of the flex flow, reversed directions included; newer than
    // lightningcss 1.32; Chrome 157): flex-start / flex-end, as the runtimes' parsers type them (NNCSSText)
    if (ALIGN_TARGETS.has(target) && txt !== INVALID) {
      const m = /^\s*(?:(?:safe|unsafe)\s+)?flow-(start|end)\s*$/i.exec(style);
      if (m) { o[camel(target)] = `flex-${m[1].toLowerCase()}`; return o; }
    }
    // the `grid` shorthand's `<grid-template-rows> / <grid-template-columns>` form with `subgrid` on a side (Grid 2 §9):
    // each side through its longhand, the implicit grid properties reset (Grid 1 §7.8)
    if (target === 'grid' && txt !== INVALID && !/auto-flow|["']/.test(style) && /\bsubgrid\b/i.test(style)) {
      const sides = style.split('/');
      if (sides.length === 2) {
        const typed: Record<string, unknown> = {};
        const ok = (['grid-template-rows', 'grid-template-columns'] as const).every((longhand, i) => {
          const side = sides[i].trim();
          if (/^subgrid$/i.test(side)) { typed[camel(longhand)] = 'subgrid'; return true; }
          const d2 = declaration(longhand, side);
          if (!d2) return false;
          Object.assign(typed, toNative(cx, d2, scheme, at));
          return true;
        });
        const resets = [['grid-template-areas', 'none'], ['grid-auto-flow', 'row'], ['grid-auto-rows', 'auto'], ['grid-auto-columns', 'auto']].map(([k, x]) => declaration(k, x));
        if (ok && resets.every(Boolean)) {
          for (const d2 of resets) Object.assign(o, toNative(cx, d2, scheme, at));
          return Object.assign(o, typed);
        }
      }
    }
    // a conic gradient's stop at a unitless 0 (`conic-gradient(green 0 0)`: an <angle> may be written as 0, CSS Values 4
    // §6.1; Chrome takes it, lightningcss 1.32 does not type a stop with two): as 0deg, then typed again (WPT
    // border-image-outset-004)
    if (txt !== INVALID && /conic-gradient\(/i.test(txt)) {
      const fixed = conicZeroStops(txt);
      const d2 = fixed !== txt ? declaration(target, fixed) : null;
      if (d2) return Object.assign(o, toNative(cx, d2, scheme, at));
    }
    cx.warn('unparsed', `could not type ${target}: ${txt === INVALID ? '<invalid>' : txt}`, at);
    return o;
  }

  switch (p) {
    case 'custom': { // custom properties are handled by the var env; this branch is for properties lightningcss does not know
      if (name.startsWith('--')) return o;
      // a CSS-wide keyword on a property the runtimes take (`text-underline-offset: inherit`, `line-clamp: unset`)
      const word = v.value.length === 1 && v.value[0].type === 'token' && v.value[0].value.type === 'ident' ? String(v.value[0].value.value).toLowerCase() : '';
      if (WIDE_KEYWORDS.has(word) && (KEYWORD_TARGETS[name] ?? [camel(name)]).every((k) => RUNTIME_KEYS.has(k))) return wideKeyword(o, name, word);
      const raw = resolveList(cx, v.value, null, new Map());
      const txt = raw === INVALID ? '' : raw.trim();
      // anchor-name, position-anchor, anchor-scope, position-area, position-try(-fallbacks, -order), position-visibility
      const anchored = anchorProp(cx, name, txt, () => cx.warn('property', `unsupported property ${name}: ${txt}`, at));
      if (anchored) return Object.assign(o, anchored);
      if (name === 'object-fit') o.objectFit = txt;
      // object-position (CSS Images 3 §5.5): where object-fit's picture sits in the content box, as one background
      // position `[x%, x px, y%, y px]` (a var() is finished by the runtimes' NNCSSText.backgroundPosition)
      else if (name === 'object-position') {
        const p = /\bvar\(/.test(txt) ? { $css: txt } : objectPosition(cx, txt);
        if (p) o.objectPosition = p; else cx.warn('property', `unsupported property ${name}: ${txt}`, at);
      }
      // the legacy `clip: rect(t, r, b, l)` (CSS Masking 1 §8; Tailwind's `sr-only`): as rect() text (NNClipShape)
      else if (name === 'clip') { const c = legacyClip(txt); if (c) o.clip = c; else cx.warn('property', `invalid clip: ${txt}`, at); }
      // the legacy gutter aliases (CSS Box Alignment 3 §8.3: `grid-gap`, `grid-row-gap`, `grid-column-gap`)
      else if (name === 'grid-gap' || name === 'grid-row-gap' || name === 'grid-column-gap') {
        const d2 = declaration(name.slice(5), txt);
        if (d2) Object.assign(o, toNative(cx, d2, scheme, at)); else cx.warn('unparsed', `could not type ${name}: ${txt}`, at);
      }
      else if (name === 'pointer-events') o.pointerEvents = txt;
      // Pointer Events 3 §11: the pans and zooms a touch on the box may start, normalized (`manipulation`, `pan-x pan-y`…);
      // the runtimes intersect it up to the nearest scroll container (NNTouchAction); an invalid value drops the declaration
      else if (name === 'touch-action') { const k = touchAction(txt); if (k) o.touchAction = k; else cx.warn('property', `unsupported property ${name}: ${txt}`, at); }
      else if (name === 'font-variant-alternates') { // inherited, resolved against @font-feature-values (all parsed by now)
        const global = /^(inherit|initial|unset|revert|revert-layer)$/.exec(txt.toLowerCase())?.[0];
        const t = global ? (global === 'initial' ? 'initial' : 'inherit') : fontVariantAlternates(cx, txt);
        if (t == null) cx.warn('property', `unsupported property ${name}: ${txt}`, at); else o.fontVariantAlternates = t;
      }
      // newer text keywords (lightningcss 1.32 types none of them), as Chrome 157 parses them (textKeyword), all inherited:
      // a CSS-wide keyword kept as the cascade's inherit / initial
      else if (name in TEXT_KEYWORDS) {
        const k = txt.trim().toLowerCase().replace(/\s+/g, ' ');
        const global = /^(inherit|initial|unset|revert|revert-layer)$/.exec(k)?.[0];
        const key = TEXT_KEYWORDS[name], inherited = INHERITED.includes(key);
        const t = global ? (global === 'initial' || (global !== 'inherit' && !inherited) ? 'initial' : 'inherit') : textKeyword(name, k);
        if (t == null) cx.warn('property', `unsupported property ${name}: ${txt}`, at); else o[key] = t;
      }
      // font-size-adjust (CSS Fonts 5 §2.6) and font-width (font-stretch's new name, CSS Fonts 4 §2.3), both inherited
      else if (name === 'font-size-adjust' || name === 'font-width') {
        const global = /^(inherit|initial|unset|revert|revert-layer)$/.exec(txt.toLowerCase())?.[0];
        const t = global ? (global === 'initial' ? 'initial' : 'inherit') : name === 'font-width' ? fontStretch(txt) : fontSizeAdjust(txt);
        if (t == null) cx.warn('property', `unsupported property ${name}: ${txt}`, at);
        else o[name === 'font-width' ? 'fontStretch' : 'fontSizeAdjust'] = t;
      }
      else if (name === '-webkit-line-clamp' || name === 'line-clamp') {
        // a count, or none/auto (no clamp); `line-clamp: 2 "…"` (a block ellipsis) is not taken: dropped with a warning
        const n = txt === 'none' || txt === 'auto' ? 0 : Number.isFinite(Number(txt)) && txt !== '' ? Number(txt) : fold(txt, 'number');
        if (typeof n === 'number') o.numberOfLines = Math.round(n); else cx.warn('unparsed', `could not type ${name}: ${txt}`, at);
      }
      // `-webkit-box-orient` (Compatibility; CSS Overflow 4 §4.2): -webkit-line-clamp applies only to a `display: -webkit-box`
      // box with `vertical` (block-axis); horizontal / inline-axis (the initial) do not clamp (NNStyleResolver)
      else if (name === '-webkit-box-orient' || name === 'box-orient') {
        const k = txt.toLowerCase();
        if (k === 'vertical' || k === 'block-axis') o.boxOrient = 'vertical';
        else if (k === 'horizontal' || k === 'inline-axis') o.boxOrient = 'horizontal';
        else if (/^(inherit|initial|unset|revert|revert-layer)$/.test(k)) o.boxOrient = k === 'inherit' ? 'inherit' : 'initial';
        else cx.warn('property', `unsupported property ${name}: ${txt}`, at);
      }
      else if (name === 'outline-offset' || name === 'text-underline-offset') {
        const t = v.value.find((x: Ast) => x.type === 'length' || x.type === 'token');
        // a CSS-wide keyword stays one (WPT outline-010's `outline-offset: inherit` of a parent's 1em; it was 0)
        const global = /^(inherit|initial|unset|revert|revert-layer)$/i.exec(txt)?.[0].toLowerCase();
        if (global) o[camel(name)] = global === 'unset' ? (INHERITED.includes(camel(name)) ? 'inherit' : 'initial') : global;
        // a calc() (Tailwind 4's `-outline-offset-2` is `calc(2px * -1)`) through a length property
        else o[camel(name)] = t?.type === 'length' ? len(cx, t.value) : txt === 'auto' ? 'auto' : t ? parseFloat(txt) || 0 : len(cx, fold(txt, 'length')) ?? 0;
      }
      // `content-visibility` keeps its web meaning (`hidden` skips the contents); it no longer opts rows into a native
      // virtual list (`--native-virtual-list: on` does: virtual-list-explicit-optin); a row's `contain-intrinsic-height`
      // is a virtual list's size estimate for rows not built yet
      else if (name === 'content-visibility') o.contentVisibility = txt;
      else if (name === 'field-sizing') o.fieldSizing = txt; // form controls: `content` grows a textarea with its text
      // a scroll container's scrollbars (CSS Scrollbars 1 §3): `none` hides them (native scroll indicators), `thin` as auto
      else if (name === 'scrollbar-width') { if (['auto', 'thin', 'none'].includes(txt)) o.scrollbarWidth = txt; else cx.warn('property', `unsupported property ${name}: ${txt}`, at); }
      // its colours are not drawn; not `auto`, it turns `::-webkit-scrollbar` rules off (as scrollbar-width does)
      else if (name === 'scrollbar-color') o.scrollbarColor = txt === 'auto' ? 'auto' : 'custom';
      // flatten.ts webkitScrollbar's: an element's `::-webkit-scrollbar` / `-thumb` rules
      else if (name === '-nn-webkit-scrollbar' || name === '-nn-webkit-scrollbar-display' || name === '-nn-webkit-scrollbar-thumb') o[camel(name.slice(4))] = txt;
      else if (name === 'isolation') o.isolation = txt;
      // CSSOM View §13.1: a scroll container's fragment scrolls and `behavior: "auto"` scrollIntoView calls animate
      else if (name === 'scroll-behavior') { if (txt === 'auto' || txt === 'smooth') o.scrollBehavior = txt; else cx.warn('property', `unsupported property ${name}: ${txt}`, at); }
      // Compositing 1 §9: one blend mode per background layer
      else if (name === 'background-blend-mode') {
        const modes = txt.split(',').map((m) => m.trim());
        if (modes.every((m) => BLEND_MODES.has(m))) o.backgroundBlendMode = modes;
        else cx.warn('property', `unsupported property ${name}: ${txt}`, at);
      }
      // the glyphs' fill (Compatibility §5.1), a color (currentcolor: the text's color)
      else if (name === '-webkit-text-fill-color') {
        if (/^currentcolor$/i.test(txt)) o.textFillColor = 'currentColor';
        else if (/\bvar\(|\bcurrentcolor\b/i.test(txt)) o.textFillColor = { $css: txt };
        else { const c = stopColor(cx, v.value, txt, scheme); if (c != null) o.textFillColor = c; else cx.warn('property', `unsupported property ${name}: ${txt}`, at); }
      }
      else if (CORNER_SHAPES[name]) { // CSS Borders 4 §5.3, drawn by the runtimes' NNCornerShape
        const k = cornerShapeValues(txt, CORNER_SHAPES[name].length);
        if (k) CORNER_SHAPES[name].forEach((key, i) => { o[key] = k[i]; });
        else cx.warn('property', `unsupported property ${name}: ${txt}`, at);
      }
      // margin-trim (CSS Box 4 §3; the runtimes trim block containers' children: NNIntrinsic.collapseMargins)
      else if (name === 'margin-trim') {
        const words = txt.trim().toLowerCase().split(/\s+/);
        const ok = ['none', 'block', 'inline', 'block-start', 'block-end', 'inline-start', 'inline-end'];
        if (words.every((w) => ok.includes(w)) && (words.length === 1 || !words.some((w) => w === 'none' || w === 'block' || w === 'inline'))) o.marginTrim = words.join(' ');
        else cx.warn('property', `unsupported property ${name}: ${txt}`, at);
      }
      // floats (CSS 2.1 §9.5, the runtimes' NNFloats): the logical values stay as written (the runtime maps them by direction)
      else if (name === 'float' || name === 'clear') {
        const k = txt.trim().toLowerCase();
        const valid = ['none', 'left', 'right', 'inline-start', 'inline-end', ...(name === 'clear' ? ['both'] : [])];
        if (valid.includes(k)) o[name] = k;
        else if (k === 'initial' || k === 'unset') o[name] = 'none'; // not inherited
        else cx.warn('property', `unsupported property ${name}: ${txt}`, at);
      }
      // `allow-keywords` lets width and height animate to and from `auto` (CSS Values 5 §7, NNLayoutAnimations)
      // CSS Transitions 2 §2.5: `allow-discrete` lets discrete properties transition (the runtimes: `display`, and
      // `overlay` on top-layer elements)
      else if (name === 'transition-behavior') {
        const b = transitionBehaviors(txt);
        if (b) o.transitionBehavior = oneOrList(b); else cx.warn('property', `unsupported property ${name}: ${txt}`, at);
      }
      else if (name === 'interpolate-size') { if (txt === 'allow-keywords' || txt === 'numeric-only') o.interpolateSize = txt; else cx.warn('property', `unsupported property ${name}: ${txt}`, at); } // `isolate` makes a stacking context (negative z-index children paint above its background)
      else if (name === 'overflow-clip-margin') { // CSS Overflow 4 §3.3: `<visual-box> || <length>` (negative: as Chrome)
        const k = clipMarginKeywords(txt);
        if (k) o.overflowClipMargin = k;
        else cx.warn('property', `unsupported property overflow-clip-margin: ${txt}`, at);
      }
      else if (name === 'contain') { // CSS Containment 2 (NNContainment in the runtimes); an invalid value drops the declaration
        const k = containKeywords(txt);
        if (k) o.contain = k;
      }
      else if (name === 'border-collapse' || name === 'table-layout' || name === 'caption-side') o[camel(name)] = txt; // tables
      // font features (OpenType, NNFontFeatures): an invalid value is dropped, as browsers drop the declaration
      else if (FONT_VARIANTS[name] || name === 'font-variant' || name === 'font-feature-settings' || name === 'font-kerning' || name.startsWith('font-synthesis')
        || name === 'font-variation-settings') {
        const global = /^(inherit|initial|unset|revert|revert-layer)$/i.exec(txt.trim())?.[0].toLowerCase();
        if (global) { // all inherited: unset and revert inherit (preflight's `font-feature-settings: inherit` on form controls)
          for (const k of name === 'font-variant' ? Object.keys(FONT_VARIANTS).map(camel) : name === 'font-synthesis' ? FONT_SYNTHESIS : [camel(name)]) o[k] = global === 'initial' ? 'initial' : 'inherit';
          return o;
        }
        const typed = FONT_VARIANTS[name] ? { [camel(name)]: fontVariantValue(name, txt) } : name === 'font-variant' ? fontVariant(txt)
          : name === 'font-kerning' ? { fontKerning: /^(auto|normal|none)$/i.test(txt.trim()) ? txt.trim().toLowerCase() : null }
          : name.startsWith('font-synthesis') ? fontSynthesis(name, txt)
          : name === 'font-variation-settings' ? { fontVariationSettings: variationSettings(txt) }
          : { fontFeatureSettings: featureSettings(txt) };
        if (!typed || Object.values(typed).includes(null)) cx.warn('property', `unsupported property ${name}: ${txt}`, at);
        else Object.assign(o, typed);
      }
      else if (name === 'scroll-snap-align') o.scrollSnapAlign = txt.split(/\s+/).filter(Boolean).join(' ') || 'none' // overflow boxes snap
      // CSS Overscroll Behavior 1: whether a drag a scroll container (the root: the page) cannot take at its edge goes on
      // to the scroller around it (`auto`), stops there (`contain`), also without the bounce / glow (`none`); per axis
      // (inline = x, block = y: horizontal writing modes only)
      else if (name.startsWith('overscroll-behavior')) {
        const w = txt.toLowerCase().split(/\s+/).filter(Boolean);
        const both = name === 'overscroll-behavior';
        if (!w.length || w.length > (both ? 2 : 1) || !w.every((k) => k === 'auto' || k === 'contain' || k === 'none')) cx.warn('property', `unsupported property ${name}: ${txt}`, at);
        else if (both) { o.overscrollBehaviorX = w[0]; o.overscrollBehaviorY = w[1] ?? w[0]; }
        else o[/-(x|inline)$/.test(name) ? 'overscrollBehaviorX' : 'overscrollBehaviorY'] = w[0];
      }
      // a named scroll progress timeline (Scroll-driven Animations 1 §2.2): the name (`none` or a dashed ident) and axis
      // its descendants' `animation-timeline: --name` follow (the first of a list)
      else if (name === 'scroll-timeline' || name === 'scroll-timeline-name' || name === 'scroll-timeline-axis') {
        const w = txt.split(',')[0].trim().split(/\s+/).filter(Boolean);
        const named = w.find((x) => x === 'none' || x.startsWith('--')), axis = w.find((x) => /^(block|inline|x|y)$/.test(x));
        if (name !== 'scroll-timeline-axis' && named) o.scrollTimelineName = named;
        if (name !== 'scroll-timeline-name' && (axis || name === 'scroll-timeline')) o.scrollTimelineAxis = axis ?? 'block';
        if (w.length !== (named ? 1 : 0) + (axis ? 1 : 0) || (name === 'scroll-timeline-name' && !named) || (name === 'scroll-timeline-axis' && !axis)
          || (name === 'scroll-timeline' && !named)) cx.warn('property', `unsupported property ${name}: ${txt}`, at);
      }
      // a named view progress timeline (§3.3.2: the element is its subject): name, axis and inset (`auto` = the scroller's
      // scroll-padding, px, % of the scrollport; one value = both), the first of a list
      else if (name === 'view-timeline' || name === 'view-timeline-name' || name === 'view-timeline-axis' || name === 'view-timeline-inset') {
        const w = txt.split(',')[0].trim().split(/\s+/).filter(Boolean);
        const named = w.find((x) => x === 'none' || x.startsWith('--')), axis = w.find((x) => /^(block|inline|x|y)$/.test(x));
        const inset = w.filter((x) => x === 'auto' || /^-?[\d.]+(px|%)$|^0$/.test(x)).map((x) => (x === 'auto' ? 'auto' : x.endsWith('%') ? x : parseFloat(x)));
        const short = name === 'view-timeline', own = (p: string) => short || name === p;
        if (own('view-timeline-name') && named) o.viewTimelineName = named;
        if (own('view-timeline-axis') && (axis || short)) o.viewTimelineAxis = axis ?? 'block';
        if (own('view-timeline-inset') && (inset.length || short)) o.viewTimelineInset = inset.length ? [inset[0], inset[1] ?? inset[0]] : ['auto', 'auto'];
        if (w.length !== (named ? 1 : 0) + (axis ? 1 : 0) + inset.length || inset.length > 2 || (short && !named)
          || (name === 'view-timeline-name' && !named) || (name === 'view-timeline-axis' && !axis) || (name === 'view-timeline-inset' && !inset.length))
          cx.warn('property', `unsupported property ${name}: ${txt}`, at);
      }
      // `timeline-scope` (§4.2): a descendant's named timeline is visible to the whole subtree (a header beside its list)
      else if (name === 'timeline-scope') {
        const w = txt.split(',').map((x) => x.trim());
        if (w.length === 1 && (w[0] === 'none' || w[0] === 'all')) o.timelineScope = w[0];
        else if (w.every((x) => /^--\S+$/.test(x))) o.timelineScope = w;
        else cx.warn('property', `unsupported property ${name}: ${txt}`, at);
      }
      else if (name === 'overflow-anchor') { if (txt === 'auto' || txt === 'none') o.overflowAnchor = txt; else cx.warn('property', `unsupported property ${name}: ${txt}`, at); } // CSS Scroll Anchoring 1 §2.3: excluded from the page's scroll anchoring
      else if (name === 'scroll-snap-stop') { if (txt === 'normal' || txt === 'always') o.scrollSnapStop = txt; else cx.warn('property', `unsupported property ${name}: ${txt}`, at); } // a fling does not pass an `always` area
      // text-wrap = text-wrap-mode (wrap | nowrap) + text-wrap-style (auto | balance | pretty | stable), both inherited
      else if (name === 'text-wrap' || name === 'text-wrap-mode' || name === 'text-wrap-style') {
        for (const w of txt.split(/\s+/).filter(Boolean)) {
          if (w === 'wrap' || w === 'nowrap') { if (name !== 'text-wrap-style') o.textWrapMode = w; }
          else if (w === 'auto' || w === 'balance' || w === 'pretty' || w === 'stable') { if (name !== 'text-wrap-mode') { o.textWrapStyle = w; if (name === 'text-wrap') o.textWrapMode = 'wrap'; } }
          else cx.warn('property', `unsupported ${name}: ${w}`, at);
        }
      }
      // quotes: none | auto | pairs of strings (the open/close marks of <q> per nesting level)
      else if (name === 'quotes') {
        const strings = v.value.filter((t: Ast) => t.type === 'token' && t.value.type === 'string').map((t: Ast) => t.value.value as string);
        o.quotes = strings.length >= 2 ? strings.slice(0, strings.length - (strings.length % 2)) : txt === 'none' ? 'none' : 'auto';
      }
      // counters: `none` or `name [integer]` pairs (the runtime fills in the defaults: 0 for reset/set, 1 for increment)
      else if (name === 'counter-reset' || name === 'counter-increment' || name === 'counter-set') {
        const words = txt.split(/\s+/).filter(Boolean);
        const ok = words.length > 0 && (words.join(' ') === 'none' || words.every((w, i) => /^-?\d+$/.test(w) ? i > 0 && !/^-?\d+$/.test(words[i - 1]) : counterName(w)));
        if (ok) o[camel(name)] = words.join(' ');
        else cx.warn('property', `unsupported property ${name}: ${txt}`, at);
      }
      // content (::before/::after, ::marker): none | normal | a string (kept JSON-quoted) | a list of parts
      else if (name === 'content') { const c = contentValue(cx, v.value, txt, at); if (c !== undefined) o.content = c; }
      // SVG properties lightningcss does not type: keywords, and a gradient stop's color and opacity (the runtime parses
      // the color text with its named-color table; vars are finished by the resolver)
      else if (name === 'text-anchor' || name === 'dominant-baseline' || name === 'vector-effect' || name === 'paint-order') o[camel(name)] = txt.split(/\s+/).filter(Boolean).join(' ') || 'normal'
      else if (name === 'stop-color' || name === 'flood-color' || name === 'lighting-color') o[camel(name)] = /\bvar\(/.test(txt) || /\bcurrentcolor\b(?!\s*$)|\S\s*\bcurrentcolor\b/i.test(txt.trim()) ? { $css: txt } : stopColor(cx, v.value, txt, scheme)
      // SVG geometry properties (SVG 2 §9.1–9.4: circle/ellipse centers and radii, rect/ellipse corner radii): a length or
      // percentage (of the viewport), `auto` for rx/ry; a rect's and an image's x, y
      else if (name === 'cx' || name === 'cy' || name === 'r' || name === 'rx' || name === 'ry' || name === 'x' || name === 'y') {
        const m = /^(-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?)([a-z%]*)$/i.exec(txt);
        if ((name === 'rx' || name === 'ry') && txt === 'auto') o[name] = 'auto';
        else if (m && m[2] === '%') o[name] = `${round(+m[1])}%`;
        else if (m) { const l = dim(cx, { unit: m[2].toLowerCase() || 'px', value: +m[1] }); if (l != null) o[name] = l; }
        else cx.warn('property', `unsupported property ${name}: ${txt}`, at);
      }
      else if (name === 'transform-box') {
        if (['view-box', 'fill-box', 'stroke-box', 'content-box', 'border-box'].includes(txt)) o.transformBox = txt;
        else cx.warn('property', `unsupported property ${name}: ${txt}`, at);
      }
      else if (name === 'mask-type') {
        if (txt === 'alpha' || txt === 'luminance') o.maskType = txt;
        else cx.warn('property', `unsupported property ${name}: ${txt}`, at);
      }
      else if (name === 'stop-opacity' || name === 'flood-opacity') { const t = v.value.find((x: Ast) => x.type === 'token'); o[camel(name)] = t?.value.type === 'percentage' ? round(t.value.value) : round(parseFloat(txt)) }
      else if (name === 'contain-intrinsic-size' || name === 'contain-intrinsic-height' || name === 'contain-intrinsic-block-size'
        || name === 'contain-intrinsic-width' || name === 'contain-intrinsic-inline-size') {
        // `[auto]? <length> | none`, for the size shorthand once or twice (width, then height)
        const sizes = txt.split(/\s+/).filter((s) => s && s !== 'auto');
        const len = (t: string | undefined) => { const m = /^(-?[\d.]+)([a-z]*)$/.exec(t ?? ''); return m ? dim(cx, { unit: m[2] || 'px', value: +m[1] }) : 'none' };
        const width = name === 'contain-intrinsic-size' || name === 'contain-intrinsic-width' || name === 'contain-intrinsic-inline-size';
        if (width) o.containIntrinsicWidth = len(sizes[0]);
        if (!width || name === 'contain-intrinsic-size') o.containIntrinsicHeight = len(name === 'contain-intrinsic-size' && sizes.length > 1 ? sizes[1] : sizes[0]);
      }
      else if (otherEngine(name)) cx.ignored(name);
      else cx.warn('property', `unsupported property ${name}: ${txt}`, at);
      return o;
    }
    case 'display': {
      if (v.type === 'keyword') {
        if (v.value === 'none' || v.value === 'contents' || TABLE_DISPLAYS.has(v.value)) o.display = v.value;
        // the legacy box (line-clamp's container): a block box the runtimes' resolvers make of it (NNStyleResolver)
        else if (v.value === 'box' || v.value === '-webkit-box') o.display = '-webkit-box';
        else if (v.value === 'inline-box' || v.value === '-webkit-inline-box') o.display = '-webkit-inline-box';
        else cx.warn('display', `display:${v.value} unsupported`, at);
        return o;
      }
      if (v.type === 'pair') {
        // list-item (markers: list-style-*, ::marker); the runtime lays it out as a block
        if (v.isListItem && v.outside === 'block' && (v.inside.type === 'flow' || v.inside.type === 'flow-root')) { o.display = 'list-item'; return o; }
        // inline list items: an inline box (its marker inside, CSS Lists 3 §3.3) or an inline-block one
        if (v.isListItem && v.outside === 'inline' && (v.inside.type === 'flow' || v.inside.type === 'flow-root')) {
          o.display = v.inside.type === 'flow' ? 'inline-list-item' : 'inline-block-list-item'; return o;
        }
        if (v.inside.type === 'box' && !v.isListItem) { o.display = v.outside === 'inline' ? '-webkit-inline-box' : '-webkit-box'; return o; } // line-clamp's container
        if (v.isListItem || v.inside.type === 'box') { o.display = 'block'; return o; }
        const inline = v.outside === 'inline';
        // flow-root lays out as a block that makes its own formatting context (no margin collapsing with its children)
        if (v.inside.type === 'flow' || v.inside.type === 'flow-root') o.display = inline ? (v.inside.type === 'flow-root' ? 'inline-block' : 'inline') : v.inside.type === 'flow-root' ? 'flow-root' : 'block';
        else if (v.inside.type === 'flex') o.display = inline ? 'inline-flex' : 'flex';
        else if (v.inside.type === 'grid') o.display = inline ? 'inline-grid' : 'grid';
        else if (v.inside.type === 'table') o.display = inline ? 'inline-table' : 'table';
        else o.display = v.inside.type;
        return o;
      }
      cx.warn('display', `display ${JSON.stringify(v)}`, at); return o;
    }
    case 'flex-direction': o.flexDirection = v; return o;
    case 'flex-wrap': o.flexWrap = v; return o;
    case 'flex-flow': o.flexDirection = v.direction; o.flexWrap = v.wrap; return o;
    // (a negative flex factor is invalid, Flexbox §7.1-7.3: the declaration is dropped; lightningcss keeps it)
    // (a negative flex-basis too, Flexbox §7.2: `flex-basis: -50px` is invalid, the item's width the basis; lightningcss
    // keeps it; a calc() is clamped at 0 instead, CSS Values 4 §10.12: clampFlexMath, before the parse)
    case 'flex': { const b = L(v.basis); if (v.grow < 0 || v.shrink < 0 || negativeLength(b)) return o; o.flexGrow = v.grow; o.flexShrink = v.shrink; o.flexBasis = b; return o; } // NOT Yoga's RN-style `flex`
    case 'flex-grow': if (v >= 0) o.flexGrow = v; return o;
    case 'flex-shrink': if (v >= 0) o.flexShrink = v; return o;
    case 'flex-basis': { const b = L(v); if (!negativeLength(b)) o.flexBasis = b; return o; }
    // order-modified document order of flex and grid items (Flexbox §5.4, Grid §8.6)
    case 'order': o.order = Math.round(v); return o; // an <integer> (lightningcss types `1.5` as 2)
    case 'align-items': o.alignItems = alignKw(v, true); return o;
    case 'align-self': o.alignSelf = v.type === 'auto' ? 'auto' : alignKw(v, true); return o;
    case 'align-content': o.alignContent = alignKw(v); return o;
    case 'justify-content': o.justifyContent = justifyKw(v); return o;
    case 'justify-items': o.justifyItems = v.type === 'legacy' ? 'normal' : alignKw(v, true); return o;
    case 'justify-self': o.justifySelf = v.type === 'auto' ? 'auto' : alignKw(v, true); return o;
    case 'place-items': o.alignItems = alignKw(v.align, true); o.justifyItems = v.justify.type === 'legacy' ? 'normal' : alignKw(v.justify, true); return o;
    case 'place-self': o.alignSelf = v.align.type === 'auto' ? 'auto' : alignKw(v.align, true); o.justifySelf = v.justify.type === 'auto' ? 'auto' : alignKw(v.justify, true); return o;
    case 'place-content': o.alignContent = alignKw(v.align); o.justifyContent = justifyKw(v.justify); return o;
    // grid (laid out by the runtime on top of Yoga): tracks are px, "N%", "Nfr", "auto" or {min, max}
    case 'grid-template-columns': case 'grid-template-rows': o[camel(p)] = gridTracks(cx, v, at); return o;
    case 'grid-auto-columns': case 'grid-auto-rows': o[camel(p)] = v.map((t: Ast) => trackSize(cx, t, at)); return o;
    case 'grid-auto-flow': o.gridAutoFlow = v.direction + (v.dense ? ' dense' : ''); return o;
    case 'grid-template-areas': o.gridTemplateAreas = gridAreas(v); return o;
    // the shorthands (Grid §7.4, §7.8): `grid-template: <rows> / <columns>` or its areas form; `grid` also resets (or
    // sets) the implicit grid's tracks and flow
    case 'grid-template': case 'grid': {
      o.gridTemplateRows = gridTracks(cx, v.rows, at); o.gridTemplateColumns = gridTracks(cx, v.columns, at);
      o.gridTemplateAreas = gridAreas(v.areas);
      if (p === 'grid') {
        o.gridAutoRows = (v.autoRows ?? []).map((t: Ast) => trackSize(cx, t, at));
        o.gridAutoColumns = (v.autoColumns ?? []).map((t: Ast) => trackSize(cx, t, at));
        o.gridAutoFlow = v.autoFlow.direction + (v.autoFlow.dense ? ' dense' : '');
      }
      return o;
    }
    case 'grid-column': case 'grid-row': {
      const axis = p === 'grid-column' ? 'Column' : 'Row';
      o[`grid${axis}Start`] = gridLine(v.start);
      o[`grid${axis}End`] = gridLine(v.end);
      return o;
    }
    case 'grid-column-start': case 'grid-column-end': case 'grid-row-start': case 'grid-row-end': o[camel(p)] = gridLine(v); return o;
    // `grid-area: <row-start> [/ <column-start> [/ <row-end> [/ <column-end>]]]` (an omitted line is auto, or the
    // area's name when the first line is one: lightningcss fills them in)
    case 'grid-area':
      o.gridRowStart = gridLine(v.rowStart); o.gridColumnStart = gridLine(v.columnStart);
      o.gridRowEnd = gridLine(v.rowEnd); o.gridColumnEnd = gridLine(v.columnEnd);
      return o;
    case 'gap': {
      const r = v.row?.type === 'normal' ? 0 : L(v.row), c = v.column?.type === 'normal' ? 0 : L(v.column);
      if (JSON.stringify(r) === JSON.stringify(c)) o.gap = r; else { o.rowGap = r; o.columnGap = c; }
      return o;
    }
    case 'row-gap': case 'column-gap': o[camel(p)] = v.type === 'normal' ? 0 : L(v); return o;
    case 'width': case 'height': case 'min-width': case 'min-height': case 'max-width': case 'max-height': {
      const r = L(v);
      if (r != null) o[camel(p)] = r;
      return o;
    }
    case 'inline-size': o.width = L(v); return o;
    case 'block-size': o.height = L(v); return o;
    // their min/max (horizontal writing mode, as inline-size: CSS Logical 1 §4.1)
    case 'min-inline-size': case 'max-inline-size': case 'min-block-size': case 'max-block-size': {
      const r = L(v);
      if (r != null) o[(p.startsWith('min') ? 'min' : 'max') + (p.endsWith('inline-size') ? 'Width' : 'Height')] = r;
      return o;
    }
    case 'padding': case 'margin': sides(o, p, '', v, L); return o;
    case 'padding-top': case 'padding-right': case 'padding-bottom': case 'padding-left':
    case 'margin-top': case 'margin-right': case 'margin-bottom': case 'margin-left':
    case 'top': case 'right': case 'bottom': case 'left':
      o[camel(p)] = L(v); return o;
    // logical sides (CSS Logical 1 §4): the block axis is physical (horizontal-tb); the inline sides stay logical keys
    // (`marginInlineStart`) the runtimes map by the box's direction at style time (NNDecl.flips: rtl mirrors them in the
    // cascade, so physical and logical declarations still override each other in order); a pair of equal inline sides
    // (`mx-4`'s `margin-inline`) is direction-free and stays physical
    case 'padding-inline': inlinePair(o, 'padding', '', L(v.inlineStart), L(v.inlineEnd)); return o;
    case 'padding-block': o.paddingTop = L(v.blockStart); o.paddingBottom = L(v.blockEnd); return o;
    case 'margin-inline': inlinePair(o, 'margin', '', L(v.inlineStart), L(v.inlineEnd)); return o;
    case 'margin-block': o.marginTop = L(v.blockStart); o.marginBottom = L(v.blockEnd); return o;
    case 'padding-inline-start': o.paddingInlineStart = L(v); return o;
    case 'padding-inline-end': o.paddingInlineEnd = L(v); return o;
    case 'padding-block-start': o.paddingTop = L(v); return o;
    case 'padding-block-end': o.paddingBottom = L(v); return o;
    case 'margin-inline-start': o.marginInlineStart = L(v); return o;
    case 'margin-inline-end': o.marginInlineEnd = L(v); return o;
    case 'margin-block-start': o.marginTop = L(v); return o;
    case 'margin-block-end': o.marginBottom = L(v); return o;
    case 'inset-inline': inlinePair(o, 'inset', '', L(v.inlineStart), L(v.inlineEnd)); return o;
    // logical borders (Tailwind's border-s/-e, border-x, divide-x): the inline sides as the margins'
    case 'border-inline-start': case 'border-inline-end': {
      const side = p.endsWith('start') ? 'InlineStart' : 'InlineEnd';
      o[`border${side}Width`] = borderWidth(v.width); o[`border${side}Style`] = v.style; o[`border${side}Color`] = C(v.color);
      return o;
    }
    case 'border-inline': for (const side of ['Left', 'Right']) { o[`border${side}Width`] = borderWidth(v.width); o[`border${side}Style`] = v.style; o[`border${side}Color`] = C(v.color); } return o;
    case 'border-inline-width': inlinePair(o, 'border', 'Width', borderWidth(v.start), borderWidth(v.end)); return o;
    case 'border-inline-style': inlinePair(o, 'border', 'Style', v.start, v.end); return o;
    case 'border-inline-color': inlinePair(o, 'border', 'Color', C(v.start), C(v.end)); return o;
    case 'border-inline-start-width': case 'border-inline-end-width': o[`border${p.includes('start') ? 'InlineStart' : 'InlineEnd'}Width`] = borderWidth(v); return o;
    case 'border-inline-start-style': case 'border-inline-end-style': o[`border${p.includes('start') ? 'InlineStart' : 'InlineEnd'}Style`] = v; return o;
    case 'border-inline-start-color': case 'border-inline-end-color': o[`border${p.includes('start') ? 'InlineStart' : 'InlineEnd'}Color`] = C(v); return o;
    case 'border-block-start': case 'border-block-end': case 'border-block': {
      for (const side of p === 'border-block' ? ['Top', 'Bottom'] : [p.endsWith('start') ? 'Top' : 'Bottom']) {
        o[`border${side}Width`] = borderWidth(v.width); o[`border${side}Style`] = v.style; o[`border${side}Color`] = C(v.color);
      }
      return o;
    }
    case 'border-block-width': o.borderTopWidth = borderWidth(v.start); o.borderBottomWidth = borderWidth(v.end); return o;
    case 'border-block-style': o.borderTopStyle = v.start; o.borderBottomStyle = v.end; return o;
    case 'border-block-color': o.borderTopColor = C(v.start); o.borderBottomColor = C(v.end); return o;
    case 'border-block-start-width': case 'border-block-end-width': o[p.includes('start') ? 'borderTopWidth' : 'borderBottomWidth'] = borderWidth(v); return o;
    case 'border-block-start-style': case 'border-block-end-style': o[p.includes('start') ? 'borderTopStyle' : 'borderBottomStyle'] = v; return o;
    case 'border-block-start-color': case 'border-block-end-color': o[p.includes('start') ? 'borderTopColor' : 'borderBottomColor'] = C(v); return o;
    // HTML's isolates and overrides (`dir`, <bdi>, <bdo>): the runtimes' inline layout wraps the element's text in the
    // matching bidi controls (CSS Writing Modes 4 §2.4.2)
    case 'unicode-bidi': o.unicodeBidi = v; return o;
    // SVG paint (`fill-rating` on a lucide icon, `fill-[url(#g)]`): a color, none, currentColor or a paint server with its
    // fallback (`url(#g) none`, `url(#g) #f00`), as the runtime's NNSVG reads them
    case 'fill': case 'stroke': {
      const paint = svgPaint(v, C);
      if (paint != null) o[p] = paint;
      else cx.warn('property', `unsupported ${p} paint ${v.type}`, at);
      return o;
    }
    case 'fill-opacity': case 'stroke-opacity': case 'stroke-miterlimit': o[camel(p)] = round(+v); return o;
    case 'fill-rule': case 'clip-rule': case 'stroke-linecap': case 'stroke-linejoin': o[camel(p)] = String(v); return o;
    case 'mask-type': o.maskType = String(v); return o; // an SVG <mask>'s luminance | alpha
    // SVG filter primitives' color space (lightningcss lowercases it): auto | sRGB | linearRGB
    case 'color-interpolation-filters': o.colorInterpolationFilters = ({ srgb: 'sRGB', linearrgb: 'linearRGB' } as Record<string, string>)[String(v).toLowerCase()] ?? 'auto'; return o;
    case 'transform-box': o.transformBox = String(v); return o; // SVG content's reference box
    case 'stroke-width': case 'stroke-dashoffset': { const r = L(v); if (r != null) o[camel(p)] = r; return o; }
    // dash lengths as one string ("6 5", "10% 2px"); the runtime splits it against the viewport
    case 'stroke-dasharray':
      o.strokeDasharray = v.type === 'none' ? 'none' : (v.value as Ast[]).map((x) => { const l = L(x); return typeof l === 'number' ? String(l) : String(l ?? 0); }).join(' ');
      return o;
    // SVG references (`clip-path: url(#c)` on SVG content, masks, markers); basic shapes and geometry boxes on boxes
    // as CSS text the runtimes resolve against the box at layout (NNClipShape)
    case 'clip-path':
      if (v.type === 'url') o.clipPath = `url(${v.value.url})`;
      else if (v.type === 'none') o.clipPath = 'none';
      else if (v.type === 'box') o.clipPath = v.value;
      else {
        const shape = clipShapeText(cx, v.shape);
        if (shape) o.clipPath = v.referenceBox && v.referenceBox !== 'border-box' ? `${shape} ${v.referenceBox}` : shape;
        else cx.warn('property', `clip-path ${v.shape?.type} not supported natively`, at);
      }
      return o;
    // border-image (Backgrounds 3 §6), drawn by the runtimes' NNBorderImage: the source as image text (one layer), the
    // slice ([t, r, b, l] numbers or "N%", then "fill"), widths and outsets (numbers as "<n>x" factors of the border width)
    case 'border-image-source': o.borderImageSource = borderImageSource(cx, v, scheme); return o;
    case 'border-image-slice': o.borderImageSlice = borderImageSlice(v); return o;
    case 'border-image-width': o.borderImageWidth = v.map((x: Ast) => borderImageLength(cx, x)); return o;
    case 'border-image-outset': o.borderImageOutset = v.map((x: Ast) => borderImageLength(cx, x)); return o;
    case 'border-image-repeat': o.borderImageRepeat = [v.horizontal, v.vertical]; return o;
    case 'border-image':
      o.borderImageSource = borderImageSource(cx, v.source, scheme);
      o.borderImageSlice = borderImageSlice(v.slice);
      o.borderImageWidth = v.width.map((x: Ast) => borderImageLength(cx, x));
      o.borderImageOutset = v.outset.map((x: Ast) => borderImageLength(cx, x));
      o.borderImageRepeat = [v.repeat.horizontal, v.repeat.vertical];
      return o;
    // masks: `url(#id)` (an SVG <mask>, read by SVG content) or mask layers like background layers (alpha masks:
    // gradients and url() images with their size, position, repeat, origin and clip), drawn by the runtimes' box views
    case 'mask': case 'mask-image': {
      const layers = (Array.isArray(v) ? v : [v]) as Ast[];
      const images = layers.map((l: Ast) => (p === 'mask' ? l.image : l));
      if (images.length === 1 && images[0]?.type === 'url' && images[0].value.url.startsWith('#')) { o.mask = `url(${images[0].value.url})`; return o; }
      // SVG <mask> references among other layers (`url(#m), url(a.svg)`, CSS Masking 1 §7.1) stay in the list: each
      // runtime draws the referenced mask's coverage over the box as that layer's image (NNBackgroundImages, NNBox.maskLayers)
      if (p === 'mask' && images.length === 1 && images[0]?.type === 'none') o.mask = 'none';
      const text = typedText(cx, { property: 'background-image', value: images }, scheme);
      o.maskImage = text && text !== 'none' ? { $css: text } : 'none';
      if (p === 'mask') {
        o.maskSize = layers.map((l: Ast) => bgSize(cx, l.size));
        o.maskPosition = layers.map((l: Ast) => bgPosition(cx, l.position.x, l.position.y));
        o.maskRepeat = layers.map((l: Ast) => [l.repeat.x, l.repeat.y]);
        o.maskOrigin = layers.map((l: Ast) => maskBox(l.origin));
        o.maskClip = layers.map((l: Ast) => maskBox(l.clip));
        Object.assign(o, maskModes(layers.map((l: Ast) => l.mode), layers.map((l: Ast) => l.composite)));
      }
      return o;
    }
    case 'mask-size': o.maskSize = v.map((x: Ast) => bgSize(cx, x)); return o;
    case 'mask-position': o.maskPosition = v.map((q: Ast) => bgPosition(cx, q.x, q.y)); return o;
    case 'mask-repeat': o.maskRepeat = v.map((r: Ast) => [r.x, r.y]); return o;
    case 'mask-origin': o.maskOrigin = v.map(maskBox); return o;
    case 'mask-clip': o.maskClip = v.map(maskBox); return o;
    case 'mask-mode': return Object.assign(o, maskModes(v, null));
    case 'mask-composite': return Object.assign(o, maskModes(null, v));
    case 'marker': case 'marker-start': case 'marker-mid': case 'marker-end': {
      const ref = v.type === 'url' ? `url(${v.value.url})` : 'none';
      for (const k of p === 'marker' ? ['markerStart', 'markerMid', 'markerEnd'] : [camel(p)]) o[k] = ref;
      return o;
    }
    // scroll snap: the snapport's padding (`scroll-px-4`)
    case 'scroll-padding': { const s: Props = {}; sides(s, 'scrollPadding', '', v, L); return Object.assign(o, s); }
    case 'scroll-padding-inline': o.scrollPaddingLeft = L(v.inlineStart); o.scrollPaddingRight = L(v.inlineEnd); return o;
    case 'scroll-padding-block': o.scrollPaddingTop = L(v.blockStart); o.scrollPaddingBottom = L(v.blockEnd); return o;
    case 'scroll-padding-top': case 'scroll-padding-right': case 'scroll-padding-bottom': case 'scroll-padding-left': o[camel(p)] = L(v); return o;
    case 'scroll-padding-inline-start': o.scrollPaddingLeft = L(v); return o;
    case 'scroll-padding-inline-end': o.scrollPaddingRight = L(v); return o;
    case 'scroll-padding-block-start': o.scrollPaddingTop = L(v); return o;
    case 'scroll-padding-block-end': o.scrollPaddingBottom = L(v); return o;
    // a scroll's target area outsets (`scroll-mt-20`: a fragment's heading below a sticky header)
    case 'scroll-margin': { const s: Props = {}; sides(s, 'scrollMargin', '', v, L); return Object.assign(o, s); }
    case 'scroll-margin-inline': o.scrollMarginLeft = L(v.inlineStart); o.scrollMarginRight = L(v.inlineEnd); return o;
    case 'scroll-margin-block': o.scrollMarginTop = L(v.blockStart); o.scrollMarginBottom = L(v.blockEnd); return o;
    case 'scroll-margin-top': case 'scroll-margin-right': case 'scroll-margin-bottom': case 'scroll-margin-left': o[camel(p)] = L(v); return o;
    case 'scroll-margin-inline-start': o.scrollMarginLeft = L(v); return o;
    case 'scroll-margin-inline-end': o.scrollMarginRight = L(v); return o;
    case 'scroll-margin-block-start': o.scrollMarginTop = L(v); return o;
    case 'scroll-margin-block-end': o.scrollMarginBottom = L(v); return o;
    case 'inset-block': o.top = L(v.blockStart); o.bottom = L(v.blockEnd); return o;
    // the block axis is vertical (writing-mode is horizontal-tb natively): Tailwind 4's `inset-bs-*` / `inset-be-*`
    case 'inset-block-start': o.top = L(v); return o;
    case 'inset-block-end': o.bottom = L(v); return o;
    case 'inset-inline-start': o.insetInlineStart = L(v); return o;
    case 'inset-inline-end': o.insetInlineEnd = L(v); return o;
    case 'inset': {
      const s: Props = {};
      sides(s, '', '', v, L);
      if ('' in s) o.top = o.right = o.bottom = o.left = s[''];
      else for (const k of ['Top', 'Right', 'Bottom', 'Left']) if (k in s) o[k.toLowerCase()] = s[k];
      return o;
    }
    case 'position': o.position = v.type; return o;
    case 'z-index': o.zIndex = v.type === 'integer' ? v.value : 'auto'; return o; // auto is not 0: no stacking context
    case 'box-sizing': o.boxSizing = v; return o;
    // a number; `auto` (it resets a ratio of an earlier rule: `aspect-video md:aspect-auto`); `auto <ratio>` as
    // `['auto', r]`, which no layout site reads: the runtimes' style pass resolves it per element (NNAutoRatio)
    // (a degenerate ratio, `1 / 0`, behaves as `auto`: Sizing 4 §5.1). Unrounded, as the runtimes' inline styles: 16 / 9
    // rounded to 1.7778 made a 160 px `aspect-video` box 89.9989 px high, every box below it off the pixel grid
    case 'aspect-ratio': {
      const r = v.ratio && v.ratio[0] > 0 && v.ratio[1] > 0 ? v.ratio[0] / v.ratio[1] : null;
      o.aspectRatio = r === null ? 'auto' : v.auto ? ['auto', r] : r;
      return o;
    }
    case 'overflow': if (v.x === v.y) o.overflow = v.x; else { o.overflowX = v.x; o.overflowY = v.y; } return o;
    case 'overflow-x': case 'overflow-y': o[camel(p)] = v; return o;
    case 'visibility': o.visibility = v; return o;
    case 'direction': o.direction = v; return o; // ltr | rtl: inline base direction (NNYoga, NNInlineContent)
    // tables: spacing between cells (separated borders), vertical alignment inside cells
    case 'border-spacing': o.borderSpacingX = L(v[0]); o.borderSpacingY = L(v[1] ?? v[0]); return o;
    // keywords (tables, inline text: sub, super, middle, text-top…) or a length / percentage of the line height
    case 'vertical-align': o.verticalAlign = v.type === 'keyword' ? v.value : L(v.value) ?? 'baseline'; return o;
    // list markers (list items): a counter style name or a string (kept JSON-quoted), outside or inside
    case 'list-style-type': o.listStyleType = listStyleType(v); return o;
    case 'list-style-position': o.listStylePosition = v; return o;
    case 'list-style':
      o.listStyleType = listStyleType(v.listStyleType);
      o.listStylePosition = v.position;
      o.listStyleImage = borderImageSource(cx, v.image, scheme); // image text, read like a background layer
      return o;
    case 'list-style-image': o.listStyleImage = borderImageSource(cx, v, scheme); return o;
    // text layout
    // `hanging` inverts which lines are indented (CSS Text 3 §8.1): textIndentLines, set with every text-indent so the
    // cascade and inheritance reset it; `each-line` (lines after a forced break too) is not built
    case 'text-indent':
      if (v.eachLine) cx.warn('property', 'text-indent each-line not supported', at);
      o.textIndent = L(v.value); o.textIndentLines = v.hanging ? 'hanging' : 'normal'; return o;
    case 'word-break': o.wordBreak = v; return o;
    case 'overflow-wrap': case 'word-wrap': o.overflowWrap = v; return o;
    case 'hyphens': o.hyphens = v; return o;
    // container queries: the element's size answers @container conditions and cq* units of its descendants
    case 'container-type': o.containerType = v; return o;
    case 'container-name': o.containerName = containerName(v); return o;
    case 'container': o.containerType = v.containerType; o.containerName = containerName(v.name); return o;
    case 'opacity': o.opacity = round(v); return o;
    case 'pointer-events': o.pointerEvents = v; return o;
    // view transitions (CSS View Transitions 1 §5, 2 §3.2): the name an element is captured with and its classes, as text
    // (`none`, `auto`, `match-element` or an ident; `none` or idents joined by spaces): Render/NNViewTransition
    case 'view-transition-name': o.viewTransitionName = String(v); return o;
    case 'view-transition-class': o.viewTransitionClass = Array.isArray(v) ? (v.length ? v.join(' ') : 'none') : String(v); return o;
    // borders: per-side widths, styles and colors (`borderStyle` sets the four sides' styles)
    case 'border': case 'border-top': case 'border-right': case 'border-bottom': case 'border-left': {
      const side = p === 'border' ? '' : cap(p.slice(7));
      o[`border${side}Width`] = borderWidth(v.width); o[`border${side}Style`] = v.style; o[`border${side}Color`] = C(v.color);
      // `border` also resets border-image (Backgrounds 3 §4.4): preflight's `*{border:0 solid}` drops the UA's themed
      // control frame (ua.ts), as an author `border: 1px solid …` does
      if (p === 'border') o.borderImageSource = 'none';
      return o;
    }
    case 'border-width': sides(o, 'border', 'Width', v, borderWidth); return o;
    case 'border-top-width': case 'border-right-width': case 'border-bottom-width': case 'border-left-width': o[camel(p)] = borderWidth(v); return o;
    case 'border-top-style': case 'border-right-style': case 'border-bottom-style': case 'border-left-style': o[camel(p)] = v; return o;
    case 'border-style':
      if (new Set([v.top, v.right, v.bottom, v.left]).size > 1) sides(o, 'border', 'Style', v, (x: Ast) => x);
      else o.borderStyle = v.top;
      return o;
    case 'border-color': sides(o, 'border', 'Color', v, C); return o;
    case 'border-top-color': case 'border-right-color': case 'border-bottom-color': case 'border-left-color': o[camel(p)] = C(v); return o;
    case 'border-radius': {
      const corner = radius;
      const r = [corner(v.topLeft), corner(v.topRight), corner(v.bottomRight), corner(v.bottomLeft)];
      if (r.every((x) => JSON.stringify(x) === JSON.stringify(r[0]))) o.borderRadius = r[0];
      else [o.borderTopLeftRadius, o.borderTopRightRadius, o.borderBottomRightRadius, o.borderBottomLeftRadius] = r;
      return o;
    }
    case 'border-top-left-radius': case 'border-top-right-radius': case 'border-bottom-left-radius': case 'border-bottom-right-radius': o[camel(p)] = radius(v); return o;
    // the logical corners (horizontal-tb): logical keys, mapped by the box's direction as the inline sides
    case 'border-start-start-radius': o.borderStartStartRadius = radius(v); return o;
    case 'border-start-end-radius': o.borderStartEndRadius = radius(v); return o;
    case 'border-end-start-radius': o.borderEndStartRadius = radius(v); return o;
    case 'border-end-end-radius': o.borderEndEndRadius = radius(v); return o;
    // backgrounds / colors
    case 'background-color': o.backgroundColor = C(v); return o;
    case 'background': {
      o.backgroundColor = C(v[v.length - 1].color);
      const images = typedText(cx, { property: 'background-image', value: v.map((l: Ast) => l.image) }, scheme);
      if (images && images !== 'none') {
        // the shorthand sets every layer's longhands (their initial values when left out)
        o.backgroundImage = { $css: images };
        o.backgroundSize = v.map((l: Ast) => bgSize(cx, l.size));
        o.backgroundPosition = v.map((l: Ast) => bgPosition(cx, l.position.x, l.position.y));
        o.backgroundRepeat = v.map((l: Ast) => [l.repeat.x, l.repeat.y]);
        o.backgroundOrigin = v.map((l: Ast) => l.origin);
        o.backgroundClip = v.map((l: Ast) => l.clip);
        // fixed: against the viewport (Backgrounds 3 §3.5); local (the scroll container's content) is drawn as scroll
        o.backgroundAttachment = v.map((l: Ast) => l.attachment === 'fixed' ? 'fixed' : 'scroll');
        if (v.some((l: Ast) => l.attachment === 'local')) cx.warn('background', 'background-attachment: local not supported (scroll used)', at);
      } else {
        // a colour alone resets the image and the boxes too (a minifier's `background:#0f0 padding-box content-box`
        // for `background: lime; background-clip: content-box`; a shorthand after a `background-clip` rule)
        o.backgroundImage = 'none';
        o.backgroundOrigin = v.map((l: Ast) => l.origin);
        o.backgroundClip = v.map((l: Ast) => l.clip);
      }
      return o;
    }
    // per layer: tile size, position ([x%, x px, y%, y px]), repeat ([x, y]), painting and positioning boxes
    case 'background-size': { // a negative size is invalid (Backgrounds 3 §3.9): the declaration is dropped
      const sizes = v.map((x: Ast) => bgSize(cx, x));
      if (!sizes.some((z: unknown) => Array.isArray(z) && z.some((c) => typeof c === 'number' ? c < 0 : /^-/.test(String(c))))) o.backgroundSize = sizes;
      return o;
    }
    case 'background-position': o.backgroundPosition = v.map((p: Ast) => bgPosition(cx, p.x, p.y)); return o;
    case 'background-repeat': o.backgroundRepeat = v.map((r: Ast) => [r.x, r.y]); return o;
    case 'background-clip': // `text` (gradient text, `bg-clip-text text-transparent`): the runtimes mask a text box's background by its glyphs
      o.backgroundClip = v; return o;
    case 'background-origin': o.backgroundOrigin = v; return o;
    case 'background-attachment': // fixed: against the viewport (Backgrounds 3 §3.5); local is drawn as scroll
      o.backgroundAttachment = v.map((a: string) => a === 'fixed' ? 'fixed' : 'scroll');
      if (v.some((a: string) => a === 'local')) cx.warn('background', 'background-attachment: local not supported (scroll used)', at);
      return o;
    case 'color': o.color = C(v); return o;
    // form controls: native drawing (appearance), checkbox/radio tint, text cursor
    case 'appearance': o.appearance = v; return o;
    case 'accent-color': case 'caret-color': o[camel(p)] = v.type === 'auto' ? 'auto' : C(v.value); return o;
    // text
    case 'font-family': o.fontFamily = resolveFontFamily(cx, v); return o;
    case 'font-size':
      if (v.type === 'length') o.fontSize = L(v.value);
      else if (v.type === 'absolute') o.fontSize = round(ABSOLUTE_FONT_SIZES[v.value]);
      else if (v.type === 'relative') o.fontSize = v.value === 'smaller' ? '0.8333em' : '1.2em';
      return o;
    case 'font-weight': o.fontWeight = fontWeight(v); return o;
    case 'font-style': o.fontStyle = v.type; return o;
    case 'font-stretch': { const n = fontStretch(v); if (n != null) o.fontStretch = n; return o; }
    case 'font-variant-caps': o.fontVariantCaps = v; return o;
    // emphasis marks over (or under) each character: the mark, its color (currentColor: the text's), its side
    case 'text-emphasis-style': o.textEmphasisStyle = emphasisMark(v); return o;
    case 'text-emphasis-color': o.textEmphasisColor = C(v); return o;
    case 'text-emphasis': o.textEmphasisStyle = emphasisMark(v.style); o.textEmphasisColor = C(v.color); return o;
    case 'text-emphasis-position': o.textEmphasisPosition = v.vertical; return o;
    case 'font':
      o.fontFamily = resolveFontFamily(cx, v.family);
      o.fontSize = v.size.type === 'length' ? L(v.size.value) : 16;
      o.fontWeight = fontWeight(v.weight);
      o.fontStyle = v.style.type;
      // the shorthand resets the font-variant longhands and font-kerning (CSS Fonts 4 §2.8); it can only name small-caps
      for (const n of Object.keys(FONT_VARIANTS)) o[camel(n)] = 'normal';
      o.fontVariantCaps = v.variantCaps === 'small-caps' ? 'small-caps' : 'normal';
      o.fontKerning = 'auto';
      o.fontStretch = fontStretch(v.stretch) ?? 100; // it sets font-stretch (keywords only) and resets font-size-adjust
      o.fontSizeAdjust = 'none';
      o.fontVariantAlternates = 'normal';
      o.fontVariantEmoji = 'normal';
      o.lineHeight = v.lineHeight.type === 'number' ? String(round(v.lineHeight.value)) : v.lineHeight.type === 'normal' ? 'normal' : L(v.lineHeight.value);
      return o;
    case 'line-height': o.lineHeight = v.type === 'number' ? String(round(v.value)) : v.type === 'normal' ? 'normal' : L(v.value); return o;
    case 'letter-spacing': o.letterSpacing = v.type === 'normal' ? 'normal' : L(v.value); return o;
    // extra space after each word-separator character (U+0020, U+00A0…), on top of letter-spacing (CSS Text 3 §8.1)
    case 'word-spacing': o.wordSpacing = v.type === 'normal' ? 'normal' : L(v.value); return o;
    // tab stops (CSS Text 3 §4.2): a count of spaces as line-height's multiplier text ("4"), or a length
    case 'tab-size': o.tabSize = v.type === 'number' ? String(round(v.value)) : L(v.value); return o;
    case 'text-align': o.textAlign = v; return o;
    // the alignment of a block's last line and of lines before a forced break (CSS Text 3 §6.3), and what justification
    // expands (§6.4: auto, none, inter-word, inter-character), both inherited
    case 'text-align-last': o.textAlignLast = v; return o;
    // the color schemes the element can be rendered in (CSS Color Adjust 1 §2.1), inherited: light-dark() and the system
    // colors resolve against its used scheme (NNStyleResolver); `only` (forced darkening) does not apply natively
    case 'color-scheme': o.colorScheme = v.light && v.dark ? 'light dark' : v.dark ? 'dark' : v.light ? 'light' : 'normal'; return o;
    case 'text-justify': o.textJustify = v; return o;
    // line breaking rules (CSS Text 3 §5.3), inherited: `anywhere` breaks between any two typographic letter units (no
    // hanging spaces), strict/loose CJK classes; `auto` and `normal` as UAX #14 (NNTextLayout)
    case 'line-break': o.lineBreak = v; return o;
    // how an inline box's fragments are decorated (CSS Fragmentation 3 §5.4, `-webkit-` in Tailwind's
    // `box-decoration-clone`): `slice` (one box cut at the line breaks) or `clone` (each fragment wrapped on its own)
    case 'box-decoration-break': o.boxDecorationBreak = v === 'clone' ? 'clone' : 'slice'; return o;
    // whether underlines and overlines skip the glyphs' ink (CSS Text Decoration 4 §2.6; `auto` gaps as Blink), inherited
    case 'text-decoration-skip-ink': o.textDecorationSkipInk = v === 'none' ? 'none' : 'auto'; return o;
    case 'text-transform': o.textTransform = v.case; return o;
    case 'white-space': o.whiteSpace = v; return o;
    case 'text-overflow': o.textOverflow = v; return o;
    // text-decoration is not inherited in CSS but propagates to inline descendants (the runtime's text runs). A shorthand
    // sets every longhand, the ones it leaves out to their initial values (CSS Cascade 5 §1.2, Text Decoration 4 §2.5:
    // line, style, color, thickness): `text-decoration: underline` over a rule's `text-decoration-thickness: 20px` draws
    // the auto thickness (WPT clip-text-text-decorations), and `underline 3px` keeps its 3px
    case 'text-decoration':
      o.textDecorationLine = textDecorationLine(v.line);
      o.textDecorationStyle = v.style ?? 'solid'; // `underline dotted` (abbr[title])
      o.textDecorationColor = v.color ? C(v.color) : 'currentColor';
      o.textDecorationThickness = decorationThickness(v.thickness);
      return o;
    case 'text-decoration-line': o.textDecorationLine = textDecorationLine(v); return o;
    case 'text-decoration-color': o.textDecorationColor = C(v); return o;
    case 'text-decoration-style': o.textDecorationStyle = v; return o;
    // `from-font`: the font's underline thickness (NNTextDecoration.lineThickness)
    case 'text-decoration-thickness': o.textDecorationThickness = decorationThickness(v); return o;
    case 'outline': o.outlineWidth = borderWidth(v.width); o.outlineStyle = v.style.type === 'auto' ? 'auto' : v.style.value; o.outlineColor = C(v.color); return o;
    case 'outline-width': o.outlineWidth = borderWidth(v); return o;
    case 'outline-style': o.outlineStyle = v.type === 'auto' ? 'auto' : v.value; return o;
    case 'outline-color': o.outlineColor = C(v); return o;
    // motion
    // transitions: one entry per transitioned property; the timings are one value when every entry has the same, else
    // lists matched to transition-property by index (repeated as in CSS; the runtimes' NNLayoutAnimations.transitionTimings)
    case 'transition-property':
      if (v.length === 1 && WIDE_KEYWORDS.has(v[0].property)) return wideKeyword(o, 'transition-property', v[0].property);
      // custom properties as written (case-sensitive): the runtimes transition the registered `<color>` / `<length>` ones
      // (StyleTable.syntax: Tailwind 4's `--tw-gradient-from/via/to` in `transition` / `transition-colors`)
      o.transitionProperty = v.map((x: Ast) => transitionName(x.property)); return o;
    case 'transition-duration': o.transitionDuration = oneOrList(v.map(seconds)); return o;
    case 'transition-delay': o.transitionDelay = oneOrList(v.map(seconds)); return o;
    case 'transition-timing-function': o.transitionTimingFunction = oneOrList(v.map(timing)); return o;
    case 'transition': {
      if (v.length === 1 && WIDE_KEYWORDS.has(v[0].property?.property)) {
        for (const k of ['transition-property', 'transition-duration', 'transition-timing-function', 'transition-delay', 'transition-behavior']) wideKeyword(o, k, v[0].property.property);
        return o;
      }
      // the shorthand resets transition-behavior too: written only in sheets that use the property (cx.behaviors)
      if (cx.behaviors) o.transitionBehavior = 'normal';
      o.transitionProperty = v.map((x: Ast) => transitionName(x.property.property));
      o.transitionDuration = oneOrList(v.map((x: Ast) => seconds(x.duration)));
      o.transitionTimingFunction = oneOrList(v.map((x: Ast) => timing(x.timingFunction)));
      o.transitionDelay = oneOrList(v.map((x: Ast) => seconds(x.delay))); // the shorthand sets (resets) the delay too
      // one timing for all: the property list without repeats, as before per-transition timings
      if (!Array.isArray(o.transitionDuration) && !Array.isArray(o.transitionDelay) && !isTimingList(o.transitionTimingFunction))
        o.transitionProperty = [...new Set(o.transitionProperty as string[])];
      return o;
    }
    case 'transform-origin': {
      // `left top 5px`: lightningcss 1.32 reads the z (Transforms 2 §6.1) as the y keyword's offset
      if (v.x?.type === 'side' && !v.x.offset && v.y?.type === 'side' && v.y.offset) {
        const z = len(cx, v.y.offset.value ?? v.y.offset);
        o.transformOrigin = [originAxis(cx, v.x), originAxis(cx, { ...v.y, offset: null })];
        if (typeof z === 'number' && z !== 0) (o.transformOrigin as unknown[]).push(z);
        return o;
      }
      o.transformOrigin = [originAxis(cx, v.x), originAxis(cx, v.y)]; return o;
    }
    // 3D transforms (Transforms 2 §6): the runtimes' NNTransform
    case 'perspective': o.perspective = v.type === 'none' ? 'none' : L(v.value); return o;
    case 'perspective-origin': o.perspectiveOrigin = [originAxis(cx, v.x), originAxis(cx, v.y)]; return o;
    case 'backface-visibility': o.backfaceVisibility = v; return o;
    case 'transform-style': o.transformStyle = v === 'preserve3d' ? 'preserve-3d' : v; return o;
    case 'mix-blend-mode': o.mixBlendMode = v; return o;
    // animations: one list per longhand (comma-separated animations), matched by index at runtime
    case 'animation':
      o.animationName = v.map((a: Ast) => animationName(a.name));
      o.animationDuration = v.map((a: Ast) => seconds(a.duration));
      o.animationTimingFunction = v.map((a: Ast) => timing(a.timingFunction));
      o.animationDelay = v.map((a: Ast) => seconds(a.delay));
      o.animationIterationCount = v.map((a: Ast) => iterations(a.iterationCount));
      o.animationDirection = v.map((a: Ast) => a.direction);
      o.animationFillMode = v.map((a: Ast) => a.fillMode);
      o.animationPlayState = v.map((a: Ast) => a.playState ?? 'running');
      // the shorthand resets animation-timeline (CSS Animations 2 §3): written only in sheets that use it (cx.timelines)
      if (cx.timelines) o.animationTimeline = v.map((a: Ast) => scrollTimeline(cx, a.timeline, at));
      return o;
    case 'animation-name': o.animationName = v.map(animationName); return o;
    case 'animation-duration': o.animationDuration = v.map(seconds); return o;
    case 'animation-timing-function': o.animationTimingFunction = v.map(timing); return o;
    case 'animation-delay': o.animationDelay = v.map(seconds); return o;
    case 'animation-iteration-count': o.animationIterationCount = v.map(iterations); return o;
    case 'animation-direction': o.animationDirection = v; return o;
    case 'animation-fill-mode': o.animationFillMode = v; return o;
    case 'animation-play-state': o.animationPlayState = v; return o;
    // scroll-driven animations (Scroll-driven Animations 1): `scroll(<scroller> <axis>)`, `view(<axis> <inset>)` or a
    // named `scroll-timeline` / `view-timeline` per animation, and the part of its timeline each plays over (px, % of the
    // timeline, a named range `entry 10%`). The runtimes drive them from the scroller's offset on the UI thread
    // (NNAnimations' scroll timelines)
    case 'animation-timeline': o.animationTimeline = v.map((t: Ast) => scrollTimeline(cx, t, at)); return o;
    case 'animation-range':
      o.animationRangeStart = v.map((r: Ast) => rangeEdge(cx, r.start, at));
      o.animationRangeEnd = v.map((r: Ast) => rangeEdge(cx, r.end, at));
      return o;
    case 'animation-range-start': o.animationRangeStart = v.map((r: Ast) => rangeEdge(cx, r, at)); return o;
    case 'animation-range-end': o.animationRangeEnd = v.map((r: Ast) => rangeEdge(cx, r, at)); return o;
    // `-webkit-box-orient` as lightningcss types it (the unparsed spelling: the custom branch above)
    case 'box-orient':
      if (v === 'vertical' || v === 'block-axis') o.boxOrient = 'vertical';
      else if (v === 'horizontal' || v === 'inline-axis') o.boxOrient = 'horizontal';
      else cx.warn('property', `unsupported property ${name}: ${JSON.stringify(v)}`, at);
      return o;
    default:
      if (otherEngine(name)) { cx.ignored(name); return o; }
      cx.warn('property', `unsupported property ${name}`, at);
      return o;
  }
}

/** `border-image-source` as image text (`{ $css }`, parsed like a background layer by the runtimes) or `none`. */
function borderImageSource(cx: Conversion, v: Ast, scheme: Scheme): unknown {
  if (!v || v.type === 'none') return 'none';
  const text = typedText(cx, { property: 'background-image', value: [v] }, scheme);
  return text && text !== 'none' ? { $css: text } : 'none';
}

/** `border-image-slice`: [t, r, b, l] (numbers, "N%"), then "fill". */
function borderImageSlice(v: Ast): unknown[] {
  const out: unknown[] = v.offsets.map((x: Ast) => (x.type === 'percentage' ? `${round(x.value * 100)}%` : round(x.value)));
  return v.fill ? [...out, 'fill'] : out;
}

/** A `border-image-width`/`-outset` item: a `<number>` as "<n>x" (a multiple of the border width), px, "N%", auto. */
function borderImageLength(cx: Conversion, x: Ast): unknown {
  if (x.type === 'number') return `${round(x.value)}x`;
  if (x.type === 'auto') return 'auto';
  return len(cx, x.value) ?? 0;
}

/** `conic-gradient(…)` / `repeating-conic-gradient(…)` with each colour stop's unitless `0` position as `0deg` (the
 *  prelude's `from` / `at` / `in` part, whose `at 0 0` is a position, is kept). */
function conicZeroStops(text: string): string {
  return text.replace(/((?:repeating-)?conic-gradient)\(/gi, '\u0000$1(').split('\u0000').map((part, k) => {
    if (k === 0) return part;
    const open = part.indexOf('(');
    let depth = 0, end = part.length;
    for (let i = open; i < part.length; i++) {
      if (part[i] === '(') depth++;
      else if (part[i] === ')' && --depth === 0) { end = i; break; }
    }
    const args = splitTop(part.slice(open + 1, end)).map((a, i) =>
      i === 0 && /^\s*(from|at|in)\b/i.test(a) ? a : topLevelWords(a).map((w) => (w === '0' ? '0deg' : w)).join(' '));
    return part.slice(0, open + 1) + args.join(',') + part.slice(end);
  }).join('');
}

/** A value's space-separated words, functions kept whole (`rgb(255 0 0 / 0.5) 0 0` → three). */
function topLevelWords(text: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = '';
  for (const c of text.trim()) {
    if (c === '(') depth++; else if (c === ')') depth--;
    if (/\s/.test(c) && depth === 0) { if (cur) out.push(cur); cur = ''; } else cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

/** One `background-size` item: `auto`, `cover`, `contain` or `[w, h]` (px, "N%", "auto"). */
function bgSize(cx: Conversion, x: Ast): unknown {
  if (x.type === 'cover' || x.type === 'contain') return x.type;
  const side = (s: Ast) => (s?.type === 'auto' || !s ? 'auto' : len(cx, s.value) ?? 'auto');
  const w = side(x.width), h = side(x.height);
  return w === 'auto' && h === 'auto' ? 'auto' : [w, h];
}

/** `object-position` as one `[x%, x px, y%, y px]` (the runtimes' NNCSSText.backgroundPosition, for inline styles and
 *  var()s): keywords, offsets after edge keywords (the 4-value syntax), lengths and percentages; null when not that. */
function objectPosition(cx: Conversion, txt: string): (number | string)[] | null {
  const words = txt.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const edges: Record<string, [number, number]> = { left: [0, 0], right: [0, 100], top: [1, 0], bottom: [1, 100], center: [-1, 50] };
  const offset = (w: string): [number, number | string] | null => {
    const m = /^(-?(?:\d+\.?\d*|\.\d+))([a-z%]*)$/.exec(w);
    if (!m) return null;
    if (m[2] === '%') return [+m[1], 0];
    const px = dim(cx, { unit: m[2] || 'px', value: +m[1] });
    // a font-relative / viewport offset (`2ch`): computed by the runtimes, as background-position's (bgPosition)
    return typeof px === 'number' ? [0, px] : typeof px === 'string' && isRuntimeTerm(px) ? [0, px] : null;
  };
  // a <position> (CSS Values 4 §9.3): 1, 2 or 4 words; the 3-value form is background-position's only
  if (!words.length || words.length === 3 || words.length > 4) return null;
  type Axis = [number, number | string];
  const axes: (Axis | null)[] = [null, null];
  const free: Axis[] = [];
  for (let i = 0; i < words.length; i++) {
    const e = edges[words[i]];
    if (e) {
      let a: Axis = [e[1], 0];
      const o = e[0] >= 0 && words.length > 2 && i + 1 < words.length ? offset(words[i + 1]) : null;
      if (o) { a = e[1] === 100 ? [100 - o[0], negateOffset(o[1])] : o; i++; }
      if (e[0] >= 0 && !axes[e[0]]) axes[e[0]] = a; else free.push(a);
    } else {
      const o = offset(words[i]);
      if (!o) return null;
      free.push(o);
    }
  }
  for (const a of free) { if (!axes[0]) axes[0] = a; else if (!axes[1]) axes[1] = a; else return null; }
  const [x, y]: Axis[] = [axes[0] ?? [50, 0], axes[1] ?? [50, 0]];
  return [x[0], x[1], y[0], y[1]].map((n) => (typeof n === 'number' ? round(n) : n));
}

/** One `background-position` as `[x%, x px, y%, y px]`: keywords, lengths, percentages and edge offsets folded in; an
 *  offset in a unit the runtimes compute per element (`7ch`, `2em`, `1lh`, `10vw`, `calc(1px + 2ch)`: CSS Values 4 §6
 *  font-relative lengths of the element's font) stays text, computed by the runtimes' NNStyleResolver.listResolved. */
function bgPosition(cx: Conversion, x: Ast, y: Ast): (number | string)[] {
  const axis = (p: Ast, start: string): [number, number | string] => {
    const parts = (l: Ast): [number, number | string] => {
      const r = len(cx, l);
      const pos = typeof r === 'string' || typeof r === 'number' ? positionOffset(r) : null;
      if (!pos) { cx.warn('background', `background-position ${r} not supported (0 used)`); return [0, 0]; }
      return pos;
    };
    if (!p || p.type === 'center') return [50, 0];
    if (p.type === 'length') return parts(p.value);
    const [pct, px] = p.offset ? parts(p.offset) : [0, 0];
    return p.side === start ? [pct, px] : [100 - pct, negateOffset(px)];
  };
  return [...axis(x, 'left'), ...axis(y, 'top')];
}

/** A position's length as `[percent, offset]`: px as a number, the units the runtimes compute as text (a lone term, or
 *  `calc(…)` of px and such terms); null when not that. */
function positionOffset(r: number | string): [number, number | string] | null {
  if (typeof r === 'number') return [0, r];
  const pct = /^(-?[\d.]+)%$/.exec(r);
  if (pct) return [+pct[1], 0];
  if (isRuntimeTerm(r)) return [0, r];
  const m = /^calc\((.*)\)$/.exec(r);
  if (!m) return null;
  let percent = 0, px = 0;
  const rest: string[] = [];
  for (const t of m[1].split(' + ')) {
    const n = /^(-?[\d.]+)(%|px)$/.exec(t);
    if (n) { if (n[2] === '%') percent += +n[1]; else px += +n[1]; } else if (isRuntimeTerm(t)) rest.push(t); else return null;
  }
  if (!rest.length) return [round(percent), round(px)];
  const terms = px ? [`${round(px)}px`, ...rest] : rest;
  return [round(percent), terms.length === 1 ? terms[0] : `calc(${terms.join(' + ')})`];
}

/** An offset measured from the far edge (`right 2ch`): negated, term by term in a calc(). */
function negateOffset(o: number | string): number | string {
  if (typeof o === 'number') return o === 0 ? 0 : -o;
  const neg = (t: string) => (t.startsWith('-') ? t.slice(1) : `-${t}`);
  const m = /^calc\((.*)\)$/.exec(o);
  return m ? `calc(${m[1].split(' + ').map(neg).join(' + ')})` : neg(o);
}

/** `content`: `none`/`normal`; one string, JSON-quoted (`"\"→\""`, as ::marker always had it); else a list of parts
 *  (styles.md §4): JSON-quoted strings, `["attr", name]` (`["attr", name, fallback (JSON-quoted)]`), `["counter", name, style]`, `["counters", name, separator
 *  (JSON-quoted), style]`, `open-quote`/`close-quote`/`no-open-quote`/`no-close-quote`, `["url", address]` (url(), an
 *  image-set()'s first image). Alternative text after `/` is dropped; gradients are not supported (warned). The runtime parses the same shapes from template text
 *  (NNCSSText.content: Tailwind's `content: var(--tw-content)`). */
function contentValue(cx: Conversion, tokens: Ast[], txt: string, at: string): unknown | undefined {
  if (txt === 'none' || txt === 'normal') return txt;
  const parts: unknown[] = [];
  for (const t of tokens) {
    if (t.type === 'token') {
      const k = t.value;
      if (k.type === 'white-space' || k.type === 'comment') continue;
      if (k.type === 'string') { parts.push(JSON.stringify(k.value)); continue; }
      if (k.type === 'delim' && k.value === '/') break; // alternative text (for assistive technology)
      if (k.type === 'ident' && /^(no-)?(open|close)-quote$/.test(k.value)) { parts.push(k.value); continue; }
    } else if (t.type === 'url') { parts.push(['url', t.value.url]); continue; // an image (an anonymous inline replaced box)
    } else if (t.type === 'function' && ['image-set', '-webkit-image-set'].includes(t.value.name)) {
      // its first image (the runtimes draw at the device's scale from any resolution)
      const first = t.value.arguments.find((a: Ast) => a.type === 'url' || (a.type === 'token' && a.value.type === 'string'));
      if (first) { parts.push(['url', first.type === 'url' ? first.value.url : first.value.value]); continue; }
    } else if (t.type === 'function' && ['attr', 'counter', 'counters'].includes(t.value.name)) {
      // (a dashed counter name, `counter(--a)`, arrives as a dashed-ident)
      const args = t.value.arguments.filter((a: Ast) => a.type === 'dashed-ident' || (a.type === 'token' && (a.value.type === 'ident' || a.value.type === 'string')))
        .map((a: Ast) => String(a.type === 'dashed-ident' ? a.value : a.value.value));
      if (t.value.name === 'attr' && args.length) {
        // `attr(name, "fallback")` (CSS Values 5 §7.7, an untyped attr(): its string when the attribute is absent)
        const raw = t.value.arguments.filter((a: Ast) => !(a.type === 'token' && (a.value.type === 'white-space' || a.value.type === 'comment')));
        const fallback = raw.length === 3 && raw[0].type === 'token' && raw[0].value.type === 'ident' && raw[1].type === 'token' && raw[1].value.type === 'comma'
          && raw[2].type === 'token' && raw[2].value.type === 'string' ? String(raw[2].value.value) : null;
        parts.push(fallback === null ? ['attr', args[0]] : ['attr', args[0], JSON.stringify(fallback)]); continue;
      }
      // a counter's name is a <custom-ident> (not a CSS-wide keyword) other than `none`: an invalid one invalidates the
      // declaration (CSS Lists 3 §4.5; `counter(inherit)`), as browsers drop it
      if (!counterName(args[0])) return undefined;
      if (t.value.name === 'counter' && args.length) { parts.push(['counter', args[0], args[1] ?? 'decimal']); continue; }
      if (t.value.name === 'counters' && args.length >= 2) { parts.push(['counters', args[0], JSON.stringify(args[1]), args[2] ?? 'decimal']); continue; }
    }
    cx.warn('property', `unsupported content: ${txt}`, at);
    return 'normal';
  }
  if (parts.length === 1 && typeof parts[0] === 'string' && parts[0].startsWith('"')) return parts[0];
  return parts.length ? parts : JSON.stringify('');
}

// a <custom-ident> (`--` and `--a` too: dashed idents are custom idents, as Chrome counts them; WPT
// variable-reference-without-whitespace)
const counterName = (name: string | undefined): boolean =>
  !!name && /^(?:-?[A-Za-z_]|--)[\w-]*$/.test(name) && !['none', 'inherit', 'initial', 'unset', 'revert', 'revert-layer', 'default'].includes(name.toLowerCase());

/** `disc`, `decimal`… (predefined counter styles; custom @counter-style names stay names), or a string marker
 *  JSON-quoted (`"→"` → `"\"→\""`) so the runtime tells it from a name. */
function listStyleType(v: Ast): string {
  if (v.type === 'none') return 'none';
  if (v.type === 'string') return JSON.stringify(v.value);
  if (v.type === 'counter-style') return v.value.type === 'predefined' ? v.value.value : v.value.type === 'name' ? String(v.value.value) : 'disc';
  return 'disc';
}

const containerName = (v: Ast): string => (v?.type === 'names' && v.value.length ? v.value.join(' ') : 'none');

function trackSize(cx: Conversion, t: Ast, at: string): unknown {
  const breadth = (b: Ast): unknown => {
    switch (b.type) {
      case 'length': return len(cx, b.value);
      case 'flex': return `${round(b.value)}fr`;
      case 'auto': return 'auto';
      case 'min-content': case 'max-content': return b.type;
    }
    cx.warn('grid', `track breadth ${b.type} not supported`, at);
    return 'auto';
  };
  if (t.type === 'track-breadth') return breadth(t.value);
  if (t.type === 'min-max') return { min: breadth(t.min), max: breadth(t.max) };
  if (t.type === 'fit-content') return { fitContent: len(cx, t.value) }; // min(max-content, max(auto, L)): not minmax(auto, L)
  cx.warn('grid', `track size ${t.type} not supported`, at);
  return 'auto';
}

const MAX_GRID_TRACKS = 10000;

/** Track list with integer repeat() expanded; repeat(auto-fill|auto-fit, …) stays {repeat, tracks}. Line names
 *  (Grid §7.2.2) are {names: […]} entries before the track they precede (the last one after the last track); the names
 *  of one line, from adjacent groups, are one entry. */
function gridTracks(cx: Conversion, v: Ast, at: string): unknown[] {
  if (v.type === 'none') return [];
  if (v.type !== 'track-list') { cx.warn('grid', `grid template ${v.type} not supported`, at); return []; }
  const named = (out: unknown[], names: string[] | undefined) => {
    if (!names?.length) return;
    const last = out[out.length - 1] as { names?: string[] } | undefined;
    if (last?.names) { for (const n of names) if (!last.names.includes(n)) last.names.push(n); } else out.push({ names: [...new Set(names)] });
  };
  const out: unknown[] = [];
  v.items.forEach((item: Ast, i: number) => {
    named(out, v.lineNames[i]);
    if (item.type === 'track-size') { out.push(trackSize(cx, item.value, at)); return; }
    const tracks = item.value.trackSizes.map((t: Ast) => trackSize(cx, t, at)), names: string[][] = item.value.lineNames ?? [];
    const one = (into: unknown[]) => { tracks.forEach((t: unknown, j: number) => { named(into, names[j]); into.push(t); }); named(into, names[tracks.length]); };
    const count = item.value.count;
    // the count capped at the grid engine's 10000 tracks (nn_grid MAX_GRID_TRACKS; Chrome caps at 10^7): repeat(1e20, 1fr)
    // threw RangeError (Invalid array length); the runtimes' NNCSSText caps the same
    if (count.type === 'number') { for (let k = 0; k < Math.min(count.value, MAX_GRID_TRACKS); k++) one(out); return; }
    const inner: unknown[] = [];
    one(inner);
    out.push({ repeat: count.type, tracks: inner });
  });
  named(out, v.lineNames[v.items.length]);
  return out;
}

/** An SVG paint as the runtime reads it: a native color, `none`, `currentColor`, `context-fill`/`context-stroke`, or
 *  `url(#id)` followed by its fallback. null when lightningcss typed something else. */
function svgPaint(v: Ast, C: (c: Ast) => unknown): unknown {
  switch (v?.type) {
    case 'none': return 'none';
    case 'context-fill': case 'context-stroke': return v.type;
    case 'color': return C(v.value);
    case 'url': {
      const back = v.fallback ? svgPaint(v.fallback, C) as string | { p3: number[] } | null : null;
      const text = back == null ? '' : typeof back === 'string' ? ' ' + back : ` color(display-p3 ${back.p3.slice(0, 3).join(' ')} / ${back.p3[3]})`;
      return `url(${v.url.url})${text}`;
    }
    default: return null;
  }
}

/** `stop-color` (lightningcss leaves it untyped): a color token as native color text, `currentColor`, or the text. */
function stopColor(cx: Conversion, tokens: Ast[], txt: string, scheme: Scheme): unknown {
  const color = tokens.find((t: Ast) => t.type === 'color');
  if (color) return nativeColor(cx, color.value, scheme);
  return /^currentcolor$/i.test(txt) ? 'currentColor' : txt;
}

/** A typed basic shape (clip-path) → CSS text with lengths in px (`circle(50% at 10px 20%)`, `inset(1px 2px 3px 4px round
 *  5px 5px 5px 5px / 3px 3px 3px 3px)`, `polygon(evenodd, 0px 0px, 100% 0px, …)`); null: a shape it does not know. */
function clipShapeText(cx: Conversion, shape: Ast): string | null {
  const t = (x: Ast): string => {
    if (x?.type === 'closest-side' || x?.type === 'farthest-side') return x.type;
    const l = len(cx, x?.type === 'length-percentage' ? x.value : x);
    return typeof l === 'number' ? `${l}px` : String(l ?? '0px');
  };
  const pos = (p: Ast, start: string, end: string): string => {
    if (!p || p.type === 'center') return '50%';
    if (p.type === 'length') return t(p.value);
    const off = p.offset ? t(p.offset) : '0%';
    if (p.side === start) return off;
    return off.endsWith('%') && !off.startsWith('calc') ? `${round(100 - parseFloat(off))}%` : `calc(100% - ${off})`;
  };
  const at = (p: Ast) => `at ${pos(p?.x, 'left', 'right')} ${pos(p?.y, 'top', 'bottom')}`;
  const s = shape?.value;
  switch (shape?.type) {
    case 'circle': return `circle(${t(s.radius)} ${at(s.position)})`;
    case 'ellipse': return `ellipse(${t(s.radiusX)} ${t(s.radiusY)} ${at(s.position)})`;
    case 'polygon': return `polygon(${s.fillRule === 'evenodd' ? 'evenodd, ' : ''}${s.points.map((q: Ast) => `${t(q.x)} ${t(q.y)}`).join(', ')})`;
    case 'inset': {
      const r = s.radius, corners = [r.topLeft, r.topRight, r.bottomRight, r.bottomLeft];
      const round_ = corners.some((c: Ast) => c.some((x: Ast) => t(x) !== '0px' && t(x) !== '0%'))
        ? ` round ${corners.map((c: Ast) => t(c[0])).join(' ')} / ${corners.map((c: Ast) => t(c[1])).join(' ')}` : '';
      return `inset(${s.rect.map(t).join(' ')}${round_})`;
    }
  }
  return null;
}

/** A mask layer's box (`mask-origin`, `mask-clip`), SVG boxes kept: SVG content takes them as they are, a CSS box paints
 *  fill-box as its content box and stroke-box and view-box as its border box (Masking 1 §7.1; NNBackgroundTile);
 *  `no-clip` paints unclipped. */
function maskBox(b: Ast): string {
  const box = typeof b === 'string' ? b : b?.type === 'no-clip' ? 'no-clip' : b?.value;
  return box ?? 'border-box';
}

/** `mask-mode` and `mask-composite` (Masking 1 §6.2, §6.7) per layer: the runtimes turn luminance layers into alpha and
 *  composite each layer with the ones below it (match-source is alpha: an image or a gradient). */
function maskModes(modes: string[] | null, composites: string[] | null): Props {
  const o: Props = {};
  if (modes) o.maskMode = modes.map((m) => (m === 'luminance' ? 'luminance' : 'alpha'));
  if (composites) o.maskComposite = composites.map((c) => String(c));
  return o;
}

/** An `animation-timeline` entry: `auto` (time), `none`, a timeline name, `['scroll', scroller, axis]` or
 *  `['view', axis, inset start, inset end]` (each `auto`, px or %). */
function scrollTimeline(cx: Conversion, t: Ast, at: string): unknown {
  if (t == null || t.type === 'auto') return 'auto';
  if (t.type === 'none') return 'none';
  if (t.type === 'dashed-ident') return t.value;
  if (t.type === 'scroll') return ['scroll', t.value?.scroller ?? 'nearest', t.value?.axis ?? 'block'];
  if (t.type === 'view') {
    const [s, e] = (t.value?.inset ?? []).map((i: Ast) => len(cx, i) ?? 'auto');
    return ['view', t.value?.axis ?? 'block', s ?? 'auto', e ?? s ?? 'auto'];
  }
  cx.warn('property', `animation-timeline: ${t.type}() timelines are not supported natively (the animation has no effect)`, at);
  return 'none';
}

/** An `animation-range-start` / `-end` entry: `normal`, a length (px), a percentage of the timeline, or a named range
 *  and its offset (`['entry', '10%']`, px or `calc(% + px)`). */
function rangeEdge(cx: Conversion, r: Ast, at: string): unknown {
  if (r == null || r === 'normal' || r?.type === 'normal') return 'normal';
  if (r.name) {
    if (!/^(cover|contain|entry|exit|entry-crossing|exit-crossing|scroll)$/.test(r.name)) { cx.warn('property', `animation-range: unknown range ${r.name}`, at); return 'normal'; }
    return [r.name, len(cx, r.offset) ?? '0%'];
  }
  return len(cx, r) ?? 'normal';
}
