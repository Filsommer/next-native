// The app's Babel config in the islands bundle. Since Next 16, Turbopack runs a project's Babel config file on the
// app's own modules (not node_modules) for the web build, and some libraries depend on it: StyleX's documented Next.js
// setup compiles `stylex.create`/`defineVars` with @stylexjs/babel-plugin, and an uncompiled call throws at runtime.
// The islands are bundled by Rolldown instead, so the config's plugins run here, through Next's compiled Babel, on
// the same modules. Presets are left out: `next/babel` (the usual one) is the TypeScript/JSX/env work Rolldown's Oxc
// does after this; another preset is reported and skipped. Results are cached by content for the process (a dev
// session rebuilds only what changed).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RolldownPlugin, SourceMapInput } from 'rolldown';

const PACKAGE_DIR = fileURLToPath(new URL('../../', import.meta.url));
// Next's lookup (build/babel/loader: the config files Babel itself finds at the project root)
const CONFIG_FILES = ['babel.config.js', 'babel.config.cjs', 'babel.config.mjs', 'babel.config.json', '.babelrc', '.babelrc.json', '.babelrc.js', '.babelrc.cjs', '.babelrc.mjs'];
const PARSER_PLUGINS: Record<string, string[]> = { '.ts': ['typescript'], '.mts': ['typescript'], '.tsx': ['jsx', 'typescript'] };

type Item = { value: unknown; options?: unknown; file?: { request: string; resolved: string } };
type Babel = {
  loadPartialConfigAsync(o: object): Promise<{ options: { plugins?: Item[]; presets?: Item[] } } | null>;
  transformAsync(code: string, o: object): Promise<{ code?: string | null; map?: SourceMapInput } | null>;
};
interface Setup { babel: Babel; plugins: Item[]; skipped: string[]; memory: Map<string, string | null> }

const setups = new Map<string, Promise<Setup | null>>();

/** The project's Babel config file, or null (no file: Next uses SWC and so do the islands). */
export function babelConfigFile(projectDir: string): string | null {
  for (const f of CONFIG_FILES) if (fs.existsSync(path.join(projectDir, f))) return path.join(projectDir, f);
  return null;
}

function setupOf(projectDir: string, mode: 'release' | 'dev'): Promise<Setup | null> {
  const key = `${mode}:${fs.realpathSync(projectDir)}`;
  if (!setups.has(key)) setups.set(key, (async () => {
    const file = babelConfigFile(projectDir);
    if (!file) return null;
    const babel = createRequire(path.join(projectDir, 'package.json'))('next/dist/compiled/babel/core') as Babel;
    // the config sees the mode as under next build/dev (`dev: process.env.NODE_ENV !== 'production'`)
    const vars = process.env as Record<string, string | undefined>; // NODE_ENV is read-only in Next's types
    const env = vars.NODE_ENV;
    vars.NODE_ENV = mode === 'dev' ? 'development' : 'production';
    try {
      const partial = await babel.loadPartialConfigAsync({
        cwd: projectDir, root: projectDir, configFile: file, babelrc: false, filename: path.join(projectDir, 'x.js'),
        envName: vars.NODE_ENV,
      });
      const plugins = partial?.options.plugins ?? [];
      const skipped = (partial?.options.presets ?? []).map((p) => p.file?.request ?? 'a preset').filter((r) => r !== 'next/babel');
      return { babel, plugins, skipped, memory: new Map() };
    } finally {
      if (env === undefined) delete vars.NODE_ENV; else vars.NODE_ENV = env;
    }
  })());
  return setups.get(key)!;
}

/** Presets of the app's Babel config the islands do not run (all but next/babel), for a build warning. */
export async function appBabelSkipped(projectDir: string, mode: 'release' | 'dev'): Promise<string[]> {
  return (await setupOf(projectDir, mode).catch(() => null))?.skipped ?? [];
}

/** Runs the app's Babel config plugins on its own modules (TypeScript and JSX stay for Rolldown). */
export function appBabel(projectDir: string, mode: 'release' | 'dev'): RolldownPlugin {
  const root = fs.realpathSync(projectDir); // module ids are real paths
  let setup: Setup | null = null;
  return {
    name: 'nn-app-babel',
    async buildStart() {
      setup = await setupOf(projectDir, mode);
    },
    transform: {
      filter: { id: { include: /\.(tsx|ts|mts|jsx|js|mjs|cjs)$/, exclude: /[\\/]node_modules[\\/]/ } },
      async handler(code, id) {
        if (!setup?.plugins.length || !id.startsWith(root + path.sep) || id.startsWith(PACKAGE_DIR)) return null;
        const key = createHash('sha256').update(id).update('\0').update(code).digest('hex');
        if (!setup.memory.has(key)) {
          const result = await setup.babel.transformAsync(code, {
            filename: id, cwd: root, babelrc: false, configFile: false, sourceMaps: false,
            parserOpts: { plugins: PARSER_PLUGINS[path.extname(id)] ?? ['jsx'] },
            plugins: setup.plugins,
          });
          setup.memory.set(key, result?.code && result.code !== code ? result.code : null);
        }
        const out = setup.memory.get(key);
        return out == null ? null : { code: out };
      },
    },
  };
}

/** JSC doesn't use Promise.prototype.then to resume an await. Compile async functions in the files already
 * selected for guarded effects to ordinary promise continuations. Keep TS/JSX for Rolldown as in appBabel.
 * Async iteration must be transformed too: for-await is invalid inside a synchronous generator. */
export function guardedAwaits(projectDir: string, guarded: ReadonlyMap<string, string[]>): RolldownPlugin {
  const app = createRequire(path.join(projectDir, 'package.json'));
  return {
    name: 'nn-guarded-awaits',
    transform: {
      filter: { code: /\bawait\b/ },
      async handler(code, id) {
        if (!guarded.has(id)) return null;
        const babel = app('next/dist/compiled/babel/core') as Babel;
        const env = app('next/dist/compiled/babel/preset-env').default;
        const result = await babel.transformAsync(code, {
          filename: id, cwd: projectDir, babelrc: false, configFile: false, sourceMaps: true, sourceType: 'unambiguous',
          parserOpts: { plugins: ['decorators-legacy', ...(PARSER_PLUGINS[path.extname(id)] ?? ['jsx'])] },
          // Keep the modern syntax supported by Rolldown regardless of the developer's Node and browser targets.
          presets: [[env, { targets: { node: '24' }, ignoreBrowserslistConfig: true, modules: false,
            include: ['transform-async-generator-functions', 'transform-async-to-generator'] }]],
        });
        return result?.code ? { code: result.code, map: result.map } : null;
      },
    },
  };
}
