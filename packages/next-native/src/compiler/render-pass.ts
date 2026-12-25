// The build's render pass (island-safety-net): before a release ships, every
// prerendered route's client components render once in this machine's JavaScript (Node's vm, no device, no network)
// with the release islands bundle, its document-lite and its safety net (runtime/safety-net.js). What would fall back
// to a web island on a device is recorded in next-native.web-islands.json (web-islands-record.ts), so the build makes
// those web islands from the start. The props are the route's own: its prerendered RSC payload (`.next/server/app/
// **/*.rsc`), decoded with Next's React Flight client. Native is a stub: commits go nowhere, native calls and requests
// never answer, timers run for a moment and stop; nothing leaves the machine.
//
// What it does not see (LIMITS): routes without a prerendered payload (dynamic ones), what a component does only after
// a tap or a request's answer, and a component that throws an app error first (a context a layout's provider in
// another segment gives it: each segment's islands render apart): those are listed as not checked.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

export interface RenderPassResult {
  routes: number; islands: number; ms: number;
  /** module key ("[project]/app/x.tsx#default") → why it would fall back */
  found: { key: string; why: string }[];
  /** components that threw something else first: the safety net could not judge them here */
  notChecked: { key: string; error: string }[];
  /** routes whose payload this pass could not read */
  skipped: string[];
  /** the last pass's answer: the same islands bundle and payloads */
  cached?: boolean;
}

type Ref = { module: string | number; export: string };
const REF = Symbol('nn.clientRef');
const ELEMENT = Symbol.for('react.transitional.element');
const LAZY = Symbol.for('react.lazy');
const FRAGMENT = Symbol.for('react.fragment');

/** Decodes a Flight payload with Next's own client (its React), client references as markers, and reads it with `read`
 *  (a client reference's row resolves when read: the markers stay installed meanwhile). */
async function decode<T>(projectDir: string, text: string, read: (root: unknown) => T): Promise<T> {
  const req = createRequire(path.join(projectDir, 'package.json'));
  const next = path.dirname(req.resolve('next/package.json'));
  const client = req(path.join(next, 'dist/compiled/react-server-dom-turbopack/cjs/react-server-dom-turbopack-client.browser.production.js')) as
    { createFromReadableStream: (s: ReadableStream, o: object) => Promise<unknown> };
  const markers = new Map<string, unknown>();
  const marker = (module: string | number, name: string) => {
    const k = `${module}#${name}`;
    if (!markers.has(k)) markers.set(k, Object.assign(function ClientReference() { return null; }, { [REF]: { module, export: name } satisfies Ref }));
    return markers.get(k);
  };
  const g = globalThis as Record<string, unknown>;
  const had = { require: g.__turbopack_require__, load: g.__turbopack_load_by_url__ };
  const loaded = Promise.resolve();
  g.__turbopack_require__ = (id: string | number) => new Proxy({}, {
    // (not a thenable: an async module's `then` would wait forever)
    get: (_t, k) => (typeof k === 'string' && k !== 'then' ? marker(id, k) : undefined),
    getOwnPropertyDescriptor: (_t, k) => (typeof k === 'string' && k !== 'then' ? { value: marker(id, k), writable: true, enumerable: true, configurable: true } : undefined),
    has: (_t, k) => k !== 'then',
  });
  g.__turbopack_load_by_url__ = () => loaded;
  try {
    const body = text[0] === '~' || text[0] === '#' ? text.slice(1) : text; // (Cache Components' partial byte: ~ partial, # complete)
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(body)); c.close(); } });
    // (a payload whose rows never all resolve, a stream it was cut from: not read)
    let timer: NodeJS.Timeout | undefined;
    const root = await Promise.race([client.createFromReadableStream(stream, { callServer: () => new Promise(() => {}) }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('the payload did not resolve')), 2000); })]).finally(() => clearTimeout(timer));
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); // rows that resolve after the root
    return read(root);
  } finally {
    g.__turbopack_require__ = had.require;
    g.__turbopack_load_by_url__ = had.load;
  }
}

