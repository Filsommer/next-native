// Next's emitted CSS -> native style table. Pipeline:
//   parse (lightningcss AST) -> flatten + cascade order -> global var env per color scheme -> resolve var() per rule
//   and scheme -> ONE lightningcss re-parse of all resolved declarations (folds calc(), evaluates color-mix())
//   -> typed declarations to native props -> entries [order, condition, props, match?] per class / tag / parent class.
// Composed properties (shadows, filters, transforms, gradients) bypass the re-parse: they become templates over
// element-local vars that the runtime finishes after its cascade (templates.ts).
import { condKey } from './conditions.ts';
import { type Ast, Conversion, SCHEMES, type Scheme, type Tokens, type VarSetter } from './context.ts';
import { type FlatRule, flatten, type KeyframeBlock } from './flatten.ts';
import { nativeColor } from './color.ts';
import { camel, featureSettings, propName, textStyleProps, toNative, variationSettings } from './props.ts';
import { type AttrSel, matchCompounds, usesHover } from './selectors.ts';
import { COMPOSED, innerLists, isElementLocal, localRefs, registeredColorText, runtimeRefs, templateText, typedText } from './templates.ts';
import { INVALID, resolveList, unsentinel, type VarEnv, wideKeyword } from './tokens.ts';
import type { CssInput, Entry, FontFamily, Keyframe, StyleTable } from './types.ts';
import { IGNORE_PROPS, INHERITED, RUNTIME_KEYS, UA_CSS, UA_VT_CSS } from './ua.ts';
import { calcNumberOrPercent, len, round } from './values.ts';

export type { CssInput, Entry, StyleTable } from './types.ts';

export interface ConvertOptions {
  /** A script of the app sets <html>'s font size (`documentElement.style.fontSize`: root-font.ts scan): rem resolves at
   *  run time whatever the sheets say. */
  rootFontScript?: boolean;
  /** A script of the app sets a custom property on <html> (root-font.ts scan): a root font size that reads a var() is a
   *  runtime one. */
  rootVarScript?: boolean;
  /** The app opts into the OS text size (`<meta name="text-scale" content="scale">`, root-font.ts): table.textScale. */
  textScale?: boolean;
  /** The classes the root layout puts on <html> (root-font.ts htmlClasses of the payloads): their font-size rules are
   *  <html>'s (rootFontSize). */
  rootClasses?: string[];
  /** Custom properties the app's source reads in a `var()` (root-font.ts scan: an SVG `fill="var(--x)"`, an inline
   *  style, a library option): a rule's declaration of one is kept on its entry though no CSS reads it (composedVars),
   *  as a browser computes it for the markup reading it. */
  sourceVars?: Iterable<string>;
  /** maps a resolved asset URL (e.g. "/_next/static/media/x.woff2") to what the native bundle should load */
  rewriteUrl?: (url: string) => string;
  /** dev inspector: also return `debug`, where each entry's rule came from (never part of the table) */
  debug?: boolean;
}

/** Dev inspector side table: cascade order (an entry's first field) → [selector as written, enclosing at-rules
 *  outermost first (`@layer utilities`, `@media (width >= 40rem)`), "<sheet href>:<line>:<column>"]. */
export interface StyleDebug {
  rules: Record<number, [selector: string, at: string[], where: string]>;
}

export function convertStyles(cssTexts: CssInput[], o: ConvertOptions = {}): { table: StyleTable; warnings: string[]; timings: Record<string, number>; debug?: StyleDebug } {
  const t0 = performance.now();
  const cx = new Conversion();
  // route-scoped sheets (CssInput.scope): their entries carry the sheet's index into table.sheets
  const scoped = cssTexts.filter((s) => s.scope);
  const sheets = [
    { name: 'ua.css', ast: cx.parse(UA_CSS + UA_VT_CSS, 'ua.css'), origin: 'ua' as const, css: o.debug ? UA_CSS + UA_VT_CSS : undefined },
    ...cssTexts.map((s) => ({ name: s.href, ast: cx.parse(s.css, s.href), origin: 'author' as const, css: o.debug ? s.css : undefined,
      ...(s.scope ? { scoped: scoped.indexOf(s) } : {}) })),
  ];
  const tParse = performance.now();
  const { rules, knownClasses, keyframes: keyframeBlocks, layers, layerDeclarations } = flatten(cx, sheets);
  cx.behaviors = rules.some((r) => r.decls.some(setsBehavior));
  cx.timelines = rules.some((r) => r.decls.some((d: Ast) => d.property === 'animation-timeline' || d.value?.propertyId?.property === 'animation-timeline'));
  splitVarBlocks(rules);
  const { env, rootDefs, rootAt } = buildVarEnv(cx, rules);
  varSetters(cx, rules);
  const computedAtRoot = runtimeRootVars(cx, env, rootDefs, rules);
  rootFontSize(cx, rules, env, o);
  cx.rootEnv = env;
  // what declarations resolve against at build time: the global vars but those only the runtime knows on an element
  const buildEnv = Object.fromEntries(SCHEMES.map((s) => [s, new Map([...env[s]].filter(([k]) => !cx.runtimeVars.has(k)))])) as Record<Scheme, VarEnv>;
  rootValues(cx, env, buildEnv, computedAtRoot);
  const tCascade = performance.now();
  const globalVars: VarEnv = new Map([...buildEnv.dark, ...buildEnv.light]);
  const composedVars = composedVarClosure(cx, [...rules.map((r, order) => ({ decls: r.decls, rule: { order, pseudo: pseudoOf(r) } })),
    ...keyframeBlocks.map((k) => ({ decls: k.decls, keyframe: true }))], globalVars, o.sourceVars);
  const { classes, tags, children, descendants, keyframes, scriptEntries, globals } = emitEntries(cx, rules, keyframeBlocks, buildEnv, composedVars);
  const script = emitScriptVars(cx, scriptEntries, globals, buildEnv, rootDefs);
  // as one string: decoding it at launch is a scan (most apps never switch); the runtimes parse it the first time
  const scriptVars = script && { names: script.names, data: JSON.stringify({ entries: script.entries, ...(script.root ? { root: script.root } : {}) }) };
  for (const k of knownClasses) classes[k] ??= [];
  // the theme classes a shim puts on <html> (`.light`, `.dark` vars blocks) are known, even without entries
  for (const r of rules) { const theme = rootTheme(r); if (theme?.[0] === 'class') classes[theme[1]] ??= []; }
  for (const k of [...Object.keys(children), ...Object.keys(descendants)]) classes[k] ??= [];
  // marker classes that only other selectors test (`group`, `peer`) are known too
  for (const r of rules) for (const m of matchCompounds(r.sel.match)) for (const c of m.c ?? []) classes[c] ??= [];
  const table: StyleTable = {
    v: 1,
    rem: cx.rootFontPx,
    ...(cx.remRuntime ? { remRuntime: true as const } : {}),
    ...(o.textScale ? { textScale: true as const } : {}),
    ua: Math.max(0, rules.findIndex((r) => r.rank! >= 1)),
    ...(rules.some((r) => r.important && r.origin === 'author') ? { important: rules.findIndex((r) => r.important && r.origin === 'author') } : {}),
    inherited: INHERITED,
    vars: emitVars(cx, env, rootDefs, cssTexts.map((c) => c.css), script),
    initial: emitInitials(cx, buildEnv.light),
    local: [...composedVars].filter((name) => isElementLocal(cx, name)).sort(),
    fonts: emitFonts(cx, o.rewriteUrl),
    tags,
    classes,
    children,
    ...(Object.keys(descendants).length ? { descendants } : {}),
    keyframes,
    unsupported: cx.unsupported,
    ...(cx.darkRoot ? { darkRoot: cx.darkRoot } : {}),
    ...(cx.darkRoot && cx.darkSystem ? { darkSystem: true as const } : {}),
    ...(cx.darkRoot && cx.darkSystem && cx.lightRoot ? { lightRoot: cx.lightRoot } : {}),
    ...(Object.keys(cx.counterStyles).length ? { counterStyles: cx.counterStyles } : {}),
    ...(cx.positionTry.length ? { positionTry: emitPositionTry(cx) } : {}),
    ...(scoped.length ? { sheets: scoped.map((s) => sheetKey(s.href)) } : {}),
    ...(scoped.some((s) => s.scope === 'root') ? { rootSheets: scoped.flatMap((s, i) => (s.scope === 'root' ? [i] : [])) } : {}),
    ...(scoped.some((s) => s.chunks) ? { sheetChunks: scoped.flatMap((s) => (s.chunks ?? []).map((c) => [sheetKey(s.href), ...c])) } : {}),
    ...(scoped.length ? { groups: cascadeGroups(rules) } : {}),
    ...(layerDeclarations ? { layerDeclarations } : {}),
    // `rootVars` / `rootAt`: each folded :root var and the cascade order of its last unconditional declaration (a run-time
    // :root rule before it loses the var: runtime/web/sheets.js)
    cascade: { layers, runs: cascadeRuns(rules), end: rules.length, ...(rootAt.size ? { rootVars: [...rootAt.keys()], rootAt: [...rootAt.values()] } : {}) },
    ...(scriptVars ? { scriptVars } : {}),
    ...(Object.keys(cx.syntax).length ? { syntax: Object.fromEntries(Object.entries(cx.syntax).sort()) } : {}),
  };
  // some value holds a `light-dark(…)` template (color.ts schemed): the runtimes resolve it in finished templates only then
  if (JSON.stringify(table).includes('light-dark(')) table.lightDark = true;
  const t1 = performance.now();
  const ms = (a: number, b: number) => +(b - a).toFixed(2);
  const timings = { parse: ms(t0, tParse), cascade: ms(tParse, tCascade), emit: ms(tCascade, t1), total: ms(t0, t1) };
  return { table, warnings: cx.warnings, timings, ...(o.debug ? { debug: debugTable(rules, table) } : {}) };
}

/** @position-try rules (CSS Anchor Positioning 1 §5.2): each name's declarations as native props (the accepted
 *  properties only: insets, margins, sizes, self-alignment, position-anchor, position-area; others are dropped with a
 *  warning, as on the web). A later rule of a name replaces an earlier one. */
const TRY_KEYS = /^(top|right|bottom|left|margin(Top|Right|Bottom|Left)|(min|max)?(Width|Height)|width|height|alignSelf|justifySelf|positionAnchor|positionArea)$/;
function emitPositionTry(cx: Conversion): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const r of cx.positionTry) {
    const props: Record<string, unknown> = {};
    for (const d of r.decls) {
      for (const [k, v] of Object.entries(toNative(cx, d, 'light', r.where))) {
        if (TRY_KEYS.test(k)) props[k] = v;
        else cx.warn('property', `@position-try ${r.name}: ${k} is not allowed in a position-try rule`, r.where);
      }
    }
    out[r.name] = props;
  }
  return out;
}

/** Where the rules behind the table's entries came from (only the orders some entry uses). */
function debugTable(rules: FlatRule[], table: StyleTable): StyleDebug {
  const out: StyleDebug = { rules: {} };
  for (const bucket of [table.tags, table.classes, table.children, table.descendants ?? {}]) {
    for (const entries of Object.values(bucket)) {
      for (const [order] of entries) {
        const r = rules[order];
        if (r && !(order in out.rules)) out.rules[order] = [r.text ?? '', (r.at ?? []).filter(Boolean), r.where];
      }
    }
  }
  return out;
}

/** `transition-behavior`, or a `transition` shorthand lightningcss left untyped with `allow-discrete` in it. */
const setsBehavior = (d: Ast): boolean => (d.property === 'custom' && d.value.name === 'transition-behavior')
  || (d.property === 'unparsed' && d.value.propertyId.property === 'transition'
    && d.value.value.some((t: Ast) => t.type === 'token' && t.value.type === 'ident' && String(t.value.value).toLowerCase() === 'allow-discrete'));
const isRootTarget = (r: FlatRule) => r.sel.target.kind === 'root' || (r.sel.target.kind === 'tag' && r.sel.target.name === 'html');
const isCustomProp = (d: Ast) => d.property === 'custom' && d.value.name.startsWith('--');
/** `--native-*` custom properties (SPEC §10) reach the runtime as resolved per-element values, in every rule target and
 *  color scheme; the runtime decides what they mean (materials, presentations) and how they inherit. */
const isNativeProp = (d: Ast) => isCustomProp(d) && d.value.name.startsWith('--native-');

