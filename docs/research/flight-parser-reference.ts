// next-native :: Flight (RSC) payload reference parser
// -----------------------------------------------------------------------------
// Reference implementation meant to be ported 1:1 to Swift (and later Kotlin).
// Target: Next.js 16.3 and 16.4 App Router payloads (React 19.2/19.3 Flight
// protocol, react-server-dom-turbopack). No dependencies. Runs with:
//
//   node --experimental-strip-types parse.ts <payload.rsc> [options]
//   bun parse.ts <payload.rsc> [options]
//
// Options:
//   --manifest <file>   page_client-reference-manifest.js (repeatable). Maps the
//                       numeric module ids of a PRODUCTION payload to module paths.
//                       Dev payloads carry the module path as the id itself.
//   --rows              print the tokenized rows (id/tag/size) and exit
//   --compact           single-line JSON output
//   --stream <n>        feed the payload in n-byte chunks (tests the incremental
//                       tokenizer; output must be identical)
//
// Layers (each maps to one Swift type):
//   1. FlightTokenizer   bytes -> rows       (incremental; handles T rows by BYTE length)
//   2. FlightResponse    rows  -> chunk table (lazy; JSON parsed on first access)
//   3. revive()          JSON  -> model values with unresolved Ref objects
//   4. NextTreeBuilder   model -> normalized render tree (Next internals applied)
// -----------------------------------------------------------------------------

// ---------------------------------------------------------------- 1. tokenizer

export type Row =
  | { id: number; tag: string; text: string } // text rows: '' (model), I, H, E, T, D, N, J, W, C, X, x, R, r, ...
  | { id: number; tag: string; bytes: Uint8Array }; // binary typed-array rows: A O o b U S s L l G g M m V

// Tags whose row is "<hexLen>,<bytes>" (no trailing newline). Mirrors React's
// processBinaryChunk rowState===1 check. 'T' is text (UTF-8) but length-prefixed.
const LENGTH_PREFIXED = new Set([..."TAOobUSsLlGgMmV"].map((c) => c.charCodeAt(0)));

function hexVal(c: number): number {
  return c > 96 ? c - 87 : c > 64 ? c - 55 : c - 48;
}

export class FlightTokenizer {
  // state machine identical to React: 0=id, 1=tag, 2=length, 3=until-newline, 4=fixed-length body
  private state = 0;
  private id = 0;
  private tag = 0;
  private len = 0;
  private buf: Uint8Array[] = [];
  private decoder = new TextDecoder();
  private onRow: (row: Row) => void;
  private atStart = true;
  /**
   * Next 16.4 (Cache Components): responses that the router may cache start with one marker byte before the first
   * row, `~` (0x7e) for a partial response (dynamic holes left) or `#` (0x23) for a complete one (runtime prefetches,
   * prerendered navigation payloads). Undefined when the stream has none.
   */
  isPartial: boolean | undefined;
  constructor(onRow: (row: Row) => void) {
    this.onRow = onRow;
  }

  push(chunk: Uint8Array): void {
    let i = 0;
    if (this.atStart && chunk.length > 0) {
      this.atStart = false;
      if (chunk[0] === 0x23 || chunk[0] === 0x7e) {
        this.isPartial = chunk[0] === 0x7e;
        i = 1;
      }
    }
    while (i < chunk.length) {
      let end = -1;
      switch (this.state) {
        case 0: {
          const c = chunk[i++];
          if (c === 0x3a /* : */) this.state = 1;
          else this.id = this.id * 16 + hexVal(c);
          continue;
        }
        case 1: {
          const c = chunk[i];
          if (LENGTH_PREFIXED.has(c)) {
            this.tag = c;
            this.state = 2;
            i++;
          } else if ((c > 64 && c < 91) || c === 35 /* # */ || c === 114 /* r */ || c === 120 /* x */) {
            this.tag = c;
            this.state = 3;
            i++;
          } else {
            this.tag = 0; // model row: JSON starts here ({ [ " digit n t f -)
            this.state = 3;
          }
          continue;
        }
        case 2: {
          const c = chunk[i++];
          if (c === 0x2c /* , */) this.state = 4;
          else this.len = this.len * 16 + hexVal(c);
          continue;
        }
        case 3:
          end = chunk.indexOf(10, i);
          break;
        case 4:
          end = i + this.len;
          if (end > chunk.length) end = -1;
          break;
      }
      if (end > -1) {
        this.emit(chunk.subarray(i, end));
        i = end;
        if (this.state === 3) i++; // skip '\n'. Length-prefixed rows have NO newline.
        this.state = 0;
        this.id = 0;
        this.tag = 0;
        this.len = 0;
        this.buf = [];
      } else {
        const rest = chunk.subarray(i);
        this.buf.push(rest.slice());
        if (this.state === 4) this.len -= rest.length;
        break;
      }
    }
  }

  // A payload file may end without a trailing newline (it never does in practice).
  end(): void {
    if (this.state === 3 && this.buf.length) {
      this.emit(new Uint8Array(0));
      this.state = 0;
    }
  }

  private emit(last: Uint8Array): void {
    const tag = this.tag === 0 ? "" : String.fromCharCode(this.tag);
    let bytes = last;
    if (this.buf.length) {
      const total = this.buf.reduce((n, b) => n + b.length, last.length);
      bytes = new Uint8Array(total);
      let o = 0;
      for (const b of this.buf) {
        bytes.set(b, o);
        o += b.length;
      }
      bytes.set(last, o);
    }
    const isBinary = this.tag !== 0 && this.tag !== 84 /* T */ && LENGTH_PREFIXED.has(this.tag);
    if (isBinary) this.onRow({ id: this.id, tag, bytes: bytes.slice() });
    else this.onRow({ id: this.id, tag, text: this.decoder.decode(bytes) });
  }
}

// ------------------------------------------------------------ 2. chunk table

export type ClientRefMeta = { id: string | number; chunks: string[]; name: string; async: boolean };

type Chunk =
  | { kind: "model"; text: string; value?: unknown; parsed: boolean }
  | { kind: "text"; value: string }
  | { kind: "binary"; tag: string; bytes: Uint8Array }
  | { kind: "module"; ref: ClientRefMeta }
  | { kind: "error"; value: { digest?: string; message?: string; name?: string; stack?: unknown } }
  | { kind: "stream"; type: string; items: string[]; closed: boolean }
  | { kind: "halted" };

export type Hint = { code: string; value: unknown };

export class FlightResponse {
  chunks = new Map<number, Chunk>();
  hints: Hint[] = [];
  /** The stream's leading marker byte (FlightTokenizer.isPartial), set by whoever feeds the tokenizer. */
  isPartial: boolean | undefined;
  stats = { rows: 0, debugRows: 0, ioRows: 0, consoleRows: 0, timeOriginRows: 0, unknownRows: 0, bytes: 0 };

