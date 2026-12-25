// The web islands page (SPEC §12): `web/index.html`, `web/islands.js` (React DOM, the WebView runtime and the web
// island modules, as the web build would run them: no next-native resolve condition, no .native variants or aliases;
// the React Compiler when the islands have it; release: an ES module, each web island module an entry of its own in
// `web/islands/`, loaded on its first mount through `web/islands-manifest.json`, the chunks packed into one file,
// `web/islands.pack`; dev: one script with all of them)
// and `web/islands.css` (the app's CSS chunks as Next built them, so a web island looks like the website). iOS's
// WKWebView loads it from `nn-web://app/__nn/web/`, Android's WebView from `https://appassets.androidplatform.net/__nn/
// web/` (both served by the shell), where `/_next/static/media/*` font urls resolve too.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type InputOptions, type OutputChunk, type OutputOptions, type RolldownPlugin, watch } from 'rolldown';
import { pollGraph, watchMode } from './poll-files.ts';
import { parseSync } from 'rolldown/utils';
import { bindings, type Node } from './bindings.ts';
import { cssImports } from './css-imports.ts';
import { readZlibBlocks, zlibBlocks, type Platform } from './bundle.ts';
import { buildError, moduleConditions, NEXT_CLIENT_GLOBALS, NODE_PATH_MOCKS, nodeBuiltins, splitIife, STRICT_ORDER, type WebDeps, type WebIslandModule, withJs } from './islands.ts';
import { contextImports } from './context-imports.ts';
import { projectPaths } from './tsconfig-paths.ts';
import { nextClientOptions } from './next-client-options.ts';
import { sloppyGlobals } from './sloppy-cjs.ts';
import { contextIds } from './context-ids.ts';
import { nextFont } from './next-font.ts';
import { clientEnv, moduleRoot } from './next-config.ts';
import { nextImageLoader } from './next-image.ts';
import { staticImages } from './static-images.ts';
import { turbopackAliases, turbopackRules } from './turbopack-rules.ts';
import { appBabel } from './app-babel.ts';
import { reactCompiler } from './react-compiler.ts';
import { webServerActionStubs } from './server-actions.ts';
import { PACKAGE, packageImports } from './package-name.ts';
import { topLevelAwaitIds } from './dom.ts';
import { discoverNative, discoverNativeAndroid } from './native.ts';
import { resolvePackageDir } from './native-packages.ts';

const ISLAND_RUNTIME = fileURLToPath(new URL('../runtime/webview/island.js', import.meta.url));
// request bodies over the bridge (Android's shouldInterceptRequest has none, iOS's scheme tasks no Blob/File/stream
// ones), installed before the page's modules
const BODIES_RUNTIME = fileURLToPath(new URL('../runtime/webview/bodies.js', import.meta.url));
// the contexts' registry (React context from native islands: context-ids.ts)
const CONTEXTS_RUNTIME = fileURLToPath(new URL('../runtime/contexts.js', import.meta.url));
// next/link and next/image without Next's router and image optimizer, which the page does not have: an `a` (a tap on a
// link to an app path navigates the app) and the islands' `img`
const NEXT_LINK = fileURLToPath(new URL('../runtime/webview/next-link.js', import.meta.url));
const NEXT_IMAGE = fileURLToPath(new URL('../runtime/shims/next-image.js', import.meta.url));
// next-themes: the native islands' shim, whose context native provides (shims/next-themes.js)
const NEXT_THEMES = fileURLToPath(new URL('../runtime/shims/next-themes.js', import.meta.url));
// next/navigation: native's route and router (Next's own module throws without its app router mounted)
const NEXT_NAVIGATION = fileURLToPath(new URL('../runtime/webview/next-navigation.js', import.meta.url));
// a web island runs inside the app: `@next-native/core/platform` is the app's platform, and the page's root has the shell's
// `data-nn-platform`, so the ios:/android:/native: variants match as in the app (SPEC §10.0 item 3)
// (literal paths: bin/pack.mjs spells them .js in the installed package, which ships no .ts)
const PLATFORM_MODULE: Record<Platform, string> = {
  ios: fileURLToPath(new URL('../../modules/platform/ios.ts', import.meta.url)),
  android: fileURLToPath(new URL('../../modules/platform/android.ts', import.meta.url)),
};
// its server helper as it is (the alias above would read `…/platform/server` as a path below the platform's file)
const PLATFORM_SERVER = fileURLToPath(new URL('../../modules/platform/server.ts', import.meta.url));
const PDF_VIEWER = fileURLToPath(new URL('../runtime/webview/pdf-viewer.js', import.meta.url));
// Override only the named viewer. Resolve the real renderer from the importing app,
// including its browser mapping. A document-only import must not ship either PDF.js asset.
function androidPdf(): RolldownPlugin {
  const prefix = '\0nn-pdf:';
  return {
    name: 'nn-android-pdf-viewer',
    async resolveId(id, importer, extra) {
      if (id !== '@react-pdf/renderer' || !importer) return null;
      const real = await this.resolve(id, importer, { ...extra, skipSelf: true });
      if (!real || real.external) return real;
      // Turbopack aliases resolve first. Paths and browser mappings may also select
      // an app file, and npm can install a different package under this name.
      const dir = resolvePackageDir(id, path.dirname(importer));
      if (!dir || !real.id.startsWith(dir + path.sep)) return real;
      if (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).name !== id) return real;
      return prefix + real.id;
    },
    load(id) {
      if (!id.startsWith(prefix)) return null;
      const real = JSON.stringify(id.slice(prefix.length));
      return `export * from ${real};
        export { default } from ${real};
        import { BlobProvider } from ${real};
        import { pdfViewer } from ${JSON.stringify(PDF_VIEWER)};
        export const PDFViewer = /* @__PURE__ */ pdfViewer(BlobProvider);`;
    },
    generateBundle(_, bundle) {
      // A tree-shaken viewer can still appear in chunk.modules. Only emit files
      // if the bundled code actually contains the loader.
      if (!Object.values(bundle).some(c => c.type === 'chunk' && c.modules[PDF_VIEWER]
        && c.code.includes('/__nn/web/assets/pdf.min.mjs'))) return;
      const require = createRequire(import.meta.url);
      this.emitFile({ type: 'asset', fileName: ASSETS_DIR + '/pdf.LICENSE.txt', source: fs.readFileSync(require.resolve('pdfjs-dist/LICENSE')) });
      for (const name of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
        const source = fs.readFileSync(require.resolve('pdfjs-dist/legacy/build/' + name));
        this.emitFile({ type: 'asset', fileName: ASSETS_DIR + '/' + name, source });
      }
    },
  };
}

