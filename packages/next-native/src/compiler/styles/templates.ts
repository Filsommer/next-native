// Composed properties (box-shadow, filter, transform, gradients…) are emitted as CSS text the runtime finishes
// after the cascade: Tailwind builds them from element-local custom properties (`--tw-ring-color`, `--tw-shadow`,
// `--tw-gradient-stops`…) that *other* classes on the same element set, so they cannot be resolved per rule.
//
// Template text contract (styles.md §4, parsed by the Swift runtime): element-local `var(--x[,fallback])` references
// stay; global vars are substituted; colors are "#rrggbb[aa]" or "color(display-p3 r g b / a)"; lengths are px;
// `calc()` and `color-mix()` are left for the runtime when they still contain a var().
import { transform } from 'lightningcss';
import { nativeColor, nativeColorText } from './color.ts';
import type { Ast, Conversion, Scheme, Tokens } from './context.ts';
import { glue, INVALID, MAX_VAR_OUTPUT, MAX_VAR_STEPS, num, resolveOne, RUNTIME_ENV, type VarEnv, wideKeyword } from './tokens.ts';
import { composedCalc, dim, round } from './values.ts';

/** Properties whose value is composed at runtime (keys of the style table, camelCase). */
export const COMPOSED: Record<string, string> = {
  'box-shadow': 'boxShadow', 'text-shadow': 'textShadow', filter: 'filter', 'backdrop-filter': 'backdropFilter',
  transform: 'transform', translate: 'translate', rotate: 'rotate', scale: 'scale', 'background-image': 'backgroundImage',
  // `snap-x` reads `--tw-scroll-snap-strictness`, which `snap-mandatory` sets on the same element
  'scroll-snap-type': 'scrollSnapType',
};

export const isElementLocal = (cx: Conversion, name: string) => cx.registered.get(name)?.inherits === false;

export function colorText(cx: Conversion, c: Ast, scheme: Scheme): string {
  return nativeColorText(nativeColor(cx, c, scheme));
}

const parsedColors = new Map<string, Ast | null>();
/** A color's CSS text as a typed color, else null (cached). */
function parsedColor(text: string): Ast | null {
  if (!parsedColors.has(text)) {
    let decl: Ast = null;
    transform({ filename: 'c.css', code: Buffer.from(`.c{color:${text}}`), errorRecovery: true,
      visitor: { StyleSheet(s: Ast) { decl = s.rules[0]?.value.declarations.declarations[0]; } } });
    parsedColors.set(text, decl?.property === 'color' ? decl.value : null);
  }
  return parsedColors.get(text)!;
}
/** A named color keyword ("red", "transparent", "currentcolor") as a typed color, else null. */
const namedColor = (ident: string): Ast | null => (/^[a-z]+$/i.test(ident) ? parsedColor(ident.toLowerCase()) : null);

/** HSL (degrees, fractions) -> sRGB channels 0-255 (CSS Color 4 §7.1). */
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return 255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return [f(0), f(8), f(4)];
}

const INVALID_TEXT = '';
const text = (r: string | typeof INVALID) => (r === INVALID ? INVALID_TEXT : r);

/** Where a template's var()s come from besides the global env: `local` holds the rule's own custom properties;
 *  `keepUnknown` keeps references to vars nothing at build time defines (Base UI's `--transform-origin`, set by an
 *  inline style or by native positioning), for the runtime to look up on the element and its ancestors. */
/** `keepLocal`: the rule's own custom properties are emitted on the element (class rules): one whose value reads a var
 *  only the runtime knows stays a reference, so it computes where declared and an invalid one takes the reader's
 *  fallback (`.c0-root { --c0-default: var(--c0-font); font-family: var(--c0-default, system-ui) }`). */
export interface TemplateScope { local?: VarEnv | null; keepUnknown?: boolean; keep?: Set<string>; keepLocal?: boolean }

