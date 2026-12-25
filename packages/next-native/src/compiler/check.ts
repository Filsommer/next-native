// `next-native check`: what an app's source uses that native renders differently, with file and line, before the app
// runs. No `next build`, no network; the answers come from the code that decides them in a build:
//   CSS      each CSS file the app imports goes through the app's own pipeline (next.config's Turbopack loaders, e.g.
//            @tailwindcss/turbopack, or its PostCSS plugins, then Next's default browser targets) and through the style
//            converter; its warnings are the findings (compat.ts `cssWarning` leaves out what says nothing about
//            native), placed where the app wrote the rule or uses the class.
//   DOM      the release islands build's DOM scan (`withDomFallback`, never written): the client files (the app's,
//            and the packages' its Server Components render) it makes web islands, with the import or API needing a DOM.
//   HTML     JSX elements SPEC §14 says native does not render (compat.ts `ELEMENTS`), inline `style={{…}}` properties
//            the converter drops, the Motion features its shim does not play (compat.ts `MOTION_GAPS`), outside web
//            islands.
// Comments are blanked before anything reads the source (a class or an API named in a comment is no use), and test
// and story files are no source of the app.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { transform } from 'lightningcss';
import { build, type InputOptions } from 'rolldown';
import { parseSync } from 'rolldown/utils';
import { appSources, hasUseWeb, isVendoredPackage, keyToFile, nativeVariant } from './client-modules.ts';
import { type CompatStatus, compatRow, cssWarning, ELEMENTS, FIX, MOTION_GAPS, MOTION_PACKAGES, MOTION_RULE, MOTION_STYLE_KEYS, NOT_CUSTOM } from './compat.ts';
import { browserServer, hasLegacyMenuSetting, MENU_WARNING, readConfig, routePresentations } from './config.ts';
import { moduleRules } from './module-rules.ts';
import { WEB_RULE, displayId, type DomFinding, unjudgedProbes } from './dom.ts';
import { readRecord } from './web-islands-record.ts';
import { NEVER_FIRED } from '../runtime/event-names.js';
import { buildError, DomStrictError, islandsEntry, instrumentationScope, withDomFallback, type IslandsOptions } from './islands.ts';
import { clientEnv, moduleRoot, nextConfig, type NextConfigValues } from './next-config.ts';
import { convertStyles, type CssInput } from './styles/index.ts';
import { remoteCacheDir, resolveRemoteImports } from './remote-css.ts';
import { matchingRules, runLoaders } from './turbopack-rules.ts';
import { serverAppDir } from './module-map.ts';
import { permissionFindings } from './permissions-check.ts';
import { typesFindings, wholePageFindings } from './check-dropin.ts';
import { pushScreenHints, type PushScreenHint } from './push-screen.ts';
import { missingApiFindings, platformFindings, unguardedPackageApis, webIslandPackageFindings } from './check-platform.ts';

export interface CheckFinding {
  /** project-relative, `/`-separated */
  file: string; line: number;
  area: 'css' | 'html' | 'dom' | 'library' | 'project';
  /** what is used */
  what: string;
  status: CompatStatus;
  consequence: string;
  fix: string;
  /** which of next-native's rules decided it */
  source: string;
  /** the same use elsewhere */
  more?: { file: string; line: number }[];
  /** the docs/COMPAT.md row it falls under (a dropped CSS property: compat.ts compatRow) */
  compat?: string;
}
export interface CheckResult {
  dir: string;
  findings: CheckFinding[];
  /** what the check could not look at, and why */
  notes: string[];
  files: { source: number; css: number; client: number };
  ms: Record<string, number>;
  /** layouts where `data-native-push="screen"` fits (suggest) or was left out for their client state: hints, not findings */
  pushScreen: PushScreenHint[];
}
export interface CheckOptions {
  /** also list what is used and supported in a way worth knowing ("use web" files, native shims) */
  all?: boolean;
}

const SHIMS = fileURLToPath(new URL('../runtime/shims/', import.meta.url));
const SKIP_TOP = new Set(['public', 'out', 'build', 'dist', 'coverage', 'ios', 'android']);
// Next's default browserslist (the CSS it emits is lowered for these: nesting flattened, light-dark() as variables)
const NEXT_TARGETS = { chrome: 111 << 16, edge: 111 << 16, firefox: 111 << 16, safari: (16 << 16) | (4 << 8) };
const TAILWIND = /@tailwind\b|@import\s+["']tailwindcss|@apply\b|@theme\b|@utility\b/;

const posix = (p: string) => p.split(path.sep).join('/');
const lineAt = (text: string, index: number) => { let n = 1; for (let i = text.indexOf('\n'); i >= 0 && i < index; i = text.indexOf('\n', i + 1)) n++; return n; };
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TEST_FILE = /(^|\/)(__tests__|__mocks__)\/|\.(test|spec|stories)\.[cm]?[jt]sx?$/;

/** The source with its comments blanked, offsets and lines kept (as it is when it does not parse). */
export function withoutComments(file: string, code: string): string {
  if (!code.includes('//') && !code.includes('/*')) return code;
  const { comments, errors } = parseSync(path.basename(file).replace(/\.[cm]?js$/, '.jsx'), code);
  if (errors.length) return code;
  let out = '', at = 0;
  for (const c of comments) { out += code.slice(at, c.start) + code.slice(c.start, c.end).replace(/[^\n]/g, ' '); at = c.end; }
  return out + code.slice(at);
}

/** Checks the app in `projectDir`. Reads only; the working directory is the project's while it runs (Tailwind's base). */
export async function checkApp(projectDir: string, o: CheckOptions = {}): Promise<CheckResult> {
  const dir = fs.realpathSync(projectDir);
  const t0 = performance.now();
  const notes: string[] = [];
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    // next.config's distDir (base-ui-docs builds into export/) holds Next's output, not the app's source (loaded in the
    // project's directory, as Next does: fumadocs-mdx's next.config builds source.config.ts relative to it)
    const dists: string[] = [];
    let images: NextConfigValues['images'];
    for (const m of ['release', 'dev'] as const) {
      const c = await nextConfig(dir, m).catch(() => undefined);
      if (c?.distDir) dists.push(path.resolve(dir, c.distDir) + path.sep);
      if (m === 'release') images = c?.images;
    }
    const sources = new Map(appSources(dir).filter((f) => !TEST_FILE.test(posix(path.relative(dir, f))) && !dists.some((d) => f.startsWith(d)))
      .map((f) => [f, withoutComments(f, fs.readFileSync(f, 'utf8'))]));
    const t1 = performance.now();
    const dom = await domCheck(dir, sources, notes, !!o.all);
    const t2 = performance.now();
    // the files native never renders: web islands, what only they import, and files with a .native variant
    const webFiles = webOnly(dir, sources, dom.web);
    const css = await cssCheck(dir, sources, webFiles, notes, dists);
    const t3 = performance.now();
    // next.config basePath: the runtimes request routes, Server Actions, images, public files and OTA downloads below it
    // (NNBasePath; OTA since hosting-matrix): nothing to say
    const html = elementCheck(dir, sources, webFiles, notes);
    html.push(...permissionFindings(dir, sources, !!o.all)); // navigator.geolocation without permissions.location
    html.push(...nextApiCheck(dir, sources, webFiles)); // Next APIs silent natively (nda-host-leftovers)
    html.push(...workerScriptCheck(dir, sources)); // Worker scripts a web island copies unbundled (juno-gap-web-island-fill-fix)
    html.push(...scrollStateCheck(dir, sources, webFiles)); // React state per scroll event (juno-perf-fixes)
    // what Vela's cold drop-in met (check-cold-dropin-lints): a web island around a layout's {children}, two @types/react
    html.push(...wholePageFindings(dir, sources, dom.webExports), ...typesFindings(dir));
    // platform gaps the RecoTravels port met (check-platform.ts)
    html.push(...missingApiFindings(dir, sources, webFiles), ...webIslandPackageFindings(dir, sources, dom.web),
      ...platformFindings(dir, sources, webFiles, !!o.all, (f) => /\.[jt]sx$/.test(f) || dom.native.has(f),
        !images?.unoptimized && (images?.loader ?? 'default') === 'default' && !images?.loaderFile));
    const menu = menuSetting(dir, sources, webFiles, dists);
    if (menu) html.push(menu);
    // where a whole-screen push fits a layout (iOS `data-native-push="screen"`; push-screen-hint): a hint, never a finding
    const pushScreen = pushScreenHints(dir, sources, webFiles);
    const order = { unsupported: 0, partial: 1, supported: 2 };
    const findings = [...dom.findings, ...css.findings, ...html].sort((a, b) => order[a.status] - order[b.status] || a.file.localeCompare(b.file) || a.line - b.line);
    const ms = (a: number, b: number) => Math.round(b - a);
    return { dir, findings, notes, pushScreen, files: { source: sources.size, css: css.files, client: dom.client },
      ms: { read: ms(t0, t1), dom: ms(t1, t2), css: ms(t2, t3), html: ms(t3, performance.now()), total: ms(t0, performance.now()) } };
  } finally {
    process.chdir(cwd);
  }
}

// --- DOM and libraries ----------------------------------------------------------------------------------------------

