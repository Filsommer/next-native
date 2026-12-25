import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { acceptLanguage, appFetch, basePath, nextDir, serverPath } from '../compiler/next-config.ts';
import { scriptEnv } from '../compiler/script-env.ts';
import { formatNextError, type NextError, nextErrorHint, nextErrorReporter } from './dev/next-errors.ts';
import { clearDevCacheOnNodeChange, ensureLink, oldNameNotice, versionAdvice } from './link.ts';
import type { Project } from './project.ts';
import { CommandError, killGroup, run } from './util/exec.ts';
import { guide } from './util/guide.ts';
import { log, UserError } from './util/log.ts';
import { isPortOpen, waitForPort } from './util/net.ts';

/** `next <script>`'s environment: the CLI's, plus what the app's own `<script>` script loads with dotenv-cli (scriptEnv). */
export const nextEnv = (dir: string, script: 'dev' | 'build' | 'start'): NodeJS.ProcessEnv => ({ ...process.env, ...scriptEnv(dir, script), NEXT_TELEMETRY_DISABLED: '1' });

function nextBin(projectDir: string): string {
  try {
    return createRequire(path.join(projectDir, 'package.json')).resolve('next/dist/bin/next');
  } catch {
    throw new UserError(`next is not installed in ${projectDir} (npm install)`);
  }
}

// The app's own `next build` / `next dev` flags (its package.json `build` / `dev` script, as `npm run build` runs it):
// next-native runs Next itself, so it passes on those that change what Next builds and says which it leaves out, and why.
const FORWARD = {
  build: new Set(['--webpack', '--turbopack', '--turbo', '--profile', '-d', '--debug', '--no-mangling', '--debug-prerender',
    '--experimental-app-only', '--experimental-next-config-strip-types']),
  dev: new Set(['--turbopack', '--turbo', '--disable-source-maps', '--no-server-fast-refresh', '--experimental-next-config-strip-types']),
};
const NOT_FORWARDED: Record<'build' | 'dev', [RegExp, string][]> = {
  build: [[/^--(?:debug-build-paths|experimental-build-mode)\b/, 'a partial build leaves routes or their output out of the app']],
  dev: [
    // webpack's dev ids ("(app-pages-browser)/./app/x.tsx") are not mapped to islands natively (a webpack *build* is)
    [/^--webpack$/, 'the dev session runs next dev with Turbopack: webpack\'s dev module ids are not mapped natively yet; next-native build passes --webpack on to next build'],
    [/^--experimental-https/, 'the native shells talk to next dev over http: its self-signed certificate is not trusted by simulators, emulators or phones'],
    [/^(?:-p|--port|-H|--hostname)(?:[= ]|$)/, 'the dev session chooses the port and host (next-native dev --port)'],
  ],
};

/** The flags of the app's `<command>` script's `next <command>` (`"build": "prisma generate && next build --webpack"`)
 *  passed on to Next, and a notice naming the ones that are not, with the reason. */
export function appNextFlags(dir: string, command: 'build' | 'dev'): { flags: string[]; notice?: string } {
  let script: unknown;
  try { script = (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> }).scripts?.[command]; } catch {}
  const m = typeof script === 'string' ? new RegExp(`(?:^|[\\s/])next\\s+${command}\\b([^&|;]*)`).exec(script) : null;
  if (!m) return { flags: [] };
  const words = m[1].trim().split(/\s+/).filter(Boolean);
  const flags: string[] = [], skipped: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const takesValue = !w.includes('=') && i + 1 < words.length && !words[i + 1].startsWith('-') && /^(?:-p|--port|-H|--hostname|--experimental-https-(?:key|cert|ca)|--experimental-build-mode|--debug-build-paths|--experimental-upload-trace|--internal-trace|--inspect)$/.test(w);
    const word = takesValue ? `${w} ${words[++i]}` : w;
    if (FORWARD[command].has(w)) flags.push(w);
    else skipped.push(word);
  }
  if (!skipped.length) return { flags };
  const why = (w: string) => NOT_FORWARDED[command].find(([re]) => re.test(w))?.[1] ?? 'not one next-native passes on';
  const reasons = new Map<string, string[]>();
  for (const w of skipped) reasons.set(why(w), [...(reasons.get(why(w)) ?? []), w]);
  return { flags, notice: `package.json "${command}": ${[...reasons].map(([r, ws]) => `${ws.join(' ')} not passed to next ${command} (${r})`).join('; ')}` };
}

