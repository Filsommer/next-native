import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';
import { reactCompilerNote, type BasePath, type Compiler, type IslandsResult, type Manifest, type WebDeps, type WebIslandModule } from '../compiler.ts';
import { devAppDir, devAppKey, pkgDir, type Project } from '../project.ts';
import { log } from '../util/log.ts';
import { isPortOpen } from '../util/net.ts';
import { DevTools } from './devtools.ts';
import { within } from './contain.ts';
import { copyElement } from './copy-element.ts';
import { openInEditor } from './editor.ts';
import { AgentError, DeviceHub } from './hub.ts';
import { LogBuffer } from './logs.ts';
import { StackFrames } from './stack-frames.ts';
import { fetchRemote, fontFormat, remoteCacheDir } from '../../compiler/remote-css.ts';
import { pollFiles, watchMode } from '../../compiler/poll-files.ts';
import { islandsManifest } from '../../compiler/islands-manifest.ts';
import { appFetch, moduleRoot } from '../../compiler/next-config.ts';
import { RECORD_FILE, recordLogLine } from '../../compiler/web-islands-record.ts';
import type { IslandsBytecode } from './islands-bytecode.ts';
import type { WarmedPayload } from '../next.ts';
import { DevStyles, publicFonts, remoteFonts } from './styles.ts';
import { acceptUpgrade, type WebSocketConnection } from './ws.ts';

export interface CompanionOptions {
  project: Project;
  /** `next dev` origin as seen from this machine. */
  nextOrigin: string;
  compiler: Pick<Compiler, 'convertStyles' | 'cssHrefs' | 'buildIslands' | 'buildModuleMap' | 'buildRouting' | 'readServerReferences' | 'watchWebIslands' | 'webIslandsCss'>
    & Partial<Pick<Compiler, 'devLoadableCssHrefs' | 'woff2ToTtf' | 'imageConfig' | 'presentationDefaults' | 'routePresentations' | 'staleTimes' | 'cacheComponents' | 'basePath'>>;
  /** The port to listen on; when it is taken, the next free one (up to +20) unless `exactPort`. */
  port: number;
  exactPort?: boolean;
  islandsFile: string;
  verbose?: boolean;
  /** The session's log (shared by every companion of a `dev ios android` session); a new one by default. */
  logs?: LogBuffer;
  /**
   * `dev --device`: phones reach the companion over the LAN. Other machines may then load the dev bundle and attach to
   * /__nn/ws, each request with the session's token (`?token=<token>` or an `X-NN-Token` header; the CLI passes it
   * inside NN_COMPANION). Without it, only this Mac's loopback may connect (simulators share it). Agent, log, status,
   * inspector and DevTools routes are always loopback-only.
   */
  lan?: { token: string; host?: string };
  /**
   * The shells this session serves (default `ios`). `android` (`next-native dev android`): the islands resolve the
   * `android` condition and `@next-native/core/platform` is 'android', the manifest names the applicationId, and fonts are
   * served as TTF on request (`/__nn/fonts/<file>?format=ttf`: Android's Font.Builder rejects WOFF2).
   */
  platform?: 'ios' | 'android';
  /**
   * A JavaScript debugger to list as a DevTools target and bridge at `/devtools/js` (`dev android`: Hermes's CDP agent,
   * one JSON message per line on a local TCP port that `adb forward` connects to the device).
   */
  jsDebugger?: { port: number; title: string };
  /** Tests: where the inspector's "Copy for AI" goes instead of the clipboard. */
  clipboard?: (text: string) => Promise<void>;
  /** `dev android`: the islands as Hermes bytecode for shells whose engine matches (islands-bytecode.ts), until a
   *  debugger attaches (`/devtools/js`: the session serves the source from then on). */
  islandsBytecode?: IslandsBytecode;
  /** The CLI's warm-up payload of the initial route (next.ts `firstPayload`): the style table's first read of it. */
  firstPayload?: Promise<WarmedPayload | null>;
  /** `next-native go`: what the Go app asks first (`GET /__nn/go`: the session's servers, the app's runtime config and
   *  what needs a dev build), and the page a phone's camera app opens from the terminal's QR code (`GET /`). */
  go?: { info: () => object; page: () => string };
}

export interface Companion {
  origin: string;
  hub: DeviceHub;
  styles: DevStyles;
  /** Device log messages and (fed by `dev`) next dev output, for agents. */
  logs: LogBuffer;
  /** First islands build (watch mode keeps rebuilding afterwards). */
  islands: Promise<IslandsResult>;
  close(): Promise<void>;
}

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => Promise<void> | void;

// A build may finish while the simulator is still booting. The count is app sockets, not devices found.
function recipients(count: number): string {
  return count ? ` → ${count} connected app${count === 1 ? '' : 's'}` : ' · waiting for an app to connect';
}

/**
 * The next-native companion server (SPEC §4.5, §4.10): serves the dev bundle under /__nn/,
 * pushes `styles` / `islands` messages to connected shells over /__nn/ws and relays agent
 * requests to them.
 */