/** The islands a decoded payload renders, in the props format native gives the islands runtime (islands.js revive). */
function islandsOf(root: unknown, internal: (ref: Ref) => boolean) {
  // (an element's type is a lazy reference to its client reference's row: `$L<n>`)
  const refOf = (t: unknown): Ref | null => { t = resolve(t); return (typeof t === 'function' && (t as { [REF]?: Ref })[REF]) || null; };
  function resolve(v: unknown): unknown {
    for (let i = 0; i < 8 && v && typeof v === 'object' && (v as { $$typeof?: symbol }).$$typeof === LAZY; i++) {
      const l = v as { _payload: unknown; _init: (p: unknown) => unknown };
      try { v = l._init(l._payload); } catch { return null; }
    }
    const t = v as { status?: string; value?: unknown; then?: (a: () => void, b: () => void) => void } | null;
    if (!t || typeof t !== 'object' || typeof t.then !== 'function') return v;
    if (t.status !== 'fulfilled') try { t.then(() => {}, () => {}); } catch { /* not ready */ } // (a row the client parses on first use)
    return t.status === 'fulfilled' ? resolve(t.value) : null;
  }
  const isElement = (v: unknown): v is { type: unknown; props: Record<string, unknown>; key: string | null } => !!v && typeof v === 'object' && (v as { $$typeof?: symbol }).$$typeof === ELEMENT;
  let ids = 0;
  // a client element whose type is Next's ClientPageRoot / ClientSegmentRoot: the page or layout it wraps
  const unwrap = (el: { type: unknown; props: Record<string, unknown> }) => {
    const ref = refOf(el.type);
    if (!ref || !internal(ref)) return ref ? { ref, props: el.props } : null;
    const inner = refOf(el.props.Component);
    if (!inner) return null;
    const { Component: _c, ...props } = el.props;
    return { ref: inner, props };
  };
  const value = (v: unknown, seen: Set<unknown>): unknown => {
    v = resolve(v);
    if (v === undefined) return '$undefined';
    if (v === null || typeof v !== 'object') {
      if (typeof v === 'function') return refOf(v) ? { $nnRef: refOf(v) } : { $nnAction: 'render-pass' }; // (a Server Action: never called here)
      return typeof v === 'number' && !Number.isFinite(v) ? null : typeof v === 'bigint' ? String(v) : v;
    }
    if (seen.has(v)) return '$undefined';
    seen.add(v);
    try {
      if (v instanceof Date) return { $nnDate: v.toISOString() };
      if (isElement(v)) {
        const c = unwrap(v);
        if (c) return { $nnEl: { module: c.ref.module, export: c.ref.export, props: props(c.props, seen), ...(v.key != null ? { key: v.key } : {}) } };
        if (v.type === FRAGMENT || typeof v.type !== 'string') return value(v.props.children, seen);
        return { $nnEl: { tag: v.type, props: value(v.props, seen), ...(v.key != null ? { key: v.key } : {}) } };
      }
      if (Array.isArray(v)) return v.map((x) => value(x, seen));
      if (v instanceof Map || v instanceof Set) return {};
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, value(x, seen)]));
    } finally { seen.delete(v); }
  };
  // server children: their slot, with the client components in them as nested islands (portals: context flows in)
  const nested = (v: unknown, out: object[], seen: Set<unknown>) => {
    v = resolve(v);
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) return v.forEach((x) => nested(x, out, seen));
    if (!isElement(v)) return;
    const c = unwrap(v);
    if (c) return void out.push({ at: --ids, module: c.ref.module, export: c.ref.export, props: props(c.props, new Set()) });
    nested(v.props, out, seen);
  };
  const props = (p: Record<string, unknown>, seen: Set<unknown>) => Object.fromEntries(Object.entries(p).map(([k, x]) => {
    if (k !== 'children') return [k, value(x, seen)];
    const inSlot: object[] = [];
    nested(x, inSlot, new Set());
    return [k, { $nnSlot: --ids, islands: inSlot }];
  }));
  // the payload's top-level client components (layouts', pages', Next's own internals looked through)
  const out: { module: string | number; export: string; props: unknown }[] = [];
  const seen = new Set<unknown>();
  const walk = (v: unknown) => {
    v = resolve(v);
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    if (isElement(v)) {
      const c = unwrap(v);
      if (c) return void out.push({ module: c.ref.module, export: c.ref.export, props: props(c.props, new Set()) });
      return walk(v.props);
    }
    for (const x of Array.isArray(v) ? v : v instanceof Map ? [...v.values()] : Object.values(v)) walk(x); // (a Map: Next's child segments)
  };
  walk(root);
  return out;
}

/** The prerendered routes' payloads (`.next/server/app/**\/*.rsc`, not the per-segment prefetches) → their pathnames. */
function payloads(nextDir: string): { route: string; file: string }[] {
  const app = path.join(nextDir, 'server/app');
  if (!fs.existsSync(app)) return [];
  const out: { route: string; file: string }[] = [];
  const walk = (dir: string, segs: string[]) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) { if (!e.name.endsWith('.segments')) walk(path.join(dir, e.name), /^\(.*\)$/.test(e.name) ? segs : [...segs, e.name]); continue; }
      if (!e.name.endsWith('.rsc')) continue;
      const route = '/' + [...segs, e.name.slice(0, -4)].join('/');
      out.push({ route: route === '/index' ? '/' : route, file: path.join(dir, e.name) });
    }
  };
  walk(app, []);
  return out.sort((a, b) => a.route.localeCompare(b.route));
}

