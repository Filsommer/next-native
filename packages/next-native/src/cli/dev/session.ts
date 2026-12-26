// What every target of a `next-native dev` session shares (commands/dev.ts runs the session; ios: commands/dev.ts,
// android: android/dev.ts): the target syntax, the context a target starts in, `.next-native/dev.json`, the native
// watch helpers, and the restart of a session whose linked next-native checkout changed.
import { pollFiles } from '../../compiler/poll-files.ts';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Compiler } from '../compiler.ts';
import type { NextDevServer } from '../next.ts';
import { iosPaths, pkgDir, type Project } from '../project.ts';
import { log, style, UserError } from '../util/log.ts';
import { progressSpinner } from '../util/progress.ts';
import { plainText } from './logs.ts';
import type { Timeline } from '../util/timeline.ts';
import type { Companion } from './companion.ts';
import type { DeviceHub, DeviceInfo } from './hub.ts';
import type { LogBuffer } from './logs.ts';

export type Platform = 'ios' | 'android';

/** One target of `dev ios android …`: a platform and the flags written after it. */
export interface DevTarget {
  platform: Platform;
  /** `--device [name|id]`: a physical device ('' = the connected one; Android: a serial or model name, an emulator too). */
  device?: string;
  /** iOS: `--sim <udid>`, `--slim`, `--headless`. */
  sim?: string;
  slim?: boolean;
  headless?: boolean;
  /** The route the app opens on (default: the config's initialRoute). */
  route?: string;
  /** Android: `--engine`, `--hermes-variant`, `--inspector-port`, `--no-build-server`. */
  engine?: string;
  hermesVariant?: string;
  inspectorPort?: string;
  noBuildServer?: boolean;
}

export interface DevArgs {
  targets: DevTarget[];
  host?: string;
  port: number;
  /** null: the default (3101), the next free one when taken. */
  companionPort: number | null;
  verbose: boolean;
  /** `--no-prewarm`: next dev compiles each route only when the app first asks for it (dev/prewarm.ts). */
  prewarm: boolean;
}

const targetFlags = new Set(['--device', '--serial', '--sim', '--slim', '--headless', '--route', '--engine', '--hermes-variant', '--inspector-port', '--no-build-server']);
const valueFlags = new Set(['--serial', '--sim', '--route', '--engine', '--hermes-variant', '--inspector-port', '--port', '--companion-port']);
const platforms = new Set<string>(['ios', 'android']);

/**
 * `dev <platform> [its flags] [<platform> [its flags]]… [shared flags]`: each platform word starts a target and the
 * target flags after it are its own (`dev ios --device android --device`: the iPhone and the Android phone;
 * `dev ios android`: a simulator and an emulator). `--device` takes a value unless a flag, a platform word or nothing
 * follows. Shared: `--host`, `--port`, `--companion-port`, `--verbose`, `--no-prewarm` (`--app`: main.ts, every command). `--serial <id>` = Android's `--device <id>`.
 */
