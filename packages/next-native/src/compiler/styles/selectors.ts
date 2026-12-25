// Selector -> where the entry is filed (class | tag | * | :root | children of a class), the subject's element states
// (condition atoms), specificity, and the structural conditions the runtime evaluates per element (`Match`).
//
// Supported shapes (everything Tailwind v4 variants emit, plus plain CSS of the same form):
//   subject compound: one class or a type, states (:hover…), [attr] and #id selectors (#x = [id="x"], an ID's specificity), :first-child/:last-child/:only-child/
//                     :nth-child(An+B), :not(<one of those>), :has(<relative selector>) (several: all must hold),
//                     :not(:has(<relative selector>)) (Tailwind's not-has-*: "!" before the :has() combinator)
//   a chain of relations: `A > subject`, `A subject`, `A ~ subject`, `A + subject` (A is a compound, :has() included:
//   Tailwind's `group-has-*`, `*:` under a `has-*`), `A > B C`; Tailwind 3's `.x > A ~ subject` (space-*, divide-*):
//   filed under `.x`'s children, the `~` relation on the subject; and further relations of a compound from `:is()`/
//   `:where()` arguments with a combinator (`.x:is(.dark *)` next to a group-* or in-data-* relation: all must hold)
// `:is()`/`:where()` are merged into the compound they appear in (`.x:is(:where(.group):hover *)` = group-hover); their
// selector lists are expanded first (`expandSelector`: Tailwind's `open:` is `:is([open], :popover-open, :open)`, the
// class-based `dark:` variant `:where(.dark, .dark *)`).
import type { Ast } from './context.ts';

export type Target =
  | { kind: 'class'; name: string }
  | { kind: 'tag'; name: string }
  | { kind: 'universal' }
  | { kind: 'root' }
  /** `.name > subject`: filed under the parent's class (space-y-*, divide-*, `*:` variants) */
  | { kind: 'children'; name: string }
  /** a subject without class or type below an ancestor with this class (`.name *`, Tailwind 4's `**:` variants,
   *  `.name [data-slot=x]`): the runtime looks these entries up by the classes of the element's ancestors */
  | { kind: 'descendants'; name: string };

/** [attribute, operator, value]; no operator = presence; a name starting with "!" negates it (`:not([…])`); a 4th
 *  entry "i" compares the value ASCII case-insensitively (`[type=a i]`, Selectors 4 §6.3) */
export type AttrSel = [string] | [string, string, string] | [string, string, string, 'i'];

/** Conditions on another element (or on the subject beyond its class/tag). Runtime contract (styles.md §4):
 *  c: required classes, t: tag, s: states, a: attributes, p: structural pseudos ("first", "last", "only",
 *  "nth:A:B", "nth-last:A:B", "nth-type:A:B", "nth-last-type:A:B", "only-type", "empty", "root", "link", "lang:<ranges,…>",
 *  "dir:ltr", "dir:rtl";
 *  "!…" negated), h: :has([combinator,] compound), a list of those pairs for several :has(); a combinator
 *  prefixed with "!" (`"! "`, `"!>"`) negates it (`:not(:has(…))`); n: `:not(S)` for any other S, compounds (with
 *  their relations) none of which may match; o: `:nth-child(An+B of S)` / `:nth-last-child(An+B of S)`, pairs of the
 *  pseudo ("nth:A:B", "nth-last:A:B", "!…" negated) and the alternatives of S (counted among the siblings matching S);
 *  r: the relation of this compound to another element [combinator, compound], whose own r continues the chain
 *  (`A > B C`: C's r is [" ", B], B's r is [">", A]); a list of such pairs when the compound has several relations,
 *  all of which must hold (`A .x:is(.dark *)`: [[" ", A], [" ", .dark]]), the chain's own first.
 *  q: on a :has() argument and on the compound of a `~` / `+` relation, the compound as CSS (its relations too): the
 *  element it tests may be in a web island, whose page answers it with matches() (islandQueries). */
export interface MatchCompound { c?: string[]; t?: string; s?: string[]; a?: AttrSel[]; p?: string[]; h?: HasMatch; n?: MatchCompound[]; o?: [string, MatchCompound[]][]; r?: RelMatch; q?: string }
export type HasMatch = [string, MatchCompound] | [string, MatchCompound][];
export type RelMatch = [string, MatchCompound] | [string, MatchCompound][];
/** Emitted as the 4th entry field. */
export type Match = MatchCompound;

/** A compound's :has() conditions as a list (one pair or several). */
export const hasList = (m?: MatchCompound): [string, MatchCompound][] =>
  !m?.h ? [] : typeof m.h[0] === 'string' ? [m.h as [string, MatchCompound]] : (m.h as [string, MatchCompound][]);
/** A compound's relations as a list (one pair or several). */
export const relList = (m?: MatchCompound): [string, MatchCompound][] =>
  !m?.r ? [] : typeof m.r[0] === 'string' ? [m.r as [string, MatchCompound]] : (m.r as [string, MatchCompound][]);
/** Adds a relation to a compound's (`first`: before the ones it has: the chain's own). */
function addRel(m: MatchCompound, rel: [string, MatchCompound], first = false): void {
  const list = relList(m);
  if (first) list.unshift(rel); else list.push(rel);
  m.r = list.length === 1 ? list[0] : list;
}

export type SelInfo = { target: Target; states: string[]; spec: [number, number, number]; match?: Match };
/** `known`: the class is in the table without entries (it never applies natively, so the runtime does not call it
 *  unknown) */
export type Skip = { skip: string; quiet?: boolean; known?: boolean };

/** The view transition pseudo-elements -> the native overlay's tags. */
export const VT_TAGS: Record<string, string> = {
  'view-transition': 'nn-vt-root', 'view-transition-group': 'nn-vt-group', 'view-transition-image-pair': 'nn-vt-pair',
  'view-transition-old': 'nn-vt-old', 'view-transition-new': 'nn-vt-new',
};
/** The class an overlay element of a captured element named `name` has (`::view-transition-group(name)`). */
export const vtNameClass = (name: string) => `-nn-vtn-${name}`;
/** The class an overlay element has for each of the captured element's `view-transition-class` names. */
export const vtClass = (name: string) => `-nn-vtc-${name}`;

