// OTA by deployment (SPEC §15): what a deployment publishes so that apps already
// installed run its client components and styles, and what the embedded bundle carries to share them.
//
//   <distDir>/static/nn/b/<sha256>.<ext>           content-addressed blobs: islands.js and its chunks, styles.json,
//                                                  module-map.json, fonts, the web islands page (/_next/static/nn/b/…)
//   <distDir>/static/nn/<key>/<platform>.json      the deployment manifest, in the embedded manifest's shape (one
//                                                  decoder in the app; no prerendered `routes`): the files table and
//                                                  the data that changes with every build (Server Action ids, island
//                                                  registry, routing), plus the runtime ABI and the update policy; once
//                                                  Next has prerendered, the pages a release build embeds (`prerenders`);
//                                                  signed (ota-signing.ts): release apps adopt only a manifest one of
//                                                  their embedded keys signed, never one older (`seq`) than they took
//
// `next build` writes them itself through `withNextNative()` (src/next.ts, Next's runAfterProductionCompile hook), so
// every host that serves `/_next/static/**` serves them. The embedded bundle (bundle.ts) is the binary's first
// deployment: its manifest has the same `files` table over its own paths, so a blob the device has in the app bundle
// is never downloaded.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { bundleStyles, defaultBake, selectBaked, type Platform } from './bundle.ts';
import { readConfig, routePresentations, type NativeConfig, type RoutePresentation } from './config.ts';
import { islandsManifest } from './islands-manifest.ts';
import { buildIslands, leftOutWarning, scriptChunk, scriptChunkBytes, webManifest } from './islands.ts';
import { buildModuleMap } from './module-map.ts';
import { cacheComponents, clientEnv, imageConfig, nextDir, nextVersion, readBuildId, staleTimes, staticExport, staticExportDir, type ImageConfig } from './next-config.ts';
import { deploymentNeutral, manifestCssHrefs, prerenderedScripts, staticRoutes } from './next-output.ts';
import { buildRouting, proxyRuns, publicServerRules, type RoutePage, type Routing } from './routing.ts';
import { signingKeys, signManifest, splitSigned, unsignedWarning, type SigningKey } from './ota-signing.ts';
import { readServerReferences } from './server-actions.ts';
import { buildWebIslands } from './web-islands.ts';

/**
 * The contract between a native runtime and the content a compiler makes for it (op stream, `__nnHost`, the style table
 * schema, builtins, module-map semantics): a binary runs a deployment iff `minAbi ≤ its ABI` and `its minimum content
 * ABI ≤ abi` (§11.1). Bumped rarely: unknown `--native-*` properties, builtins and host functions degrade instead.
 * The Swift twin is `NNRuntime.abi` (ios/Runtime/App/NNDeploymentStore.swift), the Kotlin one `NNABI.ABI`
 * (android/runtime/kotlin/dev/nextnative/ota/NNDeploymentStore.kt).
 */
export const NN_ABI = 1;
/** The oldest native runtime ABI this compiler's content still runs on. */
export const NN_MIN_ABI = 1;

/** Paths of a bundle directory that belong to a deployment (everything but payloads, public files and the manifest). */
const DEPLOYMENT_FILE = /^(islands\.js$|islands\/|styles\.json$|module-map\.json$|fonts\/|web\/)/;

/** `<sha256>.<ext>`: a blob's name (and its integrity check on the device: all 64 hex digits, no truncated prefix). */
export function blobName(bytes: Buffer, file: string): string {
  const ext = /\.[A-Za-z0-9]+$/.exec(file)?.[0] ?? '';
  return crypto.createHash('sha256').update(bytes).digest('hex') + ext;
}

/** The deployment files of a bundle directory: path (as the runtime asks for it) → blob name, sorted. */
export function filesTable(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(dir)) return out;
  const files = (fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }) as string[])
    .map((f) => f.split(path.sep).join('/'))
    .filter((f) => DEPLOYMENT_FILE.test(f) && fs.statSync(path.join(dir, f)).isFile())
    .sort();
  for (const f of files) out[f] = blobName(fs.readFileSync(path.join(dir, f)), f);
  return out;
}

/**
 * sha256 over `public/` (sorted paths and their bytes), null without one. The app bundle embeds the public files its
 * payloads reference; a later deployment's are the same files iff this hash is the same (Next does not hash public
 * file names, so a changed image keeps its URL).
 */
