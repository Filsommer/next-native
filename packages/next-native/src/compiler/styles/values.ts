// Lengths: number = CSS px (== iOS pt); strings carry units the runtime resolves ("50%", "0.9em", "100vh", "auto",
// "none", "env(safe-area-inset-top)", "calc(12px + env(safe-area-inset-bottom))", "env(keyboard-inset-height)", other
// "calc(...)" with a warning).
// Unitless line-height is a numeric string ("1.5").
import { transform } from 'lightningcss';
import type { Ast, Conversion } from './context.ts';
import { RUNTIME_ENV, SENTINEL, SENTINEL_UNITS } from './tokens.ts';

export type Length = number | string | null;

export const round = (x: number) => +x.toFixed(4);
const RUNTIME_UNITS = new Set(['em', 'rem', 'vh', 'vw', 'vmin', 'vmax', 'dvh', 'dvw', 'svh', 'svw', 'lvh', 'lvw', 'ch', 'ex', 'lh', 'rlh', 'cap', 'ic',
  'rch', 'rex', 'rcap', 'ric',
  'cqw', 'cqh', 'cqi', 'cqb', 'cqmin', 'cqmax']);
/** Terms the runtime evaluates inside calc()/max()/min() (NNEnvLength): container query, viewport and font-relative
 *  lengths (`ch`, `ex`, `cap`, `ic` from the element's font, `lh` its line height; `rch` … `rlh` the root element's). */
const RUNTIME_TERM = /^-?[\d.]+(?:cqw|cqh|cqi|cqb|cqmin|cqmax|vh|vw|dvh|dvw|svh|svw|lvh|lvw|vmin|vmax|r?em|r?ch|r?ex|r?cap|r?ic|r?lh)$/;
/** A length term the runtimes compute per element (font-relative, viewport, container query units, env()), as text. */
export const isRuntimeTerm = (o: string): boolean => RUNTIME_TERM.test(o) || ENV_ONLY.test(o);
/** Kept as text, which the runtimes do not resolve: the declaration is dropped there. */
const DROPPED_UNITS = new Set<string>([]);
/** Box lengths (NNProp.boxLengths, also as logical properties): the runtime keeps a sum's percentage apart and NNYoga
 *  resolves it against the containing block (`calc(100% - 4ch)`); corner radii (NNProp.radii) too, against the border
 *  box (NNCorners). */
const BOX_LENGTH = /^(?:(?:min-|max-)?(?:width|height|block-size|inline-size)|top|right|bottom|left|inset(?:-[a-z-]+)?|margin(?:-[a-z-]+)?|padding(?:-[a-z-]+)?|flex-basis|flex|border(?:-[a-z]+)*-radius)$/;

export function dim(cx: Conversion, d: Ast): Length {
  if (d == null) return null;
  const u = d.unit, raw = d.value == null ? Infinity : d.value;
  // calc(infinity*1px) (Tailwind rounded-full) arrives as Infinity, or as 3.40282e38 after minification
  const v = !Number.isFinite(raw) || Math.abs(raw) >= 1e9 ? Math.sign(raw || 1) * 1e9 : raw;
  const side = SENTINEL_UNITS.indexOf(u);
  if (side >= 0 && Math.abs(v) > 1000) {
    if (Math.abs(Math.abs(v) - SENTINEL) < 1e-3) return `${v < 0 ? '-' : ''}env(${RUNTIME_ENV[side]})`;
    cx.warn('env', `env(${RUNTIME_ENV[side]}) multiplied or divided inside calc() is not supported (dropped)`);
    return null;
  }
  switch (u) {
    case 'px': return round(v);
    // (<html>'s own font-size: of the initial size, as `em` there; a table with runtime rem keeps the others: index.ts rootFontSize)
    case 'rem':
      if (cx.rootFontSize) return cx.remRuntime ? `${round(v)}em` : round(v * 16);
      if (!cx.remRuntime) return round(v * cx.rootFontPx);
      break;
    case 'pt': return round((v * 4) / 3);
    case 'pc': return round(v * 16);
    case 'in': return round(v * 96);
    case 'cm': return round((v * 96) / 2.54);
    case 'mm': return round((v * 96) / 25.4);
    case 'q': return round((v * 96) / 101.6);
  }
  if (RUNTIME_UNITS.has(u)) {
    if (DROPPED_UNITS.has(u)) cx.warn('units', `unit ${u} not resolved at runtime (dropped)`);
    return `${round(v)}${u}`;
  }
  cx.warn('units', `unsupported unit ${u}`);
  return null;
}