const STATE_PSEUDOS = new Set(['hover', 'active', 'focus', 'focus-visible', 'focus-within', 'disabled', 'enabled', 'checked',
  // form states (Selectors 4 §14): `read-only` from the element's props, the others set by the runtime's forms as values
  // change (Forms/NNFormStates); `:read-write` is `!read-only` (every element is one or the other)
  'read-only', 'placeholder-shown', 'indeterminate', 'valid', 'invalid', 'user-valid', 'user-invalid',
  // `:default` (a checkbox / radio checked by default, an option selected by default, a form's default button) and
  // `:in-range` / `:out-of-range` (min / max of number, date and time inputs; a range input's own), also Forms/NNFormStates
  'default', 'in-range', 'out-of-range']);
/** A form state as its atom: `:read-write` is the negated `read-only`; Firefox's `:-moz-read-only`/`-moz-read-write`
 *  are not Chrome's (an invalid selector: the alternative is dropped, as Chrome's forgiving `:where()` drops it). */
function stateAtom(c: Ast): string | null | 'vendor' {
  if (c.vendorPrefix?.length && (c.kind === 'read-only' || c.kind === 'read-write' || c.kind === 'placeholder-shown')) return 'vendor';
  if (c.kind === 'read-write') return '!read-only';
  return STATE_PSEUDOS.has(c.kind) ? c.kind : null;
}
const negate = (atom: string) => (atom.startsWith('!') ? atom.slice(1) : '!' + atom);
// pseudo-elements with no native counterpart (::before/::after/::marker/::placeholder are states of their element)
const QUIET_PSEUDO_ELEMENTS = new Set(['selection', 'first-line']);
/** Vendor pseudo-elements of form controls (prefix dropped) -> the part atom the drawn control resolves. */
const CONTROL_PARTS: Record<string, string> = {
  'slider-runnable-track': 'control-track', 'range-track': 'control-track', 'progress-bar': 'control-track', 'meter-bar': 'control-track',
  'slider-thumb': 'control-thumb', 'range-thumb': 'control-thumb', 'progress-value': 'control-thumb',
  'meter-optimum-value': 'control-thumb', 'meter-suboptimum-value': 'control-thumb', 'meter-even-less-good-value': 'control-thumb',
  // a file input's button (Forms/NNFileControl): Tailwind's `file:` variants; a date input's calendar or clock
  // (Forms/NNDateControl: `display: none` removes it, tailadmin's own icon takes its place)
  'file-selector-button': 'control-thumb', 'file-upload-button': 'control-thumb', 'calendar-picker-indicator': 'control-thumb',
  // a color input's swatch and the box around it (Forms/NNColorControl, iOS)
  'color-swatch-wrapper': 'control-track', 'color-swatch': 'control-thumb',
};
/** `:popover-open` and `:modal` as the attributes the runtime sets on top-layer elements; `:target` as the one it sets
 *  on the element the URL's fragment names (NNDocument.setTarget, NNRouter's fragment entries).
 *  `:-internal-dialog-in-top-layer` (the UA sheet's, as Chrome's): a modal dialog for as long as it is in the top layer,
 *  also while it leaves it after close() (an `overlay` transition), when `:modal` no longer matches: the dialog keeps
 *  its place for its exit. */
export const TOP_LAYER_PSEUDOS: Record<string, string> = { 'popover-open': ':popover-open', modal: ':modal', target: ':target',
  '-internal-dialog-in-top-layer': ':in-top-layer' };
/** The elements `:required` / `:optional` apply to. */
const FORM_FIELDS = ['input', 'select', 'textarea'];
const COMBINATORS: Record<string, string> = { child: '>', descendant: ' ', 'later-sibling': '~', 'next-sibling': '+' };
const vendor = (k: unknown) => /^-(webkit|moz)-/.test(String(k));

type Spec = [number, number, number];
interface Compound {
  classes: string[]; tag?: string; universal: boolean; root: boolean; states: string[]; attrs: AttrSel[]; pseudo: string[]; has: [string, Compound][];
  /** `:not(S)` alternatives (each a complex selector) none of which may match */
  not: Complex[];
  /** `:nth-child(An+B of S)`: [pseudo string, the alternatives of S] */
  nthOf: [string, Complex[]][];
  /** further relations of the compound, each [combinator, the complex selector it relates to] (`:is(A *)` after another
   *  relation: an ancestor matching A, independently of the chain's) */
  rels: [string, Complex][];
}
interface Complex { compounds: Compound[]; combs: string[]; spec: Spec }

const emptyCompound = (): Compound => ({ classes: [], universal: false, root: false, states: [], attrs: [], pseudo: [], has: [], not: [], nthOf: [], rels: [] });
const add = (a: Spec, b: Spec) => { for (let i = 0; i < 3; i++) a[i] += b[i]; };
function maxSpec(a: Spec, b: Spec): Spec {
  const i = a.findIndex((x, k) => x !== b[k]);
  return i >= 0 && b[i] > a[i] ? b : a;
}

function mergeInto(a: Compound, b: Compound): string | null {
  if (b.tag && a.tag && a.tag !== b.tag) return 'conflicting type selectors';
  if (b.root && (a.tag || a.classes.length)) return ':root compound';
  a.classes.push(...b.classes);
  a.tag ??= b.tag;
  a.universal ||= b.universal;
  a.root ||= b.root;
  a.states.push(...b.states);
  a.attrs.push(...b.attrs);
  a.pseudo.push(...b.pseudo);
  a.has.push(...b.has);
  a.not.push(...b.not);
  a.nthOf.push(...b.nthOf);
  a.rels.push(...b.rels);
  return null;
}

function attribute(c: Ast): AttrSel | null {
  if (!c.operation) return [c.name];
  const ops: Record<string, string> = { equal: '=', includes: '~=', 'dash-match': '|=', prefix: '^=', substring: '*=', suffix: '$=' };
  const op = ops[c.operation.operator];
  if (!op) return null;
  return c.operation.caseSensitivity === 'ascii-case-insensitive' ? [c.name, op, String(c.operation.value), 'i'] : [c.name, op, String(c.operation.value)];
}