/** Rules that can set <html>'s font size: :root / html, and a class or attribute of <html> (`html.large`, `:root[data-size]`). */
const onHtml = (r: FlatRule) => isRootTarget(r) || (r.sel.target.kind === 'class' && r.sel.match?.t === 'html');
/** A font-size declaration, or the `font` shorthand (its size). */
const isFontSize = (d: Ast) => d.property === 'font-size' || d.property === 'font'
  || (d.property === 'unparsed' && (d.value.propertyId?.property === 'font-size' || d.value.propertyId?.property === 'font'));
const ABSOLUTE_SIZES: Record<string, number> = { 'xx-small': 9, 'x-small': 10, small: 13, medium: 16, large: 18, 'x-large': 24, 'xx-large': 32, 'xxx-large': 48 };

/** <html>'s font size in px when nothing can change it at run time, else null: px, %, em / rem (of the initial 16 px),
 *  the absolute keywords, calc() sums of those, and a var() whose value is one of them and that nothing else sets. */
function constantRootFont(cx: Conversion, d: Ast, env: Record<Scheme, VarEnv>): number | null {
  const size = (v: Ast): number | null => {
    if (v == null) return null;
    switch (v.type) {
      case 'length': return size(v.value);
      case 'percentage': return 16 * v.value;
      case 'absolute': return ABSOLUTE_SIZES[v.value] ?? null;
      case 'relative': return v.value === 'larger' ? 16 * 1.2 : v.value === 'smaller' ? 16 / 1.2 : null;
      case 'dimension': case 'value': return size(v.value);
      case 'calc': return size(v.value);
      case 'function': return v.value?.type === 'calc' ? size(v.value.value) : null;
      case 'sum': { const [a, b] = (v.value as Ast[]).map(size); return a != null && b != null ? a + b : null; }
    }
    if (typeof v.value !== 'number') return null;
    switch (v.unit) {
      case 'px': return v.value;
      case 'em': case 'rem': return 16 * v.value;
      case 'pt': return (v.value * 4) / 3;
    }
    return null;
  };
  if (d.property === 'font-size') return size(d.value);
  if (d.property === 'font') return d.value?.size ? size(d.value.size) : 16;
  // a var(): its value at the root, when the same in both schemes and no other rule or script can set it
  const tokens: Tokens = d.value.value;
  const names = varRefs(tokens);
  if (!names.size || [...names].some((n) => cx.runtimeVars.has(n) || cx.declaredVars.has(n) || cx.promoted.has(n))) return null;
  const [light, dark] = SCHEMES.map((s) => resolveList(cx, tokens, null, env[s]));
  if (light === INVALID || light !== dark) return null;
  const m = /^\s*(-?\d*\.?\d+)(px|r?em|%)\s*$/.exec(light);
  if (m) return +m[1] * (m[2] === 'px' ? 1 : m[2] === '%' ? 0.16 : 16);
  return ABSOLUTE_SIZES[light.trim()] ?? null;
}

/** Whether rem can be folded to px at build time: <html>'s font size is a constant no rule, condition or script changes
 *  (cx.rootFontPx, folded by values.ts dim), or the runtimes resolve rem against the root element's computed font size
 *  (cx.remRuntime): a viewport- or container-relative size (`html { font-size: clamp(14px, 1vw + 12px, 18px) }`), one
 *  under a media or container query or a class / attribute / state of <html>, a var() something else sets, a route's
 *  sheet, a script (`rootFontScript`) or the Android text-scale opt-in (`textScale`: the initial size follows the OS). */
function rootFontSize(cx: Conversion, rules: FlatRule[], env: Record<Scheme, VarEnv>, o: ConvertOptions): void {
  let runtime = !!o.rootFontScript || !!o.textScale, constant: number | null = 16, varScript = false;
  const classes = new Set(o.rootClasses ?? []);
  // a class the root layout puts on <html> (Tailwind's `text-[15px]`, `md:text-lg` there): runtime rem (other elements
  // may have the class too, and their rem is of the root's size while the root's own is of the initial one)
  const htmlClass = (r: FlatRule) => r.sel.target.kind === 'class' && classes.has(r.sel.target.name) && (!r.sel.match || r.sel.match.t === 'html');
  for (const r of rules) {
    if (r.origin !== 'author' || !(onHtml(r) || htmlClass(r)) || r.atoms.includes('can-hover')) continue;
    const d = r.decls.filter(isFontSize).pop();
    if (!d) continue;
    const conditional = r.atoms.some((a) => a !== 'no-hover') || r.sel.states.length || r.sel.match || r.sheet !== undefined || htmlClass(r);
    if (conditional) { runtime = true; continue; }
    constant = constantRootFont(cx, d, env); // the last unconditional one wins (rules are in cascade order)
    // a var() a script may set on <html> (`setProperty('--base', '20px')`): runtime, starting from the sheets' value
    if (o.rootVarScript && d.property === 'unparsed' && varRefs(d.value.value).size) varScript = true; else varScript = false;
  }
  if (constant == null || varScript) runtime = true;
  cx.rootFontPx = constant != null ? round(constant) : 16;
  cx.remRuntime = runtime;
}

/** Global custom properties per scheme: :root/:host/html definitions in cascade order (dark overrides from
 *  prefers-color-scheme), plus inheritable vars defined by exactly one class (next/font `variable` classes that the
 *  root layout puts on <html>). Also detects the rem base from an author `html{font-size}`. */
function buildVarEnv(cx: Conversion, rules: FlatRule[]): { env: Record<Scheme, VarEnv>; rootDefs: Record<Scheme, VarEnv>; rootAt: Map<string, number> } {
  const env: Record<Scheme, VarEnv> = { light: new Map(), dark: new Map() };
  const shared = sharedScopedVars(rules);
  // a route-scoped sheet's var that another sheet defines or reads too: per element (<html> entries of its sheet)
  const scopedVar = (r: FlatRule, d: Ast) => r.sheet !== undefined && isCustomProp(d) && shared.has(d.value.name);
  const classVarDefs = new Map<string, { cls: string; val: Tokens }[]>();
  // vars some element sets only under a condition (`data-snap-points:[--drawer-content-height:100dvh]`) stay per element
  const conditional = new Set<string>();
  // dark mode themed on <html> (a `.dark` / `[data-theme=dark]` block of vars): the scheme's root vars, in cascade
  // order with :root's; the runtime then reads the scheme (`dark` / `light` atoms, light-dark()) from <html> (a theme
  // shim sets it, or the page's own <html> has it), not the system appearance. A real prefers-color-scheme condition
  // still means the system's appearance there (`os-dark` / `os-light`): an appearance setting's "system" tokens
  // (`@media (prefers-color-scheme: dark) { :root.system {…} }`), create-next-app's root block left in a shadcn sheet
  // (the chatbot) and media `dark:` utilities follow the OS as in Chrome, whatever <html>'s class.
  // a light theme block is <html>'s light scheme unless it gives a token :root defines another value (dark first:
  // `:root { dark } .light { light }`): then it is a class on <html> setting vars, as in CSS, and without the class the
  // page has :root's tokens in either scheme (`:root, :root.light` (the Shop), `.light` beside `.dark` repeat :root's;
  // Mantine's light attribute block has tokens :root lacks). Any of :root's values: Next's build repeats the blocks
  // under `@supports (color: lab(…))`
  const base = new Set<string>();
  for (const r of rules) if (isRootTarget(r) && !r.atoms.length && !r.sel.states.length && !r.sel.match && r.sheet === undefined) for (const d of r.decls) if (isCustomProp(d)) base.add(d.value.name).add(`${d.value.name}:${valueKey(cx, d.value.value)}`);
  const lightOther = new Set(rules.filter((r) => rootTheme(r)?.[1] === 'light' && r.decls.some((d) => base.has(d.value.name) && !base.has(`${d.value.name}:${valueKey(cx, d.value.value)}`))));
  const themeOf = (r: FlatRule) => (r.decls.some((d) => scopedVar(r, d)) || lightOther.has(r) ? null : rootTheme(r)); // a route-scoped sheet's theme block: entries
  const themes = rules.filter((r) => themeOf(r)?.[1] === 'dark');
  // the same tokens in the theme block and in a media block on :root (Tailwind's `@custom-variant dark` over both:
  // `:root { @variant dark {…} }`, the Shop): the dark scheme of the vars is <html>'s theme or the system's appearance
  // (StyleTable.darkSystem), folded per scheme as before; the media block keeps meaning that scheme (`dark`), every
  // other prefers-color-scheme condition the system's appearance (`os-dark`, below), as Chrome reads the media query
  // and the selectors apart (a media `dark:` utility under `<html class=light>` on a dark system applies)
  const media = rules.filter((r) => isRootTarget(r) && !r.sel.match && r.sheet === undefined && r.atoms.length === 1 && r.atoms[0] === 'dark' && r.decls.every(isCustomProp));
  const tokens = (rs: FlatRule[]) => new Map(rs.flatMap((r) => r.decls.map((d) => [d.value.name as string, valueKey(cx, d.value.value)] as const)));
  const [themeVars, mediaVars] = [tokens(themes), tokens(media)];
  cx.darkSystem = mediaVars.size > 0 && mediaVars.size === themeVars.size && [...mediaVars].every(([k, v]) => themeVars.get(k) === v);
  // a light theme block (`:root.light`, the Shop's `:root, :root.light`, `[data-theme=light]` beside `.dark`) later in
  // cascade order beats the media block while <html> has it: the system's dark is the scheme only without it
  // (StyleTable.lightRoot; the runtimes re-read the scheme at every flush: rootIsDark)
  const lightIdx = rules.findIndex((l, i) => themeOf(l)?.[1] === 'light' && media.some((m) => rules.indexOf(m) < i) &&
    l.decls.some((d) => mediaVars.has(d.value.name)));
  if (cx.darkSystem && lightIdx >= 0) cx.lightRoot = themeOf(rules[lightIdx]);
  if (themes.length) {
    const scheme = new Set(cx.darkSystem ? media : []);
    for (const r of rules) if (!scheme.has(r) && r.atoms.some((a) => a === 'dark' || a === 'light')) r.atoms = r.atoms.map((a) => (a === 'dark' || a === 'light' ? `os-${a}` : a));
  }
  // the last rule (cascade order) setting a var on :root unconditionally, or in the dark theme block (precedence below)
  const rootAt = new Map<string, number>(), darkAt = new Map<string, number>(), lightAt = new Map<string, number>();
  const lightTheme = new Map<string, [string, string]>(); // the light theme block of lightAt's index (indices move below)
  const rootRule = new Map<string, FlatRule>(); // rootAt's rule (its cascade order once the splits below are in)
  for (const [i, r] of rules.entries()) {
    const theme = themeOf(r);
    if (theme) {
      const value = theme[1];
      if (value === 'dark') {
        if (cx.darkRoot && cx.darkRoot.join() !== theme.join()) { cx.warn('vars', `dark mode on <html> themed twice (${cx.darkRoot.join('=')}, ${theme.join('=')}): using the first`, r.where); continue; }
        cx.darkRoot = theme;
        for (const d of r.decls) darkAt.set(d.value.name, i);
      } else for (const d of r.decls) { lightAt.set(d.value.name, i); lightTheme.set(d.value.name, theme); }
      for (const d of r.decls) env[value as Scheme].set(d.value.name, d.value.value);
      cx.themeBlocks.add(r);
      continue;
    }
    for (const d of r.decls) {
      if (!isCustomProp(d)) continue;
      const name: string = d.value.name;
      if (isRootTarget(r)) {
        // phones and tablets have a coarse pointer and no hover: root vars for them apply (a touch type scale,
        // `@media (pointer: coarse) { :root { --text-sm: … } }`), those for a fine pointer never do
        if (r.atoms.includes('can-hover')) continue;
        const other = [...r.atoms, ...r.sel.states].filter((a) => a !== 'light' && a !== 'dark' && a !== 'no-hover'); // `ios:` too
        // a root block under another condition (`@media (width >= 40rem)`, `ios:`) or a class or attribute of <html>
        // other than a theme's (`:root[data-theme-preset=x]`, `html[data-mac-desktop]`): <html>'s entry (emitEntries),
        // its vars inherited from there (runtimeRootVars)
        // a route-scoped sheet's root vars too: they apply on <html> once the sheet is loaded (the runtime's filter)
        if (other.length || r.sel.match || scopedVar(r, d)) { cx.rootEntries.add(r); cx.declaredVars.add(name); continue; }
        for (const s of SCHEMES) if (!r.atoms.includes(s === 'light' ? 'dark' : 'light')) env[s].set(name, d.value.value);
        if (!r.atoms.includes('dark') && !r.atoms.includes('light')) { rootAt.set(name, i); rootRule.set(name, r); }
      } else if (!isNativeProp(d)) cx.declaredVars.add(name);
      if (isRootTarget(r)) continue;
      if (r.sel.target.kind === 'class' && r.atoms.length === 0 && r.sel.states.length === 0 && !r.sel.match && !isNativeProp(d) && !scopedVar(r, d)) {
        const reg = cx.registered.get(name);
        if (reg && !reg.inherits) continue; // element-local (--tw-*): resolved per rule
        // a CSS-wide keyword (`--a: inherit`) or a reference to itself (a cycle) is the element's, never a global value
        if (wideKeyword(d.value.value) || varRefs(d.value.value).has(name)) { conditional.add(name); continue; }
        const defs = classVarDefs.get(name) ?? [];
        defs.push({ cls: r.sel.target.name, val: d.value.value });
        classVarDefs.set(name, defs);
      } else conditional.add(name);
    }
  }
  // <html>'s entry of a root block under a condition beats :root's vars at run time; in CSS a definition later in
  // cascade order (specificity, layer, source) beats it: an unconditional :root one always (the var leaves the entry),
  // the dark theme block's while <html> has the theme (the var stays for the `light` scheme only), a light theme
  // block's while <html> has that one (the var's entry gets `:not(.light)`)
  for (let i = rules.length - 1; i >= 0; i--) {
    const r = rules[i];
    if (!cx.rootEntries.has(r) || r.sheet !== undefined || r.important) continue;
    const beaten = (at: Map<string, number>, d: Ast) => isCustomProp(d) && (at.get(d.value.name) ?? -1) > i;
    const kept = r.decls.filter((d) => !beaten(rootAt, d));
    const split = kept.filter((d) => beaten(darkAt, d) || beaten(lightAt, d));
    if (kept.length === r.decls.length && !split.length) continue;
    r.decls = kept.filter((d) => !split.includes(d));
    if (!r.decls.length) cx.rootEntries.delete(r);
    const parts = new Map<string, FlatRule>(); // by the light theme beating the var ("" none) and the dark theme's
    for (const d of split) {
      const light = beaten(lightAt, d) ? lightTheme.get(d.value.name)! : null, dark = beaten(darkAt, d);
      const key = `${light?.join('=') ?? ''} ${dark}`;
      if (!parts.has(key)) {
        const m = r.sel.match ?? {}, not = light && (light[0] === 'class' ? { c: ['light'] } : { a: [[light[0], '=', 'light'] as AttrSel] });
        const sel = not ? { ...r.sel, match: { ...m, n: [...(m.n ?? []), not] } } : r.sel;
        parts.set(key, { ...r, sel, atoms: dark ? [...r.atoms, 'light'] : r.atoms, decls: [] });
      }
      parts.get(key)!.decls.push(d);
    }
    for (const part of [...parts.values()].reverse()) { rules.splice(i + 1, 0, part); cx.rootEntries.add(part); }
  }
  // several classes with different values (`[--peek:1rem]`, `[--peek:0.75rem]`): each element has its own
  const differs = (name: string) => new Set(classVarDefs.get(name)!.map((d) => JSON.stringify(d.val))).size > 1;
  // a root definition wins, unless it is invalid at computed time: Tailwind's `@theme inline { --font-sans:
  // var(--font-sans) }` (the shop) defines the var through itself, and the next/font `__variable` class on <html>
  // is what the browser uses
  const rootWins = (name: string) => {
    const root = env.light.get(name);
    return root !== undefined && resolveList(cx, root, null, env.light) !== INVALID;
  };
  // a var another rule's custom property reads (`.c0-root { --c0-default: var(--c0-font) }`, full-calendar G5) resolves
  // where that property is declared, which the class may not be on: the runtime's (only root vars read it as global:
  // runtimeRootVars)
  const elementReads = new Set<string>();
  for (const r of rules) {
    const root = isRootTarget(r) || cx.themeBlocks.has(r) || cx.rootEntries.has(r);
    for (const d of r.decls) {
      if (untypedTokens(d)) {
        // A class can be absent or removed from the reader's ancestor chain, even on <html>.
        // Without a fallback the declaration must then be invalid at computed value time.
        varRefs(d.value.value, elementReads);
      } else if (!root && isCustomProp(d) && !isNativeProp(d)) {
        for (const n of varRefs(d.value.value)) if (n !== d.value.name) elementReads.add(n);
      }
    }
  }
  const candidates = new Set([...classVarDefs.keys()].filter((name) => !rootWins(name) && !conditional.has(name) && !differs(name) && !elementReads.has(name)));
  // a class var reading vars only an element provides (Base UI's inline `--drawer-swipe-progress`), directly or
  // through other class vars, is the element's too
  const readsElementVars = (tokens: Tokens): boolean => tokens.some((t: Ast) =>
    (t.type === 'var' && !env.light.has(t.value.name.ident) && !cx.registered.has(t.value.name.ident) && !candidates.has(t.value.name.ident))
    || (t.type === 'var' && t.value.fallback && readsElementVars(t.value.fallback))
    || innerLists(t).some(readsElementVars));
  for (let changed = true; changed;) {
    changed = false;
    for (const name of candidates) {
      if (classVarDefs.get(name)!.some((d) => readsElementVars(d.val))) { candidates.delete(name); changed = true; }
    }
  }
  const rootDefs = { light: new Map(env.light), dark: new Map(env.dark) };
  for (const [name, defs] of classVarDefs) {
    if (!candidates.has(name)) continue;
    cx.promoted.add(name);
    const texts = new Set(defs.map((d) => resolveList(cx, d.val, null, env.light)));
    if (texts.size > 1) cx.warn('vars', `${name} defined by several classes (${defs.map((d) => d.cls).join(', ')}); using .${defs[0].cls}`);
    for (const s of SCHEMES) env[s].set(name, defs[0].val);
  }
  return { env, rootDefs, rootAt: new Map([...rootRule].map(([name, r]) => [name, rules.indexOf(r)])) };
}

