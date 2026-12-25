// Flatten @layer / @media / @supports / CSS nesting into FlatRule[] and give each rule its cascade order.
// Side tables: @font-face -> cx.fontFaces, @property -> cx.registered, @counter-style -> cx.counterStyles.
import { evalContainerCondition, evalMediaQueryList, evalSupports, SUPPORTS_ALL, SUPPORTS_IOS } from './conditions.ts';
import type { Ast, Conversion, CounterStyleRule } from './context.ts';
import { analyzeAlternatives, expandSelector, firstClass, resolveNesting, SelectorTooLarge, type SelInfo, type Skip } from './selectors.ts';
import { num, resolveList, resolveOne } from './tokens.ts';
import { fontStretch } from './props.ts';
import { fold } from './values.ts';

export type Origin = 'ua' | 'author';
export type FlatRule = {
  sel: SelInfo;
  atoms: string[];
  decls: Ast[];
  /** -1 = unlayered */
  layer: number;
  origin: Origin;
  important: boolean;
  src: number;
  where: string;
  /** with source texts (the dev inspector): the selector as written (`&` resolved) and the enclosing at-rules */
  text?: string;
  at?: string[];
  /** the cascade rank of its origin, layer and importance, and the rank of its layer's normal declarations (set by
   *  flatten: `revert-layer` rolls back to what ranks below the latter, `revert` to the user agent's) */
  rank?: number;
  layerRank?: number;
  /** a route-scoped sheet's rule: the sheet's index in the table's `sheets` (absent for global sheets) */
  sheet?: number;
};

/** One @keyframes block: offsets 0…1 sharing these declarations; a timeline range name's (`entry 20%`) is
 *  `[name, fraction]`, resolved by the runtimes against a view timeline (Scroll-driven Animations 1 §4.4.2). */
export type KeyframeBlock = { name: string; offsets: KeyframeOffset[]; decls: Ast[]; where: string };
export type KeyframeOffset = number | [range: string, fraction: number];

export interface Flattened {
  /** sorted by cascade order: index = the entry's `order` */
  rules: FlatRule[];
  /** classes seen only in rules we could not use (print media, complex selectors…): known, but no native effect */
  knownClasses: Set<string>;
  /** in source order; a later @keyframes with the same name replaces an earlier one */
  keyframes: KeyframeBlock[];
  /** the cascade layers' names (dotted) in their final order (CSS Cascade 5 §6.4.3) */
  layers: string[];
  layerDeclarations?: number[];
}

type Ctx = {
  atoms: string[]; layer: number; origin: Origin; sheet: string; layerName: string; scoped?: number;
  /** CSS nesting: the enclosing style rule's selectors (`&` resolved) and what they converted to (nested declarations);
   *  with source texts, both as written */
  parent?: { sels: Ast[][]; used: SelInfo[]; texts?: string[]; usedTexts?: string[] };
  /** dev inspector: the sheet's text, the parent selectors as written, the enclosing at-rule preludes (outermost first) */
  source?: SourceText; at?: string[];
  /** the sheet's @namespace prefixes ("" = default) and URLs; `open` until a rule other than @import/@namespace (CSS
   *  Namespaces 3 §2: later @namespace rules are invalid) */
  ns?: { map: Map<string, string>; open: boolean };
};

/** A sheet's text, to show selectors and at-rule preludes as written (`flatten` with `css`). */
class SourceText {
  private readonly text: string;
  private readonly lines: number[] = [0];
  constructor(text: string) {
    this.text = text;
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) this.lines.push(i + 1);
  }

  /** From a lightningcss location (0-based line, 1-based column) to the `{` that opens the block. */
  prelude(loc: { line: number; column: number } | undefined): string {
    if (!loc) return '';
    const start = (this.lines[loc.line] ?? this.text.length) + loc.column - 1;
    let depth = 0, quote = '';
    for (let i = start; i < this.text.length; i++) {
      const c = this.text[i];
      if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'") quote = c;
      else if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if ((c === '{' || c === ';') && depth <= 0) return this.text.slice(start, i).replace(/\s+/g, ' ').trim();
    }
    return '';
  }
}

