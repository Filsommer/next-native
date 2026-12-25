// Token serialization (lightningcss TokenOrValue[] -> CSS text) and build-time var() resolution.
// Resolved text is later re-parsed by lightningcss in one batch, which folds calc() and evaluates color-mix().
import type { Ast, Conversion, Tokens } from './context.ts';

/** number -> CSS text; NaN is `none` (CSS Color 4), ±Infinity is `infinity` (calc) */
export const num = (x: number | null | undefined): string =>
  x == null || Number.isNaN(x) ? 'none' : !Number.isFinite(x) ? (x > 0 ? 'infinity' : '-infinity') : String(+(+x).toPrecision(7));

export function colorToCss(cx: Conversion, c: Ast): string {
  switch (c.type) {
    case 'rgb': return `rgb(${num(c.r)} ${num(c.g)} ${num(c.b)} / ${num(c.alpha)})`;
    case 'currentcolor': return 'currentcolor';
    case 'lab': case 'oklab': return `${c.type}(${num(c.l)} ${num(c.a)} ${num(c.b)} / ${num(c.alpha)})`;
    case 'lch': case 'oklch': return `${c.type}(${num(c.l)} ${num(c.c)} ${num(c.h)} / ${num(c.alpha)})`;
    case 'hsl': return `hsl(${num(c.h)} ${num(c.s * 100)}% ${num(c.l * 100)}% / ${num(c.alpha)})`;
    case 'hwb': return `hwb(${num(c.h)} ${num(c.w * 100)}% ${num(c.b * 100)}% / ${num(c.alpha)})`;
    case 'srgb': case 'srgb-linear': case 'display-p3': case 'a98-rgb': case 'prophoto-rgb': case 'rec2020':
      return `color(${c.type} ${num(c.r)} ${num(c.g)} ${num(c.b)} / ${num(c.alpha)})`;
    case 'xyz-d50': case 'xyz-d65': return `color(${c.type} ${num(c.x)} ${num(c.y)} ${num(c.z)} / ${num(c.alpha)})`;
    case 'light-dark': return `light-dark(${colorToCss(cx, c.light)}, ${colorToCss(cx, c.dark)})`;
    case 'system': return String(c.value);
    default: cx.warn('color', `cannot serialize color type ${c.type}`); return 'transparent';
  }
}

const PUNCTUATION: Record<string, string> = {
  'white-space': ' ', comment: '', colon: ':', semicolon: ';', comma: ',', 'parenthesis-block': '(', 'square-bracket-block': '[',
  'curly-bracket-block': '{', 'close-parenthesis': ')', 'close-square-bracket': ']', 'close-curly-bracket': '}',
};

function tokenToCss(t: Ast): string {
  switch (t.type) {
    case 'ident': return t.value;
    case 'at-keyword': return '@' + t.value;
    case 'hash': case 'id-hash': return '#' + t.value;
    case 'string': return JSON.stringify(t.value);
    case 'unquoted-url': return `url(${t.value})`;
    case 'delim': return t.value;
    case 'number': return num(t.value);
    case 'percentage': return num(t.value * 100) + '%';
    case 'dimension': return num(t.value) + t.unit;
    case 'function': return t.value + '(';
    case 'cdc': return '-->';
    case 'cdo': return '<!--';
    default: return PUNCTUATION[t.type] ?? '';
  }
}

/** lightningcss's unresolved rgb()/hsl() (channels known, alpha a token list) with its alpha as text. */
export const unresolvedColor = (v: Ast, alpha: string): string =>
  v.type === 'hsl' ? `hsl(${num(v.h)} ${num(v.s)}% ${num(v.l)}% / ${alpha})` : `rgb(${num(v.r)} ${num(v.g)} ${num(v.b)} / ${alpha})`;

export const INVALID = Symbol('invalid');
type Resolved = string | typeof INVALID;
/** name -> raw tokens of a custom property */
export type VarEnv = Map<string, Tokens>;

