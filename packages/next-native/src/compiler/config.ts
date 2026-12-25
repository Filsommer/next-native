// next-native.config.json (SPEC §4.8), with defaults for every field.
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_BUNDLE_ID } from './app-id.ts';
import { readRecord } from './web-islands-record.ts';
export { DEFAULT_BUNDLE_ID } from './app-id.ts';

/** Client components that need a browser DOM (SPEC §12). */
export interface DomConfig {
  /** `web`: an island whose imports need a DOM renders in a web island (WKWebView); `off`: it stays native */
  fallback: 'web' | 'off';
  /** a DOM-dependent island without a fix ("use web", a .native variant, an alias) fails the build */
  strict: boolean;
  /** modules always rendered on the web: app files ("app/chart.tsx", like "use web") or packages ("chart.js") */
  web: string[];
  /** modules whose DOM use is a false positive: never a reason to fall back */
  native: string[];
  /**
   * `lazy` (default): WebKit starts with the first web island; `idle`: a page loads once the launch screen's islands
   * are on screen, so the first web island shows in ~0.1 s instead of ~0.5 s, for ~38 MiB more after every launch
   *
   */
  preload: 'idle' | 'lazy';
  /** packages that see a browser window and document wherever they are imported, as the built-in analytics / monitoring
   *  SDK list does. Also accepts "./lib/analytics.ts" and "!package" to opt out of a built-in binding. */
  browser: string[];
  /** Use the installed package instead of its native adapter. */
  unshim: string[];
  /** Client entry files whose initial render can retry once in a WebView. */
  webOnError: string[];
  /** next-native.web-islands.json's entries (web-islands-record.ts: the safety net's finds), also in `web` */
  recorded: string[];
}

/**
 * Which statically prerendered pages a release build embeds (SPEC §4.1). `shells` (the default with a `serverUrl`, iOS
 * and Android): the launch route, the 404 page, every static shell and fallback shell (a prerender with dynamic holes:
 * its static part shows at once, offline too) and the loading states; complete pages come from the server (prefetched
 * by links, as on the web). An array: `shells` plus these complete pages (paths "/search" or page patterns
 * "/product/[id]": its prerendered paths). `launch`: the launch route, the 404 page and the loading states only;
 * `all` (the default without a server): every static page and the images they show; `none`: nothing, the launch route
 * too comes from the server.
 */
export type BakePolicy = 'shells' | 'launch' | 'all' | 'none' | string[];