export async function startCompanion(o: CompanionOptions): Promise<Companion> {
  const p = o.project;
  const hub = new DeviceHub();
  // next.config basePath: next dev serves routes and its HMR socket below it; the shells request routes below it
  // (NNBasePath, set from the manifest)
  const base = (o.compiler.basePath?.(p.dir, 'dev') ?? Promise.resolve(null)).catch(() => null);
  const styles = new DevStyles(o.nextOrigin, o.compiler, base, p.dir, o.verbose);
  styles.seed = o.firstPayload ?? null;

  const logs = o.logs ?? new LogBuffer();
  const platform = o.platform ?? 'ios';
  hub.on('log', (d, level, msg) => logs.push({ source: 'device', device: d.device ?? d.id, platform, level, msg }));
  // island-safety-net: a client component that fell back to a web island on the device is recorded in
  // next-native.web-islands.json (the islands build restarts on it: a web island from the start, release builds too)
  hub.on('log', (_d, level, msg) => {
    if (level !== 'warn' || !msg.includes('; safety net: ')) return;
    moduleRoot(p.dir, 'dev').then((root) => {
      const entry = recordLogLine(p.dir, root, msg, platform);
      if (entry) log.step(`recorded ${entry} in ${RECORD_FILE}: it renders as a web island from the next islands build (commit the file)`);
    }).catch((e) => log.warn(`${RECORD_FILE}: ${(e as Error).message}`));
  });

  // Inspector (SPEC §13): Chrome DevTools sessions, and "Open in editor" from the in-app panel
  const version = (JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')) as { version: string }).version;
  const devtools = new DevTools({ hub, nextOrigin: o.nextOrigin, sheets: () => styles.sheets(), version });
  const openEditor = async (loc: { file: string; line?: number; column?: number }) => {
    const cmd = await openInEditor(p.dir, loc, p.config.inspector?.editor);
    log.step(`opened ${loc.file}:${loc.line ?? 1}:${loc.column ?? 1} with ${path.basename(cmd.command)} (${cmd.via})`);
    return cmd;
  };
  hub.on('inspector', (device, e) => {
    if (e.type === 'open-editor') openEditor(e).catch((err) => log.warn(`open in editor: ${(err as Error).message}`));
    if (e.type === 'copy-element') {
      copyElement({ hub, device, nodeId: e.nodeId, projectDir: p.dir, clipboard: o.clipboard }).then(() => {
        log.step('copied a prompt about the selected element to the clipboard (paste it to your agent)');
        return {};
      }, (err) => {
        log.warn(`copy for AI: ${(err as Error).message}`);
        return { error: (err as Error).message };
      }).then((copied) => hub.call('inspector', { copied }, device.id)).catch(() => {}); // (the app left meanwhile)
    }
  });

  // An app without client components or instrumentation has no islands.js. The watcher keeps
  // the last known module list when a rebuild does not report one.
  let islandsStatus: { ok: boolean; ms: number; error?: string; modules?: string[] } | null = null;
  const stackFrames = new StackFrames({ projectDir: p.dir, islandsFile: o.islandsFile, nextOrigin: o.nextOrigin });
  // the web islands as the DOM scan found them (before the first bundle), then the bundle's (kept up to date by it)
  let scanned: Pick<IslandsResult, 'web' | 'webDeps'> | undefined;
  let bundled: IslandsResult | undefined;
  // a session starting from the last session's islands bundle builds them again only after the first shell's bundle
  // check (its style table is the check's last answer), or a minute: the build holds this process meanwhile
  let checked = () => {};
  const firstCheck = new Promise<void>((r) => { checked = r; setTimeout(r, 60_000).unref(); });
  // the first build's modules so far (the shells' progress line: `patient`)
  const startedAt = Date.now();
  const parsed = new Set<string>();
  const built = o.compiler.buildIslands({
    onModule: (id) => { if (!islandsStatus) parsed.add(id); },
    startAfter: firstCheck,
    projectDir: p.dir,
    outFile: o.islandsFile,
    mode: 'dev',
    ...(o.platform === 'android' ? { platform: 'android' as const } : {}),
    watch: true,
    onRebuild: (r) => {
      islandsStatus = { ...r, modules: r.modules ?? islandsStatus?.modules };
      void syncWeb(); // a restarted build may have other web islands
      if (r.ok) { warmBytecode(); return log.step(`islands rebuilt in ${Math.round(r.ms)} ms${recipients(hub.broadcast({ type: 'islands' }))}`); }
      log.error(`islands: ${r.error ?? 'build failed'}`);
      hub.broadcast({ type: 'islands-error', message: r.error ?? 'build failed' });
    },
    // React Fast Refresh: the shells evaluate the patch in their running JS context (state survives). A patch using a
    // class the style table lacks (one used for the first time) waits for next dev's CSS of its save, so the element is
    // never drawn unstyled meanwhile (the `styles` message goes first); patches keep their order.
    onPatch: ({ modules, code, ms, map }) => {
      if (islandsStatus) islandsStatus = { ...islandsStatus, ok: true, error: undefined };
      const url = stackFrames.addPatch(map); // its own name in error frames: each patch has its own map
      const savedAt = Date.now() - ms;
      const fresh = hmr.turbopack() ? styles.newClasses(code) : [];
      // a client module now importing CSS: the routes' payloads name its chunk (subscribed once it is in the table); not
      // a CSS module's class map (css-imports.ts devClassMapFile), whose patch carries the module as its importer
      if (!modules.some((m) => m.includes('/css-modules/')) && /registerFactory\("[^"]+\.(?:css|s[ac]ss)(?:\?[^"]*)?"/.test(code)) void refreshStyles(true);
      patches = patches.then(async () => {
        if (fresh.length) {
          const t0 = Date.now();
          await cssSettled(savedAt);
          styles.judge(fresh);
          const held = Date.now() - t0;
          if (held >= 50) log.step(`held the patch ${held} ms for the CSS of new classes (${fresh.slice(0, 3).join(', ')}${fresh.length > 3 ? ` +${fresh.length - 3}` : ''})`);
        }
        const sent = hub.broadcast({ type: 'islands-patch', modules, code, url });
        // the entry's module of added client modules (compiler/islands-dev.ts): its patch brings them (onPatched)
        const edited = modules.filter((m) => !m.endsWith('.added.js'));
        if (edited.length) log.step(`fast refresh ${edited.join(', ')} (${Math.round(ms)} ms after save)${recipients(sent)}`);
        if (sent && edited.length < modules.length) log.step(`new client modules as a patch${recipients(sent)}`);
      });
    },
    // the shells' islands take new client modules from that patch, without a new bundle
    onPatched: (r) => {
      islandsStatus = { ok: true, ms: r.ms, modules: r.modules };
      void syncWeb();
      log.step(`islands patched in ${Math.round(r.ms)} ms (new client modules, no rebuild)`);
    },
    // a route's first compile named client modules the web islands page lacked: its rebuild reloads the web islands
    onWebDeps: () => void syncWeb(),
    // an .env save changed NEXT_PUBLIC_* values: the islands build again (their bundle reloads them), so does the web
    // islands page (it inlines them too: a new page, every web island reloaded)
    onEnvChange: () => {
      if (web) web.files = '';
      void syncWeb();
    },
    // the DOM scan named the web islands: their page builds while the dev engine bundles (a shell asks for it once its
    // islands mounted, after that bundle: it is ready by then, not started then; dev-island-latency)
    onWeb: (r) => {
      scanned = r;
      if (r.web?.length) setImmediate(() => void syncWeb()); // (after this function defined it)
    },
  });
  // NN_TEST_FIRST_BUILD_DELAY_MS: the first build answers that much later (a synthetic big app; dev-first-build-wait)
  const delay = Number(process.env.NN_TEST_FIRST_BUILD_DELAY_MS) || 0;
  const islands = delay ? built.then((r) => new Promise<IslandsResult>((resolve) => setTimeout(() => resolve(r), delay))) : built;
  // NN_TEST_FIRST_BUILD_STALL_MS: 1.5 s after a shell first asks for the bundle, this process's event loop is held that
  // long (a build's synchronous work on a loaded Mac: Edge's stalls passed the shells' 60 s timeout; edge-cold-dev-build)
  let stall = Number(process.env.NN_TEST_FIRST_BUILD_STALL_MS) || 0;
  // the islands as Hermes bytecode: compiled once per bundle, while the shell launches (`GET /__nn/islands.js`)
  let bytecode = o.islandsBytecode ?? null;
  const islandsCode = async () => {
    const r = await islands;
    await r.latest?.(); // include the patches sent since the last full build
    return r.read?.() ?? fs.readFileSync(o.islandsFile);
  };
  /** A shell was given bytecode and did not ask again since. */
  let servedBytecode = false;
  let switching: Promise<void> | null = null;
  /** The debugger's switch: a shell asked for the islands since (their source); `settled`: its answer was a 304, its
   *  islands are the source already. */
  let gaveSource: (settled: boolean) => void = () => {};
  /** Bytecode off for the rest of the session and every shell's islands reloaded (as source); resolves once a shell runs
   *  the source or after 30 s, at once when no shell is there to reload. A shell whose socket opens later (the islands
   *  came before it) reloads then. */
  const sourceForDebugger = () => switching ??= new Promise<void>((resolve) => {
    bytecode = null;
    const sent = hub.broadcast({ type: 'islands' });
    log.step(`islands debugger attached: the islands reload as source (Hermes debugs source, not bytecode)${recipients(sent)}`);
    hub.on('hello', () => { if (servedBytecode) hub.broadcast({ type: 'islands' }); });
    let asked = false; // (an update a shell logs before it asked again is the old bundle's)
    const onLog = (_d: unknown, _level: string, msg: string) => { if (asked && /islands reloaded in|dev bundle .*islands updated in/.test(msg)) done(); };
    const done = () => { clearTimeout(timer); hub.off('log', onLog); resolve(); };
    const timer = setTimeout(done, 30_000).unref();
    gaveSource = (settled) => { servedBytecode = false; asked = true; if (settled) done(); };
    hub.on('log', onLog);
    if (!sent && !servedBytecode) done();
  });
  const warmBytecode = () => {
    if (bytecode) void (async () => { if ((await entry()).islands) await bytecode?.compile(await islandsCode()); })().catch(() => {});
  };
  islands.then((r) => {
    islandsStatus ??= r;
    bundled = r;
    warmBytecode();
    if (scanned) void syncWeb(); // the bundle's set, if it differs from the scan's (a no-op when it does not)
    const note = reactCompilerNote(r.reactCompiler, true);
    if (note) (r.reactCompiler?.missing || r.reactCompiler?.skipped.length ? log.warn : log.step)(note);
  }).catch((e) => log.error(`islands: ${(e as Error).message}`));
  const entry = async () => {
    await islands.catch(() => null);
    return islandsStatus?.ok === true && fs.existsSync(o.islandsFile)
      ? islandsManifest({ modules: islandsStatus.modules, instrumentation: bundled?.instrumentation, serverStyles: bundled?.serverStyles }) : { islands: null };
  };

  // The web islands page (SPEC §12) has no Fast Refresh: a watcher rebuilds it when its modules change, and shells
  // reload their web islands on `web`. A new watcher starts when the set of web islands changes; when it only grew (a
  // new web island as an islands patch: compiler/islands-dev.ts), `web` names the new modules: the shells drop their
  // spare page and reload only those modules' islands, the others keep their page and state.
  const current = async () => bundled ?? scanned ?? (await islands.catch(() => null));
  const webModules = async () => (await current())?.web ?? [];
  const webDeps = async () => (await current())?.webDeps;
  const webDir = path.join(path.dirname(o.islandsFile), 'web-islands');
  let web: { files: string; modules: WebIslandModule[]; deps?: WebDeps; close(): Promise<void> } | null = null;
  let webSync = Promise.resolve();
  const syncWeb = () => (webSync = webSync.then(async () => {
    const modules = await webModules();
    const deps = await webDeps();
    const files = modules.map((m) => m.file).join('\n') + JSON.stringify(deps ?? null);
    if (web?.files === files) return;
    const replaced = web !== null; // devices may hold pages of the old set
    const added = web && grew(web.modules, web.deps, modules, deps) ? modules.filter((m) => !web!.modules.some((w) => w.key === m.key)).map((m) => m.key) : null;
    // the same web islands, given more client modules (next dev compiled a route: its server children's): only islands
    // naming one need the new page (the page built from the DOM scan precedes every route's compile)
    const given = web && depsAdded(web.modules, web.deps, modules, deps);
    // a held navigation whose page names one of them waits for the new page (NNDevClient's isMissingPartsOf), rather
    // than showing its web islands blank until it comes
    const pending = [...(added ?? []), ...(given ?? [])];
    if (pending.length) hub.broadcast({ type: 'web-pending', modules: pending });
    const done = () => { if (pending.length) { pending.length = 0; hub.broadcast({ type: 'web-pending', modules: [] }); } };
    await web?.close();
    web = null;
    if (!modules.length) return done();
    let first: () => void;
    const built = new Promise<void>((resolve) => (first = resolve));
    let builds = 0;
    let watcher: ReturnType<typeof o.compiler.watchWebIslands>;
    try { watcher = o.compiler.watchWebIslands({ projectDir: p.dir, outDir: webDir, mode: 'dev', modules, deps, css: await styles.css(),
      platform: o.platform ?? 'ios' }, (r) => {
      // a module of the page deleted: the islands' patch or restart that follows changes the set (a new watcher)
      if (!r.ok) { if (!modules.some((m) => !fs.existsSync(m.file))) log.error(`web islands: ${r.error}`); }
      else if (builds > 0 || replaced) {
        const fresh = builds === 0 && added?.length ? added : undefined;
        // a save: the page's modules it reached (`changed`), so the shells reload only the islands that render one (a
        // map elsewhere keeps its page); shells without `changed` reload them all
        const changed = !fresh && builds > 0 ? r.changed : builds === 0 && given ? given : undefined;
        const what = fresh ? ` (new: ${fresh.join(', ')})` : changed ? ` (${changed.length ? `changed: ${changed.join(', ')}` : 'no client module changed'})` : '';
        const sent = hub.broadcast(fresh ? { type: 'web', modules: fresh } : changed ? { type: 'web', changed } : { type: 'web' });
        log.step(`web islands rebuilt in ${Math.round(r.ms)} ms${what}${recipients(sent)}`);
      }
      else log.step(`web islands page built in ${Math.round(r.ms)} ms (${modules.length} web island${modules.length === 1 ? '' : 's'})`);
      builds++;
      done();
      first();
    }); } catch (e) { done(); throw e; }
    web = { files, modules, deps, close: watcher.close };
    await built;
    // the build wrote the CSS it started with (the watcher writes islands.css after its env resolves): a route styled
    // meanwhile found no file to update (updateWebCss) and was lost until the next CSS change (npm-sample-leftovers)
    await updateWebCss();
  }));
  const webFile = async (name: string) => {
    await syncWeb(); // includes the first build
    // the page's files and the assets its modules find by `new URL(…, import.meta.url)` (web-islands.ts ASSETS_DIR)
    const asset = name.startsWith('/__nn/web/assets/');
    return path.join(webDir, 'web', ...(asset ? ['assets'] : []), path.basename(name));
  };
  const updateWebCss = async () => {
    const file = path.join(webDir, 'web', 'islands.css');
    const css = await styles.css();
    if (!web || !fs.existsSync(file) || fs.readFileSync(file, 'utf8') === css) return;
    fs.writeFileSync(file, css);
    // the shells swap it in the live pages (shells without `css` reload them)
    log.step(`web islands css changed${recipients(hub.broadcast({ type: 'web', css: true }))}`);
  };

  const manifest = async (): Promise<Manifest> => ({
    v: 1,
    mode: 'dev',
    buildId: 'development',
    initialRoute: p.config.initialRoute,
    routes: {}, // dev payloads are fetched live from NN_DEV_SERVER
    routing: await o.compiler.buildRouting(p.dir, 'dev'),
    styles: 'styles.json',
    ...await entry(),
    moduleMap: 'module-map.json',
    serverUrl: null,
    app: { name: p.config.name, bundleId: o.platform === 'android' ? (p.config.android?.applicationId ?? p.config.ios.bundleId) : p.config.ios.bundleId },
    web: await webModules().then((web) => (web.length ? { preload: p.config.dom?.preload ?? 'lazy', modules: Object.fromEntries(web.map((m) => [m.key, m.why])) } : null)),
    // as release builds: `"system"` for every overlay, unknown keys and values reported (compiler/config.ts)
    presentation: ((raw) => {
      const d = o.compiler.presentationDefaults?.(raw) ?? (raw && typeof raw === 'object' ? raw : {});
      return Object.keys(d).length ? d : null;
    })(p.config.presentation),
    routePresentations: o.compiler.routePresentations?.(p.config.routes) ?? null,
    bench: p.config.bench ?? null,
    images: (await o.compiler.imageConfig?.(p.dir, 'dev')) ?? null,
    staleTimes: (await o.compiler.staleTimes?.(p.dir, 'dev')) ?? null,
    cacheComponents: (await o.compiler.cacheComponents?.(p.dir, 'dev')) ?? null,
    basePath: await base,
    // @next-native/core/app-store's storeUrl() reads it from the running bundle (NNAppConfig.appStoreId), as in a
    // release build; nothing else of `updates`: the update gate and OTA are release-only
    ...(typeof p.config.updates?.ios?.appStoreId === 'string' ? { updates: { ios: { appStoreId: p.config.updates.ios.appStoreId } } } : {}),
  });

  // DevTools targets: the native element tree of every shell (iOS and, since android-inspector, Android) and the
  // JavaScript debugger when there is one
  const targets = (host: string): object[] => {
    const ws = `127.0.0.1:${host.split(':').pop()}/devtools/js`;
    return [
      ...devtools.targets(host),
      ...(o.jsDebugger ? [{
        id: 'js', type: 'node', title: o.jsDebugger.title, description: 'next-native islands JavaScript', url: 'next-native://islands.js',
        devtoolsFrontendUrl: `devtools://devtools/bundled/js_app.html?ws=${ws}`, webSocketDebuggerUrl: `ws://${ws}`,
      }] : []),
    ];
  };

  // A big app's first build (a broker app Edge: 2,481 island modules in 42 s; next dev's first render of a route minutes on a
  // loaded Mac) outlasts the shells' 60 s request timeout. A shell asking with `X-NN-Wait: progress` (NNDevClient) gets,
  // after a second without the answer, `202 {"wait": "Building your app… 35 s · 1,204 modules"}`, shows it and asks
  // again at once: the work goes on and the next ask takes its answer. A request without the header waits as before.
  const waits = new Map<string, { since: number; value: Promise<unknown> }>();
  const patient = async <T>(req: http.IncomingMessage, res: http.ServerResponse, key: string, work: () => Promise<T>): Promise<T | null> => {
    if (req.headers['x-nn-wait'] !== 'progress') return work();
    let w = waits.get(key);
    if (!w) {
      const entry = w = { since: Date.now(), value: work() };
      waits.set(key, w);
      // an answer nobody took (the shell gave up) is computed again on a later ask
      const drop = () => setTimeout(() => { if (waits.get(key) === entry) waits.delete(key); }, 10_000).unref();
      w.value.then(drop, drop);
    }
    let timer: NodeJS.Timeout | undefined;
    const settled = await Promise.race([w.value.then(() => true, () => true), new Promise<false>((r) => (timer = setTimeout(r, PATIENCE_MS, false)))]);
    clearTimeout(timer);
    if (settled) {
      waits.delete(key);
      return w.value as Promise<T>;
    }
    res.writeHead(202, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ wait: progress(w.since) }));
    return null;
  };
  const progress = (since: number) => {
    const first = !islandsStatus; // the first islands build runs (it started with the companion)
    const rendering = styles.rendering;
    const sec = Math.round((Date.now() - Math.min(since, first ? startedAt : since, rendering?.since ?? since)) / 1000);
    const what = first ? (parsed.size ? `${parsed.size.toLocaleString('en-US')} modules` : '') : rendering ? `Next.js renders ${rendering.route}` : '';
    return `Building your app… ${sec} s${what ? ` · ${what}` : ''}`;
  };

  const routes: Record<string, Handler> = {
    'GET /__nn/manifest.json': async (req, res) => {
      if (stall) setTimeout((ms: number) => { for (const end = Date.now() + ms; Date.now() < end;); }, 1500, stall).unref();
      stall = 0;
      const body = await patient(req, res, 'manifest', async () => JSON.stringify(await manifest()));
      if (body !== null) tagged(req, res, 'application/json', body);
    },
    'GET /__nn/styles.json': async (req, res, url) => {
      const route = url.searchParams.get('route') ?? p.config.initialRoute;
      if (!/^\/(?![/\\])/.test(route)) return json(res, { error: 'route must be a path such as /blog' }, 400); // never another origin
      // a shell's answer to a `styles` push (`push=1`): the table refreshStyles just rebuilt, at once, not after the
      // edited route's payload (a render by next dev: 1.4-4.9 s for the demo's /feed); that read follows, and a table
      // it changes (a chunk the edit added, a class on <html>) is pushed again (antigravity-round-1)
      const push = url.searchParams.get('push') === '1';
      let served: string | null = '';
      try {
        served = await patient(req, res, `styles ${route} ${push}`, () => styles.json(route, { discover: !push, cookie: req.headers.cookie }));
        if (served === null) return;
        tagged(req, res, 'application/json', served);
      } finally {
        if (served !== null) checked();
      }
      if (push && (await styles.json(route, { cookie: req.headers.cookie }).catch(() => served)) !== served) log.step(`styles changed${recipients(hub.broadcast({ type: 'styles' }))}`);
      subscribe(); // the chunks a new route brought
      // a route's CSS chunks reach the web islands page too (it may have started before any chunk was seen)
      void updateWebCss();
    },
    'GET /__nn/islands.js': async (req, res, url) => {
      const engine = url.searchParams.get('engine');
      const built = await patient(req, res, `islands ${engine}`, async () => {
        if (!(await entry()).islands) return null;
        const code = await islandsCode();
        const compiled = await (engine === bytecode?.engine ? bytecode : null)?.compile(code);
        return { code, hbc: bytecode ? compiled : null }; // (a debugger that attached meanwhile: the source)
      });
      if (res.headersSent) return; // (a 202)
      if (!built) return json(res, { error: islandsStatus?.error ?? 'no client components' }, 404);
      const { code, hbc } = built;
      if (hbc) servedBytecode = true;
      tagged(req, res, hbc ? 'application/octet-stream' : 'text/javascript', hbc ?? code);
      if (!hbc) gaveSource(res.statusCode === 304);
    },
    // a screen needs a client module the shell's bundle lacks (a route's first visit races the rebuild next dev's new
    // manifest started): answered once that rebuild is done, so the shell mounts the screen's islands once, with it
    'GET /__nn/islands/ensure': async (_req, res, url) => {
      const id = url.searchParams.get('module') ?? '';
      if (!id) return json(res, { present: false, error: 'pass ?module=<client module id>' }, 400);
      const t0 = performance.now();
      log.step(`a screen waits for ${id} (not in the islands bundle yet: the rebuild next dev's new route manifest starts)`);
      const r = await islands.catch(() => null);
      const answer = r?.ensure ? await r.ensure(id) : { present: false, error: islandsStatus?.error ?? 'no client components' };
      log.step(`${id}: ${answer.present ? 'in the islands bundle' : `missing (${answer.error})`} after ${Math.round(performance.now() - t0)} ms`);
      json(res, answer);
    },
    // Next's overlay in the dev shells asks for the frames of an islands error here (the page script routes its fetch:
    // NNDevErrorWeb): mapped with the dev bundle's source map, with Next's code frames (stack-frames.ts)
    'POST /__nn/stack-frames': async (req, res) => {
      const body = await readBody(req);
      const origin = req.headers.origin;
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(origin ? { 'Access-Control-Allow-Origin': origin } : {}) })
        .end(JSON.stringify(await stackFrames.resolve(body)));
    },
    'GET /__nn/module-map.json': async (req, res) => {
      const body = await patient(req, res, 'module-map', async () => JSON.stringify(await o.compiler.buildModuleMap(p.dir, 'dev')));
      if (body !== null) tagged(req, res, 'application/json', body);
    },
    // dev islands name Server Actions by module and export; next dev assigns ids as it compiles routes
    'GET /__nn/server-references.json': (_req, res) => json(res, o.compiler.readServerReferences(p.dir, 'dev')),
    'GET /__nn/status': async (_req, res) => json(res, { next: o.nextOrigin, devices: hub.list(), islands: islandsStatus }),
    'GET /__nn/logs': (_req, res, url) => json(res, { entries: logs.since(Number(url.searchParams.get('since') ?? 0), Number(url.searchParams.get('limit') ?? 200)) }),
    'GET /__nn/agent/devices': (_req, res) => json(res, hub.list()),
    // inspector: where each style entry came from (fetched by shells only while inspecting), and "Open in editor"
    'GET /__nn/styles-debug.json': async (_req, res, url) => {
      const route = url.searchParams.get('route') ?? p.config.initialRoute;
      if (!/^\/(?![/\\])/.test(route)) return json(res, { error: 'route must be a path such as /blog' }, 400);
      send(res, 200, 'application/json', await styles.debug(route));
    },
    'POST /__nn/inspector/open': async (req, res) => {
      const loc = (await readJson(req)) as { file?: string; line?: number; column?: number };
      if (typeof loc.file !== 'string') return json(res, { error: 'pass {file, line?, column?}' }, 400);
      const cmd = await openEditor({ file: loc.file, line: loc.line, column: loc.column });
      json(res, { ok: true, command: [cmd.command, ...cmd.args], via: cmd.via });
    },
    // Chrome DevTools discovery (chrome://inspect → Configure… → localhost:<port>)
    'GET /json/version': (req, res) => json(res, devtools.versionInfo(req.headers.host ?? 'localhost')),
    'GET /json/list': (req, res) => json(res, targets(req.headers.host ?? 'localhost')),
    'GET /json': (req, res) => json(res, targets(req.headers.host ?? 'localhost')),
    'GET /__nn/agent/screenshot.png': async (_req, res, url) => {
      // 0.1…3 (3 = the screen's own scale): a huge scale would render a multi-GB image and get the app killed
      const params = { scale: url.searchParams.has('scale') ? Math.min(Math.max(Number(url.searchParams.get('scale')) || 1, 0.1), 3) : undefined };
      const { png, keyboard } = (await hub.call('screenshot', params, url.searchParams.get('device') ?? undefined)) as { png: string; keyboard?: boolean };
      // the system keyboard is up: another process draws it, so it is not in the app's image (the CLI takes the platform's)
      if (keyboard) res.setHeader('X-NN-Keyboard', '1');
      send(res, 200, 'image/png', Buffer.from(png, 'base64'));
    },
  };

  // A shell that gave up on a bundle file (its 60 s timeout: the first islands build takes minutes on a loaded Mac) shows
  // that error and retries only when a socket reconnects: told to reload once the answer it gave up on is ready
  // (juno-gap-tooling; the shells' `reload`). One message for the requests that finish together.
  let reloadQueued = false;
  const reloadAbandoned = (what: string) => {
    if (reloadQueued) return;
    reloadQueued = true;
    setImmediate(() => {
      reloadQueued = false;
      log.step(`${what} is ready after a shell stopped waiting for it · reload${recipients(hub.broadcast({ type: 'reload' }))}`);
    });
  };
  const bundleFile = /^\/__nn\/(?:manifest\.json|islands\.js|styles\.json|module-map\.json)$/;

  // A shell names the app directory it was launched for (NN_DEV_APP, remembered with the servers: `app` in the socket's
  // query, `X-NN-App` on requests). One of another directory is another app's shell reopened without the CLI's
  // environment while this session runs on the ports it remembers (sessions run one after the other share 3000 / 3101):
  // it gets 409 with why (the shell shows it, no other app's page) and its socket is refused, so it never joins the hub
  // nor answers agent calls (dev-shell-reconnect-fix). Another next-native version of this app is this app.
  const ownDir = devAppDir(devAppKey(p.dir));
  const foreign = (req: http.IncomingMessage, url: URL): string | null => {
    const app = url.searchParams.get('app') ?? req.headers['x-nn-app'];
    return typeof app === 'string' && app && devAppDir(app) !== ownDir
      ? `next-native dev on this port serves another app: ${p.config.name} (${p.dir})` : null;
  };

  const server = http.createServer(async (req, res) => {
    const url = URL.parse(req.url ?? '/', 'http://companion'); // (`//`: no URL; a throw here would end the process)
    if (!url) return json(res, { error: 'bad request' }, 400);
    const key = `${req.method} ${url.pathname}`;
    const refused = refusal(req, url, o.lan, Number(new URL(o.nextOrigin).port));
    if (refused) return json(res, { error: refused }, 403);
    const other = foreign(req, url);
    if (other) return send(res, 409, 'text/plain; charset=utf-8', other);
    let abandoned = false;
    res.once('close', () => { abandoned = !res.writableEnded; });
    try {
      if (o.go && key === 'GET /__nn/go') return json(res, o.go.info());
      if (o.go && key === 'GET /') return send(res, 200, 'text/html; charset=utf-8', o.go.page());
      if (routes[key]) {
        await routes[key](req, res, url);
        // (not a request with `X-NN-Wait`: that shell never gives up, it asks again after each 202; one that left died or
        // was relaunched, and its 202 or answer, written after it left, is no sign that anything is ready: dev-first-build-wait fix)
        if (abandoned && bundleFile.test(url.pathname) && req.headers['x-nn-wait'] !== 'progress') reloadAbandoned(url.pathname.slice('/__nn/'.length));
        return;
      }
      if (req.method === 'GET' && url.pathname.startsWith('/__nn/public/')) return servePublic(p.dir, url.pathname.slice('/__nn/public/'.length), res);
      if (req.method === 'GET' && url.pathname.startsWith('/__nn/fonts/')) {
        const file = path.basename(url.pathname);
        if (remoteFonts.has(file)) return await remoteFont(file, url.searchParams.get('format') === 'ttf', res);
        if (publicFonts.has(file)) return await publicFont(file, url.searchParams.get('format') === 'ttf', res);
        if (url.searchParams.get('format') === 'ttf' && /\.woff2$/i.test(file) && o.compiler.woff2ToTtf) return await ttfFont(file, res);
        return await proxy(`${o.nextOrigin}/_next/static/media/${file}`, res);
      }
      if (req.method === 'GET' && url.pathname.startsWith('/__nn/web/')) {
        const file = await webFile(url.pathname);
        if (!fs.existsSync(file)) return json(res, { error: 'not found' }, 404);
        return send(res, 200, webMime(file), fs.readFileSync(file));
      }
      if (req.method === 'POST' && url.pathname.startsWith('/__nn/agent/')) {
        const method = url.pathname.slice('/__nn/agent/'.length);
        // `?timeout=<ms>` (≤ 5 min): calls that wait for the user, such as `inspect {pick: true}`
        const timeout = Math.min(Number(url.searchParams.get('timeout')) || 15_000, 300_000);
        // `reload` with no shell connected (closed, or relaunched without the CLI's environment by an older shell): dev
        // launches its shells again, as it did at the start (dev-shell-reconnect)
        if (method === 'reload' && !url.searchParams.get('device') && !hub.list().length && hub.launchers.length) {
          log.step(`reload: no shell connected → relaunching ${hub.launchers.length} shell(s)`);
          const devices = await hub.relaunch();
          if (!devices.length) throw new AgentError(504, 'reload: no shell connected, and a relaunched shell said no hello within 60 s');
          return json(res, { ok: true, result: { relaunched: devices.map((d) => d.device ?? d.id) } });
        }
        const result = await hub.call(method, await readJson(req), url.searchParams.get('device') ?? undefined, timeout);
        return json(res, { ok: true, result });
      }
      json(res, { error: `no route for ${key}` }, 404);
    } catch (e) {
      const status = e instanceof AgentError ? e.status : (e as { status?: number }).status ?? 500;
      json(res, { ok: false, error: (e as Error).message }, status);
    }
  });

  // Without `lan`, only this Mac connects (refused before a request is even read). Every socket is kept until it
  // closes: `close()` ends them all, upgraded ones too (a shell reconnecting while the CLI stops kept it running).
  const sockets = new Set<net.Socket>();
  let closing = false;
  server.on('connection', (socket) => {
    if (closing || (!o.lan && !isLoopback(socket.remoteAddress))) return socket.destroy();
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (req, socket, head) => {
    const url = URL.parse(req.url ?? '/', 'http://companion');
    if (closing || !url) return socket.destroy();
    if (url.pathname === '/devtools/js' && o.jsDebugger) { // the JS debugger: WebSocket ↔ the device's CDP lines
      if (refusal(req, url, o.lan) || !isLoopback(req.socket.remoteAddress)) return socket.destroy();
      const ws = acceptUpgrade(req, socket, head);
      if (!ws) return;
      // Hermes debugs source only (hermesc's bytecode has neither the source text nor scopes): the first attach
      // switches the session to source and reloads the shells' islands; the client's messages wait
      const pending: string[] = [];
      const hold = (m: string) => pending.push(m);
      ws.on('message', hold);
      const ready = o.islandsBytecode ? sourceForDebugger() : Promise.resolve();
      // the app's console output (and its native errors) as DevTools console messages: the engine does not send
      // them itself (its `console` is the islands runtime's, which logs through the host), so they come from the hub
      // armed by the client's Runtime.enable; Hermes names no execution context (its one is 1) unless it says otherwise
      let context: number | null = null;
      const onLog = (_d: unknown, level: string, msg: string) => {
        if (context === null) return;
        const type = ({ warn: 'warning', error: 'error', info: 'info', debug: 'debug' } as Record<string, string>)[level] ?? 'log';
        ws.send(JSON.stringify({ method: 'Runtime.consoleAPICalled', params: { type, args: [{ type: 'string', value: msg }], executionContextId: context, timestamp: Date.now() } }));
      };
      hub.on('log', onLog);
      ws.on('close', () => hub.off('log', onLog));
      const port = o.jsDebugger.port;
      void ready.then(() => {
        ws.off('message', hold);
        bridgeLines(ws, port, (line) => {
          if (line.includes('"Runtime.executionContextCreated"')) {
            context = (JSON.parse(line) as { params?: { context?: { id?: number } } }).params?.context?.id ?? context;
          }
        }, (message) => {
          if (context === null && message.includes('"Runtime.enable"')) context = 1;
        }, pending);
      });
      return;
    }
    if (url.pathname.startsWith('/devtools/page/')) { // a Chrome DevTools frontend (refusal: this Mac only)
      if (refusal(req, url, o.lan)) return socket.destroy();
      let page: string;
      try { page = decodeURIComponent(url.pathname.slice('/devtools/page/'.length)); }
      catch { return void socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); }
      const ws = acceptUpgrade(req, socket, head);
      if (ws) devtools.attach(page, ws);
      return;
    }
    if (url.pathname !== '/__nn/ws' || refusal(req, url, o.lan)) return socket.destroy();
    if (foreign(req, url)) return void socket.end('HTTP/1.1 409 Conflict\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    const ws = acceptUpgrade(req, socket, head);
    if (ws) hub.attach(url.searchParams.get('id') ?? `device-${Date.now()}`, ws);
  });

  // Android shells: next/font's WOFF2 files as TTF, converted once per file (wawoff2, one conversion at a time)
  const ttf = new Map<string, Promise<Buffer>>();
  // a remote @import's font (dev/styles.ts remoteFonts): from the disk cache or its site; TTF by its bytes on request
  const remoteFont = async (file: string, wantTtf: boolean, res: http.ServerResponse) => {
    const data = await fetchRemote(remoteFonts.get(file)!, remoteCacheDir(p.dir));
    const format = fontFormat(data);
    if (!wantTtf || format === 'sfnt') return send(res, 200, `font/${format === 'sfnt' ? 'ttf' : format}`, data);
    send(res, 200, 'font/ttf', format === 'woff2' ? await o.compiler.woff2ToTtf!(data) : (await import('../../compiler/bundle.ts')).woffToSfnt(data));
  };
  // a public/ font (`url("/fonts/x.ttf")`): next dev serves it; Android asks WOFF / WOFF2 as TTF
  const publicFont = async (file: string, wantTtf: boolean, res: http.ServerResponse) => {
    const where = publicFonts.get(file)!;
    const upstream = await appFetch(`${o.nextOrigin}${where}`);
    if (!upstream.ok) return send(res, upstream.status, 'text/plain', `GET ${where} → ${upstream.status}`);
    const data = Buffer.from(await upstream.arrayBuffer());
    const format = fontFormat(data);
    if (!wantTtf || format === 'sfnt') return send(res, 200, `font/${format === 'sfnt' ? 'ttf' : format}`, data);
    send(res, 200, 'font/ttf', format === 'woff2' ? await o.compiler.woff2ToTtf!(data) : (await import('../../compiler/bundle.ts')).woffToSfnt(data));
  };
  const ttfFont = async (file: string, res: http.ServerResponse) => {
    let font = ttf.get(file);
    if (!font) {
      font = (async () => {
        const upstream = await appFetch(`${o.nextOrigin}/_next/static/media/${file}`);
        if (!upstream.ok) throw new Error(`GET /_next/static/media/${file} → ${upstream.status}`);
        return o.compiler.woff2ToTtf!(Buffer.from(await upstream.arrayBuffer()));
      })();
      ttf.set(file, font);
      font.catch(() => ttf.delete(file));
    }
    send(res, 200, 'font/ttf', await font);
  };

  // next dev writes a CSS chunk again only for a page request or a client subscribed to the chunk (DevStyles). Turbopack:
  // the companion subscribes to every chunk of the table on next dev's HMR socket, as a browser tab does, and refetches
  // them when next dev says one changed (`turbopack-message`): no page is requested for an edit. Webpack: after an edit
  // of the app's files, the refresh requests the visited pages (`pages`). Every such request ends in a `built` of its
  // own, so edits are told apart from the companion's own requests by watching the files (dot directories and
  // node_modules hold build output, data and dependencies). A recompile (`built`) refreshes; an edit no recompile
  // followed within a second (one next dev reported before this watcher saw the save) refreshes on its own.
  let editedAt = 0;
  let refreshedEdit = 0;
  let unreported: ReturnType<typeof setTimeout> | undefined;
  const refreshStyles = async (pages = !hmr.turbopack() && editedAt > refreshedEdit) => {
    if (pages) {
      const edit = editedAt;
      refreshedEdit = edit;
      // next dev's own watcher sees the save a moment after this one: a request before that would get the old CSS
      const settle = edit + 150 - Date.now();
      if (settle > 0) await new Promise((r) => setTimeout(r, settle));
    }
    const changed = await styles.refresh({ pages }).catch(() => false);
    subscribe();
    if (changed) {
      log.step(`styles changed${recipients(hub.broadcast({ type: 'styles' }))}`);
      await updateWebCss();
    }
  };
  const edited = () => {
    editedAt = Date.now();
    styles.edited();
    clearTimeout(unreported);
    if (!hmr.turbopack()) unreported = setTimeout(() => { if (editedAt > refreshedEdit) void refreshStyles(); }, 1000);
  };
  const visible = (name: string) => !name.startsWith('.') && name !== 'node_modules';
  const source = (file: string) => file.split(path.sep).every(visible);
  const stopSources = watchMode() !== 'events'
    ? pollFiles([p.dir], edited, source, 300, { descend: visible })
    : (() => {
        const watcher = fs.watch(p.dir, { recursive: true }, (_event, file) => { if (file && source(file)) edited(); });
        watcher.on('error', () => {}); // a deleted directory: keep serving
        return () => watcher.close();
      })();
  // When the CSS of a save is in: next dev's update of a chunk was converted, or its compile ended (`built`) with no
  // chunk update (the save changed no CSS), or HOLD_MS passed. A patch using new classes waits for it.
  let builtAt = 0, cssAt = 0, cssPending = 0;
  const settling = new Set<() => void>();
  const wake = () => { for (const check of settling) check(); };
  const cssSettled = (since: number) => new Promise<void>((resolve) => {
    const done = () => { clearTimeout(timer); settling.delete(check); resolve(); };
    const check = () => { if (!cssPending && (cssAt >= since || (builtAt >= since && Date.now() - builtAt >= BUILT_GRACE_MS))) done(); };
    const timer = setTimeout(done, HOLD_MS);
    settling.add(check);
    check();
  });
  let patches = Promise.resolve();
  const subscribed = new Set<string>();
  const subscribe = () => {
    for (const path of styles.chunkPaths()) if (!subscribed.has(path) && hmr.send({ type: 'turbopack-subscribe', path })) subscribed.add(path);
  };
  const hmr = watchNextHmr(o.nextOrigin, base, {
    open: () => { subscribed.clear(); subscribe(); },
    change: () => {
      builtAt = Date.now();
      setTimeout(wake, BUILT_GRACE_MS);
      if (!hmr.turbopack()) void refreshStyles();
    },
    chunks: (paths) => {
      if (!paths.some((path) => subscribed.has(path))) return;
      cssPending++;
      void refreshStyles(false).finally(() => { cssPending--; cssAt = Date.now(); wake(); });
    },
  });

  // never next dev's port: a next dev the session moved off a busy --port may not listen yet (preview-package-smoke)
  const nextPort = Number(new URL(o.nextOrigin).port);
  for (let port = o.port; ; port++) {
    if (port && port === nextPort && !o.exactPort) continue;
    // a server on 127.0.0.1 only does not stop a listen on all interfaces, but would answer the shells' requests
    const error = port && (await isPortOpen(port)) ? Object.assign(new Error(`port ${port} is in use`), { code: 'EADDRINUSE' }) : await new Promise<NodeJS.ErrnoException | null>((resolve) => {
      server.once('error', resolve);
      server.listen(port, () => (server.off('error', resolve), resolve(null)));
    });
    if (!error) break;
    if (error.code !== 'EADDRINUSE' || o.exactPort || port >= o.port + 20) {
      hmr.close();
      stopSources();
      await (await islands.catch(() => null))?.close?.();
      throw error.code === 'EADDRINUSE' ? new Error(`companion port ${port} is in use (pass --companion-port)`) : error;
    }
  }

  return {
    origin: `http://localhost:${(server.address() as AddressInfo).port}`,
    hub,
    styles,
    logs,
    islands,
    async close() {
      closing = true;
      const closed = new Promise((r) => server.close(r)); // no new connections from here on
      hmr.close();
      stopSources();
      clearTimeout(unreported);
      hub.close();
      await (await islands.catch(() => null))?.close?.();
      await webSync;
      await web?.close();
      for (const socket of sockets) socket.destroy(); // HTTP keep-alive and upgraded (WebSocket) connections
      await closed;
    },
  };
}