/** A selector list split at its top-level commas. */
function selectorParts(list: string): string[] {
  const parts: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c === '\\') i++;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) { parts.push(list.slice(from, i).trim()); from = i + 1; }
  }
  parts.push(list.slice(from).trim());
  return parts;
}

const unicodeRange = (ranges: Ast[]) =>
  ranges.map((r) => (r.start === r.end ? `U+${hex(r.start)}` : `U+${hex(r.start)}-${hex(r.end)}`)).join(',');
const hex = (n: number) => n.toString(16).toUpperCase();

/** `css` (a sheet's text, given for the dev inspector) records each rule's selector and at-rules as written. */
export function flatten(cx: Conversion, sheets: { name: string; ast: Ast; origin: Origin; css?: string; scoped?: number }[]): Flattened {
  const flat: FlatRule[] = [];
  const knownClasses = new Set<string>();
  const keyframes: KeyframeBlock[] = [];
  /** @keyframes inside @media, by name (the last one): a definition does nothing until an animation names it, and the
   *  animations that do usually sit in the same block, so it is taken unconditionally unless an unconditional one of the
   *  name exists (then that one is kept, warned). An animation outside the block naming it also runs where the media
   *  query does not hold. */
  const conditionalKeyframes = new Map<string, { blocks: KeyframeBlock[]; where: string }>();
  const layers: string[] = []; // first-seen order of (dotted) layer names
  let srcCounter = 0;

  // A scoped sheet can declare a layer even when another route mentioned it
  // first in the build. Keep each sheet's first declarations, including statements
  // without any rules and the implicit parents of dotted names.
  const declarations = new Map<number, Set<string>>();
  const layerIndex = (name: string, sheet = -1): number => {
    let names = declarations.get(sheet);
    if (!names) declarations.set(sheet, names = new Set());
    if (names.has(name)) return layers.indexOf(name);
    const dot = name.lastIndexOf('.');
    if (dot > 0) layerIndex(name.slice(0, dot), sheet); // `@layer a.b` declares a, then a.b inside it
    names.add(name);
    const i = layers.indexOf(name);
    return i >= 0 ? i : layers.push(name) - 1;
  };
  const collectClasses = (rules: Ast[]) => {
    for (const r of rules ?? []) {
      if (r.type === 'style') for (const sel of r.value.selectors) { const f = firstClass(sel); if (f) knownClasses.add(f); }
      if (r.value?.rules) collectClasses(r.value.rules);
    }
  };
  const pushDecls = (sels: SelInfo[], block: Ast, ctx: Ctx, where: string, texts?: string[]) => {
    if (!sels.length || !block) return;
    const normal = block.declarations ?? [];
    const important = block.importantDeclarations ?? [];
    for (const d of [...normal, ...important]) resolveImageUrls(d, ctx.sheet);
    const src = srcCounter++;
    for (const [i, sel] of sels.entries()) {
      const written = ctx.source ? { text: texts?.[i], at: ctx.at } : {};
      const base = { sel, atoms: ctx.atoms, layer: ctx.layer, origin: ctx.origin, src, where, ...written, ...(ctx.scoped !== undefined ? { sheet: ctx.scoped } : {}) };
      if (normal.length) flat.push({ ...base, decls: normal, important: false });
      if (important.length) flat.push({ ...base, decls: important, important: true });
    }
  };

  const walk = (rules: Ast[], ctx: Ctx) => {
    for (const rule of rules) {
      const v = rule.value;
      if (ctx.ns && rule.type !== 'namespace' && rule.type !== 'import') ctx.ns.open = false;
      const where = `${ctx.sheet}:${(v?.loc?.line ?? 0) + 1}:${v?.loc?.column ?? 0}`;
      switch (rule.type) {
        case 'style': {
          const scrollbar = webkitScrollbar(v);
          if (scrollbar) { walk(scrollbar.map((value) => ({ ...rule, value })), ctx); break; }
          const sels: SelInfo[] = [];
          const texts: string[] = [];
          const written = ctx.source ? selectorParts(ctx.source.prelude(v.loc)) : [];
          const resolved: Ast[][] = [];
          const resolvedTexts: string[] = [];
          for (const [p, parent] of (ctx.parent?.sels ?? [null]).entries()) for (const [k, sel] of v.selectors.entries()) {
            const compound = parent ? resolveNesting(sel, parent) : sel;
            resolved.push(compound);
            let text = '';
            if (ctx.source) {
              const own = written.length === v.selectors.length ? written[k] : written.join(', ');
              const outer = ctx.parent?.texts?.[p];
              text = outer === undefined ? own : own.includes('&') ? own.replaceAll('&', outer) : `${outer} ${own}`;
              resolvedTexts.push(text);
            }
            // `:is(A, B)` lists: one selector per alternative; alternatives with no native meaning are left out quietly
            // when another one applies. Not in the UA sheet and preflight, whose
            // lists are form-control rules native controls do not use (they would only add relation attributes).
            let alts: Ast[][];
            // no alternative: `:visited` never matches, as in a browser without history (quiet); past expandSelector's
            // caps: skipped with a warning
            let none: Skip = { skip: 'pseudo-class :visited (no history natively)', quiet: true };
            try { alts = ctx.origin === 'ua' || ctx.layerName === 'base' ? [compound] : expandSelector(compound); } catch (e) {
              if (!(e instanceof SelectorTooLarge)) throw e;
              alts = [];
              none = { skip: e.message };
            }
            const results = alts.length ? analyzeAlternatives(alts) : [none];
            const used = results.filter((r): r is SelInfo => !('skip' in r));
            for (const r of used) {
              sels.push(r);
              if (ctx.source) texts.push(text);
            }
            // an alternative that cannot be filed warns like a whole selector would (`dark:*:x` = `.dark .x > *`: two
            // combinators), also when another one applies: the app looks different where it would have matched
            const skipped = results.filter((r): r is Skip => 'skip' in r);
            for (const r of used.length ? skipped : skipped.slice(0, 1)) {
              // preflight/UA form-control and vendor selectors have no native meaning: count them instead of warning
              if (r.quiet || ctx.origin === 'ua' || ctx.layerName === 'base') {
                cx.ignored(`selector: ${r.skip}`);
                const known = r.known && firstClass(compound);
                if (known) knownClasses.add(known);
              } else {
                cx.curClass = firstClass(compound);
                cx.warn('selector', `skipped selector (${used.length ? 'alternative of a selector list: ' : ''}${r.skip})`, where);
                if (cx.curClass) knownClasses.add(cx.curClass);
                cx.curClass = null;
              }
            }
          }
          pushDecls(sels, v.declarations, ctx, where, texts);
          if (v.rules?.length) walk(v.rules, { ...ctx, parent: { sels: resolved, used: sels, texts: resolvedTexts, usedTexts: texts } });
          break;
        }
        case 'nested-declarations':
          if (ctx.parent) pushDecls(ctx.parent.used, v.declarations, ctx, where, ctx.parent.usedTexts);
          break;
        case 'media':
          for (const e of evalMediaQueryList(cx, v.query)) {
            if ('atoms' in e) { walk(v.rules, { ...ctx, atoms: [...ctx.atoms, ...e.atoms], ...enclosed(ctx, v) }); continue; }
            collectClasses(v.rules);
            if (e.drop !== 'print' && !e.never) cx.warn('media', `dropped @media rule: ${e.drop}`, where);
          }
          break;
        case 'container': {
          const e = evalContainerCondition(cx, v.name ?? null, v.condition);
          if ('atoms' in e) walk(v.rules, { ...ctx, atoms: [...ctx.atoms, ...e.atoms], ...enclosed(ctx, v) });
          else { collectClasses(v.rules); cx.warn('container', `dropped @container rule: ${e.drop}`, where); }
          break;
        }
        // CSS Transitions 2 §3.3: the rules inside apply only while an element's starting style is computed (its
        // before-change style when it had none: first rendered, or shown again after `display: none`): the `starting`
        // atom (the runtimes' NNCondAtom.starting; top level, or nested in a style rule as declarations)
        case 'starting-style':
          walk(v.rules ?? [], { ...ctx, atoms: [...ctx.atoms, 'starting'], ...enclosed(ctx, v) });
          break;
        case 'supports': {
          // true on one platform only (Safari's text-style test: evalSupports): that platform's atom
          const on = evalSupports(v.condition, ctx.ns?.map);
          if (on === SUPPORTS_ALL) walk(v.rules, { ...ctx, ...enclosed(ctx, v) });
          else if (on) walk(v.rules, { ...ctx, atoms: [...ctx.atoms, on === SUPPORTS_IOS ? 'ios' : 'android'], ...enclosed(ctx, v) });
          else { collectClasses(v.rules); cx.ignored('@supports block evaluated false'); } // known classes, no entries
          break;
        }
        case 'layer-statement':
          for (const nm of v.names) layerIndex([ctx.layerName, nm.join('.')].filter(Boolean).join('.'), ctx.scoped);
          break;
        case 'layer-block': {
          const name = [ctx.layerName, (v.name ?? ['<anon>' + srcCounter]).join('.')].filter(Boolean).join('.');
          walk(v.rules, { ...ctx, layer: ctx.origin === 'ua' ? -1 : layerIndex(name, ctx.scoped), layerName: name, ...enclosed(ctx, v) });
          break;
        }
        case 'property': registerProperty(cx, v); break;
        case 'font-face': fontFace(cx, v, ctx.sheet); break;
        case 'font-feature-values': // CSS Fonts 4 §6.9: per family, the names font-variant-alternates' functions take
          for (const family of v.name ?? []) {
            const fam = (cx.featureValues[String(family).toLowerCase()] ??= {});
            for (const block of Object.values(v.rules ?? {}) as Ast[]) {
              const names = (fam[block.name] ??= {});
              for (const [n, vals] of Object.entries(block.declarations ?? {})) names[n] = (vals as number[]).map(Number);
            }
          }
          break;
        case 'counter-style': counterStyle(cx, v, where); break;
        // CSS Anchor Positioning 1 §5.2: a fallback option's declarations (converted when the table is emitted)
        case 'position-try': cx.positionTry.push({ name: String(v.name), decls: v.declarations?.declarations ?? [], where }); break;
        case 'keyframes': {
          const name = v.name?.value ?? '';
          const blocks: KeyframeBlock[] = v.keyframes.map((k: Ast) => ({ name, where, decls: k.declarations.declarations ?? [],
            offsets: k.selectors.map((s: Ast): KeyframeOffset => (s.type === 'from' ? 0 : s.type === 'to' ? 1
              : s.type === 'timeline-range-percentage' ? [s.value.name, s.value.percentage] : s.value)) }));
          // inside @media (Radix Themes' dialogs under `prefers-reduced-motion: no-preference`, next to the rules that
          // name them): kept aside, taken after the walk when no unconditional @keyframes has the name
          if (ctx.atoms.length) { conditionalKeyframes.set(name, { blocks, where }); break; }
          for (let i = keyframes.length - 1; i >= 0; i--) if (keyframes[i].name === name) keyframes.splice(i, 1);
          keyframes.push(...blocks);
          break;
        }
        case 'import': cx.warn('at-rule', '@import ignored (feed resolved chunks instead)', where); break;
        // read by @supports selector(); selectors with a namespace component are skipped (selectors.ts)
        case 'namespace':
          if (ctx.ns?.open) ctx.ns.map.set(String(v.prefix ?? ''), String(v.url ?? ''));
          cx.ignored('@namespace');
          break;
        default: cx.warn('at-rule', `@${rule.type} ignored`, where);
      }
    }
  };

  /** with source texts: the context's at-rules plus this one's prelude (`@media (width >= 40rem)`) */
  const enclosed = (ctx: Ctx, v: Ast) => (ctx.source ? { at: [...(ctx.at ?? []), ctx.source.prelude(v.loc)] } : {});
  for (const s of sheets) {
    const source = s.css === undefined ? undefined : new SourceText(s.css);
    walk(s.ast.rules, { atoms: [], layer: -1, origin: s.origin, sheet: s.name, layerName: '', source, at: source && [],
      ns: { map: new Map(), open: true }, ...(s.scoped !== undefined ? { scoped: s.scoped } : {}) });
  }

  for (const [name, { blocks, where }] of conditionalKeyframes) {
    if (keyframes.some((k) => k.name === name)) cx.warn('at-rule', `@keyframes ${name} inside @media ignored (an unconditional one has the name)`, where);
    else keyframes.push(...blocks);
  }

  // layer order (CSS Cascade 5 §6.4.3): siblings in the order they are first declared, and a layer's sublayers before
  // its own rules (`@layer x { @layer y {…} .a {…} }`: x's own .a beats x.y's) — a post-order walk of the layer tree
  const children = new Map<string, string[]>();
  for (const n of layers) {
    const dot = n.lastIndexOf('.'), parent = dot > 0 ? n.slice(0, dot) : '';
    children.set(parent, [...(children.get(parent) ?? []), n]);
  }
  const order = new Map<string, number>();
  const visit = (n: string) => { for (const c of children.get(n) ?? []) visit(c); if (n) order.set(n, order.size); };
  visit('');
  for (const r of flat) if (r.layer >= 0) r.layer = order.get(layers[r.layer])!;
  // cascade: origin + layer + !important -> rank, then specificity, then source order
  const L = layers.length;
  const rank = (r: FlatRule) => {
    if (r.origin === 'ua') return r.important ? 10 + 2 * L : 0;
    if (!r.important) return r.layer < 0 ? 1 + L : 1 + r.layer; // unlayered beats every layer
    return r.layer < 0 ? 2 + L : 2 + L + (L - r.layer); // !important: layer order reversed, unlayered weakest
  };
  for (const r of flat) { r.rank = rank(r); r.layerRank = r.origin === 'ua' ? 0 : 1 + (r.layer < 0 ? L : r.layer); }
  const keyed = flat.map((r, i) => ({ r, i, k: [r.rank!, r.sel.spec[0], r.sel.spec[1], r.sel.spec[2], r.src] }));
  keyed.sort((a, b) => {
    for (let j = 0; j < 5; j++) if (a.k[j] !== b.k[j]) return a.k[j] - b.k[j];
    return a.i - b.i;
  });
  const layerDeclarations = L > 1 && [...declarations.keys()].some((s) => s >= 0)
    ? [...declarations].flatMap(([s, names]) => [...names].flatMap((n) => {
        const dot = n.lastIndexOf('.');
        return [s, order.get(n)!, dot > 0 ? order.get(n.slice(0, dot))! : -1];
      })) : undefined;
  return { rules: keyed.map((x) => x.r), knownClasses, keyframes, layerDeclarations, layers: [...order.keys()].sort((a, b) => order.get(a)! - order.get(b)!) };
}

