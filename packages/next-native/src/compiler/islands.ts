// islands.js: the runtime (prelude, native modules, reconciler) and the client modules, built by Rolldown
//. The entry is generated in memory on every build. Release builds split it so that JS grows
// with the screens shown: islands.js holds the runtime and the registry, and every client module (and every library
// that chunks share) is a chunk under islands/ that evaluates when an island first needs it (runtime/chunks.js). Dev
// watch builds go through Rolldown's dev engine instead and push React Fast Refresh patches (islands-dev.ts).
//
// DOM fallback (SPEC §12): `foo.native.tsx` replaces `foo.tsx`, config `aliases` replace imports, and a client module
// that needs a DOM ("use web", config `dom.web`, or found by the DOM scan of dom.ts) becomes a proxy rendering a web
// island; its real code goes into the web islands bundle (web-islands.ts) instead.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { build, type InputOptions, type OutputChunk, type PluginContext, type RolldownPlugin } from 'rolldown';
import { chunkExports } from './chunk-exports.ts';
import { requiredCalls } from './required-calls.ts';
import { bindings, type Node } from './bindings.ts';
import { parseSync, transform, transformSync } from 'rolldown/utils';
import { parseAst } from 'rolldown/parseAst';
import { barrelImports } from './barrels.ts';
import { liftCode, liftedComponents } from './island-lift.ts';
import { baseUiPrefixes, baseUiShims } from './base-ui.ts';
import { radixShims } from './radix.ts';
import { uiSdkPrefixes, uiSdkRealCore, uiSdkShims } from './ui-sdk.ts';
import { reactAriaShims } from './react-aria.ts';
import { discoverClientModules, hasUseWeb, isNativeCopy, keyPath, keyToFile, moduleKey, nativeCopyId, nativeVariant } from './client-modules.ts';
import { readClientManifests, stripModuleSuffix } from './module-map.ts';
import { readConfig } from './config.ts';
import { prerenderedScripts } from './next-output.ts';
import { slotNames } from './routing.ts';
import { cssImports } from './css-imports.ts';
import { clientHints, compatibilityHints, webFix, type Hint } from './compatibility-hints.ts';
import { resolvePackageDir } from './native-packages.ts';
import { moduleRules, packageMatches } from './module-rules.ts';
import { browserGlobals, browserPackage, warnUnmatchedBrowser } from './instrumentation.ts';
import { WEB_RULE, describeFinding, displayId, topLevelAwaitIds, topLevelAwaitStubs, rechartsBrowser, DOCUMENT_MEMBERS, DOM_INTERFACES, NODE_CONSTANTS, STAND_INS, domFindings, domInstanceofChecks, documentLiteGuards, domScan, runtimeSheetText, axiosBrowserEnv, runtimeSheetGuards, downloadLinks, isoLayoutEffects, matchesEntry, newScan, scanRendered, STAR, starNames, type DomFinding, type DomScan } from './dom.ts';
import { clientEnv, moduleRoot, nextConfig, nextVersion } from './next-config.ts';
import { nextImageLoader } from './next-image.ts';
import { staticImages } from './static-images.ts';
import { platformHints } from './platform-hint.ts';
import { turbopackAliases, turbopackRules } from './turbopack-rules.ts';
import { nextFont } from './next-font.ts';
import { contextImports } from './context-imports.ts';
import { ALIAS_PROBE, projectPaths } from './tsconfig-paths.ts';
import { nextClientOptions } from './next-client-options.ts';
import { contextIds } from './context-ids.ts';
import { appBabel, guardedAwaits } from './app-babel.ts';
import { reactCompiler, reactCompilerSummary, type ReactCompilerSummary } from './react-compiler.ts';
import { exportNames, hasServerActions, serverActions } from './server-actions.ts';
import { expandedExports, summarize } from './dom-exports.ts';
import { keptWebApis, serverScriptCode, webApiPruning, webAudioMark } from './web-apis.ts';
import { packageImports } from './package-name.ts';

/**
 * How islands.js loads the client modules (and the Server Actions client, actions.js):
 *   eager  imports them all up front, in one file (dev: Fast Refresh patches the whole module graph)
 *   lazy   one file; a module evaluates on its first use (Rolldown wraps a `require()`d ES module in an initializer)
 *   split  a chunk file per module (release default); the first use loads and evaluates it
 */
export type IslandsLoading = 'eager' | 'lazy' | 'split';

export interface IslandsOptions {
  projectDir: string;
  /** The modules of instrumentation-client's import graph (instrumentationScope; buildIslands fills it): they see a
   *  browser window and document (instrumentation.ts). */
  browserScope?: ReadonlySet<string>;
  /** Where Next's module paths start (next-config.ts `moduleRoot`); buildIslands resolves it when absent. */
  moduleRoot?: string;
  /** The entry file; a split build writes its chunks to the directory of the same name without `.js`. */
  outFile: string;
  mode: 'release' | 'dev';
  /** release only (dev is always `eager`); default `split` */
  loading?: Exclude<IslandsLoading, 'eager'>;
  /** dev only: keep building until close(); a full bundle → `onRebuild`, an edit → `onPatch` */
  watch?: boolean;
  onRebuild?: (r: { ok: boolean; ms: number; error?: string; modules?: string[] }) => void;
  onPatch?: (p: IslandsPatch) => void;
  /** dev: new client modules went to the shells as a patch (`onPatch`), no new bundle */
  onPatched?: (r: { ms: number; modules: string[] }) => void;
  /** dev: what the web islands page carries besides its modules (`webDeps`) changed: next dev compiled a route */
  onWebDeps?: () => void;
  /** dev: a save of an .env file changed what client code inlines (`env`): the islands build again with it; the web
   *  islands page is the caller's (cli/dev/companion.ts builds it again) */
  onEnvChange?: (names: string[]) => void;
  /** dev: the first DOM scan's web islands, before the dev engine's first bundle (cli/dev/companion.ts builds the web
   *  islands page meanwhile, not after the bundle; dev-island-latency) */
  onWeb?: (r: Pick<IslandsResult, 'web' | 'webDeps'>) => void;
  /** the shell: `@next-native/core/platform` and, on Android, the `android` resolve condition first (default `ios`) */
  platform?: 'ios' | 'android';
  /**
   * Release split builds of an app updated by deployment (iOS): what changes with
   * every deployment is data the shell hands to JS (`__nnHost.deployment()`: the registry, the Flight id map, the
   * Server Action ids), not code: islands.js has no registry or id map, Server Actions are referenced by key, and shared
   * chunks have no hash in their names. A server-only change then leaves every JS file as it was.
   */
  deployment?: boolean;
  /** Next's compile hook runs before static generation. publishPrerenders fills the evidence chunk later. */
  deferScripts?: boolean;
  /** `process.env.NEXT_PUBLIC_*` & next.config `env` as Next inlines them (next-config.ts clientEnv; buildIslands sets it) */
  env?: Record<string, string>;
  /** dev: a session that starts from the last session's bundle starts its engine once this settles (islands-dev.ts) */
  startAfter?: Promise<unknown>;
  /** dev: each module a build parsed (the DOM scan's and the engine's: the companion counts distinct ids for the shells'
   *  `Building your app… 35 s · 1,204 modules` while a big app's first build runs; dev-first-build-wait) */
  onModule?: (id: string) => void;
}
/**
 * A client module that renders in a web island; `reason`: "use web", "config" (dom.web) or "auto" (the DOM scan),
 * `why`: what the manifest, the dev overlay and the agent tree show ("auto: app/x.tsx → chart.js uses document.…").
 */
export interface WebIslandModule {
  key: string; file: string; reason: 'use web' | 'config' | 'recorded' | 'auto' | 'on error'; why: string;
  /** the exports that render in web islands when only some do (dom-exports.ts); the others stay native */
  exports?: string[];
}
/**
 * What else the web islands page carries (web-islands.ts), lazily: the modules whose components a native island renders
 * into a web island (`deps`: registry-style key → file; `locals`: a module's top-level components it does not export,
 * by file) and the client modules server children can hold (`client`).
 */
export interface WebDeps {
  deps: Record<string, { file: string; exports: string[] }>; locals: Record<string, string[]>; client: Record<string, string>;
  /** components that render in a web island because they give it a render function (island-lift.ts), as the CLI notes them */
  lifted?: string[];
}
export interface IslandsResult {
  ok: boolean;
  /** all files written (entry + chunks) */
  bytes: number;
  ms: number;
  modules: string[];
  /** This entry runs instrumentation-client even if the first page has no islands. */
  instrumentation?: boolean;
  /** A server-only document may need the stylesheet reader at boot. */
  serverStyles?: boolean;
  /** split builds: chunk files relative to the entry's directory, with their size and the modules they hold */
  chunks?: { file: string; bytes: number; modules: string[] }[];
  /** `deployment` builds: registry key -> its chunk (relative to the entry's directory), for the manifest */
  registry?: Record<string, string>;
  /** client modules replaced by web island proxies */
  web: WebIslandModule[];
  /** the client modules that are, or import (at any depth), a web island: registry keys (`webPages`) */
  webNear?: string[];
  /** what web islands may be given besides their own modules (empty without web islands) */
  webDeps?: WebDeps;
  /** split builds: the Web APIs left out because no bundled code names them (web-apis.ts; their chunks are stubs) */
  webApisLeftOut?: string[];
  /** DOM-dependent modules the islands reach (auto fallbacks, or warnings when dom.fallback is "off") */
  dom: DomFinding[];
  /** the files kept native whose effects are guarded (effectGuards; app-relative or package paths) → the DOM uses only
   *  their effects reach */
  guarded?: Record<string, string[]>;
  /** what the React Compiler did (null: it is off; react-compiler.ts) */
  reactCompiler?: ReactCompilerSummary | null;
  error?: string;
  /** release: "use client" files no route renders (no client-reference manifest names them, no rendered module imports
   *  them), left out because the build failed with them (`leftOutError`: that failure) */
  leftOut?: string[];
  leftOutError?: string;
  /** watch: brings outFile up to date with the patches sent since the last full build */
  latest?: () => Promise<void>;
  /** watch: the bundle's bytes (after `latest`): the last session's while the engine's first build runs (islands-dev.ts) */
  read?: () => Buffer;
  /** watch: a client module a shell's screen needs and its bundle lacks (a Flight id, "[project]/… [app-client] …"):
   *  waits for the rebuild that adds it (next dev's manifests name it), then says whether the bundle has it now */
  ensure?: (id: string) => Promise<IslandsEnsure>;
  close?: () => Promise<void>;
}
/** `present`: the bundle now has the module (the shell reloads its islands); else `error`: why it will not come. */
/** `patch`: the module came as a patch (dev/hot.js adds it to the running registry), not with a new bundle */
export interface IslandsEnsure { present: boolean; error?: string; patch?: boolean }
/** A React Fast Refresh update: Rolldown module ids of the changed files and the code that registers them. */
/** `map`: the patch's source map (dev bundles carry one: the companion maps forwarded error frames with it) */
export interface IslandsPatch { modules: string[]; code: string; ms: number; map?: string }

const RUNTIME = fileURLToPath(new URL('../runtime/', import.meta.url));
const runtime = (p: string) => path.join(RUNTIME, p);
/** Next's entry points by both specifiers: `next/navigation` and `next/navigation.js` (nuqs imports the file). */
export const withJs = (aliases: Record<string, string>) => Object.fromEntries(Object.entries(aliases).flatMap(([k, v]) => [[k, v], [`${k}.js`, v]]));
export const ENTRY = '\0nn-islands-entry';
const ENTRY_NAME = 'islands';
// Release output is ASCII: JavaScriptCore keeps a script's source as Latin-1 when it can and as UTF-16 otherwise,
// so one "…" in a string literal would double the memory its whole chunk's source takes.
const MINIFY = { compress: true, mangle: true, codegen: { asciiOnly: true } };
// a runtime module that evaluates on first use (the web APIs installed on first access, web/index.js)
const LAZY_REQUIRE = /\brequire\("(\.\.?\/[^"]+\.js)"\)/g;
const SOURCE = /\.(tsx|ts|jsx|js|mjs)$/;
const NODE_MODULES = `${path.sep}node_modules${path.sep}`;
// the `document` members islands provide without a DOM (runtime/web/document.js; dom.ts does not count them)
// `__dirname` / `__filename` as Next's client builds mock them (webpack's `node: { __dirname: 'mock' }`, which Next sets
// for Rspack to match: next/dist/build/webpack-config.js): ncc-compiled modules read `__dirname + "/"` when they load
// (next/dist/compiled/web-vitals: `useReportWebVitals` threw ReferenceError and blanked its island; next-docs-feature-audit)
export const NODE_PATH_MOCKS = { __dirname: '"/"', __filename: '"/index.js"' };
// what Next's client bundles answer for these (env-probe-sweep, Chrome 157 vs islands): `process.browser` is `true`
// (next/dist/build/define-env.js `'process.browser': isClient`), `global` is the global object (Turbopack / webpack
// provide it): natively `process.browser` was undefined (a library's server branch) and a bare `global` threw
// ReferenceError where Chrome's ran (react-router's turbo-stream decode, ExcelJS in MUI X)
export const NEXT_CLIENT_GLOBALS = { 'process.browser': 'true', global: 'globalThis' };

const DOCUMENT_LITE = Object.fromEntries([
  // through the global object too (typeof-document-libraries: @tanstack/query-core's focusManager reads
  // `globalThis.document?.visibilityState`, so every query counted the app as focused while it was in the background)
  ...DOCUMENT_MEMBERS.flatMap((m) => ['', 'window.', 'globalThis.', 'self.'].map((o) => [`${o}document.${m}`, `__nnDocument.${m}`])),
  ...Object.entries(NODE_CONSTANTS).map(([k, v]) => [`Node.${k}`, String(v)]),
  // the DOM interface objects are globals for `instanceof` (runtime/web/index.js), not for feature tests: `typeof X` is
  // "undefined" at run time but not a constant, so the DOM code it guards stays in the bundle for the DOM scan (Emotion's
  // `typeof HTMLElement !== 'undefined' ? createCache() : null`: folded, @emotion/cache left the build, MUI ran natively
  // with a null cache)
  ...DOM_INTERFACES.map((name) => [`typeof ${name}`, 'typeof __nnNoDom']),
  // DOMParser natively is a stand-in a bare `new DOMParser()` reaches (a library's module-scope parser loads), not a
  // global: a feature test (`typeof DOMParser`, `window.DOMParser`) keeps its no-DOM path (dom.ts STAND_INS; scanRendered
  // reads the renames back, so the scan sees the source's guard)
  ...STAND_INS.flatMap((name) => [[`typeof ${name}`, `typeof __nnNo${name}`], [name, `__nn${name}`]])]);
