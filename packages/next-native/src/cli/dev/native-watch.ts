import fs from 'node:fs';
import path from 'node:path';
import { pollFiles, watchMode } from '../../compiler/poll-files.ts';
import type { DeviceHub } from './hub.ts';
import { log, UserError } from '../util/log.ts';

const ignored = /(^|\/)(node_modules|\.next|\.next-native|\.git)\//;

/**
 * Files that may change the native shell; everything else reaches the app as data. Deliberately
 * broad: the native input hash decides whether a rebuild is really needed.
 */
export function isNativeInput(rel: string): boolean {
  if (ignored.test(rel)) return false;
  return rel.endsWith('.swift') || rel.endsWith('next-native.config.json') || /(^|\/)ios\/(Vendor|Templates|scripts|Targets)\//.test(rel) ||
    /(^|\/)native\/ios\/targets\//.test(rel); // an extension target's target.json and files
}

/**
 * The Android shell's inputs (`dev android`): the app's Kotlin (native/android, `*.android.kt`, framework modules), the
 * config, and the framework's runtime, templates, scripts and vendored sources (Yoga).
 */
export function isAndroidNativeInput(rel: string): boolean {
  if (ignored.test(rel)) return false;
  return rel.endsWith('.kt') || rel.endsWith('next-native.config.json') ||
    /(^|\/)android\/(runtime|templates|scripts|vendor)\//.test(rel) || /(^|\/)ios\/Vendor\/yoga\//.test(rel) ||
    /(^|\/)native\/android\/targets\//.test(rel); // a target's target.json and res/
}

/**
 * Watches `roots` recursively and reports
 * batches of changed native inputs (`isInput`, iOS's by default) after `debounceMs` of quiet.
 */
export function watchNative(roots: string[], onChange: (files: string[]) => void, debounceMs = 80, isInput = isNativeInput): () => void {
  const changed = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  const queue = (files: string[]) => {
    for (const f of files) changed.add(f);
    clearTimeout(timer);
    timer = setTimeout(() => {
      const batch = [...changed];
      changed.clear();
      onChange(batch);
    }, debounceMs);
  };
  const stops = watchMode() !== 'events'
    ? [pollFiles(roots, queue, isInput, 1000, {
        includeVendored: true,
        descend: (name, rel) => !/^(node_modules|\.next|\.next-native|\.git)$/.test(name)
          && !/(^|\/)(ios\/Tests|android\/tests)$/.test(rel.split(path.sep).join('/')),
      })]
    : roots.map((root) => {
        const watcher = fs.watch(root, { recursive: true }, (_event, file) => {
          if (file && isInput(file)) queue([path.join(root, file)]);
        });
        return () => watcher.close();
      });
  return () => {
    clearTimeout(timer);
    for (const stop of stops) stop();
  };
}

const DIAGNOSTIC = /^(?:e: )?(?:file:\/\/)?(.+?\.(?:kt|swift)):(\d+:\d+: (error|warning|note): .*)$/;

/** The compiler's `<file>:<line>:<col>: error: …` diagnostics (kotlinc, swiftc) of a failed native build, each with the
 *  source lines it prints under it (swiftc's ` 9 | …` box, kotlinc's line + caret), paths relative to the app; null
 *  when there are none (a linker or tool failure). */
export function compileErrors(output: string, appDir: string): string | null {
  const lines = output.split('\n').map((l) => l.trimEnd());
  const out = new Map<string, string[]>();
  lines.forEach((l, i) => {
    const m = DIAGNOSTIC.exec(l.trim());
    if (!m || m[3] !== 'error') return;
    const file = m[1].startsWith(appDir + path.sep) ? path.relative(appDir, m[1]) : m[1];
    const head = `${file}:${m[2]}`;
    if (out.has(head)) return;
    const next = lines.slice(i + 1, i + 13);
    const box = next.findIndex((n) => !/^\s*\d*\s*\|/.test(n)); // swiftc: numbered source lines and their notes
    const source = box > 0 ? next.slice(0, box)
      : next.length > 1 && !DIAGNOSTIC.test(next[0].trim()) && /^\s*\^+$/.test(next[1]) ? next.slice(0, 2) : []; // kotlinc
    out.set(head, [head, ...source]);
  });
  return out.size ? [...out.values()].map((b) => b.join('\n')).join('\n') : null;
}