// env(safe-area-inset-*) and env(keyboard-inset-height) are resolved by the runtime (UIView.safeAreaInsets, the
// keyboard's frame; SPEC §10.5). Each travels through lightningcss as a sentinel length, one unit per name that nothing
// else uses at that size (never folded with px, rem or each other), which dim() maps back to the string
// "env(safe-area-inset-top)". Inside calc()/max()/min() it stays a term of a string the runtime evaluates
// ("calc(68px + max(env(safe-area-inset-bottom), 12px))", NNStyleResolver).
export const RUNTIME_ENV = ['safe-area-inset-top', 'safe-area-inset-right', 'safe-area-inset-bottom', 'safe-area-inset-left', 'keyboard-inset-height'];
export const SENTINEL = 987650;
export const SENTINEL_UNITS = ['cap', 'ic', 'rlh', 'lh', 'rcap'];
/** Resolved text kept as text (custom properties): sentinels back to env(). */
export const unsentinel = (text: string) =>
  text.replace(new RegExp(`(-?)${SENTINEL}(${SENTINEL_UNITS.join('|')})\\b`, 'g'), (_, sign: string, u: string) => `${sign}env(${RUNTIME_ENV[SENTINEL_UNITS.indexOf(u)]})`);

/** A var() expansion's budget, as the native twins' (NNCSSText.substitute): substitution steps, a var() reference
 *  costing one and each value or fallback it expands one more, so about 2048 references per value (a custom property
 *  doubling itself, `--b: var(--a) var(--a)` 20 deep, makes 2^20; the most in a real table, Halo / the Shop / the demo /
 *  Tailwind 4 + shadcn, is 75 steps). Plain tokens cost nothing: without var() a value cannot grow past its source (a
 *  500-shadow box-shadow with one var() each converts). And characters made: Blink's per-variable cap,
 *  CSSVariableData::kMaxVariableBytes (2 MiB, css_variable_data.h), as the native twins. */
export const MAX_VAR_STEPS = 4_096;
export const MAX_VAR_OUTPUT = 2_097_152;

export function resolveList(cx: Conversion, list: Tokens, local: VarEnv | null, env: VarEnv, depth = 0, budget = { steps: 0 }): Resolved {
  if (depth > 32) return INVALID; // reference cycle
  let out = '';
  for (const tv of list) {
    const r = resolveOne(cx, tv, local, env, depth, budget);
    if (r === INVALID) return INVALID;
    out = glue(out, r);
    if (out.length > MAX_VAR_OUTPUT) return INVALID;
  }
  return out;
}

/** Appends serialized tokens. var() substitutes token sequences, not text: `var(--d,.15s)var(--e,ease)` (minified
 *  tw-animate-css) is a time token then an ident, which as text would re-tokenize as one dimension `.15sease`. A
 *  space goes between two pieces that would otherwise merge into one token. */
export function glue(out: string, piece: string): string {
  return out && piece && /[\w%-]$/.test(out) && /^[\w.-]/.test(piece) ? `${out} ${piece}` : out + piece;
}

/** rule-local definition -> global env -> @property initial value -> guaranteed-invalid (null). A CSS-wide keyword as
 *  the value (CSS Variables 1 §2.3, Cascade 5 §7.3): `initial` is the initial value (the registered one, else
 *  guaranteed-invalid), `inherit`/`unset`/`revert`/`revert-layer` the inherited one, the global value at build time
 *  (a var other rules set too is a runtime reference: templates.ts runtimeRefs). */
export function lookupVar(cx: Conversion, name: string, local: VarEnv | null, env: VarEnv): Tokens | null {
  const own = local?.get(name);
  const k = own && wideKeyword(own);
  if (own && !k) return own;
  const init = cx.registered.get(name)?.initial ?? null;
  if (k === 'initial') return init;
  const global = env.get(name);
  return global && !wideKeyword(global) ? global : init;
}