/** :first-child… -> pseudo string, or null when unsupported (`:nth-child(… of S)` is `nthOf`) */
function structural(c: Ast): string | null {
  switch (c.kind) {
    case 'first-child': return 'first';
    case 'last-child': return 'last';
    case 'only-child': return 'only';
    case 'nth-child': return c.of ? null : `nth:${c.a}:${c.b}`;
    case 'nth-last-child': return c.of ? null : `nth-last:${c.a}:${c.b}`;
    case 'first-of-type': return 'nth-type:0:1';
    case 'last-of-type': return 'nth-last-type:0:1';
    case 'only-of-type': return 'only-type';
    case 'nth-of-type': return `nth-type:${c.a}:${c.b}`;
    case 'nth-last-of-type': return `nth-last-type:${c.a}:${c.b}`;
    case 'empty': return 'empty';
    // `:link` (no link is visited natively) and `:any-link`: an <a> or <area> with an href
    case 'link': case 'any-link': return 'link';
    // the element's language (its nearest `lang` attribute) matches one of the ranges (RFC 4647 extended filtering)
    case 'lang': return (c.languages as string[]).some((l) => l.includes(',')) ? null : `lang:${(c.languages as string[]).join(',')}`;
    // the element's directionality (HTML: its nearest valid `dir` attribute, ltr at the root; `auto` as ltr)
    case 'dir': return c.direction === 'ltr' || c.direction === 'rtl' ? `dir:${c.direction}` : null;
    default: return null;
  }
}

/** The alternatives of a selector list argument (`:not(A, B)`, `of S`) as complex selectors; a Skip when one is not
 *  supported, or tests an element state (the runtime restyles on state changes only for the states of the entry's
 *  condition, so a state inside them would go stale). */
function alternatives(lists: Ast[][]): { alts: Complex[]; spec: Spec } | Skip {
  const alts: Complex[] = [];
  let spec: Spec = [0, 0, 0];
  let sels: Ast[][];
  // (each list on its own: flatMap(expandSelector) would pass the list's index as the depth)
  try { sels = lists.flatMap((l) => expandSelector(l)); } catch (e) { if (e instanceof SelectorTooLarge) return { skip: e.message }; throw e; }
  for (const sel of sels) {
    const cx = parseComplex(sel);
    if ('skip' in cx) return cx;
    if (cx.compounds.some(hasStates)) return { skip: 'element state in a selector argument' };
    alts.push(cx);
    spec = maxSpec(spec, cx.spec);
  }
  return { alts, spec };
}

const hasStates = (c: Compound): boolean => c.states.length > 0 || c.has.some(([, x]) => hasStates(x))
  || c.not.some((x) => x.compounds.some(hasStates)) || c.nthOf.some(([, xs]) => xs.some((x) => x.compounds.some(hasStates)))
  || c.rels.some(([, x]) => x.compounds.some(hasStates));

/** One selector per alternative of the `:is()`/`:where()` selector lists in it (`.x:is(A, B)` = `.x:is(A)`, `.x:is(B)`).
 *  `:open` is `[open]` (details and dialog are the native elements it matches); `:popover-open` is an attribute the
 *  runtime sets (TOP_LAYER_PSEUDOS). Empty: the
 *  selector never matches natively. Lists of platform attributes (`ios:`, platformAtom) stay as they are. `:has(A, B)` is
 *  `:has(A)` or `:has(B)`: one alternative each (`:not(:has(A, B))` = `:not(:has(A)):not(:has(B))`). */
const MAX_EXPANDED_SELECTORS = 512;
const MAX_EXPAND_DEPTH = 16;
/** Past the caps (`.x:is(.a, .b)` 18 times: 2^18 selectors): thrown up to the rule, which is skipped with a warning
 *  (an empty list here would read as "never matches" quietly, and inside `:not()` as no condition at all). */
export class SelectorTooLarge extends Error {}
const tooLarge = () => new SelectorTooLarge(`selector expands to over ${MAX_EXPANDED_SELECTORS} alternatives or ${MAX_EXPAND_DEPTH} nested lists`);

export function expandSelector(components: Ast[], depth = 0): Ast[][] {
  if (depth > MAX_EXPAND_DEPTH) throw tooLarge();
  let out: Ast[][] = [[]];
  for (const c of components) {
    // a native app keeps no history: `:visited` never matches (as in a fresh browser profile), and `:not(:visited)` holds
    if (c.type === 'pseudo-class' && c.kind === 'visited') return [];
    // native fields have no autofill state (the browser's autofill highlight): `:autofill` never matches either
    if (c.type === 'pseudo-class' && (c.kind === 'autofill' || (c.kind === 'custom' && /^(-webkit-)?autofill$/.test(c.name)))) return [];
    // `:required` / `:optional` (Selectors 4 §14.5): an input, select or textarea with / without the `required` attribute,
    // one alternative per element (the type keeps the pseudo-class's specificity: `typeNoSpec`)
    if (c.type === 'pseudo-class' && (c.kind === 'required' || c.kind === 'optional')) {
      if (out.length * FORM_FIELDS.length > MAX_EXPANDED_SELECTORS) throw tooLarge();
      const req = { type: 'attribute', namespace: null, name: 'required', operation: null };
      const test = c.kind === 'required' ? req : { type: 'pseudo-class', kind: 'not', selectors: [[req]] };
      out = out.flatMap((o) => FORM_FIELDS.map((t) => [...o, { type: 'type', name: t, typeNoSpec: true }, test]));
      continue;
    }
    if (c.type === 'pseudo-class' && c.kind === 'has') {
      // its arguments' own lists too: `:has(:is(A, B))` = `:has(A)` or `:has(B)` (shadcn's `:not(:has(:is(A, B)))`)
      const args: Ast[][] = [];
      for (const s of c.selectors as Ast[][]) {
        for (const e of expandSelector(s, depth + 1)) {
          args.push(e);
          if (args.length > MAX_EXPANDED_SELECTORS) throw tooLarge();
        }
      }
      if (out.length * args.length > MAX_EXPANDED_SELECTORS) throw tooLarge();
      out = out.flatMap((o) => args.map((sel) => [...o, { ...c, selectors: [sel] }]));
      continue;
    }
    const lists = c.type === 'pseudo-class' && (c.kind === 'is' || c.kind === 'where' || c.kind === 'not')
      && !c.selectors.some((p: Ast[]) => p[0]?.type === 'attribute' && ROOT_ATTRS.has(p[0].name));
    if (!lists) {
      const own = c.type === 'pseudo-class' && c.kind === 'open' ? { type: 'attribute', namespace: null, name: 'open', operation: null } : c;
      out = out.map((o) => [...o, own]);
      continue;
    }
    const seen = new Set<string>();
    const alts: Ast[][] = [];
    for (const s of c.selectors as Ast[][]) {
      for (const a of expandSelector(s, depth + 1)) {
        const key = JSON.stringify(a);
        if (!seen.has(key)) {
          seen.add(key);
          alts.push(a);
          if (alts.length > MAX_EXPANDED_SELECTORS) throw tooLarge();
        }
      }
    }
    if (c.kind === 'not') {
      // Keep the group until its specificity is known. Two authored :not()s still add.
      if (alts.length) out = out.map((o) => [...o, { ...c, selectors: alts }]);
    }
    else {
      if (out.length * alts.length > MAX_EXPANDED_SELECTORS) throw tooLarge();
      out = out.flatMap((o) => alts.map((a) => [...o, { ...c, selectors: [a] }]));
    }
  }
  return out;
}

