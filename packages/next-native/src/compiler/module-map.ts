// module-map.json (SPEC §4.2): Flight client-reference id -> module path + how native treats it.
// Source of truth: Next's `*_client-reference-manifest.js` files (plain JS assigning globalThis.__RSC_MANIFEST).
// Prod ids are numeric hashes of the module path; dev ids are named ("[project]/app/x.tsx [app-client] (ecmascript)").
import fs from 'node:fs';
import path from 'node:path';
import { moduleRoot, nextDir } from './next-config.ts';
import { NEXT_MINORS } from './next-version.ts';
import { parseSync } from 'rolldown/utils';

export interface ModuleRef {
  /** "[project]/app/components/counter.tsx" (registry key of the islands bundle) */
  path: string;
  /** Next client component the native renderer implements itself (no JS) */
  builtin: 'next/image' | 'next/link' | 'next/form' | 'next/script' | 'lucide-react' | 'next-native/tab-bar' | 'next-native/splash' | null;
  /** how the Flight tree builder treats a Next-internal component; null = user island */
  internal: 'layout-router' | 'template-outlet' | 'passthrough' | 'drop' | 'client-page' | 'client-segment' | null;
  /** next/image of an app with its own images.loaderFile: an island running the loader (the runtimes' path table would
   *  otherwise draw it natively) */
  island?: true;
}
export type ModuleMap = Record<string, ModuleRef>;

interface RscManifest {
  /** The route entry it belongs to: "/blog/[slug]/page", "/(marketing)/pricing/page" */
  route: string;
  clientModules: Record<string, { id: string | number }>;
  entryCSSFiles?: Record<string, { path: string; inlined?: boolean }[]>;
  /** only with manifestsOf(…, { js: true }): each entry's JS chunks ("static/chunks/a.js") */
  entryJSFiles?: Record<string, string[]>;
}

/** @next-native/core/tab-bar's web parts (`"use client"`), as a server component references them (parts.tsx in a checkout,
 *  the compiled parts.js in an installed package: bin/pack.mjs; `[@nextNative]/…` when
 *  the app links the package from outside, client-modules.ts). */
export const TAB_BAR_PARTS = /(?:\/next-native|\/@next-native\/core|^\[@nextNative\])\/src\/tab-bar\/parts\.(?:tsx|js)$/;
/** @next-native/core/splash's web parts: native lifts a server-rendered Splash.Root over the first frame (NNSplash). */
export const SPLASH_PARTS = /(?:\/next-native|\/@next-native\/core|^\[@nextNative\])\/src\/splash\/parts\.(?:tsx|js)$/;

// flight.md §7 / the reference parser's INTERNALS table. `p` is a path under next/dist/[esm/] without ".js".
const next = (p: string) => new RegExp(`next/dist/(esm/)?(${p})\\.js$`);
const internal = (kind: ModuleRef['internal']) => ({ builtin: null, internal: kind });
const builtin = (name: ModuleRef['builtin']) => ({ builtin: name, internal: null });
const INTERNALS: [RegExp, Pick<ModuleRef, 'builtin' | 'internal'>][] = [
  [next('client/components/layout-router'), internal('layout-router')],
  [next('client/components/render-from-template-context'), internal('template-outlet')],
  [next('client/components/(http-access-fallback/)?error-boundary|client/components/redirect-boundary|client/components/dev-root-http-access-fallback-boundary|client/components/errors/(graceful-degrade|root-error)-boundary|next-devtools/userspace/app/segment-explorer-node'), internal('passthrough')],
  [next('lib/framework/boundary-components|lib/metadata/generate/icon-mark|client/components/builtin/global-error'), internal('drop')],
  [next('client/components/client-page'), internal('client-page')],
  [next('client/components/client-segment'), internal('client-segment')],
  [next('client/image-component'), builtin('next/image')],
  [next('client/app-dir/link'), builtin('next/link')],
  [next('client/app-dir/form'), builtin('next/form')],
  [next('client/script'), builtin('next/script')],
  // lucide-react 1.x's Icon is "use client": native builds its static SVG from the props (NNLucideIcon.swift)
  [/node_modules\/lucide-react\/dist\/esm\/Icon\.mjs$/, builtin('lucide-react')],
  // @next-native/core/tab-bar's parts rendered by server components: native renders them (NNTabBar.swift, SPEC §10.0 item 5)
  [TAB_BAR_PARTS, builtin('next-native/tab-bar')],
  // @next-native/core/splash's Splash.Root rendered by the root layout: native draws it over the first frame (SPEC §4.12)
  [SPLASH_PARTS, builtin('next-native/splash')],
];

