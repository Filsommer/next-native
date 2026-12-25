import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { devClassMapFile } from '../../compiler/css-imports.ts';
import { devSheetScopes, sheetKey } from '../../compiler/next-output.ts';
import { appFetch, serverPath } from '../../compiler/next-config.ts';
import { fetchRemote, isRemote, PUBLIC_FONT_URL, remoteCacheDir, remoteFontName, resolveRemoteImports } from '../../compiler/remote-css.ts';
import type { BasePath, Compiler } from '../compiler.ts';
import { fetchRsc, type WarmedPayload } from '../next.ts';
import { guide } from '../util/guide.ts';
import { log } from '../util/log.ts';

/** The remote font files the dev table names (`fonts/r-<hash>.woff2` → its URL): the companion fetches them. */
export const remoteFonts = new Map<string, string>();
/** The public/ font files the dev table names (`fonts/x.ttf` → `/fonts/x.ttf`, its path on next dev): the companion
 *  fetches them from next dev (a release bundle copies them: bundle.ts publicFont). */
export const publicFonts = new Map<string, string>();

/** `/_next/static/media/x.woff2` (or `../media/x.woff2`) → `fonts/x.woff2`, served by the companion; a font of
 *  another site (a remote @import's @font-face: remote-css.ts) → `fonts/r-<hash>.woff2`; a font of the app's public/
 *  (`url("/fonts/x.ttf")`, racketshop-trial: the dev bundle stopped on its 404) → `fonts/x.ttf`. */