export function publicHash(projectDir: string): string | null {
  const dir = path.join(projectDir, 'public');
  if (!fs.existsSync(dir)) return null;
  const hash = crypto.createHash('sha256');
  const files = (fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }) as string[]).map((f) => f.split(path.sep).join('/')).sort();
  for (const f of files) {
    const file = path.join(dir, f);
    if (!fs.statSync(file).isFile()) continue;
    hash.update(f).update('\0').update(fs.readFileSync(file)).update('\0');
  }
  return hash.digest('hex').slice(0, 32);
}

/**
 * A deployment's key: its `deploymentId` (pinnable: hosts with skew protection route `x-deployment-id`, `?dpl=` and
 * `__vdpl` to it), else its build id (§2). `NEXT_DEPLOYMENT_ID` is what Vercel sets with skew protection.
 */
export function deploymentKey(projectDir: string, buildId?: string): { key: string; pinnable: boolean } {
  const dpl = process.env.NEXT_DEPLOYMENT_ID || deploymentIdOf(projectDir);
  if (dpl) return { key: dpl, pinnable: true };
  const id = buildId ?? readBuildId(projectDir);
  return { key: id, pinnable: false };
}

/** next.config's `deploymentId` as `next build` recorded it (required-server-files.json), else null. */
function deploymentIdOf(projectDir: string): string | null {
  const file = path.join(nextDir(projectDir), 'required-server-files.json');
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8')).config?.deploymentId || null;
}

/**
 * Q20 (SPEC §15.3): per page of the route table and per intercepting route (`/gallery/(.)photos/[id]`, a modal's), a
 * hash of every deployment file its screen runs beside the server's output: the chunks of the client modules it can
 * render (its layouts' too: a page's client reference manifest lists them) and every chunk they require, transitively
 * (code several chunks import lives in `islands/shared/`); islands.js and the runtime's chunks; the style table and
 * fonts; the web islands page. `*`: every file but the module map (the screen of no known page: the 404 page). An adopted
 * deployment shows the embedded deployment's prerender of a page, and keeps the screen a switch in place finds, only
 * where both deployments have the same hash for every page it shows (a modal's screen: the page under it and the
 * intercepting route).
 */