/** `X::-webkit-scrollbar { … }` and `X::-webkit-scrollbar-thumb { … }` (Tailwind's scrollbar-hide, shadcn's no-scrollbar,
 *  thin custom bars): Chrome gives X custom scrollbars when a `::-webkit-scrollbar` rule matches it and its
 *  `scrollbar-width` and `scrollbar-color` are both `auto` (CSS Scrollbars 1 §3, Chrome 121+), which draw only what the
 *  parts paint: on a phone (Chrome 156 for Android) no bar unless a thumb is painted,
 *  none with `display: none`. Natively each part's rule is a declaration on X, so each part keeps its own cascade:
 *  `-nn-webkit-scrollbar: custom` (any `::-webkit-scrollbar` rule), `-nn-webkit-scrollbar-display` (its `display`) and
 *  `-nn-webkit-scrollbar-thumb: visible | none` (the thumb's background, when the rule sets one); the runtimes decide
 *  per element (NNComputedStyle.hidesScrollbars). A list with other selectors too (`.a, .b::-webkit-scrollbar`) is two
 *  rules. Undefined when no selector of the list ends with one of the two pseudo-elements; other parts (track, corner,
 *  `:hover` states) stay quiet skips. */
function webkitScrollbar(v: Ast): Ast[] | undefined {
  const part = (sel: Ast[]): string | undefined => {
    const last = sel[sel.length - 1];
    return last?.type === 'pseudo-element' && last.kind === 'webkit-scrollbar' && (last.value === 'scrollbar' || last.value === 'thumb') ? last.value : undefined;
  };
  const parts = (v?.selectors ?? []).filter(part);
  if (!parts.length) return undefined;
  const decl = (name: string, value: string) => ({ property: 'custom', value: { name, value: [{ type: 'token', value: { type: 'ident', value } }] } });
  const out: Ast[] = [];
  for (const kind of ['scrollbar', 'thumb']) {
    const sels = parts.filter((sel: Ast[]) => part(sel) === kind);
    if (!sels.length) continue;
    // a bare `::-webkit-scrollbar` (every element's) is `*::-webkit-scrollbar`
    const selectors = sels.map((sel: Ast[]) => (sel.length === 1 ? [{ type: 'universal' }] : sel.slice(0, -1)));
    const map = (list: Ast[] = [], first: Ast[]) => [...first, ...list.flatMap((d) => {
      const prop = d.property === 'unparsed' ? d.value?.propertyId?.property : d.property;
      if (kind === 'scrollbar') return prop === 'display' ? [decl('-nn-webkit-scrollbar-display', d.value?.type === 'keyword' && d.value.value === 'none' ? 'none' : 'auto')] : [];
      // the thumb paints when its background has a colour that is not transparent or an image (a var(): assumed to)
      const paints = (color: Ast) => color?.alpha !== 0;
      const image = (i: Ast) => i?.type !== undefined && i.type !== 'none';
      if (d.property === 'unparsed') return prop === 'background' || prop === 'background-color' ? [decl('-nn-webkit-scrollbar-thumb', 'visible')] : [];
      if (prop === 'background') return [decl('-nn-webkit-scrollbar-thumb', d.value.some((l: Ast) => paints(l.color) || image(l.image)) ? 'visible' : 'none')];
      if (prop === 'background-color') return [decl('-nn-webkit-scrollbar-thumb', paints(d.value) ? 'visible' : 'none')];
      if (prop === 'background-image' && d.value.some(image)) return [decl('-nn-webkit-scrollbar-thumb', 'visible')];
      return [];
    })];
    const block = v.declarations ?? {};
    const declarations = map(block.declarations, kind === 'scrollbar' ? [decl('-nn-webkit-scrollbar', 'custom')] : []);
    const importantDeclarations = map(block.importantDeclarations, []);
    if (declarations.length || importantDeclarations.length) out.push({ ...v, selectors, declarations: { declarations, importantDeclarations }, rules: [] });
  }
  const rest = v.selectors.filter((sel: Ast[]) => !part(sel));
  return [...out, ...(rest.length ? [{ ...v, selectors: rest }] : [])];
}