// Release: a bare `document` beyond those members reads the global `__nnNoDocument`, which throws next-native's own DOM
// gap error (runtime/safety-net.js), as dev's DOM trap does: the safety net's first signal, where the engine's
// ReferenceError was. `window.document` / `globalThis.document` stay undefined (feature checks), as `typeof document`
// stays "undefined"; a local `document` is left alone. The DOM scan reads it as `document` (dom.ts scanRendered).
const NO_DOCUMENT = { document: '__nnNoDocument' };
// the runtime's own dependencies are known to work without a DOM
const SCAN_SKIP = /[\\/]node_modules[\\/](react|react-reconciler|scheduler|next)[\\/]/;

/** The module root registry keys are relative to (set by buildIslands; the project itself for direct callers). */
export const keyRoot = (o: IslandsOptions) => o.moduleRoot ?? fs.realpathSync(o.projectDir);

/** Chunk name of a runtime module: "next-native/web/url" for runtime/web/url.js (`/` on Windows too: the shells load
 *  `islands/<name>.js` by that name). */
export const runtimeChunk = (file: string, runtimeDir = RUNTIME, p: Pick<typeof path, 'relative' | 'sep'> = path) =>
  'next-native/' + p.relative(runtimeDir, file).split(p.sep).join('/').replace(/\.js$/, '');

/** Runtime modules that other runtime modules `require()`: chunk name → file. */
function lazyRuntimeModules(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fs.readdirSync(RUNTIME, { recursive: true, encoding: 'utf8' })) {
    if (!f.endsWith('.js') || /^dev[\\/]/.test(f)) continue; // (readdirSync's names use \ on Windows)
    for (const [, rel] of fs.readFileSync(runtime(f), 'utf8').matchAll(LAZY_REQUIRE)) {
      const file = path.resolve(path.dirname(runtime(f)), rel);
      out[runtimeChunk(file)] = file;
    }
  }
  return out;
}

/** Split builds: a runtime module's `require()` of another one loads that module's chunk, as client modules do. */
function requireRuntimeChunks(chunkDir: string): RolldownPlugin {
  return {
    name: 'nn-runtime-chunks',
    transform(code, id) {
      if (!id.startsWith(RUNTIME) || !code.includes('require("')) return null;
      return code.replace(LAZY_REQUIRE, (_, rel: string) =>
        `__nnRequire(${JSON.stringify(`${chunkDir}/${runtimeChunk(path.resolve(path.dirname(id), rel))}.js`)})`);
    },
  };
}

/**
 * Chunk names of client modules: their paths with every character outside `A-Z a-z 0-9 _ . / -` as `_`, made unique
 * (ignoring case, for case-insensitive disks). Rolldown would otherwise rewrite `[slug]`, pnpm's `+`, `#`, `%`… in the
 * file it writes, and the loader's path would not match it.
 */