  addRow(row: Row): void {
    this.stats.rows++;
    const { id, tag } = row;
    const text = "text" in row ? row.text : "";
    const existing = this.chunks.get(id);
    switch (tag) {
      case "I": {
        // I[id, chunks, exportName] or I[id, chunks, exportName, 1] (1 = async module). React 19.3 outlines
        // strings of 16+ chars (dev ids, chunk urls, long export names) into earlier rows: "$<hex>".
        const m = JSON.parse(text) as [string | number, string[], string, number?];
        const str = (v: string) => this.importString(v);
        this.chunks.set(id, {
          kind: "module",
          ref: { id: typeof m[0] === "string" ? str(m[0]) : m[0], chunks: m[1].map(str), name: str(m[2]), async: m.length === 4 },
        });
        return;
      }
      case "H": {
        // :HL[...] -> code 'L' (preload), 'D' dns-prefetch, 'C' preconnect, 'm' modulepreload,
        // 'X' preinit script, 'S' preinit style, 'M' preinit module script
        this.hints.push({ code: text[0], value: JSON.parse(text.slice(1)) });
        return;
      }
      case "E":
        this.chunks.set(id, { kind: "error", value: JSON.parse(text) });
        return;
      case "T":
        if (existing?.kind === "stream") {
          existing.items.push(JSON.stringify(text)); // a text value enqueued on a stream (React's resolveText)
          return;
        }
        this.chunks.set(id, { kind: "text", value: text });
        return;
      case "D": // dev: debug info (component/owner/stack) for chunk <id>; refs point into the debug channel
        this.stats.debugRows++;
        return;
      case "J": // dev: async I/O info
        this.stats.ioRows++;
        return;
      case "W": // dev: console replay
        this.stats.consoleRows++;
        return;
      case "N": // dev: time origin
        this.stats.timeOriginRows++;
        return;
      case "R":
      case "r":
      case "X":
      case "x": // ReadableStream (R text, r bytes) / AsyncIterable (X) / AsyncIterator (x)
        this.chunks.set(id, { kind: "stream", type: tag, items: [], closed: false });
        return;
      case "C": {
        if (existing?.kind === "stream") {
          existing.closed = true;
          // an iterator's return value: kept only when nothing was enqueued (Next's for-await never sees it)
          if (text !== "" && existing.items.length === 0) existing.items.push(text);
        }
        return;
      }
      case "":
        if (existing?.kind === "stream") {
          existing.items.push(text); // each model row with a stream id = one enqueued value
          return;
        }
        if (text === "") {
          this.chunks.set(id, { kind: "halted" });
          return;
        }
        this.chunks.set(id, { kind: "model", text, parsed: false });
        return;
      default:
        if ("bytes" in row) {
          if (existing?.kind === "stream") return; // a chunk of a byte stream (`R` embedded payloads): never rendered
          this.chunks.set(id, { kind: "binary", tag, bytes: row.bytes });
          return;
        }
        // Unknown uppercase tag: React's default branch treats it as a model row.
        this.stats.unknownRows++;
        this.chunks.set(id, { kind: "model", text, parsed: false });
    }
  }

  /** A string of an I row: "$$…" is an escaped literal, "$<hex>" a string row the server sent before the I row. */
  private importString(v: string): string {
    if (v[0] !== "$") return v;
    if (v[1] === "$") return v.slice(1);
    const value = this.chunkValue(parseInt(v.slice(1), 16));
    if (typeof value !== "string") throw new Error(`I row string ${v} is not a string row`);
    return value;
  }

  /** Resolve a chunk to a revived value. Throws Pending if the row hasn't arrived. */
  chunkValue(id: number): unknown {
    const c = this.chunks.get(id);
    if (!c) throw new Pending(id);
    switch (c.kind) {
      case "model":
        if (!c.parsed) {
          c.parsed = true;
          c.value = revive(JSON.parse(c.text));
        }
        return c.value;
      case "text":
        return c.value;
      case "module":
        return { $$typeof: "client", ...c.ref } satisfies ClientRefValue;
      case "error":
        throw new FlightError(id, c.value);
      case "stream":
        return { $$typeof: "stream", type: c.type, items: c.items.map((t) => revive(JSON.parse(t))), closed: c.closed };
      case "binary":
        return { $$typeof: "binary", tag: c.tag, byteLength: c.bytes.length };
      case "halted":
        throw new Pending(id); // halted = never resolves (prerender abort); render like pending
    }
  }

  /** Follow a Ref (with optional property path) to its value. */
  deref(r: Ref): unknown {
    let v = this.chunkValue(r.id);
    for (const key of r.path) {
      v = this.unwrap(v);
      if (v && typeof v === "object") {
        // element arrays were revived into objects; "props" path segments still work
        v = (v as Record<string, unknown>)[key];
      } else return undefined;
    }
    return v;
  }

  /** Deref repeatedly until the value is not a Ref. */
  unwrap(v: unknown): unknown {
    let guard = 0;
    while (isRef(v)) {
      if (++guard > 1000) throw new Error("reference cycle");
      v = this.deref(v);
    }
    return v;
  }
}

export class Pending extends Error {
  chunkId: number;
  constructor(chunkId: number) {
    super(`pending chunk ${chunkId.toString(16)}`);
    this.chunkId = chunkId;
  }
}
export class FlightError extends Error {
  chunkId: number;
  info: { digest?: string; message?: string };
  constructor(chunkId: number, info: { digest?: string; message?: string }) {
    super(info.message ?? `server error (digest ${info.digest})`);
    this.chunkId = chunkId;
    this.info = info;
  }
}

// ------------------------------------------------------------------ 3. revive

// Values produced by revive(). Refs are resolved lazily by the consumer, which
// is what makes dev payloads work: their debug slots reference rows that only
// exist on the separate debug channel and must never be touched.
export type Ref = { $$typeof: "ref"; kind: "lazy" | "promise" | "model" | "map" | "set" | "server" | "iterator" | "blob" | "formdata" | "error" | "debug"; id: number; path: string[] };
export type ElementValue = { $$typeof: "element"; type: unknown; key: string | null; props: Record<string, unknown> };
export type SymbolValue = { $$typeof: "symbol"; name: string };
export type ClientRefValue = { $$typeof: "client" } & ClientRefMeta;
export type Tagged = { $$typeof: "tagged"; type: "Date" | "BigInt" | "Number" | "Function" | "TemporaryRef" | "Omitted"; value: string };

const isRef = (v: unknown): v is Ref => !!v && typeof v === "object" && (v as Ref).$$typeof === "ref";

function ref(kind: Ref["kind"], s: string): Ref {
  const [hex, ...path] = s.split(":");
  return { $$typeof: "ref", kind, id: parseInt(hex, 16), path };
}

/** Port of React's parseModelString (19.2/19.3, prod + dev cases). */
function reviveString(v: string): unknown {
  if (v[0] !== "$") return v;
  if (v === "$") return "$"; // element marker; handled by the array branch
  switch (v[1]) {
    case "$": return v.slice(1); // escaped literal "$..."
    case "L": return ref("lazy", v.slice(2)); // lazy node (element/fragment/text) - may arrive later
    case "@": return ref("promise", v.slice(2)); // promise (e.g. use(), metadata outlet, isPartial)
    case "w": return ref("promise", v.slice(2)); // 19.3 experimental channel: weak promise (stable React reads undefined)
    case "S": return { $$typeof: "symbol", name: v.slice(2) } satisfies SymbolValue; // react.fragment, react.suspense, ...
    case "h": return ref("server", v.slice(2)); // server reference (Server Action) -> row {id,bound}
    case "H": return ref("server", v.slice(2)); // 19.3 experimental channel: server object reference -> row {id}
    case "T": return { $$typeof: "tagged", type: "TemporaryRef", value: v.slice(2) } satisfies Tagged; // only in replies
    case "Q": return ref("map", v.slice(2)); // Map -> row is [[k,v],...]
    case "W": return ref("set", v.slice(2)); // Set -> row is [v,...]
    case "B": return ref("blob", v.slice(2)); // Blob -> row is [type, binaryRowRef]
    case "K": return ref("formdata", v.slice(2)); // FormData -> row is [[k,v],...]
    case "i": return ref("iterator", v.slice(2)); // Iterator -> row is array
    case "Z": return v.length > 2 ? ref("error", v.slice(2)) : { $$typeof: "tagged", type: "Omitted", value: "error" } satisfies Tagged; // Error (dev outlines it)
    case "I": return { $$typeof: "tagged", type: "Number", value: "Infinity" } satisfies Tagged;
    case "-": return { $$typeof: "tagged", type: "Number", value: v === "$-0" ? "-0" : "-Infinity" } satisfies Tagged;
    case "N": return { $$typeof: "tagged", type: "Number", value: "NaN" } satisfies Tagged;
    case "u": return undefined; // "$undefined"
    case "D": return { $$typeof: "tagged", type: "Date", value: v.slice(2) } satisfies Tagged;
    case "n": return { $$typeof: "tagged", type: "BigInt", value: v.slice(2) } satisfies Tagged;
    // ---- dev-only encodings ----
    case "P": return ref("debug", v.slice(2)); // dev: object with a class constructor (debug info)
    case "E": return { $$typeof: "tagged", type: "Function", value: v.slice(2) } satisfies Tagged; // dev: function source (React evals it; we never do)
    case "Y": return { $$typeof: "tagged", type: "Omitted", value: v.slice(2) } satisfies Tagged; // dev: omitted/deferred debug object
    default: return ref("model", v.slice(1)); // "$<hex>[:path...]" outlined/deduped model
  }
}