// a patch waits this long at most for the CSS of its save; next dev's chunk update may follow its `built` by this much
const HOLD_MS = 3000;
const BUILT_GRACE_MS = 150;

/**
 * Follows `next dev`'s HMR socket: `change` after each compile that may have touched CSS (`built` ends every update;
 * `serverComponentChanges` follows server edits), `chunks` with the paths of the subscribed chunks Turbopack updated
 * (`turbopack-message`), `open` when (re)connected (subscriptions are the socket's). Reconnects while next dev restarts.
 */
function watchNextHmr(origin: string, base: Promise<BasePath | null>, on: { open(): void; change(): void; chunks(paths: string[]): void }):
  { close(): void; send(message: object): boolean; turbopack(): boolean } {
  // Node 20 has no global WebSocket by default. Use Next's own ws client for HMR there.
  const Socket: typeof WebSocket = globalThis.WebSocket ?? createRequire(import.meta.url)('next/dist/compiled/ws');
  let ws: WebSocket | null = null;
  let closed = false;
  let turbopack = false;
  const connect = async () => {
    const path = (await base)?.path ?? ''; // (below next.config basePath)
    if (closed) return;
    const socket = new Socket(`${origin.replace(/^http/, 'ws')}${path}/_next/hmr`);
    ws = socket;
    socket.onmessage = (e) => {
      if (typeof e.data !== 'string') return; // binary frames carry React debug chunks
      const message = parse(e.data);
      if (message?.type === 'turbopack-connected') {
        turbopack = true;
        on.open();
      } else if (message?.type === 'turbopack-message') {
        on.chunks((Array.isArray(message.data) ? message.data : []).map((u: { resource?: { path?: string } }) => u?.resource?.path ?? ''));
      } else if (message?.type === 'built' || message?.type === 'serverComponentChanges') on.change();
    };
    // A refused connection only fires `error` (Node 22), a dropped one fires `close`: retry once per socket.
    let retried = false;
    socket.onerror = socket.onclose = () => {
      if (retried) return;
      retried = true;
      setTimeout(() => void connect(), 300);
    };
  };
  void connect();
  return {
    close() {
      closed = true;
      ws?.close();
    },
    send(message) {
      if (ws?.readyState !== Socket.OPEN) return false;
      ws.send(JSON.stringify(message));
      return true;
    },
    turbopack: () => turbopack,
  };
}

