import fs from 'node:fs';
import path from 'node:path';
import { isVendoredPackage } from './client-modules.ts';

/** fn's result, or undefined when its folder or file went away during the scan or cannot be read (skipped, as the
 *  watcher skips them: a throw in the interval would end dev). */
function gone<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch (e) {
    // Keep following valid file links, but skip a cycle just like a dangling link.
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes((e as NodeJS.ErrnoException).code ?? '')) return undefined;
    throw e;
  }
}

export function watchMode() {
  if (process.env.NN_WATCH_POLLING === '1') return 'poll';
  return process.platform === 'darwin' && process.env.NN_WATCH_POLLING !== '0' ? 'hybrid' : 'events';
}

export function stamp(st: fs.Stats): string {
  return `${st.ino}:${st.mtimeMs}:${st.ctimeMs}:${st.size}`;
}

export function fileStamp(file: string) {
  const st = gone(() => fs.statSync(file, { throwIfNoEntry: false }));
  return st?.isFile() ? stamp(st) : undefined;
}

interface Subscriber {
  onChange: (files: string[]) => void;
  isInput: (rel: string) => boolean;
  descend: (name: string, rel: string) => boolean;
  includeVendored?: boolean;
  // Exact graph inputs, including packages outside the project. No directory
  // walk is needed for these, even when the graph reaches into node_modules.
  files?: Set<string>;
  hints: boolean;
  delay: number;
  last: Map<string, string>;
}

const trees = new Map<string, ReturnType<typeof tree>>();

// One recursive handle and verification pass per root. Each subscriber has its
// own baseline: joining a session must not swallow a pending save for a peer.
function tree(root: string) {
  const subscribers = new Set<Subscriber>();
  const dirs = new Map<string, Subscriber[]>();
  let watcher: fs.FSWatcher | undefined;
  let timer: ReturnType<typeof setTimeout>;
  // Under load macOS can delay the entire recursive FSEvents stream for
  // seconds. File watches use kqueue instead. Share them across island graphs,
  // bound open descriptors and keep verifying even when a watch cannot start.
  const handles = new Map<string, { watcher: fs.FSWatcher; inode: string }>();
  let fileLimit = 2048;
  const closeFiles = () => {
    for (const { watcher } of handles.values()) watcher.close();
    handles.clear();
  };
  const follow = (f: string, value: string | undefined) => {
    const current = handles.get(f);
    const inode = value?.split(':', 1)[0];
    if (current?.inode === inode) return;
    current?.watcher.close();
    handles.delete(f);
    if (!inode || handles.size >= fileLimit) return;
    try {
      const watcher = fs.watch(f, () => hint('change', path.relative(root, f)));
      handles.set(f, { watcher, inode });
      watcher.on('error', () => {
        watcher.close();
        if (handles.get(f)?.watcher === watcher) handles.delete(f);
      });
    } catch (e) {
      // Leave descriptors available to the compiler on a low-limit host.
      if (['EMFILE', 'ENFILE'].includes((e as NodeJS.ErrnoException).code ?? '')) {
        fileLimit = 0;
        closeFiles();
      }
    }
  };
  const hint = (_event: string, file: string | null) => {
    if (!file) return;
    const f = path.join(root, file);
    const active = dirs.get(path.dirname(f));
    const targets = [...subscribers].filter(s => s.hints && (s.files?.has(f) || (active?.includes(s) && s.isInput(file))));
    if (!targets.length) return;
    const value = fileStamp(f);
    if (handles.has(f)) follow(f, value); // atomic replacement
    for (const s of targets) {
      if (value === s.last.get(f)) continue;
      if (value) s.last.set(f, value);
      else s.last.delete(f);
      s.onChange([f]);
    }
  };
  const verify = (joining?: Subscriber) => {
    const start = performance.now();
    const next = new Map([...subscribers].map(s => [s, new Map<string, string>()]));
    const exact = new Map<string, string | undefined>();
    for (const [s, now] of next) for (const f of s.files ?? []) {
      if (!exact.has(f)) exact.set(f, fileStamp(f));
      const value = exact.get(f);
      if (value) now.set(f, value);
    }
    if (process.platform === 'darwin') {
      const watched = [...subscribers].filter(s => s.hints && s.files);
      for (const f of handles.keys()) if (!watched.some(s => s.files!.has(f))) follow(f, undefined);
      for (const [f, value] of exact) {
        if (f.startsWith(root + path.sep) && !f.includes('/node_modules/') && watched.some(s => s.files!.has(f))) follow(f, value);
      }
    }
    dirs.clear();
    const walk = (dir: string, prefix: string, active: Subscriber[], vendored = false) => {
      dirs.set(dir, active);
      for (const e of gone(() => fs.readdirSync(dir, { withFileTypes: true })) ?? []) {
        const rel = prefix + e.name;
        const f = path.join(dir, e.name);
        if (e.isDirectory()) {
          let targets = active.filter(s => s.descend(e.name, rel));
          if (!targets.length) continue;
          if (vendored && /^(docs|skill|test|test-fixtures)$/.test(e.name)) continue;
          const vendor = vendored || isVendoredPackage(f);
          if (vendor) targets = targets.filter(s => s.includeVendored);
          if (targets.length) walk(f, rel + path.sep, targets, vendor);
        } else {
          const targets = active.filter(s => s.isInput(rel));
          if (!targets.length) continue;
          const value = exact.has(f) ? exact.get(f) : fileStamp(f);
          if (value) for (const s of targets) next.get(s)!.set(f, value);
        }
      }
    };
    walk(root, '', [...subscribers]);
    const changes = new Map<Subscriber, string[]>();
    for (const [s, now] of next) {
      if (s !== joining) {
        const files: string[] = [];
        for (const [f, value] of now) if (s.last.get(f) !== value) files.push(f);
        for (const f of s.last.keys()) if (!now.has(f)) files.push(f);
        if (files.length) changes.set(s, files);
      }
      s.last = now;
    }
    clearTimeout(timer);
    const delay = Math.min(...[...subscribers].map(s => s.delay));
    // Bound the duty cycle of large checkouts. Event hints still run immediately.
    const backoff = Math.min(5000, (performance.now() - start) * 350);
    timer = setTimeout(verify, joining ? delay : Math.max(delay, backoff));
    for (const [s, files] of changes) if (subscribers.has(s)) s.onChange(files);
  };
  return (s: Subscriber) => {
    subscribers.add(s);
    verify(s);
    if (s.hints && !watcher) {
      try {
        watcher = fs.watch(root, { recursive: true }, hint);
        watcher.on('error', () => watcher?.close()); // verification continues
      } catch (e) {
        console.warn(`next-native: watching ${root} by polling only: ${(e as Error).message}`);
      }
    }
    return () => {
      if (!subscribers.delete(s) || subscribers.size) return;
      clearTimeout(timer);
      watcher?.close();
      closeFiles();
      trees.delete(root);
    };
  };
}

