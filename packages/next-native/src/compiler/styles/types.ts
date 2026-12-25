// Style table v1: what the native runtime consumes.
import type { Match } from './selectors.ts';

/** [cascade order, condition key ("" | atoms joined by "+"), RN-style camelCase props, structural match, sheet]. Props may
 *  hold element-local vars ("--tw-ring-color": "<template text>") and composed values ({"$css": "<template text>"}).
 *  `sheet`: an entry of a route-scoped sheet (index into StyleTable.sheets; match null when it has none) applies only
 *  once a shown payload linked that sheet; global entries have no 5th field. */
export type Entry = [order: number, cond: string, props: Record<string, unknown>, match?: Match | null, sheet?: number];

/** [offset 0…1, props] (`animationTimingFunction` = the easing from this keyframe to the next); a keyframe selector
 *  with a timeline range name (`entry 20%`) has `["entry", 0.2]` as its offset (placed on a view timeline at run time). */
export type Keyframe = [offset: number | [range: string, fraction: number], props: Record<string, unknown>];

export interface FontFace {
  /** absent: `auto` (CSS Fonts 4 §4.5, also the initial value): a variable face's `wght` range, else normal (400) */
  weight?: [number, number];
  style: string;
  /** latin subset first (primary font), the rest form the CoreText cascade list */
  files: { url: string; range?: string }[];
  /** `size-adjust` (CSS Fonts 5 §4.9): the face's glyphs and metrics scaled by this factor */
  sizeAdjust?: number;
  /** `font-stretch` (CSS Fonts 4 §4.4): the face's width range in percent; absent: normal (100) */
  stretch?: [number, number];
  /** `font-variation-settings` descriptor (CSS Fonts 4 §4.7), as the property's text: over font-weight/-stretch's axes */
  variations?: string;
  /** the metrics override descriptors (CSS Fonts 4 §4.10) as fractions of the font size; absent: `normal` */
  ascentOverride?: number;
  descentOverride?: number;
  lineGapOverride?: number;
  /** `font-feature-settings` descriptor (CSS Fonts 4 §4.8), as the property's text: under the element's features */
  features?: string;
}

export interface FontFamily {
  faces: FontFace[];
  /** next/font metric fallback (`src: local(Arial)` + size-adjust): only meaningful on the web */
  fallbackFor?: string[];
  overrides?: Record<string, string>;
}