/** init and doctor say it once; a build or dev session of an app on an older Next / React, or with the framework under
 *  its old name, says it too (once). */
let versionsWarned = false;
function warnVersions(dir: string): void {
  if (versionsWarned) return;
  versionsWarned = true;
  const advice = versionAdvice(dir);
  if (advice) log.warn(`${advice}\n${guide('upgrade-to-next-16')}`);
  const old = oldNameNotice(dir);
  if (old) log.warn(old);
}

export async function nextBuild(p: Project, verbose = false): Promise<void> {
  ensureLink(p.dir);
  warnVersions(p.dir);
  const cachedWith = clearDevCacheOnNodeChange(p.dir, process.version, 'build');
  if (cachedWith) log.step(`cleared Turbopack's build cache (.next/cache/turbopack): made on ${cachedWith === 'unknown' ? 'an unknown Node' : `Node ${cachedWith}`}, this is ${process.version}`);
  const own = appNextFlags(p.dir, 'build');
  if (own.notice) log.warn(own.notice);
  if (own.flags.length) log.step(`next build ${own.flags.join(' ')} (the app's package.json "build")`);
  try {
    await run(process.execPath, [nextBin(p.dir), 'build', ...own.flags], {
      cwd: p.dir,
      env: nextEnv(p.dir, 'build'),
      onLine: verbose ? (line) => log.child('[next]', line) : undefined,
    });
  } catch (e) {
    if (!(e instanceof CommandError)) throw e;
    // the app's own build error (a type error, a missing package, next.config): Next's lines, not our command line
    const lines = `${e.result.stdout}\n${e.result.stderr}`.split('\n').filter((l) => l.trim()).slice(-40);
    const hint = nextErrorHint(lines.join('\n')); // the first-run failures dev names too (the Node version, the link)
    throw new UserError(`next build failed (exit ${e.result.code}), as plain \`next build\` does: fix it as for the web${verbose ? ' (its output is above)' : `:\n${lines.join('\n')}`}${hint ? `\nhint: ${hint}` : ''}`);
  }
}

/** The initial route as the server answers it: below next.config basePath (`/` → `/docs`), as the shells request it. */
export async function initialServerPath(p: Project, mode: 'release' | 'dev'): Promise<string> {
  return serverPath(p.config.initialRoute, await basePath(p.dir, mode).catch(() => null));
}

/** Next's `_rsc` value for these router headers (`computeCacheBustingSearchParam`, the shells' NNPrefetcher.cacheBustingParam;
 *  '' without any): Next 16 answers a request whose `_rsc` differs with a 307 to the right one, and one that already has
 *  a wrong `_rsc` (a bare `?_rsc` with prefetch headers) with a 307 to itself (hosting-matrix: the build's server check
 *  ended in fetch's 20-redirect error). */
export function cacheBustingParam(headers: Record<string, string> = {}): string {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const prefetch = h['next-router-prefetch'], segment = h['next-router-segment-prefetch'], tree = h['next-router-state-tree'], nextUrl = h['next-url'];
  if ((prefetch === undefined || prefetch === '0') && segment === undefined && tree === undefined && nextUrl === undefined) return '';
  return createHash('sha256').update([prefetch ?? '0', segment ?? '0', tree ?? '0', nextUrl ?? '0'].join(',')).digest('base64url').slice(0, 16);
}


/** Requests a route's Flight payload the way the shell does (SPEC §4.2): its `Accept-Language` too. */
export { acceptLanguage };

