// The native route table (`manifest.routing`): every App Router page as a URL pattern in Next's matching order, with
// what the shell needs to route without asking the server: the segments (route groups included), dynamicParams =
// false, an instant loading state, and next.config redirects and rewrites (release).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { appSources, rendersNatively } from './client-modules.ts';
import { readClientManifests, stripModuleSuffix } from './module-map.ts';
import { nextConfig, nextDir } from './next-config.ts';

export interface RoutePage {
  /** The route as Next names it: "/blog/[slug]", "/docs/[[...path]]", "/pricing". */
  page: string;
  /** The directories below app/ that are the route's segments, route groups included: ["(marketing)", "pricing"]. */
  segments: string[];
  /** `export const dynamicParams = false`: params that were not prerendered are 404. */
  dynamicParams?: false;
  /**
   * How a path of this route looks while it loads, before the server answers: the prerendered payload `from` (same
   * route, other params) with every segment deeper than `depth` (root layout = 0) pending, so the loading.tsx of the
   * segment at `depth` shows. Only when nothing rendered from `from` depends on its params: no layout between the first
   * dynamic segment and `depth`.
   */
  loadingState?: { from: string; depth: number };
  /**
   * The depth of the route's deepest loading.tsx (root layout = 0). Another URL of the same path (another
   * query) renders the same layouts, so a cached payload of it, with every segment deeper than this pending, is this
   * URL's loading state (Next reuses a same-path entry's segments: search params aliasing). Dev too, where
   * nothing is prefetched: it only keeps the centred spinner away from a navigation whose first rows are a loading.tsx
   * (shown when next dev's response brings it, as on the web).
   */
  loading?: number;
  /**
   * Release: the depth of a loading.tsx every URL of the route shows alike (`loadingDepth`: at or below the parent of
   * the first dynamic segment, no layout between): a payload of another URL of the route (other params) a navigation
   * showed, cut there, is this URL's loading state, shown at once on a tap while the server answers (Next shows it from
   * a link's prefetch; a `router.push` without one waits for the server's first rows). Both runtimes keep one per route.
   */
  sharedLoading?: number;
  /**
   * A page only a parallel slot has (`dash/@team/members` → `/dash/members`, slot `team`): `segments` are the host
   * layout's directories, and the route's `children` chain ends at the host's `default.tsx` (Next's `__DEFAULT__`).
   * A soft navigation to it keeps what the host's other slots show (SPEC §10.4).
   */
  slot?: string;
  /**
   * Release: the client modules the page's server components can render (registry keys, from its client reference
   * manifest), which a press on a link to the page evaluates ahead of the navigation.
   */
  modules?: string[];
  /**
   * Release: the server can render this page anew within one deployment (ISR or a cacheLife `revalidate`, on-demand
   * revalidation or draft mode anywhere in the app, a proxy whose matcher matches it): a bundle's complete copy of it
   * shows at once and is then refetched, as a browser's document request would get the server's current page
   * (`serverRendersAnew`). Without it the deployment that built the copy answering is enough (SPEC §15.3).
   */
  revalidate?: true;
}

/** A next.config redirect or rewrite as routes-manifest.json compiles it, with its param names in group order. */
export interface RouteRule {
  source: string;
  destination: string;
  /** JavaScript regular expression over the path. */
  regex: string;
  keys: string[];
  /** Redirects: 307, 308… */
  statusCode?: number;
  /** Rules with header/cookie/query/host conditions are left to the server. */
  conditional?: true;
}

/**
 * An intercepting route (`app/@modal/(.)photos/[id]`): the `Next-Url`-conditional rewrite Next generates for it
 * (`generateInterceptionRoutesRewrites`, routes-manifest.json's `beforeFiles`) and where its content goes. A soft
 * navigation to a path `regex` matches, from a page whose path (`Next-Url`) `nextUrl` matches in full, shows the
 * interception route in `slot` over that page.
 */