/**
 * Renders every prerendered route's client components with the release islands bundle `islandsFile` (its chunks
 * beside it); `deployment`: a deployment build's registry and Flight id map, as native hands them over. A client
 * reference of Next's own (its router, ClientPageRoot: below next/dist) is looked through.
 */
export async function renderPass(options: Omit<PassOptions, 'deployment'> & { deployment?: Deployment | (() => Promise<Deployment | undefined>) }): Promise<RenderPassResult> {
  const { deployment, ...rest } = options;
  const o: PassOptions = rest;
  // the same islands bundle and payloads as one of the last passes (a build again without changes): its answer. A few
  // are kept: builds of one app into two folders (bundle.test's warm guard, two compilers alternating) both reuse theirs
  const cacheFile = path.join(o.nextDir, 'cache', 'next-native-render-pass.json');
  const key = passKey(o);
  let kept: { key: string; result: RenderPassResult }[] = [];
  try { kept = JSON.parse(fs.readFileSync(cacheFile, 'utf8')).passes ?? []; } catch { /* none yet */ }
  const hit = kept.find((p) => p.key === key);
  if (hit) return { ...hit.result, cached: true };
  o.deployment = typeof deployment === 'function' ? await deployment() : deployment; // (only when it renders)
  // in a worker thread: what the islands leave behind (a promise rejected with no handler, a timer) stays there
  const result = await new Promise<RenderPassResult>((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { [WORKER]: o } });
    w.once('message', resolve);
    w.once('error', reject);
    w.once('exit', (code) => reject(new Error(`the render pass's worker exited (${code})`)));
  });
  try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify({ passes: [{ key, result }, ...kept].slice(0, 4) })); } catch { /* read-only .next */ }
  return result;
}
const WORKER = '$nnRenderPass';
/** What a pass's answer depends on: the islands bundle (its chunks too: their content) and `next build`'s output (its
 *  build id and the payloads' names and sizes: reading 20 MB of payloads on every build again cost more than the rest of
 *  the check; the deployment's ids follow from the two). */
