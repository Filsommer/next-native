import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { NativeUse } from '../compiler/native-use.ts';
import { pkgDir } from './project.ts';
import { UserError } from './util/log.ts';

// The compiler API as the CLI uses it (SPEC §4.6). Declared here rather than imported so the CLI
// type-checks and runs against any build of the compiler module that honours the contract.
export interface NativeDiscovery {
  modules: { name: string; swiftType: string; file: string }[];
  overrides: { modulePath: string; swiftType: string; kind: 'swiftui' | 'uikit'; file: string }[];
  tabBar?: { swiftType: string; file: string };
  swiftFiles: string[];
}

/** Android native modules (Kotlin) and their sources. */
export interface AndroidNativeDiscovery {
  projectDir: string;
  modules: { name: string; kotlinType: string; file: string }[];
  /** modules whose companion implements NNAppHooks */
  appHooks: string[];
  /** View classes in `<name>.android.kt` beside client components */
  overrides: { modulePath: string; kotlinType: string; file: string }[];
  /** every `<name>.android.kt` (an override or not) */
  overrideFiles: string[];
  tabBar?: { kotlinType: string; file: string };
  kotlinFiles: string[];
}

/** next.config `basePath` with its `trailingSlash` (compiler next-config.ts `basePath`). */
export interface BasePath { path: string; trailingSlash: boolean }

export interface Manifest {
  v: 1;
  mode: 'release' | 'dev';
  buildId: string;
  initialRoute: string;
  routes: Record<string, string>;
  /** Native route table (compiler `buildRouting`). */
  routing: unknown;
  styles: string;
  islands: string | null;
  instrumentation?: true;
  moduleMap: string;
  serverUrl: string | null;
  app: { name: string; bundleId: string };
  /** Client components rendered in web islands (registry key -> reason), null when there are none. */
  web: { preload: string; modules: Record<string, string>; pages?: string[] } | null;
  /** next-native.config.json `presentation` (SPEC §10.1), null when unset. */
  presentation: Record<string, string> | null;
  /** next-native.config.json `routes` (SPEC §10.6a), most specific first; null when unset */
  routePresentations?: unknown[] | null;
  /** next.config `images` (native next/image's srcset), null when next.config cannot load. */
  images: unknown;
  /** next.config `experimental.staleTimes` (the native routers' client cache), null for Next's defaults. */
  staleTimes?: { dynamic: number; static: number } | null;
  /** next.config `cacheComponents` (the native routers keep pages for forward as Next does), null when off. */
  cacheComponents?: true | null;
  /** next.config `basePath` (NNBasePath: routes are requested below it), null without one. */
  basePath?: BasePath | null;
  /** next-native.config.json `updates.ios.appStoreId` (dev: @next-native/core/app-store's storeUrl), absent when unset. */
  updates?: { ios: { appStoreId: string } };
  /** next-native.config.json `bench` (per-screen bench marks, NNScreenMarks.swift), null when unset. */
  bench: { screens?: Record<string, unknown>; overlays?: Record<string, string> } | null;
}

/** A client module the islands bundle replaced by a web island proxy (compiler `WebIslandModule`). */
export interface WebIslandModule { key: string; file: string; reason: string; why: string }
/** What else the web islands page carries (compiler `WebDeps`). */
export interface WebDeps { deps: Record<string, { file: string; exports: string[] }>; locals: Record<string, string[]>; client: Record<string, string> }

export interface IslandsResult {
  ok: boolean;
  bytes: number;
  ms: number;
  /** Startup code can run even with an empty registry. */
  instrumentation?: boolean;
  serverStyles?: boolean;
  modules?: string[];
  /** Client modules rendered in web islands, and the DOM scan's findings as text. */
  web?: WebIslandModule[];
  webDeps?: WebDeps;
  dom?: { boundary: string; chain: string[]; module: string; apis: string[] }[];
  /** What the React Compiler did to the islands; null when it is off (compiler `ReactCompilerSummary`). */
  reactCompiler?: ReactCompilerSummary | null;
  error?: string;
  /** watch: brings the bundle file up to date with the Fast Refresh patches sent since the last full build */
  latest?: () => Promise<void>;
  /** watch: the bundle's bytes (after `latest`): the last session's while the first build of a dev restart runs */
  read?: () => Buffer;
  /** watch: a client module a shell's screen needs and its bundle lacks: waits for the rebuild that adds it, then says
   *  whether the bundle has it (compiler IslandsEnsure) */
  ensure?: (id: string) => Promise<{ present: boolean; error?: string; patch?: boolean }>;
  close?: () => Promise<void>;
}