/** `untimed`: next dev's own route requests (the warm-up, the style table), which wait for its render as long as it
 *  takes: Node's fetch gives up after 300 s without headers (undici's headersTimeout; a big app's first render on a
 *  loaded Mac: minutes), and the shell waiting for the table got `500 fetch failed` (dev-first-build-wait fix). */
export function fetchRsc(origin: string, route: string, init: { signal?: AbortSignal; headers?: Record<string, string>; untimed?: boolean } = {}): Promise<Response> {
  const url = new URL(route, origin);
  const hash = cacheBustingParam(init.headers);
  url.search = hash ? `_rsc=${hash}` : '_rsc'; // without it Next 16 answers 307
  const headers = { RSC: '1', ...init.headers };
  if (init.untimed && url.protocol === 'http:') return untimedGet(url, { 'Accept-Language': acceptLanguage(), ...headers });
  return appFetch(url, { signal: init.signal, headers });
}

/** A GET by node:http (no timeouts), redirects followed as fetch does (appFetch's `Accept-Language`); the body read whole. */
function untimedGet(url: URL, headers: Record<string, string>, hops = 20): Promise<Response> {
  return new Promise((resolve, reject) => {
    // (agent false: a fresh connection each time, as these requests are few; a kept-alive socket next dev closed at its
    // 5 s idle timeout ended a request in ECONNRESET: dev-styles-identity under load)
    http.get(url, { headers, agent: false }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location && hops > 0) {
        res.resume();
        return void untimedGet(new URL(res.headers.location, url), headers, hops - 1).then(resolve, reject);
      }
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c)).on('error', reject).on('end', () => {
        const h = new Headers();
        for (let i = 0; i < res.rawHeaders.length; i += 2) h.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
        resolve(new Response([101, 204, 205, 304].includes(status) ? null : Buffer.concat(chunks), { status, headers: h }));
      });
    }).on('error', reject);
  });
}

/** A route's Flight payload as next dev answered it (`path`: its server path, with next.config basePath). */
export interface WarmedPayload { path: string; status: number; contentType: string; body: string }

export interface NextDevServer {
  origin: string;
  port: number;
  /** This app's next dev was already running (its `.next/dev/lock`); not stopped with the session unless it was
   *  replaced by the session's own one (it stopped: the session starts its own on the same port). */
  reused: boolean;
  /** ms (performance.now) when the warm-up RSC request for the initial route succeeded. */
  firstRsc: Promise<number>;
  /** That request's answer (null: none, a reused next dev): the companion's style table reads it rather than ask next
   *  dev for another render of the route (dev/styles.ts `seed`). */
  firstPayload: Promise<WarmedPayload | null>;
  stop(): Promise<void>;
}

export interface NextDevOptions {
  port: number;
  /** Interface to listen on; `0.0.0.0` lets phones on the LAN reach it. */
  hostname?: string;
  /** Hosts whose pages may use next dev's dev resources (HMR, stack frames) besides localhost: the Mac's LAN address
   *  for a phone's dev error sheet. `withNextNative` adds them to
   *  `allowedDevOrigins` (env NN_DEV_ORIGINS). */
  devOrigins?: string[];
  /** Every output line (already printed with a `[next]` prefix), and the session's own notices about next dev. */
  onLine?: (line: string, stream: 'stdout' | 'stderr') => void;
  /** Aborting stops the process (SIGINT) even before it listens. */
  signal?: AbortSignal;
  /** `planNextDev`'s choice: this app's running next dev to use instead of starting one. */
  reuse?: DevLock | null;
  /** next dev crashed `restartLimit` times and waits for a change (`why`, for the devices' dev overlays); `null`:
   *  started again after a change and listening. */
  onStopped?: (why: string | null) => void;
  /** Lines the session does not print or log (dev/prewarm.ts: next dev's request lines of its own requests). */
  quiet?: (line: string) => boolean;
}

