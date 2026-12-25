// Dev islands.js with React Fast Refresh. Rolldown's dev engine (`rolldown/experimental`) keeps the module graph
// between builds and turns every save into a patch: factories of the changed modules and of their importers, which
// src/runtime/dev/hot.js applies inside the running JavaScriptCore context. App modules get React's refresh
// transform; node_modules and next-native's own runtime do not (instrumenting React itself breaks it).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileStamp, pollFiles, stamp, watchMode } from './poll-files.ts';
import { RECORD_FILE } from './web-islands-record.ts';
import { fileURLToPath } from 'node:url';
import { build, type InputOptions, type RolldownPlugin } from 'rolldown';
import { dev, type DevEngine } from 'rolldown/experimental';
import { transformSync } from 'rolldown/utils';
import { appSources, discoverClientModules, hasUseClient, hasUseWeb, moduleKey, NATIVE_VARIANT } from './client-modules.ts';
import type { DomFinding, DomScan } from './dom.ts';
import { buildError, clientDeps, DomStrictError, ENTRY, instrumentationClient, instrumentationScope, islandsEntry, islandsInput, keyRoot, STRICT_ORDER, webState, withDomFallback, type IslandsEnsure, type IslandsOptions, type IslandsResult, type WebDeps, type WebState } from './islands.ts';
import { stripModuleSuffix } from './module-map.ts';
import { reactCompilerSummary } from './react-compiler.ts';
import { clientEnv, SHELL_PUBLIC_ENV, volatileEnvKeys } from './next-config.ts';

/** The DOM scan's one-shot builds write CommonJS, as the release build: the dev engine's bundle is a classic script (its ESM
 *  in a function), where a top-level await is a SyntaxError for every island, so the scan must fail on one as release
 *  does and make its client component a web island (islands.ts withDomFallback, dom.ts topLevelAwaitStubs). */
const SCAN_OUTPUT = { format: 'cjs' } as const;
/** A scan build: SCAN_OUTPUT, written nowhere, without CommonJS's EMPTY_IMPORT_META warning (each client module's
 *  import.meta, at each scan: the dev engine runs that code as ESM, the scan only reads it). */
const scanBuild = (input: InputOptions) => build({ ...input, write: false, output: SCAN_OUTPUT,
  onLog: (level, log, handler) => { if (log.code !== 'EMPTY_IMPORT_META') (input.onLog ?? ((l, g) => handler(l, g)))(level, log, handler); } });
import { exportNames, serverStubSave } from './server-actions.ts';

const DEV_RUNTIME = fileURLToPath(new URL('../runtime/dev/', import.meta.url));
const PACKAGE_DIR = fileURLToPath(new URL('../../', import.meta.url));
const HOT_RUNTIME = fs.readFileSync(path.join(DEV_RUNTIME, 'hot.js'), 'utf8');
// right after the prelude: Fast Refresh's DevTools hook, the rejection tracker (JavaScriptCore) before app code runs
const DEV_EXTRAS = [path.join(DEV_RUNTIME, 'refresh.js'), path.join(DEV_RUNTIME, 'rejections.js')];
const SOURCE = /\.[cm]?[jt]sx?$/;
// the app's own env files, as next dev loads them (beside next.config)
const ENV_FILE = /^\.env(\.[\w.-]+)?$/;
const WATCH_SKIP = /(^|\/)(node_modules|\.next|\.next-native|\.git)(\/|$)/;
const CLIENT = 'next-native';
// a save the dev engine has not reported this long after (its watcher missed it: watchIslands): a full build. Rolldown's
// known miss is a save near a patch that grew the module graph (GREW_MS either way): LOST_MS. Any other save gets
// SLOW_LOST_MS: on a busy Mac the engine's patch of an ordinary save took 13 s (vela-dev-loop, load ~700), and the
// full build started 5 s in took 22-37 s and reloaded the islands (state lost) for a patch that came anyway
const LOST_MS = 5000;
const SLOW_LOST_MS = 30_000;
const GREW_MS = 3000;
/** How long a save may go unreported before it counts as missed (`grewAt`: the engine's last graph-growing patch). */
export const lostAfter = (savedAt: number, grewAt: number): number => Math.abs(savedAt - grewAt) < GREW_MS ? LOST_MS : SLOW_LOST_MS;
// the `added` module's patch: not come this long after its write, written again (the watcher missed it); then a full
// build (a loaded host's patch can take seconds: the fallback costs a full build)
const RETRY_MS = 1000;
const PATCH_WAIT_MS = 10_000;

// Rolldown 1.2.12 has no public path-submission API. Wake its dev engine
// with one private file, then use its experimental hotUpdate hook to invalidate
// just the modules the shared watcher saw. Poll cost is independent of graph size.
function graphSignals(projectDir: string, addedFile: string, built: Map<string, string | undefined>) {
  const parent = path.join(projectDir, '.next-native', 'dev');
  fs.mkdirSync(parent, { recursive: true });
  const dir = fs.mkdtempSync(path.join(parent, 'watch-'));
  const signal = path.join(dir, 'signal');
  fs.writeFileSync(signal, '');
  let time = Math.floor(Date.now() / 1000);
  const files = new Set<string>();
  const ids = new Map<string, Set<string>>();
  const pending = new Set<string>();
  let changed = new Map<string, string | undefined>();
  let retry: ReturnType<typeof setTimeout> | undefined;
  const plugin: RolldownPlugin & { hotUpdate(): string[] } = {
    name: 'nn-graph-watch',
    transform: {
      order: 'pre', // a later transform can fail, and its fix must still patch
      handler(_code, id) {
        if (!path.isAbsolute(id) || id.includes('\0')) return;
        const file = id.replace(/\?[^/]*$/, '');
        if (file === addedFile) this.addWatchFile(signal);
        // The next verification also sees dependencies joining the graph.
        // Discovering an unchanged module is not a save (especially on recovery).
        if (!files.has(file)) built.set(file, fileStamp(file));
        files.add(file);
        if (!ids.has(file)) ids.set(file, new Set());
        ids.get(file)!.add(id);
      },
    },
    hotUpdate() {
      clearTimeout(retry);
      retry = undefined;
      changed = new Map([...pending].map(file => [file, fileStamp(file)]));
      pending.clear();
      return [...changed.keys()].flatMap(file => [...ids.get(file)!]);
    },
  };
  const wake = () => {
    // PollWatcher compares whole seconds. Advance even on rapid saves.
    time = Math.max(time + 1, Math.ceil(Date.now() / 1000));
    try { fs.utimesSync(signal, time, time); }
    catch { /* the output directory was removed: lostCheck will rebuild */ }
  };
  const notify = (file: string) => {
    if (!files.has(file)) return;
    pending.add(file);
    wake();
    // An early write can become PollWatcher's baseline. Retry only until
    // hotUpdate takes the batch, never while a slow patch is being built.
    retry ??= setTimeout(wake, 300);
  };
  const close = () => {
    clearTimeout(retry);
    fs.rmSync(dir, { recursive: true, force: true });
  };
  const watch = { usePolling: true, useDebounce: false, pollInterval: 40, include: ['**/' + path.basename(dir) + '/signal'] };
  return { files, notify, plugin, watch, changed: () => changed, close };
}