/** The React Compiler on the islands: what turned it on, functions memoized and reports of skipped compilation. */
export interface ReactCompilerSummary { from: string; functions: number; modules: number; skipped: string[]; missing?: string }

/** One line for the build and dev output, or null when the compiler is off. */
export function reactCompilerNote(s: ReactCompilerSummary | null | undefined, verbose = false): string | null {
  if (!s) return null;
  if (s.missing) return `React Compiler (${s.from}): ${s.missing}`;
  const summary = `React Compiler (${s.from}): ${s.functions} components and hooks memoized in ${s.modules} modules`;
  if (!s.skipped.length) return summary;
  const heading = `${summary}; ${s.skipped.length} skip report${s.skipped.length === 1 ? '' : 's'}`;
  if (verbose) return `${heading}\n  ${s.skipped.join('\n  ')}`;
  return `${heading} (${s.skipped.slice(0, 2).join('; ')}${s.skipped.length > 2 ? '; …' : ''})`;
}

/** A React Fast Refresh update of a dev islands build: the changed module ids and the code that registers them. */
export interface IslandsPatch { modules: string[]; code: string; ms: number; map?: string }

export interface Compiler {
  buildBundle(o: { projectDir: string; outDir: string; mode: 'release' | 'dev'; serverUrl?: string | null; platform?: 'ios' | 'android'; unsignedUpdates?: boolean }): Promise<{
    manifest: Manifest;
    timings: Record<string, number>;
    warnings: string[];
    reactCompiler?: ReactCompilerSummary | null;
    /** release: what the bundle embeds of the static routes (next-native.config.json `bake`) */
    baked?: { pages: string[]; loading: string[]; fetched: number; pageBytes: number; images: number; imageBytes: number } | null;
    /** release: the Web APIs the islands left out (no bundled code names them) */
    webApisLeftOut?: string[];
    /** the fonts of remote `@import` sheets embedded (one line for the build output) */
    remoteFonts?: string;
  }>;
  /** One line about `webApisLeftOut` for the build output. */
  webApisNote?(left: string[]): string;
  /** One line about `baked` for the build output (beyond §4.6). */
  bakeSummary(baked: NonNullable<Awaited<ReturnType<Compiler['buildBundle']>>['baked']>): string;
  convertStyles(
    cssTexts: { href: string; css: string }[],
    o?: { rewriteUrl?: (u: string) => string; debug?: boolean; rootFontScript?: boolean; textScale?: boolean; rootClasses?: string[]; sourceVars?: Iterable<string> },
  ): { table: unknown; warnings: string[]; debug?: unknown };
  /** A script of the app setting <html>'s font size, the text-scale opt-in (root-font.ts): convertStyles' options. */
  scanRootFont?(projectDir: string): { script: string | null; textScale: string | null; sourceVars?: Set<string> };
  /** The classes the root layout puts on <html> in a payload (root-font.ts): convertStyles' `rootClasses`. */
  htmlClasses?(payload: string): string[];
  buildModuleMap(projectDir: string, mode: 'release' | 'dev'): Promise<unknown>;
  buildIslands(o: {
    projectDir: string;
    outFile: string;
    mode: 'release' | 'dev';
    watch?: boolean;
    /** the shell: `@next-native/core/platform` and, on Android, the `android` resolve condition first (default `ios`) */
    platform?: 'ios' | 'android';
    onRebuild?: (r: { ok: boolean; ms: number; error?: string; modules?: string[] }) => void;
    onPatch?: (p: IslandsPatch) => void;
    /** new client modules sent as a patch (`onPatch`), no new bundle */
    onPatched?: (r: { ms: number; modules: string[] }) => void;
    /** what the web islands page carries besides its modules changed (a route's first compile) */
    onWebDeps?: () => void;
    /** an .env save changed what client code inlines: the islands build again with it */
    onEnvChange?: (names: string[]) => void;
    onWeb?: (r: Pick<IslandsResult, 'web' | 'webDeps'>) => void;
    startAfter?: Promise<unknown>;
    /** each module a build parsed (the companion's progress while the first build runs) */
    onModule?: (id: string) => void;
  }): Promise<IslandsResult>;
  /** WOFF2 → TTF (Android's Font.Builder rejects WOFF2; beyond §4.6). */
  woff2ToTtf(data: Buffer): Promise<Buffer>;
  /** What a release build compiles in of the framework's modules and the camera (native-use.ts). */
  nativeUse(projectDir: string, bundleDir: string): NativeUse;
  discoverNative(projectDir: string, use?: NativeUse): Promise<NativeDiscovery>;
  generateRegistration(d: NativeDiscovery): string;
  /** Android: native module classes (Kotlin) and NNGenerated.kt (beyond §4.6). */
  discoverNativeAndroid(projectDir: string, use?: NativeUse): Promise<AndroidNativeDiscovery>;
  generateAndroidRegistration(d: AndroidNativeDiscovery): string;
  /** CSS chunk hrefs of a Flight payload, in cascade order (beyond §4.6; exported by the compiler). */
  cssHrefs(payload: string): string[];
  /** next dev's `next/dynamic` sheets (hrefs below /_next/) from its page manifests (exported by the compiler). */
  devLoadableCssHrefs?(projectDir: string): string[];
  /** The native route table of the app directory (beyond §4.6; exported by the compiler). */
  buildRouting(projectDir: string, mode: 'release' | 'dev'): unknown | Promise<unknown>;
  /** next-native.config.json `presentation` validated: one value is every overlay's (SPEC §10.1; exported by the compiler). */
  presentationDefaults(raw: unknown, warn?: (m: string) => void): Record<string, string>;
  /** next-native.config.json `routes` validated, most specific first (SPEC §10.6a; exported by the compiler). */
  routePresentations?(raw: unknown, warn?: (m: string) => void): unknown[] | null;
  /** next.config `images` for native next/image (beyond §4.6; exported by the compiler); null when it cannot load. */
  imageConfig(projectDir: string, mode: 'release' | 'dev'): Promise<unknown>;
  /** next.config `experimental.staleTimes` for the native routers' client cache (exported by the compiler); null: Next's defaults. */
  staleTimes(projectDir: string, mode: 'release' | 'dev'): Promise<{ dynamic: number; static: number } | null>;
  /** next.config `cacheComponents` (exported by the compiler): true when on, else null. */
  cacheComponents(projectDir: string, mode: 'release' | 'dev'): Promise<true | null>;
  /** next.config `basePath` (exported by the compiler), null without one or when next.config cannot load. */
  basePath(projectDir: string, mode: 'release' | 'dev'): Promise<BasePath | null>;
  /** "[project]/<file>#<export>" -> Server Action id, from Next's server reference manifest (beyond §4.6). */
  readServerReferences(projectDir: string, mode: 'release' | 'dev'): Record<string, string>;
  /** The web islands page's CSS from the app's CSS chunks (beyond §4.6). */
  webIslandsCss(chunks: { href: string; css: string }[]): string;
  /** Dev: the web islands page (`<outDir>/web/`), rebuilt when its modules change (beyond §4.6). */
  watchWebIslands(o: { projectDir: string; outDir: string; mode: 'dev'; modules: WebIslandModule[]; deps?: WebDeps; css: string; platform?: 'ios' | 'android' },
    onBuild: (r: { ok: boolean; ms: number; error?: string; changed?: string[] }) => void): { close(): Promise<void> };
}

const entry = path.join(pkgDir, 'src/compiler/index.ts');

export async function loadCompiler(): Promise<Compiler> {
  if (!fs.existsSync(entry)) throw new UserError(`compiler API missing: ${entry}`);
  // a file: URL: import() of a Windows path (C:\…) fails as an unknown URL scheme "c:"
  return (await import(pathToFileURL(entry).href)) as Compiler;
}