const UNIT_SUFFIX: Record<string, string> = { seconds: 's', milliseconds: 'ms' };
/** A lightningcss angle / time / resolution (`{type: 'deg', value: 20}`) as CSS text. */
const unitText = (x: Ast): string | null => typeof x?.value === 'number' && typeof x?.type === 'string' ? `${num(x.value)}${UNIT_SUFFIX[x.type] ?? x.type}` : null;

function registerProperty(cx: Conversion, v: Ast) {
  // `<color>` / `<length>` alone: getPropertyValue serializes their computed values as Chrome does (StyleTable.syntax)
  const one = v.syntax?.type === 'components' && v.syntax.value.length === 1 && v.syntax.value[0].multiplier?.type === 'none' ? v.syntax.value[0].kind?.type : null;
  if (one === 'color' || one === 'length') cx.syntax[v.name] = one; else delete cx.syntax[v.name];
  const iv = v.initialValue;
  if (!iv) return cx.registered.set(v.name, { inherits: v.inherits, initial: null });
  if (iv.type === 'token-list') return cx.registered.set(v.name, { inherits: v.inherits, initial: iv.value });
  if (iv.type === 'color') return cx.registered.set(v.name, { inherits: v.inherits, initial: [{ type: 'color', value: iv.value }] });
  // typed initial value (e.g. syntax "<percentage>"): keep its CSS text as a single ident token
  const lenTxt = (x: Ast): string | null =>
    x?.type === 'value' || x?.type === 'dimension' ? `${num(x.value.value)}${x.value.unit}` : x?.type === 'percentage' ? `${num(x.value * 100)}%` : null;
  const txt = iv.type === 'percentage' ? `${num(iv.value * 100)}%`
    : iv.type === 'length' || iv.type === 'length-percentage' ? lenTxt(iv.value)
    : iv.type === 'number' || iv.type === 'integer' ? num(iv.value)
    // <angle>, <time>, <resolution> (shadcn-v4's `--shimmer-angle: 20deg`): the dimension's CSS text
    : iv.type === 'angle' || iv.type === 'time' || iv.type === 'resolution' ? unitText(iv.value) : null;
  if (txt == null) cx.warn('vars', `@property ${v.name}: initial-value type ${iv.type} not handled`);
  cx.registered.set(v.name, { inherits: v.inherits, initial: txt == null ? null : [{ type: 'token', value: { type: 'ident', value: txt } }] });
}

