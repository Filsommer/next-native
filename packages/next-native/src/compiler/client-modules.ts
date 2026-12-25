// Which modules go into the islands bundle, under which registry keys ("[project]/<path>", the key format of
// Next's client-reference manifests: <path> is relative to the module root, next-config.ts), and the prod Flight id ->
// key map.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { customImageLoader, IMAGE_COMPONENT, readClientManifests, SCRIPT_COMPONENT, SPLASH_PARTS, stripModuleSuffix, TAB_BAR_PARTS } from './module-map.ts';
import { isPackageName } from './package-name.ts';
import { mapPaths, readPaths } from './tsconfig-paths.ts';

const NEXT_IMAGE_SHIM = fileURLToPath(new URL('../runtime/shims/next-image.js', import.meta.url));
const NEXT_SCRIPT_SHIM = fileURLToPath(new URL('../runtime/shims/next-script.js', import.meta.url));

export interface ClientModule { key: string; file: string }

const SOURCE_EXT = /\.(tsx|ts|jsx|js|mjs)$/;
// top-level directories of a project that are not app source
const SKIP_TOP = new Set(['public', 'out', 'build', 'dist', 'coverage', 'ios', 'android']);
/** A copy of next-native kept inside the app (`next-native vendor`: vendor/next-native with its VENDORED.json): the
 *  framework, not the app's code, which the walks over the app's folder skip as they skip node_modules. */
export const isVendoredPackage = (dir: string): boolean => fs.existsSync(path.join(dir, 'VENDORED.json'));
// a directive must be in the prologue: only comments, whitespace and other directives may precede it
const directive = (name: string) => new RegExp(`^(?:\\s|\\/\\/[^\\n]*\\n|\\/\\*[\\s\\S]*?\\*\\/|(['"])use [a-z ]+\\1;?)*?(['"])${name}\\2`);
const USE_CLIENT = directive('use client');
const USE_WEB = directive('use web');
// `foo.native.tsx` replaces `foo.tsx` in the islands bundle; it is not a client module of its own
export const NATIVE_VARIANT = /\.native\.(tsx|ts|jsx|js|mjs)$/;
// Next itself, also where pnpm keeps it (`[project]/node_modules/.pnpm/next@16.3.8_…/node_modules/next/`)
export const NEXT_PACKAGE = /^\[project\]\/(?:.*\/)?node_modules\/next\//;
/** Client modules native renders itself, never as islands: Next's (flight.md §7), lucide-react 1.x's "use client"
 *  Icon, whose static SVG the Flight tree builder builds from its props (NNLucideIcon.swift), and @next-native/core/tab-bar's
 *  parts (NNTabBar.swift; client components that render them get parts.native.tsx through the package condition). */
export const rendersNatively = (key: string) =>
  NEXT_PACKAGE.test(key) || /\/node_modules\/lucide-react\/dist\/esm\/Icon\.mjs$/.test(key) || TAB_BAR_PARTS.test(key) || SPLASH_PARTS.test(key);

// An app outside the checkout links next-native (`next-native link`); Turbopack reaches the package through the
// additional root `nextNative` (src/next.cjs) and names its modules "[@nextNative]/<path from the package>".
const LINKED = '[@nextNative]/';
const linkedPackage = fs.realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const posix = (rel: string) => rel.split(path.sep).join('/');

/** "[project]/<path from the module root>": the module's id in Next's manifests and Flight payloads. */
export const moduleKey = (root: string, file: string) => {
  const rel = path.relative(root, file);
  const inPackage = rel.startsWith('..') ? path.relative(linkedPackage, file) : '..';
  return inPackage.startsWith('..') ? '[project]/' + posix(rel) : LINKED + posix(inPackage);
};
export const keyToFile = (root: string, key: string) =>
  key.startsWith(LINKED) ? path.join(linkedPackage, ...key.slice(LINKED.length).split('/')) : path.join(root, ...key.slice('[project]/'.length).split('/'));

/** A key's path for chunk names and messages: from the project ("app/x.tsx") when inside it, else from the module root. */
export function keyPath(projectDir: string, root: string, key: string): string {
  if (key.startsWith(LINKED)) return 'next-native/' + key.slice(LINKED.length);
  const rel = key.slice('[project]/'.length);
  const project = path.relative(root, fs.realpathSync(projectDir)).split(path.sep).join('/');
  return project && rel.startsWith(project + '/') ? rel.slice(project.length + 1) : rel;
}