/** next/script's client module: native keeps its elements, and its afterInteractive / lazyOnload scripts run as an
 *  island of runtime/shims/next-script.js (FlightTreeBuilder nextScript), the registry's entry for this key. */
export const SCRIPT_COMPONENT = next('client/script');

/** next/image's client module, which native renders itself unless the app has its own loader (customImageLoader). */
export const IMAGE_COMPONENT = next('client/image-component');

/** next.config `images` names a loader of the app's (`loaderFile`, or a loader other than the optimizer): it runs in JS, so
 *  next/image renders as an island (runtime/shims/next-image.js) instead of natively. Read from Next's images-manifest. */
export function customImageLoader(projectDir: string, mode: 'release' | 'dev'): boolean {
  for (const dir of mode === 'dev' ? [['dev'], []] : [[]]) {
    try {
      const { images } = JSON.parse(fs.readFileSync(path.join(nextDir(projectDir), ...dir, 'images-manifest.json'), 'utf8'));
      return !!images && (!!images.loaderFile || (images.loader ?? 'default') !== 'default');
    } catch {}
  }
  return false;
}

/** Dev ids and some manifest keys carry a Turbopack layer suffix: " [app-client] (ecmascript)", " <module evaluation>". */
export const stripModuleSuffix = (id: string) => id.replace(/ <module evaluation>$/, '').replace(/ \[[^\]]+\] \([^)]+\)$/, '');

export const serverAppDir = (projectDir: string, mode: 'release' | 'dev') =>
  path.join(nextDir(projectDir), ...(mode === 'dev' ? ['dev'] : []), 'server', 'app');

/** A webpack build (`next build --webpack`) keys client modules by absolute path; Turbopack, and the registry, by
 *  "[project]/<path from the module root>". */
function projectKey(root: string, key: string): string {
  if (!path.isAbsolute(key)) return key;
  let file = key;
  try { file = fs.realpathSync(key); } catch {} // pnpm's links: the registry has real paths
  return '[project]/' + path.relative(root, file).split(path.sep).join('/');
}

const manifestFilesCache = new Map<string, { stamp: string; files: string[] }>();

/** The `*_client-reference-manifest.js` files of a build's server app directory, sorted (one per page / route). */
export function clientManifestFiles(projectDir: string, mode: 'release' | 'dev'): string[] {
  const app = serverAppDir(projectDir, mode);
  let stamp = '';
  if (mode === 'release') {
    try {
      const b = fs.statSync(path.join(nextDir(projectDir), 'BUILD_ID'));
      const d = fs.statSync(app);
      stamp = `${b.mtimeMs}:${b.size}:${d.mtimeMs}`;
      const hit = manifestFilesCache.get(app);
      if (hit && hit.stamp === stamp) return hit.files.slice();
    } catch {}
  }
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('_client-reference-manifest.js')) files.push(p);
    }
  };
  if (fs.existsSync(app)) walk(app);
  files.sort();
  if (stamp) manifestFilesCache.set(app, { stamp, files });
  return files.slice();
}

/**
 * Every route's client-reference manifest, in a deterministic (path-sorted) order, one file at a time (a generator: a
 * docs site's manifests are GBs, 2 GB in shadcn/ui's, where one route's ssrModuleMapping is 309 MB). Only the parts
 * next-native reads are parsed: each `globalThis.__RSC_MANIFEST["<route>"] = {…}` statement's `clientModules` and
 * `entryCSSFiles`, cut from the file's bytes; a file in another shape is evaluated as before. `root` (the module root,
 * default the project) turns a webpack build's absolute keys into registry keys.
 */