export function parseDevArgs(argv: string[]): DevArgs {
  const out: DevArgs = { targets: [], port: 3000, companionPort: null, verbose: false, prewarm: true };
  let cur: DevTarget | undefined;
  // flags before the first platform word are the first target's (`dev --sim X ios` = `dev ios --sim X`)
  const first = argv.findIndex((x) => platforms.has(x));
  if (first > 0) argv = [argv[first], ...argv.slice(0, first), ...argv.slice(first + 1)];
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let inline: string | undefined;
    if (a.startsWith('--') && a.includes('=')) [a, inline] = [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)];
    if (platforms.has(a)) {
      out.targets.push((cur = { platform: a as Platform }));
      continue;
    }
    if (!a.startsWith('--')) throw new UserError(`unexpected "${a}": targets are ios and android (next-native dev ios android)`);
    const next = argv[i + 1];
    const value = (): string => {
      if (inline !== undefined) return inline;
      if (next === undefined || next.startsWith('--')) throw new UserError(`${a} needs a value`);
      i++;
      return next;
    };
    if (a === '--device') {
      const bare = inline === undefined && (next === undefined || next.startsWith('-') || platforms.has(next));
      const v = bare ? '' : value();
      target(a).device = v;
      continue;
    }
    if (targetFlags.has(a)) {
      const t = target(a);
      const v = valueFlags.has(a) ? value() : undefined;
      if (a === '--serial') t.device = v;
      else if (a === '--sim') t.sim = v;
      else if (a === '--slim') t.slim = true;
      else if (a === '--headless') t.headless = true;
      else if (a === '--route') t.route = v;
      else if (a === '--engine') {
        // the islands' engine (android/scripts/js-engines.mjs ENGINES; QuickJS-ng was removed by lean-audit)
        if (v !== 'hermes' && v !== 'none') throw new UserError(`--engine ${v}: hermes (the default) or none (client components do not run: their server children show)`);
        t.engine = v;
      }
      else if (a === '--hermes-variant') t.hermesVariant = v;
      else if (a === '--inspector-port') t.inspectorPort = v;
      else if (a === '--no-build-server') t.noBuildServer = true;
      continue;
    }
    if (a === '--port') out.port = port(a, value());
    else if (a === '--host') out.host = value();
    else if (a === '--companion-port') out.companionPort = port(a, value());
    else if (a === '--verbose') out.verbose = true;
    else if (a === '--no-prewarm') out.prewarm = false;
    else throw Object.assign(new UserError(`unknown option '${a}'`), { code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' }); // main.ts suggests the spelling
  }
  if (!out.targets.length) {
    throw new UserError('expected a target: next-native dev ios | dev android | dev ios android (each with [--device [name]])');
  }
  for (const t of out.targets) {
    if (t.platform === 'android' && (t.sim !== undefined || t.slim || t.headless)) throw new UserError('--sim, --slim and --headless are iOS flags (Android: --device <serial|name>)');
    if (t.platform === 'ios' && t.sim !== undefined && t.device !== undefined) throw new UserError('pass --sim or --device, not both');
  }
  return out;

  function target(flag: string): DevTarget {
    if (!cur) throw new UserError(`${flag} belongs to a target: next-native dev ios ${flag} …`);
    return cur;
  }
}

function port(flag: string, v: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new UserError(`${flag} ${v}: not a port`);
  return n;
}

/** What a target starts with: the project, the shared servers, the session's timeline and stop list. */
export interface DevContext {
  progress: ReturnType<typeof startupProgress>;
  p: Project;
  compiler: Compiler;
  tl: Timeline;
  verbose: boolean;
  /** next dev's port (decided before it listens) and the server once it does. */
  next: { port: number; server: Promise<NextDevServer> };
  /** The companion of a platform (one per platform; every device of it connects there). */
  companion(platform: Platform): Promise<Companion>;
  /** Android: the islands debugger the companion bridges (its port set by the first Android target). */
  androidDebugger?: { port: number; title: string };
  /** Shared by iPhone targets. Simulators use loopback even in a mixed session. */
  phone?: { host: string; token: string };
  logs: LogBuffer;
  stops: (() => unknown)[];
  /** Step name prefix when the session has several targets (`ios: install`). */
  prefix: string;
  /** Memoised per session (one compile JVM for every Android target). */
  once<T>(key: string, make: () => T): T;
}

export const startupSpinner = progressSpinner<DevTarget>;

/** Building and booting overlap. Report only the work that is still pending.
 * The final timeline gives exact durations once all the targets have started. */
export function startupProgress(target: DevTarget, prefix: string, spinner?: ReturnType<typeof startupSpinner>) {
  const label = plainText(prefix || (target.platform === 'ios' ? 'iOS · ' : 'Android · '));
  const device = target.platform === 'ios' && target.device === undefined ? 'simulator' : 'device';
  const start = Date.now();
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    spinner?.update(target, '');
  };
  const stage = (message: string, announce = true) => {
    if (stopped) return;
    if (spinner) return spinner.update(target, label + message);
    if (announce) log.step(label + message);
    clearInterval(timer);
    timer = setInterval(() => {
      log.step(`${label}${message} (${Math.round((Date.now() - start) / 1000)} s elapsed)`);
    }, 10_000);
    timer.unref();
  };
  stage(`Preparing the ${device} and the native app…`);
  let first = true;
  // The other task can finish after a failed startup. Never restart its timer.
  const prepared = (waiting: string) => {
    if (stopped) return;
    if (first) stage(waiting);
    else stage('Waiting for the development server…', false);
    first = false;
  };
  return {
    deviceReady: (name?: string) => prepared(`${name ? plainText(name) : device === 'simulator' ? 'Simulator' : 'Device'} ready. Building the native app…`),
    buildReady: () => prepared(`Build complete. Waiting for the ${device}…`),
    install: (androidPhone = false) => stage(androidPhone ? 'Installing… Approve the install on your phone if asked.' : 'Installing the app if needed…'),
    launch: () => stage('Launching the app…'),
    connecting: () => {
      const iphone = target.platform === 'ios' && target.device !== undefined;
      stage(iphone ? 'Allow Local Network access on your iPhone if asked…' : 'Waiting for the app to connect…', iphone);
    },
    stop,
  };
}