/** A WebSocket client ↔ a line-framed TCP peer (one JSON message per line), until either side closes. */
function bridgeLines(ws: WebSocketConnection, port: number, onLine?: (line: string) => void, onMessage?: (message: string) => void, sent: string[] = []): void {
  const tcp = net.connect(port, '127.0.0.1');
  for (const m of sent) { onMessage?.(m); tcp.write(`${m.replace(/\n/g, ' ')}\n`); } // (the client's, before the bridge)
  let buf = '';
  tcp.setEncoding('utf8');
  tcp.on('data', (d: string) => {
    buf += d;
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line) continue;
      onLine?.(line);
      ws.send(line);
    }
  });
  tcp.on('error', () => ws.close());
  tcp.on('close', () => ws.close());
  ws.on('message', (m) => {
    onMessage?.(m);
    tcp.write(`${m.replace(/\n/g, ' ')}\n`);
  });
  ws.on('close', () => tcp.destroy());
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parse(message: string): { type?: string; data?: any } | undefined {
  try {
    return JSON.parse(message) as { type?: string };
  } catch {
    return undefined;
  }
}

const isLoopback = (address?: string) => !!address && (address === '::1' || /^(::ffff:)?127\./.test(address));

/**
 * Why the companion refuses a request (or an upgrade), or null. Requests come from shells (URLSession), the CLI and
 * MCP (Node), never from web pages: a page in the developer's browser must not drive the app or read its data.
 * * Only a phone using the token-protected routes may also use the session's chosen hostname.
 *   Loopback still requires localhost or an IP to prevent DNS rebinding.
 * * Cross-site browser requests are refused (`Sec-Fetch-Site`, and `Origin` for browsers without it). The one other
 *   origin is a web island page (`nn-web://app`, the shell proxies its `/__nn/web/` files in dev).
 * * Other machines (`lan`) only load the dev bundle (PHONE_ROUTES), each request with the session's token: agent, log,
 *   status, inspector and DevTools routes are for this Mac.
 */
