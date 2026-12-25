// The `native-*` utilities and the `ios:` / `android:` / `native:` / `glass:` variants are Tailwind v4 definitions in
// the package's tailwind.css (SPEC §10). Without `@import "@next-native/core/tailwind.css";` in the app's Tailwind
// stylesheet they are unknown classes: no rule, so an overlay silently keeps `--native-presentation: auto`
//. init adds the import, doctor reports it missing, dev warns once.
import fs from 'node:fs';
import path from 'node:path';
import { importName } from '../compiler/package-name.ts';
import { pkgDir } from './project.ts';

const posix = (from: string, to: string) => path.relative(from, to).split(path.sep).join('/') || '.';
/** `@import "tailwindcss"` (any options after it) or the split imports' `tailwindcss/utilities(.css)`. */
const TAILWIND_IMPORT = /^[ \t]*@import\s+(["'])tailwindcss(?:\/utilities(?:\.css)?)?\1[^\r\n]*/gm;
const UTILITIES_IMPORT = /^[ \t]*@import\s+(["'])(?:@next-native\/core|next-native)\/tailwind\.css\1/m;

/** Files under the app (no node_modules, dot folders, or nested packages: a vendored copy) whose name passes `accept`. */
function appFiles(appDir: string, accept: (name: string) => boolean): string[] {
  const out: string[] = [];
  const walk = (dir: string, top: boolean) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (!top && entries.some((e) => e.name === 'package.json')) return;
    for (const e of entries) {
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && !e.name.startsWith('.')) walk(path.join(dir, e.name), false);
      } else if (e.isFile() && accept(e.name)) out.push(path.join(dir, e.name));
    }
  };
  walk(path.resolve(appDir), true);
  return out;
}

/** The app's Tailwind v4 stylesheets and which of them lack the utilities' import. */
export function tailwindEntries(appDir: string): { entries: string[]; missing: string[] } {
  const entries = appFiles(appDir, (n) => n.endsWith('.css')).filter((f) => new RegExp(TAILWIND_IMPORT.source, 'm').test(fs.readFileSync(f, 'utf8')));
  return { entries, missing: entries.filter((f) => !UTILITIES_IMPORT.test(fs.readFileSync(f, 'utf8'))) };
}

/** The line init adds, with the name the app installs the package by. */
export const utilitiesImport = (appDir: string): string => `@import "${importName(appDir)}/tailwind.css";`;

/** Just past the `;` ending the at-rule that starts at `from` (strings and comments skipped), or -1: none before a
 *  block or the end of the file. An `@import` may continue on later lines (`@import "tailwindcss"\n  source("../src");`). */
function statementEnd(text: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === ';') return i + 1;
    if (c === '{' || c === '}') return -1;
    if (c === '"' || c === "'") {
      while (++i < text.length && text[i] !== c && text[i] !== '\n') if (text[i] === '\\') i++;
      if (text[i] !== c) return -1;
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2) + 1;
      if (i === 0) return -1;
    }
  }
  return -1;
}

/** init: the import after the (last) `@import "tailwindcss"` statement of each Tailwind v4 stylesheet lacking it; a
 *  statement not ended by `;` is left alone (doctor still reports it). Returns the files changed, relative to the app. */
export function addUtilitiesImport(appDir: string): string[] {
  const line = utilitiesImport(appDir);
  return tailwindEntries(appDir).missing.flatMap((file) => {
    const text = fs.readFileSync(file, 'utf8');
    const end = statementEnd(text, [...text.matchAll(TAILWIND_IMPORT)].at(-1)!.index);
    if (end < 0) return [];
    fs.writeFileSync(file, `${text.slice(0, end)}${text.includes('\r\n') ? '\r\n' : '\n'}${line}${text.slice(end)}`);
    return [posix(appDir, file)];
  });
}

let names: { utilities: string[]; variants: string[] } | null = null;
/** The utilities and custom variants tailwind.css defines (read from the file: one list). */
export function utilityNames(): { utilities: string[]; variants: string[] } {
  if (names) return names;
  const css = fs.readFileSync(path.join(pkgDir, 'tailwind.css'), 'utf8');
  return (names = {
    utilities: [...css.matchAll(/^@utility\s+([\w-]+)/gm)].map((m) => m[1]),
    variants: [...css.matchAll(/^@custom-variant\s+([\w-]+)/gm)].map((m) => m[1]),
  });
}

/** Where the app's sources use one of the utilities or variants (as Tailwind's scanner finds classes: anywhere in a
 *  source file's text), at most `limit` files. */
export function nativeClassUses(appDir: string, limit = 3): { file: string; token: string }[] {
  const { utilities, variants } = utilityNames();
  const token = new RegExp(`(?<![\\w-])(?:(?:${utilities.join('|')})(?![\\w-])|(?:not-)?(?:${variants.join('|')}):(?=[\\w[]))`);
  const out: { file: string; token: string }[] = [];
  for (const file of appFiles(appDir, (n) => /\.(?:[cm]?[jt]sx?|mdx?|html)$/.test(n))) {
    const text = fs.readFileSync(file, 'utf8');
    const m = text.length < 2_000_000 ? token.exec(text) : null;
    if (m && out.push({ file: posix(appDir, file), token: m[0] }) >= limit) break;
  }
  return out;
}

/** dev's once-per-session warning: sources use native-* classes, a Tailwind v4 stylesheet lacks the import. */
export function utilitiesWarning(appDir: string): string | null {
  const { missing } = tailwindEntries(appDir);
  if (!missing.length) return null;
  const uses = nativeClassUses(appDir, 1);
  if (!uses.length) return null;
  const css = missing.map((f) => posix(appDir, f)).join(', ');
  return `${uses[0].file} uses \`${uses[0].token}\` but ${css} does not import ${importName(appDir)}/tailwind.css: native-* classes and the ios: / android: / native: variants have no rule natively or on the web (an overlay stays the app's markup). `
    + `Add after @import "tailwindcss": ${utilitiesImport(appDir)}  (npx next-native init adds it)`;
}