/** Registers each app module's components with React Refresh under "<module id> <name>", stable across patches. */
function refreshTransform(projectDir: string): RolldownPlugin {
  return {
    name: 'nn-refresh',
    transform: {
      filter: { id: { include: SOURCE, exclude: /\/node_modules\// } },
      handler(code, id) {
        if (!id.startsWith(projectDir + path.sep) || id.startsWith(PACKAGE_DIR)) return null;
        const out = transformSync(id, code, { jsx: { runtime: 'automatic', development: true, refresh: true }, sourcemap: true });
        // no components, or a syntax error that Rolldown's own transform reports with its code frame
        if (out.errors.length || !out.code.includes('$Refresh')) return null;
        const family = JSON.stringify(path.relative(projectDir, id) + ' ');
        const register = `var $RefreshReg$ = (type, name) => __nnRefresh.register(type, ${family} + name), $RefreshSig$ = __nnRefresh.sig;\n`;
        // the map moves down one line with the code (error frames map to the app's files: dev/stack-frames.ts)
        const map = out.map && { ...out.map, mappings: ';' + out.map.mappings };
        return { code: register + out.code, map, moduleType: 'js' };
      },
    },
  };
}

export async function watchIslands(options: IslandsOptions): Promise<IslandsResult> {
  if (options.mode !== 'dev') throw new Error('watch builds are dev builds');
  const t0 = performance.now();
  const o = { ...options, projectDir: fs.realpathSync(options.projectDir) };
  const last = lastSession(o, sessionSalt(o));
  // the env the last bundle was built with, where it differs only in keys next.config computes anew at each load (Edge's
  // build time): the engine's build then makes the same bundle, not a second islands load half a minute after the first
  // screen. Any other value that differs (a shell variable or a file next.config reads) is no match: built with it
  if (last) o.env = last.env;
  // which keys those are: a second load of next.config beside this session's build (a session from the record: as recorded)
  const volatile = last ? Promise.resolve(last.volatile) : volatileEnvKeys(o.projectDir, 'dev', o.env ?? {}).then((k) => k ?? []);
  let recording: Promise<unknown> = Promise.resolve();
  const record = (r: IslandsResult, at: number) => (recording = recording.then(() => volatile).then((v) => recordSession(o, r, at, v)));
  let engineResult: IslandsResult | undefined;
  const startedAt = Date.now();
  const onRebuild: IslandsOptions['onRebuild'] = (r) => {
    if (r.ok && r.ms > 0 && engineResult) void record(engineResult, Date.now() - r.ms);
    options.onRebuild?.(r);
  };
  // new client modules as a patch (next dev's route manifests named a package's): recorded with the bundle that has them
  const onPatched: IslandsOptions['onPatched'] = (r) => {
    const at = Date.now() - r.ms;
    void engineResult?.latest?.().then(() => engineResult && record(engineResult, at), () => {});
    options.onPatched?.(r);
  };
  // from the last session's bundle, the engine waits for `startAfter` (the shells' first bundle check): its build holds
  // this process's event loop for seconds, and the companion's answers waited behind it (dev-launch-latency)
  let closed = false, started = false;
  // an .env save the engine built with is this session's env from then on (the record has the file's new stat)
  const onEnvChange = (names: string[], env: Record<string, string>) => { o.env = env; options.onEnvChange?.(names); };
  const engine = (last ? Promise.resolve(options.startAfter) : Promise.resolve()).then(() => (closed ? null : (started = true, watchEngine({ ...o, onRebuild, onPatched }, onEnvChange)))).then((r) => {
    engineResult = r ?? undefined;
    if (r?.ok) void record(r, startedAt);
    return r;
  });
  if (!last) {
    const r = (await engine)!;
    // (close waits for the record: the next session may start right after)
    const close = r.close;
    if (close) r.close = async () => { await close(); await recording; };
    return r;
  }
  // The last session's bundle, as its record says nothing it was built from changed: the shells get it at once (a dev
  // restart's launch waited for the whole build) while the engine builds; a bundle that comes out different (or a
  // failed build) follows as a rebuild does.
  options.onWeb?.(last.result); // (the engine's DOM scan says it again)
  let current: IslandsResult | undefined;
  void engine.then((r) => {
    if (!r) return;
    current = r;
    if (!r.ok || !fs.readFileSync(o.outFile).equals(last.bytes)) options.onRebuild?.({ ok: r.ok, ms: r.ms, error: r.error, modules: r.modules });
  }, (e: unknown) => options.onRebuild?.({ ok: false, ms: 0, error: buildError(e) }));
  return {
    ...last.result,
    ok: true,
    ms: performance.now() - t0,
    get bytes() { return current?.bytes ?? last.result.bytes; },
    get modules() { return current?.modules ?? last.result.modules; },
    get instrumentation() { return current ? current.instrumentation : last.result.instrumentation; },
    get serverStyles() { return current ? current.serverStyles : last.result.serverStyles; },
    get web() { return current?.web ?? last.result.web; },
    get webDeps() { return current ? current.webDeps : last.result.webDeps; },
    get dom() { return current?.dom ?? last.result.dom; },
    read: () => (current ? fs.readFileSync(o.outFile) : last.bytes),
    latest: async () => { await current?.latest?.(); },
    ensure: async (id) => (await engine)!.ensure!(id),
    close: async () => {
      closed = true;
      if (started) await (await engine)?.close?.();
      await recording;
    },
  };
}

// The record of the last full dev build (`<outFile>.inputs.json`): the files it read (its source map's sources, and the
// project's config and env files), their folders (a file added there may resolve instead: a .native variant), with
// their file stamps, the bundle's hash, and what the build said (web islands, DOM findings). A session whose salt
// (next-native's compiler, Rolldown, the platform, the shell's NEXT_PUBLIC_* variables, the app's client modules) and
// inputs are all as recorded, whose bundle on disk is the recorded one, and whose client env (clientEnv: next.config's
// `env`, basePath, images…) is the recorded one, starts from it. Only builds that no save overlapped are recorded. A
// client env key may differ only when next.config computes it anew at each load (`volatile`: two loads in a row gave
// two values; Edge's NEXT_PUBLIC_APP_BUILD_TIME, `new Date()`, missed the record every time): it keeps the recorded
// value. One that next.config takes from a shell variable or a file it reads is no match: built with the new value.
const CONFIG_FILE = /^(next\.config\.[cm]?[jt]s|next-native\.config\.json|[jt]sconfig\.json|package\.json|\.env(\..*)?|babel\.config\.\w+|\.babelrc)$/;
interface SessionRecord { salt: string; hash: string; stats: Record<string, string>; result: IslandsResult; env: Record<string, string>; volatile: string[] }

const statOf = (file: string): { changed: number; sig: string } | null => {
  try {
    const s = fs.statSync(file);
    return { changed: Math.max(s.mtimeMs, s.ctimeMs), sig: stamp(s) };
  } catch {
    return null;
  }
};
const recordFile = (o: IslandsOptions) => o.outFile + '.inputs.json';

function sessionSalt(o: IslandsOptions): string {
  const compiler = path.join(PACKAGE_DIR, 'src', 'compiler');
  const own = fs.readdirSync(compiler).filter((f) => f.endsWith('.ts')).sort().map((f) => `${f}:${statOf(path.join(compiler, f))?.sig}`);
  const rolldown = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.resolve('rolldown'))), '..', 'package.json'), 'utf8')).version;
  const modules = discoverClientModules(o.projectDir, keyRoot(o), 'dev').modules.map((m) => `${m.key}=${m.file}`);
  return createHash('sha256').update(JSON.stringify([own, rolldown, o.platform ?? 'ios', SHELL_PUBLIC_ENV, o.moduleRoot, modules, instrumentationClient(o.projectDir)])).digest('hex');
}

