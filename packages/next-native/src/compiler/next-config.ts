// Next's own view of a project: its resolved config (`loadConfig` reads next.config.ts as `next build` does) and the
// directory its module paths are relative to.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { scriptEnv } from './script-env.ts';

export interface NextConfigValues {
  reactCompiler?: unknown;
  env?: Record<string, string>;
  turbopack?: { root?: string };
  outputFileTracingRoot?: string;
  images?: Partial<ImageConfig> & { loaderFile?: string; qualities?: number[]; domains?: string[]; remotePatterns?: unknown[]; localPatterns?: unknown[] };
  supportsImmutableAssets?: boolean;
  experimental?: { inlineCss?: boolean; staleTimes?: { dynamic?: number; static?: number } };
  cacheComponents?: boolean;
  output?: string;
  distDir?: string;
  trailingSlash?: boolean;
  basePath?: string;
  compiler?: { define?: Record<string, unknown>; removeConsole?: unknown };
  reactStrictMode?: boolean | null;
}

/** next.config `images` as the native next/image needs it (SPEC §4.1): Next's srcset widths and optimizer URL. */
export interface ImageConfig {
  deviceSizes: number[];
  imageSizes: number[];
  /** the optimizer's path (`/_next/image`) */
  path: string;
  /** `default`: the optimizer URL; anything else (`custom`: images.loaderFile) runs the app's loader in JS */
  loader: string;
  unoptimized: boolean;
  qualities: number[] | null;
  dangerouslyAllowSVG: boolean;
}

/**
 * Next's output directory of a project: `.next`, or `NN_DIST_DIR` (absolute, or relative to the project), which the OTA
 * publish step (ota.ts, run by `next build` itself with its `distDir`) and's side-by-side builds set.
 */
export const nextDir = (projectDir: string) => path.resolve(projectDir, process.env.NN_DIST_DIR || '.next');

/** The last `next build`'s id; without one, an error that says so (`--skip-next-build`, `publish` before a build). */
export function readBuildId(projectDir: string): string {
  const file = path.join(nextDir(projectDir), 'BUILD_ID');
  if (!fs.existsSync(file)) {
    throw new Error(`no next build output in ${path.relative(process.cwd(), path.dirname(file)) || '.'} (${path.basename(file)} is missing): run next build first, or drop --skip-next-build`);
  }
  return fs.readFileSync(file, 'utf8').trim();
}

/**
 * next.config `distDir` as Next uses it: `next build` writes to it (but `.next` when `output: 'export'` names the export
 * folder with it: export/utils.js getBuildDistDir), `next dev` to `<distDir>/dev` (config.js distDirRoot). Unless
 * NN_DIST_DIR is set already, a non-default one becomes NN_DIST_DIR (nextDir) until the returned function puts it back:
 * native builds, dev and preview read `.next` alone (`distDir: 'build'`: ENOENT on .next/BUILD_ID, or a stale older
 * .next bundled; dev without the server's rules, action ids and module map; next-docs-feature-audit).
 */
export async function applyDistDir(projectDir: string, mode: 'release' | 'dev'): Promise<() => void> {
  if (process.env.NN_DIST_DIR) return () => {};
  const c = await nextConfig(projectDir, mode).catch(() => null) as { distDir?: string; distDirRoot?: string; output?: string } | null;
  const root = c?.distDirRoot ?? c?.distDir;
  const dir = !root ? '.next' : mode === 'release' && c?.output === 'export' && root !== '.next' ? '.next' : root;
  if (path.resolve(projectDir, dir) === path.resolve(projectDir, '.next')) return () => {};
  process.env.NN_DIST_DIR = path.resolve(projectDir, dir);
  return () => { delete process.env.NN_DIST_DIR; };
}

const configs = new Map<string, Promise<NextConfigValues>>();
const roots = new Map<string, Promise<string>>();

/** next.config as Next resolves it, once per process and mode. Rejects when the project cannot load `next`. */
export function nextConfig(projectDir: string, mode: 'release' | 'dev'): Promise<NextConfigValues> {
  const key = `${mode}:${fs.realpathSync(projectDir)}`;
  if (!configs.has(key)) configs.set(key, (async () => {
    const app = createRequire(path.join(projectDir, 'package.json'));
    const { default: loadConfig } = app('next/dist/server/config');
    const { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD } = app('next/constants');
    // the config sees the .env files' variables, as under next dev/build (`process.env.X ? a : b` configs)
    return withAppEnv(projectDir, mode, () => loadConfig(mode === 'dev' ? PHASE_DEVELOPMENT_SERVER : PHASE_PRODUCTION_BUILD, projectDir, { silent: true }));
  })());
  return configs.get(key)!;
}

