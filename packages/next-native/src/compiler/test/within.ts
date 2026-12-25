import { after, type TestContext } from 'node:test';

// Repeated edits need one patch per step. On macOS FSEvents can miss individual saves
// even at low load. Use the real polling backend for these sequences. watch-gate.ts exercises
// the default watcher separately. NN_WATCH_POLLING=0 runs the sequences with events too.
export function watchSequence(t?: TestContext) {
  if (process.platform !== 'darwin' || process.env.NN_WATCH_POLLING !== undefined) return;
  process.env.NN_WATCH_POLLING = '1';
  const restore = () => { delete process.env.NN_WATCH_POLLING; };
  if (t) t.after(restore);
  else after(restore);
}

// within: a test's wait for an event (a file watcher's rebuild, a patch) that fails with `what` after `s` seconds
// instead of hanging the whole npm test (merge-check-flakes: a stalled fseventsd never reports a save). The bound only
// ends a hang: a starved host is slow, not silent.
export const WATCHER = 'the file watcher reported nothing';

export function within<T>(p: Promise<T>, s: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} within ${s} s`)), s * 1000)))])
    .finally(() => clearTimeout(timer));
}