/** Port of React's reviveModel: strings decoded, element tuples -> ElementValue, undefined props dropped. */
export function revive(v: unknown): unknown {
  if (typeof v === "string") return reviveString(v);
  if (typeof v !== "object" || v === null) return v;
  if (Array.isArray(v)) {
    if (v[0] === "$" && v.length >= 4) {
      // ["$", type, key, props, (dev) owner, (dev) debugStack, (dev) validated]
      // Positions 4..6 are dev-only debug slots -> NOT revived (they reference debug-channel rows).
      return { $$typeof: "element", type: revive(v[1]), key: v[2], props: (revive(v[3]) ?? {}) as Record<string, unknown> } satisfies ElementValue;
    }
    return v.map(revive);
  }
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(v)) {
    if (k === "__proto__") continue;
    const r = revive((v as Record<string, unknown>)[k]);
    if (r !== undefined) out[k] = r;
  }
  return out;
}

// ------------------------------------------------------- 4. Next tree builder

export type NNode =
  | { t: "el"; tag: string; key?: string; props: Record<string, unknown>; children: NNode[] }
  | { t: "text"; v: string }
  | { t: "client"; id: string | number; modulePath: string | null; export: string; builtin?: string; key?: string; props: Record<string, unknown>; children: NNode[] }
  | { t: "suspense"; fallback: NNode[]; children: NNode[] }
  | { t: "pending"; chunk: string }
  | { t: "error"; chunk: string; digest?: string; message?: string }
  | { t: "redirect"; url: string; mode: string; status: number };

export type ModuleMap = Map<string, string>; // String(prod numeric id) -> "[project]/app/counter.tsx"

/** Load one or more page_client-reference-manifest.js files (they are plain JS assigning globalThis.__RSC_MANIFEST). */
export function loadManifests(files: string[], readFile: (p: string) => string): ModuleMap {
  const map: ModuleMap = new Map();
  for (const f of files) {
    const g: { __RSC_MANIFEST?: Record<string, { clientModules: Record<string, { id: string | number }> }> } = {};
    // The file is `globalThis.__RSC_MANIFEST = ...; globalThis.__RSC_MANIFEST["/page"] = {...}` -> evaluate with a fake globalThis.
    new Function("globalThis", readFile(f))(g);
    for (const entry of Object.values(g.__RSC_MANIFEST ?? {}))
      for (const [path, mod] of Object.entries(entry.clientModules)) map.set(String(mod.id), path);
  }
  return map;
}

// How each Next-internal client component is handled by the native renderer.
type InternalKind = "layout-router" | "loading-boundary" | "template-outlet" | "passthrough" | "drop" | "client-page" | "client-segment" | "native";
const INTERNALS: Array<[RegExp, string | null, InternalKind, string?]> = [
  [/next\/dist\/(esm\/)?client\/components\/layout-router\.js/, "default", "layout-router"],
  [/next\/dist\/(esm\/)?client\/components\/layout-router\.js/, "LoadingBoundaryProvider", "loading-boundary"],
  [/next\/dist\/(esm\/)?client\/components\/render-from-template-context\.js/, "default", "template-outlet"],
  [/next\/dist\/(esm\/)?client\/components\/http-access-fallback\/error-boundary\.js/, null, "passthrough"],
  [/next\/dist\/(esm\/)?client\/components\/error-boundary\.js/, null, "passthrough"],
  [/next\/dist\/(esm\/)?client\/components\/redirect-boundary\.js/, null, "passthrough"],
  [/next\/dist\/(esm\/)?client\/components\/dev-root-http-access-fallback-boundary\.js/, null, "passthrough"],
  [/next\/dist\/(esm\/)?client\/components\/errors\/(graceful-degrade|root-error)-boundary\.js/, null, "passthrough"],
  [/next\/dist\/(esm\/)?next-devtools\/userspace\/app\/segment-explorer-node\.js/, null, "passthrough"], // dev SegmentViewNode
  [/next\/dist\/(esm\/)?lib\/framework\/boundary-components\.js/, null, "drop"], // Outlet/Viewport/Metadata/RootLayoutBoundary
  [/next\/dist\/(esm\/)?lib\/metadata\/generate\/icon-mark\.js/, null, "drop"],
  [/next\/dist\/(esm\/)?client\/components\/builtin\/global-error\.js/, null, "drop"],
  [/next\/dist\/(esm\/)?client\/components\/client-page\.js/, null, "client-page"],
  [/next\/dist\/(esm\/)?client\/components\/client-segment\.js/, null, "client-segment"],
  [/next\/dist\/(esm\/)?client\/image-component\.js/, null, "native", "next/image"],
  [/next\/dist\/(esm\/)?client\/app-dir\/link\.js/, null, "native", "next/link"],
  [/next\/dist\/(esm\/)?client\/app-dir\/form\.js/, null, "native", "next/form"],
  [/next\/dist\/(esm\/)?client\/script\.js/, null, "native", "next/script"],
];

// Route segments on the wire.
// Next 16.3: f[0] = [...segmentPath, routerState, seedData, head, isHeadPartial], where seedData is
//   [rsc, slots {key: seedData}, loading, isPartial, varyParams].
// Next 16.4: t = {t: node, h: {r: head, …}} (shared/lib/rsc-transport.d.ts), where a node is
//   {s: segment, h?: hints, d?: {r: rsc, p: isPartial, v: varyParams}, c?: Map<key, node>}.
//   `d` absent = the response makes no claim about the segment; `d.r` null = skipped (the client has it).
type Seed = [unknown, Record<string, unknown> | null, unknown, unknown, unknown];
type TransportNode = { s: unknown; h?: number; d?: unknown; c?: unknown };
/** One segment in either format: its output (null = none in this payload) and its child segments by slot key. */
type Segment = { rsc: unknown; children: [string, unknown][]; loading: unknown };
type Ctx = {
  segment: Segment | null; // the segment being rendered; its LayoutRouters render its children
  tree: unknown; // 16.3 router state of `segment` (names the child segments' markers)
  loading: unknown; // [loadingRsc, styles, scripts] of a LoadingBoundaryProvider: loading.tsx of `segment`
  templateChildren: NNode[] | null;
  inHead: boolean;
  depth: number; // of `segment`: the root layout's is 0, its child segment's 1, …
};
const NO_CTX: Ctx = { segment: null, tree: null, loading: null, templateChildren: null, inHead: false, depth: 0 };