export interface NativeConfig {
  name: string;
  ios: { bundleId: string; teamId: string | null; minIOS: string };
  /** Android: applicationId defaults to ios.bundleId; minSdk 29, versionCode 1 */
  android: { applicationId: string; minSdk: number; versionCode: number; versionName: string; cleartextHosts?: string[] };
  serverUrl: string | null;
  initialRoute: string;
  /** unset: `defaultBake` (`shells` with a server, iOS and Android, else `all`; buildBundle decides, as the server can come from the environment) */
  bake?: BakePolicy;
  /**
   * Release islands.js: `split` into chunks loaded on first use (default), or one file (`lazy`, IslandsLoading).
   * `webApis`: split builds leave out the Web APIs no bundled code names (web-apis.ts: IndexedDB, OPFS, WebSocket,
   * EventSource, BroadcastChannel, geolocation, DeviceMotion); this keeps those listed, or "all".
   */
  islands: { loading: 'split' | 'lazy'; webApis?: string[] | 'all' };
  /** islands bundle only: import specifier -> replacement ("./native/some-lib.tsx", relative to the project) */
  aliases: Record<string, string>;
  dom: DomConfig;
  /**
   * React Compiler for the islands (react-compiler.ts): true, false or babel-plugin-react-compiler options; unset
   * follows next.config `reactCompiler`
   */
  reactCompiler?: boolean | Record<string, unknown>;
  /** Default for eligible lists. A local data-native-virtual-list takes precedence. */
  virtualList?: 'auto' | 'on' | 'off';
  /**
   * SPEC §10.1: the app's default per overlay, below an explicit `data-native-overlay` and above
   * the default (`auto`: web-faithful, the app's markup): `{ "popover": "system", "tooltip": "none" }`, or one value for
   * dialogs, drawers, popovers and tooltips. Values: auto |
   * system | sheet | popover | modal | callout | inline | none.
   */
  presentation: Partial<Record<PresentationOverlay, Presentation>>;
  /**
   * SPEC §10.6a: how routes are presented when a soft navigation opens them (`routePresentations`), by Next route
   * pattern (`/login`, `/photo/[id]`, `/onboarding/**`): `{ "presentation": "fullScreenModal" | "formSheet" |
   * "transparentModal" | "push" | "browser", "detents": ["50%", "fit", "large"], "grabber": true, "cornerRadius": 24,
   * "overInitial": true }`. The web build is untouched (a link's `data-native-presentation` overrides per link).
   */
  routes?: Record<string, unknown>;
  /**
   * Per-screen bench marks (ios/Runtime/App/NNScreenMarks.swift): `screens.<key>` in Documents/nn-bench.json, as the
   * Expo twin of the Shop writes them. `screens`: route pattern → key, or `{key, ready: "content" | "complete" |
   * "islands" | [...]}`; `overlays`: popup selector (`[data-slot=drawer-popup]`, `.class`, `#id`, tag) → key.
   */
  bench?: { screens?: Record<string, string | { key: string; ready?: string | string[] }>; overlays?: Record<string, string> };
  /**
   * SPEC §4.4 "Launch snapshot": `true` keeps what the launch route's client components last rendered on the device and
   * shows it in the next cold launch's first frame, before JavaScript (ios/Runtime/JS/NNLaunchSnapshot.swift, Android
   * js/NNLaunchSnapshot.kt). For pages whose content is client state (a local-first app's numbers): the first frame
   * shows the last session's, the islands' first render replaces it. Default off.
   */
  launchSnapshot?: boolean;
  /**
   * What the app fetches before a tap (docs/REFERENCE.md "Prefetching"). `links` (default true): links in view and pressed
   * prefetch as next/link does on the web; `false` treats every link as `prefetch={false}` (a page's data is fetched on
   * the tap; `router.prefetch()` still asks). `tabs` (default false): once the launch settled, each tab not visited yet
   * is made ready ahead (Android renders its first page hidden, iOS evaluates its modules and asks a page with holes),
   * which goes beyond Next.js on the web. A tab whose link sets `prefetch` itself is never made ahead.
   */
  prefetch: { links: boolean; tabs: boolean };
  /**
   * OTA by deployment (SPEC §15): when an installed app adopts a new deployment and when it asks for a store update.
   * `resumeMinutes`: a return from the background after this long checks for a new deployment (cold launches always do);
   * `graceWeeks`: once the store has a newer binary for this long, older binaries show a blocking update screen;
   * `minimumBuild`: binaries below this build number (CFBundleVersion / versionCode: `50`, or `"1.2.3"` compared as
   * Apple compares versions) block at once when the store has a newer one; `ios.appStoreId`: the App Store page the
   * update screen opens (else the store lookup's). `requiredBefore` (an ISO date-time or ms): an app running a
   * deployment built before it must update (a blocking screen, or the app's own UI through @next-native/core/updates); kept by
   * every later deploy while it stays here (NEXT_NATIVE_UPDATE_REQUIRED=1 marks one build: `deploymentUpdates`).
   * `prompt: false`: no built-in "New version — Update" pill (the app's own UI, or the next cold
   * launch / resume window).
   * `firstLaunch` (the first launch of a new binary, with a `serverUrl`): `"fallback"` (default) holds the launch
   * screen up to `firstLaunchTimeout` ms (default 1500, the latest check and its download together; 0: never wait) and
   * shows the embedded deployment when not ready (the new one then pends: never swapped in under the user);
   * `"require-latest"` shows "Connect to the internet — Try again" without an answer; `"embedded"` never waits.
   * docs/guides/updates.md.
   */
  updates: {
    graceWeeks: number; resumeMinutes: number; minimumBuild: { ios?: number | string; android?: number | string };
    requiredBefore?: string | number;
    prompt?: boolean;
    firstLaunch?: 'fallback' | 'require-latest' | 'embedded';
    firstLaunchTimeout?: number;
    ios?: { appStoreId?: string };
    /** Play has no public version lookup: the update gate asks this URL (`{"versionCode": 57, "minSdk": 30}`), SPEC §15.4 */
    android?: { lookupUrl?: string };
    /** Ed25519 public keys (base64 of 32 bytes) a release build trusts to sign OTA deployments (compiler/ota-signing.ts,
     *  docs/guides/ota-signing.md): it adopts only a deployment one of them signed. Two during a key rotation. */
    publicKeys?: string[];
  };
}