function lastSession(o: IslandsOptions, salt: string): { result: IslandsResult; bytes: Buffer; env: Record<string, string>; volatile: string[] } | null {
  try {
    const rec = JSON.parse(fs.readFileSync(recordFile(o), 'utf8')) as SessionRecord;
    if (rec.salt !== salt || Object.entries(rec.stats).some(([f, sig]) => statOf(f)?.sig !== sig)) return null;
    const env = o.env ?? {}, volatile = new Set(rec.volatile ?? []);
    if ([...new Set([...Object.keys(env), ...Object.keys(rec.env ?? {})])].some((k) => env[k] !== rec.env?.[k] && !volatile.has(k))) return null;
    const bytes = fs.readFileSync(o.outFile);
    return createHash('sha256').update(bytes).digest('hex') === rec.hash ? { result: rec.result, bytes, env: rec.env, volatile: rec.volatile } : null;
  } catch {
    return null;
  }
}

function recordSession(o: IslandsOptions, r: IslandsResult, startedAt: number, volatile: string[]): void {
  try {
    fs.rmSync(recordFile(o), { force: true });
    const outDir = path.dirname(o.outFile);
    const map = JSON.parse(fs.readFileSync(o.outFile + '.map', 'utf8')) as { sources: string[] };
    // (not the entry's `added` module beside the bundle: written from the client modules, which the salt has)
    // (a web island's native copy, `<file>?nn-native.tsx`, is its file: without the query, or no file has the name and
    // no record was ever written for an app with web islands, each launch building everything again: Edge 44 s)
    const sources = new Set(map.sources.map((s) => path.resolve(outDir, s.replace(/\?[^/]*$/, ''))));
    // (not the files under the bundle's folder: written by the build and the companion, as css-modules/ class maps, so
    // newer than any build that wrote them: a cold session was never recorded)
    const files = [...[...sources].filter((f) => !f.startsWith(outDir + path.sep)), ...fs.readdirSync(o.projectDir).filter((f) => CONFIG_FILE.test(f)).map((f) => path.join(o.projectDir, f))];
    // (not the project's own folder: next dev and next-native write there; its config files are recorded themselves)
    const dirs = new Set(files.map((f) => path.dirname(f)).filter((d) => d !== o.projectDir));
    const stats: Record<string, string> = {};
    for (const f of [...files, ...dirs]) {
      const s = statOf(f);
      if (!s || s.changed >= startedAt) return; // (gone, or saved while it built: the bundle may hold the older one)
      stats[f] = s.sig;
    }
    const result = { ok: true, bytes: r.bytes, ms: r.ms, modules: r.modules, instrumentation: r.instrumentation, serverStyles: r.serverStyles, web: r.web, webDeps: r.webDeps, dom: r.dom, reactCompiler: r.reactCompiler };
    const hash = createHash('sha256').update(fs.readFileSync(o.outFile)).digest('hex');
    fs.writeFileSync(recordFile(o), JSON.stringify({ salt: sessionSalt(o), hash, stats, result, env: o.env ?? {}, volatile } satisfies SessionRecord));
  } catch {}
}