export interface RouteIntercept {
  /** JavaScript regex with named groups over the path a link opens: `^/photos/(?<nxtPid>[^/]+?)(?:/)?$`. */
  regex: string;
  /** Regex the current page's path must match in full (anchored at runtime, as Next's `matchHas`): `/.*`, `/feed(?:/.*)?`. */
  nextUrl: string;
  /** The interception route's path (`/(.)photos/:nxtPid`): its prerender in the bundle, the server's rewritten path.
   * Its params (`:nxtPid`) are named groups of `regex` or `nextUrl`. */
  destination: string;
  /** The interception page as Next names it: `/(.)photos/[id]`. */
  page: string;
  /** The parallel slot it fills (`modal` for `@modal`); `children` for an interception directory outside a slot. */
  slot: string;
  /** The depth of the slot's boundary: the host layout's directories (route groups included), plus one. */
  depth: number;
  /** The host layout's path, route groups left out (`/gallery`, `/[locale]/settings`): the `Next-Url` after the
   * interception (Next's computeChangedPath), its params from `nextUrl`'s named groups (`nxtP<param>`). */
  host: string;
  /** An interception directory outside a parallel slot (`slot` `children`: `app/templates/(..)showcase/[...slug]`): its
   * directories below app/ (route groups and the marker included), the segments the server's answer renders through
   * the `children` chain, in place of the page (next-conformance-2). */
  dirs?: string[];
  /** Release: the client modules the interception page can render (as RoutePage's): its client hash (ota.ts) covers
   * them, so a deployment that changes only a modal's client code is a change for the screens that show it. */
  modules?: string[];
}

export interface Routing {
  pages: RoutePage[];
  redirects: RouteRule[];
  rewrites: { beforeFiles: RouteRule[]; afterFiles: RouteRule[]; fallback: RouteRule[] };
  /** Intercepting routes (absent when the app has none). */
  intercepts?: RouteIntercept[];
  /**
   * The app has parallel slots besides modal ones (a slot without intercepting routes): navigations keep what a slot
   * shows where the new route has no page for it (`__DEFAULT__`), as Next's router does. The layouts (directories below
   * app/ joined by `/`, "" for the root layout) whose slots have pages of their own below them: a navigation below one
   * swaps that layout's segment, its slots with it. Absent when the app has no such slots.
   */
  slots?: string[];
  /**
   * next.config `experimental.optimisticRouting: false` (Next 16.4's default is true): the prefetchers ask every URL's
   * route tree (`/_tree`) instead of predicting it from another URL of its route pattern; a navigation to a URL no
   * link prefetched predicts only from another search of the same path (Next's deprecated search-params prediction).
   * Absent when true.
   */
  optimisticRouting?: false;
  /**
   * Release: JavaScript regexes over the path the server gets (next.config basePath included) of the URLs whose answer
   * the server decides per request (`serverRules`): the proxy's matchers, conditional redirects and rewrites. A link to
   * such a URL asks its route tree even when the bundle holds the page; any other bundled page is prefetched without a
   * request (both prefetchers). Always there in a release (`[]`: none): a table without it is a deployment an older compiler
   * published, whose rules are not known, and every URL asks.
   */
  serverRules?: string[];
}

const MARKER = /^\((\.{1,3}|\.\.\)\(\.\.)\)/;
/** page / layout / loading files for next.config `pageExtensions` (Next's default, plus `mdx`, which @next/mdx adds) */
function specialFiles(exts: string[]) {
  const e = exts.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return { PAGE: new RegExp(`^page\\.(${e})$`), LAYOUT: new RegExp(`^layout\\.(${e})$`), LOADING: new RegExp(`^loading\\.(${e})$`) };
}
const DEFAULT_EXTENSIONS = ['tsx', 'ts', 'jsx', 'js', 'mdx'];
let { PAGE, LAYOUT, LOADING } = specialFiles(DEFAULT_EXTENSIONS);
/**
 * next.config `pageExtensions` as Next resolves it (the loaded config, in both modes: `next dev` writes no
 * required-server-files.json, and the OTA publish step runs inside `next build` before Next writes it); else what
 * `next build` recorded; else the default.
 */