export type BuildResult = {
  kind: "initial" | "navigation" | "segment-prefetch" | "tree-prefetch" | "unknown";
  buildId?: string;
  canonicalUrl?: string;
  segmentPath: unknown[];
  routerState?: unknown;
  tree: NNode[];
  metadata: { title?: string; description?: string; viewport?: string; icons: string[]; other: Record<string, string> };
  resources: { css: string[]; fonts: string[]; scripts: string[]; otherHints: Hint[] };
  clientModules: Array<{ id: string | number; modulePath: string | null; export: string; chunks: string[] }>;
  stats: FlightResponse["stats"];
  // Next 16.4 with Cache Components (transport payloads):
  /** The leading marker byte: `~` partial (dynamic holes), `#` complete; undefined without one. */
  isPartial?: boolean;
  /** Seconds the router may reuse the response: the root's `s`, or the topmost data segment's `s`. */
  staleTime?: number;
  /** `u` (fulfilled): a runtime prefetch would return more than this static response. */
  needsRuntimeRequest?: boolean;
  /** `f`: an upgradeable ISR fallback shell (the URL's params were not prerendered yet). */
  isFallback: boolean;
  /** The transport tree's segments and prefetch hints (`PrefetchHint` bits): what a `/_tree` prefetch answers. */
  routeTree?: RouteTree;
};

export type RouteTree = { segment: string; paramType?: string; paramValue?: string | null; hints: number; slots: [string, RouteTree][] };

export class NextTreeBuilder {
  private meta: BuildResult["metadata"] = { icons: [], other: {} };
  private css = new Set<string>();
  private scripts = new Set<string>();
  private usedClient = new Map<string, BuildResult["clientModules"][number]>();
  private res: FlightResponse;
  private modules: ModuleMap;
  constructor(res: FlightResponse, modules: ModuleMap) {
    this.res = res;
    this.modules = modules;
  }

  modulePathOf(c: ClientRefValue): string | null {
    if (typeof c.id === "string") return c.id.replace(/ \[app-client\].*$/, ""); // dev: id IS the module path
    return this.modules.get(String(c.id)) ?? null;
  }

  build(): BuildResult {
    const root = this.res.unwrap(this.res.chunkValue(0)) as Record<string, unknown>;
    const result: BuildResult = {
      kind: "unknown", segmentPath: [], tree: [], metadata: this.meta,
      resources: { css: [], fonts: [], scripts: [], otherHints: [] }, clientModules: [], stats: this.res.stats,
      isPartial: this.res.isPartial, isFallback: false,
    };
    for (const h of this.res.hints) {
      const [url, as] = h.value as [string, string];
      if (h.code === "L" && as === "style") this.css.add(url);
      else if (h.code === "L" && as === "font") result.resources.fonts.push(url);
      else result.resources.otherHints.push(h);
    }
    if (Array.isArray(root.f)) {
      // InitialRSCPayload (has P,c,G,m: static/prerendered or first load) or NavigationFlightResponse (dynamic RSC request)
      result.kind = "c" in root ? "initial" : "navigation";
      result.buildId = root.b as string;
      if (Array.isArray(root.c)) result.canonicalUrl = "/" + (root.c as string[]).slice(1).join("/");
      const fdp = root.f[0] as unknown[]; // only first FlightDataPath is used for a single-route render
      const [routerState, seed, head] = fdp.slice(-4);
      result.segmentPath = fdp.slice(0, -4); // [] for a root render, e.g. ["children","live"] for a partial nav
      result.routerState = routerState;
      this.collectHead(head, { ...NO_CTX, inHead: true });
      // [key, segment, key, …, key, segment, routerState, seed, head, isHeadPartial] (no root segment): a navigation
      // response starts at the segment the path leads to, wrapped in its boundary (as renderTopSegment does for 16.4)
      const depth = Math.max(0, Math.floor((fdp.length - 4) / 2));
      const nodes = this.renderSegment(seed, routerState, "", depth);
      result.tree = depth === 0 ? nodes : [this.segmentMarker(String(fdp[fdp.length - 6]), fdp[fdp.length - 5], depth, nodes)];
    } else if (root.t && typeof root.t === "object") {
      // Next 16.4 transport data: initial payload (has c), navigation (has q), or a per-segment / route-tree prefetch
      this.transport = true;
      result.buildId = root.b as string;
      if (Array.isArray(root.c)) result.canonicalUrl = "/" + (root.c as string[]).slice(1).join("/");
      const t = this.res.unwrap(root.t) as { t: unknown; h?: unknown };
      result.routerState = t.t;
      const head = t.h == null ? null : (this.res.unwrap(t.h) as { r?: unknown });
      if (head) this.collectHead(head.r, { ...NO_CTX, inHead: true });
      result.tree = this.renderTopSegment(t.t, result.segmentPath, 0);
      result.kind = "c" in root ? "initial" : "q" in root ? "navigation" : head || result.tree.length ? "segment-prefetch" : "tree-prefetch";
      result.routeTree = this.routeTreeOf(t.t) ?? undefined;
      result.staleTime = this.firstNumber(root.s) ?? this.segmentStaleTime(t.t);
      const u = this.settled(root.u);
      if (typeof u === "boolean") result.needsRuntimeRequest = u;
      result.isFallback = root.f === true;
    } else if (Array.isArray(root.data)) {
      // Next 16.3 per-segment prefetch file (<route>.segments/<segment>.segment.rsc)
      result.kind = "segment-prefetch";
      result.buildId = root.buildId as string;
      result.tree = (root.data as Array<Record<string, unknown>>).flatMap((d) => this.toNodes(d.rsc, NO_CTX));
    } else if (root.tree) {
      result.kind = "tree-prefetch"; // Next 16.3 _tree.segment.rsc: route shape only
      result.buildId = root.buildId as string;
      result.routerState = root.tree;
    }
    // next-native: an error no error.tsx caught (a throwing root layout too): Next's root boundary renders the app's
    // global-error.js in place of everything (a route's payload never names it: the module map's
    // `app/global-error.*`; FlightTreeBuilder / NNModuleMap.globalError)
    const fromRoot = this.transport || (Array.isArray(root.f) && result.segmentPath.length === 0);
    const globalError = [...this.modules].filter(([, p]) => !p.includes("/node_modules/") && /\/app\/global-error\.(js|jsx|ts|tsx|mjs)$/.test(p))
      .map(([id]) => id).sort()[0];
    const caught = fromRoot && globalError !== undefined && (result.kind === "initial" || result.kind === "navigation") ? findCaughtError(result.tree) : null;
    if (caught && globalError !== undefined) {
      const ref: ClientRefValue = { $$typeof: "client", id: /^\d+$/.test(globalError) ? Number(globalError) : globalError, chunks: [], name: "default", async: false };
      result.tree = [this.clientNode(ref, { error: { $type: "Error", digest: caught.digest } }, [caught], NO_CTX)];
    }
    result.resources.css = [...this.css];
    result.resources.scripts = [...this.scripts];
    result.clientModules = [...this.usedClient.values()];
    return result;
  }

  private transport = false; // payload uses the Next 16.4 transport tree

  private segmentOf(v: unknown): Segment | null {
    v = this.res.unwrap(v);
    if (!v || typeof v !== "object") return null;
    if (this.transport) {
      const node = v as TransportNode;
      const data = node.d == null ? null : (this.res.unwrap(node.d) as { r?: unknown } | null);
      const children = node.c == null ? [] : (this.res.unwrap(node.c) as [string, unknown][]); // Map entries
      return { rsc: data?.r ?? null, children, loading: null };
    }
    const seed = v as Seed;
    return { rsc: seed[0], children: Object.entries((this.res.unwrap(seed[1]) as Record<string, unknown> | null) ?? {}), loading: seed[2] };
  }