/** `sheet` is the stylesheet's public URL: url()s inside it are relative to it ("../media/x.woff2"). */
/** @counter-style (CSS Counter Styles 3 §3): its descriptors as the runtimes read them (context.ts CounterStyleRule).
 *  Symbols are strings or identifiers; image symbols are not supported (the rule is dropped, warned), and so is a rule
 *  whose system lacks the symbols it needs (as in CSS: it does not define the style). */
function counterStyle(cx: Conversion, v: Ast, where: string) {
  const name = String(v.name ?? '');
  const rule: CounterStyleRule = {};
  const words = (tokens: Ast[]) => tokens.filter((t) => !(t.type === 'token' && (t.value.type === 'white-space' || t.value.type === 'comment')));
  const symbol = (t: Ast): string | null => t.type === 'token' && (t.value.type === 'string' || t.value.type === 'ident') ? String(t.value.value) : null;
  // an integer, or calc()/min()/max()/clamp() of one: rounded to the nearest integer (CSS Values 4 §10.9) and clamped
  // to the descriptor's range (§10.12: a <non-negative-integer>'s `calc(-1)` is 0; additive-symbols, pad)
  const int = (t: Ast, min = -Infinity): number | null => {
    if (t.type === 'token' && t.value.type === 'number' && Number.isInteger(t.value.value)) return t.value.value;
    if (t.type !== 'function' || !/^(calc|min|max|clamp)$/i.test(t.value.name)) return null;
    const txt = resolveList(cx, [t], null, new Map());
    const n = typeof txt === 'string' ? fold(txt, 'number') : null;
    return typeof n === 'number' && Number.isFinite(n) ? Math.max(min, Math.round(n)) : null;
  };
  for (const d of v.declarations?.declarations ?? []) {
    const prop = String(d.value?.name ?? d.property ?? '');
    const ts = words(d.value?.value ?? []);
    const text = ts.map((t) => symbol(t) ?? int(t) ?? '').join(' ');
    switch (prop) {
      case 'system': rule.system = text; break;
      case 'symbols': {
        const s = ts.map(symbol);
        if (s.some((x) => x === null)) { cx.warn('at-rule', `@counter-style ${name}: image symbols not supported`, where); return; }
        rule.symbols = s as string[];
        break;
      }
      case 'additive-symbols': {
        const out: [number, string][] = [];
        let w: number | null = null, s: string | null = null;
        for (const t of [...ts, { type: 'token', value: { type: 'comma' } }]) {
          if (t.type === 'token' && t.value.type === 'comma') { if (w !== null && s !== null) out.push([w, s]); w = s = null; continue; }
          if (int(t, 0) !== null) w = int(t, 0); else s = symbol(t);
        }
        rule.additive = out;
        break;
      }
      case 'negative': rule.negative = ts.map(symbol).filter((x): x is string => x !== null).slice(0, 2); break;
      case 'prefix': rule.prefix = symbol(ts[0] ?? {}) ?? ''; break;
      case 'suffix': rule.suffix = symbol(ts[0] ?? {}) ?? ''; break;
      case 'range': {
        if (text === 'auto') break;
        const vals = ts.filter((t) => !(t.type === 'token' && t.value.type === 'comma')).map((t) => int(t));
        const pairs: [number | null, number | null][] = [];
        for (let i = 0; i + 1 < vals.length; i += 2) pairs.push([vals[i], vals[i + 1]]);
        rule.range = pairs;
        break;
      }
      case 'pad': {
        const n = ts.map((t) => int(t, 0)).find((x) => x !== null), s = ts.map(symbol).find((x) => x !== null);
        if (n != null && s != null) rule.pad = [n, s];
        break;
      }
      case 'fallback': rule.fallback = text; break;
      case 'speak-as': break;
      default: cx.warn('at-rule', `@counter-style ${name}: descriptor ${prop} ignored`, where);
    }
  }
  cx.counterStyles[name] = rule;
}

