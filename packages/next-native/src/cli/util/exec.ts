import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { packageCommand } from './package-command.js';

export const omitLine = Symbol('omitLine');

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Written to stdin. */
  input?: string;
  /** Resolve with the non-zero exit code instead of rejecting. */
  allowFail?: boolean;
  /** Called for each line. Only returning omitLine excludes it from the result and error tail. */
  onLine?: (line: string, stream: 'stdout' | 'stderr') => unknown;
  /** SIGTERM after this many ms; the result then fails (stderr ends with "timed out after … ms"). */
  timeoutMs?: number;
}

/**
 * Signals a child started with `detached: true` and everything it started: its process group, or on Windows (no
 * groups) its process tree through taskkill (always forced). Throws when it is gone (POSIX), as process.kill does.
 */
export function killGroup(pid: number, sig: NodeJS.Signals): void {
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else process.kill(-pid, sig);
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export class CommandError extends Error {
  result: RunResult;
  constructor(cmd: string, args: string[], result: RunResult) {
    const tail = `${result.stdout}\n${result.stderr}`.trim().split('\n').slice(-15).join('\n');
    super(`${[cmd, ...args].join(' ')} exited with ${result.code}${tail ? `\n${tail}` : ''}`);
    this.result = result;
  }
}

// A probe can call several helpers, some of which deliberately catch tool failures. Give the
// whole probe one deadline, including retries, without changing how those helpers run in builds.
interface Probe { children: Set<ChildProcess>; expired: boolean }
const probes = new AsyncLocalStorage<Probe>();

function stopProbe(scope: Probe) {
  scope.expired = true;
  for (const child of scope.children) {
    // A shim can leave workers holding its pipes even after the shim itself exits.
    if (child.pid) {
      try { killGroup(child.pid, 'SIGKILL'); } catch { /* group already gone */ }
      if (process.platform === 'win32') child.kill('SIGKILL'); // fallback if taskkill failed
    }
    child.stdout?.destroy();
    child.stderr?.destroy();
    child.stdin?.destroy();
  }
}

// Detached POSIX groups no longer receive Ctrl-C from the terminal. Share one
// listener per signal across concurrent checks, then restore the usual handling.
const active = new Set<Probe>();
const signals = process.platform === 'win32' ? [] : ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
function interrupt(signal: NodeJS.Signals) {
  for (const scope of active) stopProbe(scope);
  if (!process.listenerCount(signal)) process.kill(process.pid, signal);
}

export async function withCommandTimeout<T>(ms: number, work: () => Promise<T>): Promise<T> {
  const scope = { children: new Set<ChildProcess>(), expired: false };
  if (!active.size) for (const signal of signals) process.once(signal, interrupt);
  active.add(scope);
  let timer: NodeJS.Timeout;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms / 1000} s`)), ms);
  });
  try {
    return await Promise.race([probes.run(scope, work), deadline]);
  } finally {
    clearTimeout(timer!);
    active.delete(scope);
    if (!active.size) for (const signal of signals) process.off(signal, interrupt);
    stopProbe(scope);
  }
}

/** Runs a command without a shell and collects its output. */
export function run(cmd: string, args: string[], o: RunOptions = {}, platform = process.platform): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const scope = probes.getStore();
    if (scope?.expired) throw new Error('probe already finished');
    const child = spawn(...packageCommand(cmd, args, o.env, platform), {
      cwd: o.cwd, env: o.env, stdio: [o.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      detached: !!scope && process.platform !== 'win32',
    });
    scope?.children.add(child);
    child.stdin?.end(o.input);
    const out = { stdout: '', stderr: '' };
    for (const stream of ['stdout', 'stderr'] as const) {
      let pending = '';
      const capture = (line: string, ending: string) => {
        if (o.onLine?.(line, stream) !== omitLine) out[stream] += line + ending;
      };
      child[stream]!.setEncoding('utf8').on('data', (chunk: string) => {
        if (!o.onLine) { out[stream] += chunk; return; }
        const lines = (pending + chunk).split('\n');
        pending = lines.pop()!;
        for (const line of lines) capture(line, '\n');
      });
      child[stream]!.on('end', () => { if (pending) capture(pending, ''); });
    }
    let timedOut = false;
    const timer = o.timeoutMs ? setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, o.timeoutMs) : undefined;
    child.on('error', (e) => (clearTimeout(timer), reject(e)));
    child.on('close', (code) => {
      scope?.children.delete(child);
      clearTimeout(timer);
      if (timedOut) out.stderr += `\ntimed out after ${o.timeoutMs} ms`;
      const result = { code: code ?? 1, ...out };
      if (result.code === 0 || o.allowFail) resolve(result);
      else reject(new CommandError(cmd, args, result));
    });
  });
}

/** Runs a command and returns its trimmed stdout. */
export async function output(cmd: string, args: string[], o: RunOptions = {}): Promise<string> {
  return (await run(cmd, args, o)).stdout.trim();
}