/** Parses a complex selector into compounds joined by combinators (left to right), merging :is()/:where(). */
function parseComplex(components: Ast[], relative = false): Complex | Skip {
  const compounds: Compound[] = [emptyCompound()];
  const combs: string[] = [];
  const spec: Spec = [0, 0, 0];
  const cur = () => compounds[compounds.length - 1];
  for (const c of components) {
    switch (c.type) {
      case 'combinator': {
        const comb = COMBINATORS[c.value];
        if (!comb) return { skip: `combinator (${c.value})` };
        combs.push(comb);
        compounds.push(emptyCompound());
        break;
      }
      case 'class': cur().classes.push(c.name); spec[1]++; break;
      case 'type': {
        const t = String(c.name).toLowerCase();
        // a `:required` alternative for another element than the compound's type never matches
        if (cur().tag && cur().tag !== t) return c.typeNoSpec ? { skip: ':required / :optional on another element', quiet: true } : { skip: 'compound type selector' };
        if (!c.typeNoSpec) spec[2]++;
        cur().tag = t; break;
      }
      case 'universal': cur().universal = true; break;
      // `*|` (any namespace, Selectors 4 §6.1: `*|*`, `*|div`, also inside `:nth-child(of S)`): every element the runtimes
      // draw has one, so it matches as without it (WPT nth-child-of-universal-selector); `|E` and named prefixes stay unknown
      case 'namespace': if (c.kind !== 'any') return { skip: `selector component namespace ${c.kind}` }; break;
      case 'nesting': return { skip: 'nesting without parent' };
      // `#x` matches the element whose ID is x: the attribute condition `[id="x"]` with an ID's specificity (HTML
      // documents are never in quirks mode here, so the match is case-sensitive)
      case 'id': cur().attrs.push(['id', '=', String(c.name)]); spec[0]++; break;
      case 'attribute': {
        // `[a=b s]` (Selectors 4 §6.3): Chrome 156 does not parse the `s` flag, so it drops the whole rule; so do we
        if (c.operation?.caseSensitivity === 'explicit-case-sensitive') return { skip: 'attribute selector flag s (Chrome drops the rule)', quiet: true };
        const a = attribute(c);
        if (!a) return { skip: 'attribute selector operator' };
        cur().attrs.push(a); spec[1]++; break;
      }
      case 'pseudo-element': {
        const k = c.kind === 'custom' ? c.name : c.kind;
        // the view transition overlay's pseudo-elements (CSS View Transitions 1 §3, 2 §3.3): elements of the native
        // overlay document (Render/NNViewTransition, render/NNViewTransition.kt), tags VT_TAGS, a captured element's name
        // and view-transition-class as classes (vtNameClass, vtClass). They originate from the root only.
        if (VT_TAGS[k]) {
          const c0 = cur();
          if (compounds.length > 1 || c0.classes.length || c0.attrs.length || c0.states.length || c0.pseudo.length || (c0.tag && c0.tag !== 'html'))
            return { skip: `::${k} on an element other than the root` };
          c0.root = false; c0.tag = VT_TAGS[k]; c0.universal = false;
          const name = c.part?.name;
          if (name && name !== '*') { c0.classes.push(vtNameClass(name)); spec[2]++; }
          for (const cl of c.part?.classes ?? []) { c0.classes.push(vtClass(cl)); spec[1]++; }
          break;
        }
        // the native control resolves its placeholder text style with this state
        if (k === 'placeholder') { cur().states.push('placeholder'); spec[2]++; break; }
        // a list item's marker: resolved with this state (text color, font, content of the marker)
        if (k === 'marker') { cur().states.push('marker'); spec[2]++; break; }
        // generated content: the element's ::before / ::after box, resolved from the entries with this atom
        if (k === 'before' || k === 'after') { cur().states.push(k); spec[2]++; break; }
        // the first letter of a block's first line: resolved with this atom (NNInlineContent.firstLetter)
        if (k === 'first-letter') { cur().states.push(k); spec[2]++; break; }
        // the block's first formatted line: resolved with this atom (NNInlineContent.firstLine)
        if (k === 'first-line') { cur().states.push(k); spec[2]++; break; }
        // a top-layer element's (an open dialog's or popover's) backdrop box: resolved with this atom (DOM/NNTopLayer)
        if (k === 'backdrop') { cur().states.push(k); spec[2]++; break; }
        // a video's WebVTT cues (all of them; `::cue(<selector>)` is not matched): resolved with this atom (NNCaptions)
        if (k === 'cue') { cur().states.push(k); spec[2]++; break; }
        // a details' body box (Chrome's slot, `display: block`): resolved with this atom, the box made while an entry
        // styles it (DOM/NNDetails, dom/NNDetails.kt)
        if (k === 'details-content') { cur().states.push(k); spec[2]++; break; }
        // the parts of drawn controls (a range's track and thumb, a progress or meter bar and value): resolved by the
        // control with these atoms (Forms/NNDrawnControls)
        const part = k === '-moz-progress-bar' ? 'control-thumb' : CONTROL_PARTS[String(k).replace(/^-(webkit|moz)-/, '')]; // Firefox's value
        if (part) { cur().states.push(part); spec[2]++; break; }
        // `::-webkit-scrollbar-*` (lightningcss's kind `webkit-scrollbar`): custom scrollbar parts, which native scroll
        // indicators do not have (a `::-webkit-scrollbar` rule of its own hides them: flatten.ts webkitScrollbar)
        return { skip: `pseudo-element ::${k}`, quiet: vendor(k) || QUIET_PSEUDO_ELEMENTS.has(k) || k === 'webkit-scrollbar' };
      }
      case 'pseudo-class': {
        const r = pseudoClass(c, cur(), compounds, combs, spec, relative);
        if (r) return r;
        break;
      }
      default: return { skip: `selector component ${c.type}` };
    }
  }
  return { compounds, combs, spec };
}