// Some Android IMEs replace a hardware down in a WebView with a 229 pair but
// pass on the real keyup. Let the default hook match that release once. Never
// synthesize document events, bypass the IME or infer a key from inserted text.
export function androidHotkeys(code: string): string {
  const down = 'const handleKeyDown = (event) => {', up = 'const handleKeyUp = (event) => {';
  const release = 'if (memoisedOptions?.keyup) listener(event, true);';
  if (!code.includes('function useHotkeys(') || !code.includes('const _keys =') || !code.includes(down) || !code.includes(up)
    || !code.includes(release)) return code;
  // A coded press owns its release even if the modifiers changed. Anonymous
  // downs have no key identity. Count them per target and expire each separately.
  // Match after the hook resets hasTriggeredRef in its keyup handler.
  return code.replace(down, `const nnCoded = new Set(), nnPending = new WeakMap();
    const nnRecover = memoisedOptions?.keydown === undefined && !memoisedOptions?.keyup
      && !_keys.includes("*") && !_keys.includes(memoisedOptions?.sequenceSplitKey ?? ">");
    function nnKey(event, up) {
      if (!nnRecover || !event.isTrusted || !event.target) return;
      const { code, target, timeStamp } = event;
      if (event.isComposing) nnPending.delete(target);
      if (up) {
        if (nnCoded.delete(code) || !/^(Key[A-Z]|Digit[0-9])$/.test(code)) return;
      } else {
        if (code) nnCoded.add(code);
        if (code || event.keyCode !== 229 || event.isComposing) return;
      }
      const times = nnPending.get(target) || [];
      while (times.length && timeStamp - times[0] >= 1000) times.shift();
      if (up) {
        if (!times.length || timeStamp < times[0]) return;
        times.shift();
        return true;
      }
      times.push(timeStamp);
      nnPending.set(target, times);
    }
    ${down}
    nnKey(event, false);`)
    .replace(release, 'if (memoisedOptions?.keyup || nnKey(event, true)) listener(event, true);');
}

const ENTRY = '\0nn-web-islands-entry';
const DEP = '\0nn-web-dep:'; // a package's exports that native islands give web islands, as an entry (split builds)
// the engines the page runs in: WKWebView of the app's iOS (minIOS 17), the Android System WebView (Chromium, updated
// by the Play Store: current versions on minSdk 29 devices)
const TARGET: Record<Platform, string[]> = { ios: ['es2022', 'safari17'], android: ['es2022', 'chrome111'] };
// the page's origin per platform (the shell's NNWebSchemeHandler / NNWebIslands.kt)
const PAGE_ORIGIN: Record<Platform, string> = { ios: 'nn-web://app', android: 'https://appassets.androidplatform.net' };
/** Dev's one script (an IIFE) has no `import.meta`: Rolldown writes `{}` for it once it has rewritten the asset URLs
 *  (a define of `import.meta.url` would come before and hide them), so its `{}.url` becomes islands.js's URL, a
 *  variable of the same length (the source map stays right). */