/**
 * The directory Next's module paths start at: "[project]/app/x.tsx" in a standalone app, "[project]/apps/demo/app/x.tsx"
 * in an npm workspace. It is Turbopack's root, which Next takes from next.config (`turbopack.root`,
 * `outputFileTracingRoot`) or else finds itself (the workspace or lockfile root, never above the git repository). A real
 * path; the project directory when `next` cannot be loaded. Registry keys of the islands bundle, override module paths
 * and Server Action keys are relative to it, so they match the Flight payloads' module ids.
 */
export function moduleRoot(projectDir: string, mode: 'release' | 'dev' = 'release'): Promise<string> {
  const dir = fs.realpathSync(projectDir);
  if (!roots.has(dir)) roots.set(dir, nextConfig(dir, mode).then(
    (c) => fs.realpathSync(c.turbopack?.root ?? c.outputFileTracingRoot ?? dir),
    (e) => {
      // module paths then miss a workspace prefix, and no island would resolve: say so
      if (fs.existsSync(path.join(dir, 'node_modules')) || fs.existsSync(path.join(dir, '..', 'node_modules'))) {
        console.warn(`next-native: could not load ${path.basename(dir)}'s next.config (${(e as Error).message.split('\n')[0]}); module paths are relative to the project`);
      }
      return dir;
    },
  ));
  return roots.get(dir)!;
}


/** The app's next.config `images` (Next's defaults filled in), null when next.config cannot be loaded. */
export async function imageConfig(projectDir: string, mode: 'release' | 'dev'): Promise<ImageConfig | null> {
  const i = (await nextConfig(projectDir, mode).catch(() => null))?.images;
  if (!i) return null;
  return {
    deviceSizes: [...(i.deviceSizes ?? [640, 750, 828, 1080, 1200, 1920, 2048, 3840])].sort((a, b) => a - b),
    imageSizes: [...(i.imageSizes ?? [32, 48, 64, 96, 128, 256, 384])].sort((a, b) => a - b),
    path: i.path ?? '/_next/image',
    loader: i.loaderFile ? 'custom' : (i.loader ?? 'default'),
    unoptimized: i.unoptimized ?? false,
    qualities: i.qualities?.length ? [...i.qualities].sort((a, b) => a - b) : null,
    dangerouslyAllowSVG: i.dangerouslyAllowSVG ?? false,
  };
}

/**
 * next.config `experimental.staleTimes` (Next's client router cache, SPEC §4.1): seconds a page a navigation loaded is
 * reused (`dynamic`; Next's default 0, never) and a prefetch or static page kept (`static`; default 300). As Next's
 * client build reads them (build/define-env.js: a value that is not a number is the default). Null when both are
 * Next's defaults, and when next.config cannot be loaded.
 */
export async function staleTimes(projectDir: string, mode: 'release' | 'dev'): Promise<{ dynamic: number; static: number } | null> {
  const t = (await nextConfig(projectDir, mode).catch(() => null))?.experimental?.staleTimes;
  const num = (v: unknown, d: number) => (isNaN(Number(v)) ? d : Number(v));
  const out = { dynamic: num(t?.dynamic, 0), static: num(t?.static, 300) };
  return out.dynamic === 0 && out.static === 300 ? null : out;
}

/**
 * next.config `cacheComponents`: Next's client keeps the React state of the last 3 pages per layout level (its back/forward
 * cache, layout-router.js; SPEC §10.4), and so do the native routers (NNBackForwardCache). Null when off, and when
 * next.config cannot be loaded.
 */
export async function cacheComponents(projectDir: string, mode: 'release' | 'dev'): Promise<true | null> {
  return (await nextConfig(projectDir, mode).catch(() => null))?.cacheComponents === true ? true : null;
}