export function clientHashes(dir: string, files: Record<string, string>, registry: Record<string, string> | null,
  pages: Pick<RoutePage, 'page' | 'modules'>[], byBlob = false): Record<string, string> {
  const hash = (paths: Iterable<string>) => {
    const h = crypto.createHash('sha256');
    for (const f of [...paths].sort()) h.update(`${f} ${files[f]}\n`);
    return h.digest('hex').slice(0, 32);
  };
  const requires = new Map<string, string[]>(); // a chunk's `require("./x.js")` of other chunks (Rolldown's CommonJS output)
  const closure = (roots: string[]) => {
    const seen = new Set<string>();
    const visit = (f: string) => {
      if (seen.has(f) || !(f in files)) return;
      seen.add(f);
      if (!requires.has(f)) {
        const code = f.endsWith('.js') && f !== scriptChunk() ? fs.readFileSync(path.join(dir, byBlob ? files[f] : f), 'utf8') : '';
        requires.set(f, [...code.matchAll(/\brequire\("(\.\.?\/[^"]+)"\)/g)].map((m) => path.posix.join(path.posix.dirname(f), m[1])));
      }
      requires.get(f)!.forEach(visit);
    };
    roots.forEach(visit);
    return seen;
  };
  // what every screen runs: the runtime (islands.js, its chunks), the style table, fonts, the web islands page
  const base = Object.keys(files).filter((f) => f === 'islands.js' || f.startsWith('islands/next-native/') || !/^(islands\/|module-map\.json$)/.test(f));
  const out: Record<string, string> = { '*': hash(Object.keys(files).filter((f) => f !== 'module-map.json')) };
  for (const page of pages) out[page.page] = hash(closure([...base, ...(page.modules ?? []).flatMap((m) => registry?.[m] ?? [])]));
  return out;
}

/** The manifest fields every deployment carries (embedded and published), besides its files. */
export interface DeploymentInfo {
  deployment: string;
  pinnable: boolean;
  runtime: { abi: number; minAbi: number };
  /** when `next build` produced the deployment (ms since 1970; the embedded manifest takes its published one's): an
   *  app on a deployment built before `updates.requiredBefore` must update */
  builtAt: number;
  updates: Omit<NativeConfig['updates'], 'requiredBefore'> & { requiredBefore?: number };
  /** registry key → chunk; null when islands.js embeds its registry (not a deployment build) */
  registry: Record<string, string> | null;
  /** "[project]/<file>#<export>" → Server Action id of this build */
  actions: Record<string, string>;
  files: Record<string, string>;
  /** page (route table pattern, or an intercepting route's page) or `*` → its client files' hash (`clientHashes`) */
  client: Record<string, string>;
  publicHash: string | null;
  /** NEXT_PUBLIC_* / next.config env names whose values the client files inline → a hash of the value (`publicEnvHashes`):
   *  `next-native build` names the ones the server's deployment has otherwise (cli/server-env.ts) */
  publicEnv: Record<string, string>;
  /** The pages of this deployment a release build embeds (`bake`), by path → blob (publishPrerenders): the app's built-in
   *  pages while it runs the deployment. Not among `files`: an app adopts the deployment without waiting for them. */
  prerenders?: Record<string, string>;
}

/**
 * The values Next inlines into client code as `process.env.X` (clientEnv's define entries: NEXT_PUBLIC_*, next.config
 * `env`, compiler.define of process.env keys; not Next's own `__NEXT_*`), by name, each as sha256(value)[0:12]: the
 * binary's islands keep the values of the machine that built it until it adopts the server's deployment (SPEC §15), so
 * a `.env.local` with a local API URL is embedded while the server's deployment has its production one.
 */
export function publicEnvHashes(env: Record<string, string>, inlined?: (value: string) => boolean): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const name = /^process\.env\.(.+)$/.exec(k)?.[1];
    if (!name || /^(?:__NEXT_|NEXT_DEPLOYMENT_ID$|NEXT_SUPPORTS_IMMUTABLE_ASSETS$)/.test(name)) continue;
    if (inlined && !inlined(literal(v))) continue;
    out[name] = crypto.createHash('sha256').update(v).digest('hex').slice(0, 12);
  }
  return out;
}

/** A define entry's value as client code spells it: a JSON string's text, else the JSON. */
const literal = (v: string) => { try { const x: unknown = JSON.parse(v); return typeof x === 'string' ? x : v; } catch { return v; } };