function passKey(o: PassOptions): string {
  // Invalidate answers from the wrapped VM global, which lost DOM errors on Node 26.
  const h = createHash('sha256').update('ordinary-global-v1\0');
  const dir = path.dirname(o.islandsFile);
  for (const f of [o.islandsFile, ...listFiles(path.join(dir, 'islands')).filter((f) => f.endsWith('.js'))]) h.update(f).update(fs.readFileSync(f));
  try { h.update(fs.readFileSync(path.join(o.nextDir, 'BUILD_ID'))); } catch { /* none */ }
  for (const p of payloads(o.nextDir)) h.update(`${p.file} ${fs.statSync(p.file).size}\n`);
  return h.digest('hex');
}
const listFiles = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).map((f) => path.join(dir, f)).sort() : []);
type Deployment = { registry: Record<string, string>; idMap: Record<string, string> };
type PassOptions = { projectDir: string; nextDir: string; islandsFile: string; deployment?: Deployment; settleMs?: number };
async function pass(o: PassOptions): Promise<RenderPassResult> {
  const t0 = performance.now();
  const dir = path.dirname(o.islandsFile);
  const timers = new Map<number, NodeJS.Timeout>(), due = new Map<number, number>();
  const notChecked = new Map<string, string>();
  let context: vm.Context;
  const call = (name: string, ...args: unknown[]) => { try { (context[name] as (...a: unknown[]) => void)(...args); } catch { /* the pass goes on */ } };
  const host = {
    setTimer: (id: number, ms: number) => {
      clearTimeout(timers.get(id));
      due.set(id, performance.now() + ms);
      timers.set(id, setTimeout(() => { timers.delete(id); due.delete(id); call('__nnFireTimer', id); }, Math.max(0, ms)));
    },
    clearTimer: (id: number) => { clearTimeout(timers.get(id)); timers.delete(id); due.delete(id); },
    now: () => performance.now(),
    log: () => {},
    callModule: () => {}, // never answers
    callModuleSync: () => (stub(), 'null'),
    loadScript: (file: string) => vm.runInContext(fs.readFileSync(path.join(dir, file), 'utf8'), context, { filename: file }),
    ...(o.deployment ? { deployment: () => ({ registry: o.deployment!.registry, actions: {}, idMap: o.deployment!.idMap }) } : {}),
  };
  const nn = {
    commit: () => {},
    formOp: () => '',
    // an island's error no safety net takes (the app's, or one only this pass makes): not judged here
    islandError: (at: number, message: string) => {
      const k = mountedAt.get(at);
      if (k && !notChecked.has(k)) {
        // A missing feature check no longer redirects an unrelated app error to the safety net.
        // Keep the build's native stand-in diagnostic for the ordinary error path too.
        const run = (context.__nnSafetyRun as (() => number) | undefined)?.();
        notChecked.set(k, run !== undefined && stubbed.has(run) ? standIn(message) : message);
      }
      return true;
    },
    navigate: () => {}, openURL: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {},
    callServer: () => {}, remountSegment: () => {}, boundariesBetween: () => '', islandHeld: () => {},
  };
  // (a native API answered by a stand-in: a failure in that run of JavaScript may be the stand-in's, so it is not judged)
  const stubbed = new Set<number>();
  const standIn = (why: string) => `it failed where this pass stands in for a native API (${why})`;
  const stub = () => { try { stubbed.add((context.__nnSafetyRun as () => number)()); } catch { /* before the runtime */ } };
  const web = new Proxy({ cookies: () => '', randomUUID: () => crypto.randomUUID(),
    // (a phone-sized window and a navigator, as native reports them: web/window.js, web/navigator.js)
    env: () => JSON.stringify({ width: 390, height: 844, scale: 3, screenWidth: 390, screenHeight: 844 }),
    navigatorInfo: () => JSON.stringify({ userAgent: 'Mozilla/5.0 (iPhone) next-native render pass', platform: 'iPhone', languages: ['en-US'], hardwareConcurrency: 4 }) } as Record<string, unknown>, { get: (t, k) => t[k as string] ?? (() => { stub(); return undefined; }) });
  // Node 26's contextified global turns a throwing __nnNoDocument getter into a
  // ReferenceError. An ordinary VM global preserves the safety net's own error.
  context = vm.createContext(vm.constants.DONT_CONTEXTIFY);
  Object.assign(context, { __nnHost: host, __nn: nn, __nnWeb: web, queueMicrotask });
  const mountedAt = new Map<number, string>();
  vm.runInContext(fs.readFileSync(o.islandsFile, 'utf8'), context, { filename: 'islands.js' });
  const idMap = (JSON.parse(String(vm.runInContext('__nnRuntimeInfo()', context))) as { idMap: Record<string, string> }).idMap ?? {};
  const keyOf = (id: string | number) => idMap[String(id)] ?? String(id);
  // (Next's own client references: below next/dist, or a Flight id the islands bundle does not map, as its router's)
  const internal = (ref: Ref) => /^\d+$/.test(keyOf(ref.module)) || /[\\/]node_modules[\\/]next[\\/]dist[\\/]/.test(keyOf(ref.module));
  const routes = payloads(o.nextDir);
  let islands = 0, n = 0;
  const skipped: string[] = [];
  for (const [r, { route, file }] of routes.entries()) {
    let tree: ReturnType<typeof islandsOf>;
    try { tree = await decode(o.projectDir, fs.readFileSync(file, 'utf8'), (root) => islandsOf(root, internal)); } catch { skipped.push(route); continue; }
    call('__nnSetRoute', JSON.stringify({ pathname: route, search: '', params: {} }));
    for (const i of tree) {
      const rootId = -1 - n++;
      const key = keyOf(i.module) + '#' + i.export;
      mountedAt.set(rootId, key);
      islands++;
      let json: string;
      try { json = JSON.stringify(i.props); } catch { notChecked.set(key, 'its props do not serialize'); continue; }
      call('__nnMountIsland', rootId, i.module, i.export, json, -1000 - r);
      await new Promise((res) => setImmediate(res)); // (each its own run of JavaScript, as native's calls are)
    }
    // effects (React's scheduler: a timer) and the timers they start soon after, up to settleMs
    for (const end = performance.now() + (o.settleMs ?? 50); performance.now() < end;) {
      await new Promise((res) => setImmediate(res));
      const next = Math.min(...due.values());
      if (!(next < performance.now() + 20)) break;
      await new Promise((res) => setTimeout(res, Math.max(0, next - performance.now())));
    }
  }
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  let fell: { key: string; why: string; at?: number }[] = [];
  try { fell = (JSON.parse(String(vm.runInContext('__nnSafetyNet()', context))) as { fell: typeof fell }).fell; } catch { /* none */ }
  for (const f of fell) if (f.at !== undefined && stubbed.has(f.at)) notChecked.set(f.key, standIn(f.why));
  const found = fell.filter((f) => !notChecked.has(f.key)).map(({ key, why }) => ({ key, why }));
  return { routes: routes.length, islands, ms: Math.round(performance.now() - t0), found,
    notChecked: [...notChecked].filter(([k]) => !found.some((f) => f.key === k)).map(([key, error]) => ({ key, error })), skipped };
}

// the worker (renderPass): runs once the module is complete
if (!isMainThread && workerData && typeof workerData === 'object' && WORKER in workerData) {
  process.on('unhandledRejection', () => {}); // an island's, not the build's
  pass((workerData as Record<string, PassOptions>)[WORKER]).then((r) => { parentPort!.postMessage(r); process.exit(0); },
    (e) => { throw e; });
}
