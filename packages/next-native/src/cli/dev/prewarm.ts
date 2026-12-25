// `next dev` compiles each route on its first request: a tap on a page nobody opened yet waits seconds for that compile
// (the spinner, then the page). Once the session is up, the prewarmer asks next dev for the pages the app's screens can
// reach, as a browser would (a full GET: the page's HTML compiles what the app's RSC requests of it need), so the taps
// after it find them compiled. Order: the initial route, then the links on each page
// it warmed (the screen shown first: its links are where the user taps next; a device's navigation moves the links of
// the page it opened to the front; devices also report the links their screens show). The route table only names the
// pages: one URL per dynamic route warms the pattern, and a page no warmed page or screen links to is left alone (a work
// in progress with a build error there would break the whole session: once any compiled page has one, next dev answers
// 500 for every page and every HMR `built` carries it to every client until it is fixed). At most `concurrency`
// requests at a time; none starts while a device waits on next dev for a route its user opened (`deviceFetch`); a
// redirect (an auth wall) or an error is not tried again; a build error (a linked page that does not compile) stops the
// prewarmer with the page and the error in the terminal. `dev --no-prewarm` turns it off.

/** What the prewarmer reads of the dev route table (compiler routing.ts `Routing`). */
export interface RouteTable { pages: { page: string }[] }

export interface PrewarmOptions {
  /** next dev's origin. */
  origin: string;
  routing: RouteTable;
  /** next.config basePath ('' without one): the table's pages are below it. */
  basePath: string;
  first: string;
  /** Links the devices showed before the prewarmer started (dev shells' link messages): first after `first`. */
  links?: string[];
  concurrency?: number;
  /** A device's wait (deviceFetch) longer than this no longer holds the prewarmer (a message lost with its socket). */
  holdMs?: number;
  log: (line: string) => void;
  /** The build error line (default `log`). */
  warn?: (line: string) => void;
  /** The CLI's appFetch: the app's Accept-Language (Node's `*` makes locale middleware answer 500). */
  fetch?: typeof fetch;
}

export interface Prewarm {
  /** A device's request for `route` went to next dev or was answered; `waiting`: the device still waits on next dev
   *  (the route-fetch message of a dev shell). The route's links go first. */
  deviceFetch(device: string, route: string, waiting: boolean): void;
  /** A device shows a link to `route` (the link message of a dev shell): its page goes first (also after the first
   *  pass ended: warmed as it comes). */
  link(route: string): void;
  /** True for next dev's request log line of a prewarm request (the session does not print those). */
  quiet(line: string): boolean;
  stop(): void;
  /** The first pass: every page known when it ended (or a build error stopped it). */
  done: Promise<{ warmed: number; redirected: number; failed: number; ms: number }>;
}

interface Pattern { page: string; regex: RegExp; dynamic: boolean }

