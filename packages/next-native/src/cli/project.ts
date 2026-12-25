import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_BUNDLE_ID } from '../compiler/app-id.ts';
import type { NativeConfig, Presentation } from '../compiler/config.ts';
import type { NativeUse } from '../compiler/native-use.ts';
import type { SplashConfig } from './splash.ts';
import { closest } from './util/args.ts';
import { style, UserError } from './util/log.ts';

/** A dev session's app (NN_DEV_APP): 16 hex digits, the app's directory (the first 8: SHA-256 of its absolute path,
 *  `devAppDir`) and that with the package's stamp (the last 8; `stamp`: version.ts stampId). The dev shells record it
 *  with the bundle they cache and ignore a cached bundle of another directory (another copy or worktree of the app with
 *  the same id: its client modules differ; dev-first-visit) or of another next-native (an update: upgrade-path). They
 *  remember it with the servers and send it to the companion, which refuses a shell of another directory (a shell
 *  reopened without the CLI's environment while another app's session runs on the ports it remembers:
 *  dev-shell-reconnect-fix). */
export const devAppKey = (dir: string, stamp = '') => {
  const hex = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 8);
  const real = fs.realpathSync(dir);
  return hex(real) + hex(stamp ? `${real}\0${stamp}` : real);
};

/** The directory part of a devAppKey (another next-native version of the same app has the same one). */
export const devAppDir = (key: string) => key.slice(0, 8);

/** `next-native.config.json` (SPEC §4.8). */
export interface NNConfig {
  name: string;
  ios: { bundleId: string; teamId: string | null; minIOS: string;
    /** The app's own PrivacyInfo.xcprivacy entries, Apple's keys (ios/store.ts privacyManifest: merged with the runtime's) */
    privacy?: Record<string, unknown>;
    /** Info.plist ITSAppUsesNonExemptEncryption (default false: HTTPS / the system's TLS only; ios/store.ts) */
    usesNonExemptEncryption?: boolean };
  /** Android (defaults in android/build.ts `androidConfig`) */
  android?: { applicationId?: string; minSdk?: number; versionCode?: number; versionName?: string; cleartextHosts?: string[];
    /** The upload key release builds sign with (android/signing.ts; passwords only from the environment) */
    signing?: { keystore?: string; alias?: string };
    /** The SHA-256 of each key that signs the app (Play's app signing key, the upload key): assetlinks.json (src/links) */
    sha256CertFingerprints?: string[] };
  /** The app's version ("1.4.2": CFBundleShortVersionString, Android's versionName; default "1.0") and build number
   *  (42: CFBundleVersion, versionCode; default 1). `android.versionName` / `android.versionCode` override them there.
   *  JS reads the installed binary's: @next-native/core/platform `appVersion`, `appBuild`. */
  version?: string;
  build?: number;
  serverUrl: string | null;
  initialRoute: string;
  /** DOM fallback (SPEC §12; the compiler reads the rest): when the web islands page is preloaded */
  dom?: { preload?: 'idle' | 'lazy' };
  /** Default for eligible lists. A local data-native-virtual-list takes precedence. */
  virtualList?: 'auto' | 'on' | 'off';
  /** SPEC §10.1: the app's default for data-native-overlay (the compiler validates it) */
  presentation?: Presentation | NativeConfig['presentation'];
  /** SPEC §10.6a: route pattern → its presentation (`fullScreenModal`, `formSheet`, `transparentModal`, `push`) */
  routes?: Record<string, unknown>;
  /** Per-screen bench marks (the compiler's NativeConfig.bench; NNScreenMarks.swift) */
  bench?: { screens?: Record<string, unknown>; overlays?: Record<string, string> };
  /** The native splash screen (SPEC §4.12; splash.ts): overrides of the Web App Manifest's */
  splash?: SplashConfig;
  /** Device permissions the builds declare, with their prompt texts (SPEC §14; permissions.ts): `location` */
  permissions?: import('./permissions.ts').PermissionsConfig;
  /** OTA and store updates (the compiler's NativeConfig.updates); the dev manifest carries `ios.appStoreId` only */
  updates?: { ios?: { appStoreId?: unknown }; publicKeys?: unknown };
  /** Dev inspector (SPEC §13): how "Open in editor" opens a file (dev/editor.ts) */
  inspector?: { editor?: string };
  /** The app's icon (app-icon.ts): overrides `app/icon.*`, `app/apple-icon.*` and the manifest's icons */
  icon?: import('./app-icon.ts').IconConfig;
  /** Debug builds' name under the icon (app-icon.ts appLabel): default "<name> Dev"; false: the release name */
  devAppName?: string | false;
  /** false: debug builds keep the release icon (default: a DEV badge on it; app-icon.ts devBadge) */
  devIconBadge?: boolean;
}