export async function pageExtensions(projectDir: string, mode: 'release' | 'dev'): Promise<string[]> {
  const valid = (exts: unknown) => (Array.isArray(exts) && exts.length ? exts.map(String) : null);
  const loaded = valid(await nextConfig(projectDir, mode).then((c) => (c as { pageExtensions?: unknown }).pageExtensions, () => null));
  if (loaded) return loaded;
  try {
    const built = valid(JSON.parse(fs.readFileSync(path.join(nextDir(projectDir), 'required-server-files.json'), 'utf8')).config?.pageExtensions);
    if (built) return built;
  } catch {}
  return DEFAULT_EXTENSIONS;
}

export function appDir(projectDir: string): string {
  const dir = path.join(projectDir, 'app');
  return fs.existsSync(dir) ? dir : path.join(projectDir, 'src', 'app');
}

/** The app's parallel slot names (`@modal` → `modal`), sorted: a web island is sent each one's selected segments
 *  (runtime/web-proxy.js, `__NN_SLOT_NAMES__`). Private folders are skipped as Next skips them. Read once per project
 *  and process (every islands build asks; a slot folder added while `next-native dev` runs counts after a restart). */
const slotNamesOf = new Map<string, string[]>();
export function slotNames(projectDir: string): string[] {
  const known = slotNamesOf.get(projectDir);
  if (known) return known;
  const names = new Set<string>();
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('_')) continue;
      if (e.name.startsWith('@') && e.name !== '@children') names.add(e.name.slice(1));
      walk(path.join(dir, e.name));
    }
  };
  const root = appDir(projectDir);
  if (fs.existsSync(root)) walk(root);
  const sorted = [...names].sort();
  slotNamesOf.set(projectDir, sorted);
  return sorted;
}

/** Calls through which a deployment's server re-renders static pages (next/cache, next/headers' draftMode): also a
 *  member call (`cache.revalidatePath` after `import * as cache`, a dynamic import's), the import scoping the file. */
const ON_DEMAND = /(?<![\w$])(revalidatePath|revalidateTag|updateTag|unstable_expirePath|unstable_expireTag|draftMode)(?![\w$])/;
const NEXT_CACHE_IMPORT = /['"]next\/(?:cache|headers)['"]/;

/**
 * Which pages the server can render anew within one deployment (`RoutePage.revalidate`): a prerendered path of the page
 * with a time-based revalidation (`export const revalidate`, a fetch's or a cacheLife's `revalidate`: Next's
 * prerender-manifest `initialRevalidateSeconds`), every page when an app file calls revalidatePath / revalidateTag /
 * updateTag / draftMode (which page a call reaches is the app's logic; a package that calls them is not seen), and the
 * pages a proxy (middleware) matcher or a conditional next.config rule matches (`serverRules`): it may answer per user.
 */
export function serverRendersAnew(projectDir: string, dotNext: string,
  prerender: { routes: Record<string, { srcRoute?: string | null; initialRevalidateSeconds?: number | false }> }): (page: string) => boolean {
  const onDemand = appSources(projectDir).some((f) => {
    const code = fs.readFileSync(f, 'utf8');
    return NEXT_CACHE_IMPORT.test(code) && ON_DEMAND.test(code);
  });
  if (onDemand) return () => true;
  const timed = new Set(Object.entries(prerender.routes)
    .filter(([, r]) => typeof r.initialRevalidateSeconds === 'number').map(([route, r]) => r.srcRoute ?? route));
  const rules = serverRules(dotNext).map((r) => new RegExp(r));
  const base: string = readJSON(path.join(dotNext, 'routes-manifest.json'))?.basePath ?? '';
  // a page's prerendered paths (or the page itself) stand for its URLs
  const paths = (page: string) => [page, ...Object.entries(prerender.routes).filter(([, r]) => r.srcRoute === page).map(([route]) => route)];
  return (page) => timed.has(page) || paths(page).some((p) => rules.some((r) => r.test(below(base, p))));
}

function readJSON(file: string) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }

const valid = (rules: string[]) => [...new Set(rules.map((r) => { try { new RegExp(r); return r; } catch { throw new Error('next-native: invalid route matcher ' + JSON.stringify(r) + '. Check the proxy and routing rules, then rebuild Next.js.'); } }))];

/** The matchers of the app's proxy (Node runtime, Next 16's default, in functions-config-manifest.json; edge in
 *  middleware-manifest.json; without a matcher every URL), as Next publishes them to its browser client. */
