import { performance } from 'node:perf_hooks';
import { withProgress } from './progress.ts';
import { style } from './log.ts';

interface Row {
  name: string;
  start: number;
  end: number;
  note: string;
}

/** Records (possibly overlapping) steps and prints them as a table sorted by finish time. */
export class Timeline {
  readonly t0 = performance.now();
  private rows: Row[] = [];

  private readonly progress: boolean;

  constructor(options: { progress?: boolean } = {}) {
    this.progress = !!options.progress;
  }

  /** Announce long release stages as they start. Keep ordinary timing rows quiet. */
  stage<T>(name: string, fn: () => Promise<T>, note?: string | ((r: T) => string)): Promise<T> {
    return this.step(name, this.progress ? () => withProgress(name, fn) : fn, note);
  }

  async step<T>(name: string, fn: () => Promise<T>, note?: string | ((r: T) => string)): Promise<T> {
    const start = performance.now();
    const result = await fn();
    this.rows.push({ name, start, end: performance.now(), note: typeof note === 'function' ? note(result) : (note ?? '') });
    return result;
  }

  /** Records an instant (e.g. "first RSC response") relative to t0. */
  mark(name: string, note = '', at = performance.now()): void {
    this.rows.push({ name, start: at, end: at, note });
  }

  elapsed(): number {
    return performance.now() - this.t0;
  }

  format(title: string): string {
    const rows = [...this.rows].sort((a, b) => a.end - b.end);
    const width = Math.max(...rows.map((r) => r.name.length), 4);
    const lines = rows.map((r) => {
      const took = r.end > r.start ? ms(r.end - r.start) : '';
      return `  ${ms(r.end - this.t0).padStart(8)}  ${took.padStart(8)}  ${r.name.padEnd(width)}  ${style.dim(r.note)}`;
    });
    const head = style.dim(`  ${'at'.padStart(8)}  ${'took'.padStart(8)}  ${'step'.padEnd(width)}`);
    return [style.bold(`${title} (${ms(this.elapsed())})`), head, ...lines].join('\n');
  }
}

export function ms(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${Math.round(n)} ms`;
}