const defaults: NNConfig = {
  name: 'Next Native',
  ios: { bundleId: DEFAULT_BUNDLE_ID, teamId: null, minIOS: '17.0' },
  serverUrl: null,
  initialRoute: '/',
};

/** The app's version and build number (`version`, `build`; defaults "1.0" and 1): iOS's CFBundleShortVersionString and
 *  CFBundleVersion; Android's versionName and versionCode unless `android.versionName` / `versionCode` say otherwise. */
export const appVersion = (c: NNConfig) => ({ version: c.version ?? '1.0', build: c.build ?? 1 });

/** Root of the next-native package (holds ios/, src/, modules/). */
export const pkgDir = fileURLToPath(new URL('../../', import.meta.url));

/** Per-user CLI state (owned simulators, headless device set). Overridable for tests. */
export const nnHome = process.env.NN_HOME ?? path.join(os.homedir(), '.next-native');

export interface Project {
  dir: string;
  config: NNConfig;
  /** Executable / .app name derived from config.name ("Next Native" → "NextNative"). */
  appName: string;
  /** `<project>/.next-native` (generated, gitignored). */
  out: string;
  /** false: next-native.config.json has no `name` (the label under the icon comes from the manifest: app-icon.ts appLabel). */
  named?: boolean;
  /** release builds, once the bundle is there: what they compile in (compiler/native-use.ts); else everything */
  nativeUse?: NativeUse;
}

const NEXT_CONFIGS = ['next.config.ts', 'next.config.mts', 'next.config.mjs', 'next.config.js', 'next.config.cjs'];
const hasConfig = (dir: string, names: string[]) => names.some((n) => fs.existsSync(path.join(dir, n)));
const isNativeApp = (dir: string) => hasConfig(dir, ['next-native.config.json']);
const isApp = (dir: string) => isNativeApp(dir) || hasConfig(dir, NEXT_CONFIGS);

/**
 * Finds the project: `app` (`--app <dir|name>`, env NN_APP) when given; else the nearest directory from `start` up
 * with next-native.config.json or a next.config file; from a workspace root (package.json `workspaces`, or
 * pnpm-workspace.yaml: npm, yarn, pnpm, bun; Turborepo's layout), the one workspace that is a next-native app (else
 * the one Next app). Falls back to `start`.
 */
export function loadProject(start = process.cwd(), app = process.env.NN_APP || undefined): Project {
  const dir = app ? namedApp(start, app) : findApp(start) ?? path.resolve(start);
  return projectAt(dir);
}

export function projectAt(dir: string): Project {
  const file = path.join(dir, 'next-native.config.json');
  const user = fs.existsSync(file) ? readConfigFile(file) : {};
  const config: NNConfig = { ...defaults, ...user, ios: { ...defaults.ios, ...user.ios } };
  // A phone reaches the Mac's server by its LAN address (benchmarks, device builds): the environment overrides the file.
  if (process.env.NEXT_NATIVE_SERVER_URL) config.serverUrl = process.env.NEXT_NATIVE_SERVER_URL;
  const appName = config.name.replace(/[^A-Za-z0-9]/g, '') || 'NextNative';
  return { dir, config, appName, out: path.join(dir, '.next-native'), named: user.name !== undefined };
}