export function* readClientManifests(projectDir: string, mode: 'release' | 'dev', root = fs.realpathSync(projectDir)): Generator<RscManifest> {
  for (const f of clientManifestFiles(projectDir, mode)) {
    for (const m of manifestsOfFile(f)) {
      yield { ...m, clientModules: Object.fromEntries(Object.entries(m.clientModules).map(([k, v]) => [projectKey(root, k), v])) };
    }
  }
}

const ASSIGN = 'globalThis.__RSC_MANIFEST[';

/** manifestsOf of a file; a form next-native cannot read is an error naming the file (not an empty module map). */
export function manifestsOfFile(file: string, o: { js?: boolean } = {}): RscManifest[] {
  try {
    return manifestsOf(fs.readFileSync(file), o);
  } catch (e) {
    if (!(e instanceof ManifestFormError)) throw e;
    throw new Error(`next-native cannot read ${file}: a client-reference manifest in a form it does not know (${e.message}). `
      + `Supported: Next ${NEXT_MINORS} (Turbopack and webpack). Please report it with the file attached.`);
  }
}

/** The manifests of one `*_client-reference-manifest.js` file (`js`: with `entryJSFiles`). */
export function manifestsOf(buf: Buffer, o: { js?: boolean } = {}): RscManifest[] {
  if (buf.indexOf(COMPACT) >= 0) return compactManifests(buf, o);
  // NEXT-16.4-ONLY: Turbopack's JSON form (`] = {…}`), this loop and objectAt: then `return evaluated(buf)` (webpack's `]={…}`, on 16.5 too)
  const out: RscManifest[] = [];
  const starts: number[] = [];
  for (let at = buf.indexOf(ASSIGN); at >= 0; at = buf.indexOf(ASSIGN, at + ASSIGN.length)) starts.push(at);
  for (let i = 0; i < starts.length; i++) {
    const from = starts[i] + ASSIGN.length, to = starts[i + 1] ?? buf.length;
    const close = buf.indexOf('] = ', from);
    const route = close > from && close < to ? tryJson(buf.toString('utf8', from, close)) : undefined;
    const clientModules = objectAt(buf, 'clientModules', from, to);
    if (typeof route !== 'string' || !clientModules) return evaluated(buf);
    const entryCSSFiles = objectAt(buf, 'entryCSSFiles', from, to);
    const entryJSFiles = o.js ? objectAt(buf, 'entryJSFiles', from, to) : undefined;
    out.push({ route, clientModules: clientModules as RscManifest['clientModules'], ...(entryCSSFiles ? { entryCSSFiles: entryCSSFiles as RscManifest['entryCSSFiles'] } : {}),
      ...(entryJSFiles ? { entryJSFiles: entryJSFiles as RscManifest['entryJSFiles'] } : {}) });
  }
  return out;
}

const tryJson = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };

/** The JSON object of the first `"<key>":{` in buf[from, to). */
function objectAt(buf: Buffer, key: string, from: number, to: number): object | undefined {
  const span = objectSpan(buf, key, from, to);
  return span && tryJson(buf.toString('utf8', span[0], span[1])) as object | undefined;
}

/** A manifest file in another shape: parsed (never run: review-2 #13), each `globalThis.__RSC_MANIFEST[<string>] = <JSON>`
 *  (a value that is not JSON is read by the compact form's grammar, so `!0` too; anything else is a ManifestFormError). */