export function refusal(req: http.IncomingMessage, url: URL, lan: CompanionOptions['lan'], nextPort?: number): string | null {
  const local = isLoopback(req.socket.remoteAddress);
  if (!local && !lan) return 'the companion only accepts connections from this Mac';
  const host = (req.headers.host ?? '').replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1');
  if (host !== 'localhost' && !net.isIP(host) && (local || host.toLowerCase() !== lan?.host)) return `host ${req.headers.host ?? '(none)'} is not allowed`;
  const origin = req.headers.origin;
  // Chrome's own DevTools frontend (devtools:// pages; no web page can claim that origin) attaching to a shell or to the
  // islands' JS debugger
  const devtoolsFrontend = origin === 'devtools://devtools' && /^\/devtools\/(page\/|js$)/.test(url.pathname);
  // Next's overlay page from next dev (this host, next's port) asking for an islands error's frames (stack-frames.ts)
  const overlayPage = nextPort !== undefined && req.method === 'POST' && url.pathname === '/__nn/stack-frames' && origin === `http://${host.includes(':') ? `[${host}]` : host}:${nextPort}`;
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none' && !devtoolsFrontend && !(overlayPage && site === 'same-site')) return 'cross-site requests are not allowed';
  const webPage = origin === 'nn-web://app' && req.method === 'GET' && url.pathname.startsWith('/__nn/web/');
  if (origin && origin !== `http://${req.headers.host}` && !webPage && !devtoolsFrontend && !overlayPage) return `origin ${origin} is not allowed`;
  if (local) return null;
  if (!PHONE_ROUTES.test(`${req.method} ${url.pathname}`)) return `${url.pathname} is only available on this Mac`;
  const token = Buffer.from(url.searchParams.get('token') ?? String(req.headers['x-nn-token'] ?? ''));
  const want = Buffer.from(lan!.token);
  if (token.length !== want.length || !timingSafeEqual(token, want)) return 'another machine needs the session token (dev --device passes it to the phone)';
  return null;
}