/** Token list -> template text. `env` holds the global vars of the scheme; element-local vars are kept. */
export function templateText(cx: Conversion, list: Tokens, env: VarEnv, scheme: Scheme, depth = 0, scope: TemplateScope = {}): string {
  if (depth > 32) return INVALID_TEXT;
  // one budget per template (its scope object: every caller passes a new one), as resolveList's (tokens.ts)
  let budget = budgets.get(scope);
  if (!budget) budgets.set(scope, (budget = { steps: 0, over: false }));
  let out = '';
  for (const tv of list) {
    const v = tv.value;
    let piece: string;
    switch (tv.type) {
      case 'color': piece = colorText(cx, v, scheme); break;
      case 'length': { const px = dim(cx, v); piece = typeof px === 'number' ? `${px}px` : String(px ?? 0); break; }
      case 'function': {
        const args = templateText(cx, v.arguments, env, scheme, depth, scope);
        piece = `${v.name}(${/gradient$/.test(v.name) ? oklabDefault(args, nonLegacy(v.arguments, env, scope, depth), leadsWithHead(v.arguments, env, scope, depth)) : args})`;
        break;
      }
      case 'var': {
        // the budget counts substitutions as resolveList's: the reference, its fallback and the value it expands
        budget.steps += v.fallback ? 2 : 1;
        if (budget.steps > MAX_VAR_STEPS) return overBudget(cx, budget);
        const name: string = v.name.ident;
        const fallback = v.fallback ? templateText(cx, v.fallback, env, scheme, depth + 1, scope) : null;
        const keep = () => (fallback == null ? `var(${name})` : `var(${name},${fallback})`);
        // element-local vars, and vars other rules on the element may set (`--tw-bg-opacity` from `bg-opacity-50`)
        if (isElementLocal(cx, name) || scope.keep?.has(name)) { piece = keep(); break; }
        const own = scope.local?.get(name);
        const keyword = own && wideKeyword(own);
        if (own && !keyword) {
          if (++budget.steps > MAX_VAR_STEPS) return overBudget(cx, budget);
          piece = templateText(cx, own, env, scheme, depth + 1, scope);
          if (scope.keepLocal && scope.keepUnknown && piece.includes('var(')) piece = keep();
          break;
        }
        // `--a: inherit` (unset, revert…) the parent's value: looked up on the element when other rules set --a, else
        // the global one; `--a: initial` the registered initial value (tokens.ts lookupVar)
        if (keyword && keyword !== 'initial' && (cx.setters.get(name)?.length ?? 0) > 1) { piece = keep(); break; }
        if (!keyword && cx.keepGlobals?.has(name)) { piece = keep(); break; } // the script-vars pass (index.ts emitScriptVars)
        const global = keyword === 'initial' ? undefined : env.get(name);
        const val = (global && !wideKeyword(global) ? global : undefined) ?? cx.registered.get(name)?.initial;
        if (val && ++budget.steps > MAX_VAR_STEPS) return overBudget(cx, budget);
        // a global CSS-wide keyword (lightningcss's `--lightningcss-light: initial` under `color-scheme: light dark`, which
        // only the scheme's root vars hold) is known: the guaranteed-invalid value, so the fallback. Kept, the runtimes
        // substituted the text `initial` (no colour: a box-shadow's currentColor; ui-sdk-shim-visual-parity)
        piece = val ? templateText(cx, val, env, scheme, depth + 1, scope)
          : scope.keepUnknown && !cx.registered.has(name) && !(global && wideKeyword(global)) ? keep() : fallback ?? INVALID_TEXT;
        break;
      }
      // Tailwind 3's `rgb(59 130 246 / var(--tw-ring-opacity))`: the alpha may read element-local vars; hsl() as rgb()
      // (the runtime parses rgb() and hex)
      case 'unresolved-color': {
        // light-dark() with var()s: both sides, for the runtime to pick by the element's used color-scheme (color.ts schemed)
        if (v.type === 'light-dark') {
          const l = templateText(cx, v.light, env, scheme, depth, scope), d = templateText(cx, v.dark, env, scheme, depth, scope);
          piece = l === d ? l : `light-dark(${l}, ${d})`;
          break;
        }
        const alpha = templateText(cx, v.alpha, env, scheme, depth, scope);
        const [r, g, b] = v.type === 'hsl' ? hslToRgb(v.h, v.s / 100, v.l / 100) : [v.r, v.g, v.b];
        const css = `rgb(${num(r)} ${num(g)} ${num(b)} / ${alpha})`;
        const typed = alpha.includes('var(') ? null : parsedColor(css);
        piece = typed ? colorText(cx, typed, scheme) : css;
        break;
      }
      case 'token':
        if (v.type === 'ident') { const c = namedColor(v.value); piece = c ? colorText(cx, c, scheme) : v.value; break; }
        // (kept for the runtimes in a table with runtime rem; <html>'s own font-size: of the initial size, as values.ts dim)
        if (v.type === 'dimension' && v.unit === 'rem' && cx.rootFontSize) { piece = cx.remRuntime ? `${round(v.value)}em` : `${round(v.value * 16)}px`; break; }
        if (v.type === 'dimension' && v.unit === 'rem' && !cx.remRuntime) { piece = `${round(v.value * cx.rootFontPx)}px`; break; }
        piece = text(resolveOne(cx, tv, null, new Map(), depth));
        break;
      // the runtime knows the safe area and the keyboard (NNCSSText.environment)
      case 'env': {
        const name = v.name?.value ?? v.name?.type ?? String(v.name);
        piece = RUNTIME_ENV.includes(name) ? `env(${name})` : text(resolveOne(cx, tv, null, env, depth));
        break;
      }
      default: piece = text(resolveOne(cx, tv, null, env, depth));
    }
    out = glue(out, piece);
    if (out.length > MAX_VAR_OUTPUT) return overBudget(cx, budget);
  }
  return out;
}