/** The CSS-wide keyword a custom property's value is (alone, white space aside), else null. */
export function wideKeyword(tokens: Tokens): string | null {
  const words = tokens.filter((t: Ast) => !(t.type === 'token' && (t.value.type === 'white-space' || t.value.type === 'comment')));
  const w = words.length === 1 && words[0].type === 'token' && words[0].value.type === 'ident' ? String(words[0].value.value).toLowerCase() : '';
  return /^(inherit|initial|unset|revert|revert-layer)$/.test(w) ? w : null;
}

/** var() resolution in progress (names, outermost first) and the names found in a reference cycle: every custom
 *  property of a cycle is invalid at computed-value time, whatever fallbacks its own references have (CSS Variables 1
 *  §2.3: `--a: var(--a, red)` is invalid, so `var(--a, green)` is green). */
const resolving: string[] = [];
const inCycle = new Set<string>();

export function resolveOne(cx: Conversion, tv: Ast, local: VarEnv | null, env: VarEnv, depth: number, budget = { steps: 0 }): Resolved {
  const v = tv.value;
  switch (tv.type) {
    case 'token': return tokenToCss(v);
    case 'color': return colorToCss(cx, v);
    // a color whose alpha or light/dark side is a var(): Tailwind 3's `rgb(229 231 235 / var(--tw-bg-opacity))`
    case 'unresolved-color': {
      if (v.type === 'light-dark') {
        const l = resolveList(cx, v.light, local, env, depth, budget), d = resolveList(cx, v.dark, local, env, depth, budget);
        return l === INVALID || d === INVALID ? INVALID : `light-dark(${l}, ${d})`;
      }
      const alpha = resolveList(cx, v.alpha, local, env, depth, budget);
      return alpha === INVALID ? INVALID : unresolvedColor(v, alpha);
    }
    case 'url': return `url(${JSON.stringify(v.url)})`;
    case 'length': return num(v.value) + v.unit;
    case 'angle': return num(v.value) + v.type;
    case 'time': return v.type === 'seconds' ? num(v.value) + 's' : num(v.value) + 'ms';
    case 'resolution': return num(v.value) + v.type;
    case 'dashed-ident': return v;
    case 'animation-name': return typeof v === 'string' ? v : v?.value ?? '';
    case 'env': {
      const name = v.name?.value ?? v.name?.type ?? String(v.name);
      const idx = RUNTIME_ENV.indexOf(name);
      if (idx >= 0) return `${SENTINEL}${SENTINEL_UNITS[idx]}`;
      cx.warn('env', `env(${name}) resolved to its fallback at build time`);
      return v.fallback ? resolveList(cx, v.fallback, local, env, depth + 1, budget) : '0px';
    }
    case 'function': {
      const args = resolveList(cx, v.arguments, local, env, depth, budget);
      return args === INVALID ? INVALID : `${v.name}(${args})`;
    }
    case 'var': {
      if (++budget.steps > MAX_VAR_STEPS) return INVALID;
      const name: string = v.name.ident;
      if (!resolving.length) inCycle.clear();
      const at = resolving.indexOf(name);
      if (at >= 0) { for (const n of resolving.slice(at)) inCycle.add(n); return INVALID; }
      const val = lookupVar(cx, name, local, env);
      if (val) {
        resolving.push(name);
        let r: Resolved;
        if (++budget.steps > MAX_VAR_STEPS) return INVALID;
        try { r = resolveList(cx, val, local, env, depth + 1, budget); } finally { resolving.pop(); }
        if (r !== INVALID && !inCycle.has(name)) return r;
      }
      // `var(--x,)` has an empty (valid) fallback, `var(--x)` has none
      if (v.fallback && ++budget.steps > MAX_VAR_STEPS) return INVALID;
      return v.fallback ? resolveList(cx, v.fallback, local, env, depth + 1, budget) : INVALID;
    }
    default: cx.warn('token', `unknown token-or-value type ${tv.type}`); return '';
  }
}
