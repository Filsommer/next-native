// Context imports (both islands bundles): `import(\`./icons/__${lib}__\`)` is, in webpack and Turbopack, a bundler
// context: every file under ./icons whose request (with or without its extension) matches `./icons/__*__` becomes a
// chunk, and the call picks one at run time. Left alone, it is an import() of a computed relative URL: Hermes rejects
// the syntax (the Android build fails) and JavaScriptCore/WebKit fail it at run time. Here it becomes a lookup in a
// map of the matching files' static import()s, which the bundler splits like any other. Only template literals that
// start with "./" or "../" are rewritten (a bare or absolute computed import is not a context in Turbopack either).
// As in Turbopack, only module files are in the map: a source map or a .d.ts next to a module is not. Magic comments
// may sit between `import(` and the template (Stencil's lazy loader in @metamask/sdk); one that tells the bundler to
// leave the import alone (`webpackIgnore: true`, `turbopackIgnore: true`) gets no map: the import of a URL next to
// the chunk is a rejection here, as a missing module. So is any other ignored import whose request is not a string
// literal (a variable: supabase-js 2.109's optional `import(/* webpackIgnore: true */ OTEL_PKG)`; a template, a
// concatenation, a parenthesized name): nothing could load it natively, and an import() left in the bundle fails the
// Android build (hermesc has no import() syntax).
import fs from 'node:fs';
import path from 'node:path';
import type { RolldownPlugin } from 'rolldown';
import { parseSync } from 'rolldown/utils';

const EXTENSIONS = /\.(?:[cm]?[jt]sx?|json)$/;
const DECLARATIONS = /\.d\.[cm]?ts$/;
const MAX_FILES = 5000; // a context over a huge tree is a mistake in the app: stop listing rather than hang
// a context's files, by directory, once per build
type Listing = string[];

function listFiles(dir: string, cache: Map<string, Listing>): Listing {
  let files = cache.get(dir);
  if (!files) {
    files = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (files!.length >= MAX_FILES || e.name.startsWith('.') || e.name === 'node_modules') continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.isFile() && EXTENSIONS.test(e.name) && !DECLARATIONS.test(e.name)) files!.push(path.relative(dir, p).split(path.sep).join('/'));
      }
    };
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) walk(dir);
    cache.set(dir, files);
  }
  return files;
}

const IGNORE = /\b(?:webpack|turbopack)Ignore:\s*true\b/;
const NOT_FOUND = '((m, k) => Object.prototype.hasOwnProperty.call(m, k) ? m[k]() : Promise.reject(Object.assign(new Error("Cannot find module \'" + k + "\'"), { code: "MODULE_NOT_FOUND" })))';

/** The code of one context import: `quasis` the template's static parts (the first starts with ./ or ../), `expr` the
 *  template's source text; `importer` the module's file. */
export function contextImport(quasis: string[], expr: string, importer: string, cache = new Map<string, Listing>()): string {
  const prefix = quasis[0];
  const dir = prefix.slice(0, prefix.lastIndexOf('/') + 1); // "./icons/"
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${quasis.map(escape).join('[^]*')}$`);
  const self = path.resolve(importer);
  const entries: string[] = [];
  for (const rel of listFiles(path.resolve(path.dirname(importer), dir), cache)) {
    const request = dir + rel;
    if (path.resolve(path.dirname(importer), request) === self) continue;
    const thunk = `() => import(${JSON.stringify(request)})`;
    for (const key of new Set([request, request.replace(EXTENSIONS, '')])) if (re.test(key)) entries.push(`${JSON.stringify(key)}: ${thunk}`);
  }
  return `${NOT_FOUND}({ ${entries.join(', ')} }, ${expr})`;
}

export function contextImports(): RolldownPlugin {
  const cache = new Map<string, Listing>();
  return {
    name: 'nn-context-imports',
    transform: {
      filter: { id: { exclude: /^\0/ }, code: /import\s*\((?:\s|\/\*[^*]*\*+(?:[^\/*][^*]*\*+)*\/)*(?:[^\s'"\/]|"(?:[^"\\\n]|\\.)*"\s*[^\s),]|'(?:[^'\\\n]|\\.)*'\s*[^\s),])/ }, // a comment: linear (corpus-resweep-5-hang); after the comments anything but a lone string literal (a template, a name, a parenthesized request, a concatenation)
      handler(code, id) {
        const file = id.replace(/\?.*$/, '');
        const parsed = parseSync(file.replace(/\.(mjs|cjs|js)$/, '.jsx'), code);
        if (parsed.errors.length) return null;
        const edits: { start: number; end: number; text: string }[] = [];
        for (const d of parsed.module.dynamicImports) {
          const arg = code.slice(d.moduleRequest.start, d.moduleRequest.end);
          const ignored = IGNORE.test(code.slice(d.start, d.moduleRequest.start));
          if (!/^`\.\.?\//.test(arg) || !arg.includes('${')) {
            if (ignored && !/^(['"`])[^'"`$]*\1$/.test(arg)) edits.push({ start: d.start, end: d.end, text: `${NOT_FOUND}({}, ${arg})` });
            continue;
          }
          const tpl = findTemplate(parsed.program, d.moduleRequest.start);
          if (!tpl) continue;
          edits.push({ start: d.start, end: d.end, text: ignored ? `${NOT_FOUND}({}, ${arg})` : contextImport(tpl.quasis.map((q: { value: { cooked: string } }) => q.value.cooked), arg, file, cache) });
        }
        if (!edits.length) return null;
        let out = code;
        // the replaced call's line breaks are kept, so every line stays where it was: `map: null` (no map change) is
        // then true, and Rolldown prints no SOURCEMAP_BROKEN for the dev islands' sourcemap (vela-readme-replay)
        const breaks = (e: { start: number; end: number }) => '\n'.repeat(code.slice(e.start, e.end).split('\n').length - 1);
        for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + breaks(e) + out.slice(e.end);
        return { code: out, map: null };
      },
    },
  };
}

/** The TemplateLiteral node starting at `start`. */
function findTemplate(node: unknown, start: number): { quasis: { value: { cooked: string } }[] } | null {
  if (!node || typeof node !== 'object') return null;
  const n = node as { type?: string; start?: number; end?: number };
  if (n.type === 'TemplateLiteral' && n.start === start) return node as { quasis: { value: { cooked: string } }[] };
  if (typeof n.start === 'number' && typeof n.end === 'number' && (start < n.start || start >= n.end)) return null;
  for (const v of Object.values(node)) {
    if (Array.isArray(v)) { for (const c of v) { const r = findTemplate(c, start); if (r) return r; } }
    else if (v && typeof v === 'object') { const r = findTemplate(v, start); if (r) return r; }
  }
  return null;
}
