// Routes whose taps wait on the server (V0 item 2: taps wait like the web by default
// ). A push with nothing to show at once (no prefetch, no baked page, no loading state) keeps
// the page it leaves on screen until the server's first rows, as Chrome does, with a pending indicator after 150 ms. A
// page rendered per request without a loading.tsx sends nothing before it has rendered: `check` and `doctor` list them,
// and `dev` says so on the device when a tap waited longer than 300 ms on one (a hint, never an error).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nextDir } from './next-config.ts';
import { appDir, buildRouting, loadingDepths } from './routing.ts';

// The tarball ships its own reference. A linked checkout keeps it at the workspace root.
export function instantTapsDoc(): string {
  const shipped = new URL('../../docs/REFERENCE.md', import.meta.url);
  const file = fs.existsSync(shipped) ? shipped : new URL('../../../../docs/REFERENCE.md', import.meta.url);
  return path.relative(process.cwd(), fileURLToPath(file)).split(path.sep).join('/') + '#instant-taps';
}

export interface TapWait {
  /** The route as Next names it: "/orders/[id]". */
  page: string;
  /** Its page file, relative to the project. */
  file: string;
  /** `dynamic`: rendered per request (ƒ); `on-demand`: params not prerendered render on their first request. */
  kind: 'dynamic' | 'on-demand';
}

type Prerender = { routes: Record<string, { srcRoute?: string | null }>; dynamicRoutes: Record<string, { fallback?: unknown; renderingMode?: string; experimentalPPR?: boolean }> };

/**
 * The pages a tap waits on until the server has rendered them: rendered per request (not prerendered, no Partial
 * Prerendering shell that streams first) with no loading.tsx that wraps their last segment (beside the page or in its
 * parent directory). They are never baked (a bundle embeds prerendered pages only). Null without `next build` output
 * (static and dynamic pages look alike before a build).
 */
export async function tapWaitRoutes(projectDir: string): Promise<TapWait[] | null> {
  let prerender: Prerender;
  let built: Set<string>;
  try {
    const read = (f: string) => JSON.parse(fs.readFileSync(path.join(nextDir(projectDir), f), 'utf8'));
    prerender = read('prerender-manifest.json');
    // the pages that build compiled ("/(tabs)/feed/page" → "/feed"): a page added since is neither static nor dynamic yet
    built = new Set(Object.keys(read('server/app-paths-manifest.json')).filter((k) => k.endsWith('/page'))
      .map((k) => '/' + k.split('/').slice(0, -1).filter((s) => s && !/^\(.*\)$|^@/.test(s)).join('/')));
  } catch {
    return null;
  }
  const routing = await buildRouting(projectDir, 'dev');
  // A concrete path with srcRoute proves Next generated params. A blocking fallback
  // applies only to other values, so it cannot establish a wait for the whole route.
  const prerendered = new Set(Object.entries(prerender.routes ?? {}).map(([route, r]) => r.srcRoute ?? route));
  const out: TapWait[] = [];
  for (const p of routing.pages) {
    if (p.slot || p.page.startsWith('/_') || !built.has(p.page) || prerendered.has(p.page)) continue;
    const dynamic = prerender.dynamicRoutes?.[p.page];
    // a Partial Prerendering shell streams at once; `fallback: false` = every param prerendered (others are 404)
    if (dynamic && (dynamic.renderingMode === 'PARTIALLY_STATIC' || dynamic.experimentalPPR || dynamic.fallback === false)) continue;
    // a loading.tsx shows on a tap only if it wraps the swapped segment (Next keeps it on the parent: depth >= swap - 1,
    // as tapWaitHint); the tap from the page's parent (list → detail) swaps the last segment, so a root loading.tsx
    // does not show for /orders → /orders/1
    if (loadingDepths(projectDir, p.segments).some((d) => d >= p.segments.length - 1)) continue;
    out.push({ page: p.page, file: pageFile(projectDir, p.segments), kind: dynamic ? 'on-demand' : 'dynamic' });
  }
  return out;
}

/** The page file of `segments`, relative to the project ("app/orders/[id]/page.tsx"). */
function pageFile(projectDir: string, segments: string[]): string {
  const dir = path.join(appDir(projectDir), ...segments);
  const file = (() => { try { return fs.readdirSync(dir).find((f) => /^page\.\w+$/.test(f)); } catch { return undefined; } })();
  return path.relative(projectDir, path.join(dir, file ?? 'page.tsx')).split(path.sep).join('/');
}

/** What `check` and `doctor` print for them (null: nothing to say). */
export function tapWaitLines(waits: TapWait[] | null): string[] | null {
  if (!waits?.length) return null;
  const width = Math.max(...waits.map((w) => w.page.length));
  return [
    `${waits.length} route${waits.length > 1 ? 's' : ''} a tap waits on until the server has rendered ${waits.length > 1 ? 'them' : 'it'} (rendered per request, no loading.tsx wraps it; the page left stays meanwhile, as on the web):`,
    ...waits.map((w) => `  ${w.page.padEnd(width)}  ${w.file}${w.kind === 'on-demand' ? ' (params not prerendered)' : ''}`),
    `a loading.tsx beside the page shows at once on a tap (${instantTapsDoc()})`,
  ];
}

/** A tap a dev shell reported (`tap-wait`): the entry held `ms` with nothing to show, swapping at `depth`. */
export interface TapWaitReport { route: string; page?: string; segments?: string[]; depth?: number; ms: number }

/**
 * The dev overlay's hint for a tap that waited, or null when the route has a loading.tsx that wraps the swapped
 * segment (the wait was its first rows': next dev rendering, not the app's missing boundary).
 */
export function tapWaitHint(projectDir: string, r: TapWaitReport): { title: string; message: string } | null {
  if (!r.segments || r.page === undefined) return null; // (a URL no page matches: a 404 or a route handler)
  const depth = r.depth ?? r.segments.length;
  if (loadingDepths(projectDir, r.segments).some((d) => d >= depth - 1)) return null;
  const dir = path.relative(projectDir, path.join(appDir(projectDir), ...r.segments)).split(path.sep).join('/');
  return {
    title: `A tap waited ${Math.round(r.ms)} ms on ${r.page}`,
    message: `Nothing of it could show until the server had rendered it: no loading.tsx wraps the page. ` +
      `Add ${dir}/loading.tsx (it shows at once on a tap), or wrap its slow part in <Suspense>. ` +
      `A release build also prefetches links in view and embeds static pages (bake). ${instantTapsDoc()}`,
  };
}