/** Every field next-native.config.json may have (SPEC §4.8; README; the compiler's config.ts reads the rest). A new
 *  field goes here too, else every command warns "unknown field" about it (error-dx.test.ts checks the skill's list). */
const CONFIG_KEYS: Record<string, string[] | null> = {
  $schema: null, name: null, version: null, build: null, ios: ['bundleId', 'teamId', 'minIOS', 'privacy', 'usesNonExemptEncryption'],
  android: ['applicationId', 'minSdk', 'versionCode', 'versionName', 'cleartextHosts', 'signing', 'sha256CertFingerprints'],
  serverUrl: null, initialRoute: null, bake: null, islands: null, aliases: null, dom: null, reactCompiler: null, virtualList: null, presentation: null, routes: null,
  bench: null, launchSnapshot: null, updates: null, splash: null, permissions: null, inspector: null, signIn: null, icon: null, devAppName: null, devIconBadge: null,
  prefetch: ['links', 'tabs'], passkeys: ['domains'], links: ['domains', 'paths', 'exclude'],
  // (written by store builds: cli/store-next.ts)
  storeNext: ['ios', 'android'],
};
const warnedConfigs = new Set<string>();

/**
 * next-native.config.json, parsed and checked: a syntax error or a field of the wrong type stops with the file and the
 * fix (a string `ios` or a relative `serverUrl` would otherwise build an app with the default id, or one that never
 * reaches its server); an unknown field is a warning that names the field it is probably meant to be.
 */