/**
 * next.config `basePath` (SPEC §4.1): Next serves the app's routes, `/_next` files and `public/` below it, while
 * next/link, the router and `usePathname()` speak routes without it; the runtimes add it to every request a route
 * makes and take it off the server's paths (NNBasePath, both twins). With `trailingSlash`, whose root Next's links
 * render as `/docs/`; `trailingSlash` alone too (path ""): routes have no trailing slash, `usePathname()` reports one
 * as Next's does under it. Null without either, and when next.config cannot be loaded.
 */
export async function basePath(projectDir: string, mode: 'release' | 'dev'): Promise<{ path: string; trailingSlash: boolean } | null> {
  const c = await nextConfig(projectDir, mode).catch(() => null);
  return c?.basePath || c?.trailingSlash === true ? { path: c.basePath ?? '', trailingSlash: c.trailingSlash === true } : null;
}

let macLanguage: string | undefined;
/** `Accept-Language` as the iOS app sends it (CFNetwork, Mobile Safari's: the first language and its base, `en-DE,en;q=0.9`)
 *  from the Mac's languages (AppleLanguages; else Node's locale). Node's fetch sends `*`, which an app's locale
 *  middleware may reject: @formatjs/intl-localematcher's match() over Negotiator's list throws (Intl.getCanonicalLocales
 *  of `*`: a RangeError), so the warm-up request and dev's style discovery got a 500 (vela-trial-gaps); also the dev bundle's payload (next-output.ts fetchPayload). */
export function acceptLanguage(languages = macLanguages()): string {
  const first = languages.map((l) => l.replace(/_/g, '-')).find((l) => { try { return Intl.getCanonicalLocales(l).length > 0; } catch { return false; } }) ?? 'en-US';
  const base = first.split('-')[0];
  return base !== first ? `${first},${base};q=0.9` : first;
}
/** A request of next-native to the app's own server (the payload and warm-up requests, dev's style discovery and its CSS
 *  and font chunks, the release build's server check, the dev overlay's stack frames): with that `Accept-Language` unless
 *  the caller gives one (Node's fetch sends `*`, which a locale middleware may answer with a 500: vela-trial-gaps-2). */