export function chunkNames(paths: string[]) {
  const used = new Set<string>();
  return paths.map((p) => {
    const safe = p.replace(/[^A-Za-z0-9_./-]/g, '_');
    let name = safe;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${safe}_${i}`;
    used.add(name.toLowerCase());
    return name;
  });
}

/**
 * The entry: runtime, then a loader per client module under its registry key (relative to `root`, the module root).
 * `devImports` load right after the prelude. `chunks` (split): Rolldown entry name → source file of each lazily loaded
 * module (client modules, the Server Actions client and the runtime's lazily required modules); a client module's
 * chunk is named by its path in the project ("app/x.tsx"), or from the module root when it is outside the project.
 */
export function islandsEntry(projectDir: string, root: string, mode: IslandsOptions['mode'], devImports: string[] = [],
  loading: IslandsLoading = 'eager', chunkDir = ENTRY_NAME, deployment = false, modulesFrom?: string, onlyReferenced = false) {
  const { modules, idMap, unreferenced } = discoverClientModules(projectDir, root, mode, onlyReferenced);
  const data = deployment && loading === 'split';
  const actions = withActions(projectDir, mode);
  const names = chunkNames(modules.map((m) => keyPath(projectDir, root, m.key)));
  const lazy = [...modules.map((m, i) => ({ name: names[i], file: m.file })),
    ...(actions ? [{ name: runtimeChunk(runtime('actions.js')), file: runtime('actions.js') }] : [])];
  const loader = ({ name, file }: { name: string; file: string }, i: number) => ({
    eager: `() => m${i}`,
    lazy: `once(() => require(${JSON.stringify(file)}))`,
    split: `() => __nnRequire(${JSON.stringify(`${chunkDir}/${name}.js`)})`,
  })[loading];
  // dev registries hold the app's own client modules: Base UI client references resolve by directory (base-ui.ts),
  // UI SDK's by entry file (ui-sdk.ts)
  const prefixes = mode === 'dev' ? [...baseUiPrefixes(projectDir, root), ...uiSdkPrefixes(projectDir, root)] : [];
  if (prefixes.length) {
    const { web, unshim } = readConfig(projectDir).dom;
    const raw = moduleRules(projectDir, [...web, ...unshim]);
    for (let i = prefixes.length - 1; i >= 0; i--) if (raw(keyToFile(root, prefixes[i].prefix))) prefixes.splice(i, 1);
  }
  const shimFiles = [...new Set(prefixes.map((p) => p.file))];
  const instrumentation = instrumentationClient(projectDir);
  const hasScripts = mode === 'release' && modules.some(({ file }) => !file.includes('/node_modules/') &&
    fs.existsSync(file) && /<script[\s>]/.test(fs.readFileSync(file, 'utf8')));
  const scriptFile = hasScripts && deployment ? scriptChunk(chunkDir) : null;
  const scripts = hasScripts && !scriptFile ? prerenderedScripts(projectDir) : {};
  const lines = [
    `import ${JSON.stringify(runtime('prelude.js'))};`,
    `import ${JSON.stringify(runtime('contexts.js'))};`, // before any module creates a context (context-ids.ts)
    // dev: the DOM trap, and React DOM's event-prop warnings + the events native never fires (dev/event-props.js)
    ...(mode === 'dev' ? [`import ${JSON.stringify(runtime('dev/dom-trap.js'))};`, `import ${JSON.stringify(runtime('dev/event-props.js'))};`] : []),
    ...devImports.map((file) => `import ${JSON.stringify(file)};`),
    `import ${JSON.stringify(runtime('modules.js'))};`,
    `import ${JSON.stringify(runtime('web/index.js'))};`,
    `import { startRuntime } from ${JSON.stringify(runtime('islands.js'))};`,
    ...(actions ? [`import { startActions } from ${JSON.stringify(runtime('server-refs.js'))};`] : []),
    // dev's engine (`modulesFrom`, islands-dev.ts): the client modules come from a real module of their loaders, at their
    // place in the order; the Server Actions client stays here
    ...(modulesFrom ? [`import { added as $nnModules } from ${JSON.stringify(modulesFrom)};`] : []),
    ...(loading === 'eager' ? lazy.map((m, i) => (modulesFrom && i < modules.length ? '' : `import * as m${i} from ${JSON.stringify(m.file)};`)) : []),
    ...shimFiles.map((file, i) => `import * as s${i} from ${JSON.stringify(file)};`),
    ...(loading === 'lazy' ? ['const once = (load, m) => () => (m ??= load());'] : []),
    ...(data ? [
      // the deployment's registry (key -> chunk) and Flight id map, from the shell (NNBundle): data, not code
      'const deployment = __nnHost.deployment();',
      'const registry = { modules: {}, idMap: deployment.idMap, prefixes: [] };',
      'for (const key in deployment.registry) registry.modules[key] = () => __nnRequire(deployment.registry[key]);',
    ] : [
      'const registry = {',
      '  modules: {',
      ...(modulesFrom ? ['    ...$nnModules,'] : modules.map((m, i) => `    ${JSON.stringify(m.key)}: ${loader(lazy[i], i)},`)),
      '  },',
      `  idMap: ${JSON.stringify(idMap)},`,
      `  prefixes: [${prefixes.map((p) => `[${JSON.stringify(p.prefix)}, () => s${shimFiles.indexOf(p.file)}]`).join(', ')}],`,
      '};',
    ]),
    ...(actions ? [`startActions(registry, ${loader(lazy.at(-1)!, lazy.length - 1)});`] : []),
    // instrumentation-client.js (Next: after the document loads, before hydration): before the runtime mounts an island;
    // a throw while it loads is logged and the islands still start (runtime/web/location.js calls its onRouterTransitionStart)
    ...(instrumentation ? [`try { globalThis.__nnInstrumentation = require(${JSON.stringify(instrumentation)}); } catch (e) { console.error("next-native: instrumentation-client threw while loading:", e); }`] : []),
    ...(scriptFile ? [`registry.scripts = __nnHost.loadScript(${JSON.stringify(scriptFile)});`] : []),
    ...(Object.keys(scripts).length ? [`registry.scripts = ${JSON.stringify(scripts)};`] : []),
    'startRuntime(registry);',
  ];
  const chunks = loading === 'split' ? { ...lazyRuntimeModules(), ...Object.fromEntries(lazy.map((m) => [m.name, m.file])) } : {};
  const chunkOf = loading === 'split' ? Object.fromEntries(modules.map((m, i) => [m.key, `${chunkDir}/${names[i]}.js`])) : undefined;
  return { code: (modulesFrom ? lines.filter((l) => l !== '') : lines).join('\n'), modules: modules.map((m) => m.key), registry: modules, actions, chunks, chunkOf, unreferenced, instrumentation, scriptFile };
}

/** Whether the islands carry the Server Actions client (actions.js, React's Flight client): when the app has "use
 *  server" code, and always in dev, where a first action added mid-session comes in as a patch that imports it. */
const withActions = (projectDir: string, mode: IslandsOptions['mode']) => mode === 'dev' || hasServerActions(projectDir);

/** The modules of instrumentation-client's import graph (absolute ids), for browserGlobals: the file alone through the
 *  islands build's resolution and transforms, not written (the app's own modules and packages; not the runtime's, not
 *  React's or Next's). Built
 *  once per build / dev session: a package the file starts importing mid-session gets the browser window at the next
 *  `dev` start. */
export async function instrumentationScope(o: IslandsOptions): Promise<Set<string>> {
  const file = instrumentationClient(o.projectDir);
  if (!file) return new Set();
  try {
    // every module loaded, not the chunk's moduleIds: those tree-shaking keeps (a dropped one is still transformed)
    const ids: string[] = [];
    const record: RolldownPlugin = { name: 'nn-instrumentation-scope', transform: { handler(_code, id) { ids.push(id); return null; } } };
    const input = islandsInput({ ...o, browserScope: new Set(), onModule: undefined }, `import ${JSON.stringify(file)};`, [record], false, { ...webState(), scanning: true });
    await build({ ...input, output: { format: 'esm', codeSplitting: false, minify: false }, write: false });
    // not React, the reconciler, the scheduler and Next (SCAN_SKIP): the runtime loads them before the web globals
    return new Set(ids.filter((id) => !id.startsWith('\0') && id !== ENTRY && !id.startsWith(RUNTIME) && !SCAN_SKIP.test(id)).map((id) => id.replace(/\?.*$/, '')));
  } catch {
    return new Set(); // the islands build reports the error
  }
}

/** The app's instrumentation-client file (Next: `instrumentation-client.js|ts` in the project's root or its `src`). */
export function instrumentationClient(projectDir: string): string | null {
  for (const dir of [projectDir, path.join(projectDir, 'src')])
    for (const ext of ['ts', 'js', 'tsx', 'jsx', 'mjs']) {
      const f = path.join(dir, `instrumentation-client.${ext}`);
      if (fs.existsSync(f)) return f;
    }
  return null;
}

/** Next's own build of React's Flight client (the same React as the server's payloads). */
function flightClient(projectDir: string, dev: boolean) {
  const next = path.dirname(createRequire(path.join(projectDir, 'package.json')).resolve('next/package.json'));
  return path.join(next, 'dist/compiled/react-server-dom-turbopack/cjs', `react-server-dom-turbopack-client.browser.${dev ? 'development' : 'production'}.js`);
}

/** Web island bookkeeping of one build: `auto` files to proxy (-> the exports to proxy, null: all), what was proxied
 *  (file -> reason), the DOM scan. */
export interface WebState {
  auto: Map<string, string[] | null>; proxied: Map<string, WebIslandModule['reason']>; scan: DomScan;
  /** the DOM scan's build (withDomFallback's first): its rendered code is scanned again, so dev-only rewrites stay out */
  scanning?: boolean;
  /** module id → what it tags for web islands (webTags) */
  tags: Map<string, WebTag[]>;
  /** keys of package client modules the DOM scan says need a DOM as a whole: they render natively and become their web
   *  island when they throw (runtime/islands.js `IslandBoundary`, through `next-native:web-fallback`) */
  fallback: string[];
  /** module id → the DOM uses only its effects reach (dom.ts DomScan.guarded): its `react` has guarded effect hooks */
  guarded: Map<string, string[]>;
  /** modules with a top-level await, stubbed (dom.ts topLevelAwaitStubs; withDomFallback) */
  tla?: Set<string>;
  /** keys of the client modules the web islands page has (its islands, what native islands give them, the client
   *  modules of their routes): one that fails natively can re-mount as its web island (runtime/safety-net.js) */
  available?: string[];
  hints?: Hint[];
}
export const webState = (auto: Iterable<string | [string, string[] | null]> = [], findings = false, tags: Map<string, WebTag[]> = new Map(),
  fallback: string[] = [], guarded: Map<string, string[]> = new Map()): WebState => ({
  auto: new Map([...auto].map((a) => (typeof a === 'string' ? [a, null] : a))), proxied: new Map(), scan: newScan(findings), tags, fallback, guarded,
});
const EFFECT_GUARD = '\0nn-effect-guard:';
/** `react` of the modules whose components reach the DOM only from their effects (WebState.guarded): React with
 *  useEffect / useLayoutEffect / useInsertionEffect that stop a callback at a known DOM gap (runtime/effect-guard.js). */
function effectGuards(root: string, guarded: Map<string, string[]>): RolldownPlugin {
  return {
    name: 'nn-effect-guards',
    resolveId: (source, importer) => (source === 'react' && importer && guarded.has(importer) ? EFFECT_GUARD + importer : null),
    load(id) {
      if (!id.startsWith(EFFECT_GUARD)) return null;
      const file = id.slice(EFFECT_GUARD.length);
      const args = `${JSON.stringify(displayId(root, file.replace(/\?.*$/, '')))}, ${JSON.stringify((guarded.get(file) ?? []).join(', '))}`;
      return [`import * as R from "react";`, `import { guardEffect } from ${JSON.stringify(runtime('effect-guard.js'))};`, `export * from "react";`,
        ...['useEffect', 'useLayoutEffect', 'useInsertionEffect'].map((h) => `export const ${h} = guardEffect(R.${h}, ${args});`),
        `export default { ...R, useEffect, useLayoutEffect, useInsertionEffect };`].join('\n');
    },
  };
}
const FALLBACK = 'next-native:web-fallback';

/** A binding a module renders into a web island (`Button`, `motion.div`, a local `LogoImage`) and where the web islands
 *  page finds its own copy: the module's key and export (a dotted path for a member). */
export interface WebTag {
  local: string; key: string; export: string;
  /** the module's own component renders in a web island (it gives a render function to one: island-lift.ts) */
  lift?: { via: string; prop: string };
}
const LOCAL_EXPORT = '__nnLocal$';
// runtime shims whose package the web islands page imports itself (by the app's specifier)
const WEB_PACKAGES = [/[\\/]shims[\\/]motion\.js$/];

/**
 * After the scan: the modules that render a web island (they import one) tag the components they render (JSX element
 * types: imports and the module's own top-level components), so that their elements given to a web island cross as
 * {module, export} of the web islands page's copy (runtime/web-proxy.js). Web islands, the runtime's other shims and
 * React/Next stay out.
 */
export function webTags(scan: DomScan, web: Set<string>, keys: string, split: Map<string, string[] | null> = new Map()): { tags: Map<string, WebTag[]>; deps: WebDeps } {
  const tags = new Map<string, WebTag[]>();
  const deps: WebDeps = { deps: {}, locals: {}, client: {} };
  // only a value the module exports by name (a type imported without `type` must stay a type)
  const known = new Map<string, string[]>();
  const names = (file: string) => { try { return [...exportNames(fs.readFileSync(file, 'utf8'), file), ...starNames(scan, file)]; } catch { return []; } };
  const exports = (file: string, name: string) => name === '*' || (known.get(file) ?? known.set(file, names(file)).get(file)!).includes(name);
  const dep_ = (key: string, file: string, exported: string) => {
    const d = (deps.deps[key] ??= { file, exports: [] });
    const name = exported.split('.')[0];
    if (!d.exports.includes(name)) d.exports.push(name);
  };
  const webFile = (f: string) => { const o = f.replace(/\.native(\.\w+)$/, '$1'); return o !== f && fs.existsSync(o) ? o : f; };
  const { renders } = forwarding(scan, web);
  for (const [id, imported] of scan.graph) {
    if (id.startsWith('\0') || web.has(id) || !(imported.some((d) => web.has(d)) || renders(id))) continue;
    const summary = scan.summaries.get(id), resolved = scan.resolved.get(id), names = scan.jsx.get(id);
    if (!summary || summary.opaque || !resolved || !names) continue;
    const own: WebTag[] = [];
    const ownKey = moduleKey(keys, webFile(id));
    for (const name of names) {
      const [base, ...member] = name.split('.');
      const imp = summary.imports.get(base);
      if (imp) {
        const dep = resolved.get(imp[0]);
        if (!dep || web.has(dep) || dep.startsWith('\0') || SCAN_SKIP.test(dep)) continue;
        const exported = [...(imp[1] === '*' ? [] : [imp[1]]), ...member].join('.');
        if (!exported) continue;
        if (dep.startsWith(RUNTIME)) {
          if (!WEB_PACKAGES.some((re) => re.test(dep)) || imp[0].startsWith('.')) continue;
          dep_(imp[0], imp[0], exported); // the package itself, by the app's specifier
          own.push({ local: name, key: imp[0], export: exported });
          continue;
        }
        if (!SOURCE.test(dep) || !exports(dep, imp[1])) continue;
        const file = webFile(dep), key = moduleKey(keys, file);
        dep_(key, file, exported);
        own.push({ local: name, key, export: exported });
      } else if (summary.decls.has(base) && /^[A-Z]/.test(base)) {
        // a component of the module itself: its export, or one the web islands page's copy adds (web-islands.ts)
        const exported = [...summary.exports].find(([, local]) => local === base)?.[0];
        if (!exported) (deps.locals[webFile(id)] ??= []).push(base);
        dep_(ownKey, webFile(id), exported ?? LOCAL_EXPORT + base);
        own.push({ local: name, key: ownKey, export: [exported ?? LOCAL_EXPORT + base, ...member].join('.') });
      }
    }
    // a component giving a render function to a web island renders in it (island-lift.ts), as its web islands page copy
    let source = '';
    try { source = webFile(id) === id && SOURCE.test(id) && !id.includes(NODE_MODULES) ? fs.readFileSync(id, 'utf8') : ''; } catch { /* not a file */ }
    const isWeb = (name: string) => {
      const [base, ...member] = name.split('.');
      const imp = summary.imports.get(base), dep = imp && resolved.get(imp[0]);
      if (!dep || !web.has(dep)) return false;
      const only = split.get(dep);
      return !only || only.includes(imp[1] === '*' ? member[0] : imp[1]);
    };
    for (const l of source ? liftedComponents(source, id, isWeb) : []) {
      const exported = [...summary.exports].find(([, local]) => local === l.component)?.[0];
      if (!exported && !(deps.locals[id] ??= []).includes(l.component)) deps.locals[id].push(l.component);
      dep_(ownKey, id, exported ?? LOCAL_EXPORT + l.component);
      own.push({ local: l.component, key: ownKey, export: exported ?? LOCAL_EXPORT + l.component, lift: { via: l.via, prop: l.prop } });
      (deps.lifted ??= []).push(`${ownKey.replace(/^\[project\]\//, '')} ${l.component}: gives a render function to <${l.via}${l.prop === 'children' ? '>' : ` ${l.prop}>`}`);
    }
    if (own.length) tags.set(id, own);
  }
  return { tags, deps };
}

/** A component module that can render what it is given: it names `children` or spreads props into an element
 *  (shadcn's `<AccordionPrimitive.Root {...props} />`); a chart that takes data does not. */
const takesChildren = (file: string) => { try { return /\bchildren\b|\{\s*\.\.\.[\w$]+\s*\}/.test(fs.readFileSync(file, 'utf8')); } catch { return true; } };

/** The web islands and the app components that pass what they are given on to one, at any depth (Vela's
 *  `<RegistrationCard>{children}</RegistrationCard>` around its `StepTransition`): a module that takes children or
 *  spreads props and renders an import leading to one. `renders(id)`: module `id` renders such an import, so its
 *  elements may reach the web island as children (webTags). An import is followed by its export through barrels (`export
 *  *`, `export { X } from`), so importing another export of a barrel (its `Field`) does not count. */
function forwarding(scan: DomScan, web: Set<string>): { into: Set<string>; renders: (id: string) => boolean } {
  const into = new Set(web);
  const names = new Map<string, string[] | null>();
  const has = (file: string, name: string) => {
    if (!names.has(file)) {
      let n = expandedExports(file, (m) => scan.summaries.get(m) ?? null, (m, spec) => scan.resolved.get(m)?.get(spec) ?? null, true);
      if (!n && !file.startsWith('\0')) try { const code = fs.readFileSync(file.replace(/\?.*$/, ''), 'utf8'); n = STAR.test(code) ? null : exportNames(code, file); } catch { /* not a file */ }
      names.set(file, n);
    }
    const n = names.get(file);
    return !n || n.includes(name);
  };
  // (`star`: reached through an `export *`, which brings the name only from the module that has it)
  const leads = (file: string, name: string, seen: Set<string>, star = false): boolean => {
    if (star && name !== '*' && !has(file, name)) return false;
    if (into.has(file)) return true;
    if (name === '*' || seen.has(file + '\n' + name)) return false;
    seen.add(file + '\n' + name);
    const s = scan.summaries.get(file), r = scan.resolved.get(file);
    if (!s || !r) return false;
    const via = (spec: string, n: string) => { const t = r.get(spec); return !!t && leads(t, n, seen); };
    const e = s.exports.get(name);
    if (Array.isArray(e)) return via(e[0], e[1]);
    if (typeof e === 'string') { const imp = s.imports.get(e); return !!imp && via(imp[0], imp[1]); } // import { X }; export { X }
    return name !== 'default' && s.stars.some((spec) => { const t = r.get(spec); return !!t && leads(t, name, seen, true); });
  };
  const renders = (id: string) => {
    const s = scan.summaries.get(id), r = scan.resolved.get(id);
    return !!s && !!r && (scan.jsx.get(id) ?? []).some((jsx) => {
      const [base, member] = jsx.split('.');
      const imp = s.imports.get(base), dep = imp && r.get(imp[0]);
      if (!dep) return false;
      const name = imp[1] === '*' ? member : imp[1];
      return name ? leads(dep, name, new Set()) : into.has(dep);
    });
  };
  const children = new Map<string, boolean>();
  const passes = (f: string) => children.get(f) ?? children.set(f, takesChildren(f.replace(/\?.*$/, ''))).get(f)!;
  for (let grew = true; grew;) {
    grew = false;
    for (const id of scan.summaries.keys()) {
      // (or imports a web island itself: a `dynamic(() => import(...))` / `lazy(...)` one renders as a local name)
      if (into.has(id) || id.startsWith('\0') || id.includes(NODE_MODULES) || !passes(id) || !(renders(id) || (scan.graph.get(id) ?? []).some((d) => web.has(d)))) continue;
      into.add(id);
      grew = true;
    }
  }
  return { into, renders };
}

/** The modules that are, or import (at any depth), one of `web`. */
function reachingWeb(graph: Map<string, string[]>, web: Set<string>): Set<string> {
  const importers = new Map<string, string[]>();
  for (const [id, deps] of graph) for (const d of deps) (importers.get(d) ?? importers.set(d, []).get(d)!).push(id);
  const out = new Set(web);
  for (const id of out) for (const imp of importers.get(id) ?? []) out.add(imp); // a Set iterates what is added
  return out;
}

/** The tags of webTags, appended to the modules that render web islands (after their own code: their bindings are set). */
function webTagging(tags: Map<string, WebTag[]>): RolldownPlugin {
  return {
    name: 'nn-web-tags',
    transform(code, id) {
      const own = tags.get(id);
      if (!own) return null;
      const lifts = own.filter((t) => t.lift);
      const twins = own.filter((t) => !t.lift && !lifts.some((l) => l.local === t.local));
      return (lifts.length ? liftCode(code, id, lifts, runtime('web-proxy.js')) : code)
        + `\n;import { nativeTwin as __nnTwin } from ${JSON.stringify(runtime('web-proxy.js'))};\n`
        + twins.map((t) => `try { __nnTwin(${t.local}, ${JSON.stringify(t.key)}, ${JSON.stringify(t.export)}); } catch {}`).join('\n') + '\n';
    },
  };
}

/** `foo.native.tsx` beside an app module replaces it (for imports from app code and the entry). */
function nativeVariants(root: string, forceWeb: (id: string) => string | undefined): RolldownPlugin {
  return {
    name: 'nn-native-variants',
    async resolveId(source, importer, extra) {
      if (source.startsWith('\0') || importer?.includes(NODE_MODULES)) return null;
      const resolved = await this.resolve(source, importer, { ...extra, skipSelf: true });
      if (!resolved || resolved.external || !resolved.id.startsWith(root + path.sep) || resolved.id.includes(NODE_MODULES)) return resolved;
      const variant = !forceWeb(resolved.id) && nativeVariant(resolved.id);
      return variant ? { ...resolved, id: variant } : resolved;
    },
  };
}

const SPLIT = '\0nn-split:';

/** A proxied module's export names, its `export *`s expanded as the build resolves them (ES rules: no `default` from a
 *  star); a CommonJS module a star reaches gives the names dom-exports.ts cjsExports and Rolldown find in it. */
async function proxiedNames(ctx: PluginContext, file: string): Promise<string[]> {
  const code = fs.readFileSync(file, 'utf8');
  const names = new Set(exportNames(code, file));
  if (!STAR.test(code)) return [...names];
  const seen = new Set([file]);
  const walk = async (id: string, code: string) => {
    const s = summarize(code, id);
    const own = s.opaque ? [...s.cjs ?? [], ...(await ctx.load({ id })).exports.filter((n) => n !== '*')] : s.exports.keys();
    for (const n of own) if (id === file || n !== 'default') names.add(n);
    for (const spec of s.stars) {
      const r = await ctx.resolve(spec, id);
      if (!r || r.external || r.id.startsWith('\0') || seen.has(r.id)) continue;
      seen.add(r.id);
      await walk(r.id, fs.readFileSync(r.id.replace(/\?.*$/, ''), 'utf8'));
    }
  };
  await walk(file, code);
  return [...names];
}

/** Every islands output runs its modules in source order (Rolldown wraps each in an init function): a web island
 *  module's proxy evaluates the module's own code (webProxies), and without it Rolldown let a module run before what it
 *  imports was defined (Edge: `init_workspace_store is not a function` at load, through a cycle of split proxies). */
export const STRICT_ORDER = true;

// Rolldown can leave a separate, unreachable dynamic entry after tree shaking even
// with codeSplitting:false. Retry only that failure, keeping one classic script.
export const splitIife = (error: unknown) => /IIFE are not supported for code-splitting builds/.test(String(error));

/**
 * A client module rendering in a web island becomes a proxy. `root`: the project's real path (app modules); `keys`: the
 * module root. When only some exports need a DOM (`auto` lists them), the module is imported through a split proxy
 * instead: only those exports render as web islands.
 *
 * Every export is the module's own value natively: the proxy loads the module's code in the islands bundle too (its
 * native copy, nativeCopyId; a split proxy's is the file itself) and re-exports it. The only place a web island is
 * chosen is a render: web-proxy.js webModule registers the exports, and an element whose type is one of them renders
 * its WebIsland (`<nn-web>`, RECONCILER_EDITS). No export is sorted by its name or declaration: called, read or
 * constructed natively it is itself (Edge: `makeStringArraySanitizer([...])` and `HEATMAP_PERIODS.some(…)` at other
 * modules' top level; a proxy there ran WebIsland's hooks outside a render). The module's code so runs natively when
 * the bundle loads, as Next runs it on the server for SSR; if it throws there (a DOM it needs at load), its exports are
 * its web islands, as before, with a warning. Given to a web island as a value, an export crosses as the page's copy.
 */
function webProxies(root: string, keys: string, web: WebState, configured: string[], recorded: string[], webOnError: string[]): RolldownPlugin {
  // The module's code evaluates when the proxy does (in ES order: the islands outputs' strictExecutionOrder), through a
  // require() that catches what it throws: a module that reaches a DOM when it is evaluated (react-leaflet's
  // customElements.define at import, a dynamic({ ssr: false }) target) keeps its exports web island proxies, as before.
  const proxy = (id: string, names: string[], islands: string[] | null, star = false, real = nativeCopyId(id)) => {
    const key = JSON.stringify(moduleKey(keys, id));
    const problem = web.hints?.find(h => h.owner.startsWith(displayId(root, id) + '#'))?.reason ?? 'Module initialization failed.';
    return [
      `import { webComponent, webModule, webInitFailure } from ${JSON.stringify(runtime('web-proxy.js'))};`,
      'let __nnReal = null;',
      `try { __nnReal = require(${JSON.stringify(real)}); } catch (e) { webInitFailure(${key}, e, ${JSON.stringify(problem)}); }`,
      // (a CommonJS module's default is its exports object, as an import of it)
      `const __nnOf = (n) => (!__nnReal ? webComponent(${key}, n) : n === "default" && !(n in __nnReal) ? __nnReal : __nnReal[n]);`,
      ...names.map((n) => (n === 'default' ? 'const __nnDefault = __nnOf("default");\nexport default __nnDefault;' : `export const ${n} = __nnOf(${JSON.stringify(n)});`)),
      `if (__nnReal) webModule(${key}, __nnReal, ${JSON.stringify(islands)});`,
      // (a split module's) the names a star brings that the list lacks (a UMD bundle's): the module's own
      ...(star ? [`export * from ${JSON.stringify(real)};`] : []),
    ].join('\n');
  };
  return {
    name: 'nn-web-proxies',
    async resolveId(source, importer, extra) {
      if (source === FALLBACK) return '\0' + FALLBACK;
      if (isNativeCopy(source)) return source;
      if (source.startsWith('\0') || importer?.startsWith(SPLIT)) return null;
      if (![...web.auto.values()].some((e) => e !== null)) return null; // no split module in this build
      const r = await this.resolve(source, importer, { ...extra, skipSelf: true });
      return r && !r.external && web.auto.get(r.id) ? { id: SPLIT + r.id } : r;
    },
    async load(id) {
      if (id === '\0' + FALLBACK) {
        const retry = moduleRules(root, webOnError);
        const available = web.available ?? [];
        const direct = [...web.auto.keys()].filter((f) => f.includes(NODE_MODULES) && web.auto.get(f) === null).map((f) => moduleKey(keys, f)).filter((k) => !web.fallback.includes(k));
        return `export default new Set(${JSON.stringify(web.fallback)});
          export const onWeb = new Set(${JSON.stringify(available)});
          export const webOnError = new Set(${JSON.stringify(available.filter((k) => retry(keyToFile(keys, k))))});
          export const alwaysWeb = new Set(${JSON.stringify(direct)});`;
      }
      if (isNativeCopy(id)) {
        const file = id.replace(/\?.*$/, '');
        // a module with a top-level await cannot run natively (dom.ts topLevelAwaitStubs): its proxy keeps its web islands
        if (web.tla?.has(file)) return `throw new Error(${JSON.stringify(`${path.relative(root, file)} has a top-level await`)});`;
        return fs.readFileSync(file, 'utf8');
      }
      if (id.startsWith(SPLIT)) {
        const file = id.slice(SPLIT.length);
        const names = web.auto.get(file)!;
        web.proxied.set(file, 'auto');
        return proxy(file, await proxiedNames(this, file), names, STAR.test(fs.readFileSync(file, 'utf8')), file);
      }
      if (!SOURCE.test(id) || !id.startsWith(keys + path.sep) || id.includes(NODE_MODULES)) return null;
      const entry = web.auto.has(id) || hasUseWeb(id) ? undefined : configured.find((e) => matchesEntry(root, e, id));
      const reason = web.auto.has(id) ? (web.auto.get(id) ? null : 'auto') : hasUseWeb(id) ? 'use web' : entry !== undefined ? (recorded.includes(entry) ? 'recorded' : 'config') : null;
      // a dev engine reloading a module that left the web islands: its own code now (a split module's stays proxied)
      if (!reason && !web.auto.has(id)) web.proxied.delete(id);
      if (!reason) return null;
      web.proxied.set(id, reason);
      return proxy(id, await proxiedNames(this, id), null);
    },
  };
}

// Node's built-in modules in client code resolve as in Next's browser builds (a fallback): to Next's own polyfills (path, buffer,
// events, util…), and the others (fs, child_process…) to an empty module. Libraries reach them on paths the browser
// never runs (a Node branch of an isomorphic package, Next internals that require gzip-size, which requires fs).
const NODE_POLYFILLS: Record<string, string> = {
  assert: 'assert', buffer: 'buffer', constants: 'constants-browserify', crypto: 'crypto-browserify', domain: 'domain-browser',
  events: 'events', http: 'stream-http', https: 'https-browserify', os: 'os-browserify', path: 'path-browserify', punycode: 'punycode',
  process: 'process', querystring: 'querystring-es3', stream: 'stream-browserify', string_decoder: 'string_decoder', sys: 'util',
  timers: 'timers-browserify', tty: 'tty-browserify', util: 'util', vm: 'vm-browserify', zlib: 'browserify-zlib',
};
const EMPTY_BUILTIN = '\0nn-empty-builtin:';

// Packages that animate or measure DOM nodes every frame, replaced in the islands bundle by a shim that renders their
// elements at rest (runtime/shims): every module of the package resolves to it when imported from outside the package
// (`motion/react`, `motion/react-m`, and server components' deep client references into framer-motion).
// next-themes and sonner too: a Server Component that imports them (a root layout's ThemeProvider, Toaster) makes a
// client reference to the package's own file, which the `next-themes`/`sonner` aliases do not see (as a web island it
// would wrap every page). @vercel/analytics and /speed-insights add a <script> to <head> (a web island: an invisible
// WebView on every screen): the analytics shim sends the script's beacons through fetch, speed-insights' renders nothing
// glimm's React / Next adapters: a provider around the root layout's children whose sweep builds a WebGL canvas (natively it
// threw: TransitionLink / useTransitionRouter / InterceptLinks did not navigate, ui-libs-check): natively a navigation is Next's own (shims/glimm.js); a module
// importing a name a partial shim lacks (Motion's internals, glimm's GlimmScope) gets the real package (PARTIAL_SHIMS)
// lottie-web and @lottiefiles/dotlottie-web (lottie-react's and dotlottie-react's engines): their player API over the
// native Lottie player of the container / canvas element (shims/lottie-player.js; the React packages run unchanged)
/** Package export conditions of Next's client build (Turbopack 16.4: `browser`, `module` for `import` and `require`
 *  alike, `development` / `production`; `import` / `require` Rolldown adds per import kind), with `default` last. */
export const moduleConditions = (dev: boolean) => ['browser', 'module', dev ? 'development' : 'production', 'default'];
const PACKAGE_SHIMS: [RegExp, string][] = [[/[\\/]node_modules[\\/](framer-motion|motion)[\\/]/, 'shims/motion.js'],
  [/[\\/]node_modules[\\/]web-vitals[\\/]dist[\\/]/, 'shims/next-web-vitals.js'],
  [/[\\/]node_modules[\\/]file-saver[\\/]dist[\\/]FileSaver(?:\.min)?\.js$/, 'shims/file-saver.js'],
  [/[\\/]node_modules[\\/]next-themes[\\/]/, 'shims/next-themes.js'], [/[\\/]node_modules[\\/]sonner[\\/]/, 'shims/sonner.js'],
  [/[\\/]node_modules[\\/]@vercel[\\/]analytics[\\/]dist[\\/]next[\\/]/, 'shims/vercel-analytics-next.js'],
  [/[\\/]node_modules[\\/]@vercel[\\/]analytics[\\/]dist[\\/](index|react[\\/])/, 'shims/vercel-analytics.js'],
  [/[\\/]node_modules[\\/]@vercel[\\/]speed-insights[\\/]dist[\\/](index|react[\\/]|next[\\/])/, 'shims/vercel-speed-insights.js'],
  [/[\\/]node_modules[\\/]next-view-transitions[\\/]/, 'shims/next-view-transitions.js'], [/[\\/]node_modules[\\/]nextjs-toploader[\\/]dist[\\/](index|app)\.js$/, 'shims/nextjs-toploader.js'],
  [/[\\/]node_modules[\\/]glimm[\\/]dist[\\/](next|react|chunk-\w+)\.js$/, 'shims/glimm.js'],
  [/[\\/]node_modules[\\/]lottie-web[\\/]/, 'shims/lottie-web.js'], [/[\\/]node_modules[\\/]@lottiefiles[\\/]dotlottie-web[\\/]/, 'shims/dotlottie-web.js']];
// specifiers worth resolving (`motion/react`, a deep `…/framer-motion/dist/…` or `…/next-themes/dist/index.mjs` reference)
const MAY_SHIM = /web-vitals|file-saver|motion|next-themes|sonner|@vercel[\\/](analytics|speed-insights)|next-view-transitions|nextjs-toploader|glimm|lottie/;
// packages whose `browser` export is a DOM build of code they also ship DOM-free (their `worker`/`react-native`/default
// export): decode-named-character-reference decodes entities with a <textarea> in browsers (the whole micromark and
// remark stack, react-markdown, imports it)
const DOM_BUILDS: Record<string, [RegExp, string]> = { 'decode-named-character-reference': [/index\.dom\.js$/, 'index.js'] };
// Radix's useLayoutEffect is a no-op where `globalThis.document` is missing (its SSR guard), as in every native island:
// Radix's own code there gets React's instead. Avatar's layout effects listen to its `new Image()` preload (web/image.js);
// Presence measures its node (getComputedStyle) and unmounts closed content; the others attach listeners to their
// refs, which islands' host instances take (dom-element.js). (Radix packages with DOM uses the scan sees, Portal's
// createPortal into <body>, Floating UI, focus scopes, are web islands anyway.)
const CLIENT_LAYOUT_EFFECT = /[\\/]@radix-ui[\\/]react-[\w-]+[\\/]/;
const REACT_LAYOUT_EFFECT = '\0nn-react-layout-effect';

/** Config `aliases` (SPEC §4.8) ahead of tsconfig `paths`, which Rolldown applies before `resolve.alias`: an alias of
 *  an `@/…` specifier (the form most apps import their modules by) replaces it too. `key` and `key/…` match. A Server
 *  Component's client reference into a package (a root layout's `<Analytics />` from `@vercel/analytics/react`) reaches
 *  the islands entry as the package's file, which an alias key resolves to (without the package shims): replaced too
 *  (vela-trial-gaps; before, the package shim won). */
function configAliases(aliases: Record<string, string>, projectDir: string): RolldownPlugin {
  const keys = Object.keys(aliases).sort((a, b) => b.length - a.length);
  let files: Promise<Map<string, string>> | null = null;
  return {
    name: 'nn-config-aliases',
    async resolveId(source, importer, extra) {
      if (extra.custom?.[ALIAS_PROBE]) return null;
      let key = keys.find((k) => source === k || source.startsWith(k + '/'));
      if (key === undefined && keys.length && path.isAbsolute(source) && source.includes(NODE_MODULES)) {
        files ??= Promise.all(keys.map(async (k) => [(await this.resolve(k, path.join(projectDir, 'package.json'), { skipSelf: true, custom: { [ALIAS_PROBE]: true } }))?.id, k] as const))
          .then((pairs) => new Map(pairs.filter((p): p is [string, string] => typeof p[0] === 'string')));
        const byFile = await files;
        key = byFile.get(source) ?? byFile.get(fs.realpathSync(source));
        if (key !== undefined) source = key;
      }
      if (key === undefined) return null;
      const target = aliases[key] + source.slice(key.length);
      return (await this.resolve(target, importer, { ...extra, skipSelf: true })) ?? this.error(`next-native.config.json aliases: ${source} -> ${target} does not resolve`);
    },
  };
}

function packageShims(unshim: (source: string) => boolean): RolldownPlugin {
  return {
    name: 'nn-package-shims',
    load: (id) => (id === REACT_LAYOUT_EFFECT ? 'export { useLayoutEffect } from "react";' : null),
    async resolveId(source, importer, extra) {
      if (extra.custom?.[ALIAS_PROBE] || unshim(source)) return null;
      // A wrapper can still depend on v3 (synchronous) in an app that uses v4 (Promise).
      if (source === 'copy-to-clipboard') {
        const dir = importer && resolvePackageDir(source, path.dirname(importer));
        return runtime(dir && versionAt(dir).startsWith('4.') ? 'shims/copy-to-clipboard-v4.js' : 'shims/copy-to-clipboard.js');
      }
      if (source === '@radix-ui/react-use-layout-effect' && importer && CLIENT_LAYOUT_EFFECT.test(importer)) return REACT_LAYOUT_EFFECT;
      const domBuild = Object.hasOwn(DOM_BUILDS, source) ? DOM_BUILDS[source] : null;
      if (!domBuild && (!MAY_SHIM.test(source) || (importer && PACKAGE_SHIMS.some(([re]) => re.test(importer))))) return null; // its own imports
      const resolved = await this.resolve(source, importer, { ...extra, skipSelf: true });
      if (resolved && domBuild) return { ...resolved, id: resolved.id.replace(domBuild[0], domBuild[1]) };
      const shim = resolved && !resolved.external && PACKAGE_SHIMS.find(([re]) => re.test(resolved.id));
      // an import of a Motion / glimm name the shim does not have (`useAnimate`'s scope, `VisualElement`, glimm's
      // GlimmScope…): that module gets the real package, whose DOM use the scan sees, so it becomes a web island (a
      // missing export failed the whole build)
      if (shim && PARTIAL_SHIMS.has(shim[1]) && importer && SOURCE.test(importer) && !importer.startsWith(RUNTIME)
        && lacksShimName(shim[1], importer, source, false) && lacksShimName(shim[1], importer, source, true)) return resolved;
      return shim ? (await this.resolve(runtime(shim[1]), importer, { ...extra, skipSelf: true })) ?? { id: runtime(shim[1]) } : resolved; // as base-ui.ts
    },
  };
}

const MOTION_SHIM = 'shims/motion.js';
const GLIMM_SHIM = 'shims/glimm.js';
const PARTIAL_SHIMS = new Set([MOTION_SHIM, GLIMM_SHIM]);
const shimNamesSeen = new Map<string, Set<string>>();
/** What a runtime shim exports (motion.js's `export const { a, div, … } = motion` too). */
function shimNames(shim: string): Set<string> {
  let names = shimNamesSeen.get(shim);
  if (names) return names;
  names = new Set();
  shimNamesSeen.set(shim, names);
  for (const node of parseAst(fs.readFileSync(runtime(shim), 'utf8')).body) {
    if (node.type !== 'ExportNamedDeclaration') continue;
    const d = node.declaration;
    if (d && 'id' in d && d.id && d.id.type === 'Identifier') names.add(d.id.name);
    if (d?.type === 'VariableDeclaration') for (const v of d.declarations) {
      if (v.id.type === 'Identifier') names.add(v.id.name);
      if (v.id.type === 'ObjectPattern') for (const p of v.id.properties) if (p.type === 'Property' && p.value.type === 'Identifier') names.add(p.value.name);
    }
    for (const sp of node.specifiers) if (sp.exported.type === 'Identifier') names.add(sp.exported.name);
  }
  return names;
}
/** Whether `file` imports a name from `source` that `shim` lacks; `elided`: as its build sees it, after
 *  TypeScript's import elision, so a type named without `type` (`import { motion, Variants }`, Magic UI's BlurFade), an
 *  `import type` and an unused import do not count. Elision only removes names: the plain parse decides most files. */
const lacksShimName = (shim: string, file: string, source: string, elided: boolean) => importedNames(file, source, elided).some((n) => !shimNames(shim).has(n));
const importsSeen = new Map<string, Map<string, string[]>>(); // file + mtime (+ elided) -> specifier -> names
/** The names `file` imports or re-exports from `source` (a namespace import: none known, the shim's namespace). */
function importedNames(file: string, source: string, elided: boolean): string[] {
  file = file.replace(/\?nn-native\.\w+$/, ''); // (a web island module's native copy: its file)
  let stat: fs.Stats;
  try { stat = fs.statSync(file); } catch { return []; }
  const key = `${file}\0${stat.mtimeMs}\0${elided}`;
  let bySource = importsSeen.get(key);
  if (!bySource) {
    bySource = new Map();
    try {
      let code = fs.readFileSync(file, 'utf8');
      if (elided) {
        const out = transformSync(file, code, { jsx: { runtime: 'automatic' } });
        if (out.errors.length) throw new Error(out.errors[0].message);
        code = out.code;
      }
      for (const node of parseAst(code, elided ? {} : { lang: /\.tsx?$/.test(file) ? 'tsx' : 'jsx' }).body) {
        if ((node.type !== 'ImportDeclaration' && node.type !== 'ExportNamedDeclaration') || !node.source) continue;
        const names = bySource.get(node.source.value) ?? [];
        for (const sp of node.specifiers) {
          if (sp.type === 'ImportSpecifier' && sp.imported.type === 'Identifier') names.push(sp.imported.name);
          else if (sp.type === 'ExportSpecifier' && sp.local.type === 'Identifier') names.push(sp.local.name);
        }
        bySource.set(node.source.value, names);
      }
    } catch {} // a file the parser rejects: the shim, as before
    importsSeen.set(key, bySource);
  }
  return bySource.get(source) ?? [];
}

export function nodeBuiltins(projectDir: string): RolldownPlugin {
  const app = createRequire(path.join(projectDir, 'package.json'));
  const builtins = new Set(builtinModules);
  const names = [...builtins].filter((n) => !n.startsWith('_')).map((n) => n.replace(/[/.]/g, '\\$&')).join('|');
  return {
    name: 'nn-node-builtins',
    resolveId: {
      filter: { id: new RegExp(`^(?:node:.*|(?:${names})(?:/.*)?)$`) }, // decided natively: no JS call per import
      async handler(source, importer, extra) {
        const name = source.replace(/^node:/, '');
        if (!builtins.has(name) && !builtins.has(name.split('/')[0])) return null;
        // a fallback, as in webpack: an installed package of that name (`events`, `buffer`) wins
        const installed = source.startsWith('node:') ? null : await this.resolve(source, importer, { ...extra, skipSelf: true });
        if (installed && !installed.external) return installed;
        try {
          if (NODE_POLYFILLS[name]) return app.resolve(`next/dist/compiled/${NODE_POLYFILLS[name]}`);
        } catch {} // no Next to take them from: empty, like the others
        return EMPTY_BUILTIN + name;
      },
    },
    load: { filter: { id: /^\0nn-empty-builtin:/ }, handler: () => ({ code: 'module.exports = {};', moduleType: 'js' }) },
  };
}

// Two edits of React's <Activity> (react-reconciler 0.34.0; React 19.3's canaries read the same), for a page left while a
// transition of it is pending, its update not committed (revisit-effect-parity):
// - The hide (recursivelyTraverseDisconnectPassiveEffects) walks fibers this commit did not render, so a ChildDeletion
//   flag it meets is an earlier commit's. It then cuts the siblings of that fiber's alternate, which the transition's
//   uncommitted render may have made share the live children: those lose their siblings, and the next render inserts
//   them again beside their old views. The cut only frees memory: left out there.
// - A hidden tree keeps the lanes that skipped it and renders them when it is shown. Native shows a parked page at once
//   (a sync update), so a transition still suspended would suspend that, and every later update of the screen with it
//   (Next's router shows it in a transition, and stays on the page left). At a parked page's show (islands.js PARK) the
//   transition lanes (4194048) stay pending instead: the transition goes on as if its page had never left.
// exact-rules: each edit names itself and how many places it changes in the installed version (the same in the
// production, development and profiling builds); an edit that finds another count fails the islands build with the
// edit's name and the React version (a React update moved the code: the edit is re-derived, never dropped silently).
export type SourceEdit = { name: string; re: RegExp; to: string; count: number };
export const RECONCILER_EDITS: SourceEdit[] = [
  { name: 'keep-alternate-siblings', count: 1, re: /(function recursivelyTraverseDisconnectPassiveEffects\(parentFiber\) \{[^]*?)detachAlternateSiblings\(parentFiber\);/, to: '$1;' },
  { name: 'parked-transition-lanes', count: 1, re: /pushHiddenContext\(workInProgress, prevState\)(?=,\s*reuseSuspenseHandlerOnStack\()/,
    to: 'pushHiddenContext(workInProgress, workInProgress.return.key === "$$nnPark" ? { baseLanes: prevState.baseLanes & ~4194048 } : prevState)' },
  { name: 'scroll-sliced-default-lane', count: 1, re: /0 === \(lanes & 127\) &&(?=\s+0 === \(lanes & root[\w$]*\.expiredLanes\))/, to: '0 === (lanes & (globalThis.__nnScrolls ? 95 : 127)) &&' },
  { name: 'scroll-sliced-store-checks', count: 2, re: /0 !== \((renderLanes|workInProgressRootRenderLanes) & 127\) \|\|(?=\s+pushStoreConsistencyCheck)/g, to: '0 !== ($1 & (globalThis.__nnScrolls ? 95 : 127)) ||' },
  // React normally renders DefaultLane (32) in one pass. We let it yield. If scrolling stops or
  // the scheduler times out, the last pass can be synchronous. React would then skip the store
  // checks queued by earlier slices. Capture the same root + lanes test renderRootSync uses to
  // resume work, before it clears that information. Only the first consistency check needs it.
  { name: 'scroll-resumed-store-check', count: 1,
    re: /(function performWorkOnRoot\((root[\w$]*), lanes, forceSync\) \{)([^]*?\brenderWasConcurrent = (?:shouldTimeSlice|forceSync|yieldEndTime))(?=;)/,
    to: '$1 var $$nnResumedDefault = (lanes & 32) !== 0 && workInProgressRoot === $2 && workInProgressRootRenderLanes === lanes;'
      + '$3 || $$nnResumedDefault' },
  { name: 'same-props-no-update', count: 1, re: /(function updateHostComponent\(current, workInProgress, type, newProps\) \{\s+if \(supportsMutation\)\s+current\.memoizedProps !== newProps && )(?=markUpdate)/,
    to: '$1(0 !== (workInProgressRootRenderLanes & 4194048) || !$$$$$$config.sameProps(current.memoizedProps, newProps, type)) && ' },
  // A web island module's export rendered as an element is its web island (web-proxy.js webModule; the only place one
  // is chosen): the fiber of an element whose type is one renders its WebIsland, its elementType still the export, so the
  // element matches it on the next render. A lazy one when it resolves; a memo of one leaves the simple-memo path for
  // this one.
  { name: 'web-island-fiber', count: 1, re: /(function createFiberFromTypeAndProps\(\s*type,\s*key,\s*pendingProps,\s*owner,\s*mode,\s*lanes\s*\) \{)/,
    to: '$1 var $$nnW = "string" !== typeof type && globalThis.__nnWebType ? globalThis.__nnWebType(type) : void 0;'
    + ' if ($$nnW) { $$nnW = createFiberFromTypeAndProps($$nnW, key, pendingProps, owner, mode, lanes); $$nnW.elementType = type; return $$nnW; }' },
  { name: 'web-island-lazy', count: 1, re: /current = resolveLazy\(workInProgress\.elementType\)/,
    to: '$&, current = (globalThis.__nnWebType && globalThis.__nnWebType(current)) || current' },
  { name: 'web-island-memo', count: 1, re: /(var type = Component\.type;\s+if \(\s+"function" === typeof type &&)/, to: '$1 !(globalThis.__nnWebType && globalThis.__nnWebType(type)) &&' },
];
// And one of its scheduling: while something scrolls (web/observers.js __nnScrolls), a
// default update's render (DefaultLane 32: a setState in an IntersectionObserver callback, a fetch's) yields as a
// transition's does (React 18's "concurrent by default"), as soon as Date.now() changes in either direction (under 1 ms: Date.now() counts
// whole ms, and a native clock call per fiber is dear), and checks the external stores it read as one. JS shares the main
// thread with the scroll on iOS: 200 rows rendered again for a count of them were 6 ms of one frame there (20 in a dev
// build), where a browser's compositor scrolls on; 3 ms slices still left a missed 120 Hz frame at each fling's start on an
// iPhone 17 Pro (b: the slice, the rows the glide brings in and the frame's own work in
// one 8.3 ms). Sync (input) updates and expired lanes stay as they are.
export const SCHEDULER_EDITS: SourceEdit[] = [
  { name: 'scroll-slice-start', count: 1, re: /startTime = currentTime;/, to: '$& if (globalThis.__nnScrolls) globalThis.__nnSlice = Date.now();' },
  { name: 'scroll-slice-yield', count: 1, re: /exports\.unstable_now\(\) - startTime < frameInterval/, to: '(globalThis.__nnScrolls ? Date.now() === globalThis.__nnSlice : exports.unstable_now() - startTime < frameInterval)' },
];
const EDITED = /^(.*[\\/](react-reconciler|scheduler))[\\/]cjs[\\/]\2\.\w+\.js$/;
const versionAt = (dir: string) => { try { return String(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version); } catch { return 'unknown'; } };
// Count alone misses changes inside a capture, in lookaheads and in the surrounding lane logic.
// Pin the unedited CJS inputs of our own renderer (0.34.0 / scheduler 0.28.0). Review the full
// upstream diff and re-run the parking and scroll tests before accepting new SHA-256 digests.
const REVIEWED_SOURCES: Record<string, string> = {
  'react-reconciler.development.js': '73cba728b9778557367c8688ea28b090946e94a0802a18e17e4e8fdab8376917',
  'react-reconciler.production.js': '41abaf7360ca299162ee0366112e431d365e35a1cee2b2488b9dc382593d1faa',
  'react-reconciler.profiling.js': '58140e464b45d6536a5317f13fd53435f2d67e83aac3212d2108733ef32b80d5',
  'scheduler.development.js': '646eb671c8585382baff16daf92fe16a4cdd10dcf1a363c58b2ae1f6bf3a2b8d',
  'scheduler.production.js': '679adff761d31e9426604f80c0e99be44a3e6f4c6834b0218ecf0312a67c171f',
};
/** `code` (react-reconciler's or scheduler's CommonJS build at `file`) with every edit applied; throws naming the edit
 *  and the version when one does not find exactly its count of places. */
export function applySourceEdits(code: string, edits: SourceEdit[], file: string): string {
  const original = code;
  for (const { name, re, to, count } of edits) {
    const found = (code.match(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')) || []).length;
    if (found !== count) {
      const m = EDITED.exec(file), pkg = m ? m[2] : path.basename(file), dir = m ? m[1] : path.dirname(path.dirname(file));
      throw new Error(`next-native: the islands bundle's edit "${name}" of ${pkg} ${versionAt(dir)} (the copy next-native's islands runtime imports: ${dir}) `
        + `found ${found} place(s) in ${path.basename(file)}, not ${count}: this version moved the code it changes. `
        + `next-native's release names the ${pkg} it was derived for; re-derive the edit (compiler/islands.ts RECONCILER_EDITS / SCHEDULER_EDITS) before using another.`);
    }
    code = code.replace(re, to);
  }
  const input = path.basename(file);
  if (createHash('sha256').update(original.replaceAll('\r\n', '\n')).digest('hex') !== REVIEWED_SOURCES[input]) {
    const dir = path.dirname(path.dirname(file));
    throw new Error(`next-native: ${input} (${path.basename(dir)} ${versionAt(dir)}) changed despite matching the islands edits `
      + `${edits.map(e => e.name).join(', ')}. Review the upstream diff and re-derive the edits in compiler/islands.ts before updating REVIEWED_SOURCES.`);
  }
  return code;
}
// exact-rules fix: only the react-reconciler the islands runtime imports
// (runtime/islands.js, next-native's own dependency) and the scheduler it requires are edited. Another copy in the app is
// a second renderer's (@pixi/react 9.0.0 and react-konva 19.0.x pin react-reconciler 0.31.0 / 0.32.0): left as installed.
export function editedPackages(): { reconciler: string; scheduler: string } {
  const reconciler = fs.realpathSync(path.dirname(createRequire(path.join(RUNTIME, 'islands.js')).resolve('react-reconciler/package.json')));
  const scheduler = fs.realpathSync(path.dirname(createRequire(path.join(reconciler, 'package.json')).resolve('scheduler/package.json')));
  return { reconciler, scheduler };
}
export function reconcilerEdits(): RolldownPlugin {
  let own: ReturnType<typeof editedPackages> | undefined;
  return {
    name: 'nn-reconciler-edits',
    transform: {
      filter: { id: /[\\/](react-reconciler[\\/]cjs[\\/]react-reconciler|scheduler[\\/]cjs[\\/]scheduler)\.\w+\.js$/ },
      handler(code, id) {
        own ??= editedPackages();
        const dir = fs.realpathSync(path.dirname(path.dirname(id)));
        const edits = dir === own.reconciler ? RECONCILER_EDITS : dir === own.scheduler ? SCHEDULER_EDITS : null;
        return edits && { code: applySourceEdits(code, edits, id), map: null };
      },
    },
  };
}

// Hermes (the Android islands engine) has generators and async functions but no async iteration: hermesc rejects an
// `async function*` ("'await' not in an async function") and `for await`. Modules that use them (react-aria's
// drag and drop) are lowered to ES2017 on their own, so the rest of the bundle keeps its ES2022 syntax. next-native's
// own runtime (web/streams.js, fetch.js) is written for Hermes and stays as it is.
const ASYNC_ITERATION = /\basync\s*(?:function\s*)?\*|\bfor\s+await\b/;
function hermesLowering(dev: boolean): RolldownPlugin {
  return {
    name: 'nn-hermes-lowering',
    transform: {
      filter: { id: { exclude: /^\0/ }, code: ASYNC_ITERATION },
      async handler(code, id) {
        if (id.startsWith(RUNTIME)) return null;
        const r = await transform(id.replace(/\?.*$/, ''), code, { target: 'es2017', jsx: { runtime: 'automatic', development: dev } });
        return r.errors.length ? null : { code: r.code, moduleType: 'js' };
      },
    },
  };
}

// Hermes has no RegExp `v` flag (unicodeSets): `new RegExp(s, "v")` throws a SyntaxError (and hermesc rejects a `/…/v`
// literal; the build's es2022 lowering turns them into such calls), so query-string ≥ 9.3, which writes every pattern
// with it, threw at import on Android (its module-level `/%/gv`). A
// pattern without v-only syntax (class set operations `--` / `&&`, nested classes, `\q{…}`) means the same with `u`
// once the class escapes of reserved double punctuators (`\&`, `\!`, `\#`…, an error in u mode) lose their backslash:
// those literals and literal `new RegExp` arguments are rewritten; others are left as written (docs/LIMITS.md).
const V_FLAG = /\/[dgimsuy]*v[dgimsuy]*\b|["'`][dgimsuy]*v[dgimsuy]*["'`]/;
/** `pattern` (a `v`-flag source) for the `u` flag, or null when it uses v-only syntax. */
export function unicodeSetsAsUnicode(pattern: string): string | null {
  let out = '', inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i], next = pattern[i + 1];
    if (c === '\\') {
      if (next === 'q' && inClass) return null;
      out += inClass && next !== undefined && '&!#%,:;<=>@`~'.includes(next) ? next : c + (next ?? '');
      i++;
    } else if (inClass) {
      if (c === '[' || (c === '-' && next === '-') || (c === '&' && next === '&')) return null;
      if (c === ']') inClass = false;
      out += c;
    } else {
      if (c === '[') { inClass = true; if (next === '^') { out += c + next; i++; continue; } }
      out += c;
    }
  }
  return out;
}
export function hermesRegExps(): RolldownPlugin {
  return {
    name: 'nn-hermes-regexps',
    transform: {
      filter: { id: { exclude: /^\0/ }, code: V_FLAG },
      handler(code, id) {
        const file = id.replace(/\?.*$/, '');
        let ast: unknown;
        try { ast = parseAst(code, { lang: /\.tsx$/.test(file) ? 'tsx' : /\.[cm]?ts$/.test(file) ? 'ts' : 'jsx' }); } catch { return null; }
        const edits: [number, number, string][] = [];
        const str = (n: any): string | null => (n?.type === 'Literal' && typeof n.value === 'string' ? n.value
          : n?.type === 'TemplateLiteral' && !n.expressions.length ? n.quasis[0].value.cooked : null);
        const visit = (n: any) => {
          if (!n || typeof n.type !== 'string') return;
          if (n.type === 'Literal' && n.regex?.flags.includes('v')) {
            const p = unicodeSetsAsUnicode(n.regex.pattern);
            if (p !== null) edits.push([n.start, n.end, `/${p}/${n.regex.flags.replace('v', 'u')}`]);
          } else if ((n.type === 'NewExpression' || n.type === 'CallExpression') && n.callee.type === 'Identifier' && n.callee.name === 'RegExp'
            && str(n.arguments[1])?.includes('v') && str(n.arguments[0]) !== null) {
            const p = unicodeSetsAsUnicode(str(n.arguments[0])!);
            if (p !== null) {
              edits.push([n.arguments[0].start, n.arguments[0].end, JSON.stringify(p)]);
              edits.push([n.arguments[1].start, n.arguments[1].end, JSON.stringify(str(n.arguments[1])!.replace('v', 'u'))]);
            }
          }
          for (const k in n) {
            const v = n[k];
            if (Array.isArray(v)) v.forEach(visit); else if (v && typeof v === 'object' && k !== 'regex') visit(v);
          }
        };
        visit(ast);
        if (!edits.length) return null;
        let out = code;
        for (const [s, e, text] of edits.sort((a, b) => b[0] - a[0])) out = out.slice(0, s) + text + out.slice(e);
        return { code: out };
      },
    },
  };
}

/**
 * Dev: `react/jsx-dev-runtime` becomes a wrapper that hands each JSX call's source location (the `source` argument
 * React 19 ignores) to the inspector (runtime/dev/inspect.js), with paths relative to the project like Next's own.
 */
function jsxSources(projectDir: string, reactDir: string): RolldownPlugin {
  const id = '\0nn-jsx-dev-runtime';
  return {
    name: 'nn-jsx-sources',
    resolveId: (source) => (source === 'react/jsx-dev-runtime' ? id : null),
    load: (module) => module !== id ? null : [
      // the development build itself: through jsx-dev-runtime.js, the dev engine folds `jsxDEV` to the production
      // build's `void 0`
      `import React from ${JSON.stringify(path.join(reactDir, 'cjs/react-jsx-dev-runtime.development.js'))};`,
      `import { recordSource } from ${JSON.stringify(runtime('dev/inspect.js'))};`,
      'export const Fragment = React.Fragment;',
      'export function jsxDEV(type, config, key, isStaticChildren, source, self) {',
      '  const element = React.jsxDEV(type, config, key, isStaticChildren, source, self);',
      `  if (source) recordSource(element, source, ${JSON.stringify(projectDir + path.sep)});`,
      '  return element;',
      '}',
    ].join('\n'),
  };
}

/**
 * Dev: an "am I in a browser" probe through the global object reads `undefined`, as in release, where the global has no
 * `document` (juno-gaps-triage): dev's DOM trap (dev/dom-trap.js) is an accessor on the global that throws once islands
 * ran, so these SSR-safe probes threw in dev only: @supabase/ssr's `typeof window.document !== "undefined"`,
 * @tanstack/query-core's `globalThis.document?.visibilityState` and its lowered `(_a = globalThis.document) === null ||
 * _a === void 0 ? …` (the retryer of every failed query), React's canUseDOM `window.document && …`. Only these forms: a plain `window.document.x` still meets the
 * trap, and `window|globalThis|self.document?.<member>` of the document-lite members (DOCUMENT_LITE) reads the island's
 * document as in release (react-query's `isFocused()`: the app's visibility since typeof-document-libraries); the
 * probes documentLiteGuards gives their browser answer are `true` / `false` by then. Never in the DOM scan's build (WebState.scanning): its rendered rescan (withDomFallback) reads the code as
 * written, so web island decisions are release's (a rewritten `globalThis.document?.createElement` was no DOM use).
 */
// not after a dot: `holder.window.document && …` is a property of some object (and `holder.(void 0)` no syntax)
const PROBE_OBJECT = String.raw`(?<![.\w$])(?:window|globalThis|self)\.document`;
const LITE_OPTIONAL = String.raw`(?!(?<=\b(?:window|globalThis|self)\.document)\s*\?\.\s*(?:${DOCUMENT_MEMBERS.join('|')})\b)`;
const DOCUMENT_PROBES: [RegExp, string][] = [
  [new RegExp(String.raw`\btypeof\s+${PROBE_OBJECT}\b(?!\s*(?:[.[]|\?\.))`, 'g'), 'typeof void 0'],
  [new RegExp(String.raw`${PROBE_OBJECT}${LITE_OPTIONAL}(?=\s*\?\.)`, 'g'), '(void 0)'],
  [new RegExp(String.raw`(=\s*)${PROBE_OBJECT}(?=\s*\)\s*(?:===?|!==?)\s*(?:null|void 0)\b)`, 'g'), '$1void 0'],
  // a truthiness test (React's canUseDOM: `!!(typeof window !== "undefined" && window.document &&
  // window.document.createElement)`, exenv, react-side-effect; typeof-document-libraries): `X.document &&` / `||` / `? :`
  // / `!X.document`
  [new RegExp(String.raw`${PROBE_OBJECT}\b(?=\s*(?:&&|\|\||\?(?!\.)))|(?<=!\s*)${PROBE_OBJECT}\b(?!\s*(?:[.[]|\?\.))`, 'g'), '(void 0)'],
];
// DevTools probes can run after mount, when the dev getter throws (ApolloClient.connectToDevTools).
// Only follow constant aliases of a free global, and only in the short-circuit test itself.
function aliasProbes(code: string, id: string): string {
  if (!/\.document\s*&&/.test(code) || !/\bconst\s+[\w$]+\s*=\s*(?:window|globalThis|self)\b/.test(code)) return code;
  const parsed = parseSync(id.replace(/\?.*$/, '').replace(/\.[cm]?js$/, '.jsx'), code);
  if (parsed.errors.length) return code;
  const constants = new Set<Node>(), tests: Node[] = [];
  const { resolve } = bindings(parsed.program as unknown as Node, new Set(code.match(/[\w$]+/g) ?? []), n => {
    if (n.type === 'VariableDeclaration' && n.kind === 'const') {
      for (const d of n.declarations as Node[]) constants.add(d.id as Node);
    }
    if (n.type !== 'LogicalExpression' || n.operator !== '&&') return;
    const left = n.left as Node;
    if (left.type === 'MemberExpression' && !left.computed && (left.property as Node).name === 'document'
      && (left.object as Node).type === 'Identifier') tests.push(left);
  });
  for (const t of tests.sort((a, b) => b.start - a.start)) {
    const b = resolve(t.object as Node);
    if (b?.init?.type === 'Identifier' && constants.has(b.local) && /^(window|globalThis|self)$/.test(b.init.name as string) && !resolve(b.init))
      code = code.slice(0, t.start) + '(void 0)' + code.slice(t.end);
  }
  return code;
}
export function devDocumentProbes(skip: (id: string) => boolean): RolldownPlugin {
  return {
    name: 'nn-dev-document-probes',
    transform: {
      filter: { code: { include: /\.document\b/ } },
      handler(code, id) {
        if (skip(id)) return null;
        const out = DOCUMENT_PROBES.reduce((c, [re, to]) => c.replace(re, to), aliasProbes(code, id));
        return out === code ? null : { code: out, map: null };
      },
    },
  };
}

/**
 * Dev: each Base UI / Radix / UI SDK shim module registers its exports with the inspector (runtime/dev/inspect.js
 * `registerShim`), so the dev highlight can tell the elements a shim drew from the app's own (SPEC §4.5).
 */
function shimMarks(): RolldownPlugin {
  const dir = fs.realpathSync(runtime('shims')) + path.sep;
  return {
    name: 'nn-shim-marks',
    transform: {
      filter: { id: { include: /[\\/]shims[\\/](base-ui|radix|ui-sdk)[\\/](?!index\.js$)[\w-]+\.js$/ } },
      handler(code, id) {
        if (!id.startsWith(dir)) return null;
        return code + [
          '',
          `import * as __nnShimExports from ${JSON.stringify(id)};`,
          `import { registerShim as __nnRegisterShim } from ${JSON.stringify(runtime('dev/inspect.js'))};`,
          `__nnRegisterShim(${JSON.stringify(id.slice(dir.length).split(path.sep).join('/'))}, __nnShimExports);`,
        ].join('\n');
      },
    },
  };
}

/** Dev: a `typeof document` test documentLiteGuards could not judge (its value leaves the module: exported, passed on),
 *  once per package and process (env-probe-sweep; `next-native check` lists them too). */
const noticed = new Set<string>();
const probeNotice = (root: string) => (id: string, lines: number[]) => {
  const m = /[\\/]node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)[\\/](?!.*[\\/]node_modules[\\/])/.exec(id);
  const where = m ? m[1].replace(/\\/g, '/') : path.relative(root, id);
  if (noticed.has(where)) return;
  noticed.add(where);
  console.warn(`next-native: ${where} (${m ? id.slice(m.index + m[0].length) : path.relative(root, id)}:${lines[0]}): an "am I in a browser" test (typeof document) whose value leaves what the islands build judges reads "no DOM" natively; Chrome takes its browser path, which may work with the window and document-lite: try the feature natively (SPEC §4, documentLiteGuards)`);
};

/**
 * Rolldown input options of every islands build: the entry, aliases, transforms and checks. `actions` (the app has
 * "use server" modules, see islandsEntry) adds the alias of React's Flight client for actions.js. `web` collects the
 * DOM scan and says which islands are web island proxies.
 */
export function islandsInput(o: IslandsOptions, entryCode: string | (() => string), plugins: RolldownPlugin[] = [],
  actions = withActions(o.projectDir, o.mode), web = webState()): InputOptions {
  const dev = o.mode === 'dev';
  const root = fs.realpathSync(o.projectDir); // module ids are real paths
  const keys = keyRoot(o);
  const config = readConfig(o.projectDir);
  const aliases = Object.fromEntries(Object.entries(config.aliases).map(([k, v]) => [k, v.startsWith('.') ? path.resolve(o.projectDir, v) : v]));
  const virtualEntry: RolldownPlugin = {
    name: 'nn-islands-entry',
    resolveId: (id) => (id === ENTRY ? id : null),
    // a function: the dev engine reads the entry again at each full build (islands-dev.ts swaps it in a running engine)
    load(id) {
      if (id !== ENTRY) return null;
      const code = typeof entryCode === 'function' ? entryCode() : entryCode;
      return web.hints?.length ? code + '\n__nnCompatibility(' + JSON.stringify(web.hints) + ');' : code;
    },
  };
  // `import { platform } from '@next-native/core/platform'` is the shell's constant through the package's export conditions
  // (`next-native` → ios.ts, `android` → android.ts); the minifier folds the other platforms' branches away
  const platform = o.platform ?? 'ios';
  // ONE React: user modules and the reconciler must share the app's copy, or hooks see a null dispatcher
  const reactDir = path.dirname(createRequire(path.join(o.projectDir, 'package.json')).resolve('react/package.json'));
  // instrumentation-client's modules (instrumentation.ts) are bound in the native build, not in the DOM scan's: there a
  // module a client component imports too counts its DOM uses for the component as before (a component calling the
  // app's canvas helper stays a web island), unless it is a package's: an SDK's DOM uses are the browser document's
  // (`posthog.capture()` from a component is the file's instance, natively). An analytics SDK package's modules
  // (browserPackage) are bound wherever they are imported, in the scan's build too: the scan skips them either way, and a
  // release build with nothing else to build again keeps the scan's output
  const scope = o.browserScope ?? new Set<string>();
  const browser = browserPackage(config.dom.browser, o.projectDir);
  const sdk = (id: string) => !force(id) && browser(id);
  const inScope = (id: string) => scope.has(id.replace(/\?.*$/, '')) && !force(id) && !browser.disabled(id);
  const force = moduleRules(root, config.dom.web);
  const raw = [...config.dom.unshim, ...config.dom.web];
  const byFile = moduleRules(root, raw);
  const unshim = (source: string) => raw.length > 0 && (path.isAbsolute(source) ? !!byFile(source) : raw.some((e) => packageMatches(e, source)));
  const bound = (id: string) => sdk(id) || (!web.scanning && inScope(id));
  return {
    input: ENTRY,
    // module ids (the dev engine's patches, runtime/dev/hot.js) are relative to cwd: the module root, like registry keys
    cwd: keys,
    platform: 'browser',
    plugins: [
      virtualEntry, effectGuards(root, web.guarded), configAliases(aliases, o.projectDir), turbopackAliases(o.projectDir, o.mode), packageImports(), ...(dev ? [jsxSources(root, reactDir), platformHints(o.projectDir), shimMarks()] : []), barrelImports(), baseUiShims(unshim), radixShims(unshim), reactAriaShims(o.projectDir, unshim), uiSdkShims(unshim), ...[uiSdkRealCore()].filter((p) => p !== null), packageShims(unshim), nodeBuiltins(o.projectDir), nextFont(o.projectDir), nextImageLoader(o.projectDir, o.mode), contextImports(), reconcilerEdits(),
      nativeVariants(root, force), webProxies(root, keys, web, config.dom.web, config.dom.recorded, config.dom.webOnError),
      // after webProxies: its resolveExtensions resolver answers relative / paths imports, which the split proxy must see first
      nextClientOptions(o.projectDir, o.mode), turbopackRules(o.projectDir, o.mode), staticImages(o.projectDir, o.mode), reactCompiler(o.projectDir, o.mode), appBabel(o.projectDir, o.mode), contextIds(o.projectDir),
      ...(platform === 'android' ? [hermesLowering(dev), hermesRegExps()] : []),
      projectPaths(o.projectDir, true),
      compatibilityHints(web.scan, id => sdk(id) || inScope(id), id => id.startsWith(RUNTIME) || SCAN_SKIP.test(id)),
      browserGlobals(bound), axiosBrowserEnv(), rechartsBrowser(), domInstanceofChecks(), isoLayoutEffects(), documentLiteGuards(web.scanning ? (id) => {
        if (web.scan.exports && !web.scan.hints.has(id)) web.scan.hints.set(id, {
          reason: 'Unresolved typeof document probe takes the no-DOM path. Browser initialization or listeners may be skipped.',
          fix: 'Use dom.browser for a non-visual SDK or "use web" for browser UI.',
        });
      } : dev ? probeNotice(root) : undefined, bound), runtimeSheetGuards(), downloadLinks(), cssImports(o.projectDir, o.mode, keys),
      serverActions({ projectDir: o.projectDir, mode: o.mode, runtime: runtime('actions.js'), moduleRoot: keys, byKey: o.deployment }),
      ...(platform === 'ios' && web.guarded.size ? [guardedAwaits(o.projectDir, web.guarded)] : []),
      webTagging(web.tags), // after the other transforms: an .mdx module is JavaScript by then
      // after the other transforms: the scan reads the code that is bundled (dom-exports.ts follows its imports)
      ...(web.tla?.size ? [topLevelAwaitStubs(web.scan, web.tla)] : []),
      domScan(web.scan, (id, explicit) => id.startsWith(RUNTIME) || SCAN_SKIP.test(id) || (!explicit && (sdk(id) || (inScope(id) && id.includes(NODE_MODULES)))),
        (id) => web.proxied.has(id), config.dom.web.length ? (id) => !!force(id) : undefined),
      requiredCalls(id => id.startsWith(RUNTIME) || SCAN_SKIP.test(id) || bound(id) || web.proxied.has(id), dev),
      ...(!web.scanning ? [runtimeSheetText()] : []), // not in the scan's build: style-inject's text node stays a DOM use there (its importer a web island)
      ...(dev && !web.scanning ? [devDocumentProbes(bound)] : []), // after the scan; not in the scan's build (withDomFallback)
      ...(o.onModule ? [{ name: 'nn-progress', moduleParsed: (m: { id: string }) => o.onModule!(m.id) }] : []),
      ...plugins,
    ],
    resolve: {
      alias: {
        react: reactDir,
        'react-dom': runtime('shims/react-dom.js'),
        ...withJs({
          'next/image': runtime('shims/next-image.js'),
          'next/link': runtime('shims/next-link.js'),
          // a string action: a soft navigation on the native router (Next's Form bailed out without its app router)
          'next/form': runtime('shims/next-form.js'),
          'next/navigation': runtime('shims/next-navigation.js'),
          'next/router': runtime('shims/next-router.js'),
          // Next's client script loader, run natively (src / inline scripts in the islands' context, its callbacks)
          'next/script': runtime('shims/next-script.js'),
          'next/dist/client/script': runtime('shims/next-script.js'),
          // no paint / navigation timing natively: reports nothing (Next's web-vitals made the island throw)
          'next/web-vitals': runtime('shims/next-web-vitals.js'),
          'next/dist/client/web-vitals': runtime('shims/next-web-vitals.js'),
          // catchError on the native router (Next's reads its app router context: retry() did not refresh)
          'next/error': runtime('shims/next-error.js'),
          // the device's connectivity (Next's provider lives in its app router: its hook was false for good)
          'next/offline': runtime('shims/next-offline.js'),
          'next/dist/client/components/use-offline': runtime('shims/next-offline.js'),
        }),
        // shadcn's Toaster and theme hook: a native toast overlay, and the system appearance (SPEC §10.1); the pasteboard
        ...Object.fromEntries(Object.entries({
          sonner: runtime('shims/sonner.js'),
          'next-themes': runtime('shims/next-themes.js'),
          'clipboard-copy': runtime('shims/clipboard-copy.js'),
          // its ancestor walk to document.body made every component measuring itself a web island (Vela's step card)
          'react-use-measure': runtime('shims/react-use-measure.js'),
          '@juggle/resize-observer': runtime('shims/juggle-resize-observer.js'),
          // shadcn's Carousel: Embla over a native scroll view (snaps, loop, auto-scroll); embla-carousel-autoplay and
          // -class-names run unchanged on it, Embla plugins that drive its engine are web islands (dom.ts EMBLA_NATIVE)
          'embla-carousel': runtime('shims/embla.js'),
          'embla-carousel-react': runtime('shims/embla-react.js'),
          'embla-carousel-auto-scroll': runtime('shims/embla-auto-scroll.js'),
          // shadcn's InputOTP: a native text field over the slots instead of the package's DOM selection tracking
          'input-otp': runtime('shims/input-otp.js'),
          // a textarea that grows with its text between minRows / maxRows: native's `field-sizing: content` instead of the
          // package's hidden measuring <textarea> in <body> (popular-libs-shim-audit row 4)
          'react-textarea-autosize': runtime('shims/react-textarea-autosize.js'),
          // shadcn's Drawer: a native bottom sheet over the Radix Dialog shim (detents for its snap points, the system's
          // drags) instead of vaul's pointer tracking and transforms over Radix's DOM layers (popular-libs-shim-audit row 7)
          vaul: runtime('shims/vaul.js'),
        }).filter(([name]) => !unshim(name))),
        ...(actions ? { 'react-server-dom-turbopack/client': flightClient(o.projectDir, dev) } : {}),
      },
      // `@next-native/core/camera` & co. resolve to their *.native.ts implementations; Android builds try `android` first.
      // The rest as Next's client build (Turbopack): `browser`, `module` for either import kind and the mode
      // (moduleConditions), so a package is the one copy Chrome runs (react-select's `module` export imports Floating
      // UI's .mjs, as Radix does). No 'import' here: Rolldown adds `import` / `require` per import kind, so a CJS
      // `require()` of a dual package gets its CJS file (an explicit 'import' gave it the ESM namespace object:
      // react-select's `require('@babel/runtime/helpers/taggedTemplateLiteral')` was not a function)
      conditionNames: [...(platform === 'android' ? ['android'] : []), 'next-native', ...moduleConditions(dev)],
    },
    // es2022 is needed on top of safari17: oxc does not lower `using` for browser targets alone
    // islands have no DOM: guarded DOM code folds away (and never reaches the dev trap's `document` getter)
    transform: {
      target: ['es2022', 'safari17'],
      jsx: { runtime: 'automatic', development: dev },
      define: { 'process.env.__NEXT_STRICT_MODE_APP': 'false', ...o.env, 'process.env.NODE_ENV': JSON.stringify(dev ? 'development' : 'production'), ...NODE_PATH_MOCKS, ...NEXT_CLIENT_GLOBALS, 'typeof document': '"undefined"', ...DOCUMENT_LITE, ...(dev ? {} : NO_DOCUMENT), __NN_SLOT_NAMES__: JSON.stringify(slotNames(o.projectDir)), __NN_NEXT_VERSION__: JSON.stringify(nextVersion(o.projectDir)) },
    },
    // "use client" is expected here; the plugin timings report names next-native's own plugins: nothing the app can act on
    // (Vela's dev log under load, vela-readme-replay)
    checks: { moduleLevelDirective: false, bundlerTimings: false },
    // JSX in .js files, as Next compiles them (SWC): Rolldown parses .js as plain JavaScript (`Unexpected JSX
    // expression` failed the build of Next's own e2e fixtures with JSX in app/**/*.js); JSX is a superset of JS
    moduleTypes: { '.js': 'jsx' },
    // icon libraries (lucide-react, shadcn's) are side-effect-free barrels of ~1,700 modules: compile only those
    // imported (release; the dev engine builds every module for Fast Refresh)
    ...(dev ? {} : { experimental: { lazyBarrel: true } }),
    // an unresolved import would silently become an IIFE global (`next_native_camera`): fail instead
    onLog: (level, log, handler) => { if (log.code === 'UNRESOLVED_IMPORT') handler('error', log); else if (level === 'warn') handler(level, log); },
  };
}

export const buildError = (e: unknown) => {
  const text = stripVTControlCharacters(e instanceof Error ? e.message : String(e));
  // an alias nothing resolves (tsconfig-paths.ts, strict): its line, not the chain of plugins resolving through each other
  const unresolved = text.includes('Errored while resolving') && text.match(/\[UNRESOLVED_IMPORT\] Could not resolve [^\n]+/g);
  return unresolved ? [...new Set(unresolved)].join('\n') : text;
};

/**
 * Runs `run` (a build) with the DOM scan. When islands need a DOM and `dom.fallback` is "web", runs it again with
 * those islands proxied (`auto`): they render as web islands (their code still runs natively, webProxies); `rebuild: false` only
 * reports them. `dom.strict` fails instead.
 */
export async function withDomFallback<T>(o: IslandsOptions, entry: ReturnType<typeof islandsEntry>, plugins: RolldownPlugin[],
  run: (input: InputOptions) => Promise<T>, rebuild = true): Promise<{ result: T; web: WebIslandModule[]; webNear: string[]; dom: DomFinding[]; auto: [string, string[] | null][];
    tags: Map<string, WebTag[]>; fallback: string[]; guarded: Map<string, string[]>; webDeps?: WebDeps; scan: DomScan; tla: Set<string>; available: string[]; hints: Hint[] }> {
  const config = readConfig(o.projectDir).dom;
  const root = keyRoot(o);
  // a module with a top-level await fails the build (CommonJS / IIFE output): built again with it stubbed, its importing
  // client component a web island (dom.ts topLevelAwaitStubs)
  const tla = new Set<string>();
  // Rolldown's lazy barrels can miss a named re-export through export * (mermaid 13).
  // Retry the scan with full resolution and keep it for the rebuild. Real missing exports still fail.
  let retryBarrels = false;
  const input = (state: WebState) => {
    const options = islandsInput(o, entry.code, plugins, entry.actions, state);
    if (retryBarrels) options.experimental = { ...options.experimental, lazyBarrel: false };
    return options;
  };
  let web: WebState, result: T;
  for (;;) {
    web = { ...webState([], true), scanning: true, tla };
    try {
      result = await run(input(web));
      break;
    } catch (e) {
      if (!retryBarrels && o.mode === 'release' && (e as { errors?: { code: string }[] })?.errors?.some(x => x.code === 'MISSING_EXPORT')) {
        retryBarrels = true;
        continue;
      }
      const more = topLevelAwaitIds(e).map((id) => id.replace(/\?nn-native\.\w+$/, '')).filter((id) => !tla.has(id));
      if (!more.length) throw e;
      for (const id of more) tla.add(id);
    }
  }
  // (the scan's build bundles the whole app: a `dom.browser` entry it did not meet matches nothing)
  warnUnmatchedBrowser(o.projectDir, config.browser);
  // Only code tree-shaking kept runs: a module's DOM uses are read again from its rendered code, so a library's unused
  // parts (react-aria's calendar under its I18nProvider) need no DOM. (The dev engine evaluates every module it bundles;
  // barrels.ts keeps the unused parts of side-effect-free packages out of it.)
  const output = (result as { output?: { modules?: Record<string, { code: string | null; renderedLength: number }> }[] }).output;
  if (output) {
    const rendered = new Map(output.flatMap((c) => Object.entries(c.modules ?? {})));
    for (const id of [...web.scan.uses.keys()]) {
      const m = rendered.get(id);
      const use = m?.code && m.renderedLength > 0 ? scanRendered(m.code, id.replace(/\?.*$/, ''), web.scan.uses.get(id)!) : null;
      if (use) web.scan.uses.set(id, use);
      else web.scan.uses.delete(id);
    }
  }
  // a key whose file a package shim replaces is the shim natively (the entry imports it, packageShims): the real file in
  // the graph is another importer's (a GlimmScope file's real glimm, PARTIAL_SHIMS), whose DOM use is not the key's (the
  // root layout's <GlimmProvider> from glimm/next was a web island in release builds: the whole page in a WebView)
  const real = moduleRules(o.projectDir, [...config.web, ...config.unshim]);
  const dom = domFindings(web.scan, entry.registry.filter((r) => real(r.file) || !PACKAGE_SHIMS.some(([re]) => re.test(r.file))), o.projectDir, config, root);
  const configured = new Set(dom.filter((f) => f.apis.includes(WEB_RULE)).map((f) => f.boundary));
  const implicit = dom.filter((f) => !configured.has(f.boundary));
  if (config.strict && implicit.length) throw new DomStrictError(implicit);
  // file -> the exports that fall back (null: all of them)
  const auto: [string, string[] | null][] = [...new Set(dom.map((f) => f.boundary))].filter((key) => config.fallback === 'web' || configured.has(key)).map((key) => {
    const of = dom.filter((f) => f.boundary === key);
    return [keyToFile(root, key), of.every((f) => f.exports) ? [...new Set(of.flatMap((f) => f.exports!))].sort() : null];
  });
  for (const [file] of auto) web.proxied.set(file, 'auto');
  const retry = moduleRules(o.projectDir, config.webOnError);
  for (const { file } of entry.registry) if (retry(file)) {
    const id = fs.realpathSync(file);
    if (!web.proxied.has(id)) web.proxied.set(id, 'on error');
  }
  // what native islands render into web islands, tagged so it crosses as the web islands page's copy
  const { tags, deps } = web.proxied.size ? webTags(web.scan, new Set(web.proxied.keys()), root, new Map(auto)) : { tags: new Map<string, WebTag[]>(), deps: undefined };
  // a package's client module that needs a DOM as a whole is not proxied (it may wrap the whole page and only use the DOM
  // when opened: pliny's search provider around starter-blog's layout); it renders natively and, where it throws (MUI's
  // Box from a page: Emotion's browser build has no cache without HTMLElement), becomes its web island at run time
  const fallback = auto.filter(([file, exports]) => exports === null && file.includes(NODE_MODULES) && !configured.has(moduleKey(root, file))).map(([file]) => moduleKey(root, file)).sort();
  // (dev: always, as the scan's build has no devDocumentProbes)
  const guarded = web.scan.guarded;
  // server children may hold the client modules of the routes that render a web island taking children (a route's
  // manifest names what its Server Components render): the page carries those that are not web islands themselves.
  // Of the routes with any web island, it carries the client modules that may provide its React context
  // (runtime/context-bridge.js): those that take children or come from a package (re-created around it) and those that
  // render one (hoisted).
  const webNear: string[] = [];
  if (deps) deps.client = clientDeps(o, web.scan.graph, new Set(web.proxied.keys()), entry.registry, webNear);
  const available = [...new Set([...[...web.proxied.keys()].map((f) => moduleKey(root, f)), ...Object.keys(deps?.deps ?? {}), ...Object.keys(deps?.client ?? {})])].sort();
  // (a browser scope: the scan's build had none, islandsInput; native client modules the web islands page has: the
  // scan's build cannot know them, runtime/safety-net.js re-mounts them there)
  for (const [file, apis] of guarded) if (!web.scan.hints.has(file)) {
    web.scan.hints.set(file, { reason: 'Provider effects can stop at native DOM gaps (' + apis.join(', ') + ').',
      fix: 'Use dom.browser for a non-visual SDK or a .native.tsx variant for a native effect.' });
  }
  const instrumentation = instrumentationClient(o.projectDir);
  const clients = instrumentation ? [...entry.registry, { file: instrumentation }] : entry.registry;
  const hints = clientHints(web.scan, clients, new Set([...web.proxied].filter(([, reason]) => reason !== 'on error').map(([id]) => id)), fs.realpathSync(o.projectDir));
  // Parallel transforms discover web boundaries in arbitrary order. Their
  // diagnostics are part of the release entry, hence also the render-pass key.
  for (const [file, reason] of [...web.proxied].sort(([a], [b]) => a.localeCompare(b))) {
    if (reason === 'on error') continue; // the boundary reports it only if the first render fails
    const key = moduleKey(root, file);
    const finding = dom.find(f => f.boundary === key);
    const names = auto.find(([id]) => id === file)?.[1] ?? exportNames(fs.readFileSync(file, 'utf8'), file);
    hints.push({ module: finding?.module ?? displayId(o.projectDir, file), owner: displayId(o.projectDir, file) + '#' + (names.join(', ') || '*'),
      reason: (fallback.includes(key) ? 'Web island. Native rendering is attempted first. ' : 'Web island. ') + (finding ? describeFinding(finding) : reason), fix: webFix });
  }
  if ((hints.length || config.webOnError.length || auto.length || tags.size || guarded.size || o.mode === 'dev' || o.browserScope?.size || Object.keys(deps?.client ?? {}).length) && rebuild) result = await run(input({ ...webState(auto, false, tags, fallback, guarded), tla, available, hints }));
  const split = new Map(auto);
  const modules = [...web.proxied].map(([file, reason]) => {
    const key = moduleKey(root, file);
    const finding = dom.find((f) => f.boundary === key);
    const exports = reason === 'auto' ? split.get(file) : null;
    return { key, file, reason, why: reason === 'on error' ? 'dom.webOnError' : reason === 'auto' && finding ? `auto: ${describeFinding(finding)}` : reason, ...(exports ? { exports } : {}) };
  });
  return { result, webNear, web: modules.sort((a, b) => a.key.localeCompare(b.key)), dom, auto, tags, fallback, guarded, webDeps: deps, scan: web.scan, tla, available, hints };
}

/**
 * The manifest's `web` (null without web islands): `pages` = the route table's pages whose client modules reach a web
 * island. The shells start WebKit / Chromium once a link to one is in view, not at every launch.
 */
export function webManifest(r: Pick<IslandsResult, 'web' | 'webNear'>, preload: 'idle' | 'lazy', pages: { page: string; modules?: string[] }[], native?: string[]) {
  if (!r.web.length) return null;
  const near = new Set(r.webNear);
  return { preload, modules: Object.fromEntries(r.web.map((m) => [m.key, m.why])), pages: pages.filter((p) => p.modules?.some((m) => near.has(m))).map((p) => p.page), ...(native ? { native } : {}) };
}

/** WebDeps.client: of the routes with any web island (`web`: their files), the client modules that may provide its React
 *  context (`graph`: the DOM scan's import graph). `near`: filled with the registry's keys that reach one (webManifest). */
export function clientDeps(o: IslandsOptions, graph: Map<string, string[]>, web: Set<string>, registry: { key: string; file: string }[], near: string[] = []): Record<string, string> {
  const client: Record<string, string> = {};
  const routes = [...readClientManifests(o.projectDir, o.mode, keyRoot(o))].map((m) => Object.keys(m.clientModules).map(stripModuleSuffix));
  const reaches = reachingWeb(graph, new Set([...web].filter(takesChildren)));
  const rendersWeb = reachingWeb(graph, web);
  const real = (f: string) => { try { return fs.realpathSync(f); } catch { return f; } };
  const byKey = new Map(registry.map((m) => [m.key, real(m.file)]));
  for (const [k, f] of byKey) if (rendersWeb.has(f)) near.push(k);
  const children = new Map<string, boolean>();
  // a package's client module in a route is mostly a provider (next-intl's, minified: no `children` to see)
  const provides = (f: string) => rendersWeb.has(f) || f.includes(`${path.sep}node_modules${path.sep}`) || (children.get(f) ?? children.set(f, takesChildren(f)).get(f)!);
  for (const keys of routes) {
    const files = keys.filter((k) => byKey.has(k)).map((k) => [k, byKey.get(k)!] as const);
    if (!files.some(([, f]) => rendersWeb.has(f))) continue;
    const all = files.some(([, f]) => reaches.has(f));
    for (const [k, f] of files) if (!web.has(f) && (all || provides(f))) client[k] = f;
  }
  return client;
}

/** `dom.strict`: islands need a DOM and nothing says how to handle it. */
export class DomStrictError extends Error {
  /** what the build would have made web islands (`next-native check` lists them) */
  dom: DomFinding[];
  constructor(dom: DomFinding[]) {
    super([
      `${new Set(dom.map((f) => f.boundary)).size} client component(s) need a DOM (next-native.config.json dom.strict):`,
      ...dom.map((f) => '  ' + describeFinding(f)),
      'Fix: add "use web" to the component\'s file, a .native.tsx variant beside it or an "aliases" entry; list false positives in dom.native.',
    ].join('\n'));
    this.dom = dom;
  }
}

/**
 * A split build: the entry and every lazily loaded module are Rolldown entries, emitted as CommonJS chunks (libraries
 * they share become chunks of their own under `shared/`). Each chunk is wrapped in a function expression that
 * runtime/chunks.js runs; islands.js starts with the loader and runs itself. Runs through withDomFallback, so web
 * island proxies replace DOM-dependent client modules in their chunks.
 */
async function buildSplit(o: IslandsOptions, entry: ReturnType<typeof islandsEntry>, dir: string, base: string, serverCode: string, serverStyles: boolean) {
  const loader = fs.readFileSync(runtime('chunks.js'), 'utf8').replace(/^\/\/.*\n/gm, '');
  const kept = keptWebApis(readConfig(o.projectDir).islands.webApis);
  const webApisLeftOut: string[] = [];
  if (serverStyles) kept.add('RuntimeStylesheets');
  const pruning = webApiPruning(RUNTIME, kept, (body) => `(function (exports, require, module) {\n${body}\n})`, webApisLeftOut, serverCode);
  const { result: out, web, webNear, dom, webDeps, guarded } = await withDomFallback(o, entry, [requireRuntimeChunks(base), chunkExports, pruning, webAudioMark(RUNTIME, kept, serverCode)], (input) => {
    fs.rmSync(path.join(dir, base), { recursive: true, force: true });
    webApisLeftOut.length = 0; // (the DOM fallback's second build decides again)
    return build({
      ...input,
      input: { [ENTRY_NAME]: ENTRY, ...entry.chunks },
      output: {
        dir,
        format: 'cjs',
        exports: 'named',
        strictExecutionOrder: STRICT_ORDER,
        minify: MINIFY,
        comments: false,
        entryFileNames: (c) => (c.name === ENTRY_NAME ? `${base}.js` : `${base}/[name].js`),
        // deployment builds: a changed shared chunk keeps its name, so the chunks requiring it stay the same bytes
        chunkFileNames: o.deployment ? `${base}/shared/[name].js` : `${base}/shared/[name]-[hash].js`,
        postBanner: (c) => (c.name === ENTRY_NAME && c.isEntry
          ? `${loader}__nnRequire.run(${JSON.stringify(`${base}.js`)}, function (exports, require, module) {\n`
          : '(function (exports, require, module) {\n'),
        postFooter: (c) => (c.name === ENTRY_NAME && c.isEntry ? '\n});' : '\n})'),
      },
      write: true,
    });
  });
  const chunks = out.output.filter((c): c is OutputChunk => c.type === 'chunk' && c.fileName !== `${base}.js`).map((c) => ({
    file: c.fileName,
    bytes: fs.statSync(path.join(dir, c.fileName)).size,
    modules: Object.keys(c.modules).map((id) => path.relative(keyRoot(o), id)),
  }));
  return { chunks, web, webNear, dom, webDeps, guarded, webApisLeftOut: [...webApisLeftOut].sort() };
}

// A separate data expression lets the second Next hook fill in the HTML evidence without rebundling
// the application. Both engines return the completion value of loadScript, including for lazy bundles.
export const scriptChunk = (base = 'islands') => `${base}/next-native/inline-scripts.js`;
export const scriptChunkBytes = (scripts: Record<string, string[]>) => Buffer.from(`(${JSON.stringify(scripts)})`);

async function buildOnce(o: IslandsOptions, onlyReferenced = false): Promise<IslandsResult> {
  const t0 = performance.now();
  const dev = o.mode === 'dev';
  const loading = dev ? 'eager' : o.loading ?? 'split';
  const dir = path.dirname(o.outFile);
  const base = path.basename(o.outFile, '.js');
  const entry = islandsEntry(o.projectDir, keyRoot(o), o.mode, [], loading, base, o.deployment, undefined, onlyReferenced);
  try {
    const serverCode = serverScriptCode(o.projectDir);
    const serverStyles = /<style[\s/>]/.test(serverCode) ||
      (await nextConfig(o.projectDir, o.mode).catch(() => null))?.experimental?.inlineCss === true;
    let chunks: IslandsResult['chunks'];
    let web: WebIslandModule[], webNear: string[], dom: DomFinding[], webDeps: WebDeps | undefined, webApisLeftOut: string[] | undefined;
    let guarded: Map<string, string[]>;
    if (loading === 'split') {
      ({ chunks, web, webNear, dom, webDeps, guarded, webApisLeftOut } = await buildSplit(o, entry, dir, base, serverCode, serverStyles));
    } else {
      const output = { format: 'iife', minify: dev ? false : MINIFY, comments: dev, codeSplitting: false, strictExecutionOrder: STRICT_ORDER } as const;
      const mark = webAudioMark(RUNTIME, keptWebApis(readConfig(o.projectDir).islands.webApis, () => {}), serverCode);
      const built = await withDomFallback(o, entry, [mark], async (input) => {
        try { return await build({ ...input, output, write: false }); }
        catch (error) {
          if (!splitIife(error)) throw error;
          return build({ ...input, output, write: false, treeshake: false });
        }
      });
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(o.outFile, built.result.output[0].code);
      ({ web, webNear, dom, webDeps, guarded } = built);
    }
    if (entry.scriptFile) {
      const file = path.join(dir, entry.scriptFile);
      const data = scriptChunkBytes(o.deferScripts ? {} : prerenderedScripts(o.projectDir));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data);
      (chunks ??= []).push({ file: entry.scriptFile, bytes: data.length, modules: [] });
    }
    const bytes = fs.statSync(o.outFile).size + (chunks ?? []).reduce((n, c) => n + c.bytes, 0);
    return {
      ok: true, bytes, ms: performance.now() - t0, modules: entry.modules, instrumentation: !!entry.instrumentation, serverStyles, chunks, web, webNear, dom, ...(web.length && webDeps ? { webDeps } : {}),
      ...(guarded.size ? { guarded: Object.fromEntries([...guarded].map(([id, apis]) => [displayId(fs.realpathSync(o.projectDir), id.replace(/\?.*$/, '')), apis]).sort()) } : {}),
      ...(webApisLeftOut?.length ? { webApisLeftOut } : {}),
      reactCompiler: await reactCompilerSummary(o.projectDir, o.mode),
      ...(o.deployment && entry.chunkOf ? { registry: entry.chunkOf } : {}),
    };
  } catch (e) {
    const failed = { ok: false, bytes: 0, ms: performance.now() - t0, modules: entry.modules, web: [], dom: [], error: buildError(e) };
    // a failure that comes from files no route renders (Next never compiled them): built without them, named in the output
    if (onlyReferenced || !entry.unreferenced.length) return failed;
    const retry = await buildOnce(o, true);
    if (!retry.ok) return failed;
    // (split builds: the files no chunk holds; most unreferenced ones are bundled through the client modules importing them)
    const bundled = new Set(retry.chunks?.flatMap((c) => c.modules) ?? []);
    // instrumentation-client imports can live in the entry itself, outside retry.chunks.
    const leftOut = entry.unreferenced.filter((k) => !o.browserScope?.has(keyToFile(keyRoot(o), k)) && !bundled.has(k.replace(/^\[project\]\//, '')));
    return { ...retry, leftOut: leftOut.map((k) => keyPath(o.projectDir, keyRoot(o), k)), leftOutError: failed.error };
  }
}

/** The build output's line for `leftOut` (release): files no route renders, left out after the build failed with them. */
export const leftOutWarning = (r: IslandsResult) => `client files no route renders, left out of the islands bundle (the build failed with them: ${
  (r.leftOutError ?? '').split('\n').find((l) => l.trim()) ?? ''}): ${r.leftOut!.join(', ')}`;

/** The build output's line for `guarded` (release; dev warns at run time, per file, at a known DOM gap). */
export const guardedNote = (r: IslandsResult) => `native, effects stop at known DOM gaps (a component that renders no element of its own and uses the DOM only in effects: an analytics SDK it loads that needs a DOM records nothing in the app; a .native.tsx variant for a native version): ${
  Object.entries(r.guarded!).map(([file, apis]) => `${file} (${apis.join(', ')})`).join(', ')}`;

/** Builds islands.js; with `watch` (dev), keeps building with Fast Refresh patches until close(). */
export async function buildIslands(options: IslandsOptions): Promise<IslandsResult> {
  const o = { ...options, moduleRoot: options.moduleRoot ?? await moduleRoot(options.projectDir, options.mode),
    env: options.env ?? await clientEnv(options.projectDir, options.mode) };
  o.browserScope ??= await instrumentationScope(o);
  if (o.watch) return (await import('./islands-dev.ts')).watchIslands(o);
  return buildOnce(o);
}
