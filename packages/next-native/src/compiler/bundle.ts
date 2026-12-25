// The `nn` bundle (SPEC §4.1): everything the native shell embeds (release) or loads from the companion (dev).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { browserServer, readConfig, routePresentations, type BakePolicy, type NativeConfig, type RoutePresentation } from './config.ts';
import { fetchRemote, fontFormat, isRemote, PUBLIC_FONT_URL, remoteCacheDir, remoteFontName, remoteFontsNote, resolveRemoteImports } from './remote-css.ts';
import { describeFinding } from './dom.ts';
import { islandsManifest } from './islands-manifest.ts';
import { buildIslands, guardedNote, leftOutWarning, webManifest, type IslandsResult } from './islands.ts';
import { appBabelSkipped } from './app-babel.ts';
import { binaryNext } from './next-version.ts';
import { appFetch, applyDistDir, basePath, cacheComponents, clientEnv, imageConfig, moduleRoot, nextDir, nextVersion, readBuildId, recordedEnvNote, serverPath, staleTimes, staticExport, type ImageConfig } from './next-config.ts';
import { deploymentInfo, deploymentKey, type DeploymentInfo } from './ota.ts';
import { buildModuleMap, clientManifestFiles } from './module-map.ts';
import { renderPass, type RenderPassResult } from './render-pass.ts';
import { record, recordEntry, RECORD_FILE } from './web-islands-record.ts';
import { within } from './safe-path.ts';
import { buildIdOf, cssHrefs, fetchPayload, loadableSheets, manifestCssHrefs, nextStaticFile, referencedPublicFiles, referencedStaticImages, referencedStaticRouteFiles, sheetKey, sheetScopes, staticRoutes, stripDpl, type StaticRoute } from './next-output.ts';
import { buildRouting, type Routing } from './routing.ts';
import { convertStyles, type CssInput } from './styles/index.ts';
import { htmlClasses, scanRootFont } from './root-font.ts';
import { buildWebIslands, webIslandsCss } from './web-islands.ts';

/**
 * The shell the bundle is for. `android` changes only: fonts WOFF2 → TTF, payloads from
 * 64 KiB as zlib blocks, `@next-native/core/platform` and the `android` resolve condition in the islands (and in the web
 * islands page, `web/`), and `app.bundleId` = the Android applicationId.
 */
export type Platform = 'ios' | 'android';

export interface BundleOptions {
  projectDir: string;
  outDir: string;
  mode: 'release' | 'dev';
  serverUrl?: string | null;
  /** dev only: running `next dev` origin; payloads, CSS and fonts are fetched from it */
  devServer?: string;
  /** default `ios` */
  platform?: Platform;
  /** release: overrides next-native.config.json `bake` */
  bake?: BakePolicy;
  /** release: a dev or preview build, which also adopts unsigned deployments (`signing.unsigned`); store builds never do */
  unsignedUpdates?: boolean;
}

export interface Manifest extends Partial<DeploymentInfo> {
  v: 2;
  mode: 'release' | 'dev';
  buildId: string;
  /** the app's Next version (null: next does not resolve): the runtimes read Next 16.4's PrefetchHint numbering by it */
  next: string | null;
  initialRoute: string;
  /** The prerendered payloads the bundle embeds (`bake`), by path; `/_not-found` is the app's 404 page. */
  routes: Record<string, string>;
  /** Offline only: static GET paths below basePath → response files, separate from pages and public assets. */
  staticHandlers?: Record<string, string>;
  routing: Routing;
  styles: 'styles.json';
  islands: 'islands.js' | null;
  instrumentation?: true;
  moduleMap: 'module-map.json';
  serverUrl: string | null;
  app: { name: string; bundleId: string };
  /** client components rendered in web islands (SPEC §12): registry key -> reason; null when there are none */
  web: { preload: 'idle' | 'lazy'; modules: Record<string, string>; /** release: webManifest */ pages?: string[]; /** release: the native modules the page may call (web-islands.ts webNativeModules) */ native?: string[] } | null;
  /** Default for eligible lists. A local data-native-virtual-list takes precedence. */
  virtualList?: 'auto' | 'on' | 'off';
  /** next-native.config.json `presentation` (SPEC §10.1): default overlay policies; null when unset */
  presentation: Record<string, string> | null;
  /** next-native.config.json `routes` (SPEC §10.6a): route presentations, most specific first; null when unset */
  routePresentations: RoutePresentation[] | null;
  /** next-native.config.json `bench` (per-screen bench marks, NNScreenMarks.swift); null when unset */
  bench: NativeConfig['bench'] | null;
  /** next-native.config.json `launchSnapshot` (SPEC §4.4: the launch islands' last render in the first frame); null when off */
  launchSnapshot: true | null;
  /** next-native.config.json `prefetch` when not the default (links on, tabs off); null otherwise. The binary's, as
   *  `launchSnapshot` (an adopted deployment keeps it: iOS NNBundle, Android NNBundle.deployment) */
  prefetch: { links: boolean; tabs: boolean } | null;
  /** next.config `images` (next-config.ts imageConfig): native next/image's srcset; null when next.config cannot load */
  images: ImageConfig | null;
  /** next.config `output: 'export'` (next-config.ts staticExport): pages' payloads are `.txt` files; null otherwise */
  staticExport: { trailingSlash: boolean } | null;
  /** next.config `experimental.staleTimes` (next-config.ts staleTimes): the native routers' client cache; null: Next's defaults */
  staleTimes: { dynamic: number; static: number } | null;
  /** next.config `cacheComponents` (next-config.ts): the routers keep pages for forward as Next does; null: off */
  cacheComponents: true | null;
  /** next.config `basePath` (next-config.ts basePath): the path every server URL of the app starts with; null: none */
  basePath: { path: string; trailingSlash: boolean } | null;
  /** release: the Next releases this binary reads (next-version.ts `binaryNext`: the supported minors, its own deployment's
   *  when outside them); it never adopts a deployment of another Next, as one for another runtime ABI. Only the embedded
   *  manifest's counts (a published one has none); null: dev, and binaries before the check (they adopt any) */
  nextSupported?: string[] | null;
  /** release: whom the binary trusts to sign the deployments it adopts over the air (ota-signing.ts): `updates.publicKeys`;
   *  `unsigned`: a dev or preview build, which adopts unsigned deployments too. Only the embedded manifest's counts */
  signing?: { keys: string[]; unsigned: boolean } | null;
}