export function readConfigFile(file: string, warn = (m: string) => console.error(`${style.yellow('warn')} ${m}`)): Partial<NNConfig> {
  const rel = path.relative(process.cwd(), file) || file;
  let raw: unknown;
  // (a UTF-8 byte order mark: Windows PowerShell 5.1's Set-Content -Encoding utf8, older Notepad)
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  try {
    raw = JSON.parse(text);
  } catch (e) {
    // Node 20 gives only the UTF-16 offset. Keep the line and column shown on newer Node.
    let message = (e as Error).message;
    const offset = / at position (\d+)$/.exec(message);
    if (offset) {
      const lines = text.slice(0, Number(offset[1])).split(/\r\n?|\n/);
      message += ` (line ${lines.length} column ${lines.at(-1)!.length + 1})`;
    }
    throw new UserError(`${rel}: ${message} (JSON: no comments, no trailing commas)`);
  }
  const fail = (m: string) => { throw new UserError(`${rel}: ${m}`); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('expected an object ({ "name": …, "ios": { "bundleId": … } })');
  const c = raw as Record<string, unknown>;
  const isObject = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);
  for (const key of ['ios', 'android'] as const) {
    if (c[key] !== undefined && !isObject(c[key])) fail(`"${key}" must be an object, e.g. "${key}": { "${CONFIG_KEYS[key]![0]}": "com.acme.app" }`);
  }
  // ids that become file names, plist values and build flags
  const ios = (c.ios ?? {}) as Record<string, unknown>;
  if (ios.bundleId !== undefined && (typeof ios.bundleId !== 'string' || !/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*$/.test(ios.bundleId))) {
    fail(`"ios.bundleId" must be letters, digits and hyphens, in parts separated by periods ("com.acme.app"; Apple's rule)`);
  }
  if (ios.teamId != null && (typeof ios.teamId !== 'string' || !/^[A-Z0-9]{10}$/.test(ios.teamId))) fail('"ios.teamId" must be the 10-character Team ID ("ABCDE12345": developer.apple.com → Membership), or null');
  if (ios.minIOS !== undefined && (typeof ios.minIOS !== 'string' || !/^\d+(\.\d+){0,2}$/.test(ios.minIOS))) fail('"ios.minIOS" must be a version as a string ("17.0")');
  if (c.name !== undefined && typeof c.name !== 'string') fail('"name" must be a string');
  if (c.version !== undefined && (typeof c.version !== 'string' || !/^\d+(\.\d+){0,2}$/.test(c.version))) {
    fail(`"version" must be one to three numbers separated by periods, as a string ("1.4.2"; the App Store's rule for CFBundleShortVersionString)`);
  }
  if (c.build !== undefined && (typeof c.build !== 'number' || !Number.isInteger(c.build) || c.build < 1 || c.build > 2100000000)) {
    fail(`"build" must be a whole number from 1 to 2100000000 (42: CFBundleVersion and versionCode, raised for each store upload)`);
  }
  const icon = c.icon as Record<string, unknown> | undefined;
  if (icon !== undefined && typeof icon !== 'string' && !(isObject(icon) && Object.entries(icon).every(([k, v]) => ['ios', 'android'].includes(k) && typeof v === 'string'))) {
    fail('"icon" must be an image path ("icon": "assets/icon.png"), or { "ios": …, "android": … }');
  }
  if (c.devAppName !== undefined && c.devAppName !== false && (typeof c.devAppName !== 'string' || !c.devAppName.trim())) fail('"devAppName" must be a name ("Acme Dev"), or false (debug builds keep the app\'s name)');
  if (c.devIconBadge !== undefined && typeof c.devIconBadge !== 'boolean') fail('"devIconBadge" must be true or false');
  if (c.initialRoute !== undefined && (typeof c.initialRoute !== 'string' || !c.initialRoute.startsWith('/'))) fail(`"initialRoute" must be a path starting with / ("/${String(c.initialRoute ?? '').replace(/^\/*/, '')}")`);
  if (c.serverUrl != null && (typeof c.serverUrl !== 'string' || !/^https?:\/\/[^/]/.test(c.serverUrl))) {
    fail(`"serverUrl" must be an http(s) origin ("https://${String(c.serverUrl).replace(/^\w+:\/*/, '')}"), or null`);
  }
  // once per process and content (several commands load the project; a rewritten file is read anew)
  if (warnedConfigs.has(`${file}\0${text}`)) return c as Partial<NNConfig>;
  warnedConfigs.add(`${file}\0${text}`);
  const nested = Object.entries(CONFIG_KEYS).flatMap(([k, sub]) => (sub ?? []).map((s) => `${k}.${s}`));
  const unknown = (key: string, known: string[], where: string) => {
    const sibling = closest(key, known);
    const near = sibling ? `${where}${sibling}` : nested.find((n) => n.split('.')[1].toLowerCase() === key.toLowerCase());
    warn(`${rel}: unknown field "${where}${key}"${near ? `: did you mean "${near}"?` : ''} (ignored; README, next-native.config.json)`);
  };
  for (const key of Object.keys(c)) if (!(key in CONFIG_KEYS)) unknown(key, Object.keys(CONFIG_KEYS), '');
  for (const key of ['ios', 'android'] as const) {
    for (const sub of Object.keys((c[key] as object | undefined) ?? {})) if (!CONFIG_KEYS[key]!.includes(sub)) unknown(sub, CONFIG_KEYS[key]!, `${key}.`);
  }
  return c as Partial<NNConfig>;
}

/** The nearest app from `start` up; a workspace root on the way answers with its app (it is not searched past). */
function findApp(start: string): string | null {
  for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
    if (isApp(dir)) return dir;
    if (workspacesOf(dir)) return workspaceApp(dir);
    if (dir === path.dirname(dir)) return null;
  }
}