/** The custom properties a route-scoped sheet sets that another sheet (global or scoped) sets or reads too: only those differ by the sheets a document has loaded. One that only its own sheet sets and reads
 *  (the WPT harness's per-page vars, a page module's own) keeps the global path: its readers apply with its sheet. */
function sharedScopedVars(rules: FlatRule[]): Set<string> {
  const setBy = new Map<string, Set<number>>(), readBy = new Map<string, Set<number>>();
  const add = (m: Map<string, Set<number>>, name: string, sheet: number) => (m.get(name) ?? m.set(name, new Set()).get(name)!).add(sheet);
  for (const r of rules) {
    const sheet = r.sheet ?? -1;
    for (const d of r.decls) {
      if (isCustomProp(d)) add(setBy, d.value.name, sheet);
      for (const n of declVarRefs(d)) add(readBy, n, sheet);
    }
  }
  const shared = new Set<string>();
  for (const r of rules) {
    if (r.sheet === undefined) continue;
    for (const d of r.decls) {
      if (!isCustomProp(d)) continue;
      const name = d.value.name;
      const others = [...setBy.get(name)!, ...(readBy.get(name) ?? [])].some((s) => s !== r.sheet);
      if (others) shared.add(name);
    }
  }
  return shared;
}

/** The var names a declaration's value references, at any depth (fallbacks and functions included). */
function declVarRefs(d: Ast): Set<string> {
  const out = new Set<string>();
  const walk = (v: unknown, depth: number) => {
    if (depth > 64 || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    const o = v as Record<string, any>;
    if (o.type === 'var' && typeof o.value?.name?.ident === 'string') out.add(o.value.name.ident);
    for (const x of Object.values(o)) walk(x, depth + 1);
  };
  walk(d.value, 0);
  return out;
}

/** The var names a token list references, including nested fallbacks. */
function varRefs(tokens: Tokens | null | undefined, out = new Set<string>(), depth = 0): Set<string> {
  if (depth > 32) return out;
  for (const t of tokens ?? []) {
    if (t.type === 'var') {
      out.add(t.value.name.ident);
      if (t.value.fallback) varRefs(t.value.fallback, out, depth + 1);
    }
    for (const inner of innerLists(t)) varRefs(inner, out, depth + 1);
  }
  return out;
}

/** Global vars whose value on an element only the runtime knows (cx.runtimeVars): CSS gives an element the nearest
 *  ancestor's value of an inherited custom property, and :root's only when no ancestor sets it.
 *  1. A root var another rule sets to another value: an <html> entry (a theme preset), a class (next/font's variable
 *     class on <body> next to Tailwind's `--font-sans` theme default, `.theme-blue .theme-container { --primary }`).
 *  2. A root var reading a var a class defines (`:root { --default-font-family: var(--font-geist-sans) }` with next/font's
 *     class, Tailwind's `@theme inline { --font-sans: var(--font-sans) }`): it resolves on <html>, which has the class or
 *     not (create-next-app puts it on <body>: Chrome falls back), so the table keeps it as text with the var() and the
 *     runtime resolves it there; the promoted class vars it reads are not global then. */
function runtimeRootVars(cx: Conversion, env: Record<Scheme, VarEnv>, rootDefs: Record<Scheme, VarEnv>, rules: FlatRule[]): Set<string> {
  for (const name of env.light.keys()) {
    if (isElementLocal(cx, name)) continue;
    const own = new Set(SCHEMES.map((s) => valueKey(cx, env[s].get(name))));
    // `--a: inherit` (unset, revert, revert-layer) is the parent's value: :root's where no other rule sets another one;
    // a setter under the system's appearance applies in either theme scheme: harmless only with the value of both
    // and one applying in one scheme only (`light+os-dark`) with that scheme's value
    const same = (s: VarSetter) => (s.os === true ? own.size === 1 && own.has(s.value) : s.os ? valueKey(cx, env[s.os].get(name)) === s.value : own.has(s.value));
    if ((cx.setters.get(name) ?? []).some((s) => !same(s) && !/^(inherit|unset|revert|revert-layer)$/i.test(s.value))) cx.runtimeVars.add(name);
  }
  // vars <html>'s own entries set (a theme preset's `--radius`): a root var reading one computes on <html> with it
  const onHtml = new Set<string>();
  for (const r of rules) if (cx.rootEntries.has(r)) for (const d of r.decls) if (isCustomProp(d)) onHtml.add(d.value.name);
  // a root definition that reads itself (`--font-sans: var(--font-sans)`, Tailwind's `@theme inline` passing next/font's
  // variable through) is a cycle, invalid at computed time (CSS Variables 1 §3): :root does not define it
  const definedAtRoot = (n: string, s: Scheme) => rootDefs[s].has(n) && !varRefs(rootDefs[s].get(n)).has(n);
  const elementVar = (n: string) => cx.promoted.has(n) || onHtml.has(n)
    || (!definedAtRoot(n, 'light') && !definedAtRoot(n, 'dark') && cx.declaredVars.has(n) && !isElementLocal(cx, n));
  const reads = (name: string, seen: Set<string>): boolean => {
    if (seen.has(name)) return false;
    seen.add(name);
    return SCHEMES.some((s) => [...varRefs(rootDefs[s].get(name))].some((n) => elementVar(n) || ((rootDefs.light.has(n) || rootDefs.dark.has(n)) && reads(n, seen))));
  };
  const rootNames = new Set([...rootDefs.light.keys(), ...rootDefs.dark.keys()]);
  for (const name of rootNames) {
    if (reads(name, new Set())) { cx.runtimeVars.add(name); cx.rootTemplates.add(name); }
  }
  // a root var reading one only classes override (`--radius-sm: calc(var(--radius) - 4px)` next to shadcn's
  // `.theme-x { --radius }`) computes on <html> with :root's value: the build resolves it so (rootValues)
  const readsRuntime = (name: string, seen: Set<string>): boolean => {
    if (seen.has(name)) return false;
    seen.add(name);
    return SCHEMES.some((s) => [...varRefs(env[s].get(name))].some((n) => cx.runtimeVars.has(n) || (env[s].has(n) && readsRuntime(n, seen))));
  };
  const reading = [...env.light.keys()].filter((name) => !cx.runtimeVars.has(name) && readsRuntime(name, new Set()));
  // a promoted class var reading one (`[--avatar-size:--spacing(6.5)]`) computes where the class is, under whatever
  // theme class: the element's (runtime)
  for (const name of reading) if (cx.promoted.has(name) && !rootNames.has(name)) cx.runtimeVars.add(name);
  return new Set(reading.filter((name) => rootNames.has(name)));
}

/** The root vars `names` as they compute on <html>: their definitions resolved with :root's values of the vars they read
 *  (runtime vars included), typed again (one lightningcss parse), in the build env. */
function rootValues(cx: Conversion, env: Record<Scheme, VarEnv>, buildEnv: Record<Scheme, VarEnv>, names: Set<string>): void {
  const items: { s: Scheme; name: string; text: string }[] = [];
  for (const s of SCHEMES) for (const name of names) {
    const tokens = env[s].get(name);
    if (!tokens) continue;
    const text = resolveList(cx, tokens, null, env[s]);
    if (text !== INVALID) items.push({ s, name, text: text.trim() });
  }
  if (!items.length) return;
  const ast = cx.parse(items.map((it, i) => `.r${i}{--v:${it.text}}`).join('\n'), 'root-values.css');
  for (const rule of ast.rules) {
    if (rule.type !== 'style') continue;
    const it = items[+rule.value.selectors[0][0].name.slice(1)];
    const d = rule.value.declarations.declarations[0];
    if (it && d && isCustomProp(d)) buildEnv[it.s].set(it.name, d.value.value);
  }
}

type Props = Record<string, unknown>;
/** `unset`: a value invalid at computed time (its own warning given): what the runtimes do not take is left out quietly */
type Slot = { kind: 'typed'; d: Ast } | { kind: 'text'; idx: number; approx?: boolean; unset?: boolean; legacy?: boolean } | { kind: 'composed'; key: string; text: string | null };
const VAR_OR_ENV = /"type":"(var|env)"/;
const composedKey = (d: Ast): string | undefined =>
  COMPOSED[d.property === 'unparsed' ? d.value.propertyId.property : d.property === 'custom' ? d.value.name : d.property];
/** CSS's units (Values 4 §6–7, plus flex, frequency and resolution): a dimension with another unit is invalid. */
const CSS_UNITS = new Set(['px', 'cm', 'mm', 'q', 'in', 'pt', 'pc', 'em', 'rem', 'ex', 'rex', 'ch', 'rch', 'cap', 'rcap', 'ic', 'ric', 'lh', 'rlh',
  'vw', 'vh', 'vi', 'vb', 'vmin', 'vmax', 'svw', 'svh', 'svi', 'svb', 'svmin', 'svmax', 'lvw', 'lvh', 'lvi', 'lvb', 'lvmin', 'lvmax',
  'dvw', 'dvh', 'dvi', 'dvb', 'dvmin', 'dvmax', 'cqw', 'cqh', 'cqi', 'cqb', 'cqmin', 'cqmax', 'deg', 'grad', 'rad', 'turn', 's', 'ms',
  'hz', 'khz', 'dpi', 'dpcm', 'dppx', 'x', 'fr']);
/** The first dimension token with a unit CSS does not have (`linear-gradient(90degree, …)`), in functions too. */
function unknownUnit(tokens: Ast[]): string | null {
  for (const t of tokens ?? []) {
    if (t.type === 'token' && t.value.type === 'dimension' && !CSS_UNITS.has(String(t.value.unit).toLowerCase())) return t.value.unit;
    if (t.type === 'function') { const u = unknownUnit(t.value.arguments); if (u != null) return u; }
  }
  return null;
}
/** Properties lightningcss does not type (`custom`) keep their tokens like `unparsed` ones. */
const untypedTokens = (d: Ast): boolean => d.property === 'unparsed' || (d.property === 'custom' && !d.value.name.startsWith('--'));

/** `animation` and its longhands read element-local vars that other classes set (tw-animate-css: `animate-in` reads
 *  `--tw-duration` from `duration-100`, `--tw-ease` from `ease-out`): they are finished per element at runtime. */
const RUNTIME_ANIMATION = new Set(['animation', 'animation-name', 'animation-duration', 'animation-timing-function', 'animation-delay',
  'animation-iteration-count', 'animation-direction', 'animation-fill-mode']);

/** A rule as the var logic sees it: its cascade order and the pseudo-element it styles ("" for the element). */
type RuleRef = { order: number; pseudo: string };
const PSEUDO_STATES = new Set(['before', 'after', 'placeholder', 'marker', 'first-letter', 'first-line', 'backdrop', 'control-track', 'control-thumb', 'cue',
  'details-content']);
const pseudoOf = (r: FlatRule): string => r.sel.states.find((s) => PSEUDO_STATES.has(s)) ?? '';

/** Whether a var-using declaration is left to the runtime (`{"$css": template}`): in @keyframes and animations
 *  when it reads element-local vars (tw-animate-css's `--tw-enter-opacity`…), anywhere when it reads a var nothing at
 *  build time defines (Base UI's `--transform-origin`, `--anchor-width`, the Drawer's `--drawer-swipe-strength`) or a
 *  var another rule on the element may set to another value (contestedVars: Tailwind 3's `bg-opacity-50`). */
/** Reads, without a fallback, an element-local var that has no initial value and that no rule sets: only the element's
 *  style attribute gives it a value (StyleX's dynamic styles: `@property --x-width { inherits: false }`, `width:
 *  var(--x-width)`, style="--x-width: 42%"). The runtime looks it up there; at build time it is invalid, always. */
function inlineOnly(cx: Conversion, list: Tokens): boolean {
  return (list ?? []).some((tv: Ast) => tv.type === 'var'
    ? (!tv.value.fallback && isElementLocal(cx, tv.value.name.ident) && !cx.registered.get(tv.value.name.ident)?.initial
      && !cx.setters.has(tv.value.name.ident)) || (!!tv.value.fallback && inlineOnly(cx, tv.value.fallback))
    : innerLists(tv).some((l) => inlineOnly(cx, l)));
}

function runtimeDecl(cx: Conversion, d: Ast, ruleLocal: VarEnv | null, env: VarEnv, keyframe: boolean, rule?: RuleRef): boolean {
  if (!untypedTokens(d) || !VAR_OR_ENV.test(JSON.stringify(d.value.value))) return false;
  const refs = runtimeRefs(cx, d.value.value, ruleLocal, env);
  if (refs.unknown.size) return true;
  if (refs.local.size > 0 && (keyframe || RUNTIME_ANIMATION.has(propName(d)))) return true;
  if (inlineOnly(cx, d.value.value)) return true;
  return !!rule && contestedVars(cx, d, ruleLocal, env, rule).size > 0;
}

/** Who sets each custom property outside :root/html (root blocks are the global env): Tailwind 3's color utilities
 *  set `--tw-bg-opacity: 1` and read it, `bg-opacity-50` sets it alone; Tailwind 4's `space-y-*` set
 *  `--tw-space-y-reverse: 0`, `space-y-reverse` sets 1. */
function varSetters(cx: Conversion, rules: FlatRule[]): void {
  rules.forEach((r, order) => {
    if ((isRootTarget(r) && !cx.rootEntries.has(r)) || cx.themeBlocks.has(r)) return;
    let props: Set<string> | null = null;
    for (const d of r.decls) {
      if (!isCustomProp(d) || isNativeProp(d)) continue;
      props ??= new Set(r.decls.filter((x) => !isCustomProp(x)).map(propName));
      const list = cx.setters.get(d.value.name) ?? [];
      const os = r.atoms.some((a) => a.startsWith('os-')) && (r.atoms.includes('light') ? 'light' : r.atoms.includes('dark') ? 'dark' : true);
      list.push({ order, value: valueKey(cx, d.value.value), props, pseudo: pseudoOf(r), ...(os ? { os } : {}) });
      cx.setters.set(d.value.name, list);
    }
  });
}

/** A custom property's value for comparisons: its text when it reads no var, else its tokens. */
function valueKey(cx: Conversion, tokens: Tokens | null | undefined): string {
  if (!tokens) return '';
  const t = resolveList(cx, tokens, null, new Map());
  return t === INVALID ? JSON.stringify(tokens) : t.trim();
}

/** The vars a declaration of rule `rule` reads (directly, or through the rule's own custom properties) whose value on
 *  the element may come from another rule, so the runtime must look them up there (CSS: var() is substituted with
 *  the element's computed custom property, whichever rule set it). A var is contested when another rule sets it to
 *  another value and either it inherits and this rule does not set it itself (an ancestor's value reaches the
 *  element), or that rule styles the same element or pseudo-element and does not win this property anyway (a later
 *  rule that sets the property itself overrides this declaration whatever the var: Tailwind 4's `leading-6` after
 *  `text-sm`, `border-dashed` after `border`). Global vars (:root, or one class's) are never contested. */
function contestedVars(cx: Conversion, d: Ast, ruleLocal: VarEnv | null, env: VarEnv, rule: RuleRef): Set<string> {
  const out = new Set<string>();
  if (!cx.setters.size) return out;
  const prop = propName(d);
  const seen = new Set<string>();
  const visit = (list: Tokens, depth: number) => {
    if (depth > 32) return;
    for (const tv of list ?? []) {
      if (tv.type !== 'var') { for (const inner of innerLists(tv)) visit(inner, depth); continue; }
      const name: string = tv.value.name.ident;
      if (tv.value.fallback) visit(tv.value.fallback, depth + 1);
      if (seen.has(name)) continue;
      seen.add(name);
      const own = ruleLocal?.get(name);
      if (isContested(cx, name, own, prop, rule, env)) out.add(name);
      else if (own) visit(own, depth + 1);
    }
  };
  visit(d.value.value, 0);
  return out;
}

function isContested(cx: Conversion, name: string, own: Tokens | undefined, prop: string, rule: RuleRef, env: VarEnv): boolean {
  const setters = cx.setters.get(name);
  if (!setters || (!own && env.has(name))) return false;
  const local = own != null || isElementLocal(cx, name);
  const mine = valueKey(cx, own ?? cx.registered.get(name)?.initial);
  for (const s of setters) {
    if (s.order === rule.order || s.value === mine) continue;
    if (!local) return true;
    if (s.pseudo !== rule.pseudo) continue;
    if (s.order > rule.order && (s.props.has(prop) || s.props.has(allSides(prop)))) continue;
    return true;
  }
  return false;
}

/** The all-sides shorthand of a per-side property (`border-top-style` → `border-style`, `margin-inline-start` →
 *  `margin`): a later rule setting it overrides the side too. */
const allSides = (prop: string) =>
  prop.replace(/^(border|margin|padding|inset|scroll-padding|scroll-margin)-(?:top|right|bottom|left|block|inline)(?:-start|-end)?(-[a-z]+)?$/, '$1$2');

/** Custom properties the runtime needs on elements: element-local vars that composed properties read, and the vars
 *  runtime templates read (runtimeDecl), directly or through other such vars. Their definitions are emitted as props
 *  ("--tw-ring-color": "#3080ff", "--closed-transform": "translate3d(0,calc(100% + var(--drawer-inset,0px)…") and the
 *  @property initial values of registered ones as `initial`. */
function composedVarClosure(cx: Conversion, blocks: { decls: Ast[]; keyframe?: boolean; rule?: RuleRef }[], env: VarEnv, read: Iterable<string> = []): Set<string> {
  const used = new Set<string>(read); // (the source's var()s: ConvertOptions.sourceVars)
  const defs = new Map<string, Tokens[]>();
  const addRefs = (tokens: Tokens, contested?: Set<string>) => {
    localRefs(cx, tokens, used);
    for (const name of runtimeRefs(cx, tokens, null, env).unknown) used.add(name);
    for (const name of contested ?? []) used.add(name);
  };
  for (const block of blocks) {
    const ruleLocal: VarEnv = new Map();
    for (const d of block.decls) if (isCustomProp(d)) ruleLocal.set(d.value.name, d.value.value);
    for (const d of block.decls) {
      if (isCustomProp(d)) {
        if (!isNativeProp(d) && (isElementLocal(cx, d.value.name) || !env.has(d.value.name))) defs.set(d.value.name, [...(defs.get(d.value.name) ?? []), d.value.value]);
      } else if (untypedTokens(d) && composedKey(d)) addRefs(d.value.value, block.rule && contestedVars(cx, d, ruleLocal, env, block.rule));
      else if (runtimeDecl(cx, d, ruleLocal, env, !!block.keyframe, block.rule)) addRefs(d.value.value, block.rule && contestedVars(cx, d, ruleLocal, env, block.rule));
    }
  }
  // a Set iterates over elements added during the iteration: this walks the whole closure
  for (const name of used) {
    for (const tokens of defs.get(name) ?? []) addRefs(tokens);
    const init = cx.registered.get(name)?.initial;
    if (init) localRefs(cx, init, used);
  }
  return used;
}

/** The global custom properties a script may set (on <html>'s style, or an element's): :root's that only the runtime
 *  does not already know per element (cx.runtimeVars are templates anyway), and the registered ones that inherit. */
function scriptGlobals(cx: Conversion, env: Record<Scheme, VarEnv>): Set<string> {
  const out = new Set<string>([...env.light.keys(), ...env.dark.keys()].filter((n) => !isElementLocal(cx, n)));
  for (const [n, r] of cx.registered) if (r.inherits) out.add(n);
  return out;
}

/** Whether a rule's declarations read one of `names` (in var()s, fallbacks included). */
const readsVars = (decls: Ast[], names: Set<string>) => decls.some((d) => (d.property === 'unparsed' || d.property === 'custom')
  && [...varRefs(d.value.value)].some((n) => names.has(n)));

/** The props a rule's entry takes once a script sets a global var it reads: the kept props that differ from the built
 *  ones, and a changed shorthand's longhands the rule sets after it (they apply after it again); null: none differ. */
function scriptChanges(built: Props, kept: Props): Props | null {
  const out: Props = {};
  for (const k of Object.keys(kept)) if (k !== '$borderSpacing' && JSON.stringify(kept[k]) !== JSON.stringify(built[k])) out[k] = kept[k];
  for (const k of Object.keys(out)) for (const l of SHORTHAND_KEYS[k] ?? []) if (l in kept) out[l] = kept[l];
  return Object.keys(out).length ? out : null;
}

/** What the table's entries and root vars become when a script sets a global custom property (`documentElement.style
 *  .setProperty("--primary", …)`, an element's `style={{ "--primary": … }}` or setProperty): the build substitutes
 *  global vars, so the runtimes switch the entries reading one (and the root vars defined with one, which then compute
 *  on <html>) to these templates the first time something sets it (NNStyleTable.scriptVar). `names`: the vars that
 *  switch anything. Absent when no rule reads a global var. */
type ScriptVars = { names: string[]; entries: Record<number, Props>; root?: { light: Record<string, string>; dark: Record<string, string> } };
function emitScriptVars(cx: Conversion, entries: Record<number, Props>, globals: Set<string>, env: Record<Scheme, VarEnv>,
  rootDefs: Record<Scheme, VarEnv>): ScriptVars | undefined {
  const root: Record<Scheme, Record<string, string>> = { light: {}, dark: {} };
  cx.keepGlobals = globals;
  cx.mute++;
  for (const s of SCHEMES) {
    for (const [k, def] of rootDefs[s]) {
      // (a root var reading a runtime var, `--color-primary: var(--primary)` next to a `[data-theme]` block, is built with
      // :root's value: a script's --primary on <html> reaches it this way too)
      if (!globals.has(k) || cx.rootTemplates.has(k)) continue;
      const reads = [...varRefs(def)].some((n) => (globals.has(n) || cx.runtimeVars.has(n)) && n !== k);
      // a dark definition apart from a light template (shadcn-v4: `:root { --surface-foreground: var(--foreground) }`,
      // `.dark { --surface-foreground: #a1a1a1 }`) is the dark template, var() or not: the runtime gives dark the light
      // one when dark has none
      const apart = s === 'dark' && root.light[k] != null;
      if (!reads && !apart) continue;
      const t = templateText(cx, def, env[s], s, 0, { keepUnknown: true }).trim();
      if (s === 'light' ? t.includes('var(') : t !== root.light[k] && (t.includes('var(') || apart)) root[s][k] = t;
    }
  }
  cx.mute--;
  cx.keepGlobals = null;
  if (!Object.keys(entries).length && !Object.keys(root.light).length) return undefined;
  const names = new Set<string>();
  for (const m of JSON.stringify([entries, root]).matchAll(/var\((--[\w-]+)/g)) if (globals.has(m[1]) || cx.runtimeVars.has(m[1])) names.add(m[1]);
  return { names: [...names].sort(), entries, ...(Object.keys(root.light).length || Object.keys(root.dark).length ? { root } : {}) };
}

/** A block of declarations resolved for one color scheme (rules and keyframes share this). */
type Job = { decls: Ast[]; local: VarEnv; scheme: Scheme; where: string; keyframe?: boolean; rule?: RuleRef; emitsVars?: boolean;
  /** a rule that can set <html>'s font size (onHtml): its font-size's rem is of the initial size (cx.rootFontSize) */
  rootFont?: boolean };

function resolveJobs(cx: Conversion, jobs: Job[], env: Record<Scheme, VarEnv>, composedVars: Set<string>): Props[] {
  // 1. resolve var()/env(); queue the resolved text of ordinary properties for one batch re-parse (deduped)
  const reparse: string[] = [];
  const reparseIdx = new Map<string, number>();
  const queueReparse = (item: string): number => {
    let idx = reparseIdx.get(item);
    if (idx === undefined) { idx = reparse.length; reparseIdx.set(item, idx); reparse.push(item); }
    return idx;
  };
  const slotsOf = jobs.map((j) => {
    const slots: Slot[] = [];
    for (const d of j.decls) {
      cx.rootFontSize = !!j.rootFont && isFontSize(d);
      if (isNativeProp(d)) {
        const txt = resolveList(cx, d.value.value, j.local, env[j.scheme]);
        if (txt === INVALID) cx.warn('vars', `${d.value.name} references an undefined var (dropped)`, j.where);
        else slots.push({ kind: 'composed', key: d.value.name, text: txt });
        continue;
      }
      if (isCustomProp(d)) {
        if (composedVars.has(d.value.name)) {
          slots.push({ kind: 'composed', key: d.value.name, text: (cx.syntax[d.value.name] === 'color' ? registeredColorText : templateText)(cx, d.value.value, env[j.scheme], j.scheme, 0, { keepUnknown: true }) });
        }
        continue;
      }
      // a CSS-wide keyword alone is typed as on any property (toNative), not a template the runtimes would parse as a value
      const key = untypedTokens(d) && wideKeyword(d.value.value) ? undefined : composedKey(d);
      // vars another rule on the element may set stay var() references (contestedVars)
      const keep = () => (j.rule ? contestedVars(cx, d, j.local, env[j.scheme], j.rule) : undefined);
      // a value lightningcss could not type with a unit CSS does not have is invalid at parse time: dropped, so an earlier
      // declaration of the property applies (css-values angle-units-001: `linear-gradient(90degree, …)` after a valid one)
      const bad = key && d.property === 'unparsed' ? unknownUnit(d.value.value) : null;
      if (bad != null) { cx.warn('invalid', `${propName(d)}: unknown unit ${bad} (invalid in CSS too, dropped)`, j.where); continue; }
      if (key) {
        cx.curProp = propName(d); // what the value converters read (values.ts: calc() forms by property), as toNative sets it
        slots.push({ kind: 'composed', key, text: untypedTokens(d) ? templateText(cx, d.value.value, env[j.scheme], j.scheme, 0, { local: j.local, keepUnknown: true, keep: keep() }) : typedText(cx, d, j.scheme) });
        continue;
      }
      if (runtimeDecl(cx, d, j.local, env[j.scheme], !!j.keyframe, j.rule)) {
        const prop = propName(d);
        // a key the runtime does not know would be dropped there without a word
        if (!RUNTIME_KEYS.has(camel(prop))) {
          if (IGNORE_PROPS.has(prop) || IGNORE_PROPS.has(camel(prop))) { cx.ignored(prop); continue; }
          // what the build knows of the vars (:root's value of one a class overrides) beats dropping the declaration
          const txt = j.keyframe || !cx.rootEnv ? INVALID : resolveList(cx, d.value.value, j.local, cx.rootEnv[j.scheme]);
          if (txt === INVALID) { cx.warn('property', `unsupported property ${prop} (a var() value)`, j.where); continue; }
          slots.push({ kind: 'text', idx: queueReparse(`${prop}:${txt}`), approx: true });
          continue;
        }
        // a binary built before the borderSpacing key (NN_ABI 1 adopts newer tables) skips it: the value the build
        // resolves (the rule's own vars, else their initial values) goes in an entry before the template's
        // (legacyBorderSpacing), as the table had it then
        if (prop === 'border-spacing') {
          const txt = resolveList(cx, d.value.value, j.local, env[j.scheme]);
          if (txt !== INVALID) slots.push({ kind: 'text', idx: queueReparse(`${prop}:${txt}`), legacy: true });
        }
        slots.push({ kind: 'composed', key: camel(prop), text: templateText(cx, d.value.value, env[j.scheme], j.scheme, 0, { local: j.local, keepUnknown: true, keep: keep(), keepLocal: j.emitsVars }) });
        continue;
      }
      // properties lightningcss does not type (`custom`, e.g. font-variant-numeric) resolve the rule's vars too
      const untyped = d.property === 'unparsed' || d.property === 'custom';
      if (!untyped || !VAR_OR_ENV.test(JSON.stringify(d.value.value))) { slots.push({ kind: 'typed', d }); continue; }
      const prop = propName(d);
      const txt = resolveList(cx, d.value.value, j.local, env[j.scheme]);
      // invalid at computed-value time (a var without a value or fallback, a reference cycle): the property is unset
      // (CSS Variables 1 §3.1), whatever earlier declarations of it say
      if (txt === INVALID) cx.warn('vars', `${prop} references an undefined var: invalid at computed time (unset)`, j.where);
      slots.push({ kind: 'text', idx: queueReparse(`${prop}:${txt === INVALID ? 'unset' : txt}`), unset: txt === INVALID });
    }
    cx.rootFontSize = false;
    return slots;
  });
  const reparsed: Ast[][] = [];
  if (reparse.length) {
    const ast = cx.parse(reparse.map((t, i) => `.d${i}{${t}}`).join('\n'), 'resolved.css');
    for (const rule of ast.rules) if (rule.type === 'style') reparsed[+rule.value.selectors[0][0].name.slice(1)] = rule.value.declarations.declarations;
  }
  // 2. typed declarations -> props
  return jobs.map((j, i) => {
    const props: Props = {};
    for (const s of slotsOf[i]) {
      if (s.kind === 'typed') {
        cx.rootFontSize = !!j.rootFont && isFontSize(s.d);
        assignProps(props, toNative(cx, s.d, j.scheme, j.where));
        cx.rootFontSize = false;
        continue;
      }
      if (s.kind === 'composed') {
        // a shorthand template replaces the longhands an earlier declaration of the rule set (`background: red;
        // background: var(--a)`: the runtime expands it before the entry's longhands)
        if (s.text != null) assignProps(props, { [s.key]: s.key.startsWith('--') ? unsentinel(s.text.trim()) : { $css: s.text.trim() } });
        continue;
      }
      const ds = reparsed[s.idx];
      if (s.legacy) {
        cx.mute++;
        const add = ds?.length ? toNative(cx, ds[0], j.scheme, j.where) : {};
        cx.mute--;
        if (typeof add.borderSpacingX === 'number' && typeof add.borderSpacingY === 'number') props.$borderSpacing = { borderSpacingX: add.borderSpacingX, borderSpacingY: add.borderSpacingY };
        continue;
      }
      if (!ds?.length) { cx.warn('reparse', `lightningcss rejected resolved value "${reparse[s.idx]}"`, j.where); continue; }
      for (const d of ds) {
        cx.rootFontSize = !!j.rootFont && isFontSize(d);
        if (!s.approx) {
          if (s.unset) cx.mute++;
          const add = toNative(cx, d, j.scheme, j.where);
          if (s.unset) cx.mute--;
          // a substituted value the property cannot take (`color: var(--a)` with `--a: --> red`) is invalid at
          // computed-value time: unset (CSS Variables 1 §3.1), not dropped
          const unset = !Object.keys(add).length && d.property === 'unparsed' && !wideKeyword(d.value.value) ? { ...d, value: { ...d.value, value: [{ type: 'token', value: { type: 'ident', value: 'unset' } }] } } : null;
          assignProps(props, unset ? toNative(cx, unset, j.scheme, j.where) : add);
          continue;
        }
        cx.mute++;
        const add = toNative(cx, d, j.scheme, j.where);
        cx.mute--;
        if (!Object.keys(add).length) { cx.warn('property', `unsupported property ${propName(d)} (a var() value)`, j.where); continue; }
        cx.warn('vars', `${propName(d)} reads a var only the element knows: resolved with :root's value`, j.where);
        assignProps(props, add);
      }
      cx.rootFontSize = false;
    }
    for (const k of Object.keys(props)) if (props[k] == null) delete props[k];
    if (!(props.borderSpacing as { $css?: string } | undefined)?.$css) delete props.$borderSpacing;
    return props;
  });
}

/** The longhands of the shorthand keys the converter emits: the runtime expands an entry's shorthands before its
 *  longhands, so a later shorthand of a rule replaces the longhands an earlier declaration set (`all: unset; margin: 4px`;
 *  a template `border: 1px solid var(--c)` after `border-top-width: 5px`), and a script switch carries the longhands a
 *  rule sets after a changed shorthand (scriptChanges). Every shorthand the runtimes expand from a template (NNCSSText
 *  shorthandTargets, NNProp.byName's multi-property keys), as the table's keys (physical and logical). */
const SIDES = ['Top', 'Right', 'Bottom', 'Left'];
const LOGICAL = ['InlineStart', 'InlineEnd', 'BlockStart', 'BlockEnd'];
const boxKeys = (p: string, sides = SIDES, logical = LOGICAL) => [...sides, ...logical].map((s) => p + s);
const PARTS = ['Width', 'Style', 'Color'];
/** `border` / a side's / a logical side's shorthand → the side shorthands it covers (`border` → `borderTop`…). */
const BORDER_SIDES: Record<string, string[]> = { '': [...SIDES, ...LOGICAL, 'Inline', 'Block'], Inline: ['InlineStart', 'InlineEnd', 'Left', 'Right'],
  Block: ['BlockStart', 'BlockEnd', 'Top', 'Bottom'], ...Object.fromEntries([...SIDES, ...LOGICAL].map((side) => [side, []])) };
const SHORTHAND_KEYS: Record<string, string[]> = {
  margin: boxKeys('margin'), padding: boxKeys('padding'),
  inset: ['top', 'right', 'bottom', 'left', ...boxKeys('inset', [], LOGICAL)],
  ...Object.fromEntries(['margin', 'padding', 'inset'].flatMap((p) => {
    const phys = (s: string) => (p === 'inset' ? s.toLowerCase() : p + s);
    return [[p + 'Inline', [phys('Left'), phys('Right'), p + 'InlineStart', p + 'InlineEnd']], [p + 'Block', [phys('Top'), phys('Bottom'), p + 'BlockStart', p + 'BlockEnd']]];
  })),
  borderWidth: boxKeys('border').map((k) => k + 'Width'), borderStyle: boxKeys('border').map((k) => k + 'Style'),
  borderColor: boxKeys('border').map((k) => k + 'Color'),
  // `border`, its sides and logical sides: the side shorthands they cover and their width / style / colour longhands
  ...Object.fromEntries(Object.entries(BORDER_SIDES).map(([side, subs]) => ['border' + side, [...(side ? [side] : []), ...subs]
    .flatMap((x) => [...(x === side ? [] : ['border' + x]), ...PARTS.map((part) => 'border' + x + part)])
    .concat(side ? [] : ['borderWidth', 'borderStyle', 'borderColor'])])),
  borderRadius: ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius',
    'borderStartStartRadius', 'borderStartEndRadius', 'borderEndStartRadius', 'borderEndEndRadius'],
  gap: ['rowGap', 'columnGap'], overflow: ['overflowX', 'overflowY'], overscrollBehavior: ['overscrollBehaviorX', 'overscrollBehaviorY'],
  scrollPadding: ['scrollPaddingTop', 'scrollPaddingRight', 'scrollPaddingBottom', 'scrollPaddingLeft'],
  scrollMargin: ['scrollMarginTop', 'scrollMarginRight', 'scrollMarginBottom', 'scrollMarginLeft'],
  // the shorthand the runtimes expand (a template or a CSS-wide keyword: `background-color: red; background: revert-layer`)
  background: ['backgroundColor', 'backgroundImage', 'backgroundSize', 'backgroundPosition', 'backgroundRepeat', 'backgroundClip', 'backgroundOrigin', 'backgroundAttachment'],
  outline: ['outlineWidth', 'outlineStyle', 'outlineColor'],
  flex: ['flexGrow', 'flexShrink', 'flexBasis'],
  transition: ['transitionProperty', 'transitionDuration', 'transitionTimingFunction', 'transitionDelay', 'transitionBehavior'],
  animation: ['animationName', 'animationDuration', 'animationTimingFunction', 'animationDelay', 'animationIterationCount',
    'animationDirection', 'animationFillMode', 'animationPlayState'],
  gridColumn: ['gridColumnStart', 'gridColumnEnd'], gridRow: ['gridRowStart', 'gridRowEnd'],
  gridArea: ['gridRowStart', 'gridColumnStart', 'gridRowEnd', 'gridColumnEnd', 'gridRow', 'gridColumn'],
  borderSpacing: ['borderSpacingX', 'borderSpacingY'],
  font: ['fontStyle', 'fontWeight', 'fontSize', 'lineHeight', 'fontFamily', 'fontVariantLigatures', 'fontVariantCaps', 'fontVariantNumeric',
    'fontVariantEastAsian', 'fontVariantPosition', 'fontKerning'],
  textDecoration: ['textDecorationLine', 'textDecorationStyle', 'textDecorationColor', 'textDecorationThickness'],
};
function assignProps(props: Props, add: Props): void {
  // `font: -apple-system-<style>` (props.ts): the font longhands of the rule's later declarations go with it (its iOS
  // entry: textStyleVariants); a later `font` shorthand ends it
  const ts = props.$textStyle as { style: string; after: Props } | undefined;
  if (typeof add.$textStyle === 'string') { props.$textStyle = { style: add.$textStyle, after: {} }; return; }
  if (ts) {
    if ('fontFamily' in add && 'fontSize' in add && 'lineHeight' in add) delete props.$textStyle;
    else for (const k of TEXT_STYLE_KEYS) if (k in add) ts.after[k] = add[k];
  }
  for (const k of Object.keys(add)) for (const l of SHORTHAND_KEYS[k] ?? []) delete props[l];
  Object.assign(props, add);
}

/** A variant whose `border-spacing` is a runtime template (`var(--tw-border-spacing-x) var(--tw-border-spacing-y)`):
 *  first an entry of the typed pair the build resolves ($borderSpacing), for binaries built before the borderSpacing key
 *  (they skip it and keep this pair, as tables had it then); a newer runtime lets the template of the next entry, of the
 *  same order and condition, win. */
function legacyBorderSpacing(variants: { atoms: string[]; props: Props }[]): { atoms: string[]; props: Props; legacy?: boolean }[] {
  return variants.flatMap((v) => {
    const pair = v.props.$borderSpacing as Props | undefined;
    if (!pair) return [v];
    const { $borderSpacing: _, ...rest } = v.props;
    // (a pair apart from its template, splitBySchemes' scheme-only variant after the common one: none, it would win)
    return rest.borderSpacing ? [{ atoms: v.atoms, props: pair, legacy: true }, { atoms: v.atoms, props: rest }] : [{ atoms: v.atoms, props: rest }];
  });
}

const TEXT_STYLE_KEYS = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'fontVariantCaps'];