/** Applies one pseudo-class to the current compound (may splice the relation of an :is()/:where() argument in). */
function pseudoClass(c: Ast, cur: Compound, compounds: Compound[], combs: string[], spec: Spec, relative = false): Skip | null {
  // `:scope` outside `@scope` has no scoping root: it is the document's root element (Selectors 4 §14.4)
  // `:host` matches a shadow tree's host only: never in a page without shadow trees (Tailwind 4's preflight `html, :host
  // { font-family: … }` must not outrank an app's `html { @apply font-mono }` with :host's (0,1,0); shadcn-compare)
  if (c.kind === 'host') return { skip: ':host outside a shadow tree', quiet: true };
  if (c.kind === 'root' || c.kind === 'scope') { cur.root = true; spec[1]++; return null; }
  // the top layer's states: attributes no markup can have, which the runtime sets while a popover shows or a dialog is
  // modal (DOM/NNTopLayer: `attributeOverrides`), so relations (`group-open:`) restyle as for any attribute
  const top = TOP_LAYER_PSEUDOS[c.kind === 'custom' ? c.name : c.kind];
  if (top) { cur.attrs.push([top]); spec[1]++; return null; }
  const state = stateAtom(c);
  if (state === 'vendor') return { skip: `pseudo-class :-${c.vendorPrefix[0]}-${c.kind}`, quiet: true };
  if (state) { cur.states.push(state); spec[1]++; return null; }
  const s = structural(c);
  if (s) { cur.pseudo.push(s); spec[1]++; return null; }
  if ((c.kind === 'nth-child' || c.kind === 'nth-last-child') && c.of) {
    // `:nth-child(An+B of S)`: a pseudo-class plus the most specific alternative of S
    const r = alternatives(c.of);
    if ('skip' in r) return { skip: `:${c.kind}(of ${r.skip})` };
    cur.nthOf.push([`${c.kind === 'nth-child' ? 'nth' : 'nth-last'}:${c.a}:${c.b}`, r.alts]);
    spec[1]++; add(spec, r.spec);
    return null;
  }
  if (c.kind === 'not') {
    if (c.selectors.length > 1) {
      // All negations must hold, but only the most specific alternative counts.
      let highest: Spec = [0, 0, 0];
      for (const sel of c.selectors) {
        const own: Spec = [0, 0, 0];
        const err = pseudoClass({ ...c, selectors: [sel] }, cur, compounds, combs, own, relative);
        if (err) return err;
        highest = maxSpec(highest, own);
      }
      add(spec, highest);
      return null;
    }
    let arg: Ast[] = c.selectors.length === 1 ? c.selectors[0] : [];
    // `:not(:is(X))` (Tailwind's `not-open:`, expanded) = `:not(X)`; `:not(:where(X))` too, without X's specificity (a
    // :not() has its argument's, and :where()'s is zero: Tailwind Typography's `:not(:where([class~=not-prose], …))`)
    let where = false;
    while (arg.length === 1 && arg[0].type === 'pseudo-class' && (arg[0].kind === 'is' || arg[0].kind === 'where')
      && arg[0].selectors.length === 1 && !platformAtom(arg[0].selectors)) { where ||= arg[0].kind === 'where'; arg = arg[0].selectors[0]; }
    const sp: Spec = where ? [0, 0, 0] : spec;
    const inner = arg.length === 1 ? arg[0] : { type: 'complex' };
    // `:not(:has(…))` (Tailwind's `not-has-*`: shadcn's Alert without an action): a negated :has(), its combinator
    // prefixed with "!" (`h: ["! ", {…}]`)
    if (inner.type === 'pseudo-class' && inner.kind === 'has') {
      const own = emptyCompound();
      const r = pseudoClass(inner, own, compounds, combs, sp);
      if (r) return { skip: `:not(${r.skip})` };
      cur.has.push(...own.has.map(([comb, x]): [string, Compound] => ['!' + comb, x]));
      return null;
    }
    // `:not(:hover)`, `:not(:disabled)`: a negated element state, its name prefixed with "!" (a condition atom on the
    // subject, a state of a related compound)
    const notState = inner.type === 'pseudo-class' ? stateAtom(inner) : null;
    if (notState === 'vendor') return { skip: `pseudo-class :-${inner.vendorPrefix[0]}-${inner.kind}`, quiet: true };
    if (notState) { cur.states.push(negate(notState)); sp[1]++; return null; }
    // `not-ios:` / `not-android:` / `not-native:` (`:not(:where(<platform>))`): an app is either platform, so natively
    // not-ios is the `android` atom and not-android the `ios` atom; not-native never applies (it is the web's)
    const negated = inner.type === 'pseudo-class' && (inner.kind === 'where' || inner.kind === 'is') ? platformAtom(inner.selectors) : null;
    if (negated === 'native') return { skip: 'not-native: (web only)', quiet: true, known: true };
    if (negated === 'ios' || negated === 'android') { cur.states.push(negated === 'ios' ? 'android' : 'ios'); return null; }
    if (negated?.startsWith('device-')) { cur.states.push('no-' + negated); return null; }
    if (negated === 'glass') { cur.states.push('no-glass'); return null; } // `not-glass:`
    // `:not([data-x="false"])` (shadcn's Base UI variants: `[data-checked]:not([data-checked="false"])`): a negated
    // attribute, its name prefixed with "!"
    if (inner.type === 'pseudo-class' && (inner.kind === 'nth-child' || inner.kind === 'nth-last-child') && inner.of) {
      const own = emptyCompound();
      const r = pseudoClass(inner, own, compounds, combs, sp);
      if (r) return { skip: `:not(${r.skip})` };
      cur.nthOf.push(...own.nthOf.map(([p, alts]): [string, Complex[]] => ['!' + p, alts]));
      return null;
    }
    if (inner.type === 'attribute' || inner.type === 'id') {
      const a = inner.type === 'id' ? ['id', '=', String(inner.name)] : attribute(inner);
      if (!a) return { skip: ':not() attribute operator' };
      cur.attrs.push([`!${a[0]}`, ...a.slice(1)] as AttrSel); sp[inner.type === 'id' ? 0 : 1]++;
      return null;
    }
    const p = inner.type === 'pseudo-class' ? structural(inner) : null;
    if (p) { cur.pseudo.push('!' + p); sp[1]++; return null; }
    // any other argument (`:not(.x)`, `:not(div)`, `:not(.a .b)`): compounds none of which may match, with the
    // specificity of the argument
    const r = alternatives(c.selectors);
    if ('skip' in r) return { skip: `:not(${r.skip})` };
    cur.not.push(...r.alts);
    add(sp, r.spec);
    return null;
  }
  if (c.kind === 'has') {
    if (c.selectors.length !== 1) return { skip: ':has() with a selector list' };
    let parts: Ast[] = c.selectors[0];
    // lightningcss writes a relative selector's anchor out: `:has(>svg)` (Tailwind's `has-[>svg]:`) is `:has(:scope > svg)`
    if (parts[0]?.type === 'pseudo-class' && parts[0].kind === 'scope' && parts[1]?.type === 'combinator') parts = parts.slice(1);
    let comb = ' ';
    if (parts[0]?.type === 'combinator') { comb = COMBINATORS[parts[0].value] ?? '?'; parts = parts.slice(1); }
    // Only the compiler may create a chain of h tests. CSS forbids a :has() inside :has().
    const nested = (p: Ast): boolean => p.kind === 'has' || (p.selectors ?? p.of ?? []).some((xs: Ast[]) => xs.some(nested));
    if (comb === '?' || parts.some(nested)) return { skip: ':has() with an unsupported combinator or nested :has()' };
    const inner = parseComplex(parts, true);
    if ('skip' in inner) return { skip: `:has(${inner.skip})` };
    // Follow the relative selector out from its anchor. Both hosts already match and
    // invalidate h recursively. In :has(> A + B), B must be the next sibling of that same A.
    for (const [i, step] of inner.combs.entries()) inner.compounds[i].has.push([step, inner.compounds[i + 1]]);
    cur.has.push([comb, inner.compounds[0]]);
    add(spec, inner.spec);
    return null;
  }
  if (c.kind === 'where' || c.kind === 'is') {
    const platform = platformAtom(c.selectors);
    if (platform) { cur.states.push(platform); return null; } // a global atom, no specificity (`:where`)
    if (c.selectors.length !== 1) return { skip: `:${c.kind}() with a selector list` };
    const inner = parseComplex(c.selectors[0]);
    if ('skip' in inner) return { skip: `:${c.kind}(${inner.skip})`, quiet: inner.quiet };
    if (c.kind === 'is') add(spec, inner.spec); // :where() adds no specificity
    const subject = inner.compounds[inner.compounds.length - 1];
    const err = mergeInto(cur, subject);
    if (err) return { skip: err };
    if (inner.compounds.length > 1) {
      const k = inner.compounds.length - 1;
      if (relative || compounds.length > 1 || cur.rels.length) {
        // In :has(> :is(A B)), only B must be a child of the anchor. A can be outside it.
        // a relation of its own next to the compound's (`[data-slot=x] .y:is(.dark *)`, `.y:is(.group *):is(.dark *)`):
        // both must hold, each with its own element
        cur.rels.push([inner.combs[k - 1], { compounds: inner.compounds.slice(0, k), combs: inner.combs.slice(0, k - 1), spec: [0, 0, 0] }]);
        return null;
      }
      // `.x:is(A B)`: the subject becomes `A B.x`, i.e. A's relation is spliced in before the current compound
      compounds.splice(0, 0, ...inner.compounds.slice(0, -1));
      combs.splice(0, 0, ...inner.combs);
    }
    return null;
  }
  const pk = c.kind === 'custom' ? c.name : c.kind;
  return { skip: `pseudo-class :${pk}`, quiet: vendor(pk) };
}

