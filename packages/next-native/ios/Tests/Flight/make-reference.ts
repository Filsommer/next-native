// Expected outputs for the Swift Flight harness, produced by the reference parser over the same inputs:
//   <out>/module-map.json  SPEC §4.2 shape, built from captures/build/manifests
//   <out>/cases.json       [{name, file, map: "json"|"paths"|"none", prefix?, ref}]
//   <out>/ref/<ref>.json   reference result normalized to what NNRoutePayload expresses, as canonical JSON
// Usage: node --experimental-strip-types make-reference.ts <capturesDir> <fixturesDir> <outDir>
import fs from "node:fs";
import path from "node:path";
import {
  FlightResponse, FlightTokenizer, NextTreeBuilder, loadManifests, type BuildResult, type ModuleMap, type NNode, type RouteTree,
} from "../../../../../docs/research/flight-parser-reference.ts";

const [capturesDir, fixturesDir, outDir] = process.argv.slice(2);
fs.mkdirSync(path.join(outDir, "ref"), { recursive: true });

const manifestDir = path.join(capturesDir, "build/manifests");
const manifests = fs.readdirSync(manifestDir).map((f) => path.join(manifestDir, f));
const modules = loadManifests(manifests, (p) => fs.readFileSync(p, "utf8"));
const moduleMap = Object.fromEntries([...modules].map(([id, p]) => [id, { path: p, builtin: null, internal: null }]));
fs.writeFileSync(path.join(outDir, "module-map.json"), JSON.stringify(moduleMap, null, 1));

const rscFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && e.name.endsWith(".rsc"))
    .map((e) => path.join(e.parentPath, e.name))
    .sort();

type Case = { name: string; file: string; map: "json" | "paths" | "none"; prefix?: number; ref: string };
const cases: Case[] = [];
const slug = (file: string) =>
  (file.startsWith(capturesDir) ? path.relative(capturesDir, file) : `fixtures/${path.basename(file)}`).replace(/\.rsc$/, "").replace(/\//g, "_");

function addCase(file: string, mapModes: Case["map"][], prefix?: number) {
  const bytes = new Uint8Array(fs.readFileSync(file));
  const base = slug(file) + (prefix === undefined ? "" : `@${prefix}`);
  for (const withMap of [true, false]) {
    const modes = mapModes.filter((m) => (m === "none") !== withMap);
    if (modes.length === 0) continue;
    let result: BuildResult;
    try {
      result = parse(prefix === undefined ? bytes : bytes.subarray(0, prefix), withMap ? modules : new Map(), prefix === undefined);
    } catch {
      continue; // the reference cannot build this prefix (row 0 not there yet)
    }
    const ref = `${base}.${withMap ? "map" : "nomap"}`;
    fs.writeFileSync(path.join(outDir, "ref", ref + ".json"), canonical(normalize(result)));
    for (const map of modes) cases.push({ name: `${base} [${map}]`, file, map, prefix, ref });
  }
}

function parse(bytes: Uint8Array, mods: ModuleMap, complete: boolean): BuildResult {
  const res = new FlightResponse();
  const tok = new FlightTokenizer((row) => res.addRow(row));
  tok.push(bytes);
  if (complete) tok.end();
  res.isPartial = tok.isPartial;
  return new NextTreeBuilder(res, mods).build();
}

const prod = [...rscFiles(path.join(capturesDir, "build")), ...rscFiles(path.join(capturesDir, "start"))];
const dev = [...rscFiles(path.join(capturesDir, "dev")), ...rscFiles(fixturesDir)];
for (const f of prod) addCase(f, ["json", "paths", "none"]);
for (const f of dev) addCase(f, ["none", "json"]);

// Streaming: every prefix that ends a line, plus one cut in the middle of each line (the files a capture set has).
const streamed = [["start/live.rsc", ["json"]], ["build/index.rsc", ["json"]], ["dev/index.rsc", ["none"]], ["start/boom.rsc", ["json"]],
  ["start/docs.nav.rsc", ["json"]], ["start/blog-streaming.runtime-shell.rsc", ["json"]], ["dev/docs.nav.rsc", ["none"]]] as const;
for (const [rel, modes] of streamed) {
  const file = path.join(capturesDir, rel);
  if (!fs.existsSync(file)) continue;
  const bytes = fs.readFileSync(file);
  const cuts = new Set<number>();
  let lineStart = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 10) continue;
    cuts.add((lineStart + i) >> 1).add(i + 1);
    lineStart = i + 1;
  }
  for (const cut of cuts) addCase(file, [...modes], cut);
}
fs.writeFileSync(path.join(outDir, "cases.json"), JSON.stringify(cases, null, 1));
console.log(`reference: ${cases.length} cases, ${fs.readdirSync(path.join(outDir, "ref")).length} expected outputs`);