/** What a phone (`dev --device`) asks the companion for: the dev bundle, its files, Server Action ids, the inspector's
 *  style side table, the overlay's stack frames and the socket. */
const PHONE_ROUTES = /^(GET \/(__nn\/go)?|GET \/__nn\/(manifest\.json|islands\.js|styles\.json|module-map\.json|server-references\.json|styles-debug\.json|islands\/ensure|(public|fonts|web)\/.+|ws)|POST \/__nn\/stack-frames)$/;

/** How long a shell's `X-NN-Wait: progress` request waits for its answer before a 202 says what is being built. */
const PATIENCE_MS = 1000;

function send(res: http.ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(body);
}

/** A dev bundle file with its hash as ETag (SHA-256, first 16 bytes in hex): a shell that has these bytes in its dev
 *  cache sends that hash as `If-None-Match` and gets a 304 instead of them (a relaunch re-checks megabytes of islands). */
export function tagged(req: http.IncomingMessage, res: http.ServerResponse, type: string, body: string | Buffer): void {
  const etag = `"${createHash('sha256').update(body).digest('hex').slice(0, 32)}"`;
  if (req.headers['if-none-match'] === etag) return void res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-store' }).end();
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', ETag: etag }).end(body);
}

/** The web islands page's set only grew: every module it had is still there as it was, and what web islands may be given
 *  (WebDeps) only gained entries. */