/**
 * App source files, excluding node_modules, dot-dirs and non-source top-level dirs, and folders outside the app
 * directory that are apps of their own: they hold their own `app/` (or `src/app/`) directory with a route file
 * (`page.tsx`) under it, a `next.config.*` (copies or repros of other apps: juno's `gaps/<name>/app/`) or their own
 * lockfile (a project installed apart: a Shopify extension app in `shopify-app/`) unless this app imports from it, never routes
 * of this one. A folder that merely holds a `page.tsx` (`features/admin/page.tsx` re-exported by `app/admin/page.tsx`,
 * a `components/layout/page.tsx`) is this app's code and scanned. A client module of a skipped folder that a compiled
 * route does render still comes in through Next's manifests (discoverClientModules).
 */
// test files and folders (Edge's "use client" `__tests__/*.test.ts`, which import vitest): no route renders them, and
// natively a web island module's code runs at load (islands.ts webProxies), where vi.mock throws
const TESTS = /^(?:__tests__|__mocks__)$|\.(?:test|spec)\.[cm]?[jt]sx?$/;
export function appSources(projectDir: string): string[] {
  const out: string[] = [];
  const apps = new Set([path.join(projectDir, 'app'), path.join(projectDir, 'src', 'app')]);
  const installedApart: string[] = [];
  const walk = (dir: string, top: boolean, inApp: boolean, imported = false) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    if (!top && !inApp && !imported) {
      if (entries.some((e) => e.isFile() && LOCKFILE.test(e.name)) && !entries.some((e) => e.isFile() && NEXT_CONFIG.test(e.name))) { installedApart.push(dir); return; }
      if (isOtherApp(dir, entries, apps)) return;
    }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name.startsWith('.') || (top && SKIP_TOP.has(e.name)) || TESTS.test(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!isVendoredPackage(p)) walk(p, false, inApp || apps.has(p)); }
      else if (SOURCE_EXT.test(e.name) && !e.name.endsWith('.d.ts')) {
        // Discovery runs again on a save. Skip cyclic and dangling links just as the watcher does.
        if (e.isSymbolicLink()) {
          try { if (!fs.statSync(p).isFile()) continue; }
          catch (error) {
            if (['ELOOP', 'ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) continue;
            throw error;
          }
        }
        out.push(p);
      }
    }
  };
  walk(projectDir, true, false);
  // a folder with its own lockfile that this app's files import from (a vendored library, a git submodule) is this
  // app's code (racketshop skeptic: its "use client" / "use server" files were lost); scanned files may reach others
  for (let i = 0; installedApart.length && i < out.length;) {
    const into = importedFolders(projectDir, out.slice(i), installedApart);
    i = out.length;
    for (const dir of into) { installedApart.splice(installedApart.indexOf(dir), 1); walk(dir, false, false, true); }
  }
  return out.sort();
}