export function proxyMatchers(dotNext: string): string[] {
  const proxies: ({ matchers?: { regexp: string }[] } | undefined)[] = [
    readJSON(path.join(dotNext, 'server/functions-config-manifest.json'))?.functions?.['/_middleware'],
    ...Object.values<object>(readJSON(path.join(dotNext, 'server/middleware-manifest.json'))?.middleware ?? {})];
  return valid(proxies.flatMap((f) => f ? (f.matchers ?? [{ regexp: '^/' }]).map((m) => m.regexp) : []));
}

/** `Routing.serverRules`: the proxy's matchers, and the next.config redirects and rewrites with header, cookie, query or
 *  host conditions (not Next's own `Next-Url` interception rewrites: `intercepts`). */
export function serverRules(dotNext: string): string[] {
  const routes = readJSON(path.join(dotNext, 'routes-manifest.json'));
  const rewrites = Array.isArray(routes?.rewrites) ? { afterFiles: routes.rewrites } : routes?.rewrites;
  const conditional = [...routes?.redirects ?? [], ...rewrites?.beforeFiles ?? [], ...rewrites?.afterFiles ?? []]
    .filter((r: { internal?: true; has?: { key?: string }[]; missing?: unknown[] }) => !r.internal && (r.has?.length || r.missing?.length)
      && !r.has?.some((h) => h.key?.toLowerCase() === 'next-url'))
    .map((r: { regex: string }) => r.regex);
  return valid([...proxyMatchers(dotNext), ...conditional]);
}

/** A route as the server gets it (next.config basePath), as `serverRules` are written. */
const below = (base: string, p: string) => (base && p === '/' ? base : base + p);

/** The `serverRules` a deployment publishes: the proxy's matchers, and of the conditional rules only which of the built-in
 *  `pages` they match (a path the manifest names anyway), never the rule (server-only: ota.ts publishPrerenders). */
export function publicServerRules(dotNext: string, pages: string[]): string[] {
  const matchers = proxyMatchers(dotNext), base: string = readJSON(path.join(dotNext, 'routes-manifest.json'))?.basePath ?? '';
  const others = serverRules(dotNext).filter((r) => !matchers.includes(r)).map((r) => new RegExp(r));
  return [...matchers, ...pages.map((p) => below(base, p)).filter((p) => others.some((r) => r.test(p)))
    .map((p) => `^${p.replace(/[|\\{}()[\]^$+*?.-]/g, '\\$&')}(?:/)?$`)];
}

/**
 * Whether the app's proxy (middleware) runs on a page's path (`proxyMatchers`, `has` / `missing` not read: they count as
 * matching), under the basePath as the server gets it. No proxy: never. (ota.ts publishPrerenders: such a page is not
 * published.)
 */
export function proxyRuns(dotNext: string): (path: string) => boolean {
  const matchers = proxyMatchers(dotNext).map((r) => new RegExp(r)), base: string = readJSON(path.join(dotNext, 'routes-manifest.json'))?.basePath ?? '';
  return (p) => matchers.some((m) => m.test(below(base, p)));
}

/**
 * Release builds also read `.next` (after `next build`): prerendered params, dynamicParams and next.config rules. Dev
 * builds read the rules from `.next/dev` once `next dev` has written them; the dev server answers the rest (404s
 * arrive as HTTP responses).
 */