/** `--app`: a directory with an app (relative to `start`), else a workspace app by folder or package name. */
function namedApp(start: string, app: string): string {
  const direct = path.resolve(start, app);
  if (isApp(direct)) return direct;
  const root = findUp(start, (d) => workspacesOf(d) !== null);
  const apps = root ? workspaceApps(root) : [];
  const hit = apps.filter((d) => path.basename(d) === app || packageName(d) === app || path.relative(root!, d) === app);
  if (hit.length === 1) {
    console.error(style.dim(`› using the workspace app ${path.relative(root!, hit[0])}`));
    return hit[0];
  }
  const list = apps.map((d) => path.relative(root!, d)).join(', ');
  throw new UserError(`--app ${app}: no such app${list ? ` (the workspace's apps: ${list})` : ''}`);
}

function findUp(from: string, test: (dir: string) => boolean): string | null {
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    if (test(dir)) return dir;
    if (dir === path.dirname(dir)) return null;
  }
}

/** The workspaces of `root` that are next-native apps, else those that are Next apps ("apps/*" globs one level deep). */
function workspaceApps(root: string): string[] {
  const dirs = workspacesOf(root)!.filter((pattern) => !pattern.startsWith('!')).flatMap((pattern) => {
    const base = path.join(root, pattern.replace(/\/\*\*?$/, ''));
    if (!/\/\*\*?$/.test(pattern)) return [base];
    return fs.existsSync(base) ? fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(base, e.name)) : [];
  }).sort();
  return dirs.filter(isNativeApp).length ? dirs.filter(isNativeApp) : dirs.filter(isApp);
}

/** The app among the workspaces of `root`: the one there is, or an error naming them and `--app`. */
function workspaceApp(root: string): string | null {
  const apps = workspaceApps(root);
  if (apps.length > 1) {
    const names = apps.map((a) => path.relative(root, a));
    throw new UserError(`${root} has several apps (${names.join(', ')}): pass --app <name> (--app ${path.basename(apps[0])}), or run next-native in the app's folder`);
  }
  if (apps.length === 1) console.error(style.dim(`› using the workspace app ${path.relative(root, apps[0])}`));
  return apps[0] ?? null;
}

function packageName(dir: string): string | undefined {
  try {
    return (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name?: string }).name;
  } catch {
    return undefined;
  }
}

/** package.json `workspaces` (npm, yarn, bun), else pnpm-workspace.yaml's `packages` list; null: not a workspace root. */
function workspacesOf(dir: string): string[] | null {
  try {
    const w = (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { workspaces?: string[] | { packages?: string[] } }).workspaces;
    const list = Array.isArray(w) ? w : w?.packages;
    if (list) return list;
  } catch {}
  try {
    const yaml = fs.readFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'utf8');
    const block = /^packages:\s*\n((?:[ \t]+-.*\n?|[ \t]*#.*\n?|[ \t]*\n)*)/m.exec(yaml)?.[1] ?? '';
    return [...block.matchAll(/^[ \t]+-[ \t]*['"]?([^'"#\n]+?)['"]?[ \t]*(?:#.*)?$/gm)].map((m) => m[1]);
  } catch {
    return null;
  }
}

/** Generated-output layout under `.next-native/` shared by build, dev and bench. */
export function iosPaths(p: Project) {
  const ios = path.join(p.out, 'ios');
  return {
    // build-direct.sh's Yoga and Swift binaries, keyed by content: shared by every checkout, worktree and app on the
    // machine (like Android's), so a fresh checkout of an unchanged runtime compiles nothing
    cache: process.env.NN_CACHE_DIR ?? path.join(nnHome, 'cache', 'ios'),
    bundle: path.join(ios, 'bundle-release'),
    generated: path.join(ios, 'generated'),
    xcode: path.join(ios, 'xcode'),
    // Xcode's DerivedData for signed device builds (~1,300 directories): outside the app, since every directory
    // under a Next project directory slows next dev's edits
    derivedData: path.join(nnHome, 'DerivedData', `${p.appName}-${createHash('sha256').update(path.resolve(p.dir)).digest('hex').slice(0, 12)}`),
    app: (config: 'debug' | 'release', platform: 'sim' | 'device') =>
      path.join(ios, 'build', `${config}-${platform}`, `${p.appName}.app`),
    // `build ios --archive` (ios/store.ts): the App Store archive and, beside it, export/<Name>.ipa
    archive: path.join(ios, 'build', 'archive', `${p.appName}.xcarchive`),
    devIslands: path.join(p.out, 'dev', 'islands.js'),
    devSession: path.join(p.out, 'dev.json'),
    artifacts: path.join(p.out, 'artifacts'),
  };
}