const IMPORT_SPEC = /(?:\bfrom|\bimport|\brequire\s*\(|\bimport\s*\()\s*['"]([^'"\n]+)['"]/g;

/** The folders of `dirs` that one of `files` imports from: relative, through tsconfig `paths` or its `baseUrl`. */
function importedFolders(projectDir: string, files: string[], dirs: string[]): string[] {
  const paths = readPaths(path.join(projectDir, 'tsconfig.json')) ?? readPaths(path.join(projectDir, 'jsconfig.json'));
  const hit = new Set<string>();
  for (const f of files) {
    let src: string;
    try { src = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const [, spec] of src.matchAll(IMPORT_SPEC)) {
      const targets = spec.startsWith('.') ? [path.resolve(path.dirname(f), spec)]
        : [...(paths ? mapPaths(spec, paths) : []), ...(paths?.baseUrl ? [path.resolve(paths.baseUrl, spec)] : [])];
      for (const d of dirs) if (targets.some((t) => t === d || t.startsWith(d + path.sep))) hit.add(d);
    }
  }
  return [...hit];
}

const ROUTE_FILE = /^page\.(?:[cm]?[jt]sx?|mdx?)$/;
const NEXT_CONFIG = /^next\.config\.(?:[cm]?[jt]s)$/;

// a project installed on its own (racketshop-trial: a Shopify extension app beside the Next app, Polaris <s-*> elements)
const LOCKFILE = /^(?:package-lock\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|bun\.lockb?)$/;

/** A folder of another app: a next.config, its own lockfile (a project installed apart from this one), or its own
 *  app/ (or src/app/) directory holding a route file. */
function isOtherApp(dir: string, entries: fs.Dirent[], apps: Set<string>): boolean {
  if (entries.some((e) => e.isFile() && (NEXT_CONFIG.test(e.name) || LOCKFILE.test(e.name)))) return true;
  return ['app', path.join('src', 'app')].some((a) => !apps.has(path.join(dir, a)) && hasRouteFile(path.join(dir, a)));
}

function hasRouteFile(dir: string): boolean {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return false; }
  return entries.some((e) => e.isFile() ? ROUTE_FILE.test(e.name) : e.isDirectory() && e.name !== 'node_modules' && hasRouteFile(path.join(dir, e.name)));
}

/** Files whose source starts with "use client". */
export function scanUseClient(projectDir: string): string[] {
  return appSources(projectDir).filter((f) => !NATIVE_VARIANT.test(f) && hasUseClient(f));
}

/** The file starts with a "use client" directive. */
export function hasUseClient(file: string): boolean {
  return USE_CLIENT.test(readHead(file));
}

/** The file starts with a "use web" directive: the component renders in a web island. */
/** A source text whose prologue has "use web" (hasUseWeb for a file). */
export const isUseWebSource = (src: string): boolean => USE_WEB.test(src);

export function hasUseWeb(file: string): boolean {
  return USE_WEB.test(readHead(file));
}

/** A web island module's own code in the islands bundle, under its own id (islands.ts webProxies): what native code
 *  calls of it (its functions and hooks) when the module's id is its web proxy. The id keeps the file's extension last,
 *  so the transforms that match app sources by extension take it as theirs. */
export const nativeCopyId = (file: string): string => `${file}?nn-native${path.extname(file)}`;
export const isNativeCopy = (id: string): boolean => /\?nn-native\.\w+$/.test(id);

/** `foo.native.tsx` beside `foo.tsx` (any source extension), or null. */
export function nativeVariant(file: string): string | null {
  const ext = SOURCE_EXT.exec(file);
  if (!ext || NATIVE_VARIANT.test(file)) return null;
  const base = file.slice(0, ext.index);
  for (const e of ['tsx', 'ts', 'jsx', 'js', 'mjs']) if (fs.existsSync(`${base}.native.${e}`)) return `${base}.native.${e}`;
  return null;
}

/** Whether `head` ends before any real JS statement (still inside leading BOM, shebang, whitespace, comments, or
 *  directive strings) so a `"use client"` / `"use web"` / `"use server"` directive could still follow past 2,048 B. */
function prologueIncomplete(head: string): boolean {
  let i = head.charCodeAt(0) === 0xfeff ? 1 : 0;
  const n = head.length;
  if (head.startsWith('#!', i)) {
    const nl = head.indexOf('\n', i);
    if (nl < 0) return true;
    i = nl + 1;
  }
  while (i < n) {
    const c = head.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11) { i++; continue; }
    if (c === 47 && head.charCodeAt(i + 1) === 47) { // // line comment
      const nl = head.indexOf('\n', i + 2);
      if (nl < 0) return true;
      i = nl + 1;
      continue;
    }
    if (c === 47 && head.charCodeAt(i + 1) === 42) { // /* block comment
      const end = head.indexOf('*/', i + 2);
      if (end < 0) return true;
      i = end + 2;
      continue;
    }
    if (c === 34 || c === 39) { // directive string literal
      const q = c;
      i++;
      while (i < n && head.charCodeAt(i) !== q) {
        if (head.charCodeAt(i) === 92) i++;
        i++;
      }
      if (i >= n) return true;
      i++;
      if (head.charCodeAt(i) === 59) i++;
      continue;
    }
    return false;
  }
  return true;
}