async function watchEngine(options: IslandsOptions, onEnvChange?: (names: string[], env: Record<string, string>) => void): Promise<IslandsResult> {
  const t0 = performance.now();
  // module ids are relative to the module root (Rolldown's cwd, islandsInput); hot.js maps them to registry keys
  // "[project]/<id>"
  const o = { ...options, projectDir: fs.realpathSync(options.projectDir) };
  const root = keyRoot(o);
  // New and removed client modules come as a patch, not a full build (Rolldown's dev engine re-transforms every module on
  // one): the entry imports the client modules from a real module of their loaders (`added`), which the engine watches;
  // rewriting it makes the engine send a patch of it and the new modules, which hot.js runs to update the running
  // registry (modules added, modules gone taken out).
  fs.mkdirSync(path.dirname(o.outFile), { recursive: true });
  const outputDir = fs.realpathSync(path.dirname(o.outFile));
  const addedFile = path.join(outputDir, path.basename(o.outFile, '.js') + '.added.js');
  const isAdded = (id: string) => id.endsWith('/' + path.basename(addedFile)) || id === path.basename(addedFile);
  const setAdded = (mods: { key: string; file: string }[], retry = '') => {
    const src = addedModule(mods) + retry;
    if (fs.readFileSync(addedFile, { encoding: 'utf8', flag: 'a+' }) !== src) fs.writeFileSync(addedFile, src);
  };
  const devEntry = () => islandsEntry(o.projectDir, root, 'dev', DEV_EXTRAS, 'eager', undefined, false, addedFile);
  let entry = devEntry();
  let failure: string | undefined;
  let dom: Pick<IslandsResult, 'web' | 'dom' | 'webDeps'> = { web: [], dom: [] };
  let scanned: DomScan | undefined; // the last whole-graph DOM scan's (its import graph grows with swapped-in modules)
  let webs: WebState = webState(); // the running engine's web islands (proxies, tags): new web islands join it (swappable)
  let code = entry.code; // what the running engine reads as its entry at a full build (its id map follows the modules)
  let adding: ((ok: boolean) => void) | undefined; // a patch of `added` awaited (restart)

  let reported: string | undefined; // the build error last reported, until a build succeeds
  // the modules of patches dropped for an unresolved import (or of ones held back since), until a clean bundle: the
  // engine counts them as delivered, and a later patch carries only its own save's. The fix patch goes out when it
  // registers them all again (the usual case: the broken file fixed); otherwise a sibling saved with it or while it
  // stayed broken would never reach the shells, so it becomes a full build
  const dropped = new Set<string>();
  // A swap's entry is the engine's graph at once, its bundle comes with the full build: an edit meanwhile (an existing
  // module now importing a new one) patches against that graph, calling the new module without carrying it, and a
  // shell still running the old bundle fails ("No factory registered"). Such patches wait for the swap's bundle.
  let held: (() => void)[] | undefined;
  const start = async (e: typeof entry): Promise<DevEngine> => {
    failure = undefined;
    reported = undefined;
    dropped.clear();
    fs.mkdirSync(path.dirname(addedFile), { recursive: true });
    setAdded(e.registry);
    // the DOM scan needs the whole graph: a one-shot build decides which islands the dev engine proxies (SPEC §12)
    // (a broken build reports its error from the dev engine below)
    let scanError: string | undefined;
    const scan = await withDomFallback(o, e, [], scanBuild, false)
      .catch((err) => {
        if (err instanceof DomStrictError) throw err;
        scanError = buildError(err);
        // Keep the engine watching a broken graph, but never publish its unscanned bundle.
        console.warn(`next-native: the DOM scan failed. Fix the following error to rebuild client components: ${buildError(err).split('\n').slice(0, 6).join('\n')}`);
        return null;
      });
    if (scan) {
      dom = { web: scan.web, dom: scan.dom, webDeps: scan.web.length ? scan.webDeps : undefined };
      scanned = scan.scan;
      if (!engineStarted) o.onWeb?.(dom);
      webs = { ...webState(scan.auto, false, scan.tags, scan.fallback, scan.guarded), tla: scan.tla, available: scan.available, hints: scan.hints };
    }
    code = e.code;
    const input = islandsInput(o, () => code, [refreshTransform(o.projectDir), ...(signals ? [signals.plugin] : [])], e.actions, webs);
    // The bundle runs as a classic script, where `import.meta` is a SyntaxError (zustand's devtools reads
    // import.meta.env). Release and one-shot IIFE builds already replace it with {}; the dev engine's ESM keeps it.
    const transform = { ...input.transform, define: { ...input.transform?.define, 'import.meta': '{}' } };
    const engine = await dev(
      { ...input, transform, experimental: { devMode: { implement: HOT_RUNTIME } } },
      // dev mode only writes ESM; with no imports or exports left, the wrapper makes it a classic script
      // `<outFile>.map` (no sourceMappingURL comment: the shells never read it), as patches carry theirs
      { file: o.outFile, format: 'esm', banner: '(function () {', footer: '})();', codeSplitting: false, sourcemap: 'hidden', strictExecutionOrder: STRICT_ORDER },
      {
        watch: signals?.watch, hotUpdate: !!signals,
        // after a failed full build the engine rebuilds instead of patching: the fix arrives as a new bundle
        onOutput: (r) => {
          // A queued native callback can outlive close() and the bundle on disk.
          if (stopped) return;
          // (a full build of ours, `held` set, reports its outcome itself: rebuilt)
          const previous = failure;
          failure = scanError ?? (r instanceof Error ? buildError(r) : unresolvedImports(fs.readFileSync(o.outFile, 'utf8')));
          if (failure === undefined) dropped.clear();
          // Rolldown can emit a bundle that still imports a missing package. Only a
          // clean bundle clears the overlay. Report a different error if the save changed it.
          if (previous !== undefined && previous !== failure && !held)
            o.onRebuild?.({ ok: failure === undefined, error: failure, ms: 0, modules: entry.modules });
        },
        onHmrUpdates: async (r) => {
          if (stopped) return;
          const now = Date.now();
          const batch = signals?.changed();
          const changedFiles = batch ? [...batch.keys()] : r instanceof Error ? [...saved.keys()] : r.changedFiles;
          // Acknowledge only the version handed to the engine. A later write
          // can already be on disk before its event or the first patch arrives.
          for (const f of changedFiles) {
            const value = fileStamp(f);
            if (batch && batch.get(f) !== value) continue;
            built.set(f, value);
            saved.delete(f);
          }
          // a patch that grew the graph (a new client module, a new import): saves near it may be missed (lostAfter)
          const size = engine.moduleGraph.getModuleIds().length;
          if (size > graphSize) [grewAt, graphSize] = [graphSize ? now : grewAt, size];
          // and the modules a patch carries (a new file comes in with the one importing it)
          if (!signals && !(r instanceof Error)) for (const { update } of r.updates) {
            if (update.type === 'Patch') for (const id of factoryIds(update.code)) built.set(path.resolve(root, id), fileStamp(path.resolve(root, id)));
          }
          if (r instanceof Error) {
            // One save can reach the watcher as two batches (on a busy host the file events of one write come further
            // apart than its 10 ms debounce): a valid file's second rebuild is a Noop, a broken one's reports the same
            // error again. That repeats nothing new, and the client would take it for the next save's outcome.
            const error = buildError(r);
            // the patch adding client modules failed: the full build that follows reports it; not for a deleted module
            // (`added` still imports it until the engine reads its rewrite: that patch follows)
            if (adding) return gone(error).length ? undefined : adding(false);
            // the entry (or its added modules) importing a deleted client module: the watcher's swap or restart follows
            // and reports any error that stays (the entry is ours; the shells would only flash this one)
            const files = new Set(entry.registry.map((m) => m.file));
            // The import trace of an ordinary missing relative import also ends at our entry.
            const cause = error.split(' is imported by the following path:')[0];
            if (error === reported || cause.includes(ENTRY.slice(1)) || cause.includes(path.basename(addedFile)) || gone(error).some((f) => files.has(f))) return;
            reported = error;
            return o.onRebuild?.({ ok: false, ms: 0, error, modules: entry.modules });
          }
          const previous = reported;
          reported = undefined;
          let refull = false;
          for (const { update } of r.updates) {
            // a deleted client module: the engine may rebuild the entry with the swapped-in code before the swap's own
            // build, a patch of the entry that a shell can only take by reloading; the swap's bundle follows anyway
            // (patch ids spell the virtual entry's \0 as text)
            if (update.type === 'Patch' && update.changedIds.some((id) => id.endsWith(ENTRY.slice(1)))) continue;
            // a swap's `added`: its bundle has it already
            if (update.type === 'Patch' && held && update.changedIds.every(isAdded)) continue;
            if (update.type === 'Patch') {
              // an import the engine could not resolve: a failed build (as a syntax error's), not a patch that cannot run
              const unresolved = unresolvedImports(update.code);
              if (unresolved) {
                // a package installed since the import failed: the engine keeps the external it made for that importer
                // (a save does not resolve it again), a new engine does (one full bundle, as a restart of dev)
                if (installedSince(o.projectDir, unresolved)) {
                  reopen();
                  continue;
                }
                if (adding && update.changedIds.some(isAdded)) adding(false);
                else if (unresolved !== reported) o.onRebuild?.({ ok: false, ms: 0, error: (reported = unresolved), modules: entry.modules });
                for (const id of factoryIds(update.code)) dropped.add(id);
                continue;
              }
              // After a failed full build the shell has no usable base for a patch.
              // Rolldown may still send one if the failure was an external import.
              if (failure !== undefined && !held && !adding) {
                refull = true;
                continue;
              }
              if (dropped.size) {
                const ids = new Set(factoryIds(update.code));
                if ([...dropped].every((id) => ids.has(id))) dropped.clear();
                else {
                  // a full bundle carries what the dropped patches did (still broken: onOutput reads the external again);
                  // a swap's patch of `added`: the restart's own full build (patchIn false)
                  for (const id of ids) dropped.add(id);
                  if (adding && update.changedIds.some(isAdded)) adding(false);
                  // A sibling changed while the importer is still broken. Keep
                  // its factories for the eventual full bundle. Rebuilding now
                  // loses the importer's path and can race the fixing save.
                  else if (previous?.startsWith('[UNRESOLVED_IMPORT]') && previous.includes(' in ')
                    && !update.changedIds.some(id => previous.includes(` in ${id}: module not found`))) {
                    reported = previous;
                    o.onRebuild?.({ ok: false, error: previous, ms: 0, modules: entry.modules });
                  } else refull = true;
                  continue;
                }
              }
              const send = () => o.onPatch?.({ modules: update.changedIds, code: update.code, ms: sinceSaved(changedFiles), map: update.sourcemap });
              const adds = adding && update.changedIds.some(isAdded);
              if (held && !adds) held.push(send);
              else send();
              if (adds) adding!(true);
            }
            else if (update.type === 'FullReload') {
              if (adding) adding(false);
              else await rebuilt(sinceSaved(changedFiles));
            }
          }
          if (refull) {
            const t = performance.now() - sinceSaved(changedFiles);
            restarting = restarting.then(() => full(t, async () => {
              engine.triggerFullBuild();
              await engine.ensureLatestBuildOutput();
            }));
          }
        },
      },
    );
    await engine.run();
    await engine.ensureCurrentBuildFinish();
    // an unresolved import: the scan's build reported it as Rolldown does, with its importer and code frame
    // (`as`: onOutput sets `failure`, which TypeScript's narrowing since `failure = undefined` above does not see)
    if ((failure as string | undefined)?.startsWith('[UNRESOLVED_IMPORT]') && scanError?.includes('[UNRESOLVED_IMPORT]')) failure = scanError;
    await engine.registerClient(CLIENT);
    return engine;
  };
  const gone = (error: string) => goneIn(root, error);
  const rebuilt = async (ms: number) => {
    await engine.ensureLatestBuildOutput();
    o.onRebuild?.({ ok: failure === undefined, ms, error: failure, modules: entry.modules });
  };

  // the module graph's size at the engine's last report, and when a patch last grew it (lostAfter)
  let graphSize = 0, grewAt = 0;
  let engineStarted = false, stopped = false;
  const built = new Map<string, string | undefined>(); // file -> stamp last reported by the engine
  const signals = watchMode() === 'events' ? undefined : graphSignals(o.projectDir, addedFile, built);
  let engine = await start(entry).catch(error => { signals?.close(); throw error; });
  engineStarted = true;
  const compiler = { reactCompiler: await reactCompilerSummary(o.projectDir, 'dev') };
  const first: IslandsResult = failure === undefined
    ? { ok: true, bytes: fs.statSync(o.outFile).size, ms: performance.now() - t0, modules: entry.modules, ...dom, ...compiler }
    : { ok: false, bytes: 0, ms: performance.now() - t0, modules: entry.modules, ...dom, ...compiler, error: failure };

  // The dev engine only watches files in its graph: a file that gains or loses "use client" changes the entry, one
  // that gains or loses "use web" or a .native variant changes how it resolves (SPEC §12). A new set of client modules
  // that the running engine can take (`swappable`: added ones native or new web islands, removed ones no web island)
  // goes in as a patch of `added`; anything else restarts it, with the whole graph's DOM scan.
  let shape = shapeOf(o.projectDir, entry);
  let restarting = Promise.resolve();
  const restart = () => {
    restarting = restarting.then(async () => {
      const next = devEntry();
      const nextShape = shapeOf(o.projectDir, next);
      if (nextShape.key === shape.key) return;
      const t = performance.now();
      const before = new Set(entry.modules), prev = entry.registry;
      if (next.instrumentation !== entry.instrumentation) o.browserScope = await instrumentationScope(o);
      const swap = nextShape.resolution === shape.resolution && next.actions === entry.actions && failure === undefined
        && await swappable(next).catch(() => false);
      entry = next;
      shape = nextShape;
      code = next.code;
      if (swap && await patchIn(next.registry)) {
        patched = new Set(next.modules.filter((k) => !before.has(k)));
        // the saves that changed the set: read by this patch (a module out of `added` stays in the engine's graph, and
        // a late second event of its save is no save the engine missed)
        const now = new Set(next.modules), had = new Map(prev.map((m) => [m.key, m.file]));
        for (const f of [...prev.filter((m) => !now.has(m.key)).map((m) => m.file), ...next.registry.filter((m) => !had.has(m.key)).map((m) => m.file)]) {
          built.set(f, fileStamp(f));
        }
        return o.onPatched?.({ ms: performance.now() - t, modules: entry.modules });
      }
      patched = new Set();
      await full(t, async () => {
        if (!swap) {
          await engine.close();
          engine = await start(entry);
          return;
        }
        // a patch that did not come: this build reads `added` as it is on disk
        engine.triggerFullBuild();
        await engine.ensureLatestBuildOutput();
      });
    });
  };
  /** A full bundle (`build`, then onRebuild); the patches the engine sends meanwhile go after it (`held`). */
  const full = async (t: number, build: () => Promise<unknown>) => {
    held = [];
    saved.clear();
    try {
      await build();
      await rebuilt(performance.now() - t);
    } finally {
      // after the bundle (they may repeat what it carries); a failed build's fix comes as a bundle
      const sends = held ?? [];
      held = undefined;
      if (failure === undefined) for (const send of sends) send();
    }
  };
  /** A new engine (its first build resolves every import again), its bundle sent as a full build. */
  function reopen() {
    restarting = restarting.then(() => full(performance.now(), async () => {
      await engine.close();
      engine = await start(entry);
    }));
  }
  // Rolldown 1.2.12's watcher misses a save that lands ~30 ms after a patch that grew the graph (it starts watching the
  // new files; every new client module's patch grows it): this watcher sees every save, and a module of the engine's
  // graph saved after what the engine last reported of it, LOST_MS later, gets a full build.
  const saved = new Map<string, number>(); // file -> when this watcher saw it saved
  let lostTimer: ReturnType<typeof setTimeout> | undefined;
  const lostCheck = () => {
    lostTimer = undefined;
    const left = ([, at]: [string, number]) => at + (signals ? LOST_MS : lostAfter(at, grewAt)) - Date.now();
    const due = [...saved].filter((e) => left(e) <= 0).map(([f]) => f);
    const lost = due.filter(f => fileStamp(f) !== built.get(f));
    for (const f of due) saved.delete(f);
    // (a graph-growing patch can still come before the next check and shorten a save's wait: checked again then)
    if (saved.size) lostTimer = setTimeout(lostCheck, Math.min(LOST_MS, ...[...saved].map(left)));
    if (!lost.length) return;
    console.warn(`next-native: the islands engine missed a save of ${lost.map((f) => path.relative(o.projectDir, f)).join(', ')}: a full build`);
    restarting = restarting.then(async () => {
      await engine.ensureCurrentBuildFinish();
      if (lost.some(f => fileStamp(f) !== built.get(f))) await full(performance.now(), async () => {
        engine.triggerFullBuild();
        await engine.ensureLatestBuildOutput();
      });
    });
  };
  let stubTimer: ReturnType<typeof setTimeout> | undefined;
  const fullBuild = () => {
    restarting = restarting.then(() => full(performance.now(), async () => {
      engine.triggerFullBuild();
      await engine.ensureLatestBuildOutput();
    }));
  };
  /** Writes `added` and waits for the engine's patch of it (sent to the shells as it comes); false: no patch came. */
  const patchIn = (mods: { key: string; file: string }[]) => new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => done(false), PATCH_WAIT_MS);
    // the engine's watcher missed the write (as any save right after a patch that grew the graph): once more
    const again = setTimeout(() => {
      if (signals) signals.notify(addedFile);
      else setAdded(mods, '// again\n');
    }, RETRY_MS);
    const done = (ok: boolean) => {
      clearTimeout(timer);
      clearTimeout(again);
      adding = undefined;
      resolve(ok);
    };
    adding = done;
    setAdded(mods);
    signals?.notify(addedFile);
  });
  let patched = new Set<string>(); // the modules the last change sent as a patch
  /** Whether the running engine can take `next`'s client modules. A removed module was no web island and no DOM
   *  finding's, or an auto web island whose proxy only `added` imports (it leaves with its findings). The added ones' own DOM scan (a build of their graph only; dom.ts' cache has the modules any scan of
   *  this process read) decides as the whole scan would; a module that needs a DOM becomes a new web island here
   *  (its proxy, `webs`) when the engine has not loaded its code (or holds the very proxy it left with: one that comes
   *  back), nor that of a module tagged for it; one that comes back native over the proxy the engine holds restarts. Server children's
   *  client modules (WebDeps.client) follow the routes next dev compiled since: recomputed over the scans' graphs. */
  const swappable = async (next: typeof entry): Promise<boolean> => {
    if (!scanned) return false;
    const known = new Set(entry.modules), kept = new Set(next.modules);
    const flagged = new Set([...dom.web.map((m) => m.key), ...dom.dom.map((f) => f.boundary)]);
    const gone = dom.web.filter((m) => !kept.has(m.key) && known.has(m.key));
    if (entry.modules.some((k) => !kept.has(k) && flagged.has(k) && !gone.some((m) => m.key === k))) return false;
    if (gone.some((m) => m.reason !== 'auto' || m.exports || !(engine.moduleGraph.getModuleInfo(m.file)?.importers ?? []).every(isAdded))) return false;
    const added = next.registry.filter((m) => !known.has(m.key));
    if (added.length) {
      // the namespaces are used, as the registry uses them (unused ones would be shaken out with their DOM uses)
      const lines = [...added.map((m, i) => `import * as m${i} from ${JSON.stringify(m.file)};`), `globalThis.__nnScan = [${added.map((_, i) => `m${i}`)}];`];
      const only = { ...next, registry: added, modules: added.map((m) => m.key), code: lines.join('\n') };
      const sub = await withDomFallback(o, only, [], scanBuild, false);
      if (sub.hints.some(h => !h.reason.startsWith('Web island.'))) return false; // refresh the entry's diagnostics
      // a module's DOM use that the whole build kept and theirs shook out: the whole scan might have followed it (not
      // the added modules' own: both read them through the registry's namespace, theirs as the files are now)
      const roots = new Set(added.map((m) => m.file));
      // a module whose effects are guarded now (or no longer): its `react` import resolves elsewhere, a full build
      if ([...sub.guarded.keys()].some((id) => !webs.guarded.has(id)) || [...webs.guarded.keys()].some((id) => roots.has(id) && !sub.guarded.has(id))) return false;
      if ([...sub.scan.graph.keys()].some((id) => !roots.has(id) && scanned!.uses.has(id) && !sub.scan.uses.has(id))) return false;
      // a new module with a top-level await: stubbed in the engine's build too (WebState.tla), a full build
      if ([...sub.tla].some((id) => !webs.tla?.has(id))) return false;
      const webFiles = new Set(dom.web.map((m) => m.file));
      const fresh = sub.web.filter((m) => !webFiles.has(m.file));
      // The runtime fallback sets are emitted with the entry. A late opt-in needs a new entry too.
      if (fresh.some((m) => m.reason === 'on error' || m.file.includes(`${path.sep}node_modules${path.sep}`))) return false;
      // one that comes back native, whose last load in the engine was its proxy (the engine keeps a module nothing imports)
      const subWeb = new Set(sub.web.map((m) => m.file));
      if (added.some((m) => !subWeb.has(m.file) && webs.proxied.has(m.file) && engine.moduleGraph.getModuleInfo(m.file))) return false;
      if (fresh.length || sub.tags.size) {
        // the engine's fallback list is its start's; code it has loaded stays as it is (a proxy, tags: transforms), but
        // a web island that comes back (an agent's undo, "use client" back) may find the whole proxy it left with: only
        // `added` imported it, its last load was that proxy (islands.ts webProxies), of the exports the file has now
        if (sub.fallback.some((k) => !webs.fallback.includes(k))) return false;
        const back = (m: (typeof fresh)[number]) => {
          const info = engine.moduleGraph.getModuleInfo(m.file);
          return !!info && m.reason === 'auto' && !m.exports && webs.proxied.get(m.file) === 'auto' && info.importers.every(isAdded)
            && !info.dynamicImporters.length && sameSet(info.exports, exportNames(fs.readFileSync(m.file, 'utf8'), m.file));
        };
        if ([...fresh.filter((m) => !back(m)).map((m) => m.file), ...sub.tags.keys()].some((id) => engine.moduleGraph.getModuleInfo(id))) return false;
        for (const [file, exports] of sub.auto) if (!webs.auto.has(file)) webs.auto.set(file, exports);
        for (const [id, tags] of sub.tags) webs.tags.set(id, tags);
        const findings = new Set(dom.dom.map(findingKey));
        dom = { web: [...dom.web, ...fresh].sort((a, b) => a.key.localeCompare(b.key)), dom: [...dom.dom, ...sub.dom.filter((f) => !findings.has(findingKey(f)))],
          webDeps: mergeDeps(dom.webDeps, sub.webDeps) };
      }
      for (const [id, deps] of sub.scan.graph) scanned.graph.set(id, deps);
      for (const id of roots) scanned.uses.delete(id);
      for (const [id, use] of sub.scan.uses) if (!scanned.uses.has(id)) scanned.uses.set(id, use);
    }
    if (gone.length) {
      for (const m of gone) webs.auto.delete(m.file);
      const keys = new Set(gone.map((m) => m.key));
      dom = { ...dom, web: dom.web.filter((m) => !keys.has(m.key)), dom: dom.dom.filter((f) => !keys.has(f.boundary)) };
    }
    if (dom.webDeps) dom = { ...dom, webDeps: { ...dom.webDeps, client: clientDeps(o, scanned.graph, new Set(dom.web.map((m) => m.file)), next.registry) } };
    return true;
  };
  const generated = new Set([o.outFile, addedFile].map((f) => path.join(outputDir, path.basename(f))));
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  // A missed save can overlap a slow build. Wait for its result before
  // deciding that a new engine is needed. Serialize with swaps and close().
  const recover = () => {
    // After a patch error the parent save bypasses HMR. Coalesce the batch
    // without the grace period for an in-flight full build.
    const error = failure, failedEngine = engine;
    clearTimeout(recoveryTimer);
    recoveryTimer = setTimeout(() => {
      restarting = restarting.then(async () => {
        if (engine !== failedEngine || failure !== error || stopped) return;
        await engine.ensureCurrentBuildFinish();
        if (failure === error && !stopped) await full(performance.now(), async () => {
          await engine.close();
          engine = await start(entry);
        });
      });
    }, error === undefined ? 0 : RETRY_MS);
  };
  const graphSaved = (abs: string) => {
    if (built.has(abs) && built.get(abs) === fileStamp(abs)) return;
    saved.set(abs, Date.now());
    signals?.notify(abs);
    lostTimer ??= setTimeout(lostCheck, LOST_MS);
  };
  const changed = (file: string) => {
    const rel = file.split(path.sep).join('/');
    if (ENV_FILE.test(rel)) return envSaved();
    if (rel === RECORD_FILE) return restart(); // the safety net recorded a component (web-islands-record.ts): a web island now
    // next dev compiled a route: its manifest may name a package's client component the registry lacks
    if (rel.endsWith('_client-reference-manifest.js') && rel.startsWith('.next/dev/server/app/')) return manifests();
    const abs = path.join(o.projectDir, file);
    if (generated.has(abs)) return;
    saved.delete(abs);
    if (!SOURCE.test(file) || WATCH_SKIP.test(rel) || rel.startsWith('../')) {
      if (signals?.files.has(abs)) graphSaved(abs);
      return;
    }
    if (path.basename(abs).startsWith('instrumentation-client.') && entry.instrumentation !== instrumentationClient(o.projectDir)) return restart();
    // Variants replace another module, never add a client entry. Only adding or
    // removing one changes resolution. Forward edits to the graph like any other save.
    const entryChanged = NATIVE_VARIANT.test(abs)
      ? shape.variants.has(abs) !== fs.existsSync(abs)
      : entry.modules.includes(moduleKey(root, abs)) !== has(hasUseClient, abs);
    if (entryChanged || shape.useWeb.has(abs) !== has(hasUseWeb, abs)) return restart();
    // A parent may have dropped the entire broken subtree. Check before
    // invalidating its old edges. A direct fix can still patch in place.
    const error = failure ?? reported;
    if (error && importsBrokenModule(engine, abs, error, root, o.projectDir)) return recover();
    // The failed graph may omit the import just supplied. Ignore unrelated
    // saves when the diagnostic identifies the missing module or importer.
    if (failure !== undefined) {
      const base = path.basename(abs).replace(SOURCE, '');
      const missing = [...failure.matchAll(/Could not resolve ['"]([^'"]+)['"]/g)];
      if (!missing.length || missing.some(([, spec]) => path.basename(spec).replace(SOURCE, '') === base || base === 'index')
        || failure.includes(rel) || failure.includes(path.relative(root, abs))
        || (!/Could not resolve ['"][^'"]+['"] in /.test(failure) && engine.moduleGraph.getModuleInfo(abs))) recover();
      return;
    }
    // a new file comes in with the patch or build that imports it; one nothing imports any more (out of `added`) is no
    // module of the islands, whatever the engine's graph still holds
    const info = engine.moduleGraph.getModuleInfo(abs);
    // A failed transform can temporarily lose its importers.
    if (!info || !(info.importers.length || info.dynamicImporters.length || (reported && signals?.files.has(abs)))) return;
    // a "use server" module: the islands hold one reference per export, made in a load hook the engine never runs again
    // for a save (no patch, no report): its body changed, nothing to build; a new or removed export, a full build at once
    // (the lost-save check would wait SLOW_LOST_MS for it; 33.6 s to a new action's reference: vela-dev-loop skeptic)
    const stub = serverStubSave(abs);
    if (stub === 'changed') {
      clearTimeout(stubTimer); // (one save can come as several events)
      stubTimer = setTimeout(fullBuild, 300);
    } else if (stub !== 'same') {
      graphSaved(abs);
    }
  };
  // An .env file of the app saved: next dev loads it again ("Reload env") and its client code gets the new NEXT_PUBLIC_*
  // values; the islands inline them (`env`, clientEnv) when the engine starts, so they kept the old ones until dev was
  // restarted (vela-dev-loop). A change of what they inline starts a new engine with it: a full bundle, as the web's
  // client code is compiled again (Chrome remounts the page's client components there too).
  let envTimer: ReturnType<typeof setTimeout> | undefined;
  const envSaved = () => {
    clearTimeout(envTimer);
    envTimer = setTimeout(() => void clientEnv(o.projectDir, 'dev').then((env) => {
      const was = o.env ?? {};
      const names = [...new Set([...Object.keys(was), ...Object.keys(env)])].filter((k) => was[k] !== env[k]).map((k) => k.replace(/^process\.env\./, '')).sort();
      if (!names.length) return;
      o.env = env;
      console.log(`next-native: ${names.join(', ')} changed (.env): the islands build again with the new values`);
      onEnvChange?.(names, env);
      reopen();
    }, (e: unknown) => console.warn(`next-native: could not read the .env files again: ${(e as Error).message}`)), 300);
  };
  let manifestTimer: ReturnType<typeof setTimeout> | undefined;
  const manifests = () => {
    clearTimeout(manifestTimer);
    manifestTimer = setTimeout(() => {
      const known = new Set(entry.modules);
      if (discoverClientModules(o.projectDir, root, 'dev').modules.some((m) => !known.has(m.key))) return restart();
      // the route's manifest names the client modules its Server Components render, which the web islands page carries
      // for a web island taking children (clientDeps): read again now, not at the next edit (a whole-page island's first
      // visit: the page was built before next dev compiled the route, without its page component: an empty island)
      restarting = restarting.then(() => {
        if (!dom.webDeps || !scanned) return;
        const client = clientDeps(o, scanned.graph, new Set(dom.web.map((m) => m.file)), entry.registry);
        if (JSON.stringify(client) === JSON.stringify(dom.webDeps.client)) return;
        dom = { ...dom, webDeps: { ...dom.webDeps, client } };
        o.onWebDeps?.();
      });
    }, 300);
  };

  // Verify graph inputs alongside new islands, directives and environment files.
  let stopWatching: () => void;
  if (watchMode() !== 'events') {
    const manifestsDir = path.join(o.projectDir, '.next/dev/server/app');
    const stop = pollFiles([o.projectDir], files => files.forEach(f => changed(path.relative(o.projectDir, f))),
      (f) => SOURCE.test(f) || ENV_FILE.test(f) || f === RECORD_FILE, 300, { files: signals?.files });
    const stopManifests = pollFiles([manifestsDir], manifests, (f) => f.endsWith('_client-reference-manifest.js'), 300, { hints: false });
    stopWatching = () => { stop(); stopManifests(); };
    // kqueue arms new file handles on the next poll. Cross that boundary
    // before returning so an immediate first save also takes the fast path.
    if (watchMode() === 'hybrid') await new Promise<void>(resolve => setImmediate(() => setImmediate(resolve)));
  } else {
    let live: () => void;
    const ready = new Promise<void>((r) => (live = r));
    const watcher = fs.watch(o.projectDir, { recursive: true }, (_event, file) => {
      live();
      if (file) changed(file);
    });
    stopWatching = () => watcher.close();
    await watching(o.projectDir, ready);
  }
  restart(); // what changed between the entry's scan and the watcher's start (nothing: no restart)

  return {
    ...first, ms: performance.now() - t0,
    get instrumentation() { return !!entry.instrumentation; },
    // Dev always bundles the reader. A server edit can add styles without
    // changing the client graph. Native starts JS only when the page needs it.
    serverStyles: true,
    get web() { return dom.web; },
    get webDeps() { return dom.webDeps; },
    get dom() { return dom.dom; },
    latest: () => restarting.then(() => engine.ensureLatestBuildOutput()),
    // A route's first visit: next dev compiled it and wrote its manifest, and a shell's screen already needs a package
    // client module the bundle lacks. The watcher's restart may not have started yet (its debounce): restart() reads
    // the manifests now (a no-op when the entry is the same), and the answer waits for that build.
    ensure: async (id: string): Promise<IslandsEnsure> => {
      const key = stripModuleSuffix(id);
      await restarting;
      if (!entry.modules.includes(key)) {
        restart();
        await restarting;
      }
      if (failure !== undefined) return { present: false, error: `the islands build failed: ${failure}` };
      if (entry.modules.includes(key)) return { present: true, ...(patched.has(key) ? { patch: true } : {}) };
      return { present: false, error: `neither the app's "use client" files nor next dev's compiled routes name ${key}` };
    },
    close: async () => {
      stopWatching();
      clearTimeout(manifestTimer);
      clearTimeout(lostTimer);
      clearTimeout(recoveryTimer);
      clearTimeout(stubTimer);
      clearTimeout(envTimer);
      await restarting;
      stopped = true;
      try { await engine.close(); } finally { signals?.close(); }
    },
  };
}