/** A rule with `font: -apple-system-<style>`: its entry as it is (Android, and iOS below), then an `ios` entry of the
 *  style's longhands and the font longhands the rule declares after it (CSS order: the keyword over the earlier ones). */
function textStyleVariants(cx: Conversion, variants: { atoms: string[]; props: Props }[]): { atoms: string[]; props: Props }[] {
  return variants.flatMap((v) => {
    const ts = v.props.$textStyle as { style: string; after: Props } | undefined;
    if (!ts) return [v];
    const { $textStyle: _, ...rest } = v.props;
    return [{ atoms: v.atoms, props: rest }, { atoms: [...v.atoms, 'ios'], props: { ...textStyleProps(cx, ts.style), ...ts.after } }];
  });
}

/** A theme block's custom properties apart from its other declarations, in the same place: `.dark { --surface: #141414;
 *  color-scheme: dark }` (the usual companion) is a theme block (rootTheme) and a rule setting color-scheme; on a sheet
 *  with one, :root blocks too (the system media block beside the theme: `:root { --surface: …; color-scheme: dark }`). */
function splitVarBlocks(rules: FlatRule[]): void {
  const vars = (r: FlatRule) => r.decls.filter((d) => isCustomProp(d) && !isNativeProp(d));
  const mixed = (r: FlatRule) => vars(r).length > 0 && vars(r).length < r.decls.length;
  // tokens, not only the pair lightningcss writes beside color-scheme (`.dark { color-scheme: dark }` as Next builds it)
  const theme = (r: FlatRule, v: Ast[]) => v.some((d) => !d.value.name.startsWith('--lightningcss-')) && rootTheme({ ...r, decls: v });
  const themed = rules.some((r) => theme(r, vars(r)));
  for (let i = rules.length - 1; i >= 0; i--) {
    const r = rules[i], v = vars(r);
    if (!mixed(r) || !((themed && isRootTarget(r)) || theme(r, v))) continue;
    rules.splice(i, 1, { ...r, decls: v }, { ...r, decls: r.decls.filter((d) => !v.includes(d)) });
  }
}