export async function buildRouting(projectDir: string, mode: 'release' | 'dev'): Promise<Routing> {
  const next = createRequire(path.resolve(projectDir, 'package.json'));
  const { normalizeAppPath } = next('next/dist/shared/lib/router/utils/app-paths');
  const { getSortedRoutes } = next('next/dist/shared/lib/router/utils/sorted-routes');

  // a page.md (@next/mdx with pageExtensions) or page.page.tsx is a page as `next build` sees it (they were left out of
  // the table: iOS answered such a route with the embedded 404 without asking the server; next-docs-feature-audit)
  ({ PAGE, LAYOUT, LOADING } = specialFiles(await pageExtensions(projectDir, mode)));
  const root = appDir(projectDir);
  const found = new Map<string, { segments: string[]; layouts: number[]; loading: number[]; slot?: string }>();
  const walk = (segments: string[]) => {
    const entries = fs.readdirSync(path.join(root, ...segments), { withFileTypes: true });
    if (entries.some((e) => e.isFile() && PAGE.test(e.name))) {
      // segment depth d is the directory of the first d segments (0 = app/)
      const depthsWith = (file: RegExp) => [...Array(segments.length + 1).keys()]
        .filter((d) => fs.readdirSync(path.join(root, ...segments.slice(0, d))).some((f) => file.test(f)));
      found.set(normalizeAppPath('/' + segments.join('/')), { segments, layouts: depthsWith(LAYOUT), loading: depthsWith(LOADING) });
    }
    // private folders, parallel slots and intercepting routes are not URL segments of their own
    for (const e of entries) if (e.isDirectory() && !/^[_@]|^\(\.{1,3}\)/.test(e.name)) walk([...segments, e.name]);
  };
  walk([]);
  const slots = slotPages(root, normalizeAppPath);
  for (const [page, s] of slots.pages) if (!found.has(page)) found.set(page, { ...s, layouts: [], loading: [] });
  const intercepts = buildIntercepts(root, next, normalizeAppPath);
  const sorted: string[] = getSortedRoutes([...found.keys()]);
  const pages: RoutePage[] = sorted.map((page) => {
    const f = found.get(page)!;
    return f.slot ? { page, segments: f.segments, slot: f.slot } : { page, segments: f.segments };
  });

  const dotNext = path.join(nextDir(projectDir), mode === 'dev' ? 'dev' : '');
  const manifest = (name: string) => JSON.parse(fs.readFileSync(path.join(dotNext, name), 'utf8'));
  // `next build`'s runAfterProductionCompile hook (the OTA publish step, ota.ts) runs before Next writes the prerender
  // and routes manifests: its table has the pages and their client modules, without the prerender hints and the
  // next.config rules (the server still applies those: the router follows its redirects)
  const has = (name: string) => fs.existsSync(path.join(dotNext, name));
  if (mode === 'release') {
    const prerender = has('prerender-manifest.json') ? manifest('prerender-manifest.json') : { routes: {}, dynamicRoutes: {} };
    const modules = new Map(Array.from(readClientManifests(projectDir, 'release'), (m) => [normalizeAppPath(m.route),
      [...new Set(Object.keys(m.clientModules).map(stripModuleSuffix))].filter((k) => !rendersNatively(k)).sort()]));
    for (const i of intercepts) if (modules.get(i.page)?.length) i.modules = modules.get(i.page);
    const anew = serverRendersAnew(projectDir, dotNext, prerender);
    for (const p of pages) {
      if (anew(p.page)) p.revalidate = true;
      if (modules.get(p.page)?.length) p.modules = modules.get(p.page);
      if (prerender.dynamicRoutes[p.page]?.fallback === false) p.dynamicParams = false;
      const from = Object.keys(prerender.routes).find((r) => prerender.routes[r].srcRoute === p.page && prerender.routes[r].dataRoute && r !== p.page);
      const depth = loadingDepth(p.segments, found.get(p.page)!);
      if (from && depth !== undefined && !p.slot) p.loadingState = { from, depth };
      if (depth !== undefined && !p.slot) p.sharedLoading = depth;
    }
  }
  for (const p of pages) {
    const deepest = found.get(p.page)!.loading.at(-1);
    if (deepest !== undefined && !p.slot) p.loading = deepest;
  }
  const routes = has('routes-manifest.json') ? manifest('routes-manifest.json') : { redirects: [], rewrites: [] };
  const server = mode === 'release' ? serverRules(dotNext) : [];
  const rewrites = Array.isArray(routes.rewrites) ? { beforeFiles: [], afterFiles: routes.rewrites, fallback: [] } : routes.rewrites;
  const rule = (r: ManifestRule) => compileRule(withoutBasePath(r, routes.basePath ?? ''));
  return {
    pages,
    redirects: routes.redirects.filter((r: { internal?: boolean }) => !r.internal).map(rule),
    // Next's interception rewrites are `beforeFiles` rules with a `Next-Url` condition: left to the server here (they
    // are conditional), and matched natively from `intercepts`
    rewrites: { beforeFiles: rewrites.beforeFiles.map(rule), afterFiles: rewrites.afterFiles.map(rule), fallback: rewrites.fallback.map(rule) },
    ...(intercepts.length ? { intercepts } : {}),
    ...(slots.any ? { slots: [...slots.hosts].sort() } : {}),
    ...(await nextConfig(projectDir, mode).then((c) => (c.experimental as { optimisticRouting?: unknown } | undefined)?.optimisticRouting === false, () => false)
      ? { optimisticRouting: false as const } : {}),
    ...(mode === 'release' ? { serverRules: server } : {}),
  };
}

