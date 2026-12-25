import { omitLine } from './exec.ts';
import { log, style } from './log.ts';

/** Keep piped builds readable too. Report elapsed time, never an invented percent or ETA. */
export async function withProgress<T>(step: string, work: () => Promise<T>, hint = ''): Promise<T> {
  const start = Date.now();
  log.step(step + (hint ? ' · ' + hint : ''));
  const timer = setInterval(() => log.step(`${step} · ${Math.round((Date.now() - start) / 1000)} s elapsed`), 20_000);
  timer.unref();
  try {
    return await work();
  } finally {
    clearInterval(timer);
  }
}

/** The direct builders report a cache miss after checking prebuilts and the exact runtime key.
 * Xcode schedules its own work, so listen for an actual compile in its NNRuntime target.
 * Print once above the spinner, even when several libraries compile in parallel. */
export function nativeBuildOutput(target: 'iOS simulator' | 'iOS device' | 'Android', config: 'debug' | 'release', verbose = false) {
  const xcode = target === 'iOS device';
  const prefix = xcode ? '[xcodebuild]' : '[build]';
  if (config === 'release' && !verbose) return;
  let announced = config === 'release'; // withProgress already describes release builds
  return (line: string) => {
    const marker = !xcode && /^NN_RUNTIME_COMPILE\r?$/.test(line);
    if (!announced && (marker || (xcode && /^(SwiftCompile|CompileC) .*\(in target 'NNRuntime' /.test(line)))) {
      announced = true;
      log.step(`${target} · The first build of this runtime can take a few minutes.`);
    }
    if (marker) return omitLine;
    if (verbose) log.child(prefix, line);
  };
}

/** One line shared by concurrent tasks. Keep the timer out of agent logs. */
export function progressSpinner<T>(output: { isTTY?: boolean; columns?: number } = process.stdout, env = process.env) {
  if (!output.isTTY || env.TERM === 'dumb' || (env.CI && env.CI !== 'false' && env.CI !== '0')) return;
  const pending = new Map<T, string>();
  // The Linux virtual console and legacy terminals often have no Braille glyphs.
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG;
  const ascii = /^(linux|vt100|ansi)$/.test(env.TERM ?? '') || (!!locale && !/utf-?8/i.test(locale));
  const frames = ascii ? '|/-\\' : '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
  const start = Date.now();
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const draw = () => {
    const elapsed = Math.max(0, Date.now() - start);
    const frame = frames[Math.floor(elapsed / 100) % frames.length];
    const stage = [...pending.values()][Math.floor(elapsed / 2000) % pending.size];
    const step = ascii ? stage.replaceAll('·', '-').replaceAll('…', '...') : stage;
    // Leave the last column free to avoid wrapping. Device names can include wide characters.
    const seconds = `${Math.floor(elapsed / 1000)}s`;
    const width = (output.columns || 80) - seconds.length - 6;
    if (width < 2) return log.status('');
    const limit = /[^\x20-\x7e·…]/.test(step) ? Math.floor(width / 2) : width;
    const message = step.length > limit ? Array.from(step).slice(0, Math.max(0, limit - 1)).join('') + (ascii ? '.' : '…') : step;
    log.status(`${style.cyan(frame)} ${seconds}  ${message}`);
  };
  const stop = () => {
    stopped = true;
    clearInterval(timer);
    pending.clear();
    log.status('');
  };
  return {
    update(target: T, message: string) {
      if (stopped) return;
      if (message) pending.set(target, message.replace(/[\r\n\t]/g, ' '));
      else pending.delete(target);
      if (!pending.size) return stop();
      timer ??= setInterval(draw, 100).unref();
      draw();
    },
    stop,
  };
}
