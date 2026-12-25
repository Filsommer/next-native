// CSS imported by client components is already in Next's CSS chunks, and therefore in styles.json. In the islands
// bundle a global CSS import becomes an empty module, and a CSS module becomes its class-name map as Turbopack
// generated it (`card-module__O5ZphG__card` in dev; production names are short since Next 16.4: `O5ZphG_card`).
// The maps are read from the source maps of Next's SSR chunks, which carry each CSS module's generated JS module
// (`__turbopack_context__.v({"card": "O5ZphG_card"})`) under its module path. A webpack build (`next build --webpack`)
// writes no such maps: its css-loader names each class with Next's getCssModuleLocalIdent (`index_Button__x1Y2z`), which
// is run here on the module's class names (webpackClassNames). Sass (`.scss` / `.sass`, Next's built-in support with the
// app's `sass` package) is the same: Next compiles it into the same CSS chunks and class maps (`[project]/app/x.module.scss
// [app-ssr] (css module)`); for a webpack build the module is compiled with the app's sass to read its classes (nested
// `&-wide` rules have no `.card-wide` in the source).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { RolldownPlugin } from 'rolldown';
import { moduleRoot, nextDir } from './next-config.ts';

const CSS_MODULE_SOURCE = /^turbopack:\/\/\/(\[project\]\/.+\.module\.(?:css|s[ac]ss)) \[[^\]]+\] \(css module\)$/;
const SASS = /\.s[ac]ss$/;

interface SourceMap { sources?: string[]; sourcesContent?: (string | null)[]; sections?: { map: SourceMap }[] }

/** "[project]/app/x.module.css" (from the module root) -> { local: generated class name } for every CSS module in the SSR chunks */
function cssModuleClassNames(projectDir: string, mode: 'release' | 'dev'): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  const dir = path.join(nextDir(projectDir), ...(mode === 'dev' ? ['dev'] : []), 'server', 'chunks', 'ssr');
  if (!fs.existsSync(dir)) return out;
  const collect = (map: SourceMap) => {
    for (const s of map.sections ?? []) collect(s.map); // dev chunks have index maps
    map.sources?.forEach((source, i) => {
      const modulePath = CSS_MODULE_SOURCE.exec(source)?.[1];
      const code = map.sourcesContent?.[i];
      if (!modulePath || !code || out.has(modulePath)) return;
      const names: Record<string, string> = {};
      for (const [, local, generated] of code.matchAll(/"([\w-]+)": "([\w -]+)"/g)) names[local] = generated;
      out.set(modulePath, names);
    });
  };
  for (const f of fs.readdirSync(dir, { recursive: true }) as string[]) {
    if (!f.endsWith('.js.map')) continue;
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    if (text.includes('(css module)')) collect(JSON.parse(text));
  }
  return out;
}

type LocalIdent = (ctx: { rootContext: string; resourcePath: string }, _: string, local: string, options: object) => string;

/** A webpack build's names for a CSS module's classes ({ local: generated }), or null when this is no webpack build. Next
 *  runs css-loader with its rootContext = the project directory; `file` is a real path, as webpack resolves it. */
function webpackClassNames(projectDir: string, file: string, ident: () => LocalIdent | null): Record<string, string> | null {
  if (!fs.existsSync(path.join(nextDir(projectDir), 'server', 'webpack-runtime.js'))) return null;
  const localIdent = ident();
  if (!localIdent) return null;
  const css = (SASS.test(file) ? compiledSass(projectDir, file) : null) ?? fs.readFileSync(file, 'utf8');
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\([^)]*\)|"[^"]*"|'[^']*'/g, '');
  const ctx = { rootContext: fs.realpathSync(projectDir), resourcePath: file };
  const names: Record<string, string> = {};
  for (const [, local] of text.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) names[local] ??= localIdent(ctx, '', local, {});
  return names;
}

/** A Sass module's CSS, compiled by the app's own `sass` (null without one, or when it does not compile). */
function compiledSass(projectDir: string, file: string): string | null {
  try {
    const sass = createRequire(path.join(projectDir, 'package.json'))('sass') as { compile: (f: string) => { css: string } };
    return sass.compile(file).css;
  } catch { return null; }
}

const warned = new Set<string>();

/**
 * Dev: where a CSS module's class map ({ local: generated }) is kept for the islands (`key`: "[project]/app/x.module.css").
 * next dev compiles a client component's CSS module for the server only when a page renders as HTML, and the shells only
 * request payloads: its server source maps may never name it. Its classes are in the client CSS chunks the companion
 * converts (cli/dev/styles.ts writes this file from them), and the islands import the file: the dev engine sends a patch
 * when it is written.
 */
export function devClassMapFile(projectDir: string, key: string): string {
  return path.join(projectDir, '.next-native', 'dev', 'css-modules', createHash('sha256').update(key).digest('hex').slice(0, 16) + '.json');
}

/** `root`: the module root that Next's module paths start at (next-config.ts); resolved when not given. */
export function cssImports(projectDir: string, mode: 'release' | 'dev', root?: string): RolldownPlugin {
  let classNames: Map<string, Record<string, string>> | undefined;
  let localIdent: LocalIdent | null | undefined;
  const ident = () => {
    if (localIdent === undefined) {
      try { localIdent = createRequire(path.join(projectDir, 'package.json'))('next/dist/build/webpack/config/blocks/css/loaders/getCssModuleLocalIdent.js').getCssModuleLocalIdent as LocalIdent; } catch { localIdent = null; }
    }
    return localIdent;
  };
  const project = fs.realpathSync(projectDir); // module ids are real paths
  return {
    name: 'nn-css-imports',
    load: {
      filter: { id: { include: /\.(?:css|s[ac]ss)(\?.*)?$/ } },
      async handler(id) {
        const file = id.replace(/\?.*$/, '');
        if (!/\.module\.(?:css|s[ac]ss)$/.test(file)) return { code: '', moduleType: 'js', moduleSideEffects: false };
        classNames ??= cssModuleClassNames(projectDir, mode);
        root ??= await moduleRoot(projectDir, mode);
        const key = '[project]/' + path.relative(root, file).split(path.sep).join('/');
        const names = classNames.get(key) ?? webpackClassNames(projectDir, file, ident);
        if (mode === 'dev') {
          // the map the companion keeps current (a class added to the module comes as a patch), first Next's when it has one
          const map = devClassMapFile(projectDir, key);
          if (!fs.existsSync(map)) {
            fs.mkdirSync(path.dirname(map), { recursive: true });
            fs.writeFileSync(map, JSON.stringify(names ?? {}));
          }
          // a local name until the companion has read the module's chunk (a class the chunk does not have stays local)
          return { code: `import names from ${JSON.stringify(map)};\nexport default new Proxy(names, { get: (t, n) => (typeof n === "string" && Object.hasOwn(t, n) ? t[n] : n) });`, moduleType: 'js' };
        }
        if (names) return { code: `export default ${JSON.stringify(names)};`, moduleType: 'js' };
        // once per file: a dev session builds again and again (its islands' scan, restarts, the web islands page)
        if (!warned.has(file) && warned.add(file)) this.warn(`${path.relative(project, file)}: class names not found in Next's server source maps (run next build/dev first); using local names`);
        return { code: 'export default new Proxy({}, { get: (_, name) => name });', moduleType: 'js' };
      },
    },
  };
}