/** A native build that failed in the compiler: its diagnostics are the message (the developer's own code to fix, so no
 *  build-script command line, kotlinc arguments or stack; exit 1 as any CLI error). */
export class NativeCompileError extends UserError {
  readonly language: string;
  readonly errors: string;
  constructor(language: string, errors: string) {
    super(`${language} compile error\n${errors}`);
    this.language = language;
    this.errors = errors;
  }
}

/** A failed native build (`run`'s CommandError) as a NativeCompileError when its output has compiler errors, else as is. */
export function nativeBuildError(e: unknown, appDir: string, language: string): unknown {
  const result = (e as { result?: { stdout: string; stderr: string } }).result;
  const errors = compileErrors(result ? `${result.stdout}\n${result.stderr}` : String((e as Error)?.message), appDir);
  return errors ? new NativeCompileError(language, errors) : e;
}

/** A failed dev-shell rebuild: its compile errors go to the devices' dev overlays, which keep running the last build,
 *  and are the error the terminal prints. */
export function compileFailure(e: Error, appDir: string, language: string, hub: DeviceHub, failed?: { last: boolean }): Error {
  const err = (e instanceof NativeCompileError ? e : nativeBuildError(e, appDir, language)) as Error;
  // the overlay: the diagnostics without their source lines (wrapped at a phone's width, swiftc's boxes and kotlinc's
  // carets point nowhere; the terminal has them)
  const heads = err instanceof NativeCompileError && err.errors.split('\n').filter((l) => DIAGNOSTIC.test(l)).join('\n');
  if (heads) hub.broadcast({ type: 'islands-error', message: `${(err as NativeCompileError).language} compile error (the app runs its last build)\n${heads}` });
  if (failed) failed.last = true;
  return err;
}

/** After a dev-shell rebuild that succeeded: true when nothing is left to do (the shell is unchanged). An unchanged shell
 *  after a failed rebuild (the error undone: the app already runs this build) is said, and the devices' "Build error" is
 *  cleared as an islands build that recovers clears its own (`islands`); a changed one relaunches, which clears it. */
export function compileFixed(cached: boolean, failed: { last: boolean }, hub: DeviceHub, what: string): boolean {
  const was = failed.last;
  failed.last = false;
  if (!cached || !was) return cached;
  hub.broadcast({ type: 'islands' });
  console.log(`native change: ${what}: compiles again, the same as the running build (no reinstall)`);
  return true;
}

/** next-native.config.json's fields the islands bundle reads once, when the session starts (which client files are web
 *  islands: `dom`, module swaps: `aliases`), and the fields the dev companion reads once (`routes`, `presentation`, `initialRoute`). */
const ISLANDS_FIELDS = ['dom', 'aliases'] as const;
const SESSION_FIELDS = ['routes', 'presentation', 'initialRoute'] as const;

/**
 * Warn when a save changes a field that needs a fresh session. Compare the next save with the returned config.
 */
export function islandsConfigNote<C extends Partial<Record<(typeof ISLANDS_FIELDS)[number] | (typeof SESSION_FIELDS)[number], unknown>>>(before: C, after: C, say = (m: string) => log.warn(m)): C {
  const changed = ISLANDS_FIELDS.filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null));
  if (changed.length) say(`next-native.config.json ${changed.join(' / ')} changed. Press Ctrl-C and rerun the same command to rebuild the islands.`);
  const sessionChanged = SESSION_FIELDS.filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null));
  if (sessionChanged.length) say(`next-native.config.json ${sessionChanged.join(' / ')} changed. Press Ctrl-C and rerun the same command to apply the new routing.`);
  return after;
}