/** The attributes the native shell sets on the root element, which browsers never have (platformAtom). */
const ROOT_ATTRS = new Set(['data-nn-platform', 'data-nn-glass', 'data-nn-device']);

/** The platform variants of `@next-native/core/tailwind.css` (SPEC §10.0 item 3): `&:where([data-nn-platform=ios],
 *  [data-nn-platform=ios] *)` (`ios:`, `android:`) and `&:where([data-nn-platform], [data-nn-platform] *)` (`native:`)
 *  test an attribute the native shell sets on the root element, which browsers never have; `glass:`'s
 *  `&:where([data-nn-glass], [data-nn-glass] *)` one the shell sets where native-glass renders as Liquid Glass (iOS
 *  26+). Device variants use the same shape with data-nn-device and a kind. These are global atoms (NNCondition), not
 *  relations: they combine with every other variant. */
function platformAtom(selectors: Ast[][]): string | null {
  let atom: string | null = null;
  for (const parts of selectors) {
    const [attr, comb, any] = parts;
    if (attr?.type !== 'attribute' || !ROOT_ATTRS.has(attr.name)) return null;
    if (parts.length === 3 ? comb.type !== 'combinator' || comb.value !== 'descendant' || any.type !== 'universal' : parts.length !== 1) return null;
    const value = attr.name === 'data-nn-glass' ? (attr.operation ? null : 'glass')
      : attr.name === 'data-nn-device' ? (attr.operation?.operator === 'equal' && ['phone', 'tablet', 'foldable', 'desktop'].includes(attr.operation.value)
        ? 'device-' + attr.operation.value : null)
      : attr.operation ? (attr.operation.operator === 'equal' ? String(attr.operation.value) : null) : 'native';
    if (value == null || (atom != null && atom !== value)) return null;
    atom = value;
  }
  return atom;
}

/** `opts.root`: a `:root` compound that is not the entry's target says so (`:root > .x`'s relation). */
function toMatch(c: Compound, opts: { keepStates: boolean; root?: boolean }): MatchCompound {
  const m: MatchCompound = {};
  if (c.classes.length) m.c = c.classes;
  if (c.tag) m.t = c.tag;
  if (opts.keepStates && c.states.length) m.s = c.states;
  if (c.attrs.length) m.a = c.attrs;
  const pseudo = opts.root !== false && c.root ? ['root', ...c.pseudo] : c.pseudo;
  if (pseudo.length) m.p = pseudo;
  const has = c.has.map(([comb, x]): [string, MatchCompound] => [comb, toMatch(x, { keepStates: true })]);
  if (has.length) m.h = has.length === 1 ? has[0] : has;
  if (c.not.length) m.n = c.not.map(chainMatch);
  if (c.nthOf.length) m.o = c.nthOf.map(([p, alts]): [string, MatchCompound[]] => [p, alts.map(chainMatch)]);
  for (const [comb, x] of c.rels) addRel(m, [comb, chainMatch(x)]);
  return m;
}

/** A complex selector as the match of its last compound, the compounds before it as its relation chain. */
function chainMatch(cx: Complex): MatchCompound {
  return withChain(toMatch(cx.compounds[cx.compounds.length - 1], { keepStates: true }), cx, cx.compounds.length - 1);
}