  /** Renders a segment's output; one without output is pending, like a slot the client would fetch lazily. */
  private renderSegment(v: unknown, tree: unknown, key: string, depth: number): NNode[] {
    let seg: Segment | null;
    try {
      seg = this.segmentOf(v);
    } catch (e) {
      return [this.failNode(e)];
    }
    if (seg?.rsc == null) return [{ t: "pending", chunk: `slot:${key}` }];
    return this.toNodes(seg.rsc, { ...NO_CTX, segment: seg, tree, depth });
  }

  /**
   * 16.4: the topmost segment with output. Partial navigations and prefetches omit the ancestors they share; below the
   * root, that segment's output is wrapped in its marker (`segmentMarker`), so a partial response says where it goes.
   */
  private renderTopSegment(v: unknown, segmentPath: unknown[], depth: number, key = ""): NNode[] {
    let seg: Segment | null;
    try {
      seg = this.segmentOf(v);
    } catch (e) {
      return [this.failNode(e)];
    }
    if (!seg) return [];
    if (seg.rsc != null) {
      const nodes = this.toNodes(seg.rsc, { ...NO_CTX, segment: seg, depth });
      return depth === 0 ? nodes : [this.segmentMarker(key, this.settled((this.res.unwrap(v) as TransportNode).s), depth, nodes)];
    }
    for (const [key, child] of seg.children) {
      const path: unknown[] = [];
      const nodes = this.renderTopSegment(child, path, depth + 1, key);
      if (nodes.length === 0) continue;
      segmentPath.push(key, (this.res.unwrap(child) as TransportNode).s, ...path);
      return nodes;
    }
    return [];
  }

  /** 16.4: a transport node's identity and prefetch hints, recursively (slots whose node has not arrived are left out). */
  private routeTreeOf(v: unknown): RouteTree | null {
    let node: TransportNode, seg: unknown;
    try {
      node = this.res.unwrap(v) as TransportNode;
      if (!node || typeof node !== "object") return null;
      seg = this.res.unwrap(node.s);
    } catch {
      return null;
    }
    const out: RouteTree = { segment: "", hints: typeof node.h === "number" ? node.h : 0, slots: [] };
    if (typeof seg === "string") out.segment = seg;
    else if (seg && typeof seg === "object") {
      const p = seg as { n?: unknown; t?: unknown; k?: unknown };
      out.segment = String(p.n);
      out.paramType = String(p.t);
      if (typeof p.k === "string") out.paramValue = p.k;
    } else return null;
    let entries: [string, unknown][] = [];
    try {
      entries = node.c == null ? [] : (this.res.unwrap(node.c) as [string, unknown][]);
    } catch {}
    for (const [key, child] of entries) {
      const c = this.routeTreeOf(child);
      if (c) out.slots.push([key, c]);
    }
    return out;
  }

  /** The value of a settled reference (a promise row that arrived), else undefined. */
  private settled(v: unknown): unknown {
    try {
      return this.res.unwrap(v);
    } catch {
      return undefined;
    }
  }

  /** A number, or the last value of an async iterable so far (staleTime: `s`: the server yields updated values during
   *  the render; Next's resolveStaleAt takes the last). */
  private firstNumber(v: unknown): number | undefined {
    const x = this.settled(v) as { $$typeof?: string; items?: unknown[] } | number | undefined;
    if (typeof x === "number") return x;
    const last = x && typeof x === "object" && x.$$typeof === "stream" ? x.items?.[x.items.length - 1] : undefined;
    if (typeof last === "number") return last;
    return undefined;
  }

  /** Per-segment prefetch responses carry staleTime per data node: the topmost one's. */
  private segmentStaleTime(v: unknown): number | undefined {
    const node = this.settled(v) as TransportNode | undefined;
    if (!node || typeof node !== "object") return undefined;
    const data = this.settled(node.d) as { s?: unknown } | null | undefined;
    if (data && typeof data === "object" && data.s != null) {
      const s = this.firstNumber(data.s);
      if (s !== undefined) return s;
    }
    const entries = (node.c == null ? [] : this.settled(node.c)) as [string, unknown][] | undefined;
    for (const [, child] of entries ?? []) {
      const s = this.segmentStaleTime(child);
      if (s !== undefined) return s;
    }
    return undefined;
  }

  /** The first redirect() / notFound() / forbidden() / unauthorized() row a dropped boundary's children reference, as
   *  an error node (FlightTreeBuilder droppedRouterError: keys in sorted order, element props only, 8 rows deep). */
  private droppedRouterError(v: unknown, depth: number): NNode | null {
    if (depth >= 8 || v === null || typeof v !== "object") return null;
    if (isRef(v)) {
      if (v.kind === "debug") return null;
      try {
        return this.droppedRouterError(this.res.chunkValue(v.id), depth + 1);
      } catch (e) {
        return e instanceof FlightError && e.info.digest && /^(NEXT_REDIRECT;|NEXT_HTTP_ERROR_FALLBACK;)/.test(e.info.digest) ? this.failNode(e) : null;
      }
    }
    const o = v as Record<string, unknown>;
    const values = Array.isArray(v) ? v
      : o.$$typeof === "element" ? Object.keys((o as ElementValue).props).sort().map((k) => (o as ElementValue).props[k])
      : o.$$typeof === undefined ? Object.keys(o).sort().map((k) => o[k]) : [];
    for (const x of values) {
      const e = this.droppedRouterError(x, depth);
      if (e) return e;
    }
    return null;
  }

  private failNode(e: unknown): NNode {
    if (e instanceof Pending) return { t: "pending", chunk: e.chunkId.toString(16) };
    if (e instanceof FlightError) return { t: "error", chunk: e.chunkId.toString(16), digest: e.info.digest, message: e.info.message };
    throw e;
  }

  /** Normalize any renderable value into a list of nodes. */
  toNodes(v: unknown, ctx: Ctx): NNode[] {
    try {
      v = this.res.unwrap(v);
    } catch (e) {
      return [this.failNode(e)];
    }
    if (v === null || v === undefined || typeof v === "boolean") return [];
    if (typeof v === "string") return v === "" ? [] : [{ t: "text", v }];
    if (typeof v === "number") return [{ t: "text", v: String(v) }];
    if (Array.isArray(v)) return mergeText(v.flatMap((c) => this.toNodes(c, ctx)));
    const o = v as { $$typeof?: string };
    if (o.$$typeof === "element") return this.element(v as ElementValue, ctx);
    if (o.$$typeof === "tagged") return [{ t: "text", v: (v as Tagged).value }];
    if (o.$$typeof === "stream") return []; // async iterables are not renderable children here
    return []; // plain objects are not valid React children
  }

  private element(el: ElementValue, ctx: Ctx): NNode[] {
    let type: unknown;
    try {
      type = this.res.unwrap(el.type);
    } catch (e) {
      return [this.failNode(e)];
    }
    const props = el.props ?? {};
    if (typeof type === "string") return withKey(this.host(type, props, ctx), el.key);
    const t = type as { $$typeof?: string; name?: string };
    if (t?.$$typeof === "symbol") {
      if (t.name === "react.suspense") {
        return [{ t: "suspense", fallback: this.toNodes(props.fallback, ctx), children: this.toNodes(props.children, ctx) }];
      }
      // react.fragment, react.activity, react.strict_mode, react.profiler, react.view_transition ...
      return this.toNodes(props.children, ctx);
    }
    if (t?.$$typeof === "client") return withKey(this.client(type as ClientRefValue, props, ctx), el.key);
    if (t?.$$typeof === "element") return this.toNodes(type, ctx); // defensive
    return this.toNodes(props.children, ctx);
  }