function fontFace(cx: Conversion, v: Ast, sheet: string) {
  const base = new URL(sheet, 'nn://app/');
  const resolve = (u: string) => { const url = new URL(u, base); return url.protocol === 'nn:' ? url.pathname + url.search : url.href; };
  const ff: Conversion['fontFaces'][number] = { family: '', files: [] };
  for (const p of v.properties) {
    if (p.type === 'font-family') ff.family = p.value;
    else if (p.type === 'font-weight') ff.weight = p.value.map((w: Ast) => w.value?.value ?? 400);
    else if (p.type === 'font-style') ff.style = p.value.type;
    else if (p.type === 'font-stretch') { // one or two widths (CSS Fonts 4 §4.4); `auto`: the face's own (not read: normal)
      const w = (Array.isArray(p.value) ? p.value : [p.value]).map((x: Ast) => fontStretch(x)).filter((x: number | null): x is number => x != null);
      if (w.length) ff.stretch = [Math.min(...w), Math.max(...w)];
    }
    else if (p.type === 'source') {
      for (const s of p.value) {
        // a `data:` URI without data cannot load: the next source is the one used (CSS Fonts 4 §4.3.1)
        if (s.type === 'url' && /^data:[^,]*,\s*$/i.test(String(s.value.url.url))) continue;
        if (s.type === 'url') ff.files.push({ url: resolve(s.value.url.url) });
        else if (s.type === 'local') (ff.local ??= []).push(s.value);
      }
    } else if (p.type === 'custom') (ff.overrides ??= {})[p.value.name] = p.value.value.map((t: Ast) => resolveOne(cx, t, null, new Map(), 0)).join('');
  }
  // unicode-range may come before or after src
  const ur = v.properties.find((p: Ast) => p.type === 'unicode-range');
  if (ur) for (const f of ff.files) f.range = unicodeRange(ur.value);
  cx.fontFaces.push(ff);
}