/** `m` (the match of compound `i`) with the relation chain of the compounds before it. */
function withChain(m: MatchCompound, cx: Complex, i: number): MatchCompound {
  if (i > 0) addRel(m, [cx.combs[i - 1], withChain(toMatch(cx.compounds[i - 1], { keepStates: true }), cx, i - 1)], true);
  return m;
}

/** Every compound a match tests (its relation chain, :has(), :not() and `of S` compounds included). */
export function* matchCompounds(m: MatchCompound | undefined): Generator<MatchCompound> {
  if (!m) return;
  yield m;
  for (const [, x] of relList(m)) yield* matchCompounds(x);
  for (const [, x] of hasList(m)) yield* matchCompounds(x);
  for (const x of m.n ?? []) yield* matchCompounds(x);
  for (const [, xs] of m.o ?? []) for (const x of xs) yield* matchCompounds(x);
}

const isEmpty = (m: object) => Object.keys(m).length === 0;

/** CSS Nesting 1 §3: a nested rule's selector with `&` standing for the parent rule's selector `parent` (one complex
 *  selector of its list; lightningcss writes the implicit `& ` of a relative selector out). A parent that is one compound
 *  is spliced in (`&.active` = `.btn.active`, `p &[x]` = `p .Code[x]`); a complex parent is `:is(parent)`, which keeps
 *  its relations their own element (`.d &` under `.a .b` = `.d :is(.a .b)`: .a may be above or below .d). `&` inside
 *  `:is()`/`:not()`/`:has()` arguments too. */
export function resolveNesting(components: Ast[], parent: Ast[]): Ast[] {
  const simple = !parent.some((c) => c.type === 'combinator' || c.type === 'pseudo-element');
  const sub = (cs: Ast[]): Ast[] => cs.flatMap((c) => {
    if (c.type === 'nesting') return simple ? parent : [{ type: 'pseudo-class', kind: 'is', selectors: [parent] }];
    if (Array.isArray(c.selectors)) return [{ ...c, selectors: c.selectors.map(sub) }];
    if (Array.isArray(c.of)) return [{ ...c, of: c.of.map(sub) }];
    return [c];
  });
  return sub(components);
}

/** Expansion splits a single selector at :is() and :has() lists. Every branch
 *  gets the most specific branch's weight, including when that branch doesn't
 *  match. :where() already contributes zero in each branch. */
export function analyzeAlternatives(alts: Ast[][]): (SelInfo | Skip)[] {
  const results = alts.map(analyzeSelector);
  if (results.length > 1) {
    let highest: Spec = [0, 0, 0];
    for (const r of results) if ('spec' in r) highest = maxSpec(highest, r.spec);
    for (const r of results) if ('spec' in r) r.spec = highest;
  }
  return results;
}

export function analyzeSelector(components: Ast[]): SelInfo | Skip {
  const cx = parseComplex(components);
  if ('skip' in cx) return cx;
  const n = cx.compounds.length;
  const subject = cx.compounds[n - 1];
  const rel = n >= 2 ? { comb: cx.combs[n - 2], c: cx.compounds[n - 2] } : null;
  // <html> has no ancestors or siblings: `.dark :root` (the class-based `dark:` variant's second alternative on :root)
  // never matches, also in a browser
  if (subject.root && rel) return { skip: 'relation with :root', quiet: true };
  // the subject's parent, when the chain names it: `.x > *`, and `.x > A ~ B` (siblings share their parent: Tailwind 3's
  // space-*/divide-*, `.space-y-4 > :not([hidden]) ~ :not([hidden])`)
  let pi = n - 1;
  while (pi > 0 && (cx.combs[pi - 1] === '~' || cx.combs[pi - 1] === '+')) pi--;
  const parentAt = pi > 0 && cx.combs[pi - 1] === '>' ? pi - 1 : -1;

  const match: Match = toMatch(subject, { keepStates: false, root: false });
  let target: Target;
  if (subject.root) {
    // `:root.dark`, `:root[data-theme=dark]`: conditions on <html> (a theme shim sets them, NNDocument.setRootTheme)
    if (subject.tag && subject.tag !== 'html') return { skip: ':root compound' };
    target = { kind: 'root' };
    delete match.t;
  } else if (subject.classes.length) {
    target = { kind: 'class', name: subject.classes[0] };
    if (subject.classes.length > 1) match.c = subject.classes.slice(1); else delete match.c;
    delete match.t;
    if (subject.tag) match.t = subject.tag;
  } else if (parentAt >= 0 && cx.compounds[parentAt].classes.length && !subject.tag && !(parentAt < n - 2 && subject.states.includes('marker'))) {
    // filed under the parent's first class (the runtime looks the entries up by the parent's classes): only the parent's
    // other conditions remain in the chain
    target = { kind: 'children', name: cx.compounds[parentAt].classes[0] };
  } else if (subject.tag) {
    target = { kind: 'tag', name: subject.tag };
    delete match.t;
  } else if (subject.states.includes('marker')) {
    // `::marker`, `.x ::marker` (Tailwind's marker: variant): only list items have markers, `li` in practice
    target = { kind: 'tag', name: 'li' };
  } else if (ancestorClass(cx)) {
    target = { kind: 'descendants', name: ancestorClass(cx)! };
  } else {
    // no class or type anywhere to file it under (`div *`, `article > :not(:link)`, `p + *`): an unfiled (`*`) entry, its
    // relation checked for every element (the plain-CSS shapes; Tailwind's variants all have a class in the chain)
    target = { kind: 'universal' };
  }
  if (rel) {
    // the relation's compound, with the rest of the chain (`A > B C`: B, related to A)
    const children = target.kind === 'children';
    const chain = (i: number): MatchCompound | null => {
      const m = toMatch(cx.compounds[i], { keepStates: true });
      if (children && i === parentAt) { if (m.c && m.c.length > 1) m.c = m.c.slice(1); else delete m.c; }
      const left = i > 0 ? chain(i - 1) : null;
      if (left) addRel(m, [cx.combs[i - 1], left], true);
      // the parent without other conditions: the bucket already says it
      return children && i === parentAt && isEmpty(m) ? null : m;
    };
    const r = chain(n - 2);
    if (r) addRel(match, [rel.comb, r], true);
  }
  islandQueries(match);
  return { target, states: subject.states, spec: cx.spec, ...(isEmpty(match) ? {} : { match }) };
}