  private host(tag: string, props: Record<string, unknown>, ctx: Ctx): NNode[] {
    // Resources/metadata are hoisted by React DOM; for native they are side-data, not views.
    if (tag === "link") {
      if (props.rel === "stylesheet" && typeof props.href === "string") this.css.add(props.href);
      else if (props.rel === "icon" || props.rel === "apple-touch-icon") this.meta.icons.push(String(props.href));
      return [];
    }
    if (tag === "script") {
      if (typeof props.src === "string") this.scripts.add(props.src);
      return [];
    }
    if (tag === "title") {
      this.meta.title = this.textOf(props.children, ctx);
      return [];
    }
    if (tag === "meta") {
      const name = (props.name ?? props.property) as string | undefined;
      if (name === "description") this.meta.description = String(props.content);
      else if (name === "viewport") this.meta.viewport = String(props.content);
      // `theme-color` per color scheme (Next's viewport export): "theme-color (prefers-color-scheme: dark)"
      else if (name) this.meta.other[props.media ? `${name} ${props.media}` : name] = String(props.content);
      return [];
    }
    if (tag === "style" || tag === "noscript" || tag === "template") return []; // inline <style> (404 page): ignored for now
    if (ctx.inHead) return this.toNodes(props.children, ctx); // e.g. <div hidden> around MetadataBoundary
    if (props.hidden === true) return [];
    const { children, ...rest } = props;
    return [{ t: "el", tag, props: this.plainProps(rest, ctx), children: this.toNodes(children, ctx) }];
  }

  /**
   * Fallback when a prod payload is parsed WITHOUT its client-reference manifest
   * (module ids are opaque numbers). Uses shapes/exports that only Next internals have.
   */
  private templateIds = new Set<string>();
  private classifyWithoutManifest(c: ClientRefValue, props: Record<string, unknown>): (typeof INTERNALS)[number] | undefined {
    if ("parallelRouterKey" in props) {
      const tpl = props.template as ElementValue | undefined;
      try {
        const tplType = tpl && this.res.unwrap(tpl.type) as ClientRefValue;
        if (tplType?.$$typeof === "client") this.templateIds.add(`${tplType.id}#${tplType.name}`);
      } catch {}
      return [/./, null, "layout-router"];
    }
    if (this.templateIds.has(`${c.id}#${c.name}`)) return [/./, null, "template-outlet"];
    const byName: Record<string, InternalKind> = {
      LoadingBoundaryProvider: "loading-boundary", OutletBoundary: "drop", ViewportBoundary: "drop", MetadataBoundary: "drop", RootLayoutBoundary: "drop", IconMark: "drop",
      SegmentViewNode: "passthrough", HTTPAccessFallbackBoundary: "passthrough", ClientPageRoot: "client-page", ClientSegmentRoot: "client-segment",
    };
    const kind = byName[c.name];
    return kind ? [/./, null, kind] : undefined;
  }

  private client(c: ClientRefValue, props: Record<string, unknown>, ctx: Ctx): NNode[] {
    const modulePath = this.modulePathOf(c);
    const internal = modulePath
      ? INTERNALS.find(([re, exp]) => re.test(modulePath) && (exp === null || exp === c.name))
      : this.classifyWithoutManifest(c, props);
    if (internal) {
      const kind = internal[2];
      if (ctx.inHead) {
        // walk everything in the head to harvest <title>/<meta>
        return kind === "drop" || kind === "passthrough" ? this.toNodes(props.children, ctx) : [];
      }
      switch (kind) {
        case "layout-router":
          return this.layoutRouter(props, ctx);
        case "loading-boundary":
          // loading.tsx of the current segment, for the LayoutRouters inside (layout-router.js LoadingBoundaryProvider)
          return this.toNodes(props.children, { ...ctx, loading: props.loading });
        case "template-outlet":
          return ctx.templateChildren ?? [];
        case "passthrough":
          return this.toNodes(props.children, ctx);
        case "drop": {
          // generateMetadata's redirect() / notFound() reject the metadata outlet's `$@` promise: the outlet throws it
          // inside the page, so the boundaries around the page handle it as the page's own (layoutRouter)
          const e = this.droppedRouterError(props, 0);
          return e ? [e] : [];
        }
        case "client-page":
        case "client-segment": {
          // page.tsx / layout.tsx is itself "use client": props.Component is the real client reference.
          const comp = this.res.unwrap(props.Component) as ClientRefValue;
          const { Component, slots, ...rest } = props;
          const children = kind === "client-segment" && slots ? this.toNodes((slots as Record<string, unknown>).children, ctx) : [];
          // next-native: a client layout's other parallel slots (`@auth` → props.auth), as ClientSegmentRoot spreads `slots`
          const others = kind === "client-segment" && slots
            ? Object.fromEntries(Object.entries(this.res.unwrap(slots) as Record<string, unknown>).filter(([k]) => k !== "children")) : {};
          return [this.clientNode(comp, { ...rest, ...others }, children, ctx)];
        }
        case "native": {
          const { children, ...rest } = props;
          return [this.clientNode(c, rest, this.toNodes(children, ctx), ctx, internal[3])];
        }
      }
    }
    const { children, ...rest } = props;
    const kids: [number, string][] = [];
    const node = this.clientNode(c, rest, this.childNodes(children, ctx, kids), ctx);
    if (kids.length > 0 && node.t === "client") node.props.$nnKids = kids;
    return [node];
  }

  /** next-native: a user client component's server children, and in `kids` how many nodes each React child rendered
   *  with its key (else its index), the empty ones left out: two or more become a slot each in JS (NNIslandScreen), so
   *  Children.toArray sees them one by one as on the web; a lone one stays keyed by its place, so React keeps it when a
   *  second renders (reorder-followups-skeptic). A server component's fragment is one child. */
  private childNodes(v: unknown, ctx: Ctx, kids: [number, string][]): NNode[] {
    let top: unknown;
    try { top = this.res.unwrap(v); } catch { return this.toNodes(v, ctx); }
    if (!Array.isArray(top)) return this.toNodes(v, ctx);
    const out: NNode[] = [];
    let index = 0;
    const add = (items: unknown[]) => { // nested arrays flattened, as Children.toArray does
      for (const item of items) {
        let u: unknown;
        try { u = this.res.unwrap(item); } catch { u = undefined; }
        if (Array.isArray(u)) { add(u); continue; }
        const before = out.length;
        for (const n of this.toNodes(item, ctx)) {
          const last = out[out.length - 1];
          if (n.t === "text" && last?.t === "text") out[out.length - 1] = { t: "text", v: last.v + n.v };
          else out.push(n);
        }
        const at = index++;
        if (out.length === before) continue; // nothing, or a string joined to the text before it
        const key = (u as ElementValue | undefined)?.$$typeof === "element" && (u as ElementValue).key != null ? String((u as ElementValue).key) : String(at);
        kids.push([out.length - before, key]);
      }
    };
    add(top);
    return out;
  }

  /** The first server error row a client element's props reference (`clientNode`). */
  private erroredProp: FlightError | null = null;