const findingKey = (f: DomFinding) => f.boundary + '\n' + f.module;

/** What web islands may be given (WebDeps), with what a new web island's scan adds (`client` is recomputed after). */
function mergeDeps(a: WebDeps | undefined, b: WebDeps | undefined): WebDeps {
  const out: WebDeps = { deps: { ...a?.deps }, locals: { ...a?.locals }, client: { ...a?.client }, ...(a?.lifted || b?.lifted ? { lifted: [...a?.lifted ?? []] } : {}) };
  for (const [key, d] of Object.entries(b?.deps ?? {})) {
    const had = out.deps[key];
    out.deps[key] = had ? { file: had.file, exports: [...new Set([...had.exports, ...d.exports])] } : d;
  }
  for (const [file, names] of Object.entries(b?.locals ?? {})) out.locals[file] = [...new Set([...out.locals[file] ?? [], ...names])];
  for (const l of b?.lifted ?? []) if (!out.lifted!.includes(l)) out.lifted!.push(l);
  return out;
}

/** The client modules of the dev entry's registry (its `$nnModules`). Run again by a patch (dev/hot.js: `__nnAdded` makes
 *  it accept its own update), it puts the new ones into the running registry and takes out the ones it had and lost. */
function addedModule(mods: { key: string; file: string }[]): string {
  return [
    '// next-native dev: the islands\' client modules (compiler/islands-dev.ts)',
    ...mods.map((m, i) => `import * as a${i} from ${JSON.stringify(m.file)};`),
    `export const added = {${mods.map((m, i) => `\n  ${JSON.stringify(m.key)}: () => a${i},`).join('')}${mods.length ? '\n' : ''}};`,
    'export const __nnAdded = true;',
    'const registry = globalThis.__nnRegistry;',
    'if (registry) {',
    '  for (const key of globalThis.__nnAddedKeys || []) if (!(key in added)) delete registry[key];',
    '  Object.assign(registry, added);',
    '  if (globalThis.__nnModulesAdded) globalThis.__nnModulesAdded();',
    '}',
    'globalThis.__nnAddedKeys = Object.keys(added);',
    '',
  ].join('\n');
}

