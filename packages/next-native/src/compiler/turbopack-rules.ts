// next.config `turbopack.rules` in the islands bundle (SPEC §4.4): a file a rule matches goes through the rule's webpack
// loaders, as Turbopack runs them for the web build, so `'*.svg': { loaders: ['@svgr/webpack'], as: '*.js' }` makes SVG
// imports React components in the app too. Keys are globs over the file name (over the project-relative path when they
// contain `/`); values are a rule, an array of rules or a loader list; conditions use Turbopack's operators (`all`,
// `any`, `not`, `path`, `content`, `query`) and built-ins (islands are `browser` code). The loaders run in Node with the
// core of webpack's loader context that Turbopack implements too.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { RolldownPlugin } from 'rolldown';
import { nextConfig } from './next-config.ts';

type Loader = string | { loader: string; options?: unknown };
type Condition = string | { all?: Condition[]; any?: Condition[]; not?: Condition; path?: string | RegExp; content?: RegExp; query?: string | RegExp };
interface Rule { loaders?: Loader[]; as?: string; type?: string; condition?: Condition }
type LoaderFn = ((this: object, source: string | Buffer) => unknown) & { raw?: boolean };

const MODULE_TYPES: Record<string, 'js' | 'jsx' | 'ts' | 'tsx' | 'json'> = { js: 'js', mjs: 'js', cjs: 'js', jsx: 'jsx', ts: 'ts', mts: 'ts', tsx: 'tsx', json: 'json' };

/** A Turbopack rule glob (`*.svg`, `**\/icons/*.{svg,png}`) as a regular expression. */
export function globRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') { re += '.*'; i++; if (glob[i + 1] === '/') i++; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') re += '(?:';
    else if (c === '}') re += ')';
    else if (c === ',' && re.lastIndexOf('(?:') > re.lastIndexOf(')')) re += '|';
    else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** The rules matching a file (`rel`: project-relative, `/`-separated), in order. */
export function matchingRules(rules: Record<string, unknown>, rel: string, query: string, content: () => string, mode: 'release' | 'dev'): Rule[] {
  const test = (c: Condition): boolean => {
    if (typeof c === 'string') return c === 'browser' || (c === 'foreign' && rel.includes('node_modules/')) || c === (mode === 'dev' ? 'development' : 'production');
    if (c.all && !c.all.every(test)) return false;
    if (c.any && !c.any.some(test)) return false;
    if (c.not !== undefined && test(c.not)) return false;
    if (c.path !== undefined && !(typeof c.path === 'string' ? globMatches(c.path, rel) : c.path.test(rel))) return false;
    if (c.query !== undefined && !(typeof c.query === 'string' ? c.query === query : c.query.test(query))) return false;
    if (c.content !== undefined && !c.content.test(content())) return false;
    return true;
  };
  return Object.entries(rules).filter(([glob]) => globMatches(glob, rel)).flatMap(([, value]) => {
    const list = (Array.isArray(value) && value.every((v) => typeof v === 'string' || (v && typeof v === 'object' && 'loader' in v)))
      ? [{ loaders: value as Loader[] }] : ([] as Rule[]).concat(value as Rule | Rule[]);
    return list.filter((r) => r.condition === undefined || test(r.condition));
  });
}

