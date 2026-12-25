// React Compiler for the islands (https://react.dev/learn/react-compiler). Next applies it to client code when
// next.config has `reactCompiler`; the islands are bundled by Rolldown instead, so they get it here, from the same
// babel-plugin-react-compiler the app installs for Next, run by Next's own compiled Babel. next-native.config.json
// `reactCompiler` (true, false or the plugin's options) overrides what next.config says.
//
// Babel is slow (~10–90 ms a module), so results are cached by content: in memory (the DOM fallback's second build, a
// dev session's scan and engine builds) and in .next-native/cache/react-compiler (rebuilds and dev restarts compile
// only what changed, and load the plugin only then).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import type { RolldownPlugin } from 'rolldown';
import { parseSync, transformSync } from 'rolldown/utils';
import { readConfig } from './config.ts';
import { nextConfig } from './next-config.ts';

const PACKAGE_DIR = fileURLToPath(new URL('../../', import.meta.url));
// Turbopack's test for a file the compiler may change: a hook call, JSX, or the opt-in directive
const MAY_COMPILE = /['"]use memo['"]|\Wuse[A-Z]|<\/|\/>/;
const PARSER_PLUGINS: Record<string, string[]> = { '.ts': ['typescript'], '.tsx': ['jsx', 'typescript'] };

export interface ReactCompilerSummary {
  /** what turned it on: "next.config" or "next-native.config.json" */
  from: string;
  /** components and hooks memoized, and the modules they are in */
  functions: number;
  modules: number;
  /** One report per skipped function, or per diagnostic when the function location is unknown. */
  skipped: string[];
  /** set when it is on but babel-plugin-react-compiler cannot be resolved from the project: nothing was compiled */
  missing?: string;
}

/** One module's result: the compiled code (null: nothing to memoize, the source stays) and what the compiler said.
 *  Dev: `map`, Babel's source map (the dev inspector's JSX locations are mapped back to the source through it). */
interface Compiled { code: string | null; functions: number; skipped: string[]; map?: { mappings: string } }
interface Setup {
  from: string;
  missing?: string;
  plugin: string;
  /** plugin version + options (+ dev): part of every cache key */
  salt: string;
  dev: boolean;
  options: Record<string, unknown>;
  cacheDir: string;
  memory: Map<string, Compiled>;
  /** the last islands build's modules (reactCompilerSummary) */
  byModule: Map<string, Compiled>;
  /** compiles under way, by cache key */
  running: Map<string, Promise<Compiled>>;
  /** misses compile on the thread pool (the options are structured-cloneable: not an option with a function) */
  pool: boolean;
}
type Babel = { transformAsync(code: string, o: object): Promise<{ code?: string | null; map?: { mappings: string } | null } | null> };
type CompilerLocation = { start: { line: number; column?: number } };
type CompilerDetail = {
  reason?: string;
  loc?: CompilerLocation | null;
  details?: { kind: string; loc?: CompilerLocation | null }[];
};
type CompilerEvent = { kind: string; fnLoc?: CompilerLocation | null; detail?: CompilerDetail & { options?: CompilerDetail } };

const setups = new Map<string, Promise<Setup | null>>();

/** The React Compiler setup of a project (once per process), or null when it is off. */
function setupOf(projectDir: string, mode: 'release' | 'dev'): Promise<Setup | null> {
  const key = `${mode}:${fs.realpathSync(projectDir)}`;
  if (!setups.has(key)) setups.set(key, (async () => {
    const own = readConfig(projectDir).reactCompiler;
    const value = own ?? await nextConfig(projectDir, mode).then((c) => c.reactCompiler, () => undefined);
    if (!value) return null;
    const { environment, ...rest } = (typeof value === 'object' ? value : {}) as { environment?: { enableJsxOutlining?: boolean } };
    // dev: a Fast Refresh edit resets the memo caches of the edited module's components (the plugin decides this
    // from NODE_ENV otherwise, which is not set here)
    const options = { ...rest, environment: { ...environment, enableResetCacheOnSourceFileChanges: mode === 'dev' } };
    const setup: Setup = {
      from: own === undefined ? 'next.config' : 'next-native.config.json',
      plugin: '', salt: '', options, dev: mode === 'dev',
      cacheDir: path.join(projectDir, '.next-native', 'cache', 'react-compiler'),
      memory: new Map(),
      byModule: new Map(),
      running: new Map(),
      pool: (() => { try { structuredClone(options); return true; } catch { return false; } })(),
    };
    try {
      const app = createRequire(path.join(projectDir, 'package.json'));
      setup.plugin = app.resolve('babel-plugin-react-compiler');
      const { version } = JSON.parse(fs.readFileSync(path.join(path.dirname(setup.plugin), '../package.json'), 'utf8'));
      setup.salt = JSON.stringify(setup.dev ? [version, options, 'source map'] : [version, options]);
      // Old cache entries can contain invalid identifiers generated by JSX outlining.
      if (environment?.enableJsxOutlining) setup.salt += ':checked-outlines';
    } catch {
      setup.missing = 'babel-plugin-react-compiler is not installed (npm install -D babel-plugin-react-compiler): client components are not compiled';
    }
    return setup;
  })());
  return setups.get(key)!;
}

/** What the compiler did in the last islands build of the project, or null when it is off. */
export async function reactCompilerSummary(projectDir: string, mode: 'release' | 'dev'): Promise<ReactCompilerSummary | null> {
  const setup = await setupOf(projectDir, mode);
  if (!setup) return null;
  // The native copy of a web island can reference the same compiled module twice.
  const modules = [...new Set(setup.byModule.values())];
  return {
    from: setup.from,
    functions: modules.reduce((n, m) => n + m.functions, 0),
    modules: modules.filter((m) => m.functions > 0).length,
    skipped: modules.flatMap((m) => m.skipped),
    ...(setup.missing ? { missing: setup.missing } : {}),
  };
}

/** Compiles one module, or returns its cached result. A web island's native copy (`<file>?nn-native.tsx`) is its file:
 *  one compile for both (Edge: 262 web islands compiled twice, 20 s of a cold dev build). */
async function compile(setup: Setup, root: string, id: string, code: string): Promise<Compiled> {
  const file = id.replace(/\?nn-native\.\w+$/, '');
  const key = createHash('sha256').update(setup.salt).update('\0').update(file).update('\0').update(code).digest('hex').slice(0, 32);
  const cached = path.join(setup.cacheDir, `${key}.json`);
  let hit = setup.memory.get(key);
  if (!hit) {
    try {
      const saved = JSON.parse(fs.readFileSync(cached, 'utf8')) as Compiled & { diagnosticSites?: number | boolean };
      // Older reports missed nested error locations. Keep hits for modules with no skips.
      if (saved.diagnosticSites === 2 || !saved.skipped.length) hit = saved;
    } catch {}
  }
  if (hit) return setup.memory.set(key, hit), hit;
  // (the dev engine and the web islands page ask for one module at once)
  let running = setup.running.get(key);
  if (!running) {
    const job: Job = { root, file, code, plugin: setup.plugin, options: setup.options, dev: setup.dev };
    // a save's few misses while no thread is alive (the pool's end IDLE_MS after the last compile) compile here: a new
    // thread loads Babel and the plugin first, 40-60 ms → 240-300 ms a save (edge-cold-dev-build skeptic). More misses
    // within a second (a cold build's hundreds) go to the pool.
    const now = performance.now();
    recentMisses = [...recentMisses.filter((t) => now - t < 1000), now];
    const here = !setup.pool || poolFailed || (!threads?.alive() && recentMisses.length <= SAVE_MISSES);
    running = (here ? compileHere(job) : pool().run(job).catch(() => compileHere(job))).then((out) => {
      setup.memory.set(key, out);
      setup.running.delete(key);
      fs.mkdirSync(setup.cacheDir, { recursive: true });
      fs.writeFileSync(cached, JSON.stringify(out.skipped.length ? { ...out, diagnosticSites: 2 } : out));
      return out;
    });
    setup.running.set(key, running);
  }
  return running;
}

/** What a compile needs, sent to a pool thread as is (`options`: the plugin's, structured-cloneable: Setup.pool). */
interface Job { root: string; file: string; code: string; plugin: string; options: Record<string, unknown>; dev: boolean }

const babels = new Map<string, Babel>();
async function compileHere({ root, file, code, plugin, options, dev }: Job): Promise<Compiled> {
  const rel = path.relative(root, file);
  const out: Compiled = { code: null, functions: 0, skipped: [] };
  // A single function may have several failed memoization checks. Keep the first
  // report's position and each distinct reason, even when the events interleave.
  const groups = new Map<string, { index: number; line: number; reasons: Set<string> }>();
  const logger = {
    logEvent(_: string, e: CompilerEvent) {
      if (e.kind === 'CompileSuccess') out.functions++;
      else if (e.kind === 'CompileError' || e.kind === 'PipelineError') {
        const reason = e.detail?.reason ?? e.detail?.options?.reason ?? e.kind;
        const pos = e.fnLoc?.start;
        // A single expression in a nested handler can prevent optimization of the
        // entire component. Link to that expression, but still group by function.
        const details = e.detail?.details ?? e.detail?.options?.details;
        const site = e.detail?.loc?.start?.line ?? e.detail?.options?.loc?.start?.line
          ?? details?.find(d => d.kind === 'error' && d.loc?.start)?.loc?.start.line;
        if (pos?.column == null) {
          const line = site ?? pos?.line;
          out.skipped.push(`${rel}${line == null ? '' : `:${line}`}: ${reason}`);
          return;
        }
        const key = `${pos.line}:${pos.column}`;
        let group = groups.get(key);
        if (!group) {
          group = { index: out.skipped.length, line: site ?? pos.line, reasons: new Set() };
          groups.set(key, group);
        }
        group.reasons.add(reason);
        out.skipped[group.index] = `${rel}:${group.line}: ${[...group.reasons].join(', ')}`;
      }
    },
  };
  let babel = babels.get(root);
  if (!babel) babels.set(root, babel = createRequire(path.join(root, 'package.json'))('next/dist/compiled/babel/core') as Babel);
  // a module Babel's parser rejects (`import { type A as B } … export { type B }`: "Export 'B' is not defined", tablecn)
  // stays as written (the compiler is an optimization; Rolldown parses it): reported as skipped, never a failed build
  let result: Awaited<ReturnType<Babel['transformAsync']>> = null;
  try {
    result = await babel.transformAsync(code, {
      filename: file, babelrc: false, configFile: false, sourceMaps: dev,
      parserOpts: { plugins: PARSER_PLUGINS[path.extname(file)] ?? ['jsx'] },
      plugins: [[plugin, { ...options, logger }]],
    });
  } catch (e) {
    const reason = String((e as Error)?.message ?? e).replace(/^\/[^:]*: /, '').split('\n')[0];
    out.functions = 0;
    out.skipped.push(`${rel}: not parsed by Babel (${reason})`);
  }
  if (out.functions && result?.code) {
    // The optional JSX outlining pass in React Compiler 1.0 can turn an
    // attribute such as aria-pressed into an invalid local binding. Retry
    // from the original source once, keeping the other compiler settings.
    const environment = options.environment as { enableJsxOutlining?: boolean };
    if (environment.enableJsxOutlining && parseSync(file.replace(/\.m?js$/, '.jsx'), result.code).errors.length) {
      const retry = await compileHere({
        root, file, code, plugin, dev,
        options: { ...options, environment: { ...environment, enableJsxOutlining: false } },
      });
      retry.skipped.push(`${rel}: skipped JSX outlining because the compiler generated invalid syntax`);
      return retry;
    }
    out.code = result.code;
    if (dev && result.map) out.map = { mappings: result.map.mappings };
  }
  return out;
}

// Babel runs on one thread at ~10–90 ms a module: a big app's cold build waited minutes on it (Edge: 1,100 modules, 90 s
// of a 197 s dev build, the companion's answers stalled meanwhile). Misses go to a pool of threads, each this module
// run as a worker; idle threads end after IDLE_MS, and never hold the process open. A thread that fails (no Babel there,
// a Node without type stripping in workers) leaves the job to this thread.
const IDLE_MS = 20_000;
let poolFailed = false; // a thread failed: this thread compiles from then on
// compile: the misses of the last second (Babel may run without yielding: the misses queued behind a compile here come
// right after it), and how many of them compile here while no thread is alive (a save of a module or two)
let recentMisses: number[] = [];
const SAVE_MISSES = 2;
let threads: ReturnType<typeof makePool> | undefined;
const pool = () => (threads ??= makePool(Math.max(1, Math.min(8, os.availableParallelism() - 2))));
function makePool(size: number) {
  type Pending = { job: Job; resolve: (c: Compiled) => void; reject: (e: unknown) => void };
  const idle: Worker[] = [], waiting: Pending[] = [], busy = new Map<Worker, Pending>();
  let live = 0, timer: NodeJS.Timeout | undefined;
  const spawn = () => {
    live++;
    const w = new Worker(new URL(import.meta.url), { workerData: { nnReactCompiler: true }, resourceLimits: { maxYoungGenerationSizeMb: 64 } });
    w.on('message', (out: Compiled) => { busy.get(w)?.resolve(out); busy.delete(w); give(w); });
    const fail = (e: unknown) => {
      busy.get(w)?.reject(e);
      busy.delete(w);
      if (poolFailed) for (const p of waiting.splice(0)) p.reject(e); // (they compile on this thread)
    };
    w.on('error', (e) => { poolFailed = true; fail(e); });
    w.on('exit', () => { live--; idle.splice(idle.indexOf(w) >>> 0, 1); fail(new Error('the React Compiler thread exited')); });
    return w;
  };
  const give = (w: Worker) => {
    const next = waiting.shift();
    if (!next) {
      idle.push(w);
      w.unref();
      clearTimeout(timer);
      timer = setTimeout(() => { for (const t of idle.splice(0)) void t.terminate(); }, IDLE_MS).unref();
      return;
    }
    w.ref();
    busy.set(w, next);
    w.postMessage(next.job);
  };
  return {
    alive: () => live > 0,
    run: (job: Job) => new Promise<Compiled>((resolve, reject) => {
      waiting.push({ job, resolve, reject });
      const w = idle.pop() ?? (live < size ? spawn() : undefined);
      if (w) give(w);
    }),
  };
}
if (!isMainThread && (workerData as { nnReactCompiler?: boolean } | null)?.nnReactCompiler) {
  parentPort!.on('message', (job: Job) => void compileHere(job).then((out) => parentPort!.postMessage(out)));
}

/**
 * Compiles the app's own modules (not node_modules or next-native's runtime) that have JSX or call a hook; first in
 * the transform chain, as the compiler wants its input close to the source (TypeScript and JSX stay for Rolldown).
 * `record`: this build is the islands bundle, whose results reactCompilerSummary reports.
 */
export function reactCompiler(projectDir: string, mode: 'release' | 'dev', record = true): RolldownPlugin {
  const root = fs.realpathSync(projectDir); // module ids are real paths
  let setup: Setup | null = null;
  return {
    name: 'nn-react-compiler',
    async buildStart() {
      setup = await setupOf(projectDir, mode);
      if (record) setup?.byModule.clear();
    },
    transform: {
      filter: { id: { include: /\.(tsx|ts|jsx|js|mjs)$/, exclude: /[\\/]node_modules[\\/]/ }, code: MAY_COMPILE },
      async handler(code, id) {
        if (!setup || setup.missing || !id.startsWith(root + path.sep) || id.startsWith(PACKAGE_DIR)) return null;
        const out = await compile(setup, root, id, code);
        if (record) setup.byModule.set(id, out);
        if (out.code === null) return null;
        return out.map ? devJsx(id, out.code, out.map) : { code: out.code };
      },
    },
  };
}

/**
 * Dev: JSX of a compiled module → jsxDEV calls whose `source` (the dev inspector's JSX locations,
 * runtime/dev/inspect.js) points at the module's own source, not at Babel's output: Oxc's development transform
 * gives positions in the compiled code, which Babel's source map takes back.
 */
function devJsx(id: string, code: string, map: { mappings: string }): { code: string; moduleType?: 'js' } {
  const out = transformSync(id, code, { jsx: { runtime: 'automatic', development: true } });
  if (out.errors.length) return { code }; // Rolldown reports it with its code frame
  const lines = decodeMappings(map.mappings);
  const mapped = out.code.replace(/lineNumber: (\d+),(\s*)columnNumber: (\d+)/g, (m, line: string, space: string, column: string) => {
    const o = originalPosition(lines, Number(line), Number(column) - 1);
    return o ? `lineNumber: ${o.line},${space}columnNumber: ${o.column + 1}` : m;
  });
  return { code: mapped, moduleType: 'js' };
}

/** Source map v3 mappings → per generated line: [generated column, original line, original column] (all 0-based). */
function decodeMappings(mappings: string): [number, number, number][][] {
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let origLine = 0, origColumn = 0;
  return mappings.split(';').map((segments) => {
    let column = 0;
    const out: [number, number, number][] = [];
    for (const segment of segments.split(',')) {
      if (!segment) continue;
      const fields: number[] = [];
      for (let i = 0, value = 0, shift = 0; i < segment.length; i++) {
        const digit = B64.indexOf(segment[i]);
        value += (digit & 31) << shift;
        if (digit & 32) { shift += 5; continue; }
        fields.push(value & 1 ? -(value >>> 1) : value >>> 1);
        value = shift = 0;
      }
      column += fields[0];
      if (fields.length < 4) continue;
      origLine += fields[2];
      origColumn += fields[3];
      out.push([column, origLine, origColumn]);
    }
    return out;
  });
}

/** The original position of a generated line (1-based) and column (0-based): the closest segment at or before it. */
function originalPosition(lines: [number, number, number][][], line: number, column: number): { line: number; column: number } | null {
  let best: [number, number, number] | undefined;
  for (const s of lines[line - 1] ?? []) if (s[0] <= column) best = s;
  return best ? { line: best[1] + 1, column: best[2] } : null;
}