/** A color scheme's block of custom properties on <html>: [attribute ("class" for a class), "dark" | "light"] for one
 *  theme class or attribute value on :root, html or alone: shadcn's `.dark {}`, `:root.dark {}`, `html.dark {}`,
 *  next-themes' `[data-theme=dark] {}`, Mantine's `:root[data-mantine-color-scheme='dark'] {}`. */
function rootTheme(r: FlatRule): [string, string] | null {
  const t = r.sel.target, m = r.sel.match ?? {};
  if (r.atoms.length || r.sel.states.length || m.r || m.h || m.p || m.s || !r.decls.length) return null;
  if (!r.decls.every((d) => isCustomProp(d) && !isNativeProp(d))) return null;
  const onRoot = t.kind === 'root' || t.kind === 'universal' || (t.kind === 'tag' && t.name === 'html') || (t.kind === 'class' && (!m.t || m.t === 'html'));
  if (!onRoot || (m.t && t.kind !== 'class')) return null;
  const classes = [...(t.kind === 'class' ? [t.name] : []), ...(m.c ?? [])];
  const attrs = (m.a ?? []);
  if (attrs.some((a) => a[0] === 'id' || a[0] === '!id')) return null; // `#dark {}` styles an element, not <html>'s scheme
  if (classes.length + attrs.length !== 1) return null;
  const [attr, value] = classes.length ? ['class', classes[0]] : attrs[0].length === 3 && attrs[0][1] === '=' ? [attrs[0][0], attrs[0][2]] : ['', ''];
  return value === 'dark' || value === 'light' ? [attr, value] : null;
}