const budgets = new WeakMap<TemplateScope, { steps: number; over: boolean }>();
function overBudget(cx: Conversion, budget: { over: boolean }): string {
  if (!budget.over) cx.warn('vars', `a var() expansion past ${MAX_VAR_STEPS} values or ${MAX_VAR_OUTPUT} characters (a custom property that doubles itself?): dropped`);
  budget.over = true;
  return INVALID_TEXT;
}

/** Whether a token list has an authored non-legacy color (its vars' values included): the text has it lowered. */
// `seen`: a custom property's value is looked at once (a name met again had no non-legacy colour, or the walk would
// have stopped): a doubling chain `--b: var(--a) var(--a)` 24 deep was 2^24 visits, 15 s for one gradient
function nonLegacy(list: Tokens, env: VarEnv, scope: TemplateScope, depth: number, seen = new Set<string>()): boolean {
  if (depth > 32) return false;
  return list.some((tv: Ast) => tv.type === 'color' ? NON_LEGACY.has(tv.value?.type)
    : tv.type === 'var' ? [seen.has(tv.value.name.ident) ? null : (seen.add(tv.value.name.ident), scope.local?.get(tv.value.name.ident) ?? env.get(tv.value.name.ident)), tv.value.fallback]
      .some((l) => l && nonLegacy(l, env, scope, depth + 1, seen))
    : innerLists(tv).some((l) => nonLegacy(l, env, scope, depth + 1, seen)));
}

/** A registered `<color>` custom property's value (StyleTable.syntax; index.ts composed vars): templateText, with a
 *  non-legacy color (oklch(), lab(), color()…: Tailwind 4's palette) that came out as hex written `color(srgb …)`, so
 *  the runtimes interpolate its transitions as Chrome: in sRGB only when both ends are legacy colors, else in Oklab
 *  (CSS Color 4 §12.1; NNLayoutAnimations' var transitions). */
export function registeredColorText(cx: Conversion, list: Tokens, env: VarEnv, scheme: Scheme, depth = 0, scope: TemplateScope = {}): string {
  const t = templateText(cx, list, env, scheme, depth, scope);
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(t);
  if (!hex || !nonLegacy(list, env, scope, depth)) return t;
  const [r, g, b, a] = [0, 2, 4, 6].map((i) => (i < 6 || hex[2] ? round(parseInt((hex[1] + (hex[2] ?? '')).slice(i, i + 2), 16) / 255) : 1));
  return `color(srgb ${r} ${g} ${b} / ${a})`;
}