function evaluated(buf: Buffer): RscManifest[] {
  const code = buf.toString('utf8');
  const out: RscManifest[] = [];
  const visit = (n: unknown): void => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(visit);
    const e = n as { type?: string; left?: AstNode; right?: AstNode };
    const target = e.type === 'AssignmentExpression' ? e.left : undefined;
    if (target?.type === 'MemberExpression' && target.computed && target.property?.type === 'Literal' && typeof target.property.value === 'string'
      && target.object?.type === 'MemberExpression' && target.object.property?.name === '__RSC_MANIFEST' && target.object.object?.name === 'globalThis') {
      const text = code.slice(e.right!.start, e.right!.end);
      const m = (tryJson(text) ?? evaluate(text, new Map())) as Omit<RscManifest, 'route'> | undefined;
      if (m?.clientModules) out.push({ route: target.property.value, clientModules: m.clientModules, entryCSSFiles: m.entryCSSFiles, entryJSFiles: m.entryJSFiles });
    }
    for (const v of Object.values(n)) if (v && typeof v === 'object') visit(v);
  };
  visit(parseSync('manifest.js', code).program);
  return out;
}
interface AstNode { type?: string; start: number; end: number; computed?: boolean; name?: string; value?: unknown; object?: AstNode; property?: AstNode }

/**
 * Next 16.5's Turbopack writes each manifest as a compact IIFE (build and dev; no option restores the JSON form):
 *   (() => {
 *   const p0 = "/_next/static/chunks/", p1 = "server/chunks/ssr/";        // path prefixes
 *   const s = [p0+"a.js",p1+"b.js"];                                       // every chunk path once
 *   const r = (...a) => { … s.slice(a[i], a[i] + a[i + 1]) … };            // runs of s
 *   const l = [r(0,7),[],[{"path":s[26],"inlined":false}]];                // shared chunk lists
 *   const e = (id, chunks, async = false) => ({ id, name: "*", chunks, async }), n = (id, chunks, async) => ({ "*": e(id, chunks, async) });
 *   const m = {"moduleLoading":…,"clientModules":{"[project]/x.tsx":e(39756,l[0]),"[project]/y.tsx":e(742703,l[1],!0),…},…,"entryCSSFiles":{…:l[2]},"entryJSFiles":{…}};
 *   const q = `?dpl=${process.env.NEXT_DEPLOYMENT_ID}`, d = new Map();               // only with a runtime deployment id
 *   for (const v of Object.values(m.clientModules)) { … v.chunks = <each chunk + q>; }  // (Vercel: experimental.runtimeServerDeploymentId)
 *   (globalThis.__RSC_MANIFEST ??= {})["/about/page"] = m;
 *   })();
 * The writer: next.js crates/next-core/src/next_manifests/{client_reference_manifest,chunk_tables}.rs (16.5.0). `,!0)` is an
 * async client module (a top-level await, an async ESM external: @react-pdf/renderer's), `!1` / `true` / `false` and JSON
 * numbers are read too.
 * Still never run (review-2 #13): the declarations are evaluated by a small evaluator for this closed grammar (literals,
 * arrays, objects, `+`, `x[i]`, `!0` / `!1`, calls of the three helpers above, recognised by their exact source, as are the two
 * deployment-id lines, applied with this process's NEXT_DEPLOYMENT_ID as Next's server does), and from `m` only
 * the objects next-native reads are cut and evaluated (ssrModuleMapping and the rest are never looked at, as in the JSON
 * form). Any other statement or expression is an error naming the form, not an empty module map: anywhere in the IIFE, on
 * the rest of the `const m = {…};` line, the rest of the assignment line, and after the last assignment.
 */
