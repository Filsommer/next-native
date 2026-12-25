// What the app's own source says about <html>'s font size beyond its CSS (styles/index.ts rootFontSize): a script that
// writes it (`document.documentElement.style.fontSize = …`, `setProperty("font-size", …)`: a text-size control) and the
// OS text-size opt-in (`<meta name="text-scale" content="scale">`, Next's `metadata.other`). Either makes rem resolve at
// run time, as does a script setting a custom property on <html> when its font size reads a var(); and the custom
// properties the source reads in var()s (`sourceVars`). The scan reads the app's source files once per style conversion
// (no node_modules, no build output).
import fs from 'node:fs';
import path from 'node:path';
import { isVendoredPackage } from './client-modules.ts';

export interface RootFontScan {
  /** a script sets <html>'s font size: the first file that does (relative to the project) */
  script: string | null;
  /** the text-scale opt-in: the first file that has it */
  textScale: string | null;
  /** a script sets a custom property on <html> (`setProperty('--base', …)`, a computed name): a root font size that
   *  reads a var() is then a runtime one (styles/index.ts rootFontSize) */
  vars: string | null;
  /** The custom properties the source reads in a `var()` (an SVG presentation attribute, an inline style, a library's
   *  option: Edge's sileo toasts take `fill: "var(--edge-toast-fill)"`): styles/index.ts keeps a rule's declaration of
   *  one that no CSS reads (ConvertOptions.sourceVars). */
  sourceVars: Set<string>;
}

const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
const SKIP = new Set(['node_modules', 'public', 'out', 'dist', 'build', 'coverage']);
/** the native projects beside the app (top level only: a route may be named so) */
const NATIVE = new Set(['ios', 'android']);
const MAX_FILES = 20_000, MAX_BYTES = 1 << 20;
/** In a file that names `documentElement` (also through an alias: `const root = document.documentElement`): a style's
 *  `fontSize = x`, `font = x`, `setProperty("font-size", …)`, a cssText with font-size. Another element's in such a file
 *  makes rem a runtime one too: correct, at the runtime's small cost. */
const SCRIPT = /\.\s*style\s*(?:\.\s*(?:fontSize|font)\s*=(?!=)|\.\s*setProperty\s*\(\s*["'`]font-size|\[\s*["'`]font-?[sS]ize["'`]\s*\]\s*=(?!=)|\.\s*cssText\s*\+?=[^;\n]*font-size)/;
/** In such a file: `setProperty("--x", …)` / with a computed name (a theme's loop), `style["--x"] =`, a cssText with one. */
const VARS = /\.\s*style\s*(?:\.\s*setProperty\s*\(\s*(?:["'`]--|[^"'`\s)])|\[\s*["'`]--[^\]]*\]\s*=(?!=)|\.\s*cssText\s*\+?=[^;\n]*--)/;
/** A custom property in a `var()` (`var(--x)`, `var( --x, …)`), wherever the source writes it. */
const SOURCE_VAR = /var\(\s*(--[\w-]+)/g;
/** `<meta name="text-scale" content="scale">` (either attribute order), `other: { "text-scale": "scale" }` */
const TEXT_SCALE = /<meta\b[^>]*\bname\s*=\s*\{?\s*["'`]text-scale["'`][^>]*\bcontent\s*=\s*\{?\s*["'`]scale["'`]|<meta\b[^>]*\bcontent\s*=\s*\{?\s*["'`]scale["'`][^>]*\bname\s*=\s*\{?\s*["'`]text-scale["'`]|["'`]text-scale["'`]\s*:\s*["'`]scale["'`]/;

/** The classes the root layout puts on <html> in an RSC payload (`["$","html",null,{"lang":"en","className":"…",…`):
 *  a class rule of one of them that sets font-size is <html>'s (`<html className="text-[15px] md:text-base">`). */
export function htmlClasses(payload: string): string[] {
  const out: string[] = [];
  for (let i = payload.indexOf('["$","html",'); i >= 0; i = payload.indexOf('["$","html",', i + 1)) {
    const props = payload.slice(i, i + 4096);
    const end = props.indexOf('"children":');
    const m = /"className":"((?:[^"\\]|\\.)*)"/.exec(end > 0 ? props.slice(0, end) : props);
    if (m) for (const c of JSON.parse(`"${m[1]}"`).split(/\s+/)) if (c && !out.includes(c)) out.push(c);
  }
  return out;
}

export function scanRootFont(projectDir: string): RootFontScan {
  const out: RootFontScan = { script: null, textScale: null, vars: null, sourceVars: new Set() };
  let files = 0;
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || SKIP.has(e.name) || (dir === projectDir && NATIVE.has(e.name))) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!isVendoredPackage(p)) walk(p); continue; }
      if (!e.isFile() || !SOURCE.test(e.name) || ++files > MAX_FILES) continue;
      let text: string;
      try {
        if (fs.statSync(p).size > MAX_BYTES) continue;
        text = fs.readFileSync(p, 'utf8');
      } catch { continue; }
      if (!out.script && text.includes('documentElement') && SCRIPT.test(text)) out.script = path.relative(projectDir, p);
      if (!out.vars && text.includes('documentElement') && VARS.test(text)) out.vars = path.relative(projectDir, p);
      if (!out.textScale && text.includes('text-scale') && TEXT_SCALE.test(text)) out.textScale = path.relative(projectDir, p);
      if (text.includes('var(')) for (const m of text.matchAll(SOURCE_VAR)) out.sourceVars.add(m[1]);
    }
  };
  walk(projectDir);
  return out;
}