export type PresentationOverlay = 'popover' | 'dialog' | 'drawer' | 'tooltip';
const PRESENTATION_OVERLAYS = new Set(['popover', 'dialog', 'drawer', 'tooltip']);
const PRESENTATIONS = ['auto', 'system', 'sheet', 'popover', 'modal', 'callout', 'inline', 'none'] as const;
export type Presentation = typeof PRESENTATIONS[number];
const isPresentation = (v: unknown): v is Presentation => PRESENTATIONS.includes(v as Presentation);

export function hasLegacyMenuSetting(raw: unknown): boolean {
  return raw === 'menu' || !!raw && typeof raw === 'object' && Object.entries(raw).some(([k, v]) => k === 'menu' || k === 'select' || v === 'menu');
}

export const MENU_WARNING = "Styled menus and selects ignore this setting, so use Native Select (<select>) for the phone's menu.";

/** `presentation` with unknown overlays or values reported (and dropped); one value is every overlay's. */
export function presentationDefaults(raw: unknown, warn: (m: string) => void = (m) => console.warn(m)): NativeConfig['presentation'] {
  const out: NativeConfig['presentation'] = {};
  if (hasLegacyMenuSetting(raw)) warn(MENU_WARNING);
  if (raw === 'menu') return out;
  if (typeof raw === 'string') {
    if (!isPresentation(raw)) warn(`next-native.config.json presentation: unknown presentation ${JSON.stringify(raw)} (${PRESENTATIONS.join(', ')})`);
    else if (raw !== 'auto') for (const k of PRESENTATION_OVERLAYS) out[k as PresentationOverlay] = raw;
    return out;
  }
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'menu' || k === 'select' || v === 'menu') continue;
    if (!PRESENTATION_OVERLAYS.has(k)) warn(`next-native.config.json presentation.${k}: unknown overlay (${[...PRESENTATION_OVERLAYS].join(', ')})`);
    else if (!isPresentation(v)) warn(`next-native.config.json presentation.${k}: unknown presentation ${JSON.stringify(v)}`);
    else out[k as PresentationOverlay] = v;
  }
  return out;
}

/** One `routes` entry as the manifest carries it (SPEC §10.6a), most specific pattern first. */
export interface RoutePresentation {
  pattern: string;
  /** the pattern as a regular expression over the URL's path (ICU and java.util.regex compatible) */
  regex: string;
  presentation: 'fullScreenModal' | 'formSheet' | 'transparentModal' | 'push' | 'browser';
  /** fractions of the sheet's largest height ("0.5"), "fit" (the content's height) or "large"; the first is the initial one */
  detents?: string[];
  grabber?: boolean;
  cornerRadius?: number;
  /** a cold launch or deep link on the route presents it over the initial route instead of showing it as a screen */
  overInitial?: boolean;
}