/** A gradient's argument text with `in oklab` when an authored stop is non-legacy and no method is given (gradientText):
 *  in front of the first group when that is the shape / direction / position (`head`), else as a group of its own. */
function oklabDefault(args: string, nonLegacyStop: boolean, head: boolean): string {
  // vars left for the runtime (Tailwind's element-local `--tw-gradient-stops`, which carry their own method): as written
  if (!nonLegacyStop || args.includes('var(')) return args;
  if (/(^|\s)in\s/.test(args.split(',')[0])) return args;
  return head ? `in oklab ${args}` : `in oklab, ${args}`;
}

/** Whether a gradient's argument tokens open with its shape / direction / position group (`to right`, `50vw 30vh at …`,
 *  `from 0deg`, `calc(…)`), not a colour stop: by the first token, through vars (css-small-leftovers (d) review: a text
 *  regex missed sizes in em/vw/vh). */
function leadsWithHead(list: Tokens, env: VarEnv, scope: TemplateScope, depth: number): boolean {
  if (depth > 32) return false;
  const tv = list.find((t: Ast) => !(t.type === 'token' && t.value.type === 'whitespace'));
  switch (tv?.type) {
    case 'length': case 'angle': return true;
    case 'token': return ['percentage', 'number', 'dimension'].includes(tv.value.type) || (tv.value.type === 'ident' && GRADIENT_HEAD.has(tv.value.value.toLowerCase()));
    case 'function': return /^(calc|min|max|clamp|round|mod|rem|abs|sign)$/i.test(tv.value.name);
    case 'var': {
      const value = scope.local?.get(tv.value.name.ident) ?? env.get(tv.value.name.ident) ?? tv.value.fallback;
      return !!value && leadsWithHead(value, env, scope, depth + 1);
    }
    default: return false; // a colour (typed, named, hex, a colour function) opens the first stop
  }
}
const GRADIENT_HEAD = new Set(['to', 'from', 'at', 'in', 'circle', 'ellipse', 'closest-side', 'closest-corner', 'farthest-side', 'farthest-corner']);

/** The token lists nested in one token: a function's arguments, an unresolved color's alpha (Tailwind 3's
 *  `rgb(… / var(--tw-bg-opacity))`) or light-dark() sides. */
export const innerLists = (tv: Ast): Tokens[] =>
  tv.type === 'function' ? [tv.value.arguments]
    : tv.type === 'unresolved-color' ? (tv.value.type === 'light-dark' ? [tv.value.light, tv.value.dark] : [tv.value.alpha]) : [];

/** Element-local vars a token list references (directly). */
export function localRefs(cx: Conversion, list: Tokens, out = new Set<string>()): Set<string> {
  for (const tv of list ?? []) {
    if (tv.type === 'var') {
      if (isElementLocal(cx, tv.value.name.ident)) out.add(tv.value.name.ident);
      if (tv.value.fallback) localRefs(cx, tv.value.fallback, out);
    } else for (const inner of innerLists(tv)) localRefs(cx, inner, out);
  }
  return out;
}

/** Vars only the runtime can resolve that a token list references: element-local ones (`local`), and `unknown`
 *  ones that no rule-local, global or @property definition provides. Rule-local definitions are followed, except
 *  the ones in `contested` (another rule sets them too: cx.contested), which the runtime looks up on the element. */