function subscribe(root: string, s: Subscriber) {
  const add = trees.get(root) ?? tree(root);
  trees.set(root, add);
  return add(s);
}

// Start tracking a new module before the bundler reads it. Keep the baseline
// for existing inputs between builds, including those outside the project.
export function pollGraph(dir: string, roots: Iterable<string>, onChange: Subscriber['onChange']) {
  const valid = (file: string) => path.isAbsolute(file) && !file.includes('\0');
  const files = new Set([...roots].filter(valid));
  const hints = watchMode() === 'hybrid';
  const s: Subscriber = { files, hints, delay: hints ? 1000 : 300, onChange,
    isInput: () => false, descend: () => false, last: new Map() };
  const stop = subscribe(fs.realpathSync(dir), s);
  const add = (file: string) => {
    if (!valid(file) || files.has(file)) return;
    files.add(file);
    const value = fileStamp(file);
    if (value) s.last.set(file, value);
  };
  const retain = (keep: Set<string>) => {
    for (const f of files) if (!keep.has(f)) {
      files.delete(f);
      s.last.delete(f);
    }
  };
  return { add, retain, stop };
}

const descend = (name: string) => !/^(node_modules|\.next|\.next-native|\.git)$/.test(name);

/** Synchronously establish a baseline before returning, including in polling-only mode. */
export function pollFiles(roots: string[], onChange: Subscriber['onChange'], isInput: Subscriber['isInput'],
  interval: number, options: Partial<Pick<Subscriber, 'descend' | 'hints' | 'includeVendored' | 'files'>> = {}): () => void {
  const hints = options.hints ?? watchMode() === 'hybrid';
  const stops = roots.map(dir => subscribe(path.resolve(dir),
    { descend, ...options, hints, delay: hints ? 1000 : interval, onChange, isInput, last: new Map() }));
  return () => stops.forEach(stop => stop());
}
