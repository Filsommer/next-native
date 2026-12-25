// next.config options Next's client build applies to the app's modules, mirrored in the islands builds (native and web
// islands, each checked against Chrome on Next 16.4.3):
//   typescript.tsconfigPath    the tsconfig whose `paths` (and compiler options) resolve the app's imports: Rolldown's
//                              `tsconfig`, and tsconfig-paths.ts's fallback mapping (MAIN read tsconfig.json: `@lib/x`
//                              came from the other folder)
//   turbopack.resolveExtensions the extensions an extensionless import of the app's own files tries, in order (Next:
//                              "applies to your own source files"; packages keep the default list): `./variant` with
//                              `.web.tsx` first is variant.web.tsx (MAIN: variant.tsx)
//   compiler.removeConsole     `console.*` calls in the app's code (not node_modules) become `void 0`, their arguments
//                              unevaluated, as SWC's remove_console; `{ exclude: ['error'] }` keeps those. In dev too (Next
//                              passes it to SWC in every mode; Chrome: no log in next dev)
// compiler.define and reactStrictMode are define entries (next-config.ts clientEnv).
import fs from 'node:fs';
import path from 'node:path';
import type { RolldownPlugin } from 'rolldown';
import { parseSync } from 'rolldown/utils';
import { nextConfig } from './next-config.ts';
import { mapPaths, readPaths } from './tsconfig-paths.ts';

/** Turbopack's default resolveExtensions (docs: next.config turbopack). */
const DEFAULT_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.json'];
const NODE_MODULES = `${path.sep}node_modules${path.sep}`;

export interface NextClientConfig {
  /** typescript.tsconfigPath, absolute, when it is not the project's tsconfig.json */
  tsconfig: string | null;
  /** turbopack.resolveExtensions when it differs from the default */
  extensions: string[] | null;
  /** compiler.removeConsole: the console methods kept */
  removeConsole: { exclude: string[] } | null;
}

export async function nextClientConfig(projectDir: string, mode: 'release' | 'dev'): Promise<NextClientConfig> {
  type C = { typescript?: { tsconfigPath?: unknown }; turbopack?: { resolveExtensions?: unknown }; compiler?: { removeConsole?: unknown } };
  const c = await nextConfig(projectDir, mode).catch(() => null) as C | null;
  const ts = typeof c?.typescript?.tsconfigPath === 'string' ? path.resolve(projectDir, c.typescript.tsconfigPath) : null;
  const tsconfig = ts && ts !== path.resolve(projectDir, 'tsconfig.json') && fs.existsSync(ts) ? ts : null;
  const ext = Array.isArray(c?.turbopack?.resolveExtensions) ? (c.turbopack.resolveExtensions as unknown[]).filter((e): e is string => typeof e === 'string' && e.startsWith('.')) : [];
  const rc = c?.compiler?.removeConsole as boolean | { exclude?: unknown } | undefined;
  return {
    tsconfig,
    extensions: ext.length && ext.join() !== DEFAULT_EXTENSIONS.join() ? ext : null,
    removeConsole: rc === true ? { exclude: [] } : rc && typeof rc === 'object'
      ? { exclude: Array.isArray(rc.exclude) ? rc.exclude.filter((e): e is string => typeof e === 'string') : [] } : null,
  };
}

const isFile = (f: string) => { try { return fs.statSync(f).isFile(); } catch { return false; } };

/** The islands builds' plugin for these options; null when the app sets none of them. */
export async function nextClientOptions(projectDir: string, mode: 'release' | 'dev'): Promise<RolldownPlugin | null> {
  const n = await nextClientConfig(projectDir, mode);
  if (!n.tsconfig && !n.extensions && !n.removeConsole) return null;
  const plugin: RolldownPlugin = { name: 'nn-next-client-options' };
  const tsconfig = n.tsconfig;
  if (tsconfig) plugin.options = (o) => ({ ...o, tsconfig });
  const extensions = n.extensions;
  if (extensions) {
    const paths = readPaths(tsconfig ?? path.join(projectDir, 'tsconfig.json')) ?? readPaths(path.join(projectDir, 'jsconfig.json'));
    const prefixes = (paths?.patterns ?? []).map(([prefix]) => prefix).filter((x) => x && !x.startsWith('.'));
    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    /** The file `base` names under the app's extension list: itself when it is a file, else base + ext, base/index + ext. */
    const withExtensions = (base: string) => {
      if (isFile(base)) return base;
      for (const e of extensions) if (isFile(base + e)) return base + e;
      for (const e of extensions) if (isFile(path.join(base, 'index' + e))) return path.join(base, 'index' + e);
      return null;
    };
    plugin.resolveId = {
      // relative and absolute specifiers, and tsconfig `paths` (Rolldown applies those natively, with its own list)
      filter: { id: new RegExp(`^(?:\\.{1,2}(?:/|$)|/${prefixes.length ? `|${prefixes.map(esc).join('|')}` : ''})`) },
      handler(source, importer) {
        if (!importer || importer.startsWith('\0') || importer.includes(NODE_MODULES)) return null;
        const clean = source.replace(/[?#].*$/, '');
        const bases = /^\.{1,2}(?:\/|$)/.test(clean) ? [path.resolve(path.dirname(importer), clean)]
          : clean.startsWith('/') ? [clean] : paths ? mapPaths(clean, paths) : [];
        for (const base of bases) {
          const file = withExtensions(base);
          if (file && !file.includes(NODE_MODULES)) return file + source.slice(clean.length);
        }
        return null; // the default resolution (packages, missing files: its error)
      },
    };
  }
  const removeConsole = n.removeConsole;
  if (removeConsole) {
    const kept = new Set(removeConsole.exclude);
    plugin.transform = {
      filter: { id: { exclude: [/^\0/, /[\\/]node_modules[\\/]/] }, code: /\bconsole\s*(?:\.|\[)/ },
      handler(code, id) {
        const file = id.replace(/\?.*$/, '');
        if (!/\.[cm]?[jt]sx?$/.test(file) || /\b(?:var|let|const|function|class)\s+console\b/.test(code)) return null; // (a local console)
        const parsed = parseSync(file.replace(/\.(mjs|cjs|js)$/, '.jsx'), code);
        if (parsed.errors.length) return null;
        const calls: { start: number; end: number }[] = [];
        const visit = (node: unknown) => {
          if (!node || typeof node !== 'object') return;
          if (Array.isArray(node)) { for (const c of node) visit(c); return; }
          const n = node as { type?: string; start: number; end: number; callee?: { type?: string; object?: { type?: string; name?: string }; property?: { name?: string; value?: unknown }; computed?: boolean } };
          const callee = n.callee;
          if (n.type === 'CallExpression' && callee?.type === 'MemberExpression' && callee.object?.type === 'Identifier' && callee.object.name === 'console') {
            const method = callee.computed ? (typeof callee.property?.value === 'string' ? callee.property.value : null) : callee.property?.name;
            if (method && !kept.has(method)) { calls.push({ start: n.start, end: n.end }); return; } // (calls in its arguments go with it)
          }
          for (const [k, v] of Object.entries(node)) if (k !== 'parent' && v && typeof v === 'object') visit(v);
        };
        visit(parsed.program);
        if (!calls.length) return null;
        let out = code;
        for (const c of calls.sort((a, b) => b.start - a.start)) out = out.slice(0, c.start) + 'void 0' + out.slice(c.end);
        return { code: out };
      },
    };
  }
  return plugin;
}