export function runtimeRefs(cx: Conversion, list: Tokens, ruleLocal: VarEnv | null, env: VarEnv,
  out = { local: new Set<string>(), unknown: new Set<string>() }, depth = 0, contested?: Set<string>): { local: Set<string>; unknown: Set<string> } {
  if (depth > 32) return out;
  for (const tv of list ?? []) {
    if (tv.type !== 'var') { for (const inner of innerLists(tv)) runtimeRefs(cx, inner, ruleLocal, env, out, depth, contested); continue; }
    const name: string = tv.value.name.ident;
    if (tv.value.fallback) runtimeRefs(cx, tv.value.fallback, ruleLocal, env, out, depth + 1, contested);
    if (isElementLocal(cx, name)) { out.local.add(name); continue; }
    if (contested?.has(name)) { out.unknown.add(name); continue; }
    const own = ruleLocal?.get(name);
    const keyword = own && wideKeyword(own);
    // `--a: inherit` (or unset, revert…) where other rules set --a: the parent's value, looked up on the element
    // (else the global value or the initial one: tokens.ts lookupVar)
    if (keyword) { if (keyword !== 'initial' && (cx.setters.get(name)?.length ?? 0) > 1) out.unknown.add(name); continue; }
    if (own) { runtimeRefs(cx, own, ruleLocal, env, out, depth + 1, contested); continue; }
    if (cx.keepGlobals?.has(name)) { out.unknown.add(name); continue; } // the script-vars pass (index.ts emitScriptVars)
    // looked up on the element: a library's vars (Base UI's `--drawer-snap-point-offset` from an inline style) and the
    // ones some element sets (`--closed-transform`); Tailwind's own internals with a fallback (`var(--tw-ordinal,)`,
    // registered by every real build) keep it
    if (!env.has(name) && !cx.registered.has(name) && (!tv.value.fallback || cx.declaredVars.has(name) || !name.startsWith('--tw-'))) out.unknown.add(name);
  }
  return out;
}

// ---- typed declarations (no var()) -> template text ---------------------------------------------------------

const lp = (cx: Conversion, x: Ast): string => {
  if (x == null) return '0px';
  if (typeof x === 'number') return `${round(x)}px`;
  switch (x.type) {
    case 'dimension': case 'value': { const d = dim(cx, x.value); return typeof d === 'number' ? `${d}px` : String(d ?? 0); }
    case 'percentage': return `${round(x.value * 100)}%`;
    case 'length': case 'length-percentage': return lp(cx, x.value);
    case 'number': return num(x.value);
    case 'calc': {
      const text = composedCalc(cx, x.value); // `translate: calc(50% + 2px)`, a gradient's `at calc(100% - 30px)`
      if (text != null) return text;
      cx.warn('calc', 'calc() in a composed property: using 0'); return '0px';
    }
  }
  if ('unit' in x) { const d = dim(cx, x); return typeof d === 'number' ? `${d}px` : String(d ?? 0); }
  return '0px';
};
const angle = (a: Ast) => `${round(a.type === 'rad' ? (a.value * 180) / Math.PI : a.type === 'grad' ? a.value * 0.9 : a.type === 'turn' ? a.value * 360 : a.value)}deg`;
const numPct = (x: Ast) => (x?.type === 'percentage' ? `${round(x.value * 100)}%` : num(x?.value ?? x));

function shadowText(cx: Conversion, s: Ast, scheme: Scheme, withSpread: boolean): string {
  const parts = [lp(cx, s.xOffset), lp(cx, s.yOffset), lp(cx, s.blur)];
  if (withSpread) parts.push(lp(cx, s.spread));
  return `${s.inset ? 'inset ' : ''}${parts.join(' ')} ${colorText(cx, s.color, scheme)}`;
}

function transformFn(cx: Conversion, f: Ast): string {
  const v = f.value;
  switch (f.type) {
    case 'translate': return `translate(${lp(cx, v[0])}, ${lp(cx, v[1])})`;
    case 'translateX': case 'translateY': case 'translateZ': return `${f.type}(${lp(cx, v)})`;
    case 'translate3d': return `translate3d(${lp(cx, v[0])}, ${lp(cx, v[1])}, ${lp(cx, v[2])})`;
    case 'scale': return `scale(${numPct(v[0])}, ${numPct(v[1])})`;
    case 'scaleX': case 'scaleY': case 'scaleZ': return `${f.type}(${numPct(v)})`;
    case 'scale3d': return `scale3d(${numPct(v[0])}, ${numPct(v[1])}, ${numPct(v[2])})`;
    case 'rotate': case 'rotateX': case 'rotateY': case 'rotateZ': case 'skewX': case 'skewY': return `${f.type}(${angle(v)})`;
    case 'skew': return `skew(${angle(v[0])}, ${angle(v[1])})`;
    case 'rotate3d': return `rotate3d(${num(v[0])}, ${num(v[1])}, ${num(v[2])}, ${angle(v[3])})`;
    case 'matrix': return `matrix(${['a', 'b', 'c', 'd', 'e', 'f'].map((k) => num(v[k])).join(', ')})`;
    case 'perspective': return v?.type === 'none' ? 'perspective(none)' : `perspective(${lp(cx, v)})`;
    case 'matrix3d': return `matrix3d(${[1, 2, 3, 4].flatMap((c) => [1, 2, 3, 4].map((r) => num(v[`m${c}${r}`]))).join(', ')})`;
    default: cx.warn('transform', `transform function ${f.type} not supported`); return '';
  }
}

