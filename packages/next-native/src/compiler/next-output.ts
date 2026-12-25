// Reading what `next build` / `next dev` produced: prerendered routes, Flight payloads, the CSS and public assets
// they reference.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { countsAsInlineScript } from '../runtime/inline-script.js';
import { clientManifestFiles, manifestsOfFile } from './module-map.ts';
import { appFetch, nextDir } from './next-config.ts';
import { within } from './safe-path.ts';
import { computedMedia } from './public-media.ts';
import { STATIC_IMAGE } from './static-images.ts';
import { sheetKey } from './styles/index.ts';

export { sheetKey };

export interface StaticRoute {
  /** A path ("/about"), or the page pattern of a dynamic route's fallback shell ("/blog/[slug]"). */
  route: string;
  /** The page it was prerendered from: "/blog/[slug]" for "/blog/first-steps" and for that route's fallback shell. */
  page: string;
  /** absolute path of the prerendered Flight payload in .next/server/app (a build with an adapter, as Vercel's:
   *  .next/server/route-cache) */
  file: string;
  /** path inside the bundle: "routes/index.rsc", "routes/about.rsc" */
  bundlePath: string;
  /**
   * Cache Components: a static shell with dynamic holes (Partial Prerendering) rather than the complete page. Next
   * stores it as `<route>.segments/_full.segment.rsc`; the bundle gives it Next's partial marker byte (`~`), as the
   * router's cached responses carry it, so the payload says what it is.
   */
  partial?: true;
}

/**
 * Prerendered app routes from .next/prerender-manifest.json, with Next's 404 page (`/_not-found`) but not
 * `/_global-error`. With Cache Components, routes that are partially static contribute their static shell, and
 * dynamic routes their fallback shell (the App Shell for params not prerendered), keyed by the page pattern.
 */
export function staticRoutes(projectDir: string): StaticRoute[] {
  const next = nextDir(projectDir);
  const manifest = JSON.parse(fs.readFileSync(path.join(next, 'prerender-manifest.json'), 'utf8'));
  const out: StaticRoute[] = [];
  // a build with an adapter (Vercel's) keeps prerenders per source route (next/dist/server/lib/route-cache-key.js):
  // server/route-cache/APP_PAGE/<sha256 of "/(tabs)/chat/page">/$/chat.rsc
  const cache = path.join(next, 'server', 'route-cache', 'APP_PAGE');
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).map((d) => path.join(cache, d, '$')) : [];
  const at = (rel: string) => [path.join(next, 'server', 'app'), ...dirs].map((d) => path.join(d, rel)).find((f) => fs.existsSync(f));
  const add = (route: string, page: string, dataRoute: string, shellOnly = false) => {
    const file = shellOnly ? undefined : at(dataRoute);
    const shell = file ? undefined : at(dataRoute.replace(/\.rsc$/, '.segments') + '/_full.segment.rsc');
    if (file) out.push({ route, page, file, bundlePath: 'routes' + dataRoute });
    else if (shell) out.push({ route, page, file: shell, bundlePath: 'routes' + dataRoute, partial: true });
  };
  for (const [route, r] of Object.entries<{ dataRoute?: string | null; srcRoute?: string | null }>(manifest.routes)) {
    if (r.dataRoute && route !== '/_global-error') add(route, r.srcRoute ?? route, r.dataRoute);
  }
  for (const [page, r] of Object.entries<{ dataRoute?: string | null; fallback?: unknown }>(manifest.dynamicRoutes ?? {})) {
    if (r.dataRoute && typeof r.fallback === 'string') add(page, page, r.dataRoute, true);
  }
  return out.sort((a, b) => a.route.localeCompare(b.route));
}

/** A Client Component's markup isn't in Flight. Keep evidence of the inline scripts the HTML parser saw,
 * keyed by path. Never treat a client render (including a browser-only branch on the first mount) as proof.
 * Next's own bootstrap and Flight queue can dwarf the whole islands bundle. */