export interface BundleResult {
  manifest: Manifest;
  timings: Record<string, number>;
  warnings: string[];
  dom: IslandsResult['dom'];
  reactCompiler: IslandsResult['reactCompiler'];
  /** release: what the bundle embeds of the static routes (`bakeSummary` prints it) */
  baked: Baked | null;
  /** release: the Web APIs the islands left out (web-apis.ts; `webApisNote` prints them) */
  webApisLeftOut?: string[];
  /** the remote sheets' (`@import url(https://fonts.googleapis.com/…)`) fonts as one line for the build output (remote-css.ts) */
  remoteFonts?: string;
}

/** What a release bundle embeds of the app's statically prerendered routes (next-native.config.json `bake`). */
export interface Baked {
  policy: BakePolicy;
  /** pages embedded with the images they show */
  pages: string[];
  /** a prerendered page per route with an instant loading state, embedded for that state (no images) */
  loading: string[];
  /** static routes left to the server (fetched, and prefetched by links, at runtime) */
  fetched: number;
  /** payload bytes as stored (LZFSE / zlib blocks from 64 KiB) */
  pageBytes: number;
  /** files from public/: the baked pages' images and whatever the islands reference */
  images: number;
  imageBytes: number;
  /** the embedded public/ files of at least LARGE_FILE bytes, largest first (bakeSummary names them) */
  large?: { file: string; bytes: number }[];
}

/** An embedded public/ file this large is named in the build output: the web gets it resized by next/image, the app
 *  ships it as it is (vela-release-build: four photos were 16.8 MB of a 30 MB app). */
export const LARGE_FILE = 1_000_000;

/**
 * The static routes a release bundle embeds (`bake`, SPEC §4.1): `pages`, embedded with the images they show, and
 * `loading`. `shells` (the default with a server: E1) embeds the launch route, the
 * app's 404 page (shown for paths no route matches: iOS without asking the server, Android when the server cannot
 * answer), every static shell (a prerender with dynamic holes, Partial Prerendering: its static part shows at the tap,
 * the holes stream from the server) and every fallback shell (a page pattern's App Shell, "/blog/[slug]"), and one
 * prerendered page of each route with an instant loading state (`loadingFrom`, routing `loadingState`: the runtime cuts
 * it to the route's loading.tsx while the server answers, as a native app shows a skeleton from its code). A list adds
 * these complete pages (paths "/about" or page patterns "/product/[id]": E2 per route) to `shells`. `launch` (the
 * default before 2026-12-01) embeds only the launch route, the 404 page and the loading states; `all` every static
 * page; `none` nothing: even the launch route comes from the server. The same on iOS and Android.
 */
export function selectBaked(statics: StaticRoute[], o: { bake: BakePolicy; initialRoute: string; loadingFrom: string[]; platform: Platform; warn: (m: string) => void }):
  { pages: StaticRoute[]; loading: StaticRoute[] } {
  if (o.bake === 'all') return { pages: statics, loading: [] };
  if (o.bake === 'none') return { pages: [], loading: [] };
  const launch = o.initialRoute.split('?')[0];
  const listed = Array.isArray(o.bake) ? o.bake : [];
  const shells = o.bake !== 'launch';
  for (const w of listed) if (!statics.some((r) => r.route === w || r.page === w)) o.warn(`bake: ${w} is not a prerendered path or page pattern; it comes from the server`);
  const pages = statics.filter((r) => r.route === launch || r.route === '/_not-found' || (shells && (r.partial || r.route.includes('[')))
    || listed.some((w) => r.route === w || r.page === w));
  const loading = statics.filter((r) => o.loadingFrom.includes(r.route) && !pages.includes(r));
  return { pages, loading };
}

/**
 * `bake` when next-native.config.json leaves it out: `shells` with a server, on iOS and Android (both prefetch links and
 * show loading states: static shells since
 * skew-lab-decisions); `all` without one (nothing could be fetched).
 */
export function defaultBake(server: string | null | undefined, _platform?: Platform): BakePolicy {
  return server ? 'shells' : 'all';
}

/** One line for the build output: the Web APIs a release build left out of the islands (web-apis.ts). */
export const webApisNote = (left: string[]) =>
  `Web APIs left out of the islands bundle (no bundled code names them): ${left.join(', ')}; next-native.config.json "islands": { "webApis": [...] } keeps one`;

/** One line for the build output: what the bundle embeds and what comes from the server. */
export function bakeSummary(b: Baked): string {
  const mb = (n: number) => `${(n / 1e6).toFixed(2)} MB`;
  const list = (r: string[]) => (r.length > 4 ? `${r.slice(0, 4).join(', ')}, …` : r.join(', '));
  const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
  const loading = b.loading.length ? ` + ${b.loading.length} for loading states` : '';
  const large = b.large?.length
    ? `\n  ${count(b.large.length, 'public file')} over 1 MB (${mb(b.large.reduce((n, f) => n + f.bytes, 0))}): `
      + `${b.large.map((f) => `public/${f.file} ${mb(f.bytes)}`).join(', ')}; the app embeds them as they are (client code `
      + `or an embedded page names them) and the server's next/image resizes them only for the web: smaller files shrink the app`
    : '';
  return `bake ${JSON.stringify(b.policy)}: ${count(b.pages.length, 'page')}${b.pages.length ? ` (${list(b.pages)})` : ''}${loading}, ${mb(b.pageBytes)}; `
    + `${count(b.images, 'image')}, ${mb(b.imageBytes)}; ${count(b.fetched, 'static route')} from the server${large}`;
}