  private clientNode(c: ClientRefValue, props: Record<string, unknown>, children: NNode[], ctx: Ctx, builtin?: string): NNode {
    const modulePath = this.modulePathOf(c);
    this.usedClient.set(`${c.id}#${c.name}`, { id: c.id, modulePath, export: c.name, chunks: c.chunks });
    // a prop referencing a server error row: React makes the element throw that error (next-native: the error node)
    const outer = this.erroredProp;
    this.erroredProp = null;
    const plainProps = this.plainProps(props, ctx);
    const failed = this.erroredProp;
    this.erroredProp = outer;
    if (failed) return this.failNode(failed);
    const n: NNode = { t: "client", id: c.id, modulePath, export: c.name, props: plainProps, children };
    if (builtin) n.builtin = builtin;
    else n.props.$nnDepth = ctx.depth; // next-native: the segment that renders it, for useSelectedLayoutSegment(s)
    return n;
  }

  /** LayoutRouter = "render the child segment for parallelRouterKey here", wrapped by its template. */
  private layoutRouter(props: Record<string, unknown>, ctx: Ctx): NNode[] {
    const key = String(props.parallelRouterKey ?? "children");
    const childSegment = ctx.segment?.children.find(([k]) => k === key)?.[1];
    const tree = ctx.tree as [unknown, Record<string, unknown>] | null;
    const childTree = tree?.[1]?.[key];
    let child = this.renderSegment(childSegment, childTree, key, ctx.depth + 1);
    // redirect()/notFound()/forbidden()/unauthorized() thrown while rendering the child arrive as E rows
    // with well-known digests. Next's RedirectBoundary/HTTPAccessFallbackBoundary live inside each
    // LayoutRouter, so this is where they are caught.
    const routerError = findRouterError(child);
    if (routerError) {
      const d = routerError.digest!;
      if (d.startsWith("NEXT_REDIRECT;")) {
        const [, mode, url, status] = d.split(";"); // NEXT_REDIRECT;replace;/about;307;
        child = [{ t: "redirect", url, mode, status: Number(status) }];
      } else {
        const status = Number(d.split(";")[1]); // NEXT_HTTP_ERROR_FALLBACK;404|403|401
        const fallback = status === 404 ? props.notFound : status === 403 ? props.forbidden : props.unauthorized;
        child = fallback != null ? this.toNodes(fallback, ctx) : child;
      }
    }
    // loading.tsx of THIS segment = Suspense fallback around its slots: [loadingRsc, styles, scripts] | null, from a
    // LoadingBoundaryProvider (Next ≥ 16.3) or seed[2] (older payloads)
    const loading = this.res.unwrap(ctx.loading ?? ctx.segment?.loading ?? null);
    if (Array.isArray(loading) && loading[0] != null) child = [{ t: "suspense", fallback: this.toNodes(loading[0], ctx), children: child }];
    // error.tsx of this segment (ErrorBoundary, outside the loading boundary): it renders the error component for an
    // error thrown below and not caught closer; props.error is the caught error, its only child the error node
    let errorComponent: unknown = null;
    try {
      errorComponent = props.error == null ? null : this.res.unwrap(props.error);
    } catch {} // a client reference row that has not arrived: no boundary yet
    const caught = (errorComponent as ClientRefValue | null)?.$$typeof === "client" ? findCaughtError(child) : null;
    if (caught) child = [this.clientNode(errorComponent as ClientRefValue, { error: { $type: "Error", digest: caught.digest } }, [caught], ctx)];
    // template: default is <RenderFromTemplateContext/>; a user template.tsx renders its own tree around it.
    let userTemplate = false;
    if (props.template != null) {
      const t = this.settled(props.template) as ElementValue | undefined;
      userTemplate = !(t && typeof t === "object" && t.$$typeof === "element" && !("children" in t.props));
      child = this.toNodes(props.template, { ...ctx, templateChildren: child });
    }
    // next-native: the child segment's boundary, outermost (its template remounts with it)
    let segment: unknown = null;
    if (this.transport) {
      const node = this.settled(childSegment) as TransportNode | undefined;
      segment = node && typeof node === "object" ? this.settled(node.s) : null;
    } else if (Array.isArray(childTree)) segment = childTree[0];
    const marker = this.segmentMarker(key, segment, ctx.depth + 1, child);
    // next-native: the boundary keeps its error.tsx, which a client component's render error shows (corpus-navigation)
    if ((errorComponent as ClientRefValue | null)?.$$typeof === "client" && marker.t === "el") {
      const c = errorComponent as ClientRefValue;
      marker.props.errorComponent = { id: String(c.id), export: c.name, path: this.modulePathOf(c) ?? null };
    }
    // next-native: a user template.tsx around the content (a request that starts at this segment would lose it: NNSegments.refetchDepth)
    if (userTemplate && marker.t === "el") marker.props.template = true;
    // next-native: an island below can throw notFound() / forbidden() / unauthorized() (next/navigation) while
    // rendering: the boundary keeps the fallbacks it renders then, by status (NNScreenController.showClientError)
    if (marker.t === "el") {
      const fallbacks: Record<string, unknown> = {};
      for (const [status, v] of [["404", props.notFound], ["403", props.forbidden], ["401", props.unauthorized]] as const) {
        if (v == null) continue;
        const shown = structuredClone(this.meta); // (kept, not shown: its <title> is not the page's)
        fallbacks[status] = { $type: "Nodes", nodes: this.toNodes(v, ctx) };
        for (const k of Object.keys(this.meta)) delete (this.meta as Record<string, unknown>)[k];
        Object.assign(this.meta, shown);
      }
      if (Object.keys(fallbacks).length) marker.props.httpFallbacks = fallbacks;
    }
    return [marker];
  }

  /**
   * next-native: the boundary of a route segment, `<nn-segment slot depth segment param? type?>` around what the
   * segment renders (its template, error and loading boundaries, layout and page). `segment` is the name (`"blog"`,
   * `"(marketing)"`, `"__PAGE__"`) or a dynamic segment's param name, `param` its value and `type` Next's param type
   * (`d`, `c`, `oc`…); `depth` is the segment's (root layout 0). Natively a `display: contents` wrapper that styles see
   * through; the router swaps the content of one segment and keeps the layouts above it (§10.4).
   */
  private segmentMarker(slot: string, segment: unknown, depth: number, children: NNode[]): NNode {
    const props: Record<string, unknown> = { slot, depth };
    if (typeof segment === "string") props.segment = segment;
    else if (Array.isArray(segment)) { // 16.3 router state: [paramName, paramValue, type, …]
      props.segment = String(segment[0]);
      if (typeof segment[1] === "string") props.param = segment[1];
      if (typeof segment[2] === "string") props.type = segment[2];
    } else if (segment && typeof segment === "object") { // 16.4 transport: {n, t, k?, s?}
      const p = segment as { n?: unknown; t?: unknown; k?: unknown };
      props.segment = String(p.n);
      if (typeof p.k === "string") props.param = p.k;
      if (typeof p.t === "string") props.type = p.t;
    }
    return { t: "el", tag: "nn-segment", props, children };
  }

  private collectHead(head: unknown, ctx: Ctx): void {
    this.toNodes(head, ctx); // side effect: fills this.meta (title/meta/icons)
  }

  private textOf(v: unknown, ctx: Ctx): string {
    return this.toNodes(v, { ...ctx, inHead: false })
      .map((n) => (n.t === "text" ? n.v : ""))
      .join("");
  }