/** Whether a deployment's client files (JS, HTML) contain a text. */
function inlinedIn(dir: string, files: Record<string, string>): (value: string) => boolean {
  let code: string | undefined;
  return (value) => !!value && (code ??= unescapeStrings(Object.keys(files).filter((f) => /\.(m?js|html)$/.test(f))
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n'))).includes(value);
}

/** String-literal escapes decoded: release chunks are ASCII-only (islands.ts MINIFY), so `app/café/actions.ts` is spelled
 *  `app/caf\u00E9/actions.ts` there (and a quote in a key may be backslash-escaped). */
const unescapeStrings = (code: string) => code.replace(/\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|(['"`$\\]))/g,
  (_, cp, u, x, ch) => ch ?? (cp ? String.fromCodePoint(parseInt(cp, 16)) : String.fromCharCode(parseInt(u ?? x, 16))));

/**
 * The Server Actions a deployment's client code names: islands stub them by key (`createServerReference("<key>")`,
 * server-actions.ts), web islands as `__nnWebAction("<key>", …)`; nothing else resolves a key (Flight payloads carry
 * ids). Next's manifest also lists inline actions (`$$RSC_SERVER_ACTION_0`), `'use cache'` functions and exports no
 * client imports, whose ids Next keeps out of every client bundle ("dead code elimination", data-security.md): the
 * manifest, a public static file, must not publish them (security-review).
 */
export function clientActions(dir: string, files: Record<string, string>, all: Record<string, string>): Record<string, string> {
  const keys = Object.keys(all);
  if (!keys.length) return {};
  const code = unescapeStrings(Object.keys(files).filter((f) => /\.(m?js|html)$/.test(f)).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n'));
  const named = (key: string) => ['"', "'", '`'].some((q) => code.includes(q + key + q)); // (any quotes a minifier picks)
  return Object.fromEntries(Object.entries(all).filter(([key]) => named(key)));
}

/**
 * A deployment's `updates` (docs/guides/updates.md): next-native.config.json's, with `requiredBefore` in ms: the
 * config's (an ISO date-time or ms, kept by every later deploy while it stays there) or, with
 * `NEXT_NATIVE_UPDATE_REQUIRED=1` (or `true`) in the build's environment, this build's own time (every app on an older
 * deployment must update); the later of the two. An unreadable date is reported and dropped.
 */
export function deploymentUpdates(updates: NativeConfig['updates'], builtAt: number, env: Record<string, string | undefined> = process.env,
  warn: (m: string) => void = (m) => console.warn(m)): DeploymentInfo['updates'] {
  // (the public keys are the binary's own: `signing` of the embedded manifest; a deployment never names whom to trust)
  const { requiredBefore: raw, publicKeys: _keys, firstLaunch: rawFirst, firstLaunchTimeout: rawTimeout, ...rest } = updates;
  let required: number | undefined;
  if (raw !== undefined) {
    const ms = typeof raw === 'number' ? raw : Date.parse(raw);
    if (Number.isFinite(ms)) required = ms;
    else warn(`next-native.config.json updates.requiredBefore: ${JSON.stringify(raw)} is not a date ("2026-12-01T12:00:00Z") or ms; ignored`);
  }
  if (/^(1|true)$/i.test(env.NEXT_NATIVE_UPDATE_REQUIRED ?? '')) required = Math.max(required ?? 0, builtAt);
  let firstLaunch: 'fallback' | 'require-latest' | 'embedded' | undefined;
  if (rawFirst !== undefined) {
    if (rawFirst === 'fallback' || rawFirst === 'require-latest' || rawFirst === 'embedded') firstLaunch = rawFirst;
    else warn(`next-native.config.json updates.firstLaunch: ${JSON.stringify(rawFirst)} is not "fallback", "require-latest" or "embedded"; ignored`);
  }
  let firstLaunchTimeout: number | undefined;
  if (rawTimeout !== undefined) {
    if (typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout >= 0) firstLaunchTimeout = rawTimeout;
    else warn(`next-native.config.json updates.firstLaunchTimeout: ${JSON.stringify(rawTimeout)} is not a non-negative number (ms); ignored`);
  }
  return {
    ...rest,
    ...(required !== undefined ? { requiredBefore: required } : {}),
    ...(firstLaunch !== undefined ? { firstLaunch } : {}),
    ...(firstLaunchTimeout !== undefined ? { firstLaunchTimeout } : {}),
  };
}

export function deploymentInfo(o: { projectDir: string; dir: string; key: string; pinnable: boolean; registry?: Record<string, string> | null; routing: Routing;
  /** clientEnv's define entries (publicEnvHashes) */
  env?: Record<string, string>;
  /** the published manifest's (the embedded bundle of the same build); default now */
  builtAt?: number; requiredBefore?: number }): DeploymentInfo {
  const files = filesTable(o.dir);
  const builtAt = o.builtAt ?? Date.now();
  const updates = deploymentUpdates(readConfig(o.projectDir).updates, builtAt);
  return {
    deployment: o.key,
    pinnable: o.pinnable,
    runtime: { abi: NN_ABI, minAbi: NN_MIN_ABI },
    builtAt,
    updates: o.requiredBefore !== undefined && !(updates.requiredBefore! >= o.requiredBefore) ? { ...updates, requiredBefore: o.requiredBefore } : updates,
    registry: o.registry ?? null,
    actions: clientActions(o.dir, files, readServerReferences(o.projectDir, 'release')),
    files,
    client: clientHashes(o.dir, files, o.registry ?? null, [...o.routing.pages, ...(o.routing.intercepts ?? [])]),
    publicHash: publicHash(o.projectDir),
    // only values the client files carry (public anyway): the manifest is a public file, and a value no client code
    // inlines (next.config `env` for the server, a NEXT_PUBLIC_ variable of the build machine) must not be named in it
    publicEnv: publicEnvHashes(o.env ?? {}, inlinedIn(o.dir, files)),
  };
}

/** The embedded manifest's shape (bundle.ts `Manifest`) without prerendered payloads, the server URL, the app's name and
 *  the bench config, which stay the binary's. */
export interface PublishedManifest extends DeploymentInfo {
  v: 2;
  /** When it was signed (ms since 1970): a release app never adopts a deployment older than one it took (rollback
   *  protection); `next-native ota sign --rollback` signs an older deployment again, later, for a deliberate rollback */
  seq: number;
  /** signed again by `next-native ota sign --rollback` */
  rollback?: true;
  mode: 'release';
  buildId: string;
  /** the deployment's Next version (as the embedded manifest's) */
  next: string | null;
  platform: Platform;
  initialRoute: string;
  routes: Record<string, never>;
  styles: 'styles.json';
  islands: 'islands.js' | null;
  instrumentation?: true;
  /** a file of the deployment (`files`): unchanged ids, the same blob */
  moduleMap: 'module-map.json';
  routing: Routing;
  web: { preload: 'idle' | 'lazy'; modules: Record<string, string>; pages?: string[] } | null;
  virtualList?: 'auto' | 'on' | 'off';
  presentation: Record<string, string> | null;
  routePresentations: RoutePresentation[] | null;
  images: ImageConfig | null;
  staleTimes: { dynamic: number; static: number } | null;
  cacheComponents: true | null;
  /** next.config `output: 'export'` (as the embedded manifest's): an app that adopted this deployment asks the export's
   *  host for each page's `.txt` file, not `?_rsc` */
  staticExport: { trailingSlash: boolean } | null;
}

export interface PublishOptions {
  projectDir: string;
  /** Next's output directory (the hook's `distDir`); default `.next` / NN_DIST_DIR */
  distDir?: string;
  platform?: Platform;
  /** default: deploymentKey() — the hook passes the build id it generated (src/next.ts) */
  key?: string;
  pinnable?: boolean;
  /** default: now (ms) */
  seq?: number;
}

/**
 * Builds a deployment's files from Next's compile output (no prerendered payloads are needed: this runs inside
 * `next build`, before static generation) and publishes them under `<distDir>/static/nn/`. Blobs are written only if
 * absent, so platforms (and deployments built into one directory) share them.
 */
export async function publishDeployment(o: PublishOptions): Promise<{ manifest: PublishedManifest; file: string; blobs: number; written: number; ms: number; signedBy: string[] }> {
  const t0 = performance.now();
  const projectDir = path.resolve(o.projectDir);
  const platform = o.platform ?? 'ios';
  const previous = process.env.NN_DIST_DIR;
  if (o.distDir) process.env.NN_DIST_DIR = path.resolve(projectDir, o.distDir);
  try {
    const dist = nextDir(projectDir);
    const config = readConfig(projectDir);
    const { key, pinnable } = o.key ? { key: o.key, pinnable: o.pinnable ?? false } : deploymentKey(projectDir);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(key)) throw new Error(`next-native: deployment key ${JSON.stringify(key)} is not [A-Za-z0-9_-]{1,64}`);
    const work = path.join(dist, 'cache', 'next-native', `publish-${platform}`);
    fs.rmSync(work, { recursive: true, force: true });
    fs.mkdirSync(work, { recursive: true });

    const styles = await bundleStyles({ projectDir, outDir: work, hrefs: manifestCssHrefs(projectDir), release: true, platform });
    const islands = await buildIslands({ projectDir, outFile: path.join(work, 'islands.js'), mode: 'release', loading: config.islands.loading,
      platform, deployment: true, deferScripts: true });
    if (!islands.ok) throw new Error(`next-native: islands build failed: ${islands.error}`);
    if (islands.leftOut?.length) console.warn(`next-native: ${leftOutWarning(islands)}`);
    const entry = islandsManifest(islands);
    const hasIslands = entry.islands !== null;
    if (!hasIslands) { fs.rmSync(path.join(work, 'islands.js'), { force: true }); fs.rmSync(path.join(work, 'islands'), { recursive: true, force: true }); }
    const webBuild = islands.web.length ? await buildWebIslands({ projectDir, outDir: work, mode: 'release', modules: islands.web, deps: islands.webDeps, css: styles.css, platform }) : null;
    // the same bytes as the embedded bundle's (bundle.ts): ids that did not move are the same blob
    fs.writeFileSync(path.join(work, 'module-map.json'), JSON.stringify(await buildModuleMap(projectDir, 'release')));

    const routing = await buildRouting(projectDir, 'release');
    const info = deploymentInfo({ projectDir, dir: work, key, pinnable, registry: hasIslands ? islands.registry : null, routing, env: await clientEnv(projectDir, 'release') });
    const blobDir = path.join(dist, 'static', 'nn', 'b');
    fs.mkdirSync(blobDir, { recursive: true });
    let written = 0;
    for (const [file, blob] of Object.entries(info.files)) {
      const dest = path.join(blobDir, blob);
      if (fs.existsSync(dest)) continue;
      fs.copyFileSync(path.join(work, file), dest);
      written++;
    }
    const manifest: PublishedManifest = {
      v: 2,
      seq: o.seq ?? Date.now(),
      ...info,
      mode: 'release',
      buildId: key,
      next: nextVersion(projectDir) || null,
      platform,
      initialRoute: config.initialRoute,
      routes: {},
      styles: 'styles.json',
      ...entry,
      moduleMap: 'module-map.json',
      routing,
      web: webManifest(islands, config.dom.preload, routing.pages, webBuild?.native),
      ...(config.virtualList && { virtualList: config.virtualList }),
      presentation: Object.keys(config.presentation).length ? config.presentation : null,
      routePresentations: routePresentations(config.routes, () => {}),
      images: await imageConfig(projectDir, 'release'),
      staleTimes: await staleTimes(projectDir, 'release'),
      cacheComponents: await cacheComponents(projectDir, 'release'),
      staticExport: await staticExport(projectDir, 'release'),
    };
    const file = path.join(dist, 'static', 'nn', key, `${platform}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const signing = manifestSigning(config.updates.publicKeys ?? [], key);
    fs.writeFileSync(file, signManifest(JSON.stringify(manifest), signing.keys));
    const expectsUpdates = config.serverUrl || process.env.NEXT_NATIVE_SERVER_URL || config.updates.publicKeys?.length;
    if (expectsUpdates && signing.warning && !warned.has(key)) { warned.add(key); console.warn(`next-native: ${signing.warning}`); } // (once for both platforms)
    fs.rmSync(work, { recursive: true, force: true });
    return { manifest, file, blobs: Object.keys(info.files).length, written, ms: +(performance.now() - t0).toFixed(1), signedBy: signing.keys.map((k) => k.id) };
  } finally {
    if (o.distDir) { if (previous === undefined) delete process.env.NN_DIST_DIR; else process.env.NN_DIST_DIR = previous; }
  }
}

const warned = new Set<string>();

/** The keys a deployment's manifest is signed with (ota-signing.ts) and the warning when apps would not adopt it. */
export function manifestSigning(publicKeys: string[], key: string): { keys: SigningKey[]; warning: string | null } {
  const { keys, missing } = signingKeys(publicKeys);
  return { keys, warning: unsignedWarning(key, publicKeys, keys, missing) };
}

/**
 * The second step, once Next has prerendered (src/next.cjs: the adapter's onBuildComplete, else the end of `next
 * build`): the pages a release build embeds (`bake`: the same `selectBaked`) as blobs, in the published manifest as
 * `prerenders`, the loading states their prerenders give the route table, which pages the server renders anew and which URLs
 * it decides (`publicServerRules`). Server-only facts (rewrites, the paths of a `dynamicParams = false` route) stay out of
 * the public manifest: the server applies them.
 */
export async function publishPrerenders(o: { projectDir: string; distDir?: string; platform: Platform; key?: string }):
  Promise<{ key: string; pages: number; bytes: number; written: number; proxied: number }> {
  const projectDir = path.resolve(o.projectDir);
  const previous = process.env.NN_DIST_DIR;
  if (o.distDir) process.env.NN_DIST_DIR = path.resolve(projectDir, o.distDir);
  try {
    const dist = nextDir(projectDir), config = readConfig(projectDir);
    const key = o.key ?? deploymentKey(projectDir).key, buildId = readBuildId(projectDir);
    const file = path.join(dist, 'static', 'nn', key, `${o.platform}.json`);
    const manifest = JSON.parse(splitSigned(fs.readFileSync(file)).payload) as PublishedManifest;
    const routing = await buildRouting(projectDir, 'release');
    const { pages, loading } = selectBaked(staticRoutes(projectDir), { bake: config.bake ?? defaultBake('server', o.platform), initialRoute: config.initialRoute,
      loadingFrom: routing.pages.flatMap((p) => (p.loadingState ? [p.loadingState.from] : [])), platform: o.platform, warn: () => {} });
    const blobDir = path.join(dist, 'static', 'nn', 'b');
    const prerenders: Record<string, string> = {};
    // a page the app's proxy runs on is left out: its blob, under /_next/static (which proxy matchers leave out, as Next
    // recommends), would answer anyone, whatever the proxy does at the page's URL (an auth redirect). The binary
    // still embeds it (bake); an app that adopts this deployment asks the server for it
    const proxied = proxyRuns(dist);
    const published = [...pages, ...loading].filter((r) => !proxied(r.route));
    let bytes = 0, written = 0;
    for (const r of published.sort((a, b) => a.route.localeCompare(b.route))) {
      const data = deploymentNeutral(fs.readFileSync(r.file), buildId, r.partial, key); // (?dpl= is the deployment id: the key)
      const blob = blobName(data, 'page.txt'); // (.txt: a type every host compresses)
      prerenders[r.route] = blob;
      bytes += data.length;
      const dest = path.join(blobDir, blob);
      if (fs.existsSync(dest)) continue;
      fs.writeFileSync(dest, data);
      written++;
    }
    const states = new Map(routing.pages.flatMap((p) => (p.loadingState && prerenders[p.loadingState.from] ? [[p.page, p.loadingState] as const] : [])));
    const anew = new Set(routing.pages.filter((p) => p.revalidate).map((p) => p.page));
    for (const p of manifest.routing.pages) {
      if (states.has(p.page)) p.loadingState = states.get(p.page);
      if (anew.has(p.page)) p.revalidate = true; // (the compile-time publish knows neither the prerenders nor the proxy)
    }
    // the app takes a built-in page for its link's answer without a request: not of a URL the server decides
    const server = publicServerRules(dist, Object.keys(prerenders));
    manifest.routing.serverRules = server; // (`[]` too: without it the app asks for every URL)
    // Next wrote the HTML after the compile hook. Replace only the evidence blob, preserving
    // the old content-addressed file and keeping proxy-protected markup out of public assets.
    const chunk = scriptChunk();
    if (manifest.files[chunk]) {
      const scripts = prerenderedScripts(projectDir);
      for (const route of Object.keys(scripts)) if (proxied(route)) delete scripts[route];
      const data = scriptChunkBytes(scripts);
      const blob = blobName(data, chunk);
      if (blob !== manifest.files[chunk]) {
        const dest = path.join(blobDir, blob);
        if (!fs.existsSync(dest)) { fs.writeFileSync(dest, data); written++; }
        manifest.files[chunk] = blob;
        manifest.client = clientHashes(blobDir, manifest.files, manifest.registry,
          [...manifest.routing.pages, ...(manifest.routing.intercepts ?? [])], true);
      }
    }
    // signed again (the same seq): what the first step signed changed
    fs.writeFileSync(file, signManifest(JSON.stringify({ ...manifest, prerenders }), manifestSigning(config.updates.publicKeys ?? [], key).keys));
    // a static export: Next copied `.next/static` into `out/` before this step (it runs as `next build` exits), so the
    // export's host would serve the manifest without its pages and none of their blobs (client-only-apps)
    const out = await staticExportDir(projectDir);
    if (out && fs.existsSync(path.join(out, '_next', 'static', 'nn', key))) {
      fs.copyFileSync(file, path.join(out, '_next', 'static', 'nn', key, `${o.platform}.json`));
      const blobs = new Set(Object.values(prerenders));
      if (manifest.files[chunk]) blobs.add(manifest.files[chunk]);
      for (const blob of blobs) {
        const dest = path.join(out, '_next', 'static', 'nn', 'b', blob);
        if (!fs.existsSync(dest)) fs.copyFileSync(path.join(blobDir, blob), dest);
      }
    }
    return { key, pages: Object.keys(prerenders).length, bytes, written, proxied: pages.length + loading.length - published.length };
  } finally {
    if (o.distDir) { if (previous === undefined) delete process.env.NN_DIST_DIR; else process.env.NN_DIST_DIR = previous; }
  }
}