export function prerenderedScripts(projectDir: string): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  if (!fs.existsSync(path.join(nextDir(projectDir), 'prerender-manifest.json'))) return result;
  const req = createRequire(path.join(projectDir, 'package.json'));
  type Script = { rawText: string; attributes: Record<string, string>; closest(selector: string): unknown };
  const { parse } = req('next/dist/compiled/node-html-parser') as { parse(html: string): { querySelectorAll(selector: string): Script[] } };
  for (const { route, file } of staticRoutes(projectDir)) {
    const html = file.replace(/(?:\.segments\/_full\.segment)?\.rsc$/, '.html');
    if (!fs.existsSync(html)) continue;
    const entries: string[] = [];
    for (const script of parse(fs.readFileSync(html, 'utf8')).querySelectorAll('script')) {
      const text = script.rawText;
      if (!text || /^\(?self\.__next_f\b/.test(text) || script.closest('template,noscript,svg')) continue;
      const attrs = Object.fromEntries(Object.entries(script.attributes).map(([k, v]) => [k.toLowerCase(), v]));
      if (countsAsInlineScript(attrs)) entries.push(text);
    }
    if (entries.length) result[route] = entries;
  }
  return result;
}

/** GET <route>?_rsc with RSC: 1 (without `_rsc` Next 16 answers 307). */
export async function fetchPayload(origin: string, route: string): Promise<string> {
  const res = await appFetch(new URL(route + '?_rsc', origin), { headers: { RSC: '1' } });
  if (!res.ok) throw new Error(`GET ${route}?_rsc from ${origin}: HTTP ${res.status}`);
  return res.text();
}

export const buildIdOf = (payload: string) => /"b":"([^"]+)"/.exec(payload)?.[1] ?? null;

/** CSS chunk URLs in cascade order: `:HL[…,"style"]` hint rows, then `<link rel=stylesheet>` elements. With a
 *  `deploymentId` Next appends `?dpl=<id>` to them (dropped here: the file is the same). */