/** fs.watch on macOS starts its FSEvents stream on another thread, and a file written before the stream runs is never
 *  reported: under heavy load that was a save right after the build (islands.test.ts' watch test waited forever). Until
 *  the watcher reports something, a file of next-native's own (.next-native/.watching, which the watcher then skips) is
 *  written again every 50 ms; after 15 s without an event, a warning. */
async function watching(projectDir: string, ready: Promise<void>): Promise<void> {
  const probe = path.join(projectDir, '.next-native', '.watching');
  fs.mkdirSync(path.dirname(probe), { recursive: true });
  let seen = false;
  void ready.then(() => (seen = true));
  for (const t0 = Date.now(); !seen && Date.now() - t0 < 15_000;) {
    fs.writeFileSync(probe, String(Date.now()));
    await Promise.race([ready, new Promise((r) => setTimeout(r, 50))]);
  }
  fs.rmSync(probe, { force: true });
  if (!seen) console.warn(`next-native: the file watcher reported nothing for 15 s: new "use client" files in ${projectDir} may go unseen`);
}

/** `test(file)`, false for deleted files and directories */
function has(test: (file: string) => boolean, file: string): boolean {
  try {
    return test(file);
  } catch {
    return false;
  }
}

/** What the dev engine cannot see change: the client modules, and how modules resolve: the files with "use web" and
 *  the .native variants. */