const COMPACT = '(globalThis.__RSC_MANIFEST ??= {})[';
const HELPERS: Record<string, (env: Map<string, unknown>) => (...a: unknown[]) => unknown> = {
  'const r = (...a) => { const parts = []; for (let i = 0; i < a.length; i += 2) parts.push(s.slice(a[i], a[i] + a[i + 1])); return parts.length === 1 ? parts[0] : [].concat(...parts); };':
    (env) => (...a) => {
      const s = env.get('s');
      if (!Array.isArray(s)) throw new Error('r() before s');
      const parts: unknown[][] = [];
      for (let i = 0; i < a.length; i += 2) parts.push(s.slice(a[i] as number, (a[i] as number) + (a[i + 1] as number)));
      return parts.length === 1 ? parts[0] : ([] as unknown[]).concat(...parts);
    },
};
const ENTRY = 'const e = (id, chunks, async = false) => ({ id, name: "*", chunks, async }), n = (id, chunks, async) => ({ "*": e(id, chunks, async) });';
const entry = (id: unknown, chunks: unknown, async: unknown = false) => ({ id, name: '*', chunks, async });
const DPL_Q = 'const q = `?dpl=${process.env.NEXT_DEPLOYMENT_ID}`, d = new Map();';
const DPL_FOR = "for (const v of Object.values(m.clientModules)) { let c = d.get(v.chunks); if (!c) d.set(v.chunks, c = v.chunks.map((x) => typeof x === 'string' ? x + q : [x[0] + q, x[1], x[2]])); v.chunks = c; }";
/** Lines of the IIFE that are not declarations and change nothing next-native reads. */
const FRAME = new Set(['', '(() => {', '})();']);

export class ManifestFormError extends Error {}

function compactManifests(buf: Buffer, o: { js?: boolean }): RscManifest[] {
  const out: RscManifest[] = [];
  let scope = 0; // this IIFE's first byte
  for (let at = buf.indexOf(COMPACT); at >= 0; at = buf.indexOf(COMPACT, at + COMPACT.length)) {
    const close = buf.indexOf('] = ', at), semi = close < 0 ? -1 : buf.indexOf(';', close);
    const route = close < 0 ? undefined : tryJson(buf.toString('utf8', at + COMPACT.length, close));
    const target = semi < 0 ? '' : buf.toString('utf8', close + 4, semi).trim();
    if (typeof route !== 'string' || !/^[A-Za-z_$][\w$]*$/.test(target)) throw new ManifestFormError('an unknown manifest assignment');
    const env = new Map<string, unknown>();
    let m: { at: number; end: number } | undefined, dpl: 'q' | 'for' | undefined;
    for (let line = scope; line < at;) {
      const nl = buf.indexOf(0x0a, line), end = nl < 0 || nl > at ? at : nl;
      if (buf.indexOf('const ', line) === line) {
        const text = buf.toString('utf8', line, end).trim();
        if (text.startsWith(`const ${target} = `)) m = { at: line, end: mObjectEnd(buf, line + `const ${target} = `.length, end) };
        else if (text === DPL_Q && m && !dpl) dpl = 'q';
        else if (text === ENTRY) { env.set('e', entry); env.set('n', (id: unknown, chunks: unknown, async: unknown) => ({ '*': entry(id, chunks, async) })); }
        else if (HELPERS[text]) env.set(text.slice(6, text.indexOf(' =')), HELPERS[text](env));
        else declarations(text, env);
      } else {
        const text = buf.toString('utf8', line, Math.min(end, line + 400)).trim();
        if (text === DPL_FOR && target === 'm' && dpl === 'q') dpl = 'for';
        else frame(text);
      }
      line = end + 1;
    }
    if (!m) throw new ManifestFormError(`no "const ${target}" before the assignment`);
    const part = (key: string) => {
      const span = objectSpan(buf, key, m!.at, m!.end);
      return span && evaluate(buf.toString('utf8', span[0], span[1]), env) as Record<string, unknown>;
    };
    const clientModules = part('clientModules');
    if (!clientModules) throw new ManifestFormError('no clientModules');
    if (dpl === 'for') addDeploymentId(clientModules);
    const entryCSSFiles = part('entryCSSFiles'), entryJSFiles = o.js ? part('entryJSFiles') : undefined;
    out.push({ route, clientModules: clientModules as RscManifest['clientModules'], ...(entryCSSFiles ? { entryCSSFiles: entryCSSFiles as RscManifest['entryCSSFiles'] } : {}),
      ...(entryJSFiles ? { entryJSFiles: entryJSFiles as RscManifest['entryJSFiles'] } : {}) });
    scope = semi + 1;
  }
  // after the last assignment (the rest of its line, the IIFE's end): nothing but the frame, or `m` could still change
  for (let line = scope; line < buf.length;) {
    const nl = buf.indexOf(0x0a, line), end = nl < 0 ? buf.length : nl;
    frame(buf.toString('utf8', line, Math.min(end, line + 400)).trim());
    line = end + 1;
  }
  return out;
}