export function readHead(file: string): string {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(2048);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const head = buf.toString('utf8', 0, n);
    if (n < buf.length || !prologueIncomplete(head)) return head;
    // Large copyright/license banner before directives: read the rest of the file so directives are never truncated
    const chunks: Buffer[] = [Buffer.from(buf.subarray(0, n))];
    let pos = n;
    const more = Buffer.allocUnsafe(16384);
    while (true) {
      const k = fs.readSync(fd, more, 0, more.length, pos);
      if (k <= 0) break;
      chunks.push(Buffer.from(more.subarray(0, k)));
      pos += k;
      if (k < more.length) break;
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/** The directories of the project's dependencies that are linked source (workspace packages), not installed packages. */
export function workspacePackages(projectDir: string): string[] {
  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  try { pkg = JSON.parse(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8')); } catch { return []; }
  const project = fs.realpathSync(projectDir);
  const out = new Set<string>();
  for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
    if (isPackageName(name)) continue; // the framework (a linked checkout here) brings its own modules
    for (let dir = project; ; dir = path.dirname(dir)) {
      const candidate = path.join(dir, 'node_modules', name);
      if (fs.existsSync(candidate)) {
        const real = fs.realpathSync(candidate);
        if (!real.includes(`${path.sep}node_modules${path.sep}`) && !real.startsWith(project + path.sep)) out.add(real);
        break;
      }
      if (dir === path.dirname(dir)) break;
    }
  }
  return [...out].sort();
}

/**
 * Scanned "use client" files plus every non-Next client module the manifests reference (third-party client components
 * used by server components live in node_modules; dev: the compiled routes'). idMap only exists for release builds:
 * dev ids are the key plus a layer suffix and need no map. `root`: the module root (next-config.ts).
 */
export function discoverClientModules(projectDir: string, root: string, mode: 'release' | 'dev', onlyReferenced = false):
  { modules: ClientModule[]; idMap: Record<string, string>; unreferenced: string[] } {
  const byKey = new Map<string, string>();
  // dev has no manifests: the app's workspace packages (a monorepo's `packages/ui`) are app source too
  for (const dir of [projectDir, ...(mode === 'dev' ? workspacePackages(projectDir) : [])]) {
    for (const file of scanUseClient(dir)) byKey.set(moduleKey(root, fs.realpathSync(file)), file);
  }
  const idMap: Record<string, string> = {};
  // dev: the packages' client components that server components rendered so far (motion's MotionConfig in a layout);
  // the routes next dev has compiled have manifests, and islands-dev.ts restarts the build when they name new ones
  // an app's own image loader runs in JS: next/image is then an island (the shim), not native (module-map.ts)
  const customLoader = customImageLoader(projectDir, mode);
  const referenced = new Set<string>();
  let manifests = 0;
  for (const m of readClientManifests(projectDir, mode, root)) {
    manifests++;
    for (const [rawKey, { id }] of Object.entries(m.clientModules)) {
      const key = stripModuleSuffix(rawKey);
      referenced.add(key);
      const image = customLoader && IMAGE_COMPONENT.test(key);
      const script = SCRIPT_COMPONENT.test(key); // its afterInteractive / lazyOnload scripts: islands of the shim
      // Next internals, lucide icons; dev: the app's own files were scanned (not those appSources skips)
      if ((rendersNatively(key) && !image && !script) || (mode === 'dev' && !key.includes('/node_modules/') && byKey.has(key))) continue;
      const file = image ? NEXT_IMAGE_SHIM : script ? NEXT_SCRIPT_SHIM : keyToFile(root, key);
      if (!byKey.has(key) && fs.existsSync(file)) byKey.set(key, file);
      if (byKey.has(key) && mode === 'release') idMap[String(id)] = key;
    }
  }
  // release, after `next build`: scanned "use client" files no route's manifest names. Most are imported by other client
  // modules (bundled through them, and kept as registry entries: the chunk layout stays as it is); the others no route
  // renders at all. `onlyReferenced` leaves them all out: buildOnce's retry when the build failed with them (a leftover
  // file importing a package that is not installed failed the islands build, and with it `next build`: npm-sample-2 §3.1)
  const unreferenced = mode === 'release' && manifests ? [...byKey.keys()].filter((key) => !referenced.has(key)) : [];
  if (onlyReferenced) for (const key of unreferenced) byKey.delete(key);
  const modules = [...byKey].map(([key, file]) => ({ key, file })).sort((a, b) => a.key.localeCompare(b.key));
  return { modules, idMap, unreferenced };
}