const metaUrl = (platform: Platform): RolldownPlugin => ({
  name: 'nn-web-islands-meta-url',
  renderChunk: (code) => (code.includes('{}.url') ? { code: code.replaceAll('{}.url', '$NNURL'), map: null } : null),
  outputOptions: (out) => ({ ...out, intro: `var $NNURL = ${JSON.stringify(`${PAGE_ORIGIN[platform]}/__nn/web/islands.js`)};` }),
});
/** Files a module finds by `new URL('./x-worker.js', import.meta.url)` with a literal name (a worker or wasm beside
 *  the module, or a package's file: `new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url)`): copied as they
 *  are to `web/assets/` (Rolldown's resolveNewUrlToAsset, as Turbopack copies them to static/media) and the URL
 *  rewritten to the copy; the shell serves them as the page's other files. A template (templateUrls) becomes literals
 *  first; a literal against a variable holding import.meta.url (metaVarBases) gets import.meta.url itself, as
 *  Turbopack follows both (LIMITS). */
export const ASSETS_DIR = 'assets';

const TEMPLATE_URL = /new\s+URL\s*\(\s*`(\.\.?\/[^`]*)`\s*,\s*import\.meta\.url\s*\)/g;
const NOT_ASSET = /\.(?:[cm]?tsx?|jsx|map)$/;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const META_VAR = /\b(?:const|let|var)\s+([\w$]+)\s*=\s*import\.meta\.url\b/g;
/** `const base = import.meta.url; … new URL('./v.txt', base)`: Turbopack follows the variable; here such a base
 *  becomes `import.meta.url` where `base` resolves to that one binding (scope by scope; a binding shadowing it, or an
 *  assignment to it, leaves the URL as it is). A literal only: a template against the variable (maplibre-gl 6's
 *  `new URL(`./${t}`, e)`) would ship every file of its folder (maplibre's dist: 5.5 MB of builds no lookup of the
 *  app's names, and it fails in Chrome too), so it is left as it is and `check` names it (LIMITS). */
function metaVarBases(code: string, id: string): string {
  const names = new Set([...code.matchAll(META_VAR)].map((m) => m[1]).filter((name) =>
    new RegExp(`new\\s+URL\\s*\\(\\s*(?:'[^'\\n]*'|"[^"\\n]*"|\`[^\`$]*\`)\\s*,\\s*${escapeRe(name)}\\s*\\)`).test(code)));
  if (!names.size) return code; // (no such URL: not parsed; a 1 MB module's AST costs 0.3-0.9 s)
  let program: Node;
  try { program = parseSync(id.replace(/\?.*$/, '').replace(/\.(mjs|cjs|js)$/, '.jsx'), code).program as unknown as Node; } catch { return code; }
  const uses: Node[] = [];
  const { resolve, assigns } = bindings(program, names, (n) => {
    if (n.type !== 'NewExpression') return;
    const [u, base] = n.arguments as Node[];
    if ((n.callee as Node).type === 'Identifier' && (n.callee as Node).name === 'URL' && base?.type === 'Identifier' && names.has(base.name as string)
      && ((u.type === 'Literal' && typeof u.value === 'string') || (u.type === 'TemplateLiteral' && !(u.expressions as Node[]).length))) uses.push(base);
  });
  const moved = new Set(assigns.map(resolve));
  let out = code;
  for (const use of uses.sort((a, b) => b.start - a.start)) {
    const b = resolve(use);
    if (b?.init && code.slice(b.init.start, b.init.end) === 'import.meta.url' && !moved.has(b))
      out = out.slice(0, use.start) + 'import.meta.url' + out.slice(use.end);
  }
  return out;
}
/** `new URL(`./${name}-worker.mjs`, import.meta.url)`, a name known at run time: Turbopack ships every file of the
 *  folder the template matches (static/media) and resolves to one of them; here each match (sources and dotfiles
 *  aside, as Turbopack: no `.env.local`; at most 50) becomes a literal `new URL` the asset rule ships, picked by the
 *  name at run time; a name with no file resolves as before. */