/** lightningcss's color types that are not legacy sRGB syntax (a color-mix() is already resolved to rgb). */
const NON_LEGACY = new Set(['lab', 'lch', 'oklab', 'oklch', 'srgb', 'srgb-linear', 'display-p3', 'a98-rgb', 'prophoto-rgb', 'rec2020', 'xyz-d50', 'xyz-d65']);
const OPPOSITE: Record<string, string> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };

/** A typed gradient (lightningcss: `{type, direction | shape + position, items}`, the image's own value) -> CSS text:
 *  `linear-gradient(<angle> | to <side…>, stops)`, `radial-gradient(<shape> <extent> | <size> at <x> <y>, stops)` with
 *  the position as two lengths (NNCSSText parses both). The legacy `-webkit-` syntax names the side it starts from. */
function gradientText(cx: Conversion, g: Ast, scheme: Scheme): string | null {
  const stops = (items: Ast[]) => items.map((i) => (i.type === 'color-stop'
    ? `${colorText(cx, i.color, scheme)}${i.position ? ' ' + lp(cx, i.position) : ''}` : lp(cx, i.value))).join(', ');
  // CSS Images 4 §3.5 / CSS Color 4 §12.1: without an interpolation method a gradient interpolates in Oklab unless every
  // stop is a legacy sRGB color (hex, named, rgb(), hsl(), hwb()). The stops are written as hex or display-p3 here, which
  // would read as legacy: an authored non-legacy stop (oklch(), lab(), color()…: shadcn v4's theme vars) names Oklab.
  const ok = g.items.some((i: Ast) => i.type === 'color-stop' && NON_LEGACY.has(i.color?.type)) ? 'in oklab ' : '';
  const legacy = g.vendorPrefix?.length > 0;
  if (g.type === 'linear' || g.type === 'repeating-linear') {
    const d = g.direction;
    const side = (s: string) => (legacy ? OPPOSITE[s] : s);
    const dir = d.type === 'angle' ? (legacy ? `${round(90 - parseFloat(angle(d.value)))}deg` : angle(d.value))
      : d.type === 'horizontal' || d.type === 'vertical' ? `to ${side(d.value)}` : `to ${side(d.vertical)} ${side(d.horizontal)}`;
    return `${g.type}-gradient(${ok}${dir}, ${stops(g.items)})`;
  }
  if (g.type === 'radial' || g.type === 'repeating-radial') {
    const s = g.shape?.value;
    const size = s?.type === 'extent' ? s.value : s?.type === 'radius' ? lp(cx, s.value) : s?.type === 'size' ? `${lp(cx, s.x)} ${lp(cx, s.y)}` : 'farthest-corner';
    const at = (p: Ast, start: string): string => {
      if (!p || p.type === 'center') return '50%';
      if (p.type === 'length') return lp(cx, p.value);
      const offset = p.offset ? lp(cx, p.offset) : '0%';
      if (p.side === start) return offset;
      return offset.endsWith('%') ? `${round(100 - parseFloat(offset))}%` : `calc(100% - ${offset})`;
    };
    return `${g.type}-gradient(${ok}${g.shape?.type ?? 'ellipse'} ${size} at ${at(g.position?.x, 'left')} ${at(g.position?.y, 'top')}, ${stops(g.items)})`;
  }
  if (g.type === 'conic' || g.type === 'repeating-conic') {
    // stop positions are angles (deg) or percentages of the turn
    const turn = (x: Ast) => (x?.type === 'percentage' ? `${round(x.value * 100)}%` : x?.type === 'angle' || x?.type === 'dimension' ? angle(x.value) : lp(cx, x));
    const cstops = g.items.map((i: Ast) => (i.type === 'color-stop'
      ? `${colorText(cx, i.color, scheme)}${i.position ? ' ' + turn(i.position) : ''}` : turn(i.value))).join(', ');
    const at = (p: Ast, start: string): string => {
      if (!p || p.type === 'center') return '50%';
      if (p.type === 'length') return lp(cx, p.value);
      const offset = p.offset ? lp(cx, p.offset) : '0%';
      if (p.side === start) return offset;
      return offset.endsWith('%') ? `${round(100 - parseFloat(offset))}%` : `calc(100% - ${offset})`;
    };
    return `${g.type}-gradient(${ok}from ${angle(g.angle)} at ${at(g.position?.x, 'left')} ${at(g.position?.y, 'top')}, ${cstops})`;
  }
  cx.warn('background', `${g.type}-gradient() not supported (dropped)`);
  return null;
}