// a leading "./" anchors the glob at the project root, as in Turbopack (`'./src/data.ts'`)
const globMatches = (glob: string, rel: string) => {
  const g = glob.replace(/^\.\//, '');
  return globRegExp(g).test(g !== glob || g.includes('/') ? rel : path.posix.basename(rel));
};

/** A loader module: required, or imported when it is ES (as webpack's loader-runner does: fumadocs-mdx's loaders are
 *  ESM, which `require` refuses before Node 22.12). */
async function loadLoader(appRequire: NodeRequire, loader: string): Promise<LoaderFn> {
  let mod: LoaderFn | { default: LoaderFn };
  try {
    mod = appRequire(loader);
  } catch (e) {
    if ((e as { code?: string }).code !== 'ERR_REQUIRE_ESM') throw e;
    mod = await import(pathToFileURL(appRequire.resolve(loader)).href);
  }
  return typeof mod === 'function' ? mod : mod.default;
}

type ResolveDependency = (dir: string, request: string) => Promise<string>;

/** Runs `loaders` (last first, as webpack does) over a file; resolves to the code the last one returns. */
export async function runLoaders(loaders: Loader[], file: string, query: string, projectDir: string, mode: 'release' | 'dev', warn: (m: string) => void,
  resolveDependency: ResolveDependency = async (dir, request) => createRequire(path.join(dir, 'package.json')).resolve(request)): Promise<string> {
  const appRequire = createRequire(path.join(projectDir, 'package.json'));
  let content: string | Buffer = fs.readFileSync(file);
  for (const entry of [...loaders].reverse()) {
    const { loader, options } = typeof entry === 'string' ? { loader: entry, options: undefined } : entry;
    const fn = await loadLoader(appRequire, loader);
    const input: string | Buffer = fn.raw ? Buffer.from(content) : content.toString();
    content = await new Promise<string | Buffer>((resolve, reject) => {
      let async = false;
      const callback = (err: Error | null, result?: string | Buffer) => (err ? reject(err) : resolve(result ?? ''));
      const context = {
        resourcePath: file, resourceQuery: query, resource: file + query, context: path.dirname(file), rootContext: projectDir,
        mode: mode === 'dev' ? 'development' : 'production', target: 'web', sourceMap: false, query: options ?? {}, fs,
        getOptions: () => options ?? {}, async: () => { async = true; return callback; }, callback,
        // WyW and other transforms resolve imports from the dependency's directory. Keep the
        // bundle's resolver options; support both webpack callback and Promise forms.
        getResolve: () => (dir: string, request: string, done?: (error: Error | null, file?: string) => void) => {
          const result = resolveDependency(dir, request);
          if (!done) return result;
          void result.then((id) => done(null, id), (error) => done(error));
        },
        cacheable: () => {}, addDependency: () => {}, addContextDependency: () => {}, addMissingDependency: () => {}, dependency: () => {},
        emitWarning: (e: unknown) => warn(String(e)), emitError: (e: unknown) => warn(String(e)),
        getLogger: () => ({ warn, error: warn, info: () => {}, log: () => {}, debug: () => {} }),
      };
      try {
        const result = fn.call(context, input);
        if (result instanceof Promise) result.then((r) => resolve(r as string), reject);
        else if (!async && result !== undefined) resolve(result as string | Buffer);
      } catch (e) {
        reject(e);
      }
    });
  }
  return content.toString();
}

/** The plugin, or null for an app without rules. Its load hook only sees files whose extension a rule's glob names (all
 *  files when a glob names none), so other modules cost nothing. */
export async function turbopackRules(projectDir: string, mode: 'release' | 'dev'): Promise<RolldownPlugin | null> {
  const project = fs.realpathSync(projectDir);
  const all = await nextConfig(projectDir, mode).then((c) => (c as { turbopack?: { rules?: Record<string, unknown> } }).turbopack?.rules ?? null, () => null);
  if (!all || !Object.keys(all).length) return null;
  const exts = Object.keys(all).map((glob) => /\.(\w+|\{[\w,]+\})$/.exec(glob)?.[1].replace(/[{}]/g, '').split(','));
  const include = exts.every(Boolean) ? new RegExp(`\\.(?:${[...new Set(exts.flat())].join('|')})(?:\\?.*)?$`) : /^[^\0]/;
  return {
    name: 'nn-turbopack-rules',
    load: { filter: { id: { include, exclude: /^\0/ } }, handler: async function (id) {
      const [file, query = ''] = id.split(/(?=\?)/);
      const rel = path.relative(project, file).split(path.sep).join('/');
      const matched = matchingRules(all, rel, query, () => fs.readFileSync(file, 'utf8'), mode);
      if (!matched.length) return null;
      const loaders = matched.flatMap((r) => r.loaders ?? []);
      const last = matched.findLast((r) => r.as || r.type);
      const code = loaders.length ? await runLoaders(loaders, file, query, projectDir, mode, (m) => this.warn(`${rel}: ${m}`), async (dir, request) => {
        const resolved = await this.resolve(request, path.join(dir, path.basename(file)));
        if (!resolved) throw new Error(`Cannot resolve ${request} from ${dir}`);
        return resolved.id;
      }) : fs.readFileSync(file, 'utf8');
      if (last?.type === 'raw') return { code: `export default ${JSON.stringify(code)};`, moduleType: 'js' };
      // Source transforms can leave JSX in .js, just as in untransformed islands.
      const source = file.endsWith('.js') ? 'jsx' : /\.(jsx|tsx|ts|mts)$/.exec(file)?.[1] ?? 'js';
      const ext = last?.as ? last.as.split('.').pop()! : last?.type === 'typescript' ? 'ts' : last?.type ? 'js' : source;
      return { code, moduleType: MODULE_TYPES[ext] ?? 'js' };
    } },
  };
}

/**
 * next.config `turbopack.resolveAlias` in the islands bundles, as Turbopack's client build applies it: a key matches the
 * specifier exactly, or with one `*` (`'@lib/*': './src/lib/*'`) whose match fills the target's `*`; an array lists
 * fallbacks tried in order; an object picks the `browser` condition (else `default`). Relative targets are from the
 * project, bare ones resolve from it. No webpack forms (`key` + `key/…` prefixes, `key$`): Turbopack reports those
 * imports "Module not found". Next-native's own `aliases` come first. Null for an app without any. (MAIN left them out:
 * an aliased import failed the islands build, or a stubbed package resolved to the real one; next-docs-feature-audit)
 */
export async function turbopackAliases(projectDir: string, mode: 'release' | 'dev'): Promise<RolldownPlugin | null> {
  type Target = string | string[] | Record<string, string | string[]>;
  const all = await nextConfig(projectDir, mode).then((c) => (c as { turbopack?: { resolveAlias?: Record<string, Target> } }).turbopack?.resolveAlias ?? null, () => null);
  const list = (t: string | string[] | undefined) => (Array.isArray(t) ? t : t ? [t] : []);
  const aliases: { prefix: string; suffix: string | null; targets: string[] }[] = [];
  for (const [k, v] of Object.entries(all ?? {})) {
    const targets = (typeof v === 'string' || Array.isArray(v) ? list(v) : list(v.browser ?? v.default)).filter((t) => typeof t === 'string' && t);
    const star = k.indexOf('*');
    if (targets.length) aliases.push({ prefix: star < 0 ? k : k.slice(0, star), suffix: star < 0 ? null : k.slice(star + 1), targets: targets.map((t) => (t.startsWith('.') ? path.resolve(projectDir, t) : t)) });
  }
  if (!aliases.length) return null;
  aliases.sort((a, b) => Number(a.suffix !== null) - Number(b.suffix !== null) || b.prefix.length - a.prefix.length); // exact keys, then the longest prefix
  const fromProject = path.join(projectDir, 'next.config.js');
  return {
    name: 'nn-turbopack-aliases',
    async resolveId(source, importer, extra) {
      let match = '';
      const alias = aliases.find(({ prefix, suffix }) => {
        if (suffix === null) return source === prefix;
        if (source.length < prefix.length + suffix.length || !source.startsWith(prefix) || !source.endsWith(suffix)) return false;
        match = source.slice(prefix.length, source.length - suffix.length);
        return true;
      });
      if (!alias) return null;
      const tried = alias.targets.map((t) => t.replace('*', match));
      for (const target of tried) {
        const r = await this.resolve(target, path.isAbsolute(target) ? importer : fromProject, { ...extra, skipSelf: true });
        if (r) return r;
      }
      return this.error(`next.config turbopack.resolveAlias: ${source} -> ${tried.join(' | ')} does not resolve`);
    },
  };
}