const schemesOf = (atoms: string[]): readonly Scheme[] => (atoms.includes('dark') ? ['dark'] : atoms.includes('light') ? ['light'] : SCHEMES);

/** Custom properties whose value differs between light and dark schemes (propagated transitively through var()s).
 *  Rules that read none of these produce identical props in both schemes (nativeColor always emits both sides of
 *  light-dark() / system colors regardless of scheme), so they resolve once instead of twice. */
function schemeDiffVars(env: Record<Scheme, VarEnv>, rootEnv?: Record<Scheme, VarEnv> | null): Set<string> {
  const diff = new Set<string>();
  const addDiffs = (a: VarEnv, b: VarEnv) => {
    for (const k of new Set([...a.keys(), ...b.keys()])) {
      const lv = a.get(k), dv = b.get(k);
      if (lv !== dv && JSON.stringify(lv) !== JSON.stringify(dv)) diff.add(k);
    }
  };
  addDiffs(env.light, env.dark);
  if (rootEnv) addDiffs(rootEnv.light, rootEnv.dark);
  if (!diff.size) return diff;
  const allKeys = [...new Set([...env.light.keys(), ...env.dark.keys()])];
  let changed = true;
  while (changed) {
    changed = false;
    for (const k of allKeys) {
      if (diff.has(k)) continue;
      for (const n of varRefs(env.light.get(k))) if (diff.has(n)) { diff.add(k); changed = true; break; }
      if (diff.has(k)) continue;
      for (const n of varRefs(env.dark.get(k))) if (diff.has(n)) { diff.add(k); changed = true; break; }
    }
  }
  return diff;
}

const EMPTY_VAR_ENV: VarEnv = new Map();