const templateUrls = (): RolldownPlugin => ({
  name: 'nn-web-islands-template-urls',
  transform: {
    filter: { code: /new\s+URL\s*\(\s*`\.\.?\/[^`]*\$\{|=\s*import\.meta\.url\b/ },
    handler(source, id) {
      const code = metaVarBases(source, id);
      const out = code.replace(TEMPLATE_URL, (all, tpl: string) => {
        const parts = tpl.split(/\$\{[^{}`]*\}/);
        if (parts.length < 2 || tpl.split('${').length !== parts.length) return all; // nested braces: left as it is
        const slash = parts[0].lastIndexOf('/'), prefix = parts[0].slice(0, slash + 1), dir = path.resolve(path.dirname(id), prefix);
        const name = new RegExp(`^${[parts[0].slice(slash + 1), ...parts.slice(1)].map(escapeRe).join('[^/]*')}$`);
        let files: string[];
        try { files = fs.readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile() && !f.name.startsWith('.') && name.test(f.name) && !NOT_ASSET.test(f.name)).map((f) => prefix + f.name); } catch { return all; }
        if (!files.length || files.length > 50) return all;
        return `((u) => ({ ${files.map((f) => `${JSON.stringify(f)}: () => new URL(${JSON.stringify(f)}, import.meta.url)`).join(', ')} })[u]?.() ?? new URL(u, import.meta.url))(\`${tpl}\`)`;
      });
      return out === source ? null : { code: out, map: null };
    },
  },
});

// The island's container is the page; html/body get the app's root classes at mount, minus their box.
const indexHtml = (platform: Platform, split: boolean) => `<!doctype html>
<html data-nn-platform="${platform}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<link rel="stylesheet" href="/__nn/web/islands.css">
<style id="nn-page">html,body{margin:0!important;padding:0!important;min-height:0!important;height:auto!important;background:transparent!important;
-webkit-text-size-adjust:100%;-webkit-tap-highlight-color:transparent;-webkit-touch-callout:none;-webkit-user-select:none;user-select:none}
#nn-island{display:flow-root}</style>
</head><body><div id="nn-island"></div><script${split ? ' type="module"' : ''} src="islands.js"></script></body></html>
`;

export interface WebIslandsOptions {
  projectDir: string; outDir: string; mode: 'release' | 'dev'; modules: WebIslandModule[]; css: string;
  /** the shell the page runs in (default `ios`) */
  platform?: Platform;
  /** `process.env.NEXT_PUBLIC_*` & next.config `env` (next-config.ts clientEnv; resolved when absent) */
  env?: Record<string, string>;
  /** what native islands and server children put into web islands (islands.ts WebDeps): evaluated on first use */
  deps?: WebDeps;
  /** where Server Action keys start (next-config.ts moduleRoot; resolved when absent) */
  moduleRoot?: string;
  /** Inspect client asset references before the web-only chunks are packed. */
  onReleaseChunks?: (code: string[]) => void;
}

/** The page's CSS: the chunks in cascade order, relative urls made absolute (`../media/x.woff2` of a chunk), and the
 *  viewport units in declarations made the app screen's (`viewportUnits`). */
export function webIslandsCss(chunks: { href: string; css: string }[]): string {
  return chunks.map(({ href, css }) => viewportUnits(css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (match, quote: string, url: string) => {
    if (/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(url)) return match;
    // Inlined remote sheets still resolve both relative and root-relative assets on their own origin.
    if (/^https?:\/\//i.test(href) && !href.includes('/_next/static/')) return `url(${quote}${new URL(url, href).href}${quote})`;
    if (url.startsWith('/')) return match;
    const absolute = new URL(url, new URL(href, 'http://app'));
    return `url(${quote}${absolute.pathname}${absolute.search}${absolute.hash}${quote})`;
  }))).join('\n');
}

const UNIT: Record<string, string> = {
  h: 'var(--nn-vh, 1vh)', w: 'var(--nn-vw, 1vw)',
  min: 'min(var(--nn-vw, 1vw), var(--nn-vh, 1vh))', max: 'max(var(--nn-vw, 1vw), var(--nn-vh, 1vh))',
};

/**
 * `vh`, `vw`, `vmin`, `vmax` (and their `s` / `l` / `d` forms) in declaration values as `calc(var(--nn-vh, 1vh) * N)`
 * etc. A web island's page is as wide as the island's box and as tall as its content, so its own viewport is the box:
 * `min-h-[calc(100svh-15rem)]` there grew with the box it made (shadcn-admin's invoice preview: the island ~1 000 000 px
 * tall on iOS, its page blank below 1 141 px on Android; corpus-depth), a `w-[50vw]` took half the island. The page's
 * runtime (viewport.js) sets `--nn-vw` / `--nn-vh` from the app screen's viewport, as `window.innerWidth` / `innerHeight`.
 * Selectors (`.min-h-\[100svh\]`) and at-rule preludes keep theirs: only text between `{`/`;` and `;`/`}` changes.
 */
export function viewportUnits(css: string): string {
  if (!/\d[sld]?v(?:h|w|min|max)/i.test(css)) return css;
  return css.replace(/([{;])([^{};]*)(?=[;}])/g, (m, open: string, decl: string) =>
    !decl.includes(':') || !/\d[sld]?v(?:h|w|min|max)/i.test(decl) ? m
      : open + decl.replace(/(^|[\s:,(*/+])(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)[sld]?v(h|w|min|max)\b/gi,
        (_, before: string, n: string, unit: string) => `${before}calc(${UNIT[unit.toLowerCase()]} * ${n})`));
}

// the runtimes' own modules (iOS NNSplash, NNUpdatesModule, NNGlimmBand; Android js/NNIslands.kt's)
const RUNTIME_MODULES = ['Splash', 'Updates', 'Glimm'];

/**
 * The native modules the page's code names: those of the app (its packages', the framework's, its own) and the
 * runtime's whose name is a string literal in a chunk (a module's web build calls `__nnModules.call("SecureStore", …)`,
 * the app `callNative("Acme", …)`). The shells answer the page's module calls for these only (manifest `web.native`,
 * islands.ts webManifest): a script that gets into a web island that never uses SecureStore cannot read it
 * (antigravity-security H4).
 */
export async function webNativeModules(projectDir: string, platform: Platform, code: string[]): Promise<string[]> {
  const names = new Set([...(await (platform === 'android' ? discoverNativeAndroid(projectDir) : discoverNative(projectDir))).modules.map((m) => m.name), ...RUNTIME_MODULES]);
  const literal = new RegExp(`(["'\`])(${[...names].map((n) => n.replace(/[^\w]/g, '\\$&')).join('|')})\\1`, 'g'); // (one pass a chunk)
  const named = new Set<string>();
  for (const c of code) for (const m of c.matchAll(literal)) named.add(m[2]);
  return [...named].sort();
}

/**
 * Writes `<outDir>/web/{index.html,islands.js,islands.css}` and, in release, `web/islands.pack` (the modules' chunks,
 * packChunks) and `web/islands-manifest.json`; returns the size of the page's JavaScript and, in release, the native
 * modules its code names (webNativeModules).
 */
export async function buildWebIslands(o: WebIslandsOptions): Promise<{ bytes: number; ms: number; native?: string[] }> {
  const t0 = performance.now();
  const split = o.mode === 'release';
  const { options, file, keys } = prepare({ ...o, env: o.env ?? await clientEnv(o.projectDir, o.mode), moduleRoot: o.moduleRoot ?? await moduleRoot(o.projectDir, o.mode) }, split);
  const dir = path.dirname(file);
  for (const f of ['islands', 'islands-manifest.json', 'islands.pack', 'islands.index', ASSETS_DIR]) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  const out = await build({ ...options, write: true }).catch(error => {
    if (split || !splitIife(error)) throw error;
    return build({ ...options, write: true, treeshake: false });
  });
  if (!split) return { bytes: fs.statSync(file).size, ms: performance.now() - t0 };
  const chunks = new Map(out.output.filter((c): c is OutputChunk => c.type === 'chunk').map((c) => [c.fileName, c]));
  const m = manifest(chunks, keys);
  fs.writeFileSync(path.join(dir, 'islands-manifest.json'), JSON.stringify(m));
  const bytes = [...chunks.keys()].reduce((n, f) => n + fs.statSync(path.join(dir, f)).size, 0);
  // every chunk of islands/: the manifest's and those islands.js imports itself (shared with the modules)
  const code = [...chunks.values()].map((c) => c.code);
  o.onReleaseChunks?.(code);
  const native = await webNativeModules(o.projectDir, o.platform ?? 'ios', code);
  packChunks(dir, [...chunks.keys()].filter((f) => f.startsWith('islands/')).map((f) => f.slice('islands/'.length)));
  return { bytes, ms: performance.now() - t0, native };
}

/**
 * The chunks of `web/islands/` as one file: thousands of small files cost the app their per-file compression and, on
 * iOS, a 4 KB block each (shadcn-v4: 3,667 files, iOS .app +18 %, APK +6 %; web-island-bundles §9.1).
 * `web/islands.pack` is their bytes one after the other in zlib blocks of 64 KiB (bundle.ts zlibBlocks, the format of
 * Android's `.rscz`: stored as is in the APK and the .app, one block read per chunk), `web/islands.index` a line
 * `<name>\t<offset>\t<length>` per chunk. The shells serve `/__nn/web/islands/<name>` from it (iOS NNWebPack, Android
 * NNWebIslands.pack): the page's URLs and its module graph stay as Rolldown wrote them.
 */
export function packChunks(dir: string, names: string[]): void {
  const parts: Buffer[] = [], index: string[] = [];
  let at = 0;
  for (const name of names) {
    const data = fs.readFileSync(path.join(dir, 'islands', name));
    parts.push(data);
    index.push(`${name}\t${at}\t${data.length}\n`);
    at += data.length;
  }
  fs.writeFileSync(path.join(dir, 'islands.pack'), zlibBlocks(Buffer.concat(parts)));
  fs.writeFileSync(path.join(dir, 'islands.index'), index.join(''));
  fs.rmSync(path.join(dir, 'islands'), { recursive: true, force: true });
}

/** The chunks of a `web/islands.pack` by name (tests, tools). */
export function readPack(dir: string): Map<string, Buffer> {
  const data = readZlibBlocks(fs.readFileSync(path.join(dir, 'islands.pack')));
  return new Map(fs.readFileSync(path.join(dir, 'islands.index'), 'utf8').split('\n').filter(Boolean).map((line) => {
    const [name, at, length] = line.split('\t');
    return [name, data.subarray(Number(at), Number(at) + Number(length))];
  }));
}

/**
 * `islands-manifest.json`: the chunks of web/islands/ the page's own script (islands.js: React DOM, the runtime) does not
 * have, each [name, the indexes of the chunks it imports], and module key -> its entry chunk's index; island.js
 * import()s an entry's chunks all at once (dependencies first) on its first use.
 */
function manifest(chunks: Map<string, OutputChunk>, keys: string[]): { files: [string, number[]][]; islands: Record<string, number> } {
  const page = new Set<string>();
  const visit = (file: string) => { if (!page.has(file)) { page.add(file); chunks.get(file)?.imports.forEach(visit); } };
  visit('islands.js');
  const own = [...chunks.keys()].filter((f) => !page.has(f));
  const index = new Map(own.map((f, i) => [f, i]));
  const files = own.map((f): [string, number[]] => [f.slice('islands/'.length), chunks.get(f)!.imports.flatMap((d) => index.get(d) ?? [])]);
  const islands: Record<string, number> = {};
  for (const c of chunks.values()) if (c.isEntry && c.name !== 'islands' && index.has(c.fileName)) islands[keys[Number(c.name.slice(1))]] = index.get(c.fileName)!;
  return { files, islands };
}

/**
 * Dev: builds the page, then again whenever one of its modules changes (the islands' dev engine does not see them:
 * it bundles their proxies). `onBuild` follows every build, the first included.
 */
export function watchWebIslands(o: WebIslandsOptions, onBuild: (r: { ok: boolean; ms: number; error?: string; changed?: string[] }) => void): { close(): Promise<void> } {
  // a module with a top-level await fails the classic script (an IIFE): the page is then one ES module script, as in release
  let stopped = false;
  let stop = () => {};
  let current: Promise<void>;
  const saved = new Set<string>();
  const begin = async (esm: boolean, keep = false): Promise<void> => {
    const [env, root] = await Promise.all([clientEnv(o.projectDir, o.mode), o.moduleRoot ?? moduleRoot(o.projectDir, o.mode)]);
    if (stopped) return;
    const { options, roots } = prepare({ ...o, env, moduleRoot: root }, false, esm);
    // Keep the previous graph on errors so fixing an import still rebuilds.
    let importers = new Map<string, string[]>();
    const graph: RolldownPlugin = {
      name: 'nn-web-islands-graph',
      buildEnd(error) {
        if (!error) importers = new Map();
        for (const id of this.getModuleIds()) {
          const info = this.getModuleInfo(id);
          if (info) importers.set(id, [...info.importers, ...info.dynamicImporters]);
        }
      },
    };
    const input = { ...options, ...(keep ? { treeshake: false as const } : {}), plugins: [...options.plugins, graph] };
    const report = (ms: number, files: string[], error?: unknown) => {
      if (stopped) return;
      if (error && !esm && ((!keep && splitIife(error)) || topLevelAwaitIds(error).length)) {
        const module = !splitIife(error);
        current = current.then(async () => { await stop(); if (!stopped) await begin(module, keep || !module); });
      } else if (error) onBuild({ ok: false, ms: 0, error: buildError(error) });
      else onBuild({ ok: true, ms, changed: files.length ? reachedKeys(files, importers, roots) : undefined });
    };
    if (watchMode() === 'events') {
      const watcher = watch(input);
      stop = () => watcher.close();
      watcher.on('change', id => void saved.add(id));
      watcher.on('event', e => {
        if (e.code !== 'BUNDLE_END' && e.code !== 'ERROR') return;
        const files = [...saved];
        saved.clear();
        void e.result?.close();
        if (e.code === 'ERROR') report(0, files, e.error);
        else report(e.duration, files);
      });
      return;
    }

    // Web islands always reload a page. Watch the exact graph in the shared
    // snapshot instead of running a second Rolldown polling thread.
    const inputs = pollGraph(o.projectDir, roots.keys(), changes => {
      if (stopped) return;
      const queued = saved.size > 0;
      for (const f of changes) saved.add(f);
      if (!queued) current = current.then(rebuild);
    });
    stop = inputs.stop;
    const track: RolldownPlugin = {
      name: 'nn-web-watch',
      load: { order: 'pre', handler(id) { inputs.add(id); } },
    };
    const rebuild = async () => {
      if (stopped) return;
      const files = [...saved];
      saved.clear();
      const start = performance.now();
      let error: unknown;
      try { await build({ ...input, plugins: [track, ...input.plugins], write: true }); } catch (e) { error = e; }
      if (stopped) return;
      if (!error) inputs.retain(new Set([...roots.keys(), ...importers.keys()]));
      report(performance.now() - start, files, error);
    };
    await rebuild();
  };
  current = begin(false);
  return { close: async () => { stopped = true; await current; await stop(); } };
}

/** The module keys of the page (`roots`: file -> key) that import the saved files, directly or not; undefined when one
 *  is no module of the page or reaches its entry other than through a key. */
export function reachedKeys(saved: string[], importers: Map<string, string[]>, roots: Map<string, string>): string[] | undefined {
  const keys = new Set<string>(), seen = new Set<string>();
  for (const queue = [...saved]; queue.length;) {
    const id = queue.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const up = importers.get(id);
    if (!up) return undefined;
    const key = roots.get(id);
    if (key) keys.add(key);
    else if (up.includes(ENTRY)) return undefined;
    queue.push(...up.filter((i) => i !== ENTRY));
  }
  return [...keys].sort();
}

/**
 * Writes index.html and islands.css; the Rolldown options of islands.js. `split`: islands.js is the page's runtime only
 * and every module key an entry `islands/i<n>.js` (`keys[n]`); else one script holds them all.
 */
function prepare(o: WebIslandsOptions, split = false, esm = split): { options: InputOptions & { output: OutputOptions; plugins: (RolldownPlugin | Promise<RolldownPlugin | null>)[] }; file: string; keys: string[]; roots: Map<string, string> } {
  const dev = o.mode === 'dev';
  const dir = path.join(o.outDir, 'web');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'islands.css'), o.css);
  const platform = o.platform ?? 'ios';
  fs.writeFileSync(path.join(dir, 'index.html'), indexHtml(platform, esm));
  // the components native islands and server children give web islands: an app module evaluates when first rendered
  // (Rolldown wraps a require()d ES module in an initializer); a package's, by name (an icon of lucide-react's index)
  const own = new Set(o.modules.map((m) => m.key));
  const deps = Object.entries(o.deps?.deps ?? {}).filter(([key]) => !own.has(key));
  const packages = deps.filter(([, d]) => d.file.includes(`${path.sep}node_modules${path.sep}`) || !path.isAbsolute(d.file));
  const lazy = [...Object.entries(o.deps?.client ?? {}), ...deps.filter((d) => !packages.includes(d)).map(([key, d]) => [key, d.file] as const)]
    .filter(([key], i, all) => !own.has(key) && all.findIndex(([k]) => k === key) === i);
  const keys = [...o.modules.map((m) => m.key), ...packages.map(([key]) => key), ...lazy.map(([key]) => key)];
  const input = !split ? ENTRY : {
    islands: ENTRY,
    ...Object.fromEntries([...o.modules.map((m) => m.file), ...packages.map((_, i) => DEP + i), ...lazy.map(([, file]) => file)].map((id, n) => [`i${n}`, id])),
  };
  const entryCode = split ? [
    `import ${JSON.stringify(CONTEXTS_RUNTIME)};`,
    `import { connectBodies } from ${JSON.stringify(BODIES_RUNTIME)};`,
    `import { startWebIslands } from ${JSON.stringify(ISLAND_RUNTIME)};`,
    'startWebIslands({}, connectBodies, "islands-manifest.json");',
  ].join('\n') : [
    `import ${JSON.stringify(CONTEXTS_RUNTIME)};`, // before any module creates a context (context-ids.ts)
    `import { connectBodies } from ${JSON.stringify(BODIES_RUNTIME)};`,
    `import { startWebIslands } from ${JSON.stringify(ISLAND_RUNTIME)};`,
    ...o.modules.map((m, i) => `import * as w${i} from ${JSON.stringify(m.file)};`),
    ...packages.map(([, d], i) => `import { ${d.exports.map((n, j) => `${n === 'default' ? 'default' : n} as p${i}_${j}`).join(', ')} } from ${JSON.stringify(d.file)};`),
    'const once = (load, m) => () => (m ??= load());',
    `startWebIslands({ ${[...o.modules.map((m, i) => `${JSON.stringify(m.key)}: () => w${i}`),
      ...packages.map(([key, d], i) => `${JSON.stringify(key)}: () => ({ ${d.exports.map((n, j) => `${JSON.stringify(n)}: p${i}_${j}`).join(', ')} })`),
      ...lazy.map(([key, file]) => `${JSON.stringify(key)}: once(() => require(${JSON.stringify(file)}))`)].join(', ')} }, connectBodies);`,
  ].join('\n');
  const locals = new Map(Object.entries(o.deps?.locals ?? {}));
  const entry: RolldownPlugin = {
    name: 'nn-web-islands-entry',
    resolveId: (id) => (id === ENTRY || id.startsWith(DEP) ? id : null),
    load(id) {
      if (id === ENTRY) return entryCode;
      if (!id.startsWith(DEP)) return null;
      const [, d] = packages[Number(id.slice(DEP.length))];
      return `export { ${d.exports.join(', ')} } from ${JSON.stringify(d.file)};`;
    },
    // a module's own components that a native island renders into a web island, exported for the page (islands.ts webTags)
    transform(code, id) {
      if (platform === 'android' && /[/\\]node_modules[/\\]react-hotkeys-hook[/\\]packages[/\\]react-hotkeys-hook[/\\]dist[/\\]index\.js$/.test(id)) {
        const patched = androidHotkeys(code);
        if (patched !== code) return { code: patched, map: null };
      }
      // Firebase Auth eagerly awaits its popup resolver on mobile, even for password sign-in.
      // gapi.iframes throws on nn-web: before settling the loader. Reject just that request
      // through Auth's normal error path. Leave reCAPTCHA and app-owned scripts untouched.
      if (platform === 'ios' && /[/\\]@firebase[/\\]auth[/\\]/.test(id) && code.includes('function _createError(')) {
        const loader = '_loadJS(`${_gapiScriptUrl()}?onload=${cbName}`)';
        if (code.includes(loader)) {
          if (dev) console.warn('next-native: Firebase Auth popup and redirect sign-in require an HTTP(S) origin. The iOS web island rejects the Google iframe loader. Password sign-in can continue.');
          return { code: code.replace(loader, 'Promise.reject(_createError("operation-not-supported-in-this-environment"))'), map: null };
        }
      }
      const names = locals.get(id);
      // appended below the module: its lines stay, so no map change (`map: null`: no SOURCEMAP_BROKEN in dev)
      return names ? { code: `${code}\nexport { ${names.map((n) => `${n} as __nnLocal$${n}`).join(', ')} };\n`, map: null } : null;
    },
  };
  const app = createRequire(path.join(o.projectDir, 'package.json'));
  const packageDir = (name: string) => path.dirname(app.resolve(`${name}/package.json`));
  const file = path.join(dir, 'islands.js');
  const options = {
    input,
    cwd: o.projectDir,
    platform: 'browser',
    plugins: [entry, templateUrls(), turbopackAliases(o.projectDir, o.mode), ...(platform === 'android' ? [androidPdf()] : []), packageImports(), nextClientOptions(o.projectDir, o.mode), webServerActionStubs(o.moduleRoot), nodeBuiltins(o.projectDir), nextFont(o.projectDir), nextImageLoader(o.projectDir, o.mode), contextImports(), turbopackRules(o.projectDir, o.mode), staticImages(o.projectDir, o.mode), reactCompiler(o.projectDir, o.mode, false), appBabel(o.projectDir, o.mode), contextIds(o.projectDir, true), cssImports(o.projectDir, o.mode), projectPaths(o.projectDir), sloppyGlobals(), ...(split ? [] : [metaUrl(platform)])],
    resolve: { alias: { react: packageDir('react'), 'react-dom': packageDir('react-dom'), [`${PACKAGE}/platform/server`]: PLATFORM_SERVER, [`${PACKAGE}/platform`]: PLATFORM_MODULE[platform],
      'next-themes': NEXT_THEMES, ...withJs({ 'next/link': NEXT_LINK, 'next/image': NEXT_IMAGE, 'next/navigation': NEXT_NAVIGATION }) }, conditionNames: moduleConditions(dev) }, // as Next's client build, import / require per import kind (islands.ts)
    transform: {
      target: TARGET[platform],
      jsx: { runtime: 'automatic', development: dev },
      // as in Next's browser builds, `process.env.X` not inlined is undefined (WebKit has no `process`: Next's own
      // client modules read process.env.__NEXT_* when they load)
      define: { 'process.env': '{}', ...o.env, 'process.env.NODE_ENV': JSON.stringify(dev ? 'development' : 'production'), ...NODE_PATH_MOCKS, ...NEXT_CLIENT_GLOBALS },
    },
    experimental: { resolveNewUrlToAsset: true },
    checks: { moduleLevelDirective: false, bundlerTimings: false }, // no plugin timings report (islands.ts)
    moduleTypes: { '.js': 'jsx' }, // JSX in .js files, as Next compiles them (islands.ts)
    onLog: (level, log, handler) => { if (log.code === 'UNRESOLVED_IMPORT') handler('error', log); else if (level === 'warn' && !(log.code === 'EMPTY_IMPORT_META' && !split)) handler(level, log); },
    // modules evaluate in ES order, as Turbopack's: Rolldown's lazy `init_*` wrappers otherwise run a module before an
    // import cycle's other module defined its init (Edge's page threw `init_workspace_store is not a function`, so no
    // web island mounted; islands.ts STRICT_ORDER)
    output: split
      ? { dir, format: 'esm', minify: true, strictExecutionOrder: STRICT_ORDER, entryFileNames: (c) => (c.name === 'islands' ? 'islands.js' : 'islands/[name].js'), chunkFileNames: 'islands/[name]-[hash].js', assetFileNames: `${ASSETS_DIR}/[name]-[hash][extname]` }
      // dev: `islands.js.map` (no sourceMappingURL comment), for the dev overlay's frames (cli/dev/stack-frames.ts)
      : { file, format: esm ? 'esm' : 'iife', minify: !dev, codeSplitting: false, strictExecutionOrder: STRICT_ORDER, assetFileNames: `${ASSETS_DIR}/[name]-[hash][extname]`, ...(dev ? { sourcemap: 'hidden' as const } : {}) },
  } satisfies InputOptions & { output: OutputOptions };
  // the files of the page's module keys (as the entry imports them: islands, then lazily required modules)
  const roots = new Map<string, string>([...o.modules.map((m) => [m.file, m.key] as const), ...lazy.map(([key, file]) => [file, key] as const)]);
  return { options, file, keys, roots };
}
