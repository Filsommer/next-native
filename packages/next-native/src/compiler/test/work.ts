// Load-independent cost of a call for the compiler's time guards: the instructions this process retires while it runs
// (every thread: Rolldown's, lightningcss's, V8's), read from the kernel (macOS proc_pid_rusage, rusage_info_v4's
// ri_instructions; work.c, compiled once). Wall-clock time grows with the host's load and CPU time with the share of
// the work the scheduler gives the efficiency cores (1.4–1.5× on an M5 Pro); retired instructions do neither
//.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = fileURLToPath(new URL('./work.c', import.meta.url));
let binary: string | undefined;

function reader(): string {
  if (binary) return binary;
  const src = fs.readFileSync(SOURCE);
  const bin = path.join(os.tmpdir(), `nn-work-${createHash('sha256').update(src).digest('hex').slice(0, 12)}`);
  if (!fs.existsSync(bin)) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-work-'));
    execFileSync('cc', ['-O2', SOURCE, '-o', path.join(dir, 'work')]);
    fs.renameSync(path.join(dir, 'work'), bin);
  }
  return (binary = bin);
}

/** instructions this process has retired so far (all threads) */
export function retired(): number {
  return Number(execFileSync(reader(), [String(process.pid)], { encoding: 'utf8' }).trim());
}

const THREAD_SOURCE = fileURLToPath(new URL('./thread.c', import.meta.url));
let threadCounter: (() => number) | null | undefined;

/** instructions the calling (JS main) thread has retired so far, or null when the addon cannot be built (no Node headers
 *  beside this Node): thread.c, compiled once per source and Node version. Rolldown's / lightningcss's / V8's helper
 *  threads are left out: under load they spin and retire more while a starved peer holds the work. */
export function threadRetired(): number | null {
  if (threadCounter === undefined) {
    threadCounter = null;
    const include = path.join(path.dirname(path.dirname(process.execPath)), 'include', 'node');
    if (fs.existsSync(path.join(include, 'node_api.h'))) {
      const src = fs.readFileSync(THREAD_SOURCE);
      const bin = path.join(os.tmpdir(), `nn-thread-${createHash('sha256').update(src).update(process.version).digest('hex').slice(0, 12)}.node`);
      if (!fs.existsSync(bin)) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-thread-'));
        execFileSync('cc', ['-O2', '-bundle', '-undefined', 'dynamic_lookup', '-I', include, THREAD_SOURCE, '-o', path.join(dir, 'thread.node')]);
        fs.renameSync(path.join(dir, 'thread.node'), bin);
      }
      const m = { exports: {} as { instructions?: () => number } };
      process.dlopen(m, bin);
      if (typeof m.exports.instructions?.() === 'number') threadCounter = m.exports.instructions;
    }
  }
  return threadCounter ? threadCounter() : null;
}

export type Cost<T = unknown> = { instructions: number; ms: number; value: T };

/** what `fn` costs: retired instructions (the guards' measure) and wall-clock ms (logged, never compared) */
export async function cost<T>(fn: () => T | Promise<T>): Promise<Cost<T>> {
  const i = retired();
  const t = performance.now();
  const value = await fn();
  const ms = performance.now() - t;
  return { instructions: retired() - i, ms, value };
}

/** the cheapest of `runs` calls (a regression costs more every time; a GC or JIT burst on one call does not) */
export async function cheapest<T>(runs: number, fn: () => T | Promise<T>): Promise<Cost<T> & { all: Cost<T>[] }> {
  const all: Cost<T>[] = [];
  for (let i = 0; i < runs; i++) all.push(await cost(fn));
  return { ...all.reduce((a, b) => (b.instructions < a.instructions ? b : a)), all };
}

export const giga = (n: number) => `${(n / 1e9).toFixed(3)} G`;