export function cssHrefs(payload: string): string[] {
  const hrefs = new Set<string>();
  for (const m of payload.matchAll(/:HL\["([^"?]+\.css)(?:\?[^"]*)?","style"/g)) hrefs.add(m[1]);
  for (const m of payload.matchAll(/"rel":"stylesheet","href":"([^"]+)"/g)) hrefs.add(stripDpl(m[1]));
  return [...hrefs];
}

/**
 * Without Next's `?dpl=<deploymentId>` (in asset URLs of payloads and in the CSS's font `url()`s when a `deploymentId`
 * is set): the same CSS then gives the same style table in every deployment ( F4).
 */
export const stripDpl = (text: string, id?: string) => text.replace(id === undefined ? /([?&])dpl=[A-Za-z0-9_-]+(&?)/g
  : new RegExp(`([?&])dpl=${id.replace(/[^A-Za-z0-9_]/g, '\\$&')}(?![A-Za-z0-9_-])(&?)`, 'g'), (_, sep: string, amp: string) => (amp ? sep : ''));

/**
 * A prerender's bytes as a deployment publishes them (ota.ts publishPrerenders): what names only the deployment is out
 * of them (row 0's build id `b`, Next's `?dpl=<dpl>`: only the deployment's own id, never a page's other `?dpl=`), so a
 * page a redeploy did not change is the same file on the device. Rows with a length (text `T`, binary) are kept as they
 * are; the others end at a newline. `partial`: the marker byte.
 */
export function deploymentNeutral(payload: Buffer, buildId: string, partial = false, dpl?: string): Buffer {
  const text = payload.toString('latin1'); // one char per byte: row lengths are bytes
  const marked = /^[#~]/.test(text) ? 1 : 0;
  let out = text.slice(0, marked);
  for (let i = marked; i < text.length;) {
    const colon = text.indexOf(':', i);
    if (colon < 0) { out += text.slice(i); break; }
    const sized = /^[TAOoUSsLlGgMmV]([0-9a-f]+),/.exec(text.slice(colon + 1, colon + 20));
    const newline = text.indexOf('\n', colon);
    const end = sized ? colon + 1 + sized[0].length + parseInt(sized[1], 16) : newline < 0 ? text.length : newline + 1;
    const row = text.slice(i, end);
    const own = text.slice(i, colon) === '0' ? row.replace(`"b":${JSON.stringify(buildId)}`, '"b":""') : row;
    out += sized || dpl === undefined ? own : stripDpl(own, dpl);
    i = end;
  }
  return Buffer.from((partial && !marked ? '~' : '') + out, 'latin1');
}

/** CSS of routes without a prerendered payload (dynamic routes), from the client-reference manifests; then the CSS of
 *  modules loaded by `next/dynamic` (loadableSheets). One walk of the server app directory serves both. */
export function manifestCssHrefs(projectDir: string): string[] {
  const hrefs = new Set<string>();
  const files = clientManifestFiles(projectDir, 'release');
  for (const f of files) for (const m of manifestsOfFile(f))
    for (const list of Object.values(m.entryCSSFiles ?? {})) for (const x of list) hrefs.add('/_next/' + x.path);
  for (const f of loadableSheets(projectDir, files).keys()) hrefs.add('/_next/' + f);
  return [...hrefs];
}

/**
 * CSS chunks of `next/dynamic` imports ("static/chunks/a.css"): a module loaded through `dynamic(() => import(…))` gets
 * chunks of its own, and the CSS it imports (react-leaflet's `leaflet/dist/leaflet.css`) is in none of the page's
 * payload links or entry CSS: only the client JS names it, and the browser links it when the import loads. Next lists
 * those chunks per page in `react-loadable-manifest.json` (Turbopack: in the page's directory, beside its
 * `<page>_client-reference-manifest.js`; webpack: one in .next). Without them the module's elements were unstyled,
 * natively and in a web island (npm-sample-3).
 *
 * Each sheet maps to the pages that load it, by the page's own entry JS chunks (its entry's chunks but those of the
 * layouts and other entries above it): exactly the `<script src>` elements the page's segment carries in a payload, so a
 * runtime applies the sheet once it shows that page (route scope, StyleTable.sheetChunks) and not on routes that never
 * load the import (Chrome 157 never links it there: npm-sample-3 §3). `null`: a sheet some page loads without chunks
 * of its own, or webpack's single manifest (no page): applied everywhere, as before.
 */
export function loadableSheets(projectDir: string, manifests = clientManifestFiles(projectDir, 'release'), mode: 'release' | 'dev' = 'release'): Map<string, string[][] | null> {
  const out = new Map<string, string[][] | null>();
  const add = (css: string, chunks: string[] | null) => {
    const had = out.get(css);
    out.set(css, had === null || !chunks?.length ? null : [...(had ?? []), chunks]);
  };
  const cssOf = (file: string) => {
    if (!fs.existsSync(file)) return [];
    let m: Record<string, { files?: string[] }>;
    try { m = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; }
    return [...new Set(Object.values(m).flatMap((e) => (e?.files ?? []).filter((f) => f.endsWith('.css')).map((f) => f.replace(/^\/?_next\//, ''))))];
  };
  for (const css of cssOf(path.join(nextDir(projectDir), ...(mode === 'dev' ? ['dev'] : []), 'react-loadable-manifest.json'))) add(css, null);
  const SUFFIX = '_client-reference-manifest.js';
  for (const f of manifests) {
    const sheets = cssOf(path.join(f.slice(0, -SUFFIX.length), 'react-loadable-manifest.json'));
    if (!sheets.length) continue;
    const page = manifestsOfFile(f, { js: true }).find((m) => m.route.endsWith('/page'));
    const js = page?.entryJSFiles ?? {};
    const key = Object.keys(js).find((k) => k.endsWith('/app' + page!.route));
    const above = new Set(Object.entries(js).flatMap(([k, list]) => (k === key ? [] : list)));
    const own = key ? js[key].filter((c) => !above.has(c)).map((c) => c.replace(/^\/?_next\//, '')) : [];
    for (const css of sheets) add(css, own.length ? own : null);
  }
  return out;
}

/** next dev's `next/dynamic` sheets, as hrefs ("/_next/static/chunks/a.css"): next dev writes the same
 *  react-loadable-manifest.json beside each compiled page's client reference manifest (under .next/dev; an earlier
 *  next build's root one names chunks next dev does not serve). They apply on every route of the dev style table
 *  (devSheetScopes: global; Edge's phone workspace, a `dynamic(…, { ssr: false })` import: edge-logged-in). */
export const devLoadableCssHrefs = (projectDir: string) =>
  [...loadableSheets(projectDir, clientManifestFiles(projectDir, 'dev'), 'dev').keys()].map((f) => '/_next/' + f);

/** The dev style table's sheet scopes: sheetScopes over the pages next dev compiled so far (their client reference
 *  manifests under .next/dev), so a document applies the sheets its payloads linked, in their order, and another root
 *  layout starts the set again (Next's full load), as release. Its next/dynamic sheets stay global (devLoadableCssHrefs).
 *  A sheet of a page next dev has not compiled yet is global until it has (style-table-navigation). */
export const devSheetScopes = (projectDir: string) =>
  sheetScopes(projectDir, new Map(devLoadableCssHrefs(projectDir).map((h) => [sheetKey(h), null])), clientManifestFiles(projectDir, 'dev'));

/** The CSS chunks of `next/dynamic` imports (loadableSheets), by their path below `/_next/`. */
export const loadableCssFiles = (projectDir: string, manifests = clientManifestFiles(projectDir, 'release')) => [...loadableSheets(projectDir, manifests).keys()];

/**
 * The route-scoped sheets of a release build, by their path below `/_next/`
 * ("static/chunks/a.css"): what the client reference manifests' `entryCSSFiles` give a layout or page other than the
 * root layouts. Sheets every CSS-bearing root layout loads are global (left out; with none, those every app page links:
 * a pass-through root layout's app shell); those of only some root layouts are `root` (a navigation to another root
 * layout drops them, as Next's full load does); the others `route`. A browser loads a route-scoped sheet with the first
 * payload that links it and keeps it until the next full load. `loadable`: the build's next/dynamic sheets; `files`: the
 * client-reference manifests (one walk of the server app dir for both).
 */
export function sheetScopes(projectDir: string, loadable = new Map<string, string[][] | null>(), files = clientManifestFiles(projectDir, 'release')): Map<string, 'route' | 'root'> {
  const byEntry = new Map<string, string[]>();
  let everyPage: Set<string> | undefined; // the sheets every app page links (Next's _not-found / _global-error aside)
  // the manifests' entry CSS only (readClientManifests' module-key mapping is for clientModules)
  for (const m of files.flatMap((f) => manifestsOfFile(f))) {
    const linked = new Set<string>();
    for (const [entry, files] of Object.entries(m.entryCSSFiles ?? {})) {
      if (entry.includes('/node_modules/next/')) continue;
      byEntry.set(entry, files.filter((f) => !f.inlined).map((f) => f.path));
      for (const p of byEntry.get(entry)!) linked.add(p);
    }
    if (m.route.endsWith('/page') && !/^\/_(not-found|global-error)\/page$/.test(m.route))
      everyPage = everyPage ? new Set([...everyPage].filter((p) => linked.has(p))) : linked;
  }
  const dir = (k: string) => k.slice(0, k.lastIndexOf('/'));
  const layouts = [...byEntry.keys()].filter((k) => k.endsWith('/layout'));
  // root layouts that load no CSS (base-ui-docs' (private) group) do not make the others' shared sheets route-scoped:
  // their pages keep every global sheet, as before. With no CSS-bearing root layout at all, every sheet is a layout's or
  // a page's below one: `route` (Chrome loads it with the route that links it, not on every route), but those every page
  // links stay global: next-intl's pass-through app/layout.js under app/[locale]/layout.js's globals.css, whose
  // html { font-size } sets rem and whose theme vars stay in the global table (cpl-pass)
  const roots = layouts.filter((k) => !layouts.some((o) => o !== k && dir(k).startsWith(dir(o) + '/')) && byEntry.get(k)!.length);
  const rootSheets = new Set(roots.flatMap((k) => byEntry.get(k)!));
  const global = roots.length ? new Set([...rootSheets].filter((p) => roots.every((k) => byEntry.get(k)!.includes(p)))) : (everyPage ?? new Set<string>());
  const out = new Map<string, 'route' | 'root'>();
  for (const files of byEntry.values()) for (const p of files) if (!global.has(p)) out.set(p, rootSheets.has(p) ? 'root' : 'route');
  // next/dynamic CSS (loadableSheets): `route`, applied with the pages that load it; global when some page that loads it
  // has no chunk of its own to tell it by (or it is a global sheet anyway)
  for (const [p, chunks] of loadable) {
    if (chunks === null) out.delete(p);
    else if (!global.has(p) && !out.has(p)) out.set(p, 'route');
  }
  return out;
}

/** "/_next/static/chunks/a.css" (possibly %-encoded; behind an `assetPrefix` origin or path too) -> its file under .next */
export const nextStaticFile = (projectDir: string, href: string) => {
  const pathname = new URL(href, 'nn://app/').pathname;
  return within(nextDir(projectDir), decodeURIComponent(pathname.slice(Math.max(0, pathname.indexOf('/_next/') + '/_next/'.length))));
};

/** Static imports used in JS or prerendered markup, including inline styles outside the CSS table.
 *  Match the actual emitted filenames, never turn arbitrary strings from the app into file paths. */
export function referencedStaticImages(projectDir: string, texts: string[]): string[] {
  const found: string[] = [];
  for (const dir of ['static/media', 'static/immutable/media']) {
    const root = path.join(nextDir(projectDir), dir);
    if (!fs.existsSync(root)) continue;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isFile() || !STATIC_IMAGE.test(entry.name)) continue;
      const rel = '_next/' + dir + '/' + entry.name;
      const encoded = encodeURI(rel);
      if (texts.some((s) => s.includes('/' + rel) || (encoded !== rel && s.includes('/' + encoded)))) found.push(rel);
    }
  }
  return found;
}

/** Files under public/ referenced as a root-relative URL string ("/next.svg"; "/docs/next.svg" below next.config
 *  `basePath`) in any of the given texts. */
export function referencedPublicFiles(projectDir: string, texts: string[], basePath?: string, offlineChunks: string[] = []): string[] {
  const pub = path.join(projectDir, 'public');
  if (!fs.existsSync(pub)) return [];
  const files = (fs.readdirSync(pub, { recursive: true, withFileTypes: true }) as fs.Dirent[])
    .filter((e) => e.isFile())
    .map((e) => path.relative(pub, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const literal = new Set(files.filter((rel) => {
    const re = new RegExp(`["'\`(]${basePath ? `(?:${escape(basePath)})?` : ''}/${escape(rel)}(?=[?#"'\`)])`);
    const url = '/' + rel;
    return texts.some((t) => t.includes(url) && re.test(t));
  }));
  // Avoid parsing client chunks when literal URLs already cover every candidate.
  // Keep the original file order and resolve SVG dependencies for both kinds of URL.
  const media = computedMedia(offlineChunks, files.filter((rel) => !literal.has(rel)), basePath);
  const out = files.filter((rel) => literal.has(rel) || media.has(rel));
  // an SVG or XML file's own references (href, xlink:href, url(): relative to it or root-relative) to other public files:
  // a sprite's <use href="icons.svg#a">, an <image>, a pattern's picture (the runtime reads them from the bundle too)
  const known = new Set(files), seen = new Set(out);
  for (let i = 0; i < out.length; i++) {
    if (!/\.(svg|xml)$/i.test(out[i])) continue;
    const text = fs.readFileSync(path.join(pub, out[i]), 'utf8');
    for (const m of text.matchAll(/(?:href\s*=\s*["']|url\(\s*["']?)([^"')#?\s]+)/g)) {
      if (/^(data:|[a-z][a-z0-9+.-]*:)/i.test(m[1])) continue;
      let rel: string;
      try { rel = decodeURIComponent(new URL(m[1], `nn://app/${out[i]}`).pathname).slice(1); } catch { continue; }
      if (known.has(rel) && !seen.has(rel)) { seen.add(rel); out.push(rel); }
    }
  }
  return out;
}

const METADATA_ICON_ROUTE = /^\/(?:favicon\.ico|icon(?:\d+)?\.[^/]+|apple-icon(?:\d+)?\.[^/]+)$/i;

/** Prerendered `force-static` Route Handlers (`app/.../route.ts` with `routeType === "route"` and a `.body` file under
 *  `.next/server/app`, e.g. `/docs/agents.md`) referenced by baked pages or islands. The icon filter matches root paths only. */
export function referencedStaticRouteFiles(projectDir: string, texts: string[], basePath?: string): Array<{ route: string; file: string }> {
  const next = nextDir(projectDir);
  const manifestFile = path.join(next, 'prerender-manifest.json');
  if (!fs.existsSync(manifestFile)) return [];
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const cache = path.join(next, 'server', 'route-cache', 'APP_ROUTE');
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).map((d) => path.join(cache, d, '$')) : [];
  const at = (rel: string) => [path.join(next, 'server', 'app'), ...dirs].map((d) => path.join(d, rel)).find((f) => fs.existsSync(f));
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const base = basePath ? `(?:${escape(basePath)})?` : '';
  const out: Array<{ route: string; file: string }> = [];
  for (const [route, r] of Object.entries<{ dataRoute?: string | null; routeType?: string; initialStatus?: number; initialRevalidateSeconds?: number | false }>(manifest.routes ?? {})) {
    if (r.dataRoute || !route.startsWith('/') || route === '/' || route.includes('..') || METADATA_ICON_ROUTE.test(route)) continue;
    if (r.routeType && r.routeType !== 'route') continue;
    // The local reader returns a permanent 200. Never turn errors, redirects or ISR responses into one.
    if ((r.initialStatus ?? 200) !== 200 || typeof r.initialRevalidateSeconds === 'number') continue;
    let body: string | undefined;
    try { body = at(route.slice(1) + '.body'); } catch { continue; }
    if (!body) continue;
    const re = new RegExp(`["'\`(]${base}${escape(route)}(?=[?#"'\`)])`);
    if (texts.some((t) => re.test(t))) out.push({ route, file: body });
  }
  return out;
}