// ---- normalization: the reference's richer output → the NNRoutePayload representation -------------------

function normalize(r: BuildResult) {
  // NNRoutePayload has no segmentPath, routerState, otherHints, stats, or chunk lists.
  return {
    kind: r.kind, buildId: r.buildId, canonicalUrl: r.canonicalUrl, tree: r.tree.map(normNode), metadata: r.metadata,
    resources: { css: r.resources.css, fonts: r.resources.fonts, scripts: r.resources.scripts },
    clientModules: r.clientModules.map((m) => ({ id: String(m.id), modulePath: m.modulePath, export: m.export })),
    isPartial: r.isPartial, staleTime: r.staleTime, needsRuntimeRequest: r.needsRuntimeRequest, isFallback: r.isFallback,
    routeTree: r.routeTree && normTree(r.routeTree),
  };
}

function normTree(t: RouteTree): unknown {
  return { ...t, slots: t.slots.map(([key, node]) => ({ key, node: normTree(node) })) };
}

function normNode(n: NNode): unknown {
  switch (n.t) {
    case "el": return { ...n, props: normValue(n.props), children: n.children.map(normNode) };
    case "client": return { ...n, id: String(n.id), props: normValue(n.props), children: n.children.map(normNode) }; // ids are strings
    case "suspense": return { ...n, fallback: n.fallback.map(normNode), children: n.children.map(normNode) };
    default: return n;
  }
}

// NNValue.tagged holds one string: {$type, value}. Map/Set/FormData/Iterator carry their array as canonical JSON.
function normValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(normValue);
  if (v === null || typeof v !== "object") return v;
  const o = v as Record<string, any>;
  const tagged = (value: string) => ({ $type: o.$type, value });
  if (o.$$typeof === "binary") return { $type: "Binary", value: o.tag }; // reference leaks its internal object
  switch (o.$type) {
    case undefined: return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, normValue(x)]));
    case "Nodes": return { $type: "Nodes", nodes: o.nodes.map(normNode) };
    case "Map": case "FormData": return tagged(canonical(normValue(o.entries)));
    case "Set": case "Iterator": return tagged(canonical(normValue(o.values)));
    case "ServerAction": { // bound arguments travel in React's reply encoding (FlightTreeBuilder.serverReference)
      const bound = Array.isArray(o.bound) ? o.bound : [];
      return bound.length ? { $type: "BoundServerAction", value: `${o.id}\n${canonical(bound.map(reply))}` } : tagged(o.id ?? "");
    }
    case "Pending": return tagged(o.chunk);
    case "Error": return tagged(o.digest ?? "");
    case "Blob": case "Stream": return tagged("");
    case "ClientReference": return tagged(`${o.id}#${o.export}`);
    default: return tagged(o.value); // Date, BigInt, Number, Symbol, Function, TemporaryRef, Omitted
  }
}

/** A normalized plain value back in the encoding React's encodeReply uses (`$`-escaped strings, `$D…`, `$n…`). */
function reply(v: unknown): unknown {
  if (v === undefined) return "$undefined";
  if (typeof v === "string") return v.startsWith("$") ? "$" + v : v;
  if (Array.isArray(v)) return v.map(reply);
  if (v === null || typeof v !== "object") return v;
  const o = v as Record<string, any>;
  switch (o.$type) {
    case undefined: return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, reply(x)]));
    case "Date": return "$D" + o.value;
    case "BigInt": return "$n" + o.value;
    case "Number": return "$" + o.value;
    default: return "$undefined";
  }
}

/** JSON.stringify with sorted keys (UTF-16 order), matching FlightJSON.text in Swift. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? "null" : canonical(x))).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}