export function rewriteFontUrl(url: string): string {
  if (isRemote(url) && !new URL(url).pathname.includes('/_next/static/media/')) {
    const name = remoteFontName(url);
    remoteFonts.set(name, url);
    return `fonts/${name}`;
  }
  const file = url.match(/(?:^|\/)media\/([^/?#]+)(?:[?#].*)?$/)?.[1];
  if (file) return `fonts/${file}`;
  const pub = PUBLIC_FONT_URL.exec(url)?.[1];
  const name = pub && decodeURIComponent(pub);
  if (!name || /[/\\]/.test(name)) return url;
  publicFonts.set(name, url.replace(/[?#].*$/, ''));
  return `fonts/${name}`;
}

/**
 * Where next dev serves a CSS chunk href: the href itself on the dev server's origin, or with next.config `assetPrefix`
 * (`https://cdn.example.com/_next/static/…`, the app's own origin as a LAN address) Next's static path on the dev server.
 * Null for CSS of another site.
 */
export function nextAssetUrl(href: string, origin: string): URL | null {
  const url = new URL(href, origin);
  if (url.origin === new URL(origin).origin) return url;
  const at = url.pathname.indexOf('/_next/static/');
  return at < 0 ? null : new URL(url.pathname.slice(at) + url.search, origin);
}

/**
 * The dev style table: converts the CSS chunks `next dev` serves for the visited routes (in
 * cascade order: discovery order) and keeps the result until a chunk's content changes.
 * Tailwind's dev chunk keeps its URL across edits, so change detection refetches the known hrefs
 * (with ETags). next dev (Turbopack) writes a CSS chunk again when a page that has it is requested, or for a client
 * subscribed to it on its HMR socket (as a browser tab is: companion.ts subscribes to `chunkPaths`), not when it
 * recompiles: without that subscription (webpack), a refresh after an edit requests the visited routes' payloads first
 * (`pages`), which also finds chunks the edit added. With it, a route is requested again only when a shell asks for
 * its table after an edit (`edited`: its payload may name new chunks).
 */
export class DevStyles {
  private origin: string;
  private verbose: boolean;
  private compiler: Pick<Compiler, 'convertStyles' | 'cssHrefs' | 'webIslandsCss' | 'scanRootFont' | 'htmlClasses' | 'devLoadableCssHrefs'>;
  /** the classes the routes' root layouts put on <html> (htmlClasses) */
  private rootClasses = new Set<string>();
  /** the app's source: a script setting <html>'s font size, the text-scale opt-in (scanRootFont) */
  private projectDir: string | null;
  private chunks = new Map<string, { etag: string | null; css: string }>();
  private routes = new Set<string>();
  /** A visited route can still be waiting for its first complete set of sheets. */
  private compiled = new Set<string>();
  /** the Cookie header a shell sent with its latest read of each route: a page behind a sign-in answers by the session
   *  (signed out, Edge's /workspace redirects to /login: the table had /login's CSS), as Chrome's request of the page
   *  carries its cookies (edge-logged-in) */
  private cookies = new Map<string, string>();
  /** routes whose payload may name other chunks since it was read (an edit came after) */
  private stale = new Set<string>();
  /** the class names the table has rules for (`newClasses`), and words a patch waited for that it never got */
  private classNames = new Set<string>();
  private judged = new Set<string>();
  /** `debug`: where each entry's rule came from (selector as written, at-rules, sheet:line), for the inspector */
  private table: { key: string; json: string; debug: string; webInputs: { href: string; css: string }[] } | null = null;
  private warned = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();
  /** next.config basePath: next dev answers a route's payload below it */
  private base: Promise<BasePath | null>;

  constructor(origin: string, compiler: Pick<Compiler, 'convertStyles' | 'cssHrefs' | 'webIslandsCss' | 'scanRootFont' | 'htmlClasses' | 'devLoadableCssHrefs'>, base: Promise<BasePath | null> = Promise.resolve(null),
              projectDir: string | null = null, verbose = false) {
    this.origin = origin;
    this.verbose = verbose;
    this.compiler = compiler;
    this.base = base;
    this.projectDir = projectDir;
  }

  /** The CLI's warm-up request of the initial route (next.ts `firstPayload`): the table's first read of that route takes
   *  its answer, waiting for it if it is still on its way, rather than a render of its own (a big app's: the synthetic
   *  2,500-component one, 11 s of the table's 13.7 s; dev-first-build-wait). Read once; dropped by an edit. */
  seed: Promise<WarmedPayload | null> | null = null;

  private async fetchRoute(route: string): Promise<Response> {
    const path = serverPath(route, await this.base);
    const seed = await this.seed?.catch(() => null);
    this.seed = null; // (the launch's route: another one first, a deep link, leaves it)
    const cookie = this.cookies.get(route);
    // (the warm-up asked without the device's cookies: its answer is the route's only for a shell that has none)
    if (seed?.path === path && !cookie) return new Response(seed.body, { status: seed.status, headers: { 'content-type': seed.contentType } });
    return fetchRsc(this.origin, path, { untimed: true, headers: cookie ? { Cookie: cookie } : {} });
  }

  /** The style table JSON covering every route seen so far (plus `route`). `discover: false` (a `styles` push after
   *  `refresh()` already rebuilt the table) returns the current table without re-fetching `route` from `next dev`.
   *  `cookie`: the shell's Cookie header, sent with the route's request; a route read with other cookies (a sign-in or
   *  out since) is read again. */
  json(route: string, o: { discover?: boolean; cookie?: string } = {}): Promise<string> {
    return this.serial(async () => {
      if (o.discover !== false && (this.cookies.get(route) ?? '') !== (o.cookie ?? '')) {
        if (o.cookie) this.cookies.set(route, o.cookie);
        else this.cookies.delete(route);
        this.stale.add(route);
      }
      const need = !this.table || (o.discover !== false && (!this.routes.has(route) || this.stale.has(route)));
      const t0 = performance.now();
      this.timing.payload = 0;
      const discovered = need && await this.discover(route);
      const t1 = performance.now();
      await this.reconvert(); // no-op unless the CSS changed
      const t2 = performance.now();
      const first = discovered && !this.compiled.has(route);
      if (discovered) this.compiled.add(route);
      // where a slow table's time went: next dev's render of the route (a big app's first, on a loaded Mac: minutes),
      // the CSS chunks, the conversion (a broker app Edge's 760 KB of Tailwind v4: ~1 s); dev-first-build-wait
      if (t2 - t0 > 5000) {
        const note = first ? ' (first compile)' : '';
        if (this.verbose) log.step(`style table for ${route} in ${s(t2 - t0)} (next dev's payload ${s(this.timing.payload)}, CSS chunks ${s(t1 - t0 - this.timing.payload)}, converted in ${s(t2 - t1)})${note}`);
        else if (discovered) log.step(`Styles for ${route} ready in ${s(t2 - t0)}${note}.`);
      }
      return this.table!.json;
    });
  }

  /** The route whose payload the table waits for from next dev, and since when (the shells' progress line). */
  rendering: { route: string; since: number } | null = null;
  private timing = { payload: 0 };

  /** The inspector's side table of the current style table (`StyleDebug`): fetched only while inspecting. */
  debug(route: string): Promise<string> {
    return this.json(route).then(() => this.table!.debug);
  }

  /** An edit of the app's files: a route's payload is read again when a shell next asks for its table. */
  edited(): void {
    this.seed = null;
    for (const route of this.routes) this.stale.add(route);
  }

  /** The paths of the chunks seen so far below next dev's `/_next/` (`static/chunks/x.css`), as its HMR socket's
   *  `turbopack-subscribe` and `turbopack-message` name them. */
  chunkPaths(): string[] {
    return [...this.chunks.keys()].flatMap((href) => {
      const p = nextAssetUrl(href, this.origin)?.pathname ?? '';
      const at = p.indexOf('/_next/');
      if (at < 0) return [];
      try { return [decodeURIComponent(p.slice(at + '/_next/'.length))]; } catch { return []; } // `[root-of-the-server]__x.css`
    });
  }

  /**
   * Words of a patch's string literals that look like class names (a dash, a variant, an arbitrary value: `bg-amber-200`,
   * `md:p-4`) and that no rule of the table has: a class used for the first time, whose CSS next dev is compiling
   * (companion.ts holds the patch for it). Words judged before (`judge`) do not count.
   */
  newClasses(code: string): string[] {
    if (!this.table) return [];
    const out = new Set<string>();
    for (const m of code.matchAll(STRING_LITERAL)) {
      for (const w of (m[1] ?? m[2] ?? m[3]).split(/\s+/)) if (classLike(w) && !this.classNames.has(w) && !this.judged.has(w)) out.add(w);
    }
    return [...out];
  }

  /** Words a patch waited for: those the table still lacks are no class (`aria-label`) or none the app's CSS makes. */
  judge(words: string[]): void {
    for (const w of words) if (!this.classNames.has(w)) this.judged.add(w);
  }

  /** The CSS chunks seen so far (the inspector serves them as DevTools style sheets). */
  sheets(): { href: string; css: string }[] {
    return [...this.chunks].map(([href, c]) => ({ href, css: c.css }));
  }

  /** Use the same resolved sheets as the native table and release bundle. Serving the original
   *  @imports makes WebView block island startup on another fetch of each remote sheet. */
  css(): Promise<string> {
    return this.serial(async () => this.compiler.webIslandsCss(this.table?.webInputs ?? []));
  }

  /**
   * Refetches the known chunks; true when the table changed (→ tell devices to reload styles). `pages` (after an edit
   * of the app's files): requests the visited routes' payloads first. Without that, the chunks still held the CSS from
   * before the edit (a class added in a component, a CSS variable changed in globals.css) until the app requested the
   * page again. Not on every recompile: each request of a page ends in another `built` of its own.
   */
  refresh(o: { pages?: boolean } = {}): Promise<boolean> {
    return this.serial(async () => {
      if (!this.table) return false;
      const before = this.table.key;
      if (o.pages) {
        this.stale.clear();
        const payloads = await Promise.all([...this.routes].map((route) => this.fetchRoute(route).then((r) => r.text(), () => '')));
        for (const payload of payloads) {
          for (const href of this.compiler.cssHrefs(payload)) if (!this.chunks.has(href)) await this.fetchChunk(href);
        }
      }
      await Promise.all([...this.chunks.keys()].map((href) => this.fetchChunk(href)));
      await this.reconvert();
      return this.table.key !== before;
    });
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => {});
    return next;
  }

  private async discover(route: string): Promise<boolean> {
    if (new URL(route, this.origin).origin !== new URL(this.origin).origin) throw new Error(`not a route of ${this.origin}: ${route}`);
    this.stale.delete(route);
    const since = performance.now();
    this.rendering = { route, since: Date.now() };
    let payload: string, res: Response;
    try {
      res = await this.fetchRoute(route);
      payload = await res.text();
    } finally {
      this.rendering = null;
      this.timing.payload = performance.now() - since;
    }
    // An error page names no stylesheet: the route stays unknown (asked again on the next request) and says so, not an
    // empty table taken for the route's (tailwind3-style-table: a locale middleware's 500 left every class unstyled).
    // A 404/401/403 Flight payload is the route's answer (not-found.tsx, forbidden.tsx…) and names its CSS: recorded.
    const flight = /^text\/x-component\b/.test(res.headers.get('content-type') ?? '');
    if (res.status >= 500 || (!res.ok && !flight)) {
      const w = `GET ${route} → HTTP ${res.status} (next dev's error above): the route's CSS is not in the style table until next dev answers it (${guide('unstyled')})`;
      if (!this.warned.has(w)) log.warn(`styles: ${w}`);
      this.warned.add(w);
      return false;
    }
    this.routes.add(route);
    for (const c of this.compiler.htmlClasses?.(payload) ?? []) this.rootClasses.add(c);
    // Keep cascade order: payload sheets first, then next/dynamic imports which no payload names.
    const hrefs = this.compiler.cssHrefs(payload);
    const dynamic = this.projectDir ? this.compiler.devLoadableCssHrefs?.(this.projectDir) ?? [] : [];
    let complete = true;
    for (const href of [...hrefs, ...dynamic]) {
      if (this.chunks.has(href)) continue;
      await this.fetchChunk(href);
      if (!this.chunks.has(href)) {
        complete = false;
        // Retry missing Next chunks on the next lookup. Don't block each lookup on a failed external service.
        if (nextAssetUrl(href, this.origin)) this.stale.add(route);
      }
    }
    return complete;
  }

  private async fetchChunk(href: string): Promise<void> {
    const prev = this.chunks.get(href);
    const url = nextAssetUrl(href, this.origin);
    if (!url && isRemote(new URL(href, 'https://app/').href)) { // a font service's <link rel="stylesheet">: remote-css.ts
      const css = await fetchRemote(new URL(href, 'https://app/').href, remoteCacheDir(this.projectDir ?? '.')).then((b) => b.toString('utf8'), (e: Error) => {
        const w = `stylesheet ${href}: not fetched (${e.message}): left out of the native styles`;
        if (!this.warned.has(w)) log.warn(`styles: ${w}`);
        this.warned.add(w);
        return null;
      });
      if (css !== null) this.chunks.set(href, { etag: null, css });
      return;
    }
    if (!url) return log.warn(`styles: skipped CSS from another origin: ${href}`);
    const res = await appFetch(url, { headers: prev?.etag ? { 'If-None-Match': prev.etag } : {} });
    if (res.status === 304) return;
    if (!res.ok) return log.warn(`GET ${href} → ${res.status}`);
    this.chunks.set(href, { etag: res.headers.get('etag'), css: await res.text() });
  }

  private async reconvert(): Promise<void> {
    const scopes = this.projectDir ? devScopes(this.projectDir) : new Map<string, 'route' | 'root'>();
    const scopeOf = (href: string) => { const k = sheetKey(href); return scopes.get(k) ?? scopes.get(safeDecode(k)); };
    const inputs = [...this.chunks].map(([href, c]) => { const scope = scopeOf(href); return { href, css: c.css, ...(scope ? { scope } : {}) }; });
    const rootClasses = [...this.rootClasses].sort();
    const key = createHash('sha256').update(JSON.stringify([inputs, rootClasses])).digest('hex');
    if (this.table?.key === key) return;
    const rootFont = this.projectDir ? this.compiler.scanRootFont?.(this.projectDir) : undefined;
    // `@import url(https://fonts.googleapis.com/…)`: fetched once (cached on disk), converted before its importer
    const remote = await resolveRemoteImports(inputs, remoteCacheDir(this.projectDir ?? '.'));
    const { table, warnings: converted, debug } = this.compiler.convertStyles(remote.inputs, { rewriteUrl: rewriteFontUrl, debug: true,
      rootFontScript: !!rootFont?.script, textScale: !!rootFont?.textScale, rootClasses, sourceVars: rootFont?.sourceVars });
    const warnings = [...remote.warnings, ...converted];
    for (const w of warnings) {
      if (this.warned.has(w)) continue;
      this.warned.add(w);
      log.warn(`styles: ${w}`);
    }
    this.table = { key, json: JSON.stringify(table), debug: JSON.stringify({ key, ...(debug as object) }), webInputs: remote.inputs };
    if (this.projectDir) writeClassMaps(this.projectDir, inputs.map((i) => i.css));
    const rules = table as { classes?: object; children?: object; descendants?: object };
    this.classNames = new Set([rules.classes, rules.children, rules.descendants].flatMap((r) => Object.keys(r ?? {})));
  }
}

const s = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const safeDecode = (k: string) => { try { return decodeURIComponent(k); } catch { return k; } };

/**
 * Each sheet's scope as release's (bundle.ts sheetScopes), by next dev's client reference manifests of the routes compiled
 * so far (devSheetScopes; its next/dynamic sheets global): a root layout's sheets another root layout lacks are `root` (a
 * document of the other drops them, as Chrome's full load: island-page-white-flash), a layout's or page's below the
 * root layouts `route` (a document applies them once a payload linked them, in that order: Chrome's /x after /y has
 * y's rules, a page never visited has none: style-table-navigation). A sheet of a page not compiled yet is global.
 */
export function devScopes(projectDir: string): Map<string, 'route' | 'root'> {
  try { return devSheetScopes(projectDir); } catch { return new Map(); }
}

const STRING_LITERAL = /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g;
const CLASS_CHARS = /^[!-]?[a-z@*[][\w\-:./[\]()%#,!&*+=]*$/i;
const FILE = /\.(?:[cm]?[jt]sx?|css|s[ac]ss|json|png|jpe?g|svg|webp|gif)$/i;
/** `bg-amber-200`, `hover:underline`, `w-[13px]`, `bg-black/50`, not `[project]/app/x.tsx`, a URL, a MIME type or a word
 *  without a dash */
const classLike = (w: string) => w.length < 80 && /[-:[]/.test(w) && CLASS_CHARS.test(w) && !w.includes('//') && !w.startsWith('[project]')
  && !FILE.test(w) && (!w.includes('/') || /\/(?:\d+|\[[^\]]*\])$/.test(w));

// a CSS module's block in a dev chunk: `/* [project]/app/x.module.css [app-client] (css) */`, then its rules with the
// generated names `x-module__<hash>__<local>`
const MODULE_BLOCK = /\/\* (\[project\]\/\S+\.module\.(?:css|s[ac]ss)) \[app-client\] \(css\) \*\//g;
const GENERATED = /\.((?:[\w-]+)-module__[\w-]{6}__([\w-]+))/g;

/** The class maps of the CSS modules in next dev's client chunks, for the islands (compiler/css-imports.ts
 *  devClassMapFile); a file is written only when its map changed. */
export function writeClassMaps(projectDir: string, chunks: string[]): void {
  for (const css of chunks) {
    const blocks = [...css.matchAll(MODULE_BLOCK)];
    blocks.forEach((b, i) => {
      const names: Record<string, string> = {};
      for (const [, generated, local] of css.slice(b.index, blocks[i + 1]?.index).matchAll(GENERATED)) names[local] ??= generated;
      const file = devClassMapFile(projectDir, b[1]), json = JSON.stringify(names);
      if (!Object.keys(names).length || (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === json)) return;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, json);
    });
  }
}