/** A typed (var-free) declaration of a composed property -> template text, or null (warned). */
export function typedText(cx: Conversion, d: Ast, scheme: Scheme): string | null {
  const v = d.value;
  switch (d.property) {
    case 'box-shadow': return v.map((s: Ast) => shadowText(cx, s, scheme, true)).join(', ') || 'none';
    case 'text-shadow': return v.map((s: Ast) => shadowText(cx, s, scheme, false)).join(', ') || 'none';
    case 'filter': case 'backdrop-filter':
      if (v.type === 'none') return 'none';
      return v.value.map((f: Ast) => {
        if (f.type === 'blur') return `blur(${lp(cx, f.value)})`;
        if (f.type === 'hue-rotate') return `hue-rotate(${angle(f.value)})`;
        if (f.type === 'drop-shadow') return `drop-shadow(${shadowText(cx, f.value, scheme, false)})`;
        if (f.type === 'url') return `url(${f.value.url})`; // an SVG <filter>: drawn on SVG content (NNSVG)
        return `${f.type}(${numPct(f.value ?? { type: 'number', value: 1 })})`;
      }).join(' ');
    case 'transform': return v.length ? v.map((f: Ast) => transformFn(cx, f)).join(' ') : 'none';
    case 'translate': return v === 'none' || v?.type === 'none' ? 'none' : `${lp(cx, v.x)} ${lp(cx, v.y)}${v.z && lp(cx, v.z) !== '0px' ? ' ' + lp(cx, v.z) : ''}`;
    case 'rotate': return v === 'none' || v?.type === 'none' ? 'none' : (v.z === 1 || (v.x === 0 && v.y === 0)) ? angle(v.angle) : `${num(v.x)} ${num(v.y)} ${num(v.z)} ${angle(v.angle)}`;
    // a z other than 1 is kept (CSS Transforms 2 §5.1: `scale: 1 1 3`)
    case 'scale': return v === 'none' || v?.type === 'none' ? 'none' : `${numPct(v.x)} ${numPct(v.y)}${v.z != null && numPct(v.z) !== '1' ? ' ' + numPct(v.z) : ''}`;
    case 'background-image': {
      // every layer keeps its place (background-size/-position/-repeat lists index them): gradients, url() images,
      // `none`; image-set() and unsupported gradients become `none` (warned)
      const images = v.map((img: Ast) => {
        if (img.type === 'none') return 'none';
        if (img.type === 'gradient') return gradientText(cx, img.value, scheme) ?? 'none';
        // drawn natively (NNBackgroundImage): bundled when they are the app's (`/_next/static/media/…`), else read
        // from the server or the `data:` URI
        if (img.type === 'url') return `url(${JSON.stringify(img.value.url)})`;
        cx.warn('background', `background-image ${img.type} not supported (dropped)`);
        return 'none';
      });
      // several layers stay a list even when all are none: their count picks the background color's clip (Backgrounds 3 §2.2)
      return images.length === 1 && images[0] === 'none' ? 'none' : images.join(', ');
    }
  }
  return null;
}