function shapeOf(projectDir: string, entry: { modules: string[]; instrumentation: string | null }) {
  const files = appSources(projectDir);
  const useWeb = files.filter((f) => has(hasUseWeb, f));
  const variants = files.filter((f) => NATIVE_VARIANT.test(f));
  const resolution = [entry.instrumentation ?? '', ...useWeb, '', ...variants].join('\n');
  return { key: [...entry.modules, '', resolution].join('\n'), resolution, useWeb: new Set(useWeb), variants: new Set(variants) };
}

/** The module ids a patch registers factories of (its changed modules, their importers, modules new with them). */
const factoryIds = (code: string) => [...code.matchAll(/registerFactory\("([^"\\]+)"/g)].map(([, id]) => id);

/** Rolldown's dev engine calls no onLog (where islandsInput makes UNRESOLVED_IMPORT an error): an import it cannot
 *  resolve that is no relative path stays in its output as an external, an import declaration that a classic script
 *  cannot run ("import call expects one or two arguments"). Its error message, or undefined. */
export function unresolvedImports(code: string): string | undefined {
  const found: string[] = [];
  // (a patch: under its module's region; the bundle: right after the wrapper's banner, for all modules)
  for (const [, region, lines] of code.matchAll(/^(?:\/\/#region ([^\n]+)|\(function\s*\(\)\s*\{)\n((?:\t?import\b[^\n]*\n)+)/gm)) {
    for (const [, spec] of lines.matchAll(/"((?:[^"\\\n]|\\.)*)";?\n/g)) {
      found.push(`[UNRESOLVED_IMPORT] Could not resolve '${spec}'${region ? ` in ${region}` : ''}: module not found`);
    }
  }
  return found.length ? found.join('\n') : undefined;
}

/** Failed resolution can leave Rolldown's reverse links empty. Walk forward
 *  from this save only, so a sibling save doesn't reparse the broken module. */
function importsBrokenModule(engine: DevEngine, file: string, error: string, root: string, projectDir: string): boolean {
  const broken = new Set<string>();
  for (const [, id] of error.matchAll(/Could not resolve ['"][^'"]+['"] in (.+?)(?:: module not found)?$/gm)) {
    // Rolldown uses its cwd, the strict tsconfig paths plugin uses projectDir.
    broken.add(path.resolve(root, id));
    broken.add(path.resolve(projectDir, id));
  }
  if (!broken.size || broken.has(file)) return false;
  const seen = new Set([file]);
  for (const id of seen) {
    const info = engine.moduleGraph.getModuleInfo(id);
    if (!info) continue;
    for (const dep of [...info.importedIds, ...info.dynamicallyImportedIds]) {
      if (broken.has(dep)) return true;
      seen.add(dep);
    }
  }
  return false;
}

/** Whether a package that `unresolvedImports`' message names is installed now (node_modules/<name>/package.json in the
 *  project's folder or above). */
export function installedSince(projectDir: string, message: string): boolean {
  return [...message.matchAll(/Could not resolve '([^'.\/][^']*)'/g)].some(([, spec]) => {
    const name = spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');
    for (let dir = projectDir; ; dir = path.dirname(dir)) {
      if (fs.existsSync(path.join(dir, 'node_modules', name, 'package.json'))) return true;
      if (path.dirname(dir) === dir) return false;
    }
  });
}

/** The module files a build error names that no longer exist (Rolldown: "Could not load <id>", ids from the module root). */
function goneIn(root: string, error: string): string[] {
  return [...error.matchAll(/Could not (?:load|resolve) '?([^'\s]+?)'?(?:[\s:]|$)/g)].map(([, f]) => path.resolve(root, f)).filter((f) => !fs.existsSync(f));
}

/** ms since the newest of the saved files was written */
function sinceSaved(files: string[]): number {
  const saved = Math.max(...files.map((f) => fs.statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? 0));
  return saved > 0 ? Date.now() - saved : 0;
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && b.every((x) => a.includes(x));