export function grew(before: WebIslandModule[], beforeDeps: WebDeps | undefined, after: WebIslandModule[], afterDeps: WebDeps | undefined): boolean {
  const now = new Map(after.map((m) => [m.key, JSON.stringify(m)]));
  if (after.length === before.length || before.some((m) => now.get(m.key) !== JSON.stringify(m))) return false;
  return depsGrew(beforeDeps, afterDeps);
}

/** The same web islands, and what they may be given only gained module keys (`deps`, `client`; `locals` as they were):
 *  those keys, else null. */
export function depsAdded(before: WebIslandModule[], beforeDeps: WebDeps | undefined, after: WebIslandModule[], afterDeps: WebDeps | undefined): string[] | null {
  if (JSON.stringify(before) !== JSON.stringify(after) || !depsGrew(beforeDeps, afterDeps)) return null;
  if (JSON.stringify(beforeDeps?.locals ?? {}) !== JSON.stringify(afterDeps?.locals ?? {})) return null;
  const had = new Set([...Object.keys(beforeDeps?.deps ?? {}), ...Object.keys(beforeDeps?.client ?? {})]);
  const added = [...Object.keys(afterDeps?.deps ?? {}), ...Object.keys(afterDeps?.client ?? {})].filter((k) => !had.has(k));
  return added.length ? [...new Set(added)].sort() : null;
}