/** `/blog/[slug]` → its URL regex (catch-alls and optional catch-alls too); route groups are not in the table's names. */
export function pageRegex(page: string): RegExp {
  const body = page.split('/').filter(Boolean).map((s) => {
    if (/^\[\[\.\.\..+\]\]$/.test(s)) return '(?:/.*)?';
    if (/^\[\.\.\..+\]$/.test(s)) return '/.+';
    if (/^\[.+\]$/.test(s)) return '/[^/]+';
    return '/' + s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('');
  return new RegExp(`^${body || '/'}$`.replace(/^\^\(\?:\/\.\*\)\?\$$/, '^/.*$'));
}

/** The same-origin `<a href>` paths of a page's HTML, in document order (no query, no hash, below `base`). */
export function pageLinks(html: string, pageUrl: string, base: string): string[] {
  const out: string[] = [];
  const origin = new URL(pageUrl).origin;
  for (const m of html.matchAll(/<a\b[^>]*?\shref=(?:"([^"]*)"|'([^']*)')/gi)) {
    const href = (m[1] ?? m[2]).replace(/&amp;/g, '&');
    let url: URL;
    try { url = new URL(href, pageUrl); } catch { continue; }
    if (url.origin !== origin) continue;
    let p = url.pathname;
    if (base) { if (p !== base && !p.startsWith(base + '/')) continue; p = p.slice(base.length) || '/'; }
    if (p.length > 1) p = p.replace(/\/$/, '');
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

/** The build error of next dev's 500 page (its `_error` page with the compile error: a page that does not compile, or
 *  any compiled page's while one has a build error), as `<file> <message>`; null for other answers (a page's own render
 *  error). */
export function buildError(html: string): string | null {
  const data = /<script id="__NEXT_DATA__" type="application\/json"[^>]*>([^<]*)<\/script>/.exec(html)?.[1];
  let next: { page?: string; err?: { message?: string } } | undefined;
  try { next = data ? JSON.parse(data) : undefined; } catch { return null; }
  const message = next?.page === '/_error' ? next.err?.message : undefined;
  return message ? message.replace(/\x1b\[[0-9;]*m/g, '').split('\n').filter((l) => l.trim()).slice(0, 2).join(' ').replace(/^\.\//, '') : null;
}

export function startPrewarm(o: PrewarmOptions): Prewarm {
  const fetchFn = o.fetch ?? fetch;
  const concurrency = o.concurrency ?? 2;
  const holdMs = o.holdMs ?? 30_000;
  const patterns: Pattern[] = o.routing.pages.map((r) => ({ page: r.page, regex: pageRegex(r.page), dynamic: r.page.includes('[') }));
  // static pages before dynamic ones of the same shape (`/blog/new` is not `/blog/[slug]`), as Next's sorted routes
  const direct = (path: string) => patterns.find((p) => !p.dynamic && p.regex.test(path)) ?? patterns.find((p) => p.regex.test(path));
  // a URL no page names that a rewrite serves below a dynamic first segment (next-intl's `localePrefix: "as-needed"`:
  // `/schlaeger` is `/[locale]/schlaeger` for the default locale; racketshop-trial warmed 0 routes): matched as if it
  // had that segment; of the two readings (`/schlaeger` is also `/[locale]` itself) the page with more static segments
  // wins, as in Next's route order
  const rootDynamic = (p: Pattern) => /^\/\[[^.\]]+\]/.test(p.page);
  const statics = (p: Pattern | undefined) => (p ? p.page.split('/').filter((x) => x && !x.startsWith('[')).length : -1);
  const match = (path: string) => {
    const d = direct(path);
    const r = patterns.filter((p) => rootDynamic(p) && p.regex.test(`/_${path === '/' ? '' : path}`)).sort((a, b) => statics(b) - statics(a))[0];
    return statics(r) > statics(d) ? r : d ?? r;
  };
  const queue: string[] = [];
  const queued = new Set<string>(); // patterns queued or done: each one once
  const links = new Map<string, string[]>(); // warmed path → its links
  const requested = new Set<string>(); // paths whose next dev log line is still to come
  const add = (path: string) => {
    const pattern = match(path);
    if (!pattern || queued.has(pattern.page)) return false;
    queued.add(pattern.page);
    queue.push(path);
    return true;
  };
  /** `paths` (a page's links) before the pages still waiting, in their order: new patterns and waiting ones. */
  const promote = (paths: string[]) => {
    const front = paths.filter((l) => {
      const at = queue.indexOf(l);
      if (at >= 0) { queue.splice(at, 1); return true; }
      if (!add(l)) return false;
      queue.pop(); // (added at the end)
      return true;
    });
    queue.unshift(...front);
  };
  add(o.first);

  const holds = new Map<string, ReturnType<typeof setTimeout>>();
  let stopped = false, running = 0, finished = false;
  const counts = { warmed: 0, redirected: 0, failed: 0 };
  const t0 = performance.now();
  const controller = new AbortController();
  let finish!: (r: { warmed: number; redirected: number; failed: number; ms: number }) => void;
  const done = new Promise<{ warmed: number; redirected: number; failed: number; ms: number }>((r) => (finish = r));

  const warm = async (path: string) => {
    const url = o.origin + o.basePath + (path === '/' && o.basePath ? '' : path);
    requested.add(path);
    try {
      const res = await fetchFn(url, { redirect: 'manual', signal: controller.signal, headers: { accept: 'text/html' } });
      const html = res.headers.get('content-type')?.includes('text/html') ? await res.text() : (await res.arrayBuffer(), '');
      if (res.status >= 300 && res.status < 400) counts.redirected++;
      else if (res.status >= 500) counts.failed++;
      else counts.warmed++;
      const error = res.status >= 500 ? buildError(html) : null;
      if (error && !stopped) {
        (o.warn ?? o.log)(`prewarm stopped: next dev answered ${path} with a build error (${error}). Until it is fixed, next dev ` +
          `answers 500 for every page; a page you are still writing: next-native dev --no-prewarm compiles only the pages you open`);
        halt();
        return;
      }
      const found = pageLinks(html, url, o.basePath);
      links.set(path, found);
      promote(found); // the page's links next (the screen's: where its user taps), in its order
    } catch {
      if (!stopped) counts.failed++;
    }
  };

  /** Starts requests up to `concurrency` unless a device waits; the first time nothing is left, the summary line.
   *  Pages found later (a device's links) are warmed as they come. */
  const kick = () => {
    while (!stopped && !holds.size && running < concurrency && queue.length) {
      const path = queue.shift()!;
      running++;
      void warm(path).finally(() => { running--; kick(); });
    }
    if (finished || running || (queue.length && !stopped)) return;
    finished = true;
    const result = { ...counts, ms: Math.round(performance.now() - t0) };
    if (!stopped) {
      const extra = [counts.redirected && `${counts.redirected} redirected`, counts.failed && `${counts.failed} failed`].filter(Boolean).join(', ');
      o.log(`prewarmed ${counts.warmed} route${counts.warmed === 1 ? '' : 's'} in ${Math.round(result.ms / 1000)} s${extra ? ` (${extra})` : ''}`);
    }
    finish(result);
  };
  const halt = () => {
    stopped = true;
    controller.abort();
    for (const t of holds.values()) clearTimeout(t);
    holds.clear();
    kick();
  };
  const pathOf = (route: string) => route.split(/[?#]/)[0].replace(/(.)\/$/, '$1');
  for (const r of o.links ?? []) promote([pathOf(r)]);
  kick();

  return {
    deviceFetch(device, route, waiting) {
      clearTimeout(holds.get(device));
      holds.delete(device);
      promote(links.get(pathOf(route)) ?? []); // the page it opens: its links next
      if (waiting) holds.set(device, setTimeout(() => { holds.delete(device); kick(); }, holdMs));
      else kick();
    },
    link(route) {
      promote([pathOf(route)]);
      kick();
    },
    quiet(line) {
      const m = /^\s*GET (\S+) \d{3} in /.exec(line);
      const path = m && (o.basePath && m[1].startsWith(o.basePath) ? m[1].slice(o.basePath.length) || '/' : m[1]);
      return !!path && requested.delete(path);
    },
    stop: halt,
    done,
  };
}
