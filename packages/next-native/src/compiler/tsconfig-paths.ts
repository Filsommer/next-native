// tsconfig `paths` for every module of the project, as Next applies them: its resolvers (Turbopack's, webpack's
// jsconfig-paths plugin) read the project's tsconfig.json once and map every import of the app through its paths.
// Rolldown's resolver applies a tsconfig's paths only to the files that tsconfig includes, so an import in an excluded
// folder stayed unresolved and failed the islands build (intentui's generated `__registry__/generated.ts`, excluded
// from type checking, imports `@/components/ui/area-chart.tsx`:). This plugin is
// asked only for specifiers a `paths` pattern can match and maps them only when Rolldown's own resolution failed, or
// took a file of another workspace package past the app's paths (chakra-ui.com's `../compositions`).
// An explicit `baseUrl` is a module folder too (Next adds it to its resolvers' modules after node_modules): a bare
// specifier naming one of its entries resolves there when no package has that name (chakra-ui.com's `import { docs }
// from ".velite"`, its generated content folder; Rolldown reads a leading dot as a relative path).
import fs from 'node:fs';
import path from 'node:path';
import type { RolldownPlugin } from 'rolldown';
import { appDir } from './routing.ts';

type Paths = { patterns: [prefix: string, suffix: string, targets: string[]][]; base: string; baseUrl?: string };

/** JSONC as tsconfig allows it: comments outside strings (`"**\/*.ts"` is no comment), trailing commas. */
function readJsonc(file: string): any {
  const text = fs.readFileSync(file, 'utf8').replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str ?? '');
  return JSON.parse(text.replace(/,(\s*[}\]])/g, '$1'));
}

/** `paths` and the folder its targets are relative to (baseUrl, else the tsconfig declaring them), through relative
 *  `extends` (a package's base config rarely declares an app's paths). */
export function readPaths(file: string, seen = new Set<string>()): Paths | null {
  if (seen.has(file) || !fs.existsSync(file)) return null;
  seen.add(file);
  let json: any;
  try { json = readJsonc(file); } catch { return null; }
  const o = json?.compilerOptions ?? {};
  const dir = path.dirname(file);
  const parents = [json?.extends].flat().filter((e): e is string => typeof e === 'string' && e.startsWith('.'));
  const inherited = parents.map((e) => readPaths(path.resolve(dir, e.endsWith('.json') ? e : e + '.json'), seen)).filter(Boolean).pop() ?? null;
  const baseUrl = typeof o.baseUrl === 'string' ? path.resolve(dir, o.baseUrl) : inherited?.baseUrl;
  if (!o.paths || typeof o.paths !== 'object') {
    if (typeof o.baseUrl !== 'string') return inherited;
    return { patterns: inherited?.patterns ?? [], base: baseUrl!, baseUrl };
  }
  const patterns = Object.entries(o.paths as Record<string, unknown>)
    .filter(([k, v]) => k.split('*').length <= 2 && Array.isArray(v))
    .map(([k, v]) => { const [prefix, suffix = ''] = k.split('*'); return [k.includes('*') ? prefix : k, k.includes('*') ? suffix : '\0exact', (v as unknown[]).filter((t) => typeof t === 'string') as string[]] as Paths['patterns'][number]; })
    .sort((a, b) => b[0].length - a[0].length); // the longest prefix wins, as in TypeScript
  return { patterns, base: baseUrl ?? dir, baseUrl };
}

/** The candidate files of a specifier under `paths` (TypeScript's matching: an exact key, else the longest prefix). */
export function mapPaths(source: string, p: Paths): string[] {
  for (const [prefix, suffix, targets] of p.patterns) {
    const star = suffix === '\0exact' ? null : source.startsWith(prefix) && source.endsWith(suffix) && source.length >= prefix.length + suffix.length
      ? source.slice(prefix.length, source.length - suffix.length) : undefined;
    if (star === undefined || (star === null && source !== prefix)) continue;
    return targets.map((t) => path.resolve(p.base, star === null ? t : t.replace('*', star)));
  }
  return [];
}

const atTarget = (id: string, targets: string[]) => targets.some((t) => id === t || id.startsWith(`${t}${path.sep}`) || id.startsWith(`${t}.`));

// configAliases looks for a package's own file without its shim. A slash prefix need not be a module itself.
export const ALIAS_PROBE = 'nn-raw';

export function projectPaths(projectDir: string, strict = false): RolldownPlugin {
  const p = readPaths(path.join(projectDir, 'tsconfig.json')) ?? readPaths(path.join(projectDir, 'jsconfig.json'));
  const prefixes = (p?.patterns ?? []).map(([prefix]) => prefix).filter((x) => x && !x.startsWith('.'));
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  // the baseUrl folder's own entries (`lib`, `.velite`, `env` for env.ts), as specifiers' first segments
  const entries = p?.baseUrl ? baseEntries(p.baseUrl) : [];
  const alternatives = [...prefixes.map(esc), ...entries.map((e) => `${esc(e)}(?:[/.]|$)`)];
  if (!p || alternatives.length === 0) return { name: 'nn-project-paths' };
  return {
    name: 'nn-project-paths',
    resolveId: {
      filter: { id: new RegExp(`^(?:${alternatives.join('|')})`) }, // decided natively: no JS call for other imports
      async handler(source, importer, extra) {
        if (!importer || importer.startsWith('\0') || importer.includes(`${path.sep}node_modules${path.sep}`)) return null;
        const own = await this.resolve(source, importer, { ...extra, skipSelf: true });
        const targets = mapPaths(source, p);
        if (own && !own.external) {
          // a package the app's paths send to its source (a workspace app's `"@chakra-ui/react": ["../../packages/react/src"]`)
          // resolved elsewhere for a file of another workspace, whose own tsconfig has no such path: two copies of the
          // package, two React contexts. As from the app then, when that is the path's target (a shim or an alias is not).
          // The importer is a name in app/: Rolldown takes a tsconfig's paths only for what it includes, and an `include`
          // of the app's own folders ("src": base-ui-docs) has no file directly in the project
          if (targets.length === 0 || atTarget(own.id, targets)) return own;
          const app = await this.resolve(source, path.join(appDir(projectDir), 'nn-project-paths.tsx'), { ...extra, skipSelf: true });
          return app && !app.external && atTarget(app.id, targets) ? app : own;
        }
        const base = p.baseUrl && entries.includes(source.split('/')[0].replace(/\.[cm]?[jt]sx?$/, '')) ? [path.join(p.baseUrl, source)] : [];
        for (const target of [...targets, ...base]) {
          const r = await this.resolve(target, importer, { ...extra, skipSelf: true });
          if (r && !r.external) return r;
        }
        // `strict` (islands): an alias nothing resolves fails here, before Rolldown makes it an external. Its dev engine
        // calls no onLog (islandsInput's UNRESOLVED_IMPORT → error) and keeps that external for the importer even after
        // the file is created; a failed resolution is retried at the next save
        if (strict && !own && !extra.custom?.[ALIAS_PROBE]) this.error({ code: 'UNRESOLVED_IMPORT', message: `[UNRESOLVED_IMPORT] Could not resolve '${source}' in ${path.relative(projectDir, importer)}: module not found` });
        return own;
      },
    },
  };
}

/** The names a bare specifier can start with to resolve in the baseUrl folder (files without their extension). */
function baseEntries(dir: string): string[] {
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const skip = new Set(['node_modules', '.next', '.git', '.next-native', 'package.json', 'tsconfig.json']);
  return [...new Set(names.filter((n) => !skip.has(n)).map((n) => n.replace(/\.[cm]?[jt]sx?$/, '')))];
}