function emitEntries(cx: Conversion, rules: FlatRule[], keyframeBlocks: KeyframeBlock[], env: Record<Scheme, VarEnv>, composedVars: Set<string>) {
  const diffVars = schemeDiffVars(env, cx.rootEnv);
  const jobSchemes = (atoms: string[], decls: Ast[]): readonly Scheme[] => {
    const base = schemesOf(atoms);
    if (base.length === 1) return base;
    return diffVars.size > 0 && readsVars(decls, diffVars) ? base : ['light'];
  };
  const ruleJobs: { r: FlatRule; o: number; jobs: Job[] }[] = [];
  rules.forEach((r, o) => {
    // pure var blocks (but <html>'s entries: a theme preset, a responsive root block)
    if (r.sel.target.kind === 'root' && !cx.rootEntries.has(r) && r.decls.every((d) => isCustomProp(d) && !isNativeProp(d))) return;
    if (cx.themeBlocks.has(r)) return; // the scheme's root vars (buildVarEnv)
    let local: VarEnv = EMPTY_VAR_ENV;
    for (const d of r.decls) if (isCustomProp(d)) { if (local === EMPTY_VAR_ENV) local = new Map(); local.set(d.value.name, d.value.value); }
    const emitsVars = r.sel.target.kind === 'class' || cx.rootEntries.has(r); // their custom properties are emitted (emitEntries)
    const rootFont = onHtml(r) && r.decls.some(isFontSize) ? true : undefined;
    ruleJobs.push({ r, o, jobs: jobSchemes(r.atoms, r.decls).map((scheme) => ({ decls: r.decls, local, scheme, where: r.where, rule: { order: o, pseudo: pseudoOf(r) }, emitsVars, rootFont })) });
  });
  const frameJobs = keyframeBlocks.map((k) => ({ k, jobs: (diffVars.size > 0 && readsVars(k.decls, diffVars) ? SCHEMES : (['light'] as readonly Scheme[])).map((scheme): Job => ({ decls: k.decls, local: EMPTY_VAR_ENV, scheme, where: k.where, keyframe: true })) }));
  const allJobs = [...ruleJobs.flatMap((x) => x.jobs), ...frameJobs.flatMap((x) => x.jobs)];
  const resolved = resolveJobs(cx, allJobs, env, composedVars);
  const results = new Map(allJobs.map((j, i) => [j, resolved[i]]));
  // what the rules reading global vars are once a script sets one (emitScriptVars): resolved again with every global var
  // kept as a var() reference, muted (warned once above)
  const globals = scriptGlobals(cx, env);
  const scriptJobs = ruleJobs.filter((x) => readsVars(x.r.decls, globals)).flatMap((x) => x.jobs);
  const ignoredCounts = { ...cx.ignoredCounts };
  cx.keepGlobals = globals;
  cx.mute++;
  const kept = scriptJobs.length ? resolveJobs(cx, scriptJobs, env, composedVars) : [];
  cx.mute--;
  cx.keepGlobals = null;
  Object.assign(cx.ignoredCounts, ignoredCounts);
  const scriptResults = new Map(scriptJobs.map((j, i) => [j, kept[i]]));

  const scriptEntries: Record<number, Props> = {};
  const classes: Record<string, Entry[]> = {};
  const tags: Record<string, Entry[]> = {};
  const children: Record<string, Entry[]> = {};
  const descendants: Record<string, Entry[]> = {};
  for (const { r, o, jobs } of ruleJobs) {
    const t = r.sel.target;
    cx.curClass = t.kind === 'class' || t.kind === 'children' || t.kind === 'descendants' ? t.name : null;
    // user custom properties set by classes are emitted too (for inline style var() and future element-local use), per
    // scheme: `[--color-desktop:var(--chart-1)]` reads a theme var, which differs in dark mode
    const jobProps = (j: Job, resolvedProps: Props) => {
      if (j.local === EMPTY_VAR_ENV) return resolvedProps;
      let extraVars: Record<string, string> | null = null;
      const rootEntry = cx.rootEntries.has(r);
      if (t.kind === 'class' || rootEntry) {
        for (const d of r.decls) {
          if (!isCustomProp(d) || isNativeProp(d) || isElementLocal(cx, d.value.name)) continue;
          // a value reading a var that only rules on elements set (lightningcss's `--lightningcss-light/-dark` once
          // `color-scheme` rules of both schemes exist) would take the var()s' fallbacks here: a registered `--t:
          // light-dark(red, green)` became `red green`. The reference stays, as for the unregistered ones the composed
          // closure keeps (light-dark-registered-property). A reference cycle within the rule (`--c: var(--c, red)`,
          // `--p: var(--q)` + `--q: var(--p)`) stays resolved here: invalid, its fallback
          const name = d.value.name;
          const elementRefs = [...runtimeRefs(cx, d.value.value, null, env[j.scheme]).unknown]
            .some((n) => n !== name && cx.declaredVars.has(n) && !varRefs(j.local.get(n)).has(name));
          const txt = cx.keepGlobals || elementRefs ? INVALID : resolveList(cx, d.value.value, null, env[j.scheme]);
          if (txt !== INVALID) { (extraVars ??= {})[d.value.name] = unsentinel(txt.trim()); continue; }
          // a var only the runtime knows (cx.runtimeVars, an element's own; a preset's `--ring: var(--primary)`, whose
          // --primary another preset rule may set on <html>): the reference stays, the resolver substitutes it on the
          // element that declares it (computed-value time)
          const kept = templateText(cx, d.value.value, env[j.scheme], j.scheme, 0, { keepUnknown: true });
          if (kept.includes('var(')) (extraVars ??= {})[d.value.name] = unsentinel(kept.trim());
          else if (cx.keepGlobals) { const t = resolveList(cx, d.value.value, null, env[j.scheme]); if (t !== INVALID) (extraVars ??= {})[d.value.name] = unsentinel(t.trim()); }
        }
      }
      return extraVars ? { ...extraVars, ...resolvedProps } : resolvedProps;
    };
    const props = jobs.map((j) => jobProps(j, results.get(j)!));
    if (scriptResults.has(jobs[0])) {
      cx.keepGlobals = globals;
      const keptProps = jobs.map((j) => jobProps(j, scriptResults.get(j)!));
      cx.keepGlobals = null;
      const changes = keptProps.map((k, i) => scriptChanges(props[i], k));
      // the same in every scheme (a template reads the scheme's vars itself); a rule whose kept values differ by scheme
      // keeps its built values (rare: none in the corpus apps)
      if (changes[0] && changes.every((c) => JSON.stringify(c) === JSON.stringify(changes[0]))) scriptEntries[o] = changes[0];
    }
    const variants = legacyBorderSpacing(textStyleVariants(cx, props.length === 1 ? [{ atoms: r.atoms, props: props[0] }] : splitBySchemes(r.atoms, props[0], props[1])));
    const bucket = t.kind === 'class' ? (classes[t.name] ??= []) : t.kind === 'children' ? (children[t.name] ??= [])
      : t.kind === 'descendants' ? (descendants[t.name] ??= [])
      : (tags[t.kind === 'tag' ? t.name : t.kind === 'universal' ? '*' : ':root'] ??= []);
    const match = r.sel.match ? JSON.stringify(r.sel.match) : '';
    variants.forEach((vnt) => {
      const p = vnt.props;
      if (!Object.keys(p).length) return;
      const reverts = revertTo(rules, r, p);
      const cond = condKey([...vnt.atoms, ...r.sel.states], usesHover(r.sel));
      // same selector + condition in the immediately preceding rule (Tailwind's hex fallback followed by its
      // @supports(color-mix) override): nothing can sit between them in the cascade, so merge into one entry
      const prev = !reverts && rules[o - 1]?.rank === r.rank && rules[o - 1].sheet === r.sheet
        ? bucket.findLast((e) => e[0] === o - 1 && e[1] === cond && (e[3] ? JSON.stringify(e[3]) : '') === match) : undefined;
      // (legacyBorderSpacing's typed entry stays apart: merged, its longhands would beat the template in one entry)
      if (prev && vnt.legacy) return;
      if (prev) {
        // one entry now: the earlier rule's script templates it keeps (not the properties this rule sets) go with it
        const before = scriptEntries[o - 1];
        if (before) {
          const own = { ...Object.fromEntries(Object.keys(p).map((k) => [k, 1])), ...(scriptEntries[o] ?? {}) };
          const keep = Object.fromEntries(Object.entries(before).filter(([k]) => !(k in own)));
          delete scriptEntries[o - 1];
          if (Object.keys(keep).length || scriptEntries[o]) scriptEntries[o] = { ...keep, ...(scriptEntries[o] ?? {}) };
        }
        prev[0] = o; Object.assign(prev[2], p);
      } else bucket.push(entry(o, cond, p, r));
    });
  }
  cx.curClass = null;
  for (const b of [classes, tags, children, descendants]) for (const k of Object.keys(b)) b[k].sort((x, y) => x[0] - y[0]);

  const keyframes: Record<string, Keyframe[]> = {};
  for (const { k, jobs } of frameJobs) {
    const light = results.get(jobs[0])!;
    if (jobs.length > 1 && JSON.stringify(light) !== JSON.stringify(results.get(jobs[1])!)) cx.warn('animation', `@keyframes ${k.name} differs in dark mode: light values used`, k.where);
    for (const offset of k.offsets) (keyframes[k.name] ??= []).push([offset, light]);
  }
  // named range offsets after the others, in source order (the runtimes place them once they know the timeline)
  const at = (o: Keyframe[0]) => (typeof o === 'number' ? o : Infinity);
  for (const frames of Object.values(keyframes)) frames.sort((a, b) => at(a[0]) - at(b[0]));
  return { classes, tags, children, descendants, keyframes, scriptEntries, globals };
}

/** The first cascade order of each run of rules with the same origin, layer, importance and specificity: within one,
 *  source order decides, which for route-scoped sheets is the order a document inserted them (StyleTable.groups). */
function cascadeGroups(rules: FlatRule[]): number[] {
  const key = (r: FlatRule) => `${r.rank}|${r.sel.spec.join(',')}`;
  return rules.flatMap((r, i) => (i === 0 || key(r) !== key(rules[i - 1]) ? [i] : []));
}

/** cascadeGroups with each run's key, flat: [first order, rank, a, b, c]… (StyleTable.cascade). */
function cascadeRuns(rules: FlatRule[]): number[] {
  return cascadeGroups(rules).flatMap((i) => [i, rules[i].rank!, ...rules[i].sel.spec]);
}

/** A stylesheet href as the style table's `sheets` name it: its path below `/_next/` (no origin, prefix or query); the
 *  runtimes key a payload's `<link rel=stylesheet>` hrefs so (NNStyleTable.sheetKey). */
export const sheetKey = (href: string) => {
  const p = href.replace(/[?#].*$/, '');
  const at = p.indexOf('/_next/');
  return at >= 0 ? p.slice(at + '/_next/'.length) : p;
};

/** An entry: a route-scoped sheet's carries the sheet's index as a 5th field (its match null when it has none). */
const entry = (o: number, cond: string, p: Props, r: FlatRule): Entry =>
  r.sheet !== undefined ? [o, cond, p, r.sel.match ?? null, r.sheet] : r.sel.match ? [o, cond, p, r.sel.match] : [o, cond, p];

/** `revert-layer` / `revert` values become `revert-layer:<order>`: the runtime takes the property's value from the
 *  matching entries below that cascade order (CSS Cascade 5 §7.3-7.4), a custom property's too (none: it inherits). revert-layer rolls back to the earlier layers
 *  (and the user agent): below this layer's normal declarations, also from an important declaration (as Chrome:
 *  css-cascade/revert-layer-005); revert to the user agent's. Whether the props held one. */
function revertTo(rules: FlatRule[], r: FlatRule, props: Props): boolean {
  let any = false;
  for (const [k, v] of Object.entries(props)) {
    if (v !== 'revert' && v !== 'revert-layer') continue;
    // a custom property's revert rolls back to the user agent, which sets none: it stays `revert` (the runtime inherits)
    if (v === 'revert' && k.startsWith('--')) continue;
    const below = r.origin === 'ua' ? 0 : v === 'revert' ? 1 : r.layerRank!;
    let o = rules.findIndex((x) => x.rank! >= below);
    if (o < 0) o = rules.length;
    props[k] = `revert-layer:${o}`;
    any = true;
  }
  return any;
}

/** @property initial values (template text): of the vars composed properties read, and of every other registered
 *  property, which islands' getComputedStyle(…).getPropertyValue("--x") reads where nothing sets it (NNStyleTable customVar). */
function emitInitials(cx: Conversion, env: VarEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of [...cx.registered.keys()].sort()) {
    const init = cx.registered.get(name)?.initial;
    if (init) out[name] = templateText(cx, init, env, 'light').trim();
  }
  return out;
}

/** props equal in both schemes -> base entry; differing props -> light / dark entries (same order, disjoint keys) */
function splitBySchemes(atoms: string[], light: Record<string, unknown>, dark: Record<string, unknown>) {
  const common: Record<string, unknown> = {}, onlyL: Record<string, unknown> = {}, onlyD: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(light), ...Object.keys(dark)])) {
    if (k in light && k in dark && JSON.stringify(light[k]) === JSON.stringify(dark[k])) common[k] = light[k];
    else { if (k in light) onlyL[k] = light[k]; if (k in dark) onlyD[k] = dark[k]; }
  }
  return [{ atoms, props: common }, { atoms: [...atoms, 'light'], props: onlyL }, { atoms: [...atoms, 'dark'], props: onlyD }];
}