/** The line of the import of `spec` (a package, or an app file as the scan names it) in a module, else of `fallback`. */
function importLine(code: string, spec: string): number {
  const pkg = !/\.\w+$/.test(spec);
  const name = pkg ? escapeRe(spec) : `[^'"]*${escapeRe(path.posix.basename(spec).replace(/\.\w+$/, ''))}(?:\\.\\w+)?`;
  const m = new RegExp(`(?:from|import|require)\\s*\\(?\\s*['"]${name}${pkg ? `(?:/[^'"]*)?` : ''}['"]`).exec(code);
  if (m) return lineAt(code, m.index);
  // `@radix-ui/react-menubar` reached through the `radix-ui` package (the islands build resolves barrels to their parts)
  const scope = /^@([\w-]+)\//.exec(spec)?.[1];
  return scope ? importLine(code, scope) : 1;
}

/** The line of the first use of one of the scan's API names (`document.createElement`, `.getContext`, `window.DOMParser`). */
function apiLine(code: string, apis: string[]): number {
  const first = apis.flatMap((api) => {
    const exact = api.includes('…') || / /.test(api) ? null : api.replace(/^window\./, '');
    const last = /([\w$]+)[^\w$]*$/.exec(api)?.[1];
    for (const needle of [exact, last]) {
      const m = needle ? new RegExp(`(?<![\\w$])${escapeRe(needle)}(?![\\w$])`).exec(code) : null;
      if (m) return [m.index];
    }
    return [];
  });
  return first.length ? lineAt(code, Math.min(...first)) : 1;
}

/** A module's path below its innermost node_modules (`pliny/search/KBarButton.js`; pnpm's `.pnpm/…/node_modules/x/…` too). */
const packagePath = (key: string) => /(?:^|\/)node_modules\/((?:(?!\/node_modules\/).)*)$/.exec(key)?.[1] ?? key;

/** A package module's package name, and where the app imports it (its own subpath first: `pliny/search/KBarButton`). */
function packageImport(key: string, sources: Map<string, string>, web: Set<string>): { pkg: string; at: { file: string; line: number; exact: boolean } | null } {
  const parts = packagePath(key).split('/');
  const pkg = parts[0].startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  const sub = parts.slice(pkg.split('/').length).join('/').replace(/\.[cm]?[jt]sx?$/, '').replace(/\/index$/, '');
  let best: { file: string; line: number; score: number } | null = null;
  // 3: the module's own path (`pliny/search/KBarButton`), 2: its file name, 1: any import of the package
  for (const [file, code] of sources) {
    if (web.has(file)) continue;
    for (const m of code.matchAll(new RegExp(`(?:from|import|require)\\s*\\(?\\s*['"](${escapeRe(pkg)}(?:/[^'"\\n]*)?)['"]`, 'g'))) {
      const spec = m[1].slice(pkg.length + 1);
      const score = spec === sub ? 3 : spec && path.posix.basename(spec) === path.posix.basename(sub) ? 2 : 1;
      if (!best || score > best.score) best = { file, line: lineAt(code, m.index), score };
    }
  }
  return { pkg, at: best && { file: best.file, line: best.line, exact: best.score > 1 } };
}

const some = (apis: string[]) => `${apis.slice(0, 4).join(', ')}${apis.length > 4 ? ` (+${apis.length - 4})` : ''}`;

async function domCheck(dir: string, sources: Map<string, string>, notes: string[], all: boolean): Promise<{ findings: CheckFinding[]; web: Set<string>; client: number; native: Set<string>;
  webExports: Map<string, string[] | null> }> {
  const findings: CheckFinding[] = [];
  const web = new Set<string>();
  // the app's web islands for check-dropin.ts wholePageFindings: file → its exports that are (null: all)
  const webExports = new Map<string, string[] | null>();
  const native = new Set<string>(); // the modules native islands bundle (not only web islands reach them)
  const rel = (file: string) => posix(path.relative(dir, file));
  const read = (file: string) => sources.get(file) ?? (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
  for (const f of sources.keys()) if (hasUseWeb(f)) { web.add(f); webExports.set(f, null); }
  const settings = readConfig(dir);
  const config = settings.dom;
  const override = (what: string, consequence: string, fix = '') => {
    if (fix || all) findings.push({ file: 'next-native.config.json', line: 1, area: 'project', what,
      status: fix ? 'partial' : 'supported', consequence, fix, source: 'native overrides (SPEC §12)' });
  };
  for (const p of routePresentations(settings.routes, () => {}) ?? []) if (p.presentation === 'browser') {
    override(`routes ${p.pattern} → browser`, 'in-app navigation opens the full server page outside the native stack',
      browserServer(process.env.NEXT_NATIVE_SERVER_URL || settings.serverUrl) ? '' : 'set an HTTP(S) serverUrl for release or use a bundled "use web" leaf');
  }
  let root = dir;
  let entry: ReturnType<typeof islandsEntry>;
  let scan: Awaited<ReturnType<typeof withDomFallback>> | null = null;
  let strict: DomFinding[] | null = null;
  try {
    // as a release build: the app's "use client" files and the packages' client modules its Server Components render
    // (a dev session's first build has only the app's: a package's island came later, and check missed it: pliny's
    // KBarButton in starter-blog), bundled with the islands' aliases, shims and transforms, scanned, never written.
    // Those packages' modules are known from Next's client-reference manifests (module-map.ts), a `next build`'s: with
    // none, as a dev session's first build (its registry has the workspace packages' client files and Base UI's parts
    // by directory: base-ui-docs' DialogPortal and MenuRoot, which a release scan without manifests cannot know)
    const mode = fs.existsSync(serverAppDir(dir, 'release')) ? 'release' : 'dev';
    root = await moduleRoot(dir, mode);
    entry = islandsEntry(dir, root, mode);
    if (mode === 'dev') notes.push('no `next build` output (.next/server/app): checked as a dev session\'s first build; the packages\' client components your Server Components render (a search button, a UI kit\'s parts) are not all checked: Next names them in its build manifests; run `next build` once, then check again');
    if (!entry.registry.length && !entry.instrumentation) return { findings, web, client: 0, native, webExports };
    const io: IslandsOptions = { projectDir: dir, moduleRoot: root, outFile: path.join(dir, '.next-native', 'check.js'), mode, env: await clientEnv(dir, mode) };
    io.browserScope = await instrumentationScope(io);
    unjudgedProbes.clear();
    scan = await withDomFallback(io, entry, [], async (input: InputOptions) => {
      // the React Compiler changes no DOM use: left out (Babel over every module, and a cache it would write)
      const plugins = (await Promise.all([input.plugins].flat(4) as unknown[])).filter((p) => (p as { name?: string } | null)?.name !== 'nn-react-compiler');
      return build({ ...input, plugins: plugins as InputOptions['plugins'], write: false, logLevel: 'silent' });
    }, false);
  } catch (e) {
    if (!(e instanceof DomStrictError)) {
      notes.push(`client components not checked for DOM use: the islands bundle does not build (${buildError(e).split('\n').filter(Boolean).slice(0, 3).join(' ').slice(0, 400)}). Are the app's dependencies installed?`);
      return { findings, web, client: 0, native, webExports };
    }
    strict = e.dom;
  }
  // `typeof document` tests the islands build could not judge (their value leaves the module): one finding per package
  // (env-probe-sweep; dev prints the same once per package)
  const probePkgs = new Map<string, CheckFinding>();
  for (const [id, lines] of unjudgedProbes) {
    const m = /[\\/]node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)[\\/](?!.*[\\/]node_modules[\\/])/.exec(id);
    const name = m ? m[1].replace(/\\/g, '/') : rel(id);
    const at = { file: m ? `node_modules/${posix(id.slice(m.index + 1 + 'node_modules/'.length))}` : rel(id), line: lines[0] };
    const known = probePkgs.get(name);
    if (known) { (known.more ??= []).push(at); continue; }
    const f: CheckFinding = { ...at, area: 'library', what: `${name}: an "am I in a browser" test (typeof document) whose value leaves what the build judges`, status: 'partial',
      consequence: 'natively it reads "no DOM", so the package takes its server path there; Chrome takes its browser path, which may work with what native client components have (the window, document-lite)',
      fix: 'For a non-visual SDK, add it to dom.browser. For browser UI, use "use web". Otherwise try the feature natively (focus / visibility refetch, cookies, redirects); report a difference: the islands build answers such tests by rule (SPEC §4, documentLiteGuards)',
      source: 'documentLiteGuards (env-probe-sweep)' };
    probePkgs.set(name, f); findings.push(f);
  }
  unjudgedProbes.clear();
  if (scan) {
    // A split proxy has an automatic web reason, but the registry's other exports still try native first.
    const entries = new Set(entry!.registry.map(r => r.key));
    const retryable = scan.web.filter(m => m.reason === 'on error' || (m.exports && entries.has(m.key)));
    for (const field of ['webOnError', 'unshim', 'native', 'web', 'browser'] as const) {
      for (const value of config[field]) {
        if (field === 'web' && config.recorded.includes(value)) continue;
        const rule = moduleRules(dir, [value]);
        const found = field === 'webOnError' ? retryable.some((m) => rule(m.file))
          : [...scan.scan.graph.keys()].some((id) => rule(id));
        const effect = field === 'webOnError' ? 'tries native first and retries a failed first render once in a web island'
          : field === 'browser' ? value.startsWith('!') ? 'removes browser bindings' : 'binds browser globals during module initialization'
          : field === 'unshim' ? 'uses the installed package in place of its native shim'
          : field === 'web' ? 'requests a web island' : 'disregards DOM scan hits for this module';
        override(`dom.${field} ${value}`, found ? effect : 'no matching native module for this override',
          found ? '' : field === 'webOnError' ? 'name a native "use client" entry rendered by a Server Component, or put "use web" on a leaf'
            : 'check the installed package, scope or project-relative path and any aliases');
      }
    }
    for (const [source, target] of Object.entries(settings.aliases)) override(`aliases ${source} → ${target}`, 'configured for native imports only');
  }
  // island-safety-net: what `next-native dev` or `build` found falling back (next-native.web-islands.json)
  for (const [entry, r] of Object.entries(readRecord(dir))) {
    findings.push({ file: /\.\w+$/.test(entry) ? entry : `node_modules/${entry}`, line: 1, area: 'dom', status: 'partial',
      what: `needs a DOM (${r.why})`, consequence: 'renders as a web island (recorded in next-native.web-islands.json): a WebView in place of the native views',
      fix: 'a .native.tsx variant beside it, or another library through "aliases" in next-native.config.json; then remove its entry',
      source: `island safety net: ${r.found}` });
  }
  const dom = strict ?? scan!.dom;
  // one finding per library (or imported app module) and consequence: the files it makes web islands are its places,
  // the APIs all of theirs (each file reaches its own parts of a package: recharts was 74 findings in shadcn-v4)
  const libs = new Map<CheckFinding, { label: string; apis: Set<string> }>();
  // (a consequence's kind: what happens, without the file's own exports: recharts' importers each name theirs)
  const kind = (c: string) => c.replace(/ \([^()]*#[^()]*\)$/, '').replace(/^(its exports .*? render|this client file renders|the client files importing it \(or their exports that use it\) render) in a web island/, 'in a web island');
  const add = (f: CheckFinding, label: string, apis: Set<string>) => {
    // (a file's own DOM code, label '', is its own finding; an imported module's is one finding with its importers)
    const known = label ? [...libs].find(([k, v]) => v.label === label && kind(k.consequence) === kind(f.consequence)) : undefined;
    if (!known) { findings.push(f); if (label) libs.set(f, { label, apis: new Set(apis) }); return; }
    const [k, v] = known;
    if (k.consequence !== f.consequence) k.consequence = `the client files importing it (or their exports that use it) render ${kind(f.consequence)}`;
    if (!(k.file === f.file && k.line === f.line) && !k.more?.some((m) => m.file === f.file && m.line === f.line)) (k.more ??= []).push({ file: f.file, line: f.line });
    for (const a of apis) v.apis.add(a);
    k.what = `${label} (uses ${some([...v.apis].sort())})`;
  };
  const boundaries = new Map<string, DomFinding[]>();
  for (const f of dom) boundaries.set(f.boundary, [...boundaries.get(f.boundary) ?? [], f]);
  const deferred: { f: CheckFinding; label: string; apis: Set<string>; exact: boolean }[] = [];
  // a package is named by the entry the file imports (`@ui-sdk/react/carousel`): a UI kit's entries are its components,
  // each the web island of its own importer, as the islands build decides them (a finding per package listed calendar
  // and put carousel, combobox, command and input-otp under it: check-misses-runtime-islands). Of several entries the
  // file imports, the one whose modules reach the DOM use; the package's name when that is not one.
  const entryOf = (file: string, pkg: string, module: string): string => {
    const specs = [...scan?.scan.resolved.get(file) ?? []].filter(([s]) => s === pkg || s.startsWith(`${pkg}/`));
    if (specs.length < 2) return specs[0]?.[0] ?? pkg;
    const reaches = (from: string) => {
      const seen = new Set([from]);
      for (const id of seen) {
        if (displayId(root, id) === module || rel(id) === module) return true;
        for (const d of scan!.scan.graph.get(id) ?? []) seen.add(d);
      }
      return false;
    };
    const reaching = specs.filter(([, id]) => reaches(id));
    return reaching.length === 1 ? reaching[0][0] : pkg;
  };
  const fallback = new Set(scan?.fallback ?? []);
  for (const [key, found] of boundaries) {
    const file = keyToFile(root, key);
    const inApp = !file.includes(`${path.sep}node_modules${path.sep}`);
    const code = read(file);
    const explicit = found.some((f) => f.apis.includes(WEB_RULE));
    const becomesWeb = explicit || (!strict && config.fallback === 'web');
    if (becomesWeb) web.add(file);
    // what the file imports that needs a DOM (the chain's next step), or its own code
    const groups = new Map<string, Set<string>>();
    for (const f of found) {
      // (a workspace package's file is named from the project: ../packages/react/src/x.tsx)
      const at = f.chain.findIndex((c) => key.endsWith('/' + c) || path.resolve(dir, c) === file);
      let next = f.chain[at + 1] ?? '';
      if (next && !/\.\w+$/.test(next)) next = entryOf(file, next, f.module);
      groups.set(next, new Set([...groups.get(next) ?? [], ...f.apis]));
    }
    const exports = found.every((f) => f.exports) ? [...new Set(found.flatMap((f) => f.exports!))].sort() : null;
    if (becomesWeb && inApp) webExports.set(file, exports);
    const owner = scan?.hints.find(h => h.reason.startsWith('Web island.') && h.owner.split('#')[0] === rel(file))?.owner;
    const part = exports ? `its exports ${some(exports)} render` : inApp ? 'this client file renders' : 'the package\'s client component imported here renders';
    const base = {
      status: (becomesWeb ? 'partial' : 'unsupported') as CompatStatus,
      consequence: strict ? 'the build fails here (next-native.config.json dom.strict): the file needs a DOM and nothing says how to handle it'
        : becomesWeb ? `${part} in a web island: a WebView in place of the native views, with its own React tree (context from native components crosses as data only)` + (owner ? ' (' + owner + ')' : '')
          : 'stays native (next-native.config.json dom.fallback: "off") and throws where this code runs: there is no DOM',
      fix: FIX.webIsland,
      source: 'DOM scan (compiler/dom.ts, SPEC §12)',
    };
    if (!inApp) {
      // a package's own client module, rendered from a Server Component (the release registry has it: pliny's
      // KBarButton → kbar in starter-blog): one finding for the package, at the app's import of it. Needing a DOM as a
      // whole it is not proxied: it renders natively and re-mounts as its web island where it throws (islands.ts)
      if (becomesWeb && fallback.has(key)) base.consequence = 'renders natively first; where its DOM code runs (it throws: opening it, Emotion\'s first style) it re-mounts as a web island at run time, a WebView in place of the native views with its own React tree (state inside it starts over)';
      const { pkg, at } = packageImport(key, sources, web);
      // the first other package on each chain (the module's own package may lead it: [pliny, kbar, @radix-ui/react-portal])
      const via = [...new Set(found.flatMap((f) => f.chain.find((c) => c !== pkg && !/\.\w+$/.test(c) && !c.startsWith(`${pkg}/`)) ?? []))];
      const label = `${pkg}${via.length ? ` → ${via.join(', ')}` : ''}`;
      const apis = new Set([...groups.values()].flatMap((a) => [...a]));
      deferred.push({ f: { file: at ? rel(at.file) : `node_modules/${packagePath(key)}`, line: at?.line ?? 1, area: 'library', what: `${label} (uses ${some([...apis].sort())})`, ...base }, label, apis, exact: !!at?.exact });
      continue;
    }
    if (explicit) {
      if (all) findings.push({ file: rel(file), line: 1, area: 'dom', what: 'next-native.config.json dom.web',
        status: 'supported', consequence: `${part} in a web island, as asked`, fix: '', source: 'web islands (SPEC §12)' });
      continue;
    }
    for (const [next, apis] of groups) {
      const pkg = next !== '' && !/\.\w+$/.test(next);
      add({
        file: rel(file),
        line: next ? importLine(code, next) : apiLine(code, [...apis]),
        area: pkg ? 'library' : 'dom',
        what: next ? `${pkg ? '' : 'import of '}${next} (uses ${some([...apis].sort())})` : `DOM API ${some([...apis].sort())}`,
        ...base,
      }, next && `${pkg ? '' : 'import of '}${next}`, apis);
    }
  }
  // package modules the app imports by their path first; a shared chunk (pliny's chunk-*.js) only names a place when
  // its package has none yet (any import of the package, else the module itself)
  for (const d of deferred.sort((a, b) => Number(b.exact) - Number(a.exact))) {
    const known = [...libs].find(([k, v]) => v.label === d.label && k.consequence === d.f.consequence)?.[0];
    add(!d.exact && known ? { ...d.f, file: known.file, line: known.line } : d.f, d.label, d.apis);
  }
  if (scan) {
    for (const m of scan.web) if (m.reason !== 'auto' && m.reason !== 'on error') { web.add(m.file); webExports.set(m.file, null); }
    // what native islands bundle: the registry's native files and what they import, web islands not followed
    const queue = entry!.registry.map((r) => r.file).filter((f) => !web.has(f));
    for (const id of queue) { if (native.has(id) || web.has(id)) continue; native.add(id); queue.push(...scan.scan.graph.get(id) ?? []); }
    // a package module there that uses a browser API the runtime lacks without testing for it (a library that takes
    // the browser path behind a document-lite test: typeof-document-libraries-fix c15), from its rendered code
    const output = (scan.result as { output?: { modules?: Record<string, { code: string | null }> }[] }).output ?? [];
    for (const [id, m] of output.flatMap((c) => Object.entries(c.modules ?? {}))) {
      const file = id.replace(/\?.*$/, '');
      if (!m.code || !native.has(file) || !file.includes(`${path.sep}node_modules${path.sep}`)) continue;
      for (const api of unguardedPackageApis(m.code)) {
        const { pkg, at } = packageImport(file, sources, web);
        const f: CheckFinding = { file: at ? rel(at.file) : `node_modules/${packagePath(file)}`, line: at?.line ?? 1, area: 'library', what: `${pkg} (uses ${api.what}, not tested for)`,
          status: 'unsupported', consequence: `the package runs natively and ${api.consequence.replace(/^undefined natively[^:]*: /, '')}`, fix: api.fix, source: api.source };
        if (!findings.some((k) => k.what === f.what)) findings.push(f);
      }
    }
    for (const hint of scan.hints) {
      if (hint.reason.startsWith('Provider effects can stop') && sources.has(path.resolve(dir, hint.module))) continue;
      if (hint.reason.startsWith('Web island.') && (scan.dom.some(d => d.module === hint.module)
        || scan.web.some(m => m.reason !== 'auto' && rel(m.file) === hint.owner.split('#')[0]))) continue;
      findings.push({ file: hint.owner.split('#')[0], line: 1, area: 'library', what: hint.module + ' in ' + hint.owner,
        status: 'partial', consequence: hint.reason, fix: hint.fix, source: 'Native client graph' });
    }
    const shims = new Map<string, string[]>();
    for (const [id, deps] of scan.scan.graph) {
      if (!sources.has(id)) continue;
      // an app component's own event handler that touches the DOM stays native (dom.ts domFindings): it fails when it runs
      const use = scan.scan.uses.get(id);
      const events = use?.apis.length ? [] : use?.events;
      if (events?.length && !web.has(id)) {
        findings.push({ file: rel(id), line: apiLine(read(id), events), area: 'dom', what: `DOM API ${some(events)} in an event handler`, status: 'unsupported',
          consequence: 'the component stays native, where this call has no DOM: the handler fails at that line when it runs', fix: FIX.handler,
          source: 'DOM scan (compiler/dom.ts, SPEC §12)' });
      }
      // a component that renders no element of its own with DOM uses only in its effects (an analytics provider): native
      const effects = scan.guarded.get(id);
      if (effects && !web.has(id)) {
        const code = read(id), effectLine = code.split('\n').findIndex((l) => /\buse(?:Layout|Insertion)?Effect\b\s*\(/.test(l)) + 1;
        const line = apiLine(code, effects);
        const owner = scan.hints.find(h => h.module === rel(id))?.owner;
        findings.push({ file: rel(id), line: line === 1 && effectLine > 0 ? effectLine : line, area: 'dom', what: `DOM API ${some(effects)} in an effect of a component that renders no element of its own`,
          status: 'partial', consequence: 'stays native around its children. The effect stops at a known DOM gap. Development warns once per file. App errors still propagate' + (owner ? ' (' + owner + ')' : ''),
          fix: 'check SDK initialization and event delivery. For an import reading window.document, list the SDK or ./lib/analytics.ts in dom.browser. Use a <name>.native.tsx variant for a native effect', source: 'DOM scan (compiler/dom-exports.ts hostlessEffects, SPEC §12)' });
      }
      for (const d of deps) if (d.startsWith(SHIMS)) shims.set(id, [...shims.get(id) ?? [], posix(d.slice(SHIMS.length)).replace(/\.js$/, '')]);
    }
    if (all) {
      for (const m of scan.web) {
        if (m.reason === 'auto' || m.reason === 'on error' || !sources.has(m.file)) continue;
        findings.push({ file: rel(m.file), line: 1, area: 'dom', what: m.reason === 'use web' ? '"use web"' : 'next-native.config.json dom.web', status: 'supported',
          consequence: 'renders in a web island, as asked' + (scan.hints.find(h => h.owner.split('#')[0] === rel(m.file))?.owner.replace(/^/, ' for ') ?? ''), fix: FIX.webIsland, source: 'web islands (SPEC §12)' });
      }
      for (const [id, names] of shims) {
        // the package a shim stands in for: base-ui/dialog → @base-ui/react, embla-react → embla-carousel-react
        const packages = new Set(names.filter((n) => !/^(next-(link|image|navigation|router)|react-dom)$/.test(n)).map((n) => (n.startsWith('base-ui/') ? '@base-ui/react'
          : n.startsWith('ui-sdk/') ? '@ui-sdk/react' : n.startsWith('radix/') ? '@radix-ui' : n.startsWith('react-aria/') ? 'react-aria-components' : n.replace(/^embla(-react)?/, 'embla-carousel$1'))));
        for (const name of packages) {
          const code = read(id);
          const at = new RegExp(`(?:from|import|require)\\s*\\(?\\s*['"]${escapeRe(name)}[^'"\\n]*['"]`).exec(code) ?? (name === '@radix-ui' ? /['"]radix-ui['"]/.exec(code) : null);
          findings.push({ file: rel(id), line: at ? lineAt(code, at.index) : 1,
            area: 'library', what: `${name === '@radix-ui' ? '@radix-ui/*' : name} → native shim`, status: 'supported', consequence: 'the import resolves to next-native\'s native-backed implementation in the app (the web keeps the package)',
            fix: 'if the adapter breaks, list the package in dom.unshim or supply a native replacement with aliases', source: 'runtime/shims' });
        }
      }
    }
  }
  return { findings, web, client: entry!.registry.length, native, webExports };
}

// --- CSS ------------------------------------------------------------------------------------------------------------

/** Shared by check and dev. A global setting only affects a project with styled menus.
 * Keep local settings on unrelated controls (especially a plain select) quiet. */
export function menuSetting(dir: string, sources?: Map<string, string>, web = new Set<string>(), dists: string[] = []): CheckFinding | undefined {
  const finding = (file: string, line: number): CheckFinding => ({
    file: posix(path.relative(dir, file)), line, area: 'library', what: 'System menu setting', status: 'partial',
    consequence: MENU_WARNING, fix: '', source: '',
  });
  const config = path.join(dir, 'next-native.config.json');
  let global = false;
  if (fs.existsSync(config)) {
    const text = fs.readFileSync(config, 'utf8').replace(/^\uFEFF/, '');
    const { presentation } = JSON.parse(text);
    if (hasLegacyMenuSetting(presentation)) return finding(config, lineAt(text, text.indexOf('"presentation"')));
    global = presentation === 'system';
  }
  sources ??= new Map(appSources(dir).filter((f) => !TEST_FILE.test(f)).map((f) => [f, fs.readFileSync(f, 'utf8')]));
  const setting = /\bdata-native-(?:control\s*=\s*\{?\s*["']platform|overlay\s*=\s*\{?\s*["'](?:menu|system))["']|(?<![\w-])native-(?:menu|system|look-platform)(?![\w-])|--native-(?:look["']?\s*:\s*["']?platform|presentation["']?\s*:\s*["']?(?:menu|system))\b/;
  const menu = /^(?:DropdownMenu|ContextMenu|Menu(?:bar)?|(?:Filterable)?Select)(?:Primitive)?(?:\.?(?:Root|Content|Popup|Trigger|Portal|Item|SubContent))?$/;
  let first: CheckFinding | undefined;
  // A look on a wrapper reaches its descendants. Presentation belongs to the popup itself.
  const direct = new Map<string, CheckFinding>(), ancestors = new Map<string, CheckFinding>();
  for (const [file, code] of sources) {
    if (web.has(file) || code.includes('use web') && hasUseWeb(file) || !/\.[jt]sx?$/.test(file) || !/Menu|Select|react-(?:dropdown-menu|context-menu|menubar|select)|<html|<body/.test(code)) continue;
    const parsed = parseSync(file.replace(/\.js$/, '.jsx'), code);
    const aliases = new Map<string, string>();
    const parents: { part: string; selectors: string[] }[] = [];
    const visit = (n: Node, inherited = false) => {
      if (n.type === 'ImportDeclaration') {
        const radix = /^@radix-ui\/react-(?:dropdown-menu|context-menu|menubar|select)$/.test(String((n.source as Node).value));
        for (const spec of n.specifiers as Node[]) {
          const local = String((spec.local as Node).name);
          if (radix) aliases.set(local, 'Menu');
          else if (isNode(spec.imported)) aliases.set(local, String(spec.imported.name));
        }
      }
      if (n.type === 'JSXElement') {
        const open = n.openingElement as Node;
        const tag = jsxName(open.name) ?? '';
        const name = tag.replace(/^\w+/, (id) => aliases.get(id) ?? id);
        const attrs = code.slice(open.start, open.end as number);
        const local = setting.test(attrs);
        if ((tag === 'html' || tag === 'body') && local) global = true;
        const part = name.slice(name.lastIndexOf('.') + 1);
        // React Aria puts the overlay options on Popover, a child of the trigger or Select.
        const popup = part === 'Popover' && /^(?:MenuTrigger|SubmenuTrigger|Select)$/.test(parents.at(-1)?.part ?? '');
        const selectors: string[] = [];
        for (const attr of open.attributes as Node[]) {
          const key = jsxName(attr.name);
          if (key === 'className') {
            const value = attrValue(attr);
            const classes = typeof value === 'string' ? value.split(/\s+/) : code.slice(attr.start, attr.end as number).match(/[\w-]+/g);
            for (const c of classes ?? []) selectors.push('.' + c);
          } else if (key === 'data-slot' && typeof attrValue(attr) === 'string') selectors.push(`[data-slot=${attrValue(attr)}]`);
        }
        if (menu.test(name) || menu.test(part) || popup) {
          const here = finding(file, lineAt(code, n.start));
          if (!first || local || inherited) first = here;
          global ||= local || inherited;
          for (const key of selectors) direct.set(key, here);
          for (const parent of parents) for (const key of parent.selectors) ancestors.set(key, here);
        }
        parents.push({ part, selectors });
        inherited ||= local && /native-(?:control|look)/.test(attrs);
      }
      for (const v of Object.values(n)) {
        if (isNode(v)) visit(v, inherited);
        else if (Array.isArray(v)) for (const child of v) if (isNode(child)) visit(child, inherited);
      }
      if (n.type === 'JSXElement') parents.pop();
    };
    visit(parsed.program as unknown as Node);
    if (global && first) return first;
  }
  if (!first) return;
  for (const file of importedCss(dir, sources, dists)) {
    const css = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!setting.test(body)) continue;
      if (/(?:^|[\s,>])(?:html|body|:root|\*)\s*(?:,|$)/i.test(selector)) return first;
      const keys = subjectClasses(selector).map((c) => '.' + c);
      for (const m of selector.matchAll(/\[data-slot\s*=\s*["']?([\w-]+)["']?\s*\]/g)) keys.push('[data-slot=' + m[1] + ']');
      const inherits = /--native-look\s*:\s*platform\b|\bnative-look-platform\b/.test(body);
      for (const key of keys) {
        const match = direct.get(key) ?? (inherits ? ancestors.get(key) : undefined);
        if (match) return match;
      }
    }
  }
}

/** The project's CSS files some source file imports (what those `@import` is theirs: Tailwind and Next inline it). */
function importedCss(dir: string, sources: Map<string, string>, dists: string[]): string[] {
  const files: string[] = [];
  const walk = (d: string, top: boolean) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.') || (top && SKIP_TOP.has(e.name))) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!dists.includes(p + path.sep) && !isVendoredPackage(p)) walk(p, false); }
      else if (e.name.endsWith('.css')) files.push(p);
    }
  };
  walk(dir, true);
  const tails = new Set<string>();
  for (const t of sources.values()) {
    for (const m of t.matchAll(/(?:from|import|require\()\s*['"]([^'"\n]+\.css)['"]/g)) tails.add(m[1].replace(/^(?:\.{1,2}\/|[@~]\/|src\/)+/, ''));
  }
  const imported = (f: string) => { const r = posix(path.relative(dir, f)); return [...tails].some((t) => r === t || r.endsWith('/' + t)); };
  // global sheets first, then CSS modules: the cascade (and the variables modules read) as the app loads them
  return files.filter(imported).sort((a, b) => Number(a.endsWith('.module.css')) - Number(b.endsWith('.module.css')) || a.localeCompare(b));
}

type AppRequire = ReturnType<typeof createRequire>;
const load = async (app: AppRequire, id: string): Promise<unknown> => {
  let mod: unknown;
  try { mod = app(id); } catch (e) {
    if ((e as { code?: string }).code !== 'ERR_REQUIRE_ESM') throw e;
    mod = await import(pathToFileURL(app.resolve(id)).href);
  }
  return (mod as { default?: unknown }).default ?? mod;
};

/** The app's PostCSS plugins (postcss.config.*, as Next reads it), or null without a config. */
async function postcssPlugins(dir: string, app: AppRequire): Promise<unknown[] | null> {
  const file = ['postcss.config.mjs', 'postcss.config.js', 'postcss.config.cjs', '.postcssrc.json', '.postcssrc'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
  let config: unknown = file ? (/\.[cm]?js$/.test(file) ? ((await import(pathToFileURL(file).href)) as { default?: unknown }).default : JSON.parse(fs.readFileSync(file, 'utf8'))) : null;
  if (!config) { try { config = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).postcss ?? null; } catch { config = null; } }
  if (typeof config === 'function') config = (config as (ctx: object) => unknown)({ env: 'development' });
  const plugins = (config as { plugins?: unknown } | null)?.plugins;
  if (!plugins) return null;
  const entries: [unknown, unknown][] = Array.isArray(plugins) ? plugins.map((p) => (Array.isArray(p) ? [p[0], p[1]] : [p, undefined]))
    : Object.entries(plugins as Record<string, unknown>).filter(([, options]) => options !== false);
  return Promise.all(entries.map(async ([plugin, options]) => {
    if (typeof plugin !== 'string') return plugin;
    const fn = await load(app, plugin) as (o?: unknown) => unknown;
    return typeof fn === 'function' ? fn(options === true ? undefined : options) : fn;
  }));
}

/** A CSS file as Next would hand it to the browser in dev: the app's loaders or PostCSS plugins, then Next's targets. */
async function processCss(dir: string, file: string, rules: Record<string, unknown> | null, plugins: () => Promise<unknown[] | null>, app: AppRequire): Promise<string> {
  const raw = fs.readFileSync(file, 'utf8');
  const relPath = posix(path.relative(dir, file));
  const matched = rules ? matchingRules(rules, relPath, '', () => raw, 'dev') : [];
  const loaders = matched.flatMap((r) => r.loaders ?? []);
  let css = raw;
  if (loaders.length) css = await runLoaders(loaders, file, '', dir, 'dev', () => {});
  else {
    const list = await plugins();
    if (list?.length) {
      const postcss = await load(app, (() => { try { app.resolve('postcss'); return 'postcss'; } catch { return 'next/dist/compiled/postcss'; } })()) as
        (p: unknown[]) => { process(css: string, o: object): Promise<{ css: string }> };
      css = (await postcss(list).process(raw, { from: file, to: file, map: false })).css;
    } else if (TAILWIND.test(raw)) throw new Error('it uses Tailwind, and neither next.config\'s turbopack.rules nor a PostCSS config says how it is compiled');
  }
  try {
    // CSS Modules as Next compiles them (`:global()`, `composes`), the class names kept as written
    const modules = /\.module\.css$/.test(file) ? { cssModules: { pattern: '[local]', dashedIdents: false } } : {};
    return transform({ filename: relPath, code: Buffer.from(css), targets: NEXT_TARGETS, errorRecovery: true, ...modules }).code.toString();
  } catch {
    return css;
  }
}

/** The preludes of the blocks around a position of a sheet (`line`, `column` from 1: a rule's start or a declaration), outermost first. */
export function enclosing(css: string, line: number, column: number): string[] {
  let offset = 0;
  for (let l = 1; l < line; l++) offset = css.indexOf('\n', offset) + 1;
  offset += column - 1;
  // a rule's start: the stack inside its block; a declaration: the stack at it
  const open = css.indexOf('{', offset);
  const stop = css.slice(offset).search(/[;}]/);
  const end = open >= 0 && (stop < 0 || open < offset + stop) ? open + 1 : offset;
  const stack: string[] = [];
  let start = 0;
  for (let i = 0; i < end; i++) {
    const c = css[i];
    if (c === '\\') i++; // an escape in a selector (Tailwind's `.\[\&_\[data-slot\=\'x\'\]\]`): its quote or brace is a name's
    else if (c === '/' && css[i + 1] === '*') { const close = css.indexOf('*/', i + 2); i = close < 0 ? end : close + 1; start = i + 1; }
    else if (c === '"' || c === "'") { for (i++; i < end && css[i] !== c; i++) if (css[i] === '\\') i++; }
    else if (c === '{') { stack.push(css.slice(start, i).trim().replace(/\s+/g, ' ')); start = i + 1; }
    else if (c === '}') { stack.pop(); start = i + 1; }
    else if (c === ';') start = i + 1;
  }
  return stack;
}

const BLOCKS = new Set(['media', 'container', 'at-rule', 'animation']);
/** The preludes of the rules inside the block that starts at a position (an at-rule's). */
function within(css: string, line: number, column: number): string[] {
  let offset = 0;
  for (let l = 1; l < line; l++) offset = css.indexOf('\n', offset) + 1;
  const open = css.indexOf('{', offset + column - 1);
  if (open < 0) return [];
  let depth = 1, i = open + 1;
  for (; i < css.length && depth > 0; i++) { if (css[i] === '\\') i++; else depth += css[i] === '{' ? 1 : css[i] === '}' ? -1 : 0; }
  return [...css.slice(open + 1, i - 1).matchAll(/(?:^|[{};])\s*([^{};@][^{};]*)\{/g)].map((m) => m[1].trim());
}

const unescapeCss = (s: string) => s.replace(/\\([0-9a-fA-F]{1,6})\s?|\\(.)/g, (_m, hex: string | undefined, ch: string) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : ch));
const CLASS = /\.((?:\\[0-9a-fA-F]{1,6}\s?|\\.|[\w-]|[^\x00-\x7f])+)/g;

/** The classes a rule styles: of each selector of the list its subject's (the last compound's; `.dark\:x:is(.dark *)` → `dark:x`). */
export function subjectClasses(prelude: string): string[] {
  const out = new Set<string>();
  let depth = 0, part = '';
  const parts: string[] = [];
  for (const c of prelude) {
    if (c === '(' || c === '[') depth++;
    if (c === ')' || c === ']') depth--;
    if (c === ',' && depth === 0) { parts.push(part); part = ''; } else part += c;
  }
  parts.push(part);
  for (const sel of parts) {
    // arguments first left out (`:is(.dark *)`, `:where(.group):hover`); a selector that is only one (`:is(.dark .x)`) is read whole
    let bare = sel, prev: string;
    do { prev = bare; bare = bare.replace(/\((?:[^()\\]|\\.)*\)/g, ''); } while (bare !== prev);
    const from = [...bare.matchAll(CLASS)].length ? bare : sel;
    const compound = from.trim().split(/(?<!\\)[\s>+~]+/).pop() ?? '';
    const classes = [...compound.matchAll(CLASS)].map((m) => unescapeCss(m[1]));
    const last = classes.length ? classes : [...from.matchAll(CLASS)].map((m) => unescapeCss(m[1])).slice(-1);
    for (const c of last) out.add(c);
  }
  return [...out];
}

const BOUNDARY = new Set([' ', '\t', '\n', '\r', '"', "'", '`', undefined]);
/** Where a class is written in a string of the app's source: as a whole token between spaces or quotes. */
function classUses(sources: Map<string, string>, cls: string, skip: Set<string>): { file: string; line: number }[] {
  const out: { file: string; line: number }[] = [];
  for (const [file, text] of sources) {
    if (skip.has(file)) continue;
    for (let i = text.indexOf(cls); i >= 0; i = text.indexOf(cls, i + cls.length)) {
      if (BOUNDARY.has(text[i - 1]) && BOUNDARY.has(text[i + cls.length])) out.push({ file, line: lineAt(text, i) });
    }
  }
  return out;
}

/** Where an app's own CSS file writes a rule (and, in it, a property): the line, or 0. `selector`: escaped as CSS writes it. */
function cssLine(text: string, selector: string, prop: string | undefined): number {
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
  const want = norm(selector);
  const re = new RegExp(`(?<![\\w-])${escapeRe(want).replace(/ /g, '\\s+')}(?![\\w-])[^{};]*\\{`, 'g');
  for (const m of text.matchAll(re)) {
    const at = m.index + m[0].length;
    if (!prop) return lineAt(text, m.index);
    const close = text.indexOf('}', at);
    const p = new RegExp(`(?<![\\w-])${escapeRe(prop)}\\s*:`).exec(text.slice(at, close < 0 ? undefined : close));
    if (p) return lineAt(text, at + p.index);
  }
  return 0;
}

async function cssCheck(dir: string, sources: Map<string, string>, web: Set<string>, notes: string[], dists: string[]): Promise<{ findings: CheckFinding[]; files: number }> {
  const files = importedCss(dir, sources, dists);
  if (!files.length) return { findings: [], files: 0 };
  const app = createRequire(path.join(dir, 'package.json'));
  const rules = await nextConfig(dir, 'dev').then((c) => (c as { turbopack?: { rules?: Record<string, unknown> } }).turbopack?.rules ?? null, () => null);
  let plugins: Promise<unknown[] | null> | undefined;
  const inputs: (CssInput & { file: string })[] = [];
  for (const file of files) {
    try {
      const css = await processCss(dir, file, rules, () => (plugins ??= postcssPlugins(dir, app)), app);
      // an `@import` of another of the app's files that the pipeline left in place (plain CSS: Next inlines it) is a sheet too
      for (const m of css.matchAll(/@import\s+(?:url\(\s*)?['"](\.{1,2}\/[^'"\n]+\.css)['"]/g)) {
        const dep = path.resolve(path.dirname(file), m[1]);
        if (!files.includes(dep) && fs.existsSync(dep)) files.push(dep);
      }
      inputs.push({ href: posix(path.relative(dir, file)), file, css });
    } catch (e) {
      notes.push(`${posix(path.relative(dir, file))} not checked: ${(e as Error).message.split('\n')[0].slice(0, 300)}`);
    }
  }
  // a remote @import (`@import url(https://fonts.googleapis.com/css2?…)`) is fetched at build time and its fonts embedded
  // (remote-css.ts, the build's cache): one that cannot be fetched from here leaves its fonts out of the app
  const remote: CheckFinding[] = [];
  for (const w of (await resolveRemoteImports(inputs, remoteCacheDir(dir))).warnings) {
    const [, url, why] = /^@import url\((\S+?)\): not fetched \(([^)]*)\)/.exec(w) ?? [];
    if (!url) continue;
    const file = inputs.find((i) => fs.readFileSync(i.file, 'utf8').includes(url))?.file ?? inputs[0].file;
    const text = fs.readFileSync(file, 'utf8');
    remote.push({ file: posix(path.relative(dir, file)), line: text.includes(url) ? lineAt(text, text.indexOf(url)) : 1, area: 'css', what: `@import url(${url})`,
      status: 'unsupported', consequence: `not fetched (${why}): its fonts and rules are left out of the native app (text in its families draws in the next family of the font-family list)`,
      fix: 'next-native fetches a remote stylesheet when it builds (Chrome\'s user agent) and embeds its fonts: check the URL and the network, or self-host the font (next/font, or @font-face with files in public/)',
      source: 'remote stylesheet' });
  }
  let warnings: string[];
  try {
    ({ warnings } = convertStyles(inputs));
  } catch (e) {
    notes.push(`CSS not checked: the style converter threw (${(e as Error).message.split('\n')[0]}); the app would get no styles: please report it`);
    return { findings: [], files: files.length };
  }
  // what the converter drops quietly (a web-only property) but an author asked for: text made selectable (`select-text`,
  // `select-all`), which native page text is not (SPEC §14 "page text selection")
  for (const i of inputs) {
    for (const m of i.css.matchAll(/(?<![\w-])user-select\s*:\s*(text|all)\b/g)) {
      const line = lineAt(i.css, m.index);
      warnings.push(`[selection] user-select: ${m[1]} @${i.href}:${line}:${m.index - i.css.lastIndexOf('\n', m.index - 1)}`);
    }
  }
  // `zoom` is taken (lengths below scaled as Chrome), but not every length below it is (compat.ts cssWarning 'zoom';
  // edge-logged-in-skeptic): a zoom that scales
  for (const i of inputs) {
    for (const m of i.css.matchAll(/(?<![\w-])zoom\s*:\s*([\d.]+%?)/g)) {
      const z = m[1].endsWith('%') ? parseFloat(m[1]) / 100 : parseFloat(m[1]);
      if (!(z > 0) || z === 1) continue;
      warnings.push(`[zoom] zoom: ${m[1]} @${i.href}:${lineAt(i.css, m.index)}:${m.index - i.css.lastIndexOf('\n', m.index - 1)}`);
    }
  }
  const originals = new Map(files.map((f) => [f, fs.readFileSync(f, 'utf8')]));
  const byHref = new Map(inputs.map((i) => [i.href, i]));
  const found = new Map<string, CheckFinding>();
  let untraced = 0;
  for (const w of warnings) {
    const c = cssWarning(w);
    if (!c) continue;
    const href = /@(\S+?):\d+:\d+$/.exec(w)?.[1];
    const sheet = href ? byHref.get(href) : undefined;
    if (!sheet || !c.line) { untraced++; continue; }
    const stack = enclosing(sheet.css, c.line, c.column ?? 1);
    const rule = stack.findLast((p) => !p.startsWith('@')) ?? '';
    const outer = stack.find((p) => !p.startsWith('@')) ?? '';
    const block = BLOCKS.has(c.code); // the warning is about an at-rule: the rules it holds are what is lost
    const classes = [...new Set([...subjectClasses(outer), ...subjectClasses(rule), ...(block && !rule ? within(sheet.css, c.line, c.column ?? 1).flatMap(subjectClasses) : [])])];
    // the app's own CSS first (the rule as written, an at-rule's prelude), then the class where the app's markup uses it
    let places: { file: string; line: number }[] = [];
    for (const [file, text] of [[sheet.file, originals.get(sheet.file)!] as const, ...[...originals].filter(([f]) => f !== sheet.file)]) {
      const line = (rule && cssLine(text, rule, c.prop)) || (block && stack.length && stack.at(-1)!.startsWith('@') && cssLine(text, stack.at(-1)!, undefined))
        || classes.map((cls) => cssLine(text, '.' + cls.replace(/[^\w-]/g, '\\$&'), c.prop)).find(Boolean) || 0;
      if (line) { places = [{ file, line }]; break; }
    }
    const written = places.length > 0;
    if (!written) places = classes.flatMap((cls) => classUses(sources, cls, web));
    if (!places.length) { untraced++; continue; }
    const cls = written ? '' : classes.find((k) => classUses(sources, k, web).length) ?? '';
    const where = (rule || stack.at(-1) || '').slice(0, 60);
    const said = readableColors(c.what);
    const what = cls ? `class ${cls} → ${said}` : where && !where.startsWith('@') ? `${said} in ${where}` : said;
    const key = `${what}\n${c.consequence}`;
    const known = found.get(key);
    const at = places.map((p) => ({ file: posix(path.relative(dir, p.file)), line: p.line }));
    if (known) { known.more = [...known.more ?? [], ...at].filter((p, i, a) => !(p.file === known.file && p.line === known.line) && a.findIndex((q) => q.file === p.file && q.line === p.line) === i); continue; }
    const compat = c.code === 'property' ? compatRow(c.prop) : undefined;
    found.set(key, { ...at[0], area: 'css', what, status: c.status, consequence: c.consequence, fix: c.code === 'selection' ? FIX.selection : FIX.css, source: `style converter [${c.code}]`,
      ...(compat ? { compat } : {}),
      ...(at.length > 1 ? { more: at.slice(1).filter((p, i, a) => a.findIndex((q) => q.file === p.file && q.line === p.line) === i) } : {}) });
  }
  if (untraced) notes.push(`${untraced} style converter warning${untraced > 1 ? 's' : ''} not placed in the app's source (a package's sheet, a class only web islands use): not listed`);
  return { findings: [...remote, ...found.values()], files: files.length };
}

// --- HTML elements --------------------------------------------------------------------------------------------------

type Node = { type: string; start: number; [key: string]: unknown };
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && typeof (v as Node).type === 'string';
// a React event native never fires, as a JSX attribute (runtime/event-names.js; dev warns at the element too)
const NEVER_FIRED_ATTR = new RegExp(`\\b(?:${[...NEVER_FIRED.keys()].join('|')})\\s*=`);
const HINT = new RegExp(`<(?:${ELEMENTS.flatMap((e) => e.tags).join('|')}|[a-z][a-z0-9]*-[a-z0-9-]*)[\\s/>]|${ELEMENTS.flatMap((e) => (e.attr ? [e.attr] : [])).join('|')}`
  + `|\\bstyle=\\{\\{|from\\s*['"](?:framer-motion|motion|next/script)\\b|<script[\\s/>]`);
/** `a.b.c` of a JSX tag name. */
const jsxName = (n: unknown): string | null => (!isNode(n) ? null : n.type === 'JSXIdentifier' ? n.name as string
  : n.type === 'JSXMemberExpression' ? [jsxName(n.object), jsxName(n.property)].every(Boolean) ? `${jsxName(n.object)}.${jsxName(n.property)}` : null : null);
/** A JSX attribute's literal value (`"x"`, `{"x"}`, `{false}`; true without one), undefined for an expression. */
const attrValue = (a: Node): unknown => {
  const v = a.value;
  if (v == null) return true;
  const e = isNode(v) && v.type === 'JSXExpressionContainer' ? v.expression : v;
  return isNode(e) && e.type === 'Literal' ? e.value : undefined;
};
const keyName = (n: Node): string | null => (n.computed || !isNode(n.key) ? null : n.key.type === 'Identifier' ? n.key.name as string : typeof n.key.value === 'string' ? n.key.value : null);
/** A React style key as CSS writes it: `columnCount` → column-count, `WebkitBoxReflect` → -webkit-box-reflect. */
const cssName = (key: string) => (key.startsWith('--') ? key
  : (/^(Webkit|Moz|O|ms)[A-Z]/.test(key) ? '-' : '') + (key[0].toLowerCase() + key.slice(1)).replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()));

/** Inline style properties the converter drops: each asked about as `prop: <its literal string, else inherit>`. */
/** The converter's warnings carry colours as Lightning CSS resolved them (Tailwind 4's palette: `lab(7.78201 -0.0000149012
 *  0 / 1)`): a finding names them in sRGB hex, as an author writes them (#RRGGBB, #RRGGBBAA when not opaque). */
export function readableColors(text: string): string {
  return text.replace(/\b(?:ok)?(?:lab|lch)\([^()]*\)/g, (color) => {
    try {
      const css = transform({ filename: 'c.css', code: Buffer.from(`a{color:${color}}`), minify: true, targets: { safari: 9 << 16 } }).code.toString();
      const rgba = /color:rgba\((\d+),(\d+),(\d+),(\.?[\d.]+)\)[;}]/.exec(css);
      const hex = (n: number) => n.toString(16).padStart(2, '0');
      if (rgba) return `#${[rgba[1], rgba[2], rgba[3]].map((n) => hex(Number(n))).join('')}${hex(Math.round(Number(rgba[4]) * 255))}`;
      return /color:(#[0-9a-f]{3,8})[;}]/i.exec(css)?.[1] ?? color;
    } catch {
      return color;
    }
  });
}

function inlineStyleFindingsOf(decls: { key: string; value: unknown; node: Node }[], at: (n: Node) => number): { line: number; what: string; status: CompatStatus; consequence: string; code: string; prop?: string }[] {
  const asked = decls.map((d) => ({ ...d, prop: cssName(d.key), css: typeof d.value === 'string' && !/[;{}]/.test(d.value) ? d.value : 'inherit' })).filter((d) => !d.prop.startsWith('--'));
  if (!asked.length) return [];
  const sheet = asked.map((d, i) => `.s${i}{${d.prop}:${d.css}}`).join('\n');
  // a zoom other than 1: taken, but not every length below it is scaled (cssWarning 'zoom', as in a sheet)
  type Found = { line: number; what: string; status: CompatStatus; consequence: string; code: string; prop?: string };
  const zooms: Found[] = asked.filter((d) => d.prop === 'zoom' && /^[\d.]+%?$/.test(String(d.value)) && ![1, '1', '100%'].includes(d.value as never) && parseFloat(String(d.value)) > 0).map((d) => {
    const c = cssWarning(`[zoom] zoom: ${d.value}`)!;
    return { line: at(d.node), what: `inline style zoom: ${d.value}`, status: c.status, consequence: c.consequence, code: c.code, prop: 'zoom' };
  });
  return zooms.concat(convertStyles([{ href: 'inline.css', css: sheet }]).warnings.flatMap((w) => {
    const c = cssWarning(w);
    const d = c?.line ? asked[c.line - 1] : undefined;
    if (!c || !d || (c.code !== 'property' && c.code !== 'display')) return [];
    const value = typeof d.value === 'number' || typeof d.value === 'string' ? `: ${d.value}` : '';
    return [{ line: at(d.node), what: `inline style ${d.key}${value} (${d.prop})`, status: c.status, consequence: c.consequence, code: c.code, prop: c.prop }];
  }));
}

// next/script's code runs natively in the islands' JS context, `document` its document-lite (runtime/shims/next-script.js):
// inline code that builds DOM (elements, iframes, insertions) throws there; a src's code shows only when it runs (a note)
const SCRIPT_DOM = /\bdocument\s*\.\s*(?:createElement(?:NS)?\s*\(\s*(?!["'`]a["'`])|getElementsBy\w+|write(?:ln)?\s*\(|body\s*\.\s*(?:insertBefore|prepend|innerHTML))|\.(?:appendChild|insertBefore|insertAdjacent\w+)\s*\(|\bwindow\s*\.\s*document\b/;
const SCRIPT_FIX = 'load the library from a client component\'s import, or render the component that needs it as a web island ("use web")';
// A server component's own inline <script> (the docs' theme script) runs natively once per document, before the first
// island (runtime/islands.js inlineScripts): <html> / <body> classes and attributes, cookies, localStorage and
// matchMedia work; a src never loads, a module never runs, and a page element it writes (`getElementById(id)
// .textContent = …`: the docs' date script) keeps the server's text (document-lite has no text of server elements).
const PAGE_WRITE = /\.(?:textContent|innerHTML|innerText|outerHTML)\s*=(?!=)|\.(?:insertAdjacentHTML|replaceWith|replaceChildren)\s*\(/;
const INLINE_FIX = 'render the value from a client component (its client render shows the device\'s value natively: the docs\' LocalDate), or keep the script to <html> / <body> attributes and classes';
const SRC_FIX = 'next/script (it runs natively in the client components\' JS context), or import the library from a client component';

/** The text of a string, template (its quasis) or JSX text node, '' for anything else. */
const literalText = (v: unknown): string => (!isNode(v) ? '' : v.type === 'Literal' ? String(v.value ?? '') : v.type === 'TemplateLiteral'
  ? (v.quasis as Node[]).map((q) => String((q.value as { cooked?: string }).cooked ?? '')).join('') : v.type === 'JSXExpressionContainer' ? literalText(v.expression) : v.type === 'JSXText' ? String(v.value) : '');

function elementCheck(dir: string, sources: Map<string, string>, skip: Set<string>, notes: string[] = []): CheckFinding[] {
  const findings: CheckFinding[] = [];
  const scriptSrcs: string[] = [];
  for (const [file, code] of sources) {
    if (skip.has(file) || !/\.[jt]sx?$/.test(file) || (!HINT.test(code) && !NEVER_FIRED_ATTR.test(code))) continue;
    const parsed = parseSync(file.replace(/\.js$/, '.jsx'), code); // (JSX in .js, as Next compiles it)
    if (parsed.errors.length) continue;
    const rel = posix(path.relative(dir, file));
    // one finding per file and what, the same use again in its `more` (a style key or a motion prop on many elements)
    const add = (f: Omit<CheckFinding, 'file'>) => {
      const known = f.area !== 'html' ? findings.find((k) => k.file === rel && k.what === f.what) : undefined;
      if (known) (known.more ??= []).push({ file: rel, line: f.line }); else findings.push({ file: rel, ...f });
    };
    const element = (rule: (typeof ELEMENTS)[number], what: string, n: Node) => add({ line: lineAt(code, n.start), area: 'html', what,
      status: rule.status, consequence: rule.consequence, fix: rule.fix, source: `SPEC §14 (${rule.row.replace(/`/g, '')}: ${rule.specStatus.replace(/`/g, '')})` });
    const motionGap = (what: string, n: Node) => add({ line: lineAt(code, n.start), area: 'library', what: `motion: ${what}`, status: MOTION_RULE.status,
      consequence: MOTION_RULE.consequence, fix: MOTION_RULE.fix, source: `runtime/shims/motion.js, SPEC §14 (${MOTION_RULE.row.replace(/`/g, '')})` });
    const scripts = new Set<string>(); // local names of next/script's default export
    const scriptUse = (n: Node, what: string, status: CompatStatus, consequence: string) => add({ line: lineAt(code, n.start), area: 'library',
      what: `next/script: ${what}`, status, consequence, fix: SCRIPT_FIX, source: 'runtime/shims/next-script.js, docs/LIMITS.md (next/script)' });
    const client = /^\s*(?:\/\/[^\n]*\n\s*)*['"]use client['"]/.test(code); // the server-markup check below covers Server Components
    const consts = new Map<string, Node>(); // same-file `const X = "…"` / `…`: the __html an inline script names
    const htmlUse = (n: Node, what: string, status: CompatStatus, consequence: string, fix: string) => add({ line: lineAt(code, n.start), area: 'html',
      what, status, consequence, fix, source: 'runtime/islands.js inlineScripts, docs/LIMITS.md (inline <script>)' });
    const motion = new Set<string>(); // local names of `motion` / `m`, and namespaces (`M.motion.div`)
    let motionFile = false;
    const styles: { key: string; value: unknown; node: Node }[] = [];
    const visit = (n: Node) => {
      if (n.type === 'ImportDeclaration' && MOTION_PACKAGES.test(String((n.source as Node).value))) {
        motionFile = true;
        for (const sp of n.specifiers as Node[]) {
          const local = isNode(sp.local) ? sp.local.name as string : '';
          const imported = isNode(sp.imported) ? String(sp.imported.name ?? sp.imported.value) : null;
          if (sp.type === 'ImportNamespaceSpecifier' || imported === 'motion' || imported === 'm') motion.add(sp.type === 'ImportNamespaceSpecifier' ? `${local}.motion` : local);
          if (imported && MOTION_GAPS.imports.includes(imported)) motionGap(`${imported}()`, sp);
        }
      }
      if (n.type === 'ImportDeclaration' && /^next\/script(?:\.js)?$/.test(String((n.source as Node).value))) {
        for (const sp of n.specifiers as Node[]) if (sp.type === 'ImportDefaultSpecifier' && isNode(sp.local)) scripts.add(sp.local.name as string);
      }
      if (n.type === 'JSXElement' && scripts.has(jsxName((n.openingElement as Node).name) ?? '')) {
        const attrs = ((n.openingElement as Node).attributes as Node[]).filter((a) => a.type === 'JSXAttribute' && isNode(a.name));
        const prop = (k: string) => attrs.find((a) => (a.name as Node).name === k);
        const literal = literalText;
        const strategy = prop('strategy') ? String(attrValue(prop('strategy')!) ?? '') : 'afterInteractive';
        const html = prop('dangerouslySetInnerHTML');
        const inner = isNode(html?.value) && isNode(html.value.expression) && html.value.expression.type === 'ObjectExpression'
          ? (html.value.expression.properties as Node[]).find((p) => keyName(p) === '__html') : undefined;
        const text = inner ? literal(inner.value) : (n.children as Node[]).map(literal).join('');
        const type = prop('type') ? String(attrValue(prop('type')!) ?? '') : '';
        if (strategy === 'worker') scriptUse(n, 'strategy="worker"', 'unsupported', 'never runs natively (Partytown runs it in a web worker on the web)');
        else if (type === 'module') scriptUse(n, 'type="module"', 'unsupported', 'module scripts do not run natively (a warning; a src calls onError)');
        else if (text && SCRIPT_DOM.test(text)) scriptUse(n, 'inline code that builds DOM', 'partial', `runs natively without a DOM (document is the client components' document-lite): it throws at ${SCRIPT_DOM.exec(text)![0].trim()} (logged)${strategy === 'beforeInteractive' ? '' : '; a src would still call onLoad'}`);
        else if (prop('src')) scriptSrcs.push(`${rel}:${lineAt(code, n.start)} ${String(attrValue(prop('src')!) ?? '{…}')}`);
      }
      if (n.type === 'VariableDeclarator' && isNode(n.id) && n.id.type === 'Identifier' && isNode(n.init)) consts.set(n.id.name as string, n.init);
      if (n.type === 'JSXElement' && !client && jsxName((n.openingElement as Node).name) === 'script') {
        const attrs = ((n.openingElement as Node).attributes as Node[]).filter((a) => a.type === 'JSXAttribute' && isNode(a.name));
        const prop = (k: string) => attrs.find((a) => (a.name as Node).name === k);
        const html = prop('dangerouslySetInnerHTML');
        const inner = isNode(html?.value) && isNode(html.value.expression) && html.value.expression.type === 'ObjectExpression'
          ? (html.value.expression.properties as Node[]).find((p) => keyName(p) === '__html') : undefined;
        const value = isNode(inner?.value) && inner.value.type === 'Identifier' ? consts.get(inner.value.name as string) : inner?.value;
        const text = value ? literalText(value) : (n.children as Node[]).map(literalText).join('');
        const type = prop('type') ? String(attrValue(prop('type')!) ?? '').trim().toLowerCase() : '';
        const at = text && (SCRIPT_DOM.exec(text) ?? PAGE_WRITE.exec(text));
        if (prop('src')) htmlUse(n, '<script src>', 'unsupported', 'never loads natively (a warning in the log): the code it brings does not run', SRC_FIX);
        else if (type === 'module') htmlUse(n, '<script type="module">', 'unsupported', 'module scripts do not run natively (a warning)', SRC_FIX);
        else if (at && (type === '' || /javascript|ecmascript/.test(type))) htmlUse(n, 'inline <script> that writes page elements', 'partial',
          `runs once at launch before the first client component, without a DOM (document is the client components' document-lite): ${SCRIPT_DOM.test(text) ? 'it throws at' : 'the server\'s element keeps its content at'} ${at[0].trim()}`, INLINE_FIX);
      }
      if (motionFile && n.type === 'Property' && MOTION_GAPS.variantKeys.includes(keyName(n) ?? '')) motionGap(`${keyName(n)} (variants)`, n);
      if (n.type === 'JSXOpeningElement') {
        const tag = jsxName(n.name) ?? '';
        const attrs = (n.attributes as Node[]).filter((a) => a.type === 'JSXAttribute' && isNode(a.name) && a.name.type === 'JSXIdentifier');
        const name = (a: Node) => (a.name as Node).name as string;
        const type = attrs.find((a) => name(a) === 'type');
        const rule = ELEMENTS.find((e) => (e.tags.includes(tag) && (!e.type || (type && attrValue(type) === e.type)))
          || (e.custom && /^[a-z][a-z0-9]*-/.test(tag) && !NOT_CUSTOM.has(tag)));
        if (rule) element(rule, rule.type ? `<${tag} type="${rule.type}">` : `<${tag}>`, n);
        const isMotion = tag.includes('.') && (motion.has(tag.split('.')[0]) || motion.has(tag.split('.').slice(0, 2).join('.')));
        for (const a of attrs) {
          const attr = ELEMENTS.find((e) => e.attr && e.attr.toLowerCase() === name(a).toLowerCase());
          const value = attrValue(a);
          if (attr && value !== false && value !== 'false') element(attr, `${attr.attr} on <${tag}>`, a);
          if (isMotion && MOTION_GAPS.props.includes(name(a)) && value !== false) motionGap(name(a), a);
          // a React event native never fires, on a built-in element (a component's prop is its own; Motion's onDragStart
          // is Motion's drag, which plays): its handler never runs natively (dev warns at the element too)
          if (/^[a-z][a-z0-9]*$/.test(tag) && NEVER_FIRED.has(name(a))) {
            add({ line: lineAt(code, a.start), area: 'dom', what: `\`${name(a)}\` (a React event native never fires)`, status: 'unsupported',
              consequence: `its handler never runs natively: ${NEVER_FIRED.get(name(a))}`,
              fix: 'listen to an event native fires, or render the component as a web island ("use web"), which keeps the web\'s events',
              source: 'runtime/event-names.js NEVER_FIRED (the React events neither twin dispatches: host-config.test.ts)',
              compat: 'COMPAT › DOM and browser APIs in client components › React event props native never fires ❌' });
          }
          // inline styles of host elements and motion elements (a component's `style` prop is its own business; a
          // motion element's transform keys are Motion's, played by the shim)
          const obj = isNode(a.value) && a.value.type === 'JSXExpressionContainer' ? a.value.expression : null;
          if (name(a) === 'style' && /^[a-z]/.test(tag) && !tag.includes('-') && (!tag.includes('.') || isMotion) && isNode(obj) && obj.type === 'ObjectExpression') {
            for (const p of obj.properties as Node[]) {
              const key = p.type === 'Property' ? keyName(p) : null;
              if (key && !(isMotion && MOTION_STYLE_KEYS.includes(key))) styles.push({ key, value: isNode(p.value) && p.value.type === 'Literal' ? p.value.value : undefined, node: p });
            }
          }
        }
      }
      for (const k in n) {
        const v = n[k];
        if (Array.isArray(v)) { for (const c of v) if (isNode(c)) visit(c); } else if (isNode(v)) visit(v);
      }
    };
    visit(parsed.program as unknown as Node);
    for (const f of inlineStyleFindingsOf(styles, (n) => lineAt(code, n.start))) {
      add({ line: f.line, area: 'css', what: f.what, status: f.status, consequence: f.consequence, fix: FIX.css,
        source: `style converter [${f.code}] (an inline style is typed as the same declaration: SPEC §4.3)`,
        ...(f.code === 'property' && compatRow(f.prop) ? { compat: compatRow(f.prop) } : {}) });
    }
  }
  if (scriptSrcs.length) notes.push(`next/script src scripts (${scriptSrcs.length}: ${scriptSrcs.slice(0, 3).join(', ')}${scriptSrcs.length > 3 ? ', …' : ''}) run natively in the client components' JS context, document being its document-lite: what more of a DOM a script needs shows when it runs (it throws, a warning in the log; onLoad still fires)`);
  return findings;
}

// --- Next APIs that are silent natively ------------------------------------------------------------------------------
// Found by reading Next 16.4's docs (LIMITS "Found by reading"): they render and do
// not throw, but what they are for does not happen natively, with nothing in the log (nda-host-leftovers).
const NEXT_API_HINT = /@next\/third-parties|next\/web-vitals/;
const THIRD_PARTY: Record<string, { status: CompatStatus; consequence: string; fix: string }> = {
  YouTubeEmbed: { status: 'unsupported', consequence: 'renders empty natively: it is a `lite-youtube` custom element', fix: 'render the embed in a "use web" component (a web island plays it as in Chrome)' },
  GoogleMapsEmbed: { status: 'unsupported', consequence: 'renders empty natively: it is an <iframe>', fix: 'render the embed in a "use web" component (a web island shows it as in Chrome)' },
  GoogleTagManager: { status: 'unsupported', consequence: 'sends no hits natively: gtm.js runs in the client components\' document-lite, needs window.document and throws (logged)', fix: 'send events from your server or a native analytics SDK; on the web it stays as it is' },
  GoogleAnalytics: { status: 'unsupported', consequence: 'sends no hits natively: gtag.js runs in the client components\' document-lite, needs window.document and throws (logged)', fix: 'send events from your server or a native analytics SDK; on the web it stays as it is' },
  sendGTMEvent: { status: 'unsupported', consequence: 'pushes to a dataLayer nothing reads natively (GTM sends no hits)', fix: 'send events from your server or a native analytics SDK' },
  sendGAEvent: { status: 'unsupported', consequence: 'calls a gtag that sends no hits natively', fix: 'send events from your server or a native analytics SDK' },
};

/**
 * `new Worker(new URL('./w.ts', import.meta.url))` (or SharedWorker): the client file is a web island (dom.ts), whose
 * build copies the script as it is (web-islands.ts ASSETS_DIR, Rolldown's resolveNewUrlToAsset), where Turbopack bundles
 * a Worker's script: TypeScript, or a script that imports other files, does not load in the island (the Worker's `error`
 * event). A package's script (a bare specifier: its prebuilt worker) and a plain .js / .mjs file without imports work.
 */
function workerScriptCheck(dir: string, sources: Map<string, string>): CheckFinding[] {
  const findings: CheckFinding[] = [];
  for (const [file, code] of sources) {
    for (const m of code.matchAll(/new\s+(?:Shared)?Worker\s*\(\s*new\s+URL\s*\(\s*(['"`])(\.{1,2}\/[^'"`$\n]+)\1\s*,\s*import\.meta\.url\s*\)/g)) {
      const spec = m[2];
      const target = path.resolve(path.dirname(file), spec);
      const typescript = /\.[mc]?tsx?$|\.jsx$/.test(spec);
      const script = typescript || !fs.existsSync(target) ? '' : withoutComments(target, fs.readFileSync(target, 'utf8'));
      const imports = /(?:^|[;\n}])\s*(?:import\s*[\w{*'"(]|export\s[^;\n]*\bfrom\s)|\bimport\s*\(|\bimportScripts\s*\(/.test(script);
      if (!typescript && !imports) continue;
      findings.push({ file: posix(path.relative(dir, file)), line: lineAt(code, m.index), area: 'dom',
        what: `Worker script ${spec} (${typescript ? 'TypeScript' : 'imports other files'})`, status: 'unsupported',
        consequence: 'in the web island this file renders in, the script is copied as it is, not bundled as Turbopack bundles it: it does not load (the Worker fires `error`)',
        fix: 'make the worker one plain .js / .mjs file without imports (bundle it beforehand; a package\'s prebuilt worker works), or do the work on the main thread / the server',
        source: 'docs/LIMITS.md (web islands), web-islands.ts ASSETS_DIR' });
    }
  }
  return findings;
}

// --- React state per scroll event ------------------------------------------------------------------------------------
// Natively React renders on the main thread, the one that scrolls (a web browser scrolls on its compositor thread and
// React Native rendered on a JS thread): `onScroll={(e) => setY(e.currentTarget.scrollTop)}` re-renders the component
// and its subtree at every frame of a drag or fling, during it. RecoTravels' Profile (32 cards) dropped 4.9 % of the
// frames of a fling that way; state set only when the header flips:. A setter given a
// comparison (`scrollTop > 120`: state that changes only when it flips), a page index (`Math.round(scrollLeft / width)`,
// clamped with Math.min / max too), a toggling updater (`setD((p) => !p)`) or a set debounced in a setTimeout the handler
// clears is no finding. Found: `useState` setters and `useReducer` dispatch called in `onScroll={…}`, an
// `addEventListener('scroll', …)` or `x.onscroll = …` handler (inline or a local function / useCallback), with the
// position read directly, from a local (`const t = …scrollTop`, `const { scrollTop } = …`), through a ternary branch or
// an updater's result, inside a requestAnimationFrame too. Limits (juno-perf-fixes-skeptic scroll-probe.mts, kept as
// quiet cases in check.test.ts): a setter one call away (`onScroll={(e) => handle(e)}`), a setter passed as a prop and
// called in the child's handler, a handler wrapped in a throttle / raf helper (`useCallback(raf(fn))`), and positions
// read with getBoundingClientRect() in a scroll handler are not found.
const SCROLL_HINT = /\bonScroll\b|addEventListener\(\s*['"]scroll['"]|\.onscroll\s*=/;
const SCROLL_POS = new Set(['scrollTop', 'scrollLeft', 'scrollY', 'scrollX', 'pageYOffset', 'pageXOffset', 'contentOffset']);
const FLIPS = new Set(['<', '>', '<=', '>=', '==', '!=', '===', '!==', '&&', '||', '??', '!', 'instanceof', 'in']);

function scrollStateCheck(dir: string, sources: Map<string, string>, skip: Set<string>): CheckFinding[] {
  const findings: CheckFinding[] = [];
  for (const [file, code] of sources) {
    if (skip.has(file) || !/\.[jt]sx?$/.test(file) || !SCROLL_HINT.test(code) || !/\bset[A-Z]|\buseReducer\b/.test(code)) continue;
    const parsed = parseSync(file.replace(/\.js$/, '.jsx'), code);
    if (parsed.errors.length) continue;
    const setters = new Set<string>(); // `const [y, setY] = useState(…)`
    const fns = new Map<string, Node>(); // local functions by name (`useCallback(fn)` too)
    const handlers: Node[] = [];
    const walk = (n: Node, f: (n: Node) => void) => {
      f(n);
      for (const k in n) {
        const v = n[k];
        if (Array.isArray(v)) { for (const c of v) if (isNode(c)) walk(c, f); } else if (isNode(v)) walk(v, f);
      }
    };
    const isFn = (n: unknown): boolean => isNode(n) && (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression');
    const callee = (n: Node) => (isNode(n.callee) ? (n.callee.type === 'Identifier' ? n.callee.name as string
      : n.callee.type === 'MemberExpression' && isNode(n.callee.property) ? n.callee.property.name as string : '') : '');
    walk(parsed.program as unknown as Node, (n) => {
      if (n.type === 'VariableDeclarator' && isNode(n.id) && isNode(n.init)) {
        if (n.id.type === 'ArrayPattern' && n.init.type === 'CallExpression' && /^use(?:State|Reducer)$/.test(callee(n.init))) {
          const set = (n.id.elements as (Node | null)[])[1];
          if (set?.type === 'Identifier') setters.add(set.name as string);
        }
        if (n.id.type === 'Identifier') {
          const init = n.init.type === 'CallExpression' && callee(n.init) === 'useCallback' ? (n.init.arguments as Node[])[0] : n.init;
          if (isFn(init)) fns.set(n.id.name as string, init as Node);
        }
      }
      if (n.type === 'FunctionDeclaration' && isNode(n.id)) fns.set(n.id.name as string, n);
      const handler = n.type === 'JSXAttribute' && isNode(n.name) && n.name.name === 'onScroll' && isNode(n.value) && n.value.type === 'JSXExpressionContainer' ? n.value.expression
        : n.type === 'CallExpression' && callee(n) === 'addEventListener' && isNode((n.arguments as Node[])[0]) && (n.arguments as Node[])[0].value === 'scroll' ? (n.arguments as Node[])[1]
        : n.type === 'AssignmentExpression' && isNode(n.left) && n.left.type === 'MemberExpression' && isNode(n.left.property) && n.left.property.name === 'onscroll' ? n.right : null;
      if (isNode(handler)) handlers.push(handler);
    });
    if (!setters.size) continue;
    const rel = posix(path.relative(dir, file));
    const reported = new Set<number>();
    const scrollValued = (e: unknown, locals: Map<string, Node>, depth = 0): boolean => {
      if (!isNode(e) || depth > 6) return false;
      if ((e.type === 'BinaryExpression' || e.type === 'LogicalExpression' || e.type === 'UnaryExpression') && FLIPS.has(e.operator as string)) return false;
      // `t > 0 ? t : 0` carries the position, `top > 10 ? 1 : 0` flips; an updater counts by what it returns
      if (e.type === 'ConditionalExpression') return scrollValued(e.consequent, locals, depth + 1) || scrollValued(e.alternate, locals, depth + 1);
      if (isFn(e)) return isNode(e.body) && e.body.type !== 'BlockStatement' && scrollValued(e.body, locals, depth + 1);
      // a clamp of a page index is a page index: `Math.min(4, Math.max(0, Math.round(x / w)))`
      if (e.type === 'CallExpression' && /^(?:min|max)$/.test(callee(e))) return (e.arguments as Node[]).some((a) => scrollValued(a, locals, depth + 1));
      // a page index (`Math.round(el.scrollLeft / el.clientWidth)`: a carousel's counter) changes only at a page flip
      if (e.type === 'CallExpression' && /^(?:round|floor|ceil|trunc)$/.test(callee(e)) && isNode((e.arguments as Node[])[0])
        && ((e.arguments as Node[])[0].type === 'BinaryExpression') && (e.arguments as Node[])[0].operator === '/') return false;
      if (e.type === 'Identifier') return locals.has(e.name as string) && scrollValued(locals.get(e.name as string), locals, depth + 1);
      let hit = false;
      walk(e, (c) => {
        if (c.type === 'MemberExpression' && isNode(c.property) && SCROLL_POS.has(c.property.name as string)) hit = true;
        if (c.type === 'Identifier' && locals.has(c.name as string) && c !== e && scrollValued(locals.get(c.name as string), locals, depth + 1)) hit = true;
      });
      return hit;
    };
    for (const h of handlers) {
      const fn: Node | undefined = isFn(h) ? h : h.type === 'Identifier' ? fns.get(h.name as string) : undefined;
      if (!fn) continue;
      const locals = new Map<string, Node>(); // `const y = e.currentTarget.scrollTop` inside the handler
      const debounced: Node[] = []; // `t = setTimeout(() => setY(el.scrollTop), 200)` with a clearTimeout: once, after the scroll
      let clears = false;
      walk(fn, (n) => {
        if (n.type === 'VariableDeclarator' && isNode(n.id) && n.id.type === 'Identifier' && isNode(n.init)) locals.set(n.id.name as string, n.init);
        // `const { scrollTop } = e.currentTarget` (or `{ scrollTop: y }`)
        if (n.type === 'VariableDeclarator' && isNode(n.id) && n.id.type === 'ObjectPattern') {
          for (const p of n.id.properties as Node[]) {
            if (p.type === 'Property' && isNode(p.key) && SCROLL_POS.has(p.key.name as string) && isNode(p.value) && p.value.type === 'Identifier') {
              locals.set(p.value.name as string, { type: 'MemberExpression', property: p.key, start: p.start, end: p.end } as Node);
            }
          }
        }
        if (n.type === 'CallExpression' && callee(n) === 'clearTimeout') clears = true;
        if (n.type === 'CallExpression' && callee(n) === 'setTimeout' && isFn((n.arguments as Node[])[0])) debounced.push((n.arguments as Node[])[0]);
      });
      walk(fn, (n) => {
        if (n.type !== 'CallExpression' || !isNode(n.callee) || n.callee.type !== 'Identifier' || !setters.has(n.callee.name as string)) return;
        if (clears && debounced.some((d) => n.start >= d.start && (n.end as number) <= (d.end as number))) return;
        if (!scrollValued((n.arguments as Node[])[0], locals) || reported.has(n.start)) return;
        reported.add(n.start);
        findings.push({ file: rel, line: lineAt(code, n.start), area: 'library', what: `scroll position in React state (${n.callee.name as string} in a scroll handler)`,
          status: 'partial',
          consequence: 'natively React renders on the thread that scrolls: every scroll event re-renders this component and everything it renders during the drag or fling (late frames; on the web scrolling runs on the compositor thread and hides it)',
          fix: 'set state only when what it shows changes (`setHidden(el.scrollTop > 120)`, a direction flip; keep the position in a ref), or use CSS scroll-driven animations (`animation-timeline: scroll()`) or an IntersectionObserver sentinel; React.memo the heavy children',
          source: '(React on the main thread natively), skill writing-code.md "Scroll-linked UI"' });
      });
    }
  }
  return findings;
}

function nextApiCheck(dir: string, sources: Map<string, string>, skip: Set<string>): CheckFinding[] {
  // (useLinkStatus under a server-rendered <Link> and router.bfcacheId work natively since nda-link-form-details)
  const findings: CheckFinding[] = [];
  for (const [file, code] of sources) {
    if (skip.has(file) || !/\.[jt]sx?$/.test(file) || !NEXT_API_HINT.test(code)) continue;
    const parsed = parseSync(file.replace(/\.js$/, '.jsx'), code);
    if (parsed.errors.length) continue;
    const rel = posix(path.relative(dir, file));
    const add = (n: Node, what: string, status: CompatStatus, consequence: string, fix: string) =>
      findings.push({ file: rel, line: lineAt(code, n.start), area: 'library', what, status, consequence, fix, source: 'docs/LIMITS.md (Found by reading Next 16.4\'s docs), COMPAT (Next client APIs)' });
    const third = new Map<string, string>(); // local name -> @next/third-parties export
    for (const n of parsed.program.body as unknown as Node[]) {
      if (n.type !== 'ImportDeclaration') continue;
      const from = String((n.source as Node).value);
      for (const sp of n.specifiers as Node[]) {
        const local = isNode(sp.local) ? sp.local.name as string : '';
        const imported = sp.type === 'ImportDefaultSpecifier' ? 'default' : isNode(sp.imported) ? String(sp.imported.name ?? sp.imported.value) : '*';
        if (/^@next\/third-parties(?:\/|$)/.test(from) && THIRD_PARTY[imported]) third.set(local, imported);
        if (/^next\/web-vitals(?:\.js)?$/.test(from) && imported === 'useReportWebVitals') add(sp, 'next/web-vitals useReportWebVitals', 'partial',
          'its callback is never called natively: native screens have no paint or navigation timings (Web Vitals); the web build still reports them',
          'measure native screens with the platform\'s tools (Instruments, Perfetto, the shells\' launch timings)');
      }
    }
    const visit = (n: Node) => {
      if (n.type === 'JSXElement') {
        const t = third.get(jsxName((n.openingElement as Node).name) ?? '');
        if (t) add(n, `@next/third-parties ${t}`, THIRD_PARTY[t].status, THIRD_PARTY[t].consequence, THIRD_PARTY[t].fix);
      }
      if (n.type === 'CallExpression' && isNode(n.callee) && n.callee.type === 'Identifier' && (third.get(n.callee.name as string) ?? '').startsWith('send')) {
        const t = third.get(n.callee.name as string)!;
        add(n, `@next/third-parties ${t}()`, THIRD_PARTY[t].status, THIRD_PARTY[t].consequence, THIRD_PARTY[t].fix);
      }
      for (const k in n) {
        const v = n[k];
        if (Array.isArray(v)) { for (const c of v) if (isNode(c)) visit(c); } else if (isNode(v)) visit(v);
      }
    };
    visit(parsed.program as unknown as Node);
  }
  return findings;
}

/** The files only web islands render: what a web module imports (relative and `@/`, `~/` paths), unless native code does too. */
function webOnly(dir: string, sources: Map<string, string>, web: Set<string>): Set<string> {
  const resolve = (from: string, spec: string): string | null => {
    const base = spec.startsWith('.') ? path.resolve(path.dirname(from), spec) : /^[@~]\//.test(spec) ? [path.join(dir, spec.slice(2)), path.join(dir, 'src', spec.slice(2))] : null;
    for (const b of base === null ? [] : [base].flat()) {
      for (const f of [b, ...['.tsx', '.ts', '.jsx', '.js', '.mjs'].flatMap((e) => [b + e, path.join(b, 'index' + e)])]) if (sources.has(f)) return f;
    }
    return null;
  };
  // natively an import of a file with a .native variant loads the variant (islands.ts nativeVariants): the file itself
  // is the web's (the demo's sparkline.tsx draws on a canvas, sparkline.native.tsx with views)
  const replaced = new Set([...sources.keys()].filter((f) => nativeVariant(f)));
  const imports = (file: string, native = false) => [...(sources.get(file) ?? '').matchAll(/(?:from|import)\s*\(?\s*['"]([^'"\n]+)['"]/g)]
    .flatMap((m) => { const f = resolve(file, m[1]); return f ? [native ? nativeVariant(f) ?? f : f] : []; });
  const reach = (starts: Iterable<string>, stop: Set<string>, native = false) => {
    const seen = new Set<string>();
    const queue = [...starts];
    for (const f of queue) { if (seen.has(f) || stop.has(f)) continue; seen.add(f); queue.push(...imports(f, native)); }
    return seen;
  };
  const below = reach([...web, ...replaced].flatMap((f) => imports(f)), web);
  const native = reach([...sources.keys()].filter((f) => !web.has(f) && !replaced.has(f) && !below.has(f)), web, true);
  return new Set([...web, ...replaced, ...[...below].filter((f) => !native.has(f))]);
}