/** What `.next-native/dev.json` records per target (agent commands, `logs`, `mcp`). */
export interface SessionTarget {
  /** `sim` | `device` (iOS) | `android` */
  platform: 'sim' | 'device' | 'android';
  /** simulator UDID / CoreDevice id / adb serial */
  target: string;
  label: string;
  /** a short name the device logs carry (`iPhone 17 Pro`, `Pixel 9 Pro`) */
  name?: string;
  companion: string;
  bundleId: string;
  set?: string;
  env: Record<string, string>;
  /** the dev process that serves it (another terminal's `dev` of the same app keeps its own targets) */
  pid?: number;
}

const alive = (pid: number | undefined) => { try { return !!pid && (process.kill(pid, 0), true); } catch { return false; } };
type SessionFile = { pid: number; startedAt: string; next: string; targets: SessionTarget[] } & SessionTarget;
const readSessionFile = (p: Project): SessionFile | null => { try { return JSON.parse(fs.readFileSync(iosPaths(p).devSession, 'utf8')); } catch { return null; } };
function saveSession(p: Project, s: { pid: number; startedAt: string; next: string; targets: SessionTarget[] }): void {
  fs.mkdirSync(p.out, { recursive: true });
  // (`dev --device`: NN_COMPANION carries the LAN token; the owner only, an earlier session's file too)
  fs.writeFileSync(iosPaths(p).devSession, JSON.stringify({ pid: s.pid, startedAt: s.startedAt, next: s.next, ...s.targets[0], targets: s.targets }, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(iosPaths(p).devSession, 0o600);
}

/** `.next-native/dev.json`: how agent commands and `next-native mcp` find the running session (the first target's
 *  fields at the top level, as single-target sessions wrote them; every target in `targets`). A `dev` of the same app
 *  still running in another terminal (`dev ios` there, `dev android` here) keeps its targets after this one's, so
 *  `--device ios` still reaches it (racketshop-trial: the second session's record replaced the first's). */
export function writeSession(p: Project, next: string, targets: SessionTarget[]): void {
  const own = targets.map((t) => ({ ...t, pid: process.pid }));
  const before = readSessionFile(p);
  const kept = (before?.targets ?? []).map((t) => ({ ...t, pid: t.pid ?? before!.pid }))
    .filter((t) => t.pid !== process.pid && alive(t.pid) && !own.some((o) => o.target === t.target));
  saveSession(p, { pid: process.pid, startedAt: new Date().toISOString(), next, targets: [...own, ...kept] });
}

/** At the end of a dev session: its targets leave dev.json; another session's stay (the file goes with the last). */
export function removeSession(p: Project): void {
  const before = readSessionFile(p);
  const rest = (before?.targets ?? []).map((t) => ({ ...t, pid: t.pid ?? before!.pid })).filter((t) => t.pid !== process.pid && alive(t.pid));
  if (!rest.length) return void fs.rmSync(iosPaths(p).devSession, { force: true });
  saveSession(p, { pid: rest[0].pid!, startedAt: before!.startedAt, next: before!.next, targets: rest });
}

/** A previous process can reconnect while simctl is terminating it. Accept a hello
 * during launch only from a new connection still present when launch finishes.
 * The device ID persists across processes, so compare connection objects. */
export async function waitForHello(hub: DeviceHub, timeoutMs: number, app?: string,
  launch?: () => Promise<void>, simulator?: string): Promise<DeviceInfo | null> {
  const matches = (d: DeviceInfo) => (!app || !d.app || d.app === app)
    && (!simulator || d.device === `${simulator} (Simulator)`);
  if (launch) {
    const previous = new Set(hub.list());
    await launch();
    const live = hub.list().find((d) => !previous.has(d) && d.app && matches(d));
    if (live) return live;
  }
  return new Promise((resolve) => {
    const done = (d: DeviceInfo | null) => {
      clearTimeout(timer);
      hub.off('hello', listener);
      resolve(d);
    };
    const listener = (d: DeviceInfo) => { if (matches(d)) done(d); };
    const timer = setTimeout(() => done(null), timeoutMs);
    hub.on('hello', listener);
  });
}

/** Whether this next-native is a checkout (not an installed package): `dev` follows its changes. */
export function linkedCheckout(): boolean {
  const real = fs.realpathSync(pkgDir);
  return !real.split(path.sep).includes('node_modules');
}

/**
 * Where native inputs change: the app, and the framework when it is a linked checkout outside it (this repository's
 * packages/next-native next to) rather than an installed package.
 */
export function nativeRoots(p: Project): string[] {
  const framework = path.resolve(pkgDir);
  return linkedCheckout() && path.relative(p.dir, framework).startsWith('..') ? [p.dir, framework] : [p.dir];
}

/** Runs `fn` for change batches one at a time; batches arriving meanwhile are merged into one rerun. */
export function coalesce(fn: (files: string[]) => Promise<void>): (files: string[]) => void {
  let running = false;
  let pending: string[] = [];
  const runNext = async (): Promise<void> => {
    running = true;
    const files = [...new Set(pending)];
    pending = [];
    await fn(files).catch((e) => log.error(`native rebuild failed: ${(e as Error).message}`));
    running = false;
    if (pending.length) await runNext();
  };
  return (files) => {
    pending.push(...files);
    if (!running) void runNext();
  };
}

/** The exit code of a session that restarts itself (its parent, `superviseDev`, starts it again). */
export const RESTART_CODE = 75;

/** The CLI's own JavaScript, which a running session has loaded (the CLI, the compiler) or reads (the runtime). */
export function isFrameworkJs(rel: string): boolean {
  return /^src\/(cli|compiler|runtime)\//.test(rel) && /\.(ts|js|mjs|cjs)$/.test(rel) && !/\/(test|test-fixtures)\//.test(rel) || rel === 'src/next.cjs';
}

/**
 * A linked checkout's CLI, compiler or runtime JavaScript changed (a pull, a merge, an edit): calls `onChange` with
 * the files once a scan finds no further change (a checkout writes many files). Native sources are the native watch's.
 * Use verified snapshots even when event hints are disabled. Recreating the
 * process-wide FSEvents stream can lose in-flight events on macOS.
 */
export function watchFramework(onChange: (files: string[]) => void, root = pkgDir, intervalMs = 500): () => void {
  const changed = new Set<string>();
  let quiet: ReturnType<typeof setTimeout> | undefined;
  const stop = pollFiles([root], files => {
    for (const f of files) changed.add(path.relative(root, f).split(path.sep).join('/'));
    clearTimeout(quiet);
    quiet = setTimeout(() => {
      const batch = [...changed];
      changed.clear();
      onChange(batch);
    }, intervalMs);
  }, rel => isFrameworkJs(rel.split(path.sep).join('/')), intervalMs, {
    hints: false,
    descend: (name, rel) => rel === 'src' || (/^src\/(cli|compiler|runtime)(\/|$)/.test(rel.split(path.sep).join('/'))
      && !['test', 'test-fixtures', 'node_modules'].includes(name)),
  });
  return () => { stop(); clearTimeout(quiet); };
}

/**
 * Runs the session in a child process and starts it again when it exits with RESTART_CODE (its linked next-native
 * changed): the new process loads the changed CLI, compiler and runtime together (a compiler loaded at start and a
 * runtime read fresh disagreed after a merge renamed a global). Signals reach the child (Ctrl-C reaches both).
 */
export async function superviseDev(args: string[] = process.argv.slice(1), env = process.env): Promise<never> {
  if (env.NN_DEV_SUPERVISED) throw new Error('superviseDev inside a supervised session');
  // Node's flags (type stripping), without an inline script's (`-e`: it would run the supervisor again)
  const flags = process.execArgv.filter((a, i, all) => !['-e', '--eval', '-p', '--print'].includes(a) && !['-e', '--eval', '-p', '--print'].includes(all[i - 1]) && !a.startsWith('--input-type'));
  let child: ReturnType<typeof spawn> | null = null;
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => child?.kill(sig));
  for (;;) {
    child = spawn(process.execPath, [...flags, ...args], { stdio: 'inherit', env: { ...env, NN_DEV_SUPERVISED: '1' } });
    const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve) => child!.once('exit', (c, s) => resolve([c, s])));
    if (code === RESTART_CODE) {
      log.info(style.dim('› restarting next-native dev with the changed next-native…'));
      continue;
    }
    process.exit(code ?? (signal ? 0 : 1));
  }
}