/** `<app>/.next/dev/lock` (Next 16, `experimental.lockDistDir`, on by default): the running next dev of this app. */
export interface DevLock { pid: number; port: number; appUrl?: string }

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** This app's next dev, from its lock file, when its process is alive. */
export function readDevLock(appDir: string): DevLock | null {
  try {
    const l = JSON.parse(fs.readFileSync(path.join(nextDir(appDir), 'dev', 'lock'), 'utf8')) as DevLock;
    return Number.isInteger(l.pid) && Number.isInteger(l.port) && alive(l.pid) ? l : null;
  } catch {
    return null;
  }
}

/**
 * Which next dev the session uses: this app's running one (its lock: alive pid, port answering) on its port, else a
 * new one on `requested`, or on the next free port when something else holds it (another app's next dev: Flight
 * answers do not tell apps apart), as next dev itself does. `note` says what was chosen when it was not the plain case.
 */
export async function planNextDev(appDir: string, requested: number): Promise<{ port: number; reuse: DevLock | null; note?: string }> {
  const lock = readDevLock(appDir);
  if (lock && (await isPortOpen(lock.port))) {
    return { port: lock.port, reuse: lock, note: `using this app's running next dev on :${lock.port} (pid ${lock.pid})${lock.port !== requested ? `, not :${requested}` : ''}` };
  }
  if (!(await isPortOpen(requested))) return { port: requested, reuse: null };
  for (let port = requested + 1; port < requested + 50; port++) {
    if (!(await isPortOpen(port))) return { port, reuse: null, note: `port ${requested} is in use by another process (not this app's next dev): next dev starts on :${port}` };
  }
  throw new UserError(`ports ${requested}-${requested + 49} are all in use (pass --port)`);
}

/** A `next dev` that dies this often within the window is not restarted again until a file in the app's folder or its
 *  subfolders changes (next.config.*, what it imports, package.json, .env*: what a crash loop's fix touches). */
const restartLimit = { count: 3, windowMs: 60_000 };
/** How long next dev may take to listen before the session says it still waits (`listenNoticeMs`) and gives up
 *  (`listenMaxMs`: a loaded Mac took over a minute, and the session ended); how long its port may stay closed while it
 *  runs before it is started again (`portGraceMs`: longer than its own restart after a next.config edit). Tests shorten them. */
export const nextDevTimings = { listenNoticeMs: 60_000, listenMaxMs: 600_000, portGraceMs: 30_000 };
const notAppFile = /^(?:\.next|\.next-native|node_modules|\.git|next-env\.d\.ts)$/; // (next dev writes next-env.d.ts)

/**
 * Starts `next dev -p <port>` (or uses this app's running one, `o.reuse`), waits until the port accepts connections
 * and immediately warms the initial route, whose first compile is the real cost of a cold start (devloop.md §3.1).
 * The session follows its next dev: a crashed or quit one (its own, or the reused one) is replaced by a new one on the
 * same port, and says so; a reused one replaced by another next dev of this app is followed when it kept the port.
 */