  /** Props -> JSON-safe values. Elements in props (fallback, icon, ...) become node lists. */
  plainProps(props: Record<string, unknown>, ctx: Ctx): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(props)) {
      const p = this.plain(v, ctx);
      if (p !== undefined) out[k] = p;
    }
    return out;
  }

  private plain(v: unknown, ctx: Ctx): unknown {
    if (isRef(v)) {
      const kind = v.kind;
      try {
        if (kind === "server") {
          const info = this.res.unwrap(this.res.deref({ ...v, kind: "model" })) as { id: string; bound: unknown };
          // `bound` is null, an array, or (React 19.2+) a promise of the array
          return { $type: "ServerAction", id: info.id, bound: this.plain(this.res.unwrap(info.bound), ctx) };
        }
        const val = this.res.deref({ ...v, kind: "model" });
        if (kind === "map") return { $type: "Map", entries: this.plain(val, ctx) };
        if (kind === "set") return { $type: "Set", values: this.plain(val, ctx) };
        if (kind === "formdata") return { $type: "FormData", entries: this.plain(val, ctx) };
        if (kind === "iterator") return { $type: "Iterator", values: this.plain(val, ctx) };
        if (kind === "blob") return { $type: "Blob" };
        if (kind === "error") return { $type: "Error" };
        if (kind === "lazy") {
          const node = this.toNodes(val, ctx);
          return { $type: "Nodes", nodes: node };
        }
        // a promise a Server Component passed unawaited (next-native: islands revive it as a thenable)
        if (kind === "promise") return { $nnPromise: v.id.toString(16), status: "fulfilled", value: this.plain(val, ctx) };
        return this.plain(val, ctx);
      } catch (e) {
        if (kind === "promise" && e instanceof Pending) return { $nnPromise: v.id.toString(16), status: "pending" };
        if (kind === "promise" && e instanceof FlightError) {
          const reason: Record<string, string> = { message: e.info.message ?? e.info.digest ?? "server error" };
          if (e.info.digest) reason.digest = e.info.digest;
          return { $nnPromise: v.id.toString(16), status: "rejected", reason };
        }
        if (e instanceof Pending) return { $type: "Pending", chunk: e.chunkId.toString(16) };
        // a lazy element ($L) throws only where it is rendered (React's createLazyChunkWrapper): the error node in
        // its place; a model reference errors the element that holds it (React taint)
        if (kind === "lazy" && e instanceof FlightError) return { $type: "Nodes", nodes: [this.failNode(e)] };
        if (e instanceof FlightError) {
          this.erroredProp ??= e;
          return { $type: "Error", digest: e.info.digest };
        }
        throw e;
      }
    }
    if (Array.isArray(v)) return v.map((x) => this.plain(x, ctx));
    if (v && typeof v === "object") {
      const o = v as { $$typeof?: string };
      if (o.$$typeof === "element") return { $type: "Nodes", nodes: this.toNodes(v, ctx) };
      if (o.$$typeof === "tagged") return { $type: (v as Tagged).type, value: (v as Tagged).value };
      if (o.$$typeof === "symbol") return { $type: "Symbol", value: (v as SymbolValue).name };
      if (o.$$typeof === "client") return { $type: "ClientReference", id: (v as ClientRefValue).id, export: (v as ClientRefValue).name };
      if (o.$$typeof === "stream") return { $type: "Stream" };
      return this.plainProps(v as Record<string, unknown>, ctx);
    }
    return v;
  }
}

/** React keys (element tuple slot 2) are kept for native reconciliation across refetches (HMR/OTA). */
function withKey(nodes: NNode[], key: string | null): NNode[] {
  if (key != null && nodes.length === 1 && (nodes[0].t === "el" || nodes[0].t === "client")) nodes[0].key = key;
  return nodes;
}

/** First redirect/http-fallback error in a subtree (not crossing Suspense: those resolve independently). */
/** The first error an error boundary catches: not the router's, not caught by a closer boundary; Suspense included. */
function findCaughtError(nodes: NNode[]): Extract<NNode, { t: "error" }> | null {
  for (const n of nodes) {
    if (n.t === "error" && !(n.digest && /^(NEXT_REDIRECT;|NEXT_HTTP_ERROR_FALLBACK;)/.test(n.digest))) return n;
    if (n.t === "client" && (n.props.error as { $type?: string } | undefined)?.$type === "Error") continue;
    if (n.t === "el" || n.t === "client" || n.t === "suspense") {
      const f = findCaughtError(n.children);
      if (f) return f;
    }
  }
  return null;
}

function findRouterError(nodes: NNode[]): Extract<NNode, { t: "error" }> | null {
  for (const n of nodes) {
    if (n.t === "error" && n.digest && /^(NEXT_REDIRECT;|NEXT_HTTP_ERROR_FALLBACK;)/.test(n.digest)) return n;
    // Suspense catches no errors: notFound() in an async child behind <Suspense> reaches the boundary
    if (n.t === "el" || n.t === "client" || n.t === "suspense") {
      const f = findRouterError(n.children);
      if (f) return f;
    }
  }
  return null;
}

function mergeText(nodes: NNode[]): NNode[] {
  // Adjacent strings (e.g. ["To get started, edit the", " ", <code/>]) are separate children in
  // React but render as one text run in the DOM. Merge them so native gets one UILabel run.
  const out: NNode[] = [];
  for (const n of nodes) {
    const last = out[out.length - 1];
    if (n.t === "text" && last?.t === "text") last.v += n.v;
    else out.push(n.t === "text" ? { ...n } : n);
  }
  return out;
}

// ---------------------------------------------------------------- public API

export function parsePayload(bytes: Uint8Array, chunkSize = 0): FlightResponse {
  const res = new FlightResponse();
  res.stats.bytes = bytes.length;
  const tok = new FlightTokenizer((row) => res.addRow(row));
  if (chunkSize > 0) for (let i = 0; i < bytes.length; i += chunkSize) tok.push(bytes.subarray(i, i + chunkSize));
  else tok.push(bytes);
  tok.end();
  res.isPartial = tok.isPartial;
  return res;
}

// ---------------------------------------------------------------------- CLI

async function main() {
  const fs = await import("node:fs");
  const args = process.argv.slice(2);
  const manifests: string[] = [];
  let file = "";
  let rows = false, compact = false, stream = 0;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--manifest") manifests.push(args[++i]);
    else if (a === "--rows") rows = true;
    else if (a === "--compact") compact = true;
    else if (a === "--stream") stream = parseInt(args[++i], 10);
    else file = a;
  }
  if (!file) {
    console.error("usage: node --experimental-strip-types parse.ts <payload.rsc> [--manifest m.js]... [--rows] [--compact] [--stream n]");
    process.exit(2);
  }
  const bytes = new Uint8Array(fs.readFileSync(file));
  if (rows) {
    const tok = new FlightTokenizer((r) => {
      const body = "text" in r ? r.text : `<${r.bytes.length} bytes>`;
      console.log(`${r.id.toString(16).padStart(3)} ${(r.tag || "·").padEnd(1)} ${String(body.length).padStart(6)}  ${body.slice(0, 110).replace(/\n/g, "\\n")}`);
    });
    tok.push(bytes);
    tok.end();
    return;
  }
  const t0 = performance.now();
  const res = parsePayload(bytes, stream);
  const modules = loadManifests(manifests, (p) => fs.readFileSync(p, "utf8"));
  const out = new NextTreeBuilder(res, modules).build();
  const ms = performance.now() - t0;
  console.log(JSON.stringify(out, null, compact ? 0 : 1));
  console.error(`parsed ${bytes.length} bytes, ${res.stats.rows} rows in ${ms.toFixed(2)} ms`);
}

if (typeof process !== "undefined" && process.argv[1] && /parse(-|_)?(r|reference)?.*\.ts$|flight-parser-reference\.ts$/.test(process.argv[1])) {
  main();
}