const ROUTE_PRESENTATIONS: Record<string, RoutePresentation['presentation']> = {
  fullScreenModal: 'fullScreenModal', 'full-screen-modal': 'fullScreenModal', formSheet: 'formSheet', 'form-sheet': 'formSheet',
  transparentModal: 'transparentModal', 'transparent-modal': 'transparentModal', push: 'push', card: 'push', browser: 'browser',
};

/** A detent as the runtimes read it: "large", "fit" or a fraction ("0.5"); null when it is none of the accepted forms. */
export function routeDetent(raw: unknown): string | null {
  if (typeof raw === 'number') return raw > 0 && raw <= 1 ? String(raw) : null;
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (s === 'large' || s === 'fit') return s;
  if (s === 'medium') return '0.5';
  const pct = /^(\d+(?:\.\d+)?)%$/.exec(s);
  if (pct) { const v = Number(pct[1]) / 100; return v > 0 && v <= 1 ? String(v) : null; }
  const n = /^\d*\.?\d+$/.test(s) ? Number(s) : NaN;
  return n > 0 && n <= 1 ? String(n) : null;
}

/** A Next route pattern as a regular expression over a URL's path: `[id]` one segment, `[...slug]` one or more,
 *  `[[...slug]]` and `**` zero or more, `*` one; route groups `(name)` are not in URLs; a trailing slash is optional. */
export function routePatternRegex(pattern: string): string {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let out = '';
  for (const seg of pattern.split('/').filter(Boolean)) {
    if (/^\(.+\)$/.test(seg) && !seg.startsWith('(.')) continue; // a route group
    if (seg === '**' || /^\[\[\.\.\..+\]\]$/.test(seg)) out += '(?:/.*)?';
    else if (/^\[\.\.\..+\]$/.test(seg)) out += '/.+';
    else if (seg === '*' || /^\[.+\]$/.test(seg)) out += '/[^/]+';
    else out += '/' + esc(seg);
  }
  return `^${out}/?$`;
}