export async function startNextDev(p: Project, o: NextDevOptions): Promise<NextDevServer> {
  const { port } = o;
  const origin = `http://localhost:${port}`;
  const notice = (msg: string, warn = true) => {
    (warn ? log.warn : log.step)(msg);
    o.onLine?.(msg, warn ? 'stderr' : 'stdout');
  };
  const initial = initialServerPath(p, 'dev'); // (loads next.config while next dev starts)
  let warmed: (w: WarmedPayload | null) => void = () => {};
  const firstPayload = new Promise<WarmedPayload | null>((r) => (warmed = r));
  const warm = async () => {
    const route = await initial;
    const res = await fetchRsc(origin, route, { untimed: true }).catch((e: unknown) => { warmed(null); throw e; });
    const body = await res.text().catch((e: unknown) => { warmed(null); throw e; });
    warmed({ path: route, status: res.status, contentType: res.headers.get('content-type') ?? '', body });
    if (!res.ok) throw new Error(`GET ${route}?_rsc → ${res.status}`);
    return performance.now();
  };

  let stopping = false;
  let current: ChildProcess | null = null;
  const crashes: number[] = [];
  const own = appNextFlags(p.dir, 'dev');
  if (own.notice) notice(own.notice);
  const args = [nextBin(p.dir), 'dev', ...own.flags, '-p', String(port), ...(o.hostname ? ['-H', o.hostname] : [])];
  // Own process group: next dev runs its server in a child process, which outlives a crashed
  // parent and would keep the port; signalling the group reaches both.
  const signalGroup = (child: ChildProcess, sig: NodeJS.Signals) => {
    try {
      killGroup(child.pid!, sig);
    } catch {} // already gone
  };
  // build and runtime errors, summarised with a hint (dev/next-errors.ts) after next dev's own lines
  let lastError: NextError | null = null;
  const errors = nextErrorReporter((e) => {
    lastError = e;
    console.log(formatNextError(e));
  });
  let poll: NodeJS.Timeout | undefined;
  let retriedAt = 0; // started again after a change: one more crash within the window waits again
  // a poll of the folder's files (cheap; FSEvents also reports writes made before a watch began, and stalls), subfolders
  // too: next.config imports (./config/images.ts), app/ (a page error) — not node_modules, .next, .git
  const changedSince = (since: number): string | undefined => {
    const dirs = [''];
    for (let seen = 0; dirs.length && seen < 20_000;) {
      const rel = dirs.pop()!;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(path.join(p.dir, rel), { withFileTypes: true });
      } catch {} // (the folder moved: keeps waiting)
      for (const e of entries) {
        seen++;
        if (notAppFile.test(e.name)) continue;
        const f = path.join(rel, e.name);
        if (e.isDirectory()) dirs.push(f);
        else if (e.isFile() && (fs.statSync(path.join(p.dir, f), { throwIfNoEntry: false })?.mtimeMs ?? 0) > since) return f;
      }
    }
  };
  const waitForChange = () => {
    const since = Date.now();
    poll = setInterval(() => {
      if (stopping || o.signal?.aborted) return clearInterval(poll);
      const file = changedSince(since);
      if (!file) return;
      clearInterval(poll);
      notice(`${file} changed: starting next dev again on :${port}`, false);
      retriedAt = Date.now();
      const child = (current = spawnNext());
      // running again once it answers the initial route with any status (a 404: no page there; a 500: a page error,
      // next dev's own overlay shows it) and is still alive: a broken next.config listens for a moment, then exits
      const live = () => child.exitCode === null && child.signalCode === null && child === current && !stopping;
      void (async () => {
        for (let i = 0; i < 30 && live(); i++) {
          const answered = await waitForPort(port, 60_000, live).then(async () => (await fetchRsc(origin, await initial)).arrayBuffer()).then(() => true, () => false);
          if (answered && live()) return o.onStopped?.(null);
          await new Promise((r) => setTimeout(r, 1000));
        }
      })();
    }, 500);
  };

  const spawnNext = (): ChildProcess => {
    const child = spawn(process.execPath, args, { cwd: p.dir, env: { ...nextEnv(p.dir, 'dev'), ...(o.devOrigins?.length ? { NN_DEV_ORIGINS: o.devOrigins.join(',') } : {}) },
      stdio: ['ignore', 'pipe', 'pipe'], detached: true, windowsHide: true });
    for (const [name, stream] of [['stdout', child.stdout!], ['stderr', child.stderr!]] as const) {
      stream.setEncoding('utf8').on('data', (chunk: string) => {
        for (const line of chunk.trimEnd().split('\n')) {
          if (o.quiet?.(line)) continue;
          log.child('[next]', line);
          errors.line(line);
          if (line.trim()) o.onLine?.(line, name);
        }
      });
    }
    child.once('exit', (code, signal) => {
      signalGroup(child, 'SIGKILL');
      if (stopping || o.signal?.aborted) return;
      const now = Date.now();
      crashes.push(now);
      const recent = crashes.filter((t) => now - t < restartLimit.windowMs).length;
      if (recent >= restartLimit.count || now - retriedAt < restartLimit.windowMs) {
        const e = lastError as NextError | null;
        const where = e?.where.replace(/,? see more info here \S+$/, ''); // Next's link to its docs page
        const why = e ? [where, ...e.message.map((l) => l.trim())].join('\n') : '';
        log.error(`next dev exited (${signal ?? code}) ${recent > 1 ? `${recent} times within ${restartLimit.windowMs / 1000} s` : 'again'}${e ? ` (${where})` : ''}: ` +
          `it starts again when a file in the app's folder or its subfolders changes, not node_modules or .next (fix it and save; Ctrl-C stops the session)`);
        o.onStopped?.(`next dev stopped (it exited ${recent > 1 ? `${recent} times` : 'again'}): fix the error and save, the session starts it again` +
          `${why ? `\n${why}` : ' (the terminal has its output)'}`);
        return waitForChange();
      }
      notice(`next dev on :${port} exited (${signal ?? code}): starting it again on :${port}`);
      current = spawnNext();
    });
    return child;
  };
  const prepare = () => {
    ensureLink(p.dir);
    warnVersions(p.dir);
    const cachedWith = clearDevCacheOnNodeChange(p.dir);
    if (cachedWith) {
      log.step(`cleared Turbopack's dev cache (.next/dev/cache/turbopack): made on ${cachedWith === 'unknown' ? 'an unknown Node' : `Node ${cachedWith}`}, this is ${process.version}`);
    }
  };
  // next dev alive with nothing on its port: its server process ended and the parent did not exit (it waits on its way
  // out; juno-gap-tooling: after an unhandled socket error on a loaded Mac the session kept running with nothing on the
  // port). Killed once the port stays closed for portGraceMs, then started again as after a crash (the exit handler).
  let listened: ChildProcess | null = null;
  let closedSince = 0;
  const watchdog = setInterval(() => void (async () => {
    const c = current;
    if (!c || stopping || reused || c.exitCode !== null || c.signalCode !== null) return void (closedSince = 0);
    if (await isPortOpen(port)) return void ((listened = c), (closedSince = 0));
    if (listened !== c || c !== current || stopping) return; // still starting
    closedSince ||= Date.now();
    if (Date.now() - closedSince < nextDevTimings.portGraceMs) return;
    closedSince = 0;
    notice(`next dev on :${port} is running but nothing has listened on its port for ${Math.round(nextDevTimings.portGraceMs / 1000)} s (its server ended): starting it again`);
    signalGroup(c, 'SIGKILL');
  })(), 1000);
  watchdog.unref();
  o.signal?.addEventListener('abort', () => current && signalGroup(current, 'SIGINT'), { once: true });
  process.once('exit', () => current && signalGroup(current, 'SIGKILL')); // the CLI died without stop()

  // A reused next dev is not ours: watched by its pid (and the lock, which names its successor) instead of its exit.
  let reused = o.reuse ?? null;
  let follow: NodeJS.Timeout | undefined;
  if (reused) {
    warnVersions(p.dir); // (its own one: prepare)
    follow = setInterval(() => {
      if (stopping || o.signal?.aborted || !reused || alive(reused.pid)) return;
      const next = readDevLock(p.dir);
      if (next && next.pid !== reused.pid) {
        if (next.port === port) {
          notice(`this app's next dev on :${port} was replaced (pid ${reused.pid} → ${next.pid}): following it`, false);
          reused = next;
          return;
        }
        clearInterval(follow);
        return notice(`this app's next dev moved to :${next.port} (pid ${next.pid}); this session keeps :${port}: stop it, or rerun next-native dev to follow it`);
      }
      clearInterval(follow);
      reused = null;
      notice(`the next dev this session used (pid ${o.reuse!.pid} on :${port}) stopped: starting next-native's own on :${port} (Ctrl-C stops it with the session)`);
      void (async () => {
        // its server child may hold the port a moment longer
        for (const end = Date.now() + 5000; (await isPortOpen(port)) && Date.now() < end;) await new Promise((r) => setTimeout(r, 100));
        prepare();
        current = spawnNext();
      })();
    }, 500);
    follow.unref();
    const res = await fetchRsc(origin, await initial).catch(() => null);
    await res?.arrayBuffer();
  } else {
    prepare();
    current = spawnNext();
    const running = () => current!.exitCode === null && current!.signalCode === null;
    await waitForPort(port, nextDevTimings.listenNoticeMs, running).catch(async (e) => {
      if (!running() || o.signal?.aborted) throw e;
      notice(`next dev has not listened on :${port} after ${Math.round(nextDevTimings.listenNoticeMs / 1000)} s (a loaded Mac?): waiting while it runs, up to ${Math.round(nextDevTimings.listenMaxMs / 60_000)} min`, false);
      await waitForPort(port, nextDevTimings.listenMaxMs - nextDevTimings.listenNoticeMs, () => running() && !o.signal?.aborted);
    });
    listened = current;
  }
  const firstRsc = reused ? Promise.resolve(performance.now()) : warm();
  if (reused) warmed(null);
  firstRsc.catch((e) => log.warn(`warming ${p.config.initialRoute} failed: ${(e as Error).message}`));

  return {
    origin,
    port,
    reused: !!reused,
    firstRsc,
    firstPayload,
    async stop() {
      stopping = true;
      clearInterval(follow);
      clearInterval(poll);
      clearInterval(watchdog);
      const child = current;
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      const exited = new Promise((resolve) => child.once('exit', resolve));
      signalGroup(child, 'SIGINT');
      const timer = setTimeout(() => signalGroup(child, 'SIGKILL'), 5000);
      await exited;
      clearTimeout(timer);
    },
  };
}