function frame(text: string) {
  if (!FRAME.has(text)) throw new ManifestFormError(`an unknown statement ${JSON.stringify(text.slice(0, 60))}`);
}

/** The end of `const m = {…}` on its line [from, lineEnd): one object, then `;` and nothing else on the line. */
function mObjectEnd(buf: Buffer, from: number, lineEnd: number): number {
  const end = buf[from] === 0x7b ? braceEnd(buf, from, lineEnd) : undefined;
  if (end === undefined || buf.toString('utf8', end, lineEnd).trim() !== ';')
    throw new ManifestFormError(`"const m" is not one object on its line: ${JSON.stringify(buf.toString('utf8', end ?? from, Math.min(lineEnd, (end ?? from) + 60)))}`);
  return end;
}

/** DPL_FOR, as Next's server runs it: every client module's chunk URLs (a merged chunk's URL, `[url, parts, sizes]`) + q. */
function addDeploymentId(clientModules: Record<string, unknown>) {
  const q = `?dpl=${process.env.NEXT_DEPLOYMENT_ID}`;
  for (const v of Object.values(clientModules) as { chunks?: unknown }[]) {
    if (!Array.isArray(v?.chunks)) throw new ManifestFormError('a client module without chunks');
    v.chunks = v.chunks.map((x: unknown) => typeof x === 'string' ? x + q
      : Array.isArray(x) && typeof x[0] === 'string' ? [x[0] + q, x[1], x[2]] : (() => { throw new ManifestFormError('a chunk that is not a URL'); })());
  }
}

/** `const a = <expr>, b = <expr>;` into env. */
function declarations(text: string, env: Map<string, unknown>) {
  const p = new ExprParser(text, env);
  p.word('const');
  do {
    const name = p.ident();
    p.expect('=');
    env.set(name, p.expr());
  } while (p.eat(','));
  p.eat(';');
  p.done();
}

/** One expression of the manifest grammar (an object cut from `m`). */
function evaluate(text: string, env: Map<string, unknown>): unknown {
  const p = new ExprParser(text, env);
  const v = p.expr();
  p.done();
  return v;
}