/**
 * Parallel slots without intercepting routes (`@team`, `@analytics`; a slot with one is a modal slot, docs/design/
 * modal-routes.md): `any` when the app has one, the pages below them (not the slot's own page.tsx, which is its host's
 * URL) by URL with their host layout's directories, and those hosts (also where `children` has the same URL).
 */
function slotPages(root: string, normalizeAppPath: (p: string) => string) {
  const pages = new Map<string, { segments: string[]; slot: string }>();
  const hosts = new Set<string>();
  let any = false;
  const dirsOf = (dir: string) => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  const intercepts = (dir: string): boolean => dirsOf(dir).some((d) => MARKER.test(d) || (!d.startsWith('_') && intercepts(path.join(dir, d))));
  const inSlot = (host: string[], slot: string, inner: string[]) => {
    const dir = path.join(root, ...host, '@' + slot, ...inner);
    if (inner.length && fs.readdirSync(dir).some((f) => PAGE.test(f))) {
      const page = normalizeAppPath('/' + [...host, ...inner].join('/'));
      if (!pages.has(page)) pages.set(page, { segments: host, slot });
      hosts.add(host.join('/'));
    }
    for (const d of dirsOf(dir)) if (!/^[_@]/.test(d)) inSlot(host, slot, [...inner, d]);
  };
  const walk = (dirs: string[]) => {
    for (const d of dirsOf(path.join(root, ...dirs))) {
      if (d.startsWith('_') || MARKER.test(d)) continue;
      if (!d.startsWith('@')) { walk([...dirs, d]); continue; }
      if (intercepts(path.join(root, ...dirs, d))) continue;
      any = true;
      inSlot(dirs, d.slice(1), []);
    }
  };
  walk([]);
  return { pages, hosts, any };
}

/**
 * Every page below an interception directory (`(.)x`, `(..)x`, `(..)(..)x`, `(...)x`, also `(.)[id]`), with the rules
 * from the app's own `next` (`generateInterceptionRoutesRewrites`, what `next build` and `next dev` put in front of the
 * pages), so the shell predicts what the server answers. Private folders are skipped as Next skips them.
 */