/**
 * `next start -p <port>` for `preview` (the production server of the last `next build`): its own process group, every
 * line to `onLine`; resolves once the port accepts connections and the initial route answered. Not restarted.
 */
export async function startNextStart(p: Project, o: { port: number; hostname?: string; onLine: (line: string, stream: 'stdout' | 'stderr') => void }) {
  const child = spawn(process.execPath, [nextBin(p.dir), 'start', '-p', String(o.port), ...(o.hostname ? ['-H', o.hostname] : [])],
    { cwd: p.dir, env: nextEnv(p.dir, 'start'), stdio: ['ignore', 'pipe', 'pipe'], detached: true, windowsHide: true });
  const kill = (sig: NodeJS.Signals) => {
    try {
      killGroup(child.pid!, sig);
    } catch {} // already gone
  };
  process.once('exit', () => kill('SIGKILL'));
  for (const [name, stream] of [['stdout', child.stdout!], ['stderr', child.stderr!]] as const) {
    stream.setEncoding('utf8').on('data', (chunk: string) => {
      for (const line of chunk.trimEnd().split('\n')) if (line.trim()) o.onLine(line, name);
    });
  }
  const alive = () => child.exitCode === null && child.signalCode === null;
  const stop = async () => {
    if (!alive()) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    kill('SIGINT');
    const timer = setTimeout(() => kill('SIGKILL'), 5000);
    await exited;
    clearTimeout(timer);
  };
  const initial = initialServerPath(p, 'release'); // (loads next.config while next start starts)
  try {
    await waitForPort(o.port, 60_000, alive);
    const origin = `http://localhost:${o.port}`;
    const route = await initial;
    const res = await fetchRsc(origin, route);
    await res.arrayBuffer();
    // a 404 is the app's own answer for an initialRoute without a page (the bundle step says so; the release app shows
    // that 404 page, as Chrome does), not a broken server
    if (!res.ok && res.status !== 404) throw new Error(`next start: GET ${route}?_rsc → ${res.status}`);
    return { origin, child, stop, initialStatus: res.status };
  } catch (e) {
    await stop();
    throw e;
  }
}