/** `url()` images of `background`/`background-image`, `mask`/`mask-image`, `border-image`/`-source`, `list-style(-image)` and
 *  `content` resolved against their sheet
 *  (`url(../media/a.png)` in `/_next/static/chunks/x.css` is `/_next/static/media/a.png`), as a browser resolves them;
 *  `data:` URIs and `#id` references (an SVG <mask>) as written. */
function resolveImageUrls(d: Ast, sheet: string) {
  const layered = d.property === 'background' || d.property === 'mask';
  const images = d.property === 'background-image' || d.property === 'mask-image' ? d.value : layered ? d.value?.map((l: Ast) => l.image)
    : d.property === 'border-image-source' || d.property === 'list-style-image' ? [d.value] : d.property === 'border-image' ? [d.value?.source]
    : d.property === 'list-style' ? [d.value?.image]
    : d.property === 'custom' && d.value?.name === 'content' && Array.isArray(d.value.value) ? d.value.value.filter((t: Ast) => t.type === 'url') : null;
  if (!Array.isArray(images)) return;
  const base = new URL(sheet, 'nn://app/');
  for (const img of images) {
    if (img?.type !== 'url' || typeof img.value?.url !== 'string' || /^([a-z]+:|#)/i.test(img.value.url)) continue;
    const url = new URL(img.value.url, base);
    // the fragment stays: `url(icons.svg#cart)` names the file's :target (an SVG stack: NNSVG.urlFragment)
    img.value.url = url.protocol === 'nn:' ? url.pathname + url.search + url.hash : url.href;
  }
}