function buildIntercepts(root: string, next: NodeJS.Require, normalizeAppPath: (p: string) => string): RouteIntercept[] {
  const pages: { dirs: string[]; appPath: string }[] = [];
  const walk = (dirs: string[]) => {
    const entries = fs.readdirSync(path.join(root, ...dirs), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    if (dirs.some((d) => MARKER.test(d)) && entries.some((e) => e.isFile() && PAGE.test(e.name))) {
      pages.push({ dirs, appPath: normalizeAppPath('/' + [...dirs, 'page'].join('/')) });
    }
    for (const e of entries) if (e.isDirectory() && !e.name.startsWith('_')) walk([...dirs, e.name]);
  };
  walk([]);
  if (!pages.length) return [];
  const { generateInterceptionRoutesRewrites } = next('next/dist/lib/generate-interception-routes-rewrites');
  const rules: { destination: string; regex: string; has: { value: string }[] }[] = generateInterceptionRoutesRewrites(pages.map((p) => p.appPath));
  return pages.map((p, i) => {
    const r = rules[i];
    const marker = p.dirs.findIndex((d) => MARKER.test(d));
    const slotAt = p.dirs.slice(0, marker).findLastIndex((d) => d.startsWith('@'));
    const host = slotAt >= 0 ? p.dirs.slice(0, slotAt) : p.dirs.slice(0, marker);
    return {
      regex: r.regex, nextUrl: r.has[0].value, destination: r.destination, page: p.appPath,
      slot: slotAt >= 0 ? p.dirs[slotAt].slice(1) : 'children', depth: host.length + 1,
      host: '/' + host.filter((d) => !d.startsWith('(')).join('/'),
      ...(slotAt < 0 ? { dirs: p.dirs } : {}),
    };
  });
}

/**
 * The depths (0 = app/) of the directories along a page's `segments` (route groups included) that hold a loading file:
 * a navigation that swaps the segment at depth d shows one at once when one is at d - 1 or deeper (iOS
 * NNRouter.streamsLoadingState). The page extensions of the last `buildRouting` (else Next's default).
 */
export function loadingDepths(projectDir: string, segments: string[]): number[] {
  const root = appDir(projectDir);
  return [...Array(segments.length + 1).keys()].filter((d) => {
    try { return fs.readdirSync(path.join(root, ...segments.slice(0, d))).some((f) => LOADING.test(f)); } catch { return false; }
  });
}

/**
 * The loading boundary a navigation to new params shows first: the shallowest loading.tsx that wraps the first
 * dynamic segment (at its parent's depth or deeper), if no layout renders params above it.
 */
export function loadingDepth(segments: string[], files: { layouts: number[]; loading: number[] }): number | undefined {
  const dynamic = segments.findIndex((s) => s.startsWith('[')) + 1; // depth of the first dynamic segment
  if (dynamic === 0) return undefined;
  const depth = files.loading.find((d) => d >= dynamic - 1);
  if (depth === undefined || files.layouts.some((d) => d >= dynamic && d <= depth)) return undefined;
  return depth;
}

type ManifestRule = { source: string; destination: string; regex: string; statusCode?: number; permanent?: boolean; has?: unknown[]; missing?: unknown[]; basePath?: false };

/**
 * A next.config rule as the route table matches it, over routes: Next puts next.config `basePath` before the source of
 * every rule (and the destination of an internal one) unless it says `basePath: false` (load-custom-routes.js); the
 * native routers match routes, which have none (NNBasePath). A rule outside the basePath stays as it is.
 */
export function withoutBasePath(r: ManifestRule, basePath: string): ManifestRule {
  if (!basePath || r.basePath === false || !(r.source === basePath || r.source.startsWith(basePath + '/'))) return r;
  // (next build writes the regexes' slashes as `/`, next dev as `\/`: either)
  const escaped = basePath.replace(/[|\\{}()[\]^$+*?.-]/g, '\\$&').replaceAll('/', '\\\\?/');
  const below = (p: string) => (p === basePath ? '/' : p.startsWith(basePath + '/') || p.startsWith(basePath + '?') ? p.slice(basePath.length).replace(/^\?/, '/?') : p);
  return {
    ...r,
    source: below(r.source),
    // (path-to-regexp's source after Next's guard of its own paths: `^(?!/docs/_next)/docs/old(?:/)?$` →
    // `^(?!/_next)/old(?:/)?$`; the root's `^/docs(?:/)?$` → `^(?:/)?$`, which matches `/`)
    regex: r.regex.replace(new RegExp(`^\\^((?:\\(\\?!${escaped}[^)]*\\))*)${escaped}`), (_, guards: string) => '^' + guards.replace(new RegExp(`\\(\\?!${escaped}`, 'g'), '(?!')),
    destination: below(r.destination),
  };
}

/** Param names of a path-to-regexp source in capture-group order (`:slug`, `:path*`, unnamed `(…)` groups → 0, 1…). */
function compileRule(r: ManifestRule): RouteRule {
  let unnamed = 0;
  const keys = [...r.source.matchAll(/:([A-Za-z0-9_]+)(?:\([^)]*\))?|\((?!\?)/g)].map((m) => m[1] ?? String(unnamed++));
  const out: RouteRule = { source: r.source, destination: r.destination, regex: r.regex, keys };
  const status = r.statusCode ?? (r.permanent === undefined ? undefined : r.permanent ? 308 : 307); // next dev writes `permanent`
  if (status) out.statusCode = status;
  if (r.has?.length || r.missing?.length) out.conditional = true;
  return out;
}