/** Specificity per segment, as Next orders routes: static, then dynamic, then catch-all, then optional ones. */
function patternRank(pattern: string): number[] {
  return pattern.split('/').filter((s) => s && !(/^\(.+\)$/.test(s) && !s.startsWith('(.'))).map((s) =>
    s === '**' || /^\[\[\.\.\./.test(s) ? 3 : /^\[\.\.\./.test(s) ? 2 : s === '*' || s.startsWith('[') ? 1 : 0);
}

/** `routes` (SPEC §10.6a) as the manifest's `routePresentations`, most specific first; unknown values reported, dropped. */
export function routePresentations(raw: unknown, warn: (m: string) => void = (m) => console.warn(m)): RoutePresentation[] | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) { warn('next-native.config.json routes: an object of route patterns ("/login": { "presentation": "fullScreenModal" })'); return null; }
  const out: RoutePresentation[] = [];
  for (const [pattern, v] of Object.entries(raw as Record<string, unknown>)) {
    const at = `next-native.config.json routes[${JSON.stringify(pattern)}]`;
    if (!pattern.startsWith('/')) { warn(`${at}: a route pattern starts with "/"`); continue; }
    const o = (typeof v === 'string' ? { presentation: v } : v) as Record<string, unknown> | null;
    const presentation = o && typeof o.presentation === 'string' ? ROUTE_PRESENTATIONS[o.presentation] : undefined;
    if (!o || !presentation) { warn(`${at}.presentation: one of fullScreenModal, formSheet, transparentModal, push, browser`); continue; }
    const e: RoutePresentation = { pattern, regex: routePatternRegex(pattern), presentation };
    if (o.detents !== undefined) {
      const list = Array.isArray(o.detents) ? o.detents : [o.detents];
      const detents = list.map((d) => { const r = routeDetent(d); if (r === null) warn(`${at}.detents: ${JSON.stringify(d)} is not a fraction (0.5), a percentage ("50%"), "fit", "medium" or "large"`); return r; })
        .filter((d): d is string => d !== null);
      if (presentation !== 'formSheet') warn(`${at}.detents: only a formSheet has detents`);
      else if (detents.length) e.detents = [...new Set(detents)];
    }
    if (typeof o.grabber === 'boolean') e.grabber = o.grabber;
    if (typeof o.cornerRadius === 'number' && o.cornerRadius >= 0) e.cornerRadius = o.cornerRadius;
    if (presentation === 'browser' && o.overInitial === true) warn(`${at}.overInitial: browser opens from in-app navigation only`);
    else if (o.overInitial === true) e.overInitial = true;
    for (const k of Object.keys(o)) if (!['presentation', 'detents', 'grabber', 'cornerRadius', 'overInitial'].includes(k)) warn(`${at}.${k}: unknown field`);
    out.push(e);
  }
  const rank = new Map(out.map((e) => [e, patternRank(e.pattern)]));
  out.sort((a, b) => {
    const ra = rank.get(a)!, rb = rank.get(b)!;
    for (let i = 0; i < Math.max(ra.length, rb.length); i++) {
      const x = ra[i] ?? -1, y = rb[i] ?? -1;
      if (x !== y) return x - y;
    }
    return 0;
  });
  return out.length ? out : null;
}

/** `bake`, with an unknown value reported (and the default used). */
export function bakePolicy(raw: unknown, warn: (m: string) => void = (m) => console.warn(m)): BakePolicy | undefined {
  if (raw === undefined || raw === 'shells' || raw === 'launch' || raw === 'all' || raw === 'none') return raw;
  if (Array.isArray(raw) && raw.every((r) => typeof r === 'string' && r.startsWith('/'))) return raw;
  warn(`next-native.config.json bake: ${JSON.stringify(raw)} is not "shells", "launch", "all", "none" or a list of routes ("/search", "/product/[id]"); using the default`);
  return undefined;
}

/** `prefetch`, with an unknown shape reported (and the defaults used for what is wrong). */
export function prefetchPolicy(raw: unknown, warn: (m: string) => void = (m) => console.warn(m)): NativeConfig['prefetch'] {
  const out = { links: true, tabs: false };
  if (raw === undefined) return out;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    warn(`next-native.config.json prefetch: ${JSON.stringify(raw)} is not an object ({ "links": false } or { "tabs": true }); using the defaults`);
    return out;
  }
  for (const [k, v] of Object.entries(raw)) {
    if ((k === 'links' || k === 'tabs') && typeof v === 'boolean') out[k] = v;
    else warn(`next-native.config.json prefetch.${k}: ${k === 'links' || k === 'tabs' ? `${JSON.stringify(v)} is not true or false` : 'unknown field ("links", "tabs")'}; ignored`);
  }
  return out;
}

/** `updates.publicKeys` with malformed entries reported (and dropped): base64 of a 32-byte Ed25519 key. */
export function publicKeys(raw: unknown, warn: (m: string) => void = (m) => console.warn(m)): string[] {
  if (raw === undefined) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list.filter((k) => {
    const ok = typeof k === 'string' && Buffer.from(k, 'base64').length === 32 && Buffer.from(k, 'base64').toString('base64') === k;
    if (!ok) warn(`next-native.config.json updates.publicKeys: ${JSON.stringify(k)} is not an Ed25519 public key (base64 of 32 bytes; next-native ota keygen writes one)`);
    return ok;
  }) as string[];
}