export function appFetch(url: string | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has('accept-language')) headers.set('Accept-Language', acceptLanguage());
  return fetch(url, { ...init, headers });
}
function macLanguages(): string[] {
  if (macLanguage !== undefined) return [macLanguage];
  let out = '';
  if (process.platform === 'darwin') try { out = execFileSync('defaults', ['read', '-g', 'AppleLanguages'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }); } catch {}
  macLanguage = /"?([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]+)*)"?/.exec(out.replace(/^\s*\(/, ''))?.[1] ?? Intl.DateTimeFormat().resolvedOptions().locale;
  return [macLanguage];
}

/** A route below next.config basePath (`/` → `/docs`, `/x` → `/docs/x`), as the runtimes request it (NNBasePath.server). */
export function serverPath(route: string, base: { path: string; trailingSlash: boolean } | null): string {
  if (!base || !route.startsWith('/') || route.startsWith('//')) return route;
  // (trailingSlash: Next's normalizePathTrailingSlash, a last segment with a dot gets none; runtime route.js withBasePath)
  const i = route.search(/[?#]/) < 0 ? route.length : route.search(/[?#]/);
  let path = route.slice(0, i);
  if (base.trailingSlash && !path.endsWith('/') && !/\.[^/]+$/.test(path)) path += '/';
  return (!base.path ? path : path === '/' ? base.path + (base.trailingSlash ? '/' : '') : base.path + path) + route.slice(i);
}

/**
 * next.config `output: 'export'` (a static export, SPEC §4.2): a static host cannot tell an RSC request from a page's,
 * so Next's client fetches a page's payload as `<path>.txt` (`<path>/index.txt` with `trailingSlash`) and takes a 200
 * `text/x-component` or `text/plain` one as the payload, anything else as an MPA navigation (fetch-server-response.js);
 * the runtimes do the same (an error for the rest). Null otherwise, and when next.config cannot be loaded.
 */
export async function staticExport(projectDir: string, mode: 'release' | 'dev'): Promise<{ trailingSlash: boolean } | null> {
  if (mode !== 'release') return null; // next dev serves an export app as any other
  const c = await nextConfig(projectDir, mode).catch(() => null);
  return c?.output === 'export' ? { trailingSlash: c.trailingSlash === true } : null;
}

/**
 * Where `next build` writes a static export (`out/`; a custom next.config `distDir` names it instead: Next's
 * hasCustomExportOutput), null when the app is not one. The OTA files `next build` publishes into `.next/static/nn/`
 * after Next copied `.next/static` there (the pages step, ota.ts publishPrerenders) are copied into it too.
 */
export async function staticExportDir(projectDir: string): Promise<string | null> {
  const c = await nextConfig(projectDir, 'release').catch(() => null);
  if (c?.output !== 'export') return null;
  return path.join(projectDir, c.distDir && c.distDir !== '.next' ? c.distDir : 'out');
}

/** clientEnv's entries that come from the app (`NEXT_PUBLIC_*`, next.config `env`, compiler.define of `process.env.X`),
 *  not Next's own (as ota.ts publicEnvHashes counts them). */
const appEntry = (k: string) => /^process\.env\.(?!__NEXT_|NEXT_DEPLOYMENT_ID$|NEXT_SUPPORTS_IMMUTABLE_ASSETS$)/.test(k);
const envRecordFile = (dist: string) => path.join(dist, 'next-native-env.json');

/**
 * `<distDir>/next-native-env.json`: the app's clientEnv entries as `next build` inlined them into the web's client code,
 * written by withNextNative's publish step, which runs inside next build with its environment (`publish --record-env`).
 * `NEXT_PUBLIC_X=1 next build`, then `next-native build --skip-next-build` without it: the islands had
 * `process.env.NEXT_PUBLIC_X` undefined while the web had "1" (juno-gap-tooling). `buildId`: the build id withNextNative
 * generated (none with a deploymentId), checked against BUILD_ID by recordedBuildEnv.
 */
export async function recordBuildEnv(projectDir: string, dist: string, buildId?: string, config?: NextConfigValues): Promise<void> {
  const env = Object.fromEntries(Object.entries(await clientEnv(projectDir, 'release', { recorded: false, config })).filter(([k]) => appEntry(k)));
  fs.writeFileSync(envRecordFile(dist), JSON.stringify({ buildId: buildId ?? null, env }, null, 1));
}

/** The record of the last next build (recordBuildEnv), null without one or when it is another build's. */
export function recordedBuildEnv(projectDir: string): Record<string, string> | null {
  try {
    const r = JSON.parse(fs.readFileSync(envRecordFile(nextDir(projectDir)), 'utf8')) as { buildId: string | null; env: Record<string, string> };
    // During runAfterProductionCompile the publisher has the new id but Next has yet to write BUILD_ID.
    return !r.buildId || r.buildId === (process.env.__NN_BUILD_ID || readBuildId(projectDir)) ? r.env : null;
  } catch {
    return null;
  }
}

/** The app's values next build inlined that this environment has otherwise (`--skip-next-build`): the islands take
 *  next build's, as the web has them; a note naming them, or null. */
export async function recordedEnvNote(projectDir: string): Promise<string | null> {
  const rec = recordedBuildEnv(projectDir);
  if (!rec) return null;
  const live = await clientEnv(projectDir, 'release', { recorded: false });
  const names = [...new Set([...Object.keys(rec), ...Object.keys(live).filter(appEntry)])].filter((k) => rec[k] !== live[k]).map((k) => k.slice('process.env.'.length)).sort();
  return names.length ? `${names.join(', ')}: the client components take the values next build inlined (${path.relative(projectDir, envRecordFile(nextDir(projectDir)))}), not this environment's` : null;
}

/**
 * What Next inlines into client code as `process.env.X`: `NEXT_PUBLIC_*` variables (the environment and the .env files
 * for the mode, as next dev/build load them) and next.config `env`. As define entries for the islands bundles. In
 * release, the app's entries are the last next build's when it recorded them (recordBuildEnv; `recorded: false`: this
 * environment's): the islands match the web's client code.
 */
export async function clientEnv(projectDir: string, mode: 'release' | 'dev', o: { recorded?: boolean; config?: NextConfigValues } = {}): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const env = await withAppEnv(projectDir, mode, async () => ({ ...process.env }));
  for (const [k, v] of Object.entries(env)) if (k.startsWith('NEXT_PUBLIC_') && v !== undefined) out[`process.env.${k}`] = JSON.stringify(v);
  const config = await nextConfig(projectDir, mode).catch(() => null);
  for (const [k, v] of Object.entries({ ...config?.env, ...o.config?.env })) out[`process.env.${k}`] = JSON.stringify(v);
  // compiler.define (client, server and edge in Next; defineServer is the server's alone), each value JSON-serialized as
  // Next's build/define-env.js does: `{ MY_VARIABLE: 'my-string' }` is the string "my-string" (MAIN: undefined)
  for (const [k, v] of Object.entries({ ...config?.compiler?.define, ...o.config?.compiler?.define })) out[k] = JSON.stringify(v);
  // reactStrictMode: Next's app router renders in <StrictMode> unless it is false (define-env.js __NEXT_STRICT_MODE_APP);
  // islands' roots are strict with it (runtime/islands.js): next dev double-invokes renders and effects as Chrome does
  // (development React only)
  out['process.env.__NEXT_STRICT_MODE_APP'] = JSON.stringify(config?.reactStrictMode ?? true);
  // Next's shared/lib/deployment-id reads both (next/image's getImgProps imports it). NEXT_SUPPORTS_IMMUTABLE_ASSETS as
  // Next's client build defines it (build/define-env.js); the deployment id is never in an island: Next's Turbopack
  // client reads it at run time (`globalThis.NEXT_DEPLOYMENT_ID`, from the HTML), and the runtimes pin every request
  // to the app's server themselves (x-deployment-id, images included). Inlined, every island with an <Image> was a new
  // blob per deployment and the app's own build (no id) differed from its published deployment (SPEC §15).
  out['process.env.NEXT_SUPPORTS_IMMUTABLE_ASSETS'] = JSON.stringify(config?.supportsImmutableAssets || false);
  out['process.env.NEXT_DEPLOYMENT_ID'] = 'false';
  // next.config basePath / trailingSlash as Next's client build defines them (build/define-env.js): next/link's href,
  // location and history in islands (runtime/route.js withBasePath), Next's own client modules (addBasePath)
  out['process.env.__NEXT_ROUTER_BASEPATH'] = JSON.stringify(config?.basePath ?? '');
  out['process.env.__NEXT_TRAILING_SLASH'] = JSON.stringify(config?.trailingSlash === true);
  // experimental.useOffline, as Next's client build defines it (next/offline's useOffline: runtime/shims/next-offline.js)
  out['process.env.__NEXT_USE_OFFLINE'] = JSON.stringify(Boolean((config?.experimental as { useOffline?: boolean } | undefined)?.useOffline));
  // next/image's config, as Next inlines it for its getImageProps (runtime/shims/next-image.js; build/define-env.js): in
  // dev also the patterns its loader checks a src against (without them the defaults' empty remotePatterns rejected every
  // remote image natively: "hostname … is not configured", racketshop-trial), as Chrome's dev client has them
  const i = config?.images;
  out['process.env.__NEXT_IMAGE_OPTS'] = !i ? '{}' : JSON.stringify({ deviceSizes: i.deviceSizes, imageSizes: i.imageSizes, qualities: i.qualities,
    path: i.path, loader: i.loader, dangerouslyAllowSVG: i.dangerouslyAllowSVG, unoptimized: i.unoptimized,
    ...(mode === 'dev' ? { domains: i.domains, remotePatterns: i.remotePatterns, localPatterns: i.localPatterns, output: (config as { output?: string }).output } : {}) });
  const rec = mode === 'release' && o.recorded !== false ? recordedBuildEnv(projectDir) : null;
  if (rec) {
    for (const k of Object.keys(out)) if (appEntry(k)) delete out[k];
    Object.assign(out, rec);
  }
  return out;
}

/**
 * The clientEnv keys whose value a second load of next.config gives differently (`env: { BUILT_AT: new Date()… }`: Edge's
 * NEXT_PUBLIC_APP_BUILD_TIME), compared with `env`, this process's: a dev restart may keep only these from the last
 * session's record (islands-dev.ts). The second load runs on a thread of its own, as a new process would: Next caches
 * the config per process and Node the config module. null: no such thread here (then no key counts as computed).
 */
export function volatileEnvKeys(projectDir: string, mode: 'release' | 'dev', env: Record<string, string>): Promise<string[] | null> {
  return new Promise((resolve) => {
    let w: Worker;
    try {
      w = new Worker(new URL(import.meta.url), { workerData: { nnClientEnv: { projectDir, mode } } });
    } catch {
      return resolve(null);
    }
    w.unref();
    const done = (keys: string[] | null) => { resolve(keys); void w.terminate(); };
    w.once('message', (other: Record<string, string> | null) => done(other && [...new Set([...Object.keys(env), ...Object.keys(other)])].filter((k) => env[k] !== other[k]).sort()));
    w.once('error', () => done(null));
    w.once('exit', () => done(null));
  });
}

/**
 * Runs `fn` with the app's .env files loaded into process.env as next dev/build load them (Next's own @next/env) and
 * NODE_ENV as they set it (unless set), then puts the CLI's environment back: next dev, which the CLI starts, must read the files itself (and reload them).
 * One load at a time (next.config reads process.env, so the values must be there while it loads): an overlapping load
 * took its snapshot with the other's server-only values in and put them back last, for good (review-2 #17).
 */
let appEnvTurn: Promise<unknown> = Promise.resolve();
/** The NEXT_PUBLIC_* variables this process was started with (before withAppEnv loaded any app's .env into it). */
export const SHELL_PUBLIC_ENV: [string, string][] = Object.entries(process.env)
  .filter((e): e is [string, string] => e[0].startsWith('NEXT_PUBLIC_') && e[1] !== undefined).sort(([a], [b]) => a.localeCompare(b));

function withAppEnv<T>(projectDir: string, mode: 'release' | 'dev', fn: () => Promise<T>): Promise<T> {
  const run = appEnvTurn.then(() => loadedAppEnv(projectDir, mode, fn));
  appEnvTurn = run.catch(() => {});
  return run;
}

async function loadedAppEnv<T>(projectDir: string, mode: 'release' | 'dev', fn: () => Promise<T>): Promise<T> {
  type NextEnv = { loadEnvConfig: (dir: string, dev: boolean, log: object, forceReload: boolean) => unknown;
    updateInitialEnv?: (env: Record<string, string | undefined>) => void; initialEnv?: Record<string, string | undefined> };
  let nextEnv: NextEnv | undefined;
  try {
    const next = path.dirname(createRequire(path.join(projectDir, 'package.json')).resolve('next/package.json'));
    nextEnv = createRequire(path.join(next, 'package.json'))('@next/env');
  } catch {} // no Next to load them with
  const saved = { ...process.env };
  try {
    // as the `next` bin sets it before `next dev`/`next build` load next.config: `...(process.env.NODE_ENV ===
    // 'production' && { output: 'export' })` configs (base-ui-docs) then resolve as the build did
    (process.env as Record<string, string>).NODE_ENV ||= mode === 'dev' ? 'development' : 'production';
    // what the app's `dev` / `build` script loads with dotenv-cli (t3's root .env: next.config's env validation)
    Object.assign(process.env, scriptEnv(projectDir, mode === 'dev' ? 'dev' : 'build'));
    // @next/env keeps the environment of its first load in the process and puts it back before each reload: the second
    // mode's load ran with the first one's NODE_ENV (a dev next.config after a release one read "production"; `check`
    // loads both) and without variables set since. Its snapshot is the environment as it is now (nda-host-leftovers)
    if (nextEnv?.initialEnv && nextEnv.updateInitialEnv) {
      nextEnv.updateInitialEnv({ ...Object.fromEntries(Object.keys(nextEnv.initialEnv).map((k) => [k, undefined])), ...process.env });
    }
    nextEnv?.loadEnvConfig(projectDir, mode === 'dev', { info: () => {}, error: () => {} }, true);
    return await fn();
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}

/** The app's Next version (window.next.version; the manifest's `next`: Next 16.5 renumbered
 *  the route trees' PrefetchHint bits, which the runtimes read by it), "" when next does not resolve (tests' bare projects). */
export function nextVersion(projectDir: string): string {
  try { return JSON.parse(fs.readFileSync(createRequire(path.join(projectDir, 'package.json')).resolve('next/package.json'), 'utf8')).version ?? ''; } catch { return ''; }
}

// volatileEnvKeys' thread (at the end: clientEnv needs the module's bindings above)
if (!isMainThread && (workerData as { nnClientEnv?: { projectDir: string; mode: 'release' | 'dev' } } | null)?.nnClientEnv) {
  const { projectDir, mode } = (workerData as { nnClientEnv: { projectDir: string; mode: 'release' | 'dev' } }).nnClientEnv;
  void clientEnv(projectDir, mode).then((env) => parentPort!.postMessage(env), () => parentPort!.postMessage(null));
}