class ExprParser {
  i = 0;
  readonly s: string;
  readonly env: Map<string, unknown>;
  constructor(s: string, env: Map<string, unknown>) { this.s = s; this.env = env; }
  fail(what: string): never { throw new ManifestFormError(`${what} at ${this.i}: ${JSON.stringify(this.s.slice(this.i, this.i + 40))}`); }
  ws() { for (let c = this.s.charCodeAt(this.i); c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09; c = this.s.charCodeAt(++this.i)); }
  eat(c: string) { this.ws(); if (this.s.startsWith(c, this.i)) { this.i += c.length; return true; } return false; }
  expect(c: string) { if (!this.eat(c)) this.fail(`expected ${c}`); }
  done() { this.ws(); if (this.i !== this.s.length) this.fail('unexpected'); }
  word(w: string) { if (this.ident() !== w) this.fail(`expected ${w}`); }
  ident(): string {
    this.ws();
    const m = /^[A-Za-z_$][\w$]*/.exec(this.s.slice(this.i, this.i + 64));
    if (!m) this.fail('expected a name');
    this.i += m[0].length;
    return m[0];
  }
  expr(): unknown {
    let v = this.term();
    while (this.eat('+')) {
      const w = this.term();
      if (typeof v !== 'string' || typeof w !== 'string') this.fail('+ of non-strings');
      v = v + w;
    }
    return v;
  }
  term(): unknown {
    this.ws();
    const c = this.s[this.i];
    if (c === '"') {
      let j = this.i + 1;
      while (j < this.s.length && this.s[j] !== '"') j += this.s[j] === '\\' ? 2 : 1;
      const v = JSON.parse(this.s.slice(this.i, j + 1));
      this.i = j + 1;
      return v;
    }
    if (c === '[') {
      this.i++;
      const a: unknown[] = [];
      if (!this.eat(']')) { do a.push(this.expr()); while (this.eat(',')); this.expect(']'); }
      return a;
    }
    if (c === '{') {
      this.i++;
      const o: Record<string, unknown> = {};
      if (!this.eat('}')) {
        do {
          this.ws();
          const k = this.s[this.i] === '"' ? this.term() : this.number();
          this.expect(':');
          o[String(k)] = this.expr();
        } while (this.eat(','));
        this.expect('}');
      }
      return o;
    }
    if (c === '-' || (c >= '0' && c <= '9')) return this.number();
    if (c === '!') { // minified booleans: the async flag `,!0)`
      this.i++;
      const n = this.number();
      if (n !== 0 && n !== 1) this.fail('! of a number other than 0 or 1');
      return !n;
    }
    const name = this.ident();
    if (name === 'true' || name === 'false') return name === 'true';
    if (name === 'null') return null;
    if (!this.env.has(name)) this.fail(`unknown name ${name}`);
    let v = this.env.get(name);
    for (;;) {
      if (this.eat('[')) {
        const k = this.expr();
        this.expect(']');
        if (!Array.isArray(v) || typeof k !== 'number' || !(k in v)) this.fail(`${name}[${String(k)}]`);
        v = v[k];
      } else if (this.eat('(')) {
        if (typeof v !== 'function') this.fail(`${name} is not a helper`);
        const args: unknown[] = [];
        if (!this.eat(')')) { do args.push(this.expr()); while (this.eat(',')); this.expect(')'); }
        v = (v as (...a: unknown[]) => unknown)(...args);
      } else return v;
    }
  }
  number(): number {
    this.ws();
    const m = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(this.s.slice(this.i, this.i + 32));
    if (!m) this.fail('expected a value');
    this.i += m[0].length;
    return Number(m[0]);
  }
}

/** [start, end) of the object of the first `"<key>":{` in buf[from, to), matched brace for brace outside strings. */
function objectSpan(buf: Buffer, key: string, from: number, to: number): [number, number] | undefined {
  const at = buf.indexOf(`"${key}":{`, from);
  if (at < 0 || at >= to) return undefined;
  const start = at + key.length + 3;
  const end = braceEnd(buf, start, to);
  return end === undefined ? undefined : [start, end];
}

/** The end (after its `}`) of the object at buf[start] (a `{`), brace for brace outside strings, before `to`. */
function braceEnd(buf: Buffer, start: number, to: number): number | undefined {
  let depth = 0;
  for (let j = start, str = false; j < to; j++) {
    const c = buf[j];
    if (str) { if (c === 0x5c) j++; else if (c === 0x22) str = false; }
    else if (c === 0x22) str = true;
    else if (c === 0x7b) depth++;
    else if (c === 0x7d && --depth === 0) return j + 1;
  }
  return undefined;
}

function classify(modulePath: string, customLoader = false): ModuleRef {
  if (customLoader && IMAGE_COMPONENT.test(modulePath)) return { path: modulePath, builtin: null, internal: null, island: true };
  const hit = INTERNALS.find(([re]) => re.test(modulePath));
  return { path: modulePath, ...(hit ? hit[1] : { builtin: null, internal: null }) };
}

export async function buildModuleMap(projectDir: string, mode: 'release' | 'dev'): Promise<ModuleMap> {
  const map: ModuleMap = {};
  const customLoader = customImageLoader(projectDir, mode);
  for (const m of readClientManifests(projectDir, mode, await moduleRoot(projectDir, mode))) {
    for (const [key, { id }] of Object.entries(m.clientModules)) {
      // release: the key is the module path; dev: the named id is (its layer suffix stripped)
      map[String(id)] ??= classify(mode === 'dev' && typeof id === 'string' ? stripModuleSuffix(id) : stripModuleSuffix(key), customLoader);
    }
  }
  return map;
}
