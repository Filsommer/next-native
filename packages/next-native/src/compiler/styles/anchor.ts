// CSS Anchor Positioning 1 (anchor-name, position-anchor, anchor-scope, anchor() / anchor-size(), position-area,
// position-try-*, position-visibility, @position-try, anchor-center, `container-type: anchored`): typed as text the
// runtimes' anchor pass reads after layout (iOS DOM/NNAnchors.swift, Android dom/NNAnchors.kt; SPEC §14 "CSS anchor
// positioning"). Logical sides are mapped as horizontal-tb, left to right (the runtimes lay out no vertical writing).
import type { Conversion } from './context.ts';
type Props = Record<string, unknown>;

/** A value that holds an anchor function. */
export const ANCHOR_FN = /\banchor(?:-size)?\(/i;

/** The text of an anchor value as the runtimes evaluate it: function names lower-cased, rem as px (the root font
 *  size the table resolves rem against, unless the runtime does), `attr(name type(…))` as `attr(name)` (typed attr():
 *  the runtimes read the element's attribute), white space collapsed. */
export function anchorText(cx: Conversion, txt: string): string {
  return txt.trim()
    .replace(/\battr\(\s*([^\s(),]+)[^()]*(?:\([^()]*\)[^()]*)*\)/gi, 'attr($1)')
    .replace(/\b(anchor-size|anchor|calc|min|max|clamp|attr)\(/gi, (m) => m.toLowerCase())
    .replace(/(-?(?:\d+\.?\d*|\.\d+))rem\b/gi, (_, n) => (cx.remRuntime ? `${n}rem` : `${+(Number(n) * cx.rootFontPx).toFixed(4)}px`))
    .replace(/\s+/g, ' ')
    .replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
}

/** Splits at top-level white space (not inside parentheses). */
function words(txt: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = '';
  for (const ch of txt) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (/\s/.test(ch) && depth === 0) { if (cur) out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

const INSET_SIDES: Record<string, string[]> = {
  top: ['top'], right: ['right'], bottom: ['bottom'], left: ['left'],
  'inset-block-start': ['top'], 'inset-block-end': ['bottom'], 'inset-inline-start': ['left'], 'inset-inline-end': ['right'],
};
const SIZES: Record<string, string> = {
  width: 'width', height: 'height', 'min-width': 'minWidth', 'min-height': 'minHeight', 'max-width': 'maxWidth', 'max-height': 'maxHeight',
  'inline-size': 'width', 'block-size': 'height', 'min-inline-size': 'minWidth', 'min-block-size': 'minHeight', 'max-inline-size': 'maxWidth', 'max-block-size': 'maxHeight',
};
const MARGINS: Record<string, string[]> = {
  'margin-top': ['marginTop'], 'margin-right': ['marginRight'], 'margin-bottom': ['marginBottom'], 'margin-left': ['marginLeft'],
  'margin-block-start': ['marginTop'], 'margin-block-end': ['marginBottom'], 'margin-inline-start': ['marginLeft'], 'margin-inline-end': ['marginRight'],
};
/** `inset: a b c d`, `margin: …` and their logical pairs: the four (two) sides as the shorthand's 1-4 (1-2) values. */
function sides(values: string[], keys: string[]): Props | null {
  if (keys.length === 4) {
    if (values.length < 1 || values.length > 4) return null;
    const [t, r = t, b = t, l = r] = values;
    return { [keys[0]]: t, [keys[1]]: r, [keys[2]]: b, [keys[3]]: l };
  }
  if (values.length < 1 || values.length > 2) return null;
  return { [keys[0]]: values[0], [keys[1]]: values[1] ?? values[0] };
}

/** An inset, size or margin declaration holding anchor() / anchor-size() (lightningcss leaves it untyped): its
 *  native keys with the anchor text, or null (not one of those properties). anchor() is valid in insets only,
 *  anchor-size() in insets, sizes and margins (CSS Anchor Positioning 1 §3.2, §4.1). */
export function anchorValue(cx: Conversion, target: string, txt: string): Props | null {
  const t = anchorText(cx, txt);
  const ws = words(t);
  const anchorInside = /\banchor\(/.test(t);
  const plain = (k: string) => ({ [k]: t });
  if (INSET_SIDES[target]) return plain(INSET_SIDES[target][0]);
  if (target === 'inset') return sides(ws, ['top', 'right', 'bottom', 'left']);
  if (target === 'inset-block') return sides(ws, ['top', 'bottom']);
  if (target === 'inset-inline') return sides(ws, ['left', 'right']);
  if (anchorInside) return null; // anchor() outside an inset: invalid (the declaration is dropped, as on the web)
  if (SIZES[target]) return plain(SIZES[target]);
  if (MARGINS[target]) return plain(MARGINS[target][0]);
  if (target === 'margin') return sides(ws, ['marginTop', 'marginRight', 'marginBottom', 'marginLeft']);
  if (target === 'margin-block') return sides(ws, ['marginTop', 'marginBottom']);
  if (target === 'margin-inline') return sides(ws, ['marginLeft', 'marginRight']);
  return null;
}

const DASHED = /^--[\w-]+$|^attr\([^()]+\)$/;
const AREA_WORD = /^(?:span-)?(?:left|right|top|bottom|center|start|end|self-start|self-end|x-start|x-end|y-start|y-end|self-x-start|self-x-end|self-y-start|self-y-end|inline-start|inline-end|block-start|block-end|self-inline-start|self-inline-end|self-block-start|self-block-end|all)$/;
const TACTIC = /^(?:flip-block|flip-inline|flip-start|flip-x|flip-y)$/;
const ORDERS = new Set(['normal', 'most-width', 'most-height', 'most-block-size', 'most-inline-size']);

/** A position-area value (`top`, `block-end span-inline-end`, `none`): one or two area keywords, normalized; null when
 *  invalid. */
export function positionArea(txt: string): string | null {
  const w = txt.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (w.length === 1 && w[0] === 'none') return 'none';
  if (w.length < 1 || w.length > 2 || !w.every((x) => AREA_WORD.test(x) && x !== 'span-center')) return null;
  const axis = (x: string) => (/^(?:span-)?(?:self-)?(?:left|right|x-|inline-)/.test(x) ? 'x' : /^(?:span-)?(?:self-)?(?:top|bottom|y-|block-)/.test(x) ? 'y' : '');
  if (w.length === 2 && axis(w[0]) && axis(w[0]) === axis(w[1])) return null; // two keywords of one axis
  return w.join(' ');
}

/** A position-try-fallbacks list (`none`, `flip-block, --x flip-inline, top`): each option normalized, comma-joined. */
export function tryFallbacks(txt: string): string | null {
  const t = txt.trim().toLowerCase().replace(/\s+/g, ' ');
  if (t === 'none') return 'none';
  const options = t.split(',').map((o) => o.trim());
  for (const o of options) {
    const w = o.split(' ');
    const area = positionArea(o);
    const tactics = w.filter((x) => TACTIC.test(x));
    const names = w.filter((x) => DASHED.test(x));
    if (!(area && area !== 'none') && (names.length > 1 || tactics.length + names.length !== w.length || !w.length)) return null;
  }
  return options.join(', ');
}

/** The anchor properties lightningcss does not know (`custom`): their native keys, or null (not one of them; `{}` when
 *  the value is invalid, after a warning: the declaration is dropped). */
export function anchorProp(cx: Conversion, name: string, txt: string, warn: () => void): Props | null {
  const t = anchorText(cx, txt);
  const low = t.toLowerCase();
  switch (name) {
    case 'anchor-name': { // none | <dashed-ident>#
      const names = t.split(',').map((x) => x.trim());
      if (low === 'none' || names.every((x) => DASHED.test(x))) return { anchorName: low === 'none' ? 'none' : names.join(', ') };
      warn(); return {};
    }
    case 'position-anchor': // auto | normal | none | <anchor-name>
      if (['auto', 'normal', 'none'].includes(low) || DASHED.test(t)) return { positionAnchor: ['auto', 'normal', 'none'].includes(low) ? low : t };
      warn(); return {};
    case 'anchor-scope': { // none | all | <dashed-ident>#
      const names = t.split(',').map((x) => x.trim());
      if (low === 'none' || low === 'all' || names.every((x) => DASHED.test(x))) return { anchorScope: low === 'none' || low === 'all' ? low : names.join(', ') };
      warn(); return {};
    }
    case 'position-area': { const a = positionArea(t); if (a) return { positionArea: a }; warn(); return {}; }
    case 'position-try-fallbacks': { const f = tryFallbacks(t); if (f) return { positionTryFallbacks: f }; warn(); return {}; }
    case 'position-try-order': if (ORDERS.has(low)) return { positionTryOrder: low }; warn(); return {};
    case 'position-try': { // <'position-try-order'>? <'position-try-fallbacks'>
      const first = low.split(/\s+/)[0];
      const order = ORDERS.has(first) && first !== 'normal' ? first : null;
      const f = tryFallbacks(order ? t.slice(first.length) : low.startsWith('normal ') ? t.slice(6) : t);
      if (f) return { positionTryOrder: order ?? 'normal', positionTryFallbacks: f };
      warn(); return {};
    }
    case 'position-visibility': { // always | [anchor-valid || anchor-visible || no-overflow] (the plural names: aliases)
      const w = low.split(/\s+/).map((x) => (x === 'anchors-visible' ? 'anchor-visible' : x === 'anchors-valid' ? 'anchor-valid' : x));
      if (w.length === 1 && w[0] === 'always') return { positionVisibility: 'always' };
      if (w.length && w.every((x) => x === 'anchor-valid' || x === 'anchor-visible' || x === 'no-overflow') && new Set(w).size === w.length) return { positionVisibility: w.join(' ') };
      warn(); return {};
    }
  }
  return null;
}

/** `justify-self` / `align-self` / `place-self: anchor-center` (§5.1, lightningcss leaves it untyped) and
 *  `container-type: anchored` (an anchored query container, §6), or null. */
export function anchorKeyword(target: string, txt: string): Props | null {
  const w = txt.trim().toLowerCase().replace(/^(safe|unsafe)\s+/, '').split(/\s+/);
  if ((target === 'justify-self' || target === 'align-self') && w.length === 1 && w[0] === 'anchor-center') {
    return { [target === 'justify-self' ? 'justifySelf' : 'alignSelf']: 'anchor-center' };
  }
  if (target === 'place-self' && w.includes('anchor-center') && w.length <= 2) return { alignSelf: w[0], justifySelf: w[1] ?? w[0] };
  if (target === 'container-type' && w.includes('anchored') && w.every((x) => x === 'anchored' || x === 'inline-size' || x === 'size' || x === 'scroll-state')) {
    return { containerType: w.filter((x) => x !== 'scroll-state').join(' ') };
  }
  return null;
}

/** `@container [name] anchored(fallback: …)`, which lightningcss cannot parse: rewritten as a style() query on a
 *  reserved custom property before the sheet is parsed; conditions.ts files it as the `@anchored=<option>` atom. */
export function rewriteAnchoredQueries(css: string): string {
  if (!css.includes('anchored(')) return css;
  return css.replace(/\banchored\(\s*fallback\s*:\s*([^)]*)\)/gi, (_, v) => `style(${ANCHORED_PROP}: ${String(v).trim() || 'none'})`);
}
export const ANCHORED_PROP = '--nn-anchored-fallback';

/** The option an anchored container query names, normalized as the runtimes name the option they chose (`none`: the
 *  base style; the words of an option joined by `/`: a condition key joins atoms with `+`, never a space). */
export function anchoredOption(txt: string): string {
  return txt.trim().toLowerCase().split(/\s+/).filter(Boolean).join('/') || 'none';
}
