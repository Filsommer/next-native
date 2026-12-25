import { rewriteAnchoredQueries } from './anchor.ts';
import { transform } from 'lightningcss';
import { clampFlexMath } from './values.ts';

// Lightning CSS inserts :scope before a leading combinator in :has(), making
// it indistinguishable from an authored :scope. In document styles the latter
// means :root. Spell it with an escape to preserve the inspector's columns.
// Only rewrite rule preludes. Ignore strings, comments and escaped colons.
function preserveScope(css: string): string {
  if (!/:scope\b/i.test(css) || !/:has\(/i.test(css)) return css;
  const tokens = /\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\\[\s\S]|:scope(?![-\w\\\u0080-\uFFFF(])|[{};]/gi;
  let out = '', start = 0;
  const pending: number[] = [];
  for (const { 0: token, index } of css.matchAll(tokens)) {
    if (token[0] === ':') pending.push(index);
    if (token === '{') {
      for (const pos of pending) {
        out += css.slice(start, pos) + ':r\\oot';
        start = pos + 6;
      }
    }
    if (token === '{' || token === '}' || token === ';') pending.length = 0;
  }
  return out + css.slice(start);
}

/** lightningcss's typed JSON AST. Its TS types are exhaustive unions; the converter walks it structurally. */
export type Ast = any;
/** lightningcss TokenOrValue[] (custom property values, unparsed declarations) */
export type Tokens = Ast[];
export type Scheme = 'light' | 'dark';
export const SCHEMES: readonly Scheme[] = ['light', 'dark'];

/** A rule setting a custom property: its cascade order, the value's tokens as JSON, the other properties it sets, and
 *  the pseudo-element it styles ("" for the element itself). */
/** `os`: under the system's appearance only (`os-dark` / `os-light`), whatever the theme scheme (buildVarEnv). */
/** `os`: set under the system's appearance (`os-dark` / `os-light`): in either theme scheme (true), or in the one its
 *  `light` / `dark` atom names (<html>'s entry of a media root block that a later dark theme block beats). */
export interface VarSetter { order: number; value: string; props: Set<string>; pseudo: string; os?: true | Scheme }

export interface FontFaceRule {
  family: string;
  weight?: [number, number];
  style?: string;
  files: { url: string; range?: string }[];
  local?: string[];
  /** `font-stretch` (CSS Fonts 4 §4.4): the face's width range in percent */
  stretch?: [number, number];
  overrides?: Record<string, string>;
}

/** Mutable state shared by every stage of one conversion (warnings, @property registry, fonts, rem base). */
export class Conversion {
  readonly warnings: string[] = [];
  readonly unsupported: Record<string, string[]> = {};
  readonly ignoredCounts: Record<string, number> = {};
  /** @property registrations: element-local (inherits:false) vars resolve per rule against their initial value */
  readonly registered = new Map<string, { inherits: boolean; initial: Tokens | null }>();
  /** The registered properties whose syntax is `<color>` or `<length>` alone (StyleTable.syntax). */
  readonly syntax: Record<string, 'color' | 'length'> = {};
  /** Custom properties some rule other than :root/html declares (set per element, unlike the global env). */
  readonly declaredVars = new Set<string>();
  /** Who sets each of those (index.ts `varSetters`): a declaration reading one that another rule on the same element
   *  sets to another value is finished by the runtime (`contestedVars`). */
  readonly setters = new Map<string, VarSetter[]>();
  readonly fontFaces: FontFaceRule[] = [];
  /** @font-feature-values by family (lowercased): per feature type (`styleset`, `stylistic`…), name → values. */
  readonly featureValues: Record<string, Record<string, Record<string, number[]>>> = {};
  /** @counter-style rules by name (StyleTable.counterStyles; a later rule of a name replaces an earlier one). */
  readonly counterStyles: Record<string, CounterStyleRule> = {};
  /** @position-try rules by name, in sheet order (CSS Anchor Positioning 1 §5.2; StyleTable.positionTry; a later rule
   *  of a name replaces an earlier one). */
  readonly positionTry: { name: string; decls: Ast[]; where: string }[] = [];
  /** The root font size rem folds to when nothing can change it (`remRuntime` false); else the runtimes' start value. */
  rootFontPx = 16;
  /** <html>'s font size can differ at run time (viewport or container units, a media/container query, a class or
   *  attribute of <html>, a var(), a script, the Android text-scale opt-in: index.ts rootFontSize): rem lengths are
   *  kept as `Nrem` (as `em`) and the runtimes resolve them against the root element's computed font size. */
  remRuntime = false;
  /** The value being converted is <html>'s own font-size: its rem is the initial font size (the root has no parent). */
  rootFontSize = false;
  /** Some rule sets `transition-behavior` (the property, or `allow-discrete` in the shorthand): the `transition`
   *  shorthand then writes the `normal` it resets it to (CSS Transitions 2 §2.5); tables of other apps stay as they were. */
  behaviors = false;
  /** Some rule sets `animation-timeline`: the `animation` shorthand then writes the `auto` it resets it to. */
  timelines = false;
  /** The sheet themes dark mode on <html> (`.dark { --vars }`, `:root[data-theme=dark] { --vars }`): the dark scheme is
   *  <html> having that class or attribute value, not the system's appearance (StyleTable.darkRoot); a real
   *  prefers-color-scheme condition is then `os-dark` / `os-light` (buildVarEnv). */
  darkRoot: [string, string] | null = null;
  /** With darkRoot: a media block on :root has the theme block's tokens, so the dark scheme is the theme or the system's
   *  appearance (StyleTable.darkSystem). */
  darkSystem = false;
  /** The light theme on <html> that beats that media block (StyleTable.lightRoot). */
  lightRoot: [string, string] | null = null;
  /** The theme blocks on <html> taken into a scheme's root vars (`.dark { --vars }`, `[data-theme=dark] { --vars }`):
   *  like `:root` var blocks they have no entries, so every consumer reads them through the table's vars for the scheme
   *  <html> carries. As class entries their vars reached elements ahead of those, as CSS text resolved in light mode. */
  readonly themeBlocks = new Set<object>();
  /** Root var blocks that are <html>'s entries rather than global vars: under a class or attribute of <html> other than
   *  a theme's (`:root[data-theme-preset=x]`, `.dark:root[data-theme-preset=x]`) or a condition other than the color
   *  scheme (`@media (width >= 40rem) { :root {…} }`). Their vars reach elements as <html>'s, by inheritance. */
  readonly rootEntries = new Set<object>();
  /** Class vars taken into the global env (the next/font heuristic: one class defines the var, :root does not). */
  readonly promoted = new Set<string>();
  /** Global custom properties whose value on an element only the runtime knows (index.ts `runtimeRootVars`): a root var
   *  another rule sets to another value (a theme preset on <html>, next/font's variable class on <body>, shadcn's
   *  `.theme-blue .theme-container`), and a root var reading a var a class defines (resolved on <html> at run time).
   *  Declarations reading them are runtime templates. */
  readonly runtimeVars = new Set<string>();
  /** Every global var with :root's value, runtime vars included: what a declaration the runtime cannot finish falls back to. */
  rootEnv: Record<Scheme, Map<string, Tokens>> | null = null;
  /** The runtime vars of the second kind: the table's vars hold them as text with the var() (resolved on <html>). */
  readonly rootTemplates = new Set<string>();
  /** The script-vars pass (index.ts emitScriptVars): these global vars stay var() references in templates, as if only the
   *  runtime knew them (a script may set them on <html> or an element: `style.setProperty("--primary", …)`). */
  keepGlobals: Set<string> | null = null;
  /** class whose declarations are being converted: warnings are also recorded per class for the dev overlay */
  curClass: string | null = null;
  /** the property being converted (lengths whose percentage the runtime resolves: values.ts) */
  curProp: string | null = null;
  private readonly seen = new Set<string>();

  /** > 0: warnings are dropped (a conversion tried for a fallback, which warns once itself) */
  mute = 0;

  warn(code: string, msg: string, at?: string): void {
    if (this.mute) return;
    if (this.curClass) {
      const reasons = (this.unsupported[this.curClass] ??= []);
      const m = msg.replace(/\s+@.*$/, '');
      if (!reasons.includes(m)) reasons.push(m);
    }
    const line = `[${code}] ${msg}${at ? ` @${at}` : ''}`;
    if (this.seen.has(line)) return;
    this.seen.add(line);
    this.warnings.push(line);
  }

  /** web-only constructs we drop on purpose: counted, never warned */
  ignored(what: string): void {
    this.ignoredCounts[what] = (this.ignoredCounts[what] ?? 0) + 1;
  }

  parse(code: string, filename: string): Ast {
    let ast: Ast;
    const res = transform({
      filename,
      code: Buffer.from(preserveScope(rewriteAnchoredQueries(clampFlexMath(code)))),
      errorRecovery: true,
      visitor: { StyleSheet(s: Ast) { ast = s; } },
    });
    for (const w of res.warnings ?? []) this.warn('parse', w.message, `${filename}:${w.loc?.line}:${w.loc?.column}`);
    return ast;
  }
}

/** One @counter-style rule as the runtimes read it (Style/NNCounterStyle): descriptors given, the others default. */
export interface CounterStyleRule {
  /** `cyclic`, `numeric`, `alphabetic`, `symbolic`, `additive`, `fixed [first]` or `extends <name>`. */
  system?: string;
  symbols?: string[];
  /** additive-symbols: [weight, symbol] by decreasing weight. */
  additive?: [number, string][];
  negative?: string[];
  prefix?: string;
  suffix?: string;
  /** [lower, upper] pairs, null for infinite; absent: auto. */
  range?: [number | null, number | null][];
  pad?: [number, string];
  fallback?: string;
}
