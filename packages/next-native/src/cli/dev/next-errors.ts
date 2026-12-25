// next dev's error reports, picked out of its output: a `⨯ <file or error>` line (or a Turbopack panic's `FATAL:`)
// and what follows it up to a blank line or the next status line. `next-native dev` prints each new one as a short
// block (where, message, the first stack lines) with a hint for the failures a first run hits, after the [next] lines.
import { supportsNode } from '../util/node-version.js';
import { guide } from '../util/guide.ts';
import { style } from '../util/log.ts';

export interface NextError {
  /** the file (`./app/globals.css:2:1`) or, for a runtime error, its first line */
  where: string;
  message: string[];
  stack: string[];
  hint: string | null;
}

// A new status line ends an error block (`○ Compiling`, ` GET / 500 in …`, `✓ Compiled`, `⚠ …`).
const statusLine = /^\s*(?:[○✓⚠▲]|(?:GET|POST|HEAD|PUT|DELETE|PATCH) \/)/;
const stackLine = /^\s*(?:at |\[at |\(from )/;

/** Parses one `⨯` block (without the `⨯ `); null when it holds nothing worth showing. */
export function parseNextError(lines: string[], nodeVersion = process.version): NextError | null {
  const clean = lines.map((l) => l.replace(/\x1b\[[0-9;]*m/g, '').trimEnd()).filter((l) => l.trim());
  if (!clean.length) return null;
  const [where, ...rest] = clean;
  const message = rest.filter((l) => !stackLine.test(l) && !/^\s*[{}]|^\s+(digest|errno|code|syscall|path):|^-+$|https?:\/\/\S{120}/.test(l)).slice(0, 4);
  const stack = rest.filter((l) => stackLine.test(l)).slice(0, 4).map((l) => l.trim());
  let text = clean.join('\n');
  try {
    text = decodeURIComponent(text); // a Turbopack panic carries its message in a bug-report URL
  } catch {}
  return { where, message, stack, hint: nextErrorHint(text, nodeVersion) };
}

/** The fix for errors a fresh app hits; null for the app's own errors. */
export function nextErrorHint(text: string, nodeVersion = process.version): string | null {
  if (/require\(\) of ES Module|ERR_REQUIRE_ESM/.test(text)) {
    if (supportsNode(nodeVersion)) {
      return `Node ${nodeVersion} can require() ES modules: this failure is cached by Turbopack from an older Node. ` +
        `Fix: stop next dev, rm -rf .next/dev/cache/turbopack, restart (next-native dev clears it itself when the Node version changed).`;
    }
    return `Node ${nodeVersion} cannot require() ES modules (on by default from Node 22.12 / 20.19), which Tailwind v4's ` +
      `@tailwindcss/turbopack needs. Fix: nvm install 24, then restart next-native dev ` +
      `(it clears Turbopack's cached failure when the Node version changed; for plain next dev: rm -rf .next/dev/cache/turbopack). ${guide('node')}`;
  }
  const old = /(?:Can't resolve|Cannot find (?:module|package)) ['"]next-native(\/[\w./-]+)?['"]/.exec(text);
  if (old) {
    return `next-native${old[1] ?? ''} is the old name: import @next-native/core${old[1] ?? ''} (npm install @next-native/core; the command stays npx next-native). ${guide('install')}`;
  }
  if (/next-native/.test(text) && /Can't resolve|outside configured roots/.test(text)) {
    return `The app does not resolve next-native: run next-native link in the app's folder (a "file:" dependency + ` +
      `withNextNative in next.config). Turbopack caches a failed resolution: if it persists after linking, ` +
      `stop next dev and rm -rf .next/dev/cache/turbopack .next/cache/turbopack (next-native link and dev do this when they relink).`;
  }
  return null;
}

export function formatNextError(e: NextError): string {
  const lines = [`${style.red('next dev error')} ${style.bold(e.where)}`, ...e.message.map((l) => `  ${l.trim()}`),
    ...e.stack.map((l) => style.dim(`    ${l}`))];
  if (e.hint) lines.push(style.yellow(`  hint: ${e.hint}`));
  return lines.join('\n');
}

/**
 * Feeds next dev's lines; calls `report` once per error block, skipping a repeat of the last one (next dev prints it
 * again for every request) until next dev compiles something successfully.
 */
export function nextErrorReporter(report: (e: NextError) => void, nodeVersion = process.version): { line(l: string): void; flush(): void } {
  let block: string[] | null = null;
  let last = '';
  const flush = () => {
    if (!block) return;
    const e = parseNextError(block, nodeVersion);
    block = null;
    const key = e ? [e.where, ...e.message].join('\n') : '';
    if (e && key !== last) report(e);
    last = key;
  };
  let experiments = false; // next dev's "- Experiments (use with caution):" list: `⨯ name` is an experiment turned off
  return {
    line(raw: string) {
      const l = raw.replace(/\x1b\[[0-9;]*m/g, '');
      if (/^\s*- Experiments\b/.test(l)) experiments = true;
      // `  · cpus: 4`, `  ✓ x (reason)`, `  ? y (invalid experimental key)` (app-info-log.js): the list ends at another line
      else if (experiments && /^\s+[·✓⨯?]\s+[\w.-]+(?::\s.*|\s+\(.*\))?\s*$/.test(l)) return;
      else experiments = false;
      const start = l.match(/^\s*(?:⨯|FATAL:)\s+(.*)$/);
      if (start) {
        flush();
        block = [start[1]];
      } else if (block && (!l.trim() || statusLine.test(l))) {
        flush();
      } else if (block) {
        block.push(l);
      }
      if (/^\s*✓ Compiled|^\s*(?:GET|POST) \/\S* 200 /.test(l)) last = '';
    },
    flush,
  };
}