/** Sets `q` on the compounds an element of a web island may be tested against (MatchCompound): a :has() argument (the
 *  island's content below or beside the native element) and a sibling relation's compound (the island's root before the
 *  native element: `.peer:checked ~ *`). Native matching cannot see the island's DOM; its page tests these with
 *  `Element.matches()` and reports which hold (src/runtime/webview/island.js `islandQueries`). */
function islandQueries(m: MatchCompound): void {
  for (const [, x] of hasList(m)) { const q = matchCss(x); if (q) x.q = q; islandQueries(x); }
  for (const [comb, x] of relList(m)) {
    if (comb === '~' || comb === '+') { const q = matchCss(x); if (q) x.q = q; }
    islandQueries(x);
  }
  for (const x of m.n ?? []) islandQueries(x);
}

const cssIdent = (s: string) => s.replace(/^-?\d|[^\w-]/g, (ch) => (/\d/.test(ch) ? `${ch.slice(0, -1)}\\3${ch.slice(-1)} ` : `\\${ch}`));
const PSEUDO_CSS: Record<string, string> = { first: ':first-child', last: ':last-child', only: ':only-child', 'only-type': ':only-of-type',
  empty: ':empty', root: ':root', link: ':any-link', 'dir:ltr': ':dir(ltr)', 'dir:rtl': ':dir(rtl)' };
const NTH_CSS: Record<string, string> = { nth: 'nth-child', 'nth-last': 'nth-last-child', 'nth-type': 'nth-of-type', 'nth-last-type': 'nth-last-of-type' };
const not = (neg: boolean, css: string) => (neg ? `:not(${css})` : css);
function pseudoCss(p: string, of = ''): string | null {
  if (PSEUDO_CSS[p]) return PSEUDO_CSS[p];
  if (p.startsWith('lang:')) return `:is(${p.slice(5).split(',').map((r) => `:lang(${/^[a-z][\w-]*$/i.test(r) ? r : JSON.stringify(r)})`).join(',')})`;
  const [kind, a, b] = p.split(':');
  return NTH_CSS[kind] && a !== undefined ? `:${NTH_CSS[kind]}(${a}n${+b < 0 ? '' : '+'}${b}${of})` : null;
}

/** Inside a relative selector, a further h continues the chain. Nested :has() is invalid CSS. */
function relativeCss(comb: string, m: MatchCompound): string | null {
  const css = matchCss(m.h ? { ...m, h: undefined } : m);
  if (!css) return null;
  const step = comb.trim();
  const subject = m.r ? `:is(${css})` : css;
  const here = step ? `${step} ${subject}` : subject;
  const next = hasList(m);
  if (!next.length) return here;
  if (next.length !== 1 || next[0][0].startsWith('!')) return null;
  const rest = relativeCss(...next[0]);
  return rest && `${here} ${rest}`;
}

/** A compound of a match (its relations before it) as CSS selector text; null when a part has no CSS form here. */
export function matchCss(m: MatchCompound): string | null {
  let out = (m.t ?? '') + (m.c ?? []).map((c) => '.' + cssIdent(c)).join('');
  for (const s of m.s ?? []) {
    if (!STATE_PSEUDOS.has(s.replace(/^!/, ''))) return null; // a pseudo-element's state (`before`, `marker`…)
    out += not(s.startsWith('!'), ':' + s.replace(/^!/, ''));
  }
  for (const [name, op, value, ci] of m.a ?? []) {
    const n = name.replace(/^!/, '');
    if (n.startsWith(':')) { // a top-layer pseudo-class as the attribute the runtime sets (TOP_LAYER_PSEUDOS)
      if (!['popover-open', 'modal', 'target'].includes(n.slice(1))) return null;
      out += not(name.startsWith('!'), n);
      continue;
    }
    out += not(name.startsWith('!'), `[${cssIdent(n)}${op ? `${op}${JSON.stringify(value)}${ci ? ' i' : ''}` : ''}]`);
  }
  for (const p of m.p ?? []) { const css = pseudoCss(p.replace(/^!/, '')); if (!css) return null; out += not(p.startsWith('!'), css); }
  for (const [comb, x] of hasList(m)) {
    const css = relativeCss(comb.replace(/^!/, ''), x);
    if (!css) return null;
    out += not(comb.startsWith('!'), `:has(${css})`);
  }
  for (const x of m.n ?? []) { const css = matchCss(x); if (!css) return null; out += `:not(${css})`; }
  for (const [p, alts] of m.o ?? []) {
    const of = alts.map(matchCss);
    if (of.some((x) => !x)) return null;
    const css = pseudoCss(p.replace(/^!/, ''), ` of ${of.join(', ')}`);
    if (!css) return null;
    out += not(p.startsWith('!'), css);
  }
  const rels = relList(m);
  if (rels.length > 1) return null;
  for (const [comb, x] of rels) { const css = matchCss(x); if (!css) return null; out = `${css}${comb === ' ' ? ' ' : ` ${comb} `}${out || '*'}`; }
  return out || '*';
}

/** The first class of the nearest compound that is an ancestor of the subject: one related to the next compound by a
 *  descendant or child combinator (the next is the subject, an ancestor, or a sibling of one of them, whose parent is
 *  the subject's ancestor too), in the chain or in a relation of the subject's own (`:is(.x *)` after another one). */
function ancestorClass(cx: Complex): string | null {
  for (let i = cx.compounds.length - 2; i >= 0; i--) {
    if ((cx.combs[i] === ' ' || cx.combs[i] === '>') && cx.compounds[i].classes.length) return cx.compounds[i].classes[0];
  }
  for (const [comb, x] of cx.compounds[cx.compounds.length - 1].rels) {
    if (comb !== ' ' && comb !== '>') continue;
    const last = x.compounds[x.compounds.length - 1];
    if (last.classes.length) return last.classes[0];
    const deeper = ancestorClass({ ...x, compounds: [...x.compounds, emptyCompound()], combs: [...x.combs, comb] });
    if (deeper) return deeper;
  }
  return null;
}

/** First class name in a selector (also inside :is/:where), to attribute skipped rules to a class. */
export function firstClass(compound: Ast[]): string | null {
  for (const c of compound) {
    if (c.type === 'class') return c.name;
    for (const sel of c.selectors ?? []) {
      const f = firstClass(sel);
      if (f) return f;
    }
  }
  return null;
}

/** Whether a selector tests :hover anywhere (subject or relation): the (hover:hover) media gate folds into it. */
export function usesHover(s: SelInfo): boolean {
  if (s.states.includes('hover')) return true;
  for (const m of matchCompounds(s.match)) if (m.s?.includes('hover')) return true;
  return false;
}