// `?dpl=<id>` with a deploymentId; `immutable/`: Turbopack's content-hashed assets where the host supports them (Vercel)
const FONT_URL = /^\/_next\/static\/(?:immutable\/)?media\/([^/?#]+)(?:\?[^#]*)?$/;

/**
 * Release payloads of at least one block are stored LZFSE-compressed in 64 KiB blocks as `<route>.rscz` (the format
 * `compression_tool -A lzfse -b 64k` writes; read by NNPayloadFile.swift): the app gets smaller, and the rows of a
 * long list stay compressed in memory until they are shown. Without macOS's compression_tool they stay `.rsc`.
 */
export const COMPRESS_FROM = 64 * 1024;
const compressionTool = '/usr/bin/compression_tool';

/**
 * Android's `.rscz` (read by the runtime's payload file and the stub's NNPayloadZ): the layout of the LZFSE files
 * above with zlib (RFC 1950, level 9) in place of LZFSE: "pbzz" and the block size as a big-endian UInt64, then per
 * block its raw and stored sizes (big-endian UInt64) and the bytes, stored as is when zlib does not make them smaller.
 * Every block but the last holds exactly `blockSize` bytes, so a byte range maps to its blocks without an index.
 */
export function zlibBlocks(data: Buffer, blockSize = COMPRESS_FROM): Buffer {
  const head = Buffer.alloc(12);
  head.write('pbzz', 0, 'ascii');
  head.writeBigUInt64BE(BigInt(blockSize), 4);
  const parts: Buffer[] = [head];
  for (let at = 0; at < data.length; at += blockSize) {
    const raw = data.subarray(at, at + blockSize);
    const z = zlib.deflateSync(raw, { level: 9 });
    const body = z.length < raw.length ? z : raw;
    const sizes = Buffer.alloc(16);
    sizes.writeBigUInt64BE(BigInt(raw.length), 0);
    sizes.writeBigUInt64BE(BigInt(body.length), 8);
    parts.push(sizes, body);
  }
  return Buffer.concat(parts);
}

/** The bytes of a `.rscz` written by zlibBlocks (tests, tools). */
export function readZlibBlocks(file: Buffer): Buffer {
  if (file.toString('ascii', 0, 4) !== 'pbzz') throw new Error('not a pbzz payload');
  const out: Buffer[] = [];
  for (let at = 12; at < file.length;) {
    const raw = Number(file.readBigUInt64BE(at)), size = Number(file.readBigUInt64BE(at + 8));
    const body = file.subarray(at + 16, at + 16 + size);
    out.push(raw === size ? body : zlib.inflateSync(body));
    at += 16 + size;
  }
  return Buffer.concat(out);
}

/** The render pass's deployment data: the registry and the Flight ids of its modules (as native hands them over). */
async function passDeployment(projectDir: string, registry: Record<string, string>) {
  const map = await buildModuleMap(projectDir, 'release');
  return { registry, idMap: Object.fromEntries(Object.entries(map).filter(([, m]) => m.path && registry[m.path]).map(([id, m]) => [id, m.path!])) };
}
/** What the render pass found, for the build's output (island-safety-net). */
export function renderPassNotes(pass: RenderPassResult, added: string[]): string[] {
  return [
    `render pass: ${pass.islands} client component(s) of ${pass.routes} prerendered route(s) rendered in ${pass.ms} ms${pass.cached ? ' (the last build\'s pass: nothing changed)' : ''}; ${pass.found.length} need a DOM`
      + (added.length ? ` (recorded in ${RECORD_FILE}, built as web islands: ${added.join(', ')})` : ''),
    ...pass.found.map((f) => `web island (render pass): ${f.key.replace(/^\[project\]\//, '')}: ${f.why}`),
    ...(pass.skipped.length ? [`render pass: payload not read: ${pass.skipped.join(', ')}`] : []),
    ...(pass.notChecked.length ? [`render pass: not checked (they threw an error of their own first): ${pass.notChecked.map((n) => `${n.key.replace(/^\[project\]\//, '')} (${n.error.split('\n')[0].slice(0, 80)})`).join(', ')}`] : []),
  ];
}
/** The registry has client entries. Proxies may also be imports inside them, or just some exports of a module.
 *  Neither the number of views nor the amount of time spent rendering them follows from these counts. */
export function webIslandCount(r: Pick<IslandsResult, 'web' | 'modules'>): string {
  const by = (reason: string) => r.web.filter((m) => m.reason === reason).length;
  const registry = new Set(r.modules);
  const entries = r.web.filter(m => registry.has(m.key)).length;
  const outside = r.web.length - entries;
  const total = `${r.web.length} module${r.web.length === 1 ? '' : 's'}`;
  const count = !registry.size ? `${total} (empty client registry)`
    : outside ? `${total} (${entries} of ${registry.size} in the client registry, ${outside} outside)`
    : `${entries} of ${registry.size} client modules (${Math.round(100 * entries / registry.size)} %)`;
  return `web islands: ${count}: "use web" ${by('use web')}, config ${by('config')}, recorded ${by('recorded')}, DOM scan ${by('auto')}`
    + (by('on error') ? `, on first error ${by('on error')}` : '')
    + (entries - by('on error') > registry.size / 2 ? ' — more than half of client entries have web island proxies' : '');
}

/** `partial`: a static shell, written with Next's marker byte for a partial response (`~`) in front. */
export async function writePayload(file: string, dest: string, partial = false, platform: Platform = 'ios'): Promise<string> {
  if (partial) fs.writeFileSync(dest, Buffer.concat([Buffer.from('~'), fs.readFileSync(file)]));
  const source = partial ? dest : file;
  if (fs.statSync(source).size < COMPRESS_FROM || (platform === 'ios' && !fs.existsSync(compressionTool))) {
    if (!partial) fs.copyFileSync(file, dest);
    return dest;
  }
  if (platform === 'android') fs.writeFileSync(`${dest}z`, zlibBlocks(fs.readFileSync(source)));
  else await promisify(execFile)(compressionTool, ['-encode', '-A', 'lzfse', '-b', '64k', '-i', source, '-o', `${dest}z`]);
  if (partial) fs.rmSync(dest);
  return `${dest}z`;
}

/** Conversions one at a time: wawoff2 returns a view into its WebAssembly heap, which the next conversion overwrites
 *  (concurrent conversions wrote each other's bytes: the demo's TTFs were garbage that Android's Font.Builder rejects). */
let woff2Queue: Promise<unknown> = Promise.resolve();

/** WOFF2 → TTF (wawoff2, Google's woff2 decoder): Android's Typeface and Font builders reject WOFF2. */
export async function woff2ToTtf(data: Buffer): Promise<Buffer> {
  const run = woff2Queue.then(async () => {
    const { default: wawoff2 } = await import('wawoff2');
    const out = Buffer.from(await wawoff2.decompress(data)); // copied before any other conversion runs
    const tag = out.subarray(0, 4).toString('latin1');
    if (out.length < 12 || (out.readUInt32BE(0) !== 0x00010000 && tag !== 'OTTO' && tag !== 'true')) {
      throw new Error('WOFF2 → TTF: the decoder did not return an sfnt font');
    }
    return out;
  });
  woff2Queue = run.catch(() => {});
  return run;
}

/** WOFF 1 → sfnt (TTF / OTF): the table directory rebuilt, zlib-compressed tables inflated. Android's Typeface rejects
 *  WOFF as it does WOFF2 ("maybe invalid font data"); create-next-app's `localFont({ src: './fonts/GeistVF.woff' })`
 *  is one (form-builder:). */
export function woffToSfnt(data: Buffer): Buffer {
  if (data.length < 44 || data.toString('latin1', 0, 4) !== 'wOFF') throw new Error('WOFF → sfnt: not a WOFF file');
  const n = data.readUInt16BE(12);
  const tables = Array.from({ length: n }, (_, i) => {
    const e = 44 + i * 20;
    const [tag, offset, comp, orig, sum] = [0, 4, 8, 12, 16].map((k) => data.readUInt32BE(e + k));
    const raw = data.subarray(offset, offset + comp);
    const body = comp < orig ? zlib.inflateSync(raw) : raw;
    if (body.length !== orig) throw new Error('WOFF → sfnt: a table does not inflate to its length');
    return { tag, sum, body };
  });
  const log = Math.floor(Math.log2(n));
  const head = Buffer.alloc(12 + n * 16);
  head.writeUInt32BE(data.readUInt32BE(4), 0); // flavor: 0x00010000 (TrueType) or 'OTTO'
  head.writeUInt16BE(n, 4); head.writeUInt16BE(2 ** log * 16, 6); head.writeUInt16BE(log, 8); head.writeUInt16BE(n * 16 - 2 ** log * 16, 10);
  const parts: Buffer[] = [head];
  let at = head.length;
  tables.forEach((t, i) => {
    head.writeUInt32BE(t.tag, 12 + i * 16); head.writeUInt32BE(t.sum, 16 + i * 16); head.writeUInt32BE(at, 20 + i * 16); head.writeUInt32BE(t.body.length, 24 + i * 16);
    const pad = (4 - (t.body.length % 4)) % 4;
    parts.push(t.body, Buffer.alloc(pad)); at += t.body.length + pad;
  });
  return Buffer.concat(parts);
}

/**
 * Converts the given CSS chunks into `styles.json` and copies the fonts it references into `fonts/` (font urls are
 * rewritten to "fonts/<file>"; on Android a WOFF2 or WOFF file becomes "fonts/<name>.ttf"). CSS and fonts come from .next
 * (release) or from the dev server (dev).
 */
export async function bundleStyles(o: { projectDir: string; outDir: string; hrefs: string[]; devServer?: string; release: boolean; platform?: Platform;
  rootClasses?: string[] }) {
  const ttf = o.platform === 'android';
  // next.config basePath: Next serves `/_next` and `public/` below it (`/docs/_next/static/…`, `/docs/a.woff2`): the
  // path below it names the file
  const base = (await basePath(o.projectDir, o.release ? 'release' : 'dev'))?.path ?? '';
  const local = (url: string) => (base && (url === base || url.startsWith(base + '/')) ? url.slice(base.length) || '/' : url);
  const cacheDir = remoteCacheDir(o.projectDir);
  const load = async (href: string): Promise<Buffer> => {
    if (isRemote(href) && !local(new URL(href).pathname).startsWith('/_next/')) return fetchRemote(href, cacheDir); // remote-css.ts
    if (!o.devServer) {
      const own = local(href);
      // the build's own file, also behind a next.config assetPrefix path (`/demo-assets/_next/static/…`: it was read
      // as public/demo-assets/… and failed the build; next-docs-feature-audit)
      return fs.readFileSync(own.startsWith('/_next/') || own.includes('/_next/static/') ? nextStaticFile(o.projectDir, own)
        : within(path.join(o.projectDir, 'public'), decodeURIComponent(new URL(own, 'nn://app/').pathname)));
    }
    const res = await appFetch(new URL(href, o.devServer));
    if (!res.ok) throw new Error(`GET ${href} from ${o.devServer}: HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  };
  // a stylesheet of another origin (a font service's `<link rel="stylesheet" href="https://api.fontshare.com/v2/css?…">`
  // in a layout): fetched as a remote @import's sheet is (remote-css.ts: Chrome's answer, cached; it was read as
  // public/v2/css and failed the build: corpus-new-apps-3). An absolute URL of the app's own `/_next/` files
  // (next.config assetPrefix on a CDN, with or without a path: `https://cdn.example.com/app/_next/static/…`) reads the
  // build's file. Another scheme (`//host/x.css` resolves to https) is left out with a warning.
  const skipped: string[] = [];
  const hrefs = o.hrefs.flatMap((href) => {
    if (!/^(?:[a-z][a-z\d+.-]*:)?\/\//i.test(href)) return [href];
    const u = new URL(href, 'https://app/');
    if (/^https?:$/.test(u.protocol) && (local(u.pathname).startsWith('/_next/') || u.pathname.includes('/_next/static/'))) return [u.pathname];
    if (/^https?:$/.test(u.protocol)) return [u.href];
    skipped.push(`stylesheet ${href} is another origin's: left out of the native styles (a browser loads it at run time)`);
    return [];
  });
  // release: the sheets of layouts and pages below the root layouts apply once a shown payload linked them (scope); a
  // next/dynamic import's once a shown payload has the chunks of a page that loads it (chunks)
  const manifests = o.release ? clientManifestFiles(o.projectDir, 'release') : [];
  const loadable = o.release ? loadableSheets(o.projectDir, manifests) : new Map<string, string[][] | null>();
  const scopes = o.release ? sheetScopes(o.projectDir, loadable, manifests) : new Map<string, 'route' | 'root'>();
  const own: CssInput[] = (await Promise.all(hrefs.map(async (href) => {
    const scope = scopes.get(sheetKey(href)), chunks = scope && loadable.get(sheetKey(href));
    const text = await load(href).catch((e) => {
      if (!isRemote(href)) throw e;
      skipped.push(`stylesheet ${href}: not fetched (${(e as Error).message}): left out of the native styles (a browser loads it at run time)`);
      return null;
    });
    return text && { href, css: stripDpl(text.toString('utf8')), ...(scope ? { scope } : {}), ...(chunks ? { chunks } : {}) };
  }))).filter((x) => x !== null);
  // `@import url(https://fonts.googleapis.com/…)`: the sheet fetched and converted before its importer (remote-css.ts)
  const remote = await resolveRemoteImports(own, cacheDir);
  const css = remote.inputs;
  skipped.push(...remote.warnings);
  const fonts = new Map<string, string>(); // bundle path -> public url
  // a public/ font by its file name (release: when the file is there; dev: the dev server serves it)
  const publicFont = (url: string) => {
    const m = PUBLIC_FONT_URL.exec(url);
    const name = m && decodeURIComponent(m[1]);
    if (!name || /[/\\]/.test(name)) return undefined; // (`..%2F`: a file name, never a path)
    if (!o.devServer && !fs.existsSync(within(path.join(o.projectDir, 'public'), decodeURIComponent(new URL(url, 'nn://app/').pathname)))) return undefined;
    return name;
  };
  // a script of the app setting <html>'s font size, the text-scale opt-in: rem resolves at run time (root-font.ts)
  const rootFont = scanRootFont(o.projectDir);
  const { table, warnings } = convertStyles(css, {
    rootFontScript: !!rootFont.script,
    rootVarScript: !!rootFont.vars,
    sourceVars: rootFont.sourceVars,
    textScale: !!rootFont.textScale,
    rootClasses: o.rootClasses,
    rewriteUrl: (url) => {
      // a font file of another site (a remote sheet's @font-face): embedded under its URL's hash
      const file = isRemote(url) && !local(new URL(url).pathname).startsWith('/_next/') ? remoteFontName(url)
        : FONT_URL.exec(local(url))?.[1] ?? publicFont(local(url));
      if (!file) return url;
      const dest = `fonts/${ttf ? file.replace(/\.woff2?$/i, '.ttf') : file}`;
      fonts.set(dest, url);
      return dest;
    },
  });
  if (o.release) table.unsupported = {}; // the per-class report only drives the dev overlay
  fs.writeFileSync(path.join(o.outDir, 'styles.json'), JSON.stringify(table));
  fs.mkdirSync(path.join(o.outDir, 'fonts'), { recursive: true });
  const remoteFonts = { families: new Set<string>(), files: 0, bytes: 0 };
  for (const [family, f] of Object.entries(table.fonts)) if (f.faces.some((x) => x.files.some((u) => u.url.startsWith('fonts/r-')))) remoteFonts.families.add(family);
  await Promise.all([...fonts].map(async ([dest, url]) => {
    let data = await load(url).catch((e) => {
      if (!isRemote(url)) throw e;
      skipped.push(`font ${url}: not fetched (${(e as Error).message}): text in it draws in the next family`);
      return null;
    });
    if (!data) return;
    // by the bytes: a font service's URL need not end in its format (Adobe Fonts: `…/l?primer=…&fvd=n4`)
    const format = fontFormat(data);
    if (ttf) data = format === 'woff2' ? await woff2ToTtf(data) : format === 'woff' ? woffToSfnt(data) : data;
    if (isRemote(url)) { remoteFonts.files++; remoteFonts.bytes += data.length; }
    fs.writeFileSync(path.join(o.outDir, dest), data);
  }));
  // background images the CSS draws (`url()` layers): a release bundle carries the app's, at the path the runtime's
  // asset lookup tries first (`public/_next/static/media/…`), so they show without the server
  const images = new Set<string>();
  if (o.release) for (const m of JSON.stringify(table).matchAll(/url\(\\"((?:\/[^"\\?#]*)?\/_next\/static\/(?:immutable\/)?media\/[^"\\?#]+)/g)) {
    if (local(m[1]).startsWith('/_next/')) images.add(m[1]);
  }
  await Promise.all([...images].map(async (url) => {
    const dest = within(path.join(o.outDir, 'public'), local(url));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, await load(url));
  }));
  return { warnings: [...skipped, ...warnings], fonts: fonts.size, images: images.size, css: webIslandsCss(css), // the size line names every remote sheet: another origin's <link> (`own`, fetched) as well as a remote @import's
    remoteFonts: remoteFontsNote([...own.flatMap((i) => (isRemote(i.href) ? [i.href] : [])), ...remote.sheets], remoteFonts) };
}

export async function buildBundle(o: BundleOptions): Promise<BundleResult> {
  const restore = await applyDistDir(path.resolve(o.projectDir), o.mode === 'dev' ? 'dev' : 'release');
  try { return await bundleFrom(o); } finally { restore(); }
}

async function bundleFrom(o: BundleOptions): Promise<BundleResult> {
  const t0 = performance.now();
  const timings: Record<string, number> = {};
  const warnings: string[] = [];
  let mark = t0;
  const lap = (name: string) => { const now = performance.now(); timings[name] = +(now - mark).toFixed(1); mark = now; };

  const projectDir = path.resolve(o.projectDir);
  const outDir = path.resolve(o.outDir);
  const inside = path.relative(outDir, projectDir);
  if (!inside.startsWith('..') && !path.isAbsolute(inside)) throw new Error(`refusing to clean outDir ${outDir}: it contains the project`);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, 'routes'), { recursive: true });
  const config = readConfig(projectDir);
  const release = o.mode === 'release';
  const presentations = routePresentations(config.routes, (m) => warnings.push(m));
  if (release && presentations?.some((p) => p.presentation === 'browser') && !browserServer(o.serverUrl ?? config.serverUrl)) {
    throw new Error('routes presentation "browser" needs an HTTP(S) serverUrl for the full web page. For a bundled component use "use web" instead.');
  }
  const platform: Platform = o.platform ?? 'ios';
  if (!release && !o.devServer) throw new Error('buildBundle: dev mode needs devServer (the `next dev` origin)');
  const envNote = release ? await recordedEnvNote(projectDir) : null; // (`--skip-next-build` in another environment)
  if (envNote) warnings.push(envNote);

  // 1. routes: the baked prerendered payloads (release) or a snapshot of the initial route from the dev server
  // release: read first, its loading states pick pages to embed (dev reads it last, after `next dev` wrote its rules)
  const routing = release ? await buildRouting(projectDir, o.mode) : null;
  const routes: Record<string, string> = {};
  /** CSS chunks of the payloads the style table covers: every static page's in release, baked or not (same table whatever
   *  is baked), in payload order. Each payload is read and dropped: a docs site has hundreds of MB of them. */
  const payloadCss: string[] = [];
  /** payloads shown as they are (their images are bundled) */
  const shown: string[] = [];
  /** the classes the root layouts put on <html> (root-font.ts htmlClasses): whether rem resolves at run time */
  const rootClasses = new Set<string>();
  let buildId: string;
  let baked: Baked | null = null;
  if (release) {
    buildId = readBuildId(projectDir);
    const statics = staticRoutes(projectDir);
    const loadingFrom = routing!.pages.flatMap((p) => (p.loadingState ? [p.loadingState.from] : []));
    const server = o.serverUrl ?? config.serverUrl;
    const bake = o.bake ?? config.bake ?? defaultBake(server, platform);
    if (!server && bake !== 'all') warnings.push(`bake ${JSON.stringify(bake)} without serverUrl: the pages it leaves out cannot be shown`);
    const { pages, loading } = selectBaked(statics, { bake, initialRoute: config.initialRoute, loadingFrom, platform, warn: (m) => warnings.push(m) });
    for (const r of statics) {
      const text = fs.readFileSync(r.file, 'utf8');
      payloadCss.push(...cssHrefs(text));
      for (const c of htmlClasses(text)) rootClasses.add(c);
    }
    const embed = [...pages, ...loading].sort((a, b) => a.route.localeCompare(b.route));
    const files = await Promise.all(embed.map((r) => {
      if (pages.includes(r)) shown.push(fs.readFileSync(r.file, 'utf8'));
      fs.mkdirSync(path.dirname(path.join(outDir, r.bundlePath)), { recursive: true });
      return writePayload(r.file, path.join(outDir, r.bundlePath), r.partial, platform);
    }));
    embed.forEach((r, i) => { routes[r.route] = bundleRelative(outDir, files[i]); });
    // a loading state whose page is not embedded is left to the server, and so is the 404 of a `dynamicParams = false`
    // route whose prerendered params are not all embedded (the runtime takes "not in the bundle" for "not prerendered")
    for (const p of routing!.pages) {
      if (p.loadingState && !routes[p.loadingState.from]) delete p.loadingState;
      if (p.dynamicParams === false && statics.some((r) => r.page === p.page && !routes[r.route])) delete p.dynamicParams;
    }
    const launch = config.initialRoute.split('?')[0];
    if (!statics.some((r) => r.route === launch)) warnings.push(initialRouteWarning(projectDir, routing!, config.initialRoute));
    baked = {
      policy: bake, pages: pages.map((r) => r.route), loading: loading.map((r) => r.route), fetched: statics.length - embed.length,
      pageBytes: files.reduce((n, f) => n + fs.statSync(f).size, 0), images: 0, imageBytes: 0,
    };
  } else {
    const payload = await fetchPayload(o.devServer!, serverPath(config.initialRoute, await basePath(projectDir, o.mode)));
    const bundlePath = `routes/${config.initialRoute === '/' ? 'index' : config.initialRoute.slice(1)}.rsc`;
    fs.mkdirSync(path.dirname(within(outDir, bundlePath)), { recursive: true });
    fs.writeFileSync(within(outDir, bundlePath), payload);
    payloadCss.push(...cssHrefs(payload));
    for (const c of htmlClasses(payload)) rootClasses.add(c);
    shown.push(payload);
    routes[config.initialRoute] = bundlePath;
    buildId = buildIdOf(payload) ?? 'development';
  }
  lap('routes');

  // 2. styles + fonts: CSS chunks in cascade order (payload order first, then CSS of dynamic routes)
  const hrefs = [...new Set([...payloadCss, ...(release ? manifestCssHrefs(projectDir) : [])])];
  const styles = await bundleStyles({ projectDir, outDir, hrefs, devServer: o.devServer, release, platform, rootClasses: [...rootClasses] });
  warnings.push(...styles.warnings);
  lap('styles');

  // 3. client components + module map
  const islandsFile = path.join(outDir, 'islands.js');
  // release: the deployment's registry, id map and action ids are data (ota.ts), so a server-only redeploy leaves
  // every JS file of the app as it is (both platforms adopt deployments, SPEC §15)
  const islandsOptions = { projectDir, outFile: islandsFile, mode: o.mode, loading: config.islands.loading, platform, deployment: release };
  let islands = await buildIslands(islandsOptions);
  if (!islands.ok) throw new Error(`islands build failed: ${islands.error}`);
  // island-safety-net: the prerendered routes' client components render once here (render-pass.ts); what would fall back
  // to a web island on a device is recorded and built as a web island from the start
  if (release && islands.modules.length && process.env.NN_RENDER_PASS !== '0') {
    let added: string[] = [];
    try {
      const pass = await renderPass({ projectDir, nextDir: nextDir(projectDir), islandsFile, deployment: () => (islands.registry ? passDeployment(projectDir, islands.registry) : Promise.resolve(undefined)) });
      const root = await moduleRoot(projectDir, o.mode);
      added = record(projectDir, pass.found.map((f) => ({ entry: recordEntry(projectDir, root, f.key), why: f.why })), 'next-native build (render pass)');
      warnings.push(...renderPassNotes(pass, added));
    } catch (e) {
      warnings.push(`render pass failed (the runtime safety net still catches what it would have): ${(e as Error).stack ?? e}`);
    }
    if (added.length) {
      islands = await buildIslands(islandsOptions);
      if (!islands.ok) throw new Error(`islands build failed: ${islands.error}`);
    }
  }
  if (islands.leftOut?.length) warnings.push(leftOutWarning(islands));
  if (release && islands.guarded) warnings.push(guardedNote(islands));
  const entry = islandsManifest(islands);
  const hasIslands = entry.islands !== null;
  const islandsFiles = [islandsFile, ...(islands.chunks ?? []).map((c) => path.join(outDir, c.file))];
  if (!hasIslands) {
    fs.rmSync(islandsFile);
    fs.rmSync(islandsFile.replace(/\.js$/, ''), { recursive: true, force: true });
  }
  const reasons = Object.fromEntries(islands.web.map((m) => [m.key, m.why]));
  for (const f of islands.dom) warnings.push(`${reasons[f.boundary] ? 'web island' : 'needs a DOM (dom.fallback is off)'}: ${describeFinding(f)}`);
  for (const l of islands.webDeps?.lifted ?? []) warnings.push(`web island (moved up): ${l}`);
  if (islands.web.length) warnings.push(webIslandCount(islands));
  if (islands.reactCompiler?.missing) warnings.push(`React Compiler (${islands.reactCompiler.from}): ${islands.reactCompiler.missing}`);
  for (const p of await appBabelSkipped(projectDir, o.mode)) warnings.push(`Babel config: preset ${p} is not run on the islands bundle (only the config's plugins are)`);
  const offline = release && baked?.policy === 'all' && !(o.serverUrl ?? config.serverUrl);
  let webChunks: string[] = [];
  const webBuild = islands.web.length ? await buildWebIslands({
    projectDir, outDir, mode: o.mode, modules: islands.web, deps: islands.webDeps, css: styles.css, platform,
    onReleaseChunks: offline ? (code) => { webChunks = code; } : undefined,
  }) : null;
  lap('islands');
  fs.writeFileSync(path.join(outDir, 'module-map.json'), JSON.stringify(await buildModuleMap(projectDir, o.mode)));
  lap('moduleMap');

  // 4. public assets referenced by the baked pages or the islands (the server has the others; below next.config basePath)
  const manifestBase = await basePath(projectDir, o.mode);
  const chunks = hasIslands ? islandsFiles.map((f) => fs.readFileSync(f, 'utf8')).concat(webChunks) : webChunks;
  const texts = [...shown, ...chunks];
  const publicFiles = referencedPublicFiles(projectDir, texts, manifestBase?.path || undefined, offline ? chunks : []);
  const imported = new Set(offline ? referencedStaticImages(projectDir, texts) : []);
  for (const rel of new Set([...publicFiles, ...imported])) {
    const dest = path.join(outDir, 'public', rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const src = imported.has(rel) ? path.join(nextDir(projectDir), rel.slice('_next/'.length)) : path.join(projectDir, 'public', rel);
    fs.copyFileSync(src, dest);
    if (!baked) continue;
    const bytes = fs.statSync(dest).size;
    baked.images++; baked.imageBytes += bytes;
    if (bytes >= LARGE_FILE) (baked.large ??= []).push({ file: rel, bytes });
  }
  // A URL can be both a handler and another URL's parent. Give each body its own directory and
  // keep its filename for MIME lookup and downloads. A real public file still wins at the same URL.
  const staticHandlers: Record<string, string> = {};
  if (offline) {
    const handlers = referencedStaticRouteFiles(projectDir, texts, manifestBase?.path || undefined);
    for (const [i, { route, file }] of handlers.entries()) {
      if (fs.statSync(within(path.join(outDir, 'public'), route), { throwIfNoEntry: false })?.isFile()) continue;
      const name = `handlers/${i}/${path.posix.basename(route)}`;
      const dest = within(outDir, name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(file, dest);
      staticHandlers[route] = name;
    }
  }
  baked?.large?.sort((a, b) => b.bytes - a.bytes);
  lap('public');

  // release: the binary's first deployment (ota.ts, SPEC §15): its key and its files by content, so a later deployment's
  // blobs that the app bundle already has are never downloaded
  const routingTable = routing ?? await buildRouting(projectDir, o.mode); // dev: read last, after `next dev` wrote its rules
  const dpl = release ? deploymentKey(projectDir, buildId) : null;
  // the same build's published manifest gives its build time and required mark (withNextNative published it in next build)
  const published = dpl ? publishedInfo(path.join(nextDir(projectDir), 'static', 'nn', dpl.key, `${platform}.json`)) : {};
  const deployment = dpl ? deploymentInfo({ projectDir, dir: outDir, ...dpl, ...published, registry: hasIslands ? islands.registry : null, routing: routingTable, env: await clientEnv(projectDir, 'release') }) : {};
  // the app never renders a page another deployment rendered with this build's code (SPEC §15.1): it adopts that
  // deployment, which needs it published (next.config wrapped in withNextNative, §15.2); without, after a redeploy every
  // page the app takes from the server shows an error until the app is updated
  if (dpl && (o.serverUrl ?? config.serverUrl) && !fs.existsSync(path.join(nextDir(projectDir), 'static', 'nn', dpl.key, `${platform}.json`))) {
    warnings.push(`the deployment ${dpl.key} is not published (wrap next.config in withNextNative from @next-native/core/next): after a redeploy the app cannot adopt the server's deployment, and the pages it takes from the server (bake ${JSON.stringify(baked?.policy ?? 'all')}) show an error until the app is updated (SPEC §15)`);
  }
  const manifest: Manifest = {
    v: 2,
    ...deployment,
    mode: o.mode,
    buildId,
    next: nextVersion(projectDir) || null,
    nextSupported: release ? binaryNext(nextVersion(projectDir) || null) : null,
    initialRoute: config.initialRoute,
    routes,
    ...(Object.keys(staticHandlers).length && { staticHandlers }),
    routing: routingTable,
    styles: 'styles.json',
    ...entry,
    moduleMap: 'module-map.json',
    serverUrl: o.serverUrl ?? config.serverUrl,
    app: { name: config.name, bundleId: platform === 'android' ? config.android.applicationId : config.ios.bundleId },
    web: release ? webManifest(islands, config.dom.preload, routingTable.pages, webBuild?.native) : islands.web.length ? { preload: config.dom.preload, modules: reasons } : null,
    ...(config.virtualList && { virtualList: config.virtualList }),
    presentation: Object.keys(config.presentation).length ? config.presentation : null,
    routePresentations: presentations,
    bench: config.bench ?? null,
    launchSnapshot: config.launchSnapshot ? true : null,
    prefetch: config.prefetch.links && !config.prefetch.tabs ? null : config.prefetch,
    images: await imageConfig(projectDir, o.mode),
    staticExport: await staticExport(projectDir, o.mode),
    staleTimes: await staleTimes(projectDir, o.mode),
    cacheComponents: await cacheComponents(projectDir, o.mode),
    basePath: manifestBase,
    signing: release ? { keys: config.updates.publicKeys ?? [], unsigned: !!o.unsignedUpdates } : null,
  };
  if (release && manifest.serverUrl && !o.unsignedUpdates && !config.updates.publicKeys?.length) {
    warnings.push('updates.publicKeys is empty: this release build adopts no deployment over the air (it accepts only signed ones). Run `next-native ota keygen` (docs/guides/ota-signing.md)');
  }
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  timings.total = +(performance.now() - t0).toFixed(1);
  return { manifest, timings, warnings, dom: islands.dom, reactCompiler: islands.reactCompiler, baked, ...(styles.remoteFonts ? { remoteFonts: styles.remoteFonts } : {}), ...(hasIslands && islands.webApisLeftOut ? { webApisLeftOut: islands.webApisLeftOut } : {}) };
}

/** The warning for an initialRoute that is not prerendered: a dynamic page (or a redirect / rewrite) the server
 *  renders, or no page at all (the app opens on its 404). A proxy / middleware can rewrite any path (`/` → `/en`), so
 *  with one the 404 claim is not made. */
export function initialRouteWarning(projectDir: string, routing: Routing, initialRoute: string): string {
  const route = initialRoute.split('?')[0];
  // vela-release-build: a launch route `next build` renders per request (ƒ: it, or a layout above it, reads cookies,
  // headers or search params) is not embedded, so an offline launch has no first screen to show
  if (routeExists(routing, route)) return `initial route ${initialRoute} is not prerendered (static); the app needs serverUrl to show it. `
    + `Private responses are never saved for offline launch. Without a saved public page the app shows "Could not load ${route}". `
    + `For offline use, embed a static launch route and load session data in a client component.`;
  const proxy = middlewareFile(projectDir);
  if (proxy) return `initial route ${initialRoute} is not prerendered (static) and no page matches it (app/**/page.*), unless ${proxy} rewrites it; the app needs serverUrl to show it`;
  return `initial route ${initialRoute} matches no page of the app (app/**/page.*): the app opens on its 404 page; next-native.config.json "initialRoute" is one of the app's routes (${routing.pages.slice(0, 4).map((p) => p.page).join(', ')}${routing.pages.length > 4 ? ', …' : ''})`;
}

/** The app's proxy (Next 16) or middleware file (beside app/ or in src/), relative to the app, or null. */
function middlewareFile(projectDir: string): string | null {
  for (const dir of ['', 'src']) {
    let names: string[];
    try { names = fs.readdirSync(path.join(projectDir, dir)); } catch { continue; }
    const hit = names.find((n) => /^(proxy|middleware)\.(m?[jt]s|[jt]sx)$/.test(n));
    if (hit) return path.join(dir, hit);
  }
  return null;
}

/** Whether a page of the app (or a redirect / rewrite, which the server answers) serves `route` ("/blog/[slug]",
 *  "/docs/[[...path]]"); route groups and parallel slots are already out of `page`. */
export function routeExists(routing: Routing, route: string): boolean {
  const parts = route.split('/').filter(Boolean);
  const matches = (page: string) => {
    const segs = page.split('/').filter(Boolean);
    for (let i = 0; i < segs.length; i++) {
      if (/^\[\[\.\.\./.test(segs[i])) return true;
      if (/^\[\.\.\./.test(segs[i])) return parts.length > i;
      if (i >= parts.length || (!/^\[.+\]$/.test(segs[i]) && segs[i] !== decodeURIComponent(parts[i]))) return false;
    }
    return parts.length === segs.length;
  };
  const rules = [...routing.redirects, ...routing.rewrites.beforeFiles, ...routing.rewrites.afterFiles, ...routing.rewrites.fallback];
  return routing.pages.some((p) => matches(p.page)) || rules.some((r) => { try { return new RegExp(r.regex).test(route); } catch { throw new Error('next-native: invalid redirect or rewrite matcher ' + JSON.stringify(r.regex)); } });
}

/** `builtAt` and `updates.requiredBefore` of a published deployment manifest (absent or unreadable: none). */
function publishedInfo(file: string): { builtAt?: number; requiredBefore?: number } {
  try {
    const m = JSON.parse(fs.readFileSync(file, 'utf8')) as { builtAt?: unknown; updates?: { requiredBefore?: unknown } };
    return {
      ...(typeof m.builtAt === 'number' ? { builtAt: m.builtAt } : {}),
      ...(typeof m.updates?.requiredBefore === 'number' ? { requiredBefore: m.updates.requiredBefore } : {}),
    };
  } catch {
    return {};
  }
}

/** A bundle file's name in manifest.json: relative to the bundle, `/`-separated on every host (the shells read assets by
 *  that name; Windows' `routes\index.rsc` was "not in this app's bundle"). */
export function bundleRelative(outDir: string, file: string, p: Pick<typeof path, 'relative' | 'sep'> = path): string {
  return p.relative(outDir, file).split(p.sep).join('/');
}