/** A length term the runtime finishes: env(safe-area-inset-*) or env(keyboard-inset-height), possibly negated, inside
 *  max()/min() too. */
const ENV_ONLY = /^(?:-?env\((?:safe-area|keyboard)-inset-[a-z]+\)|-?(?:max|min)\((?:[-\d.]+px|-?env\((?:safe-area|keyboard)-inset-[a-z]+\)|calc\([^%]*\))(?:, (?:[-\d.]+px|-?env\((?:safe-area|keyboard)-inset-[a-z]+\)|calc\([^%]*\)))*\))$/;

/** Fold a sum of absolute lengths; mixed % and px stays a "calc(…)" string (Yoga has no calc). Sums with
 *  env(safe-area-inset-*) and max()/min() of them stay strings the runtime evaluates ("calc(68px + max(env(…), 12px))"). */
/** `composed`: a composed property's text (templates.ts), whose %/px sums the runtime's NNCSSText keeps as both parts. */
function calcToNative(cx: Conversion, c: Ast, composed = false): Length {
  const terms: { v?: Ast; expr?: string; sign: number }[] = [];
  const flatten = (x: Ast, sign = 1): boolean => {
    if (x.type === 'value') {
      // a `<length>` property's calc() (border-width, letter-spacing, shadows, filters) nests its leaves once more:
      // `{type: 'value', value: {type: 'value', value: {unit, value}}}`, and a nested calc() as `{type: 'calc'}`
      const y = x.value;
      if (y != null && typeof y === 'object' && y.type === 'calc') return flatten(y.value, sign);
      if (y != null && typeof y === 'object' && y.type === 'value' && y.value != null && typeof y.value === 'object') return flatten(y, sign);
      terms.push({ v: y, sign }); return true;
    }
    if (x.type === 'sum') return x.value.every((y: Ast) => flatten(y, sign));
    if (x.type === 'function' && x.value.type === 'calc') return flatten(x.value.value, sign);
    if (x.type === 'function' && x.value.type === 'clamp') { // clamp(a, b, c) = max(a, min(b, c))
      const [a, b, c] = x.value.value as Ast[];
      return flatten({ type: 'function', value: { type: 'max', value: [a, { type: 'function', value: { type: 'min', value: [b, c] } }] } }, sign);
    }
    if (x.type === 'function' && (x.value.type === 'max' || x.value.type === 'min')) {
      const args = (x.value.value as Ast[]).map((a) => calcToNative(cx, a, composed));
      if (!args.length || args.some((a) => a == null)) return false;
      if (args.every((a) => typeof a === 'number')) {
        terms.push({ v: { unit: 'px', value: Math[x.value.type as 'max' | 'min'](...(args as number[])) }, sign });
      } else {
        terms.push({ expr: `${x.value.type}(${args.map((a) => (typeof a === 'number' ? `${a}px` : a)).join(', ')})`, sign });
      }
      return true;
    }
    if (x.type === 'number') { terms.push({ v: { type: 'number', value: x.value }, sign }); return true; }
    return false;
  };
  if (!flatten(c)) {
    cx.warn('calc', `unsupported calc ${JSON.stringify(c).slice(0, 120)}`);
    return null;
  }
  let px = 0, pct = 0;
  const other: string[] = [];
  const negate = (r: string, sign: number) => (sign > 0 ? r : r.startsWith('-') ? r.slice(1) : `-${r}`);
  for (const { v, expr, sign } of terms) {
    if (expr != null) other.push(negate(expr, sign));
    else if (v.type === 'percentage') pct += sign * v.value * 100;
    else if (v.type === 'dimension' || v.unit) {
      const r = dim(cx, v.type === 'dimension' ? v.value : v);
      if (r == null) return null;
      if (typeof r === 'number') px += sign * r; else other.push(negate(String(r), sign));
    } else other.push(JSON.stringify(v));
  }
  if (!other.length && pct === 0) return round(px);
  if (!other.length && px === 0) return `${round(pct)}%`;
  const parts = [pct ? `${round(pct)}%` : '', px ? `${round(px)}px` : '', ...other].filter(Boolean);
  if (pct === 0 && other.every((o) => ENV_ONLY.test(o))) return parts.length === 1 ? parts[0] : `calc(${parts.join(' + ')})`;
  // container query / viewport lengths (with px, inside max()/min() too): finished by the runtime
  const runtimeOnly = (o: string): boolean => RUNTIME_TERM.test(o) || ENV_ONLY.test(o)
    || (/^-?(?:max|min)\(/.test(o) && !o.includes('%') && splitArgs(o.slice(o.indexOf('(') + 1, -1)).every((a) => /^-?[\d.]+px$/.test(a) || runtimeOnly(a)));
  if (pct === 0 && other.every(runtimeOnly)) return parts.length === 1 ? parts[0] : `calc(${parts.join(' + ')})`;
  const s = `calc(${parts.join(' + ')})`;
  // a box length's percentage with px and runtime terms, inside max()/min()/clamp() too (`min(80%, 56ch)`): the runtime
  // keeps the percentages (NNEnvLength) and the layout compares them against the containing block (NNYoga)
  const boxTerm = (o: string): boolean => RUNTIME_TERM.test(o) || /^-?env\(/.test(o) || /^-?[\d.]+(?:px|%)$/.test(o)
    || (/^-?(?:max|min|calc)\(/.test(o) && splitArgs(o.slice(o.indexOf('(') + 1, -1)).every((a) => splitArgs(a.replaceAll(' + ', ', ')).every(boxTerm)));
  if (cx.curProp != null && BOX_LENGTH.test(cx.curProp) && other.every(boxTerm)) return s;
  // a %/px sum where the runtime resolves both parts against the box (NNTransform.length, NNCSSText's quantities)
  // (font-relative units too in composed text: NNCSSText.fontUnits writes them as px first)
  if (composed && other.every((o) => /^-?[\d.]+(?:r?em|ch|ex|cap|ic|lh)$/.test(o))) return s;
  // (text-indent: the text layout resolves it at the width it lays the lines out at: NNTextLayout's indentPercent;
  // vertical-align: of the line height, NNLineBox.align)
  if ((cx.curProp === 'transform-origin' || cx.curProp === 'text-indent' || cx.curProp === 'vertical-align') && !other.length) return s;
  // a translation's min()/max() comparing a percentage with px or runtime units (Base UI's Drawer: `translateY(max(100dvh,
  // 100%))`): the runtimes keep the comparison and resolve it against the box (NNCSSText.translation, NNTransform.length)
  if (composed && /^(transform|translate)$/.test(cx.curProp ?? '') && !px && !pct && other.length === 1 && translationMinMax(other[0])) return s;
  // a %/px sum the runtimes keep and resolve against its own basis: basic shapes' points (NNClipShape, the box),
  // background/mask positions ([x%, x px, …]: the positioning area) and sizes (NNCSSText.backgroundSize: the area too),
  // text-decoration-thickness and
  // text-underline-offset (% of 1em: NNStyleResolver's percentAsEm)
  if (!other.length && /^(clip-path|shape-outside|(background|mask)(-(position(-[xy])?|size))?)$/.test(cx.curProp ?? '')) return s;
  // a position's percentage with runtime terms (`calc(50% + 2ch)`): props.ts positionOffset keeps both parts
  if (/^(background|mask|object)-position(-[xy])?$/.test(cx.curProp ?? '') && other.every(isRuntimeTerm)) return s;
  if (/^(text-decoration-thickness|text-underline-offset)$/.test(cx.curProp ?? '') && other.every((o) => /^-?[\d.]+(?:r?em|ex|ch|cap|ic|lh)$/.test(o))) return s;
  cx.warn('calc', `mixed-unit ${s} needs runtime/Yoga calc support (not in Yoga): emitted as string`);
  return s;
}

/** `max(100dvh, 100%)`: min()/max() of %, px and the units the runtimes resolve in a composed value's text (font-relative
 *  and viewport units), nested too. */
function translationMinMax(o: string): boolean {
  const m = /^(?:max|min)\((.*)\)$/.exec(o);
  return m != null && splitArgs(m[1]).every((a) => /^-?[\d.]+(?:px|%|r?em|ch|ex|cap|ic|lh|[dsl]?v[hw]|vmin|vmax)$/.test(a)
    || translationMinMax(a.replace(/^calc\((.*)\)$/, '$1')));
}

/** Top-level comma-separated arguments (`a, max(b, c)` → two). */
function splitArgs(text: string): string[] {
  const out: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') depth--;
    else if (text[i] === ',' && depth === 0) { out.push(text.slice(from, i).trim()); from = i + 1; }
  }
  out.push(text.slice(from).trim());
  return out;
}

/** A calc() in a composed property's text: px, `N%`, or `calc(P% + Npx)` (the runtime keeps both parts); null if the
 *  runtime cannot take it (warned). */
export function composedCalc(cx: Conversion, c: Ast): string | null {
  const r = calcToNative(cx, c, true);
  if (typeof r === 'number') return `${r}px`;
  const minMax = /^calc\(((?:max|min)\(.*\))\)$/.exec(String(r)); // a translation's min()/max() (calcToNative)
  if (minMax && translationMinMax(minMax[1])) return minMax[1];
  const term = '-?[\\d.]+(?:%|px|r?em|ch|ex|cap|ic|lh)';
  return r != null && new RegExp(`^(?:-?[\\d.]+%|calc\\(${term}(?: \\+ ${term})*\\))$`).test(r) ? r : null;
}

export function len(cx: Conversion, x: Ast): Length {
  if (x == null) return null;
  if (typeof x === 'number' || typeof x === 'string') return x;
  switch (x.type) {
    case 'length-percentage': case 'length': case 'length-percentage-or-auto': return len(cx, x.value);
    case 'dimension': case 'value': return dim(cx, x.value);
    case 'percentage': return `${round(x.value * 100)}%`;
    case 'number': return round(x.value);
    case 'calc': return calcToNative(cx, x.value);
    case 'auto': case 'none': case 'normal': return x.type;
    case 'min-content': case 'max-content': case 'fit-content': case 'fit-content-function': case 'stretch': {
      // shrink-to-fit, which the runtimes lay out (NNDocument.placement): `width`/`height: fit-content` (Tailwind's
      // `w-fit`, `h-fit`), and `max-width`/`max-height: fit-content | max-content` (`max-w-fit`, `max-w-max`), which an
      // auto size makes the same. The intrinsic widths (`w-max`, `w-min`, `min-w-max`, `min-w-fit`, `max-w-min`) are the
      // box's content sizes (NNIntrinsic.applySizingKeywords); in the block axis all three are the content height (CSS
      // Sizing 3 §5.2): a height's, and a min-/max-height's where it decides the height (`h-10 min-h-fit`, `min-h-min`,
      // `max-h-max`: NNYoga.intrinsicHeightLimit). fit-content(<length>) outside grid tracks is invalid in Chrome 156
      // (dropped, as there)
      const p = cx.curProp ?? '';
      const size = /^(?:min-|max-)?(?:width|inline-size|height|block-size)$/.test(p);
      if ((x.type === 'fit-content' || x.type === 'min-content' || x.type === 'max-content') && size) return x.type;
      // stretch (`-webkit-fill-available`, `-moz-available`; CSS Sizing 4 §3.1) on every size property: the margin box fills
      // the containing block, resolved by the runtimes against it (NNYoga.stretchFit)
      if (x.type === 'stretch' && /^(?:min-|max-)?(?:width|height|inline-size|block-size)$/.test(p)) return 'stretch';
      cx.warn('sizing', `${x.type} sizing not supported natively (dropped)`); return null;
    }
  }
  if ('unit' in x && 'value' in x) return dim(cx, x);
  cx.warn('length', `unknown length shape ${JSON.stringify(x).slice(0, 100)}`);
  return null;
}

/** A calc() lightningcss leaves untyped in its own property (Tailwind 4's `-z-10` is `z-index: calc(10 * -1)`,
 *  `-outline-offset-2` is `outline-offset: calc(2px * -1)`), typed through a stand-in property that takes one:
 *  a `<number>` (flex-grow) or a `<length-percentage>` (margin-left). null: not one. */
export function fold(text: string, as: 'number' | 'length'): Ast | null {
  let value: Ast = null;
  transform({
    filename: 'fold.css', code: Buffer.from(`a{${as === 'number' ? 'flex-grow' : 'margin-left'}:${text}}`), errorRecovery: true,
    visitor: { Declaration(d: Ast) { if (d.property !== 'unparsed' && d.property !== 'custom') value = d.value; } },
  });
  return value;
}

/** `<property>: <text>` typed by lightningcss (the declaration, null when it cannot type it): a legacy alias's value
 *  through the property it aliases (`grid-gap` -> `gap`). */
export function declaration(property: string, text: string): Ast | null {
  let decl: Ast = null;
  transform({
    filename: 'alias.css', code: Buffer.from(`a{${property}:${text}}`), errorRecovery: true,
    visitor: { Declaration(d: Ast) { if (d.property !== 'unparsed' && d.property !== 'custom') decl = d; } },
  });
  return decl;
}

/** lightningcss folds a constant math function before anyone sees it, so a `flex-basis: calc(10px - 50px)` (clamped to 0,
 *  CSS Values 4 §10.12) comes out as the literal `-40px` (invalid, Flexbox §7.2). The math functions of the flex longhands
 *  and shorthand that fold below 0 are written as 0 before the sheet is parsed, padded so that source locations hold. */
export function clampFlexMath(css: string): string {
  return css.replace(/(?<![-\w])(?:-webkit-)?flex(?:-basis|-grow|-shrink)?\s*:[^;{}]*\([^;{}]*/gi, (decl) => decl.replace(MATH, (f) => {
    const zero = /\b(?:var|env)\(/i.test(f) ? null : foldsBelowZero(f);
    return zero === null ? f : zero.padEnd(f.length);
  }));
}
/** A math function (three levels of parentheses in it at most). */
const MATH = /(?<![-\w])(?:calc|clamp|min|max|round|mod|rem|hypot|abs|sign)\((?:[^()]|\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))*\)/gi;
/** The zero of its type when the constant math function `f` is a number, length or percentage below 0; null otherwise. */
function foldsBelowZero(f: string): string | null {
  const n = fold(f, 'number');
  if (typeof n === 'number') return n < 0 ? '0' : null;
  const l = fold(f, 'length'), d = l?.type === 'length-percentage' ? l.value : null;
  if (d?.type === 'percentage') return d.value < 0 ? '0%' : null;
  return d?.type === 'dimension' && d.value.value < 0 ? '0px' : null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Four sides -> one shorthand key when all equal (expanded by the runtime in cascade order), else per side. */
export function sides(out: Record<string, unknown>, prefix: string, suffix: string, v: Record<'top' | 'right' | 'bottom' | 'left', Ast>, f: (x: Ast) => unknown): void {
  const t = f(v.top), r = f(v.right), b = f(v.bottom), l = f(v.left);
  if (same(t, r) && same(r, b) && same(b, l)) { if (t != null) out[prefix + suffix] = t; return; }
  if (t != null) out[prefix + 'Top' + suffix] = t;
  if (r != null) out[prefix + 'Right' + suffix] = r;
  if (b != null) out[prefix + 'Bottom' + suffix] = b;
  if (l != null) out[prefix + 'Left' + suffix] = l;
}

/** A number, a percentage or a calc() of them (css-values-4 §10: + − × ÷ and parentheses; percentages add to percentages
 *  and scale by numbers): [value (a percentage as a fraction), is a percentage]; null for anything else (wpt-text-9's
 *  size-adjust evaluator, shared with font-size-adjust's number). */
export function calcNumberOrPercent(text: string): [number, boolean] | null {
  const toks = text.trim().replace(/^calc(?=\()/i, '').match(/\d*\.?\d+(?:e[+-]?\d+)?%?|[-+*/()]|\S/gi) ?? [];
  let i = 0;
  // [value, is a percentage]; percentages add to percentages, scale by numbers
  const sum = (): [number, boolean] | null => {
    let a = prod();
    while (a && (toks[i] === '+' || toks[i] === '-')) {
      const op = toks[i++], b = prod();
      if (!b || b[1] !== a[1]) return null;
      a = [op === '+' ? a[0] + b[0] : a[0] - b[0], a[1]];
    }
    return a;
  };
  const prod = (): [number, boolean] | null => {
    let a = unit();
    while (a && (toks[i] === '*' || toks[i] === '/')) {
      const op = toks[i++], b = unit();
      if (!b || (op === '*' ? a[1] && b[1] : b[1]) || (op === '/' && b[0] === 0)) return null;
      a = [op === '*' ? a[0] * b[0] : a[0] / b[0], a[1] || b[1]];
    }
    return a;
  };
  const unit = (): [number, boolean] | null => {
    const t = toks[i++];
    if (t === '(') { const v = sum(); return toks[i++] === ')' ? v : null; }
    if (t === '-') { const v = unit(); return v && [-v[0], v[1]]; }
    if (t == null || !/^[\d.]/.test(t)) return null;
    return t.endsWith('%') ? [parseFloat(t) / 100, true] : [parseFloat(t), false];
  };
  const v = sum();
  return v && i === toks.length && Number.isFinite(v[0]) ? v : null;
}