/** `dom` with its defaults, and the safety net's record (next-native.web-islands.json) added to `web`. */
function domConfig(projectDir: string, raw: Partial<DomConfig> | undefined): DomConfig {
  const recorded = Object.keys(readRecord(projectDir));
  const list = (field: 'web' | 'native' | 'browser' | 'unshim' | 'webOnError') => {
    const values = [raw?.[field] ?? []].flat();
    for (const value of values) {
      const name = typeof value === 'string' ? (field === 'browser' ? value.replace(/^!/, '') : value) : '';
      if (field === 'unshim' && name.startsWith('./')) throw new Error('next-native.config.json dom.unshim: name a package or @scope/*, or use aliases for an app file');
      if (!name || name !== name.trim() || /^[!/]/.test(name) || name.split('/').includes('..')
        || (name.includes('*') && !/^@[^/*]+\/\*$/.test(name)) || (field === 'webOnError' && !/\.[cm]?[jt]sx?$/.test(name))) {
        throw new Error(`next-native.config.json dom.${field}: expected ${field === 'webOnError' ? 'a client entry file (./app/chart.tsx)' : 'a package, @scope/* or app file'}, got ${JSON.stringify(value)}`);
      }
    }
    return values;
  };
  const web = list('web');
  for (const e of recorded) if (!web.includes(e)) web.push(e);
  return { fallback: 'web', strict: false, preload: 'lazy', ...raw, web, native: list('native'), browser: list('browser'), unshim: list('unshim'), webOnError: list('webOnError'), recorded };
}

/** Browser routes require an origin even when every native page is baked. */
export function browserServer(url: string | null | undefined): boolean {
  if (!url) return false;
  try { return ['http:', 'https:'].includes(new URL(url).protocol); } catch { return false; }
}

export function readConfig(projectDir: string): NativeConfig {
  const file = path.join(projectDir, 'next-native.config.json');
  let raw: Partial<NativeConfig> = {};
  try {
    if (fs.existsSync(file)) raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); // (a BOM: Windows PowerShell 5.1, older Notepad)
  } catch (e) {
    throw new Error(`${path.relative(process.cwd(), file) || file}: ${(e as Error).message}`);
  }
  if (raw.aliases != null && (Array.isArray(raw.aliases) || typeof raw.aliases !== 'object')) {
    throw new Error('next-native.config.json aliases: expected a map of imports to replacements');
  }
  for (const [key, target] of Object.entries(raw.aliases ?? {})) {
    if (!key || typeof target !== 'string' || !target.trim()) throw new Error(`next-native.config.json aliases: ${key} needs a replacement import or ./path/to/file`);
  }
  if (raw.virtualList !== undefined && !['auto', 'on', 'off'].includes(raw.virtualList)) {
    console.warn('next-native.config.json virtualList: expected auto, on or off');
    delete raw.virtualList;
  }
  return {
    name: raw.name ?? 'Next Native',
    ios: { bundleId: DEFAULT_BUNDLE_ID, teamId: null, minIOS: '17.0', ...raw.ios },
    android: { applicationId: raw.android?.applicationId ?? raw.ios?.bundleId ?? DEFAULT_BUNDLE_ID, minSdk: 29, versionCode: (raw as { build?: number }).build ?? 1, versionName: (raw as { version?: string }).version ?? '1.0', ...raw.android },
    serverUrl: raw.serverUrl ?? null,
    initialRoute: raw.initialRoute ?? '/',
    bake: bakePolicy(raw.bake),
    islands: { loading: 'split', ...raw.islands },
    aliases: raw.aliases ?? {},
    // (`"browser": "@acme/analytics"`: one name, not a string whose parts match other names)
    dom: domConfig(projectDir, raw.dom),
    reactCompiler: raw.reactCompiler,
    virtualList: raw.virtualList,
    // The source check and dev log report legacy menu options once, including app-wide settings.
    presentation: presentationDefaults(raw.presentation, (m) => { if (m !== MENU_WARNING) console.warn(m); }),
    routes: raw.routes,
    bench: raw.bench,
    launchSnapshot: raw.launchSnapshot === true,
    prefetch: prefetchPolicy(raw.prefetch),
    updates: { graceWeeks: 8, resumeMinutes: 30, minimumBuild: {}, ...raw.updates, publicKeys: publicKeys(raw.updates?.publicKeys) },
  };
}