export interface StyleTable {
  v: 1;
  /** The root font size rem lengths were folded to (px); with `remRuntime`, the runtimes' start value. */
  rem: number;
  /** rem lengths stay `Nrem` values the runtimes resolve against the root element's computed font size (its font size
   *  can change at run time: index.ts rootFontSize); left out when the table folded every rem. */
  remRuntime?: true;
  /** The app opts into the OS text size (`<meta name="text-scale" content="scale">`): Android's initial `medium` font
   *  size is round(16 × fontScale), as Chrome's; left out otherwise. */
  textScale?: true;
  /** The user agent's normal entries lead the cascade order (orders 0 … ua - 1): SVG presentation attributes, the
   *  lowest author declarations, go after them (SVG 2 §6.6). */
  ua?: number;
  /** The author's `!important` entries close the cascade order (orders important …, the user agent's important ones
   *  after them): they win over the style attribute's normal declarations and over running animations (CSS Cascade 5
   *  §6.1). Left out when there are none. */
  important?: number;
  /** Some value holds a runtime `light-dark(<light>, <dark>)` template (color.ts): the runtimes resolve light-dark in
   *  finished templates only then (most apps ship lightningcss's var() polyfill instead). */
  lightDark?: boolean;
  inherited: string[];
  /** `text`: the CSS text of the vars whose value is typed (a color, a px length), per scheme (`dark`: of the vars
   *  `dark` lists); left out when there are none. */
  vars: { light: Record<string, unknown>; dark: Record<string, unknown>; text?: { light: Record<string, string>; dark: Record<string, string> } };
  /** @property initial values of the element-local vars that composed values read (template text) */
  initial: Record<string, string>;
  /** The element-local custom properties (`@property … inherits: false`) among the vars entries set: they do not
   *  inherit at runtime; every other custom property an entry sets does, as in CSS. */
  local?: string[];
  fonts: Record<string, FontFamily>;
  tags: Record<string, Entry[]>;
  classes: Record<string, Entry[]>;
  /** entries for the children of an element with this class (`.x > *`: space-y, divide, `*:` variants) */
  children: Record<string, Entry[]>;
  /** entries for the descendants of an element with this class whose subject has no class or type (`.x *`, Tailwind 4's
   *  `**:` variants, `.x [data-slot=y]`); their match keeps the whole relation chain. Absent when empty. */
  descendants?: Record<string, Entry[]>;
  keyframes: Record<string, Keyframe[]>;
  /** class -> reasons it renders differently than on the web (dev overlay); empty in release bundles */
  unsupported: Record<string, string[]>;
  /** Dark mode themed on <html> (`.dark`, `:root.dark`, `html[data-theme=dark]`, Mantine's
   *  `:root[data-mantine-color-scheme='dark']` blocks of vars): [attribute, value], "class" for a class. The `dark`
   *  scheme's vars include the block, and the runtime's dark scheme is "<html> has it" (set by a theme shim:
   *  NNDocument.setRootTheme), not the system appearance; a real prefers-color-scheme condition in such a sheet is
   *  written `os-dark` / `os-light` (the system's appearance: NNStyleEnv.osDark). */
  darkRoot?: [attribute: string, value: string];
  /** With darkRoot: the vars' dark scheme is <html>'s theme or the system's appearance (a `prefers-color-scheme: dark`
   *  block on :root with the theme block's very tokens: Tailwind's `@custom-variant dark` over both media and class);
   *  every other prefers-color-scheme condition is still `os-dark` / `os-light`, the selectors read <html>. */
  darkSystem?: true;
  /** With darkSystem: a light theme on <html> (`:root.light`, `[data-theme=light]`, of any attribute) later in cascade
   *  order than the media block: while <html> has it the scheme is light whatever the system says. */
  lightRoot?: [string, string];
  /** Route-scoped sheets (a layout's or page's below the root layouts, from the client reference manifests), by their
   *  path below /_next/: entries with a 5th field index this list. A runtime applies them once a payload it showed
   *  linked the sheet (`<link rel=stylesheet>`), until a full load (React keeps the stylesheets it inserted).
   *  `rootSheets`: the indices of sheets only some root layouts load: a payload of the whole tree whose root sheets
   *  differ (another root layout) starts the set again. Absent without route-scoped sheets. */
  sheets?: string[];
  rootSheets?: number[];
  /** `next/dynamic` imports' sheets (CssInput.chunks): [sheet's path below /_next/, chunk, chunk…]: the sheet also applies
   *  once a shown payload's `<script src>` elements name every one of the chunks (the page that loads the import is
   *  shown: a browser links the sheet when the import loads). Absent without such sheets. */
  sheetChunks?: string[][];
  /** With `sheets`: the first cascade order of each run of rules that only source order separates (origin, layer,
   *  importance, specificity alike). Within a run a runtime orders the entries by their sheet's insertion (global
   *  sheets first, then the route-scoped ones in the order the shown payloads linked them), as a browser does. */
  groups?: number[];
  /** First declaration per sheet in source order. Triples of sheet (-1 global), layer and parent (-1 root)
   *  with indices into cascade.layers. The document determines layer order as it links sheets. */
  layerDeclarations?: number[];
  /** Where run-time stylesheets' rules go (runtime/web/sheets.js): the cascade layers in their order, and per run of
   *  rules only source order separates (cascadeGroups) its first order, rank (flatten.ts: origin, layer, importance) and
   *  specificity, flat ([first, rank, a, b, c]…); `end`: the number of orders; `rootVars` / `rootAt`: the folded :root
   *  vars and the order of each one's last unconditional declaration (a run-time :root rule before it loses the var). */
  cascade?: { layers: string[]; runs: number[]; end: number; rootVars?: string[]; rootAt?: number[] };
  /** What entries and root vars become once a script sets a global custom property (`style.setProperty("--primary", …)`
   *  on <html> or an element, an inline `--x`): `names` the vars that switch anything; `data` a JSON string (parsed
   *  only when something switches: launch decodes a string) of `{ entries, root? }`: `entries` by cascade order, the
   *  props that then replace the entry's (templates keeping the global var()s); `root` the root vars defined with
   *  another (`--ring: var(--primary)`) as templates, computed on <html> from then on (`dark`: where it differs).
   *  The runtimes switch only what reads a var something set (NNStyleTable.scriptVar). Absent when nothing reads one. */
  scriptVars?: { names: string[]; data: string };
  /** Registered custom properties (`@property`) whose syntax is `<color>` or `<length>` alone: getPropertyValue answers
   *  their computed value as Chrome serializes it (`rgb(231, 110, 80)`, `rgba(0, 0, 0, 0)`, `16px`), not their text
   *  (NNStyleTable.customVar). Absent when there are none. */
  syntax?: Record<string, 'color' | 'length'>;
  /** @counter-style rules by name (CSS Counter Styles 3; Style/NNCounterStyle). */
  counterStyles?: Record<string, import('./context.ts').CounterStyleRule>;
  /** @position-try rules by name (CSS Anchor Positioning 1 §5.2): the native props of their declarations (insets,
   *  margins, sizes, self-alignment, position-anchor, position-area), which a fallback option applies over the
   *  element's (iOS DOM/NNAnchors, Android dom/NNAnchors). Absent when there are none. */
  positionTry?: Record<string, Record<string, unknown>>;
}

export interface CssInput {
  /** public URL of the sheet (e.g. "/_next/static/chunks/x.css"); relative url()s resolve against it */
  href: string;
  css: string;
  /** a route-scoped sheet (bundle.ts: sheetScopes): `route` (a layout's or page's below the root layouts) or `root`
   *  (one of some root layouts) */
  scope?: 'route' | 'root';
  /** a `next/dynamic` import's sheet (next-output.ts loadableSheets): it also applies once a shown payload has every
   *  chunk of one of these lists (the own entry JS of a page that loads the import) */
  chunks?: string[][];
}