function depsGrew(beforeDeps: WebDeps | undefined, afterDeps: WebDeps | undefined): boolean {
  const deps = afterDeps ?? { deps: {}, locals: {}, client: {} };
  return Object.entries(beforeDeps?.deps ?? {}).every(([k, d]) => deps.deps[k]?.file === d.file && d.exports.every((e) => deps.deps[k].exports.includes(e)))
    && Object.entries(beforeDeps?.locals ?? {}).every(([f, names]) => names.every((n) => deps.locals[f]?.includes(n)))
    && Object.entries(beforeDeps?.client ?? {}).every(([k, f]) => deps.client[k] === f);
}

function json(res: http.ServerResponse, value: unknown, status = 200): void {
  send(res, status, 'application/json', JSON.stringify(value));
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const body = await readBody(req);
  return body ? JSON.parse(body) : {};
}

/** A request's body, at most 4 MB (a 413 past that). */
async function readBody(req: http.IncomingMessage, limit = 4 * 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    if ((size += chunk.length) > limit) throw Object.assign(new Error(`request body over ${limit / 1024 / 1024} MB`), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const mime: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.json': 'application/json', '.wasm': 'application/wasm' };

export function webMime(file: string): string {
  const ext = path.extname(file).toLowerCase();
  return mime[ext === '.mjs' ? '.js' : ext] ?? 'application/octet-stream';
}

/** A file below public/ (its real path: no symlink out of it). */
function servePublic(projectDir: string, rel: string, res: http.ServerResponse): void {
  const file = within(path.join(projectDir, 'public'), (() => { try { return decodeURIComponent(rel); } catch { return ''; } })());
  if (!file || !fs.statSync(file).isFile()) return json(res, { error: 'not found' }, 404);
  // an HTML page or SVG of public/ opened from the companion runs no script with its origin (its agent routes)
  res.writeHead(200, { 'Content-Type': mime[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store',
    'Content-Security-Policy': 'sandbox', 'X-Content-Type-Options': 'nosniff' }).end(fs.readFileSync(file));
}

async function proxy(url: string, res: http.ServerResponse): Promise<void> {
  const upstream = await appFetch(url);
  send(res, upstream.status, upstream.headers.get('content-type') ?? 'application/octet-stream', Buffer.from(await upstream.arrayBuffer()));
}