/** Root vars per scheme (for inline `style={{color:'var(--foreground)'}}`): native values when they parse as a
 *  color or a length, else CSS text. `dark` holds only the differences. */
function emitVars(cx: Conversion, env: Record<Scheme, VarEnv>, rootDefs: Record<Scheme, VarEnv>, sources: string[],
  scriptVars?: ScriptVars): StyleTable['vars'] {
  const items: { s: Scheme; k: string; t: string }[] = [];
  // the class vars root templates read are not global (<html> has the class or not: runtimeRootVars)
  const elementOnly = new Set<string>();
  for (const name of cx.rootTemplates) for (const s of SCHEMES) for (const n of varRefs(rootDefs[s].get(name))) if (cx.promoted.has(n)) elementOnly.add(n);
  for (const s of SCHEMES) {
    // a template keeps its references to the vars <html> may set otherwise (runtime vars): resolved there
    const plain: VarEnv = new Map([...env[s]].filter(([k]) => !cx.runtimeVars.has(k) && !elementOnly.has(k)));
    for (const [k, val] of env[s]) {
      if (elementOnly.has(k)) continue;
      if (cx.rootTemplates.has(k)) {
        const def = rootDefs[s].get(k);
        const t = def ? templateText(cx, def, plain, s, 0, { keepUnknown: true }).trim() : '';
        if (t) items.push({ s, k, t });
        continue;
      }
      const t = resolveList(cx, val, null, env[s]);
      if (t !== INVALID) items.push({ s, k, t: t.trim() });
    }
  }
  const ast = cx.parse(items.map((it, i) => `.c${i}{color:${it.t}}.l${i}{width:${it.t}}`).join(''), 'vars.css');
  const typed = new Map<string, Ast>();
  for (const rule of ast.rules) {
    const d = rule.value.declarations.declarations[0];
    if (d && d.property !== 'unparsed') typed.set(rule.value.selectors[0][0].name, d);
  }
  const vars: StyleTable['vars'] = { light: {}, dark: {} };
  // the vars runtime templates read (and the root templates themselves, and what they read) stay CSS text with their
  // units: a template substitutes text (`calc(var(--radius) - 4px)`), where a length typed as a number would lose its px
  const asText = new Set([...cx.runtimeVars]);
  for (const name of cx.rootTemplates) for (const s of SCHEMES) for (const n of varRefs(rootDefs[s].get(name))) asText.add(n);
  // and what the script templates read, once switched (`calc(var(--spacing) * 2)`: a px length must keep its unit)
  if (scriptVars) for (const m of JSON.stringify([scriptVars.entries, scriptVars.root ?? {}]).matchAll(/var\((--[\w-]+)/g)) asText.add(m[1]);
  items.forEach((it, i) => {
    const c = typed.get('c' + i), l = typed.get('l' + i);
    let v: unknown = it.t;
    if (c && c.value.type !== 'currentcolor') { const n = nativeColor(cx, c.value, it.s); v = typeof n === 'object' && '$css' in n ? n.$css : n; }
    else if (asText.has(it.k)) v = it.t;
    else if (l?.value.type === 'length-percentage' && (l.value.value.type === 'dimension' || l.value.value.type === 'percentage')) v = len(cx, l.value) ?? v;
    vars[it.s][it.k] = v;
  });
  const text = sourceTexts(cx, sources, items.filter((it) => !cx.rootTemplates.has(it.k)), env, vars);
  for (const k of Object.keys(vars.dark)) {
    if (JSON.stringify(vars.dark[k]) !== JSON.stringify(vars.light[k])) continue;
    delete vars.dark[k];
    if (text.dark[k] === text.light[k]) delete text.dark[k]; // the runtime reads such a dark var as the light one
  }
  if (Object.keys(text.light).length || Object.keys(text.dark).length) vars.text = text;
  return vars;
}

/** The text of each root var as its declaration in the app's CSS has it, where that is not the value emitted (a color
 *  typed as hex, a length as px, tokens lightningcss re-serialized): what `getComputedStyle(<html>).getPropertyValue
 *  ("--x")` answers in islands, as Chrome serializes an unregistered custom property (its declared tokens, var()s
 *  substituted, trimmed; NNStyleTable customVar). A declaration of the name is the var's when it reads as the same value
 *  (each candidate parsed and resolved as the var was); var()s in it take the text picked for theirs. None: left out
 *  (the runtimes answer the emitted value). */
function sourceTexts(cx: Conversion, sources: string[], items: { s: Scheme; k: string; t: string }[], env: Record<Scheme, VarEnv>,
  vars: StyleTable['vars']): Record<Scheme, Record<string, string>> {
  const text: Record<Scheme, Record<string, string>> = { light: {}, dark: {} };
  const raw = new Map<string, string[]>();
  for (const css of sources) customDeclarations(css, raw);
  // var(--n[, fallback]) replaced by --n's text (the one picked, or its only declaration's), else the fallback
  const substitute = (c: string, s: Scheme, depth = 0): string | null => {
    if (depth > 8) return null;
    let missing = false;
    const out = c.replace(/var\(\s*(--[\w-]+)\s*(?:,([^()]*))?\)/g, (m, n: string, fallback?: string) => {
      const only = raw.get(n)?.length === 1 ? substitute(raw.get(n)![0], s, depth + 1) : null;
      const v = text[s][n] ?? only ?? fallback?.trim() ?? null;
      if (v === null) missing = true;
      return v ?? m;
    });
    return missing ? null : out;
  };
  const emitted = (it: { s: Scheme; k: string }) => { const v = vars[it.s][it.k]; return typeof v === 'string' ? v : JSON.stringify(v); };
  let left = items.filter((it) => raw.has(it.k));
  // round 1: the declarations as written; round 2: var()s replaced by the texts round 1 picked
  for (const round of [1, 2]) {
    const tries: { it: (typeof items)[number]; c: string }[] = [];
    for (const it of left) {
      for (let c of new Set(raw.get(it.k))) {
        if (round === 1 && c.includes('var(')) continue;
        if (round === 2) {
          const done = substitute(c, it.s);
          if (done === null || done.includes('var(')) continue;
          c = done;
        }
        tries.push({ it, c });
      }
    }
    if (!tries.length) break;
    const ast = cx.parse(tries.map((t, i) => `.c${i}{${t.it.k}:${t.c}}`).join(''), 'var-text.css');
    for (const rule of ast.rules) {
      const i = Number(String(rule.value?.selectors?.[0]?.[0]?.name ?? '').slice(1));
      const d = rule.value?.declarations?.declarations?.[0];
      const t = tries[i];
      if (!t || !d || d.property !== 'custom' || text[t.it.s][t.it.k] !== undefined) continue;
      const r = resolveList(cx, d.value.value, null, env[t.it.s]);
      if (r !== INVALID && r.trim() === t.it.t && t.c !== emitted(t.it)) text[t.it.s][t.it.k] = t.c;
    }
    left = left.filter((it) => text[it.s][it.k] === undefined);
  }
  return text;
}

/** Custom property declarations in CSS text, by name: each value as written (comments outside it, `!important` and the
 *  white space around it dropped), in source order. A plain scan: declarations follow `{`, `;` or `}`. */
function customDeclarations(css: string, out: Map<string, string[]>): void {
  const n = css.length;
  const skipString = (i: number) => { const q = css[i]; for (i++; i < n && css[i] !== q; i++) if (css[i] === '\\') i++; return i + 1; };
  let start = true;
  for (let i = 0; i < n;) {
    const c = css[i];
    if (c === '/' && css[i + 1] === '*') { const e = css.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    if (c === '"' || c === "'") { i = skipString(i); start = false; continue; }
    if (c === '{' || c === ';' || c === '}') { start = true; i++; continue; }
    if (c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f') { i++; continue; }
    const m = start && c === '-' && css[i + 1] === '-' ? /^--[\w-]+\s*:/.exec(css.slice(i, i + 256)) : null;
    if (!m) { start = false; i++; continue; }
    const name = m[0].slice(0, -1).trim();
    let j = i + m[0].length, depth = 0;
    for (; j < n; j++) {
      const ch = css[j];
      if (ch === '"' || ch === "'") { j = skipString(j) - 1; continue; }
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']') depth--;
      else if (ch === '}') { if (depth === 0) break; depth--; } else if (ch === ';' && depth === 0) break;
    }
    const value = css.slice(i + m[0].length, j).replace(/!\s*important\s*$/i, '').trim();
    const list = out.get(name);
    if (list) list.push(value); else out.set(name, [value]);
    i = j;
    start = false;
  }
}

/** A `<percentage>` descriptor's value as a fraction (`96.5%` → 0.965): a percentage, or a `calc()` of percentages and
 *  numbers with + − × ÷ and parentheses (CSS Values 4 §10: base-ui-docs' `size-adjust: calc(100% * 13.5 / 14)`); null
 *  when it is not one (a percentage times a percentage, a length). */
export function percentage(text: string): number | null {
  const v = calcNumberOrPercent(text);
  return v && v[1] ? v[0] : null;
}

/** family -> faces (weight range, files with unicode ranges, latin subset first) */
function emitFonts(cx: Conversion, rewriteUrl = (u: string) => u): Record<string, FontFamily> {
  const fonts: Record<string, FontFamily> = {};
  for (const ff of cx.fontFaces) {
    const fam = (fonts[ff.family] ??= { faces: [] });
    if (!ff.files.length) { // next/font metric fallback (local(Arial) + size-adjust): only useful while a web font loads
      fam.fallbackFor = ff.local;
      if (ff.overrides) fam.overrides = ff.overrides;
      continue;
    }
    // weight / stretch left out: `auto` (absent or written), the face's own axis ranges at the runtimes (NNFontRegistry)
    const weight = ff.weight, style = ff.style ?? 'normal', stretch = ff.stretch;
    let face = fam.faces.find((x) => JSON.stringify(x.weight) === JSON.stringify(weight) && x.style === style && JSON.stringify(x.stretch) === JSON.stringify(stretch));
    if (!face) fam.faces.push((face = { ...(weight ? { weight } : {}), style, files: [], ...(stretch ? { stretch } : {}) }));
    const axes = ff.overrides?.['font-variation-settings'] ? variationSettings(ff.overrides['font-variation-settings']) : null;
    if (axes && axes !== 'normal') face.variations = axes;
    const adjust = percentage(ff.overrides?.['size-adjust'] ?? '');
    if (adjust != null && adjust >= 0 && adjust !== 1) face.sizeAdjust = adjust;
    // the metrics override descriptors (CSS Fonts 4 §4.10): non-negative percentages of the font size, `normal` left out
    for (const [desc, key] of [['ascent-override', 'ascentOverride'], ['descent-override', 'descentOverride'], ['line-gap-override', 'lineGapOverride']] as const) {
      const v = percentage(ff.overrides?.[desc] ?? '');
      if (v != null && v >= 0) face[key] = v;
    }
    // the font-feature-settings descriptor (CSS Fonts 4 §4.8), in the property's form (`"smcp" 1, "liga" 0`)
    const features = ff.overrides?.['font-feature-settings'] ? featureSettings(ff.overrides['font-feature-settings']) : null;
    if (features && features !== 'normal') face.features = features;
    face.files.push({ url: rewriteUrl(ff.files[0].url), range: ff.files[0].range });
  }
  const latinFirst = (r?: string) => (r?.startsWith('U+0-FF') ? -1 : 0);
  for (const f of Object.values(fonts)) for (const face of f.faces) face.files.sort((a, b) => latinFirst(a.range) - latinFirst(b.range));
  return fonts;
}
