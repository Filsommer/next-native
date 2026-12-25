// What stopped real apps from building: next/font in client modules, turbopack
// rules ("./" globs, `as: "*.json"`), Node built-ins in the web islands bundle, context imports (`import(\`./x/${y}\`)`)
// and async iteration on Hermes. Run: node --experimental-strip-types --no-warnings src/compiler/test/corpus-builds.test.ts
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { HERMES } from '../../../android/scripts/js-engines.mjs';
import { contextImport } from '../context-imports.ts';
import { buildIslands, buildWebIslands } from '../index.ts';
import { ManifestFormError, manifestsOf } from '../module-map.ts';
import { referencedStaticImages } from '../next-output.ts';
import { implicitGlobals, sloppyGlobals, STRICT } from '../sloppy-cjs.ts';
import { rolldown } from 'rolldown';
import { fontRules, importedNames } from '../next-font.ts';
import { bundleText, runScenario } from './jsc.ts';
import { webPage } from './web-page.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-corpus-builds-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function tempProject(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

// the classes Next's font loader generated (as in a Turbopack build's CSS chunk)
const FONT_CSS = `@font-face{font-family:Inter;src:url(../media/inter.p.abc.woff2)format("woff2")}
.WhbPaa_className{font-family:Inter,Inter Fallback;font-style:normal}
.Rm1_className{font-family:Roboto Mono,Roboto Mono Fallback;font-style:normal}.Rm1_variable{--font-mono:"Roboto Mono", "Roboto Mono Fallback"}
.Rm2_className{font-family:Roboto Mono,Roboto Mono Fallback;font-weight:700;font-style:normal}
@font-face{font-family:GeistPixelSquare;src:url(../media/GeistPixel_Square.p.2hsizu.woff2)format("woff2");font-weight:500}
.Yt-Tla_className{font-family:GeistPixelSquare,Geist Mono,monospace;font-weight:500}.Yt-Tla_variable{--font-pixel:"GeistPixelSquare", Geist Mono}
@font-face{font-family:GeistSans;src:url(../media/Geist_Variable-s.p.2glxvv8dkzvo5.woff2)format("woff2")}
.Gs_className{font-family:GeistSans,GeistSans Fallback}
`;

test('next/font: the classes of the build\'s CSS, matched by family, variable, weight and src file', () => {
  const { rules, faces } = fontRules(FONT_CSS);
  assert.deepEqual(rules.map((r) => [r.h, r.family, r.variable ?? '', r.weight ?? '']),
    [['WhbPaa', 'Inter', '', ''], ['Rm1', 'Roboto Mono', '--font-mono', ''], ['Rm2', 'Roboto Mono', '', '700'], ['Yt-Tla', 'GeistPixelSquare', '--font-pixel', '500'], ['Gs', 'GeistSans', '', '']]);
  assert.equal(faces.GeistPixel_Square, 'GeistPixelSquare');
  assert.equal(faces.Geist_Variable, 'GeistSans', 'the stem without the size-adjust marker (Geist_Variable-s.p.<hash>)');
  assert.deepEqual(importedNames('import { Inter, Roboto_Mono as Mono, type NextFont } from "next/font/google"', 'google'), ['Inter', 'NextFont', 'Roboto_Mono']);
  assert.deepEqual(importedNames('import {\n  Inter, // body\n  /* code */ Roboto_Mono,\n} from "next/font/google"', 'google'), ['Inter', 'Roboto_Mono'], 'comments in the braces');
});

test('context import: the files a template-literal import() can reach, with and without extension', () => {
  const dir = tempProject({ 'icons/__lucide__.ts': '', 'icons/__tabler__.tsx': '', 'icons/other.ts': '', 'icons/deep/__x__.ts': '', 'loader.ts': '',
    'icons/other.js.map': '{"version":3}', 'icons/other.d.ts': 'export {};', 'icons/__lucide__.svg': '<svg/>' });
  const code = contextImport(['./icons/__', '__'], '`./icons/__${lib}__`', path.join(dir, 'loader.ts'));
  for (const k of ['./icons/__lucide__', './icons/__tabler__']) assert.ok(code.includes(JSON.stringify(k) + ':'), k);
  assert.ok(!code.includes('other') && !code.includes('deep') && !code.includes('"./icons/__lucide__.ts":'), 'only requests the pattern matches');
  assert.ok(contextImport(['./icons/', ''], '`./icons/${f}`', path.join(dir, 'loader.ts')).includes('"./icons/other.ts":'), 'with the extension when the pattern allows it');
  assert.ok(!/other\.js\.map|other\.d|\.svg/.test(contextImport(['./icons/', ''], '`./icons/${f}`', path.join(dir, 'loader.ts'))), 'module files only (as Turbopack): no source map, .d.ts or asset');
  assert.match(code, /import\("\.\/icons\/__lucide__\.ts"\)/);
});

const APP: Record<string, string> = {
  'package.json': '{"name":"corpus-builds","private":true}',
  'next-native.config.json': '{}',
  'next.config.mjs': `export default { turbopack: { root: import.meta.dirname, rules: {
    './app/data/*.ts': { loaders: ['./loaders/stamp.cjs'], as: '*.ts' },
    '*.json': { loaders: ['./loaders/identity.mjs'], as: '*.json' } } } };`,
  'loaders/stamp.cjs': 'module.exports = function (s) { return s.replace("UNSTAMPED", "stamped-by-rule"); };',
  // an ES module loader (fumadocs-mdx's): require() refuses it before Node 22.12
  'loaders/identity.mjs': 'export default function (s) { return s; }\n',
  '.next/static/chunks/app.css': FONT_CSS,
  'app/data/value.ts': 'export const value = "UNSTAMPED";\n',
  'app/items.json': '[{ "name": "json-a" }, { "name": "json-b" }]\n',
  'app/fonts.tsx': `"use client";
import { Inter, Roboto_Mono } from "next/font/google";
import localFont from "next/font/local";
import { value } from "./data/value";
import items from "./items.json";
const inter = Inter({ subsets: ["latin"] });
const mono = Roboto_Mono({ subsets: ["latin"], variable: "--font-mono" });
const bold = Roboto_Mono({ subsets: ["latin"], weight: "700" });
const pixel = localFont({ src: "./fonts/GeistPixel-Square.woff2", weight: "500" });
export default function Fonts() {
  return <p>{[inter.className, mono.className, mono.variable, bold.className, pixel.className, inter.style.fontFamily, value, items.map((i) => i.name).join("+")].join("|")}</p>;
}
`,
  'app/icons/__lucide__.ts': 'export const Star = "lucide-star";\n',
  'app/icons/__tabler__.ts': 'export const Star = "tabler-star";\n',
  'app/icons/loader.tsx': `"use client";
import { useEffect, useState } from "react";
export default function Icon({ lib }: { lib: string }) {
  const [name, setName] = useState("loading");
  // a magic comment before the template (as bundlers allow): still a context
  useEffect(() => { import(/* webpackChunkName: "icons" */ \`./__\${lib}__\`).then((m) => setName(m.Star), (e) => setName("failed: " + e.message)); }, [lib]);
  return <p>{name}</p>;
}
`,
  'app/entries.tsx': `"use client";
async function* entries(reader: { read(): Promise<string[]> }) {
  let batch: string[];
  do {
    batch = await new Promise<string[]>((resolve, reject) => { reader.read().then(resolve, reject); });
    // react-aria's drag and drop (getEntries): hermesc -Xasync-generators rejects an await inside yield's operand
    for (const e of batch) yield String(await Promise.resolve(e));
  } while (batch.length > 0);
}
export default function Entries() { return <p>{typeof entries}</p>; }
`,
  // Stencil's lazy loader (@metamask/sdk's browser build, scaffold-eth-2): the bundler leaves it alone, nothing is next to it
  'app/lazy.tsx': `"use client";
import { useEffect, useState } from "react";
export default function Lazy() {
  const [s, set] = useState("loading");
  useEffect(() => { const i = "mm-modal"; import(/* webpackIgnore: true */
/* @vite-ignore */
/* webpackInclude: /\\.entry\\.js$/ */
/* webpackMode: "lazy" */
\`./\${i}.entry.js\`).then(() => set("loaded"), (e) => set(e.message)); }, []);
  return <p>{s}</p>;
}
`,
  // supabase-js 2.109's optional tracing (shared/tracing extract.js): an ignored import of a variable, its failure caught
  'app/otel.tsx': `"use client";
import { useEffect, useState } from "react";
const OTEL_PKG = "@opentelemetry/api";
export default function Otel() {
  const [s, set] = useState("loading");
  useEffect(() => { import(/* webpackIgnore: true */ /* turbopackIgnore: true */ /* @vite-ignore */ OTEL_PKG).catch((e) => e.message).then((m) => set(String(m))); }, []);
  return <p>{s}</p>;
}
`,
  // other ignored computed requests (a template not starting with ./, a concatenation, a parenthesized name)
  'app/ignored.tsx': `"use client";
import { useEffect, useState } from "react";
const base = (globalThis as { nnBase?: string }).nnBase ?? "@opentelemetry/api";
export default function Ignored() {
  const [s, set] = useState("loading");
  useEffect(() => {
    const miss = (p: Promise<unknown>) => p.then(() => "loaded", (e) => e.message);
    Promise.all([miss(import(/* webpackIgnore: true */ \`\${base}/x.js\`)), miss(import(/* webpackIgnore: true */ "@opentelemetry/" + "api-" + base.length)),
      miss(import(/* turbopackIgnore: true */ (base)))]).then((m) => set(m.join("|")));
  }, []);
  return <p>{s}</p>;
}
`,
  'app/chat.tsx': `"use client";
"use web";
import dc from "node:diagnostics_channel";
import { EventEmitter } from "events";
export default function Chat() { return <p>{typeof dc + typeof EventEmitter}</p>; }
`,
  'app/page.tsx': `import Fonts from "./fonts"; import Icon from "./icons/loader"; import Entries from "./entries"; import Chat from "./chat"; import Lazy from "./lazy"; import Otel from "./otel"; import Ignored from "./ignored";
export default function Page() { return <><Fonts /><Icon lib="tabler" /><Entries /><Chat /><Lazy /><Otel /><Ignored /></>; }
`,
};

test('an app with next/font, rules, a context import, async iteration and a web island with Node built-ins builds for iOS and runs', async () => {
  const dir = tempProject(APP);
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/chat.tsx']);
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'release', modules: r.web, css: '' });
  const web = webPage(path.join(dir, 'out'));
  assert.ok(web.length > 0);
  assert.ok(!/import\(`|import\([A-Za-z_$]/.test(bundleText(outFile)), 'no computed import() is left');
  fs.writeFileSync(path.join(dir, 'scenario.js'), `globalThis.__scenario = [
  { name: "mount", run: function () {
    __nnMountIsland(-1, "[project]/app/fonts.tsx", "default", "{}", 1);
    __nnMountIsland(-2, "[project]/app/icons/loader.tsx", "default", JSON.stringify({ lib: "tabler" }), 1);
    __nnMountIsland(-3, "[project]/app/lazy.tsx", "default", "{}", 1);
    __nnMountIsland(-4, "[project]/app/otel.tsx", "default", "{}", 1);
    __nnMountIsland(-5, "[project]/app/ignored.tsx", "default", "{}", 1);
  } },
  { name: "next/font classes as Next's build gave them; the rule loaders ran", run: function () {
    nn.check(nn.text(-1) === "WhbPaa_className|Rm1_className|Rm1_variable|Rm2_className|Yt-Tla_className|Inter,Inter Fallback|stamped-by-rule|json-a+json-b", nn.text(-1));
  } },
  { name: "the context import loaded ./__tabler__", run: function () { nn.check(nn.text(-2) === "tabler-star", nn.text(-2)); } },
  { name: "an ignored import() of a URL next to the chunk rejects as a missing module", run: function () { nn.check(nn.text(-3) === "Cannot find module './mm-modal.entry.js'", nn.text(-3)); } },
  { name: "an ignored import() of a variable (a package left out) rejects as a missing module", run: function () { nn.check(nn.text(-4) === "Cannot find module '@opentelemetry/api'", nn.text(-4)); } },
  { name: "ignored import()s of a template, a concatenation and a parenthesized name reject as missing modules", run: function () {
    nn.check(nn.text(-5) === "Cannot find module '@opentelemetry/api/x.js'|Cannot find module '@opentelemetry/api-18'|Cannot find module '@opentelemetry/api'", nn.text(-5));
  } },
];
`);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// the build's hermesc when an Android build has downloaded it (android/scripts/js-engines.mjs ensureHermes)
const HERMESC = path.join(process.env.NN_CACHE_DIR ?? path.join(os.homedir(), '.next-native/cache/android'), `hermes-${HERMES.version}`,
  'hermesc/package/hermesc', os.platform() === 'darwin' ? 'osx-bin' : 'linux64-bin', 'hermesc');

test('the Android islands bundle compiles with hermesc (async generators, context imports)', { skip: !fs.existsSync(HERMESC) && 'no cached hermesc' }, async () => {
  const dir = tempProject(APP);
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release', platform: 'android' });
  assert.ok(r.ok, r.error);
  const files = [outFile, ...(r.chunks ?? []).map((c) => path.join(dir, 'out', c.file))];
  for (const f of files) {
    const h = spawnSync(HERMESC, ['-emit-binary', '-O', '-g1', '-Xes6-block-scoping', '-Xasync-generators', '-out', path.join(tmp, 'x.hbc'), f], { encoding: 'utf8' });
    assert.equal(h.status, 0, `${path.relative(dir, f)}: ${h.stderr.slice(0, 600)}`);
  }
});

test('client-reference manifests: only clientModules and entryCSSFiles are cut from the file, as evaluating it gives them', () => {
  const route = (r: string, mods: Record<string, unknown>) => `globalThis.__RSC_MANIFEST[${JSON.stringify(r)}] = ${JSON.stringify({
    moduleLoading: { prefix: '' }, clientModules: mods,
    // the part never read: 309 MB of a shadcn/ui route's 319 MB manifest (strings with braces and escaped quotes too)
    ssrModuleMapping: { 1: { '*': { id: 'x', name: '}"{', chunks: ['a\\"}'] } } }, entryCSSFiles: { '[project]/app/layout': [{ path: 'static/chunks/a.css', inlined: false }] },
  })};\n`;
  const file = 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n' +
    route('/(app)/docs/[[...slug]]/page', { '[project]/app/x.tsx <module evaluation>': { id: 12, name: '*', chunks: ['c{"}.js'] } }) + route('/a"b/page', {});
  const sliced = manifestsOf(Buffer.from(file));
  const g: { __RSC_MANIFEST?: Record<string, { clientModules: unknown; entryCSSFiles?: unknown }> } = {};
  new Function('globalThis', file)(g);
  assert.deepEqual(sliced, Object.entries(g.__RSC_MANIFEST!).map(([r, m]) => ({ route: r, clientModules: m.clientModules, entryCSSFiles: m.entryCSSFiles })));
  assert.equal(sliced.length, 2);
  assert.deepEqual(manifestsOf(Buffer.from('self.__RSC_MANIFEST = 1;')), [], 'a file without manifest statements has none');
});

// Next 16.5's Turbopack form (build and dev), as written by `next build` / `next dev` of examples/shop and
const COMPACT_HELPERS = 'const r = (...a) => { const parts = []; for (let i = 0; i < a.length; i += 2) parts.push(s.slice(a[i], a[i] + a[i + 1])); return parts.length === 1 ? parts[0] : [].concat(...parts); };\n';
const COMPACT_ENTRY = 'const e = (id, chunks, async = false) => ({ id, name: "*", chunks, async }), n = (id, chunks, async) => ({ "*": e(id, chunks, async) });\n';
const compact = (route: string, body: string, decls = '') => `(() => {\n${decls}${COMPACT_ENTRY}${body}(globalThis.__RSC_MANIFEST ??= {})[${JSON.stringify(route)}] = m;\n})();\n`;
const COMPACT_FILE = compact('/search/page',
  'const m = {"moduleLoading":{"prefix":""},"clientModules":{"[project]/node_modules/next/dist/client/app-dir/link.js":e(22016,l[0]),"[project]/app/a\\"}{.tsx":e(6586,l[3],true),"[project]/app/b.tsx":e(7,r(1,2,4,1))},'
  + '"ssrModuleMapping":{"22016":n(38246,l[1]),"6586":n(72413,r(0,1))},"edgeSSRModuleMapping":{},"rscModuleMapping":{},"edgeRscModuleMapping":{},'
  + '"entryCSSFiles":{"[project]/app/layout":l[2],"[project]/app/search/page":[]},"entryJSFiles":{"[project]/app/layout":l[0],"[project]/app/search/page":r(4,1)}};\n',
  'const p0 = "/_next/static/chunks/", p1 = "server/chunks/ssr/", p2 = "static/chunks/";\n'
  + 'const s = [p0+"3-tnf.js",p0+"3dc.js",p1+"[root-of-the-server]__1st._.js",p2+"393s.css",p2+"3-tnf.js"];\n'
  + COMPACT_HELPERS + 'const l = [r(0,2),r(2,1),[{"path":s[3],"inlined":false}],r(0,1,4,1)];\n')
  // a dev build's named ids, a route without client modules (route handler), no prefix / chunk tables
  + compact('/about/page', 'const m = {"clientModules":{"[project]/app/x.tsx":e("[project]/app/x.tsx [app-client] (ecmascript)",[])},"entryCSSFiles":{}};\n')
  + compact('/api/products/route', 'const m = {"moduleLoading":{"prefix":""},"clientModules":{},"ssrModuleMapping":{},"entryCSSFiles":{},"entryJSFiles":{}};\n');

test('client-reference manifests in Next 16.5\'s compact form: read without running them, as evaluating them gives', () => {
  const g: { __RSC_MANIFEST?: Record<string, { clientModules: unknown; entryCSSFiles?: unknown; entryJSFiles?: unknown }> } = {};
  new Function('globalThis', COMPACT_FILE)(g);
  const want = (js: boolean) => Object.entries(g.__RSC_MANIFEST!).map(([route, m]) => ({ route, clientModules: m.clientModules, entryCSSFiles: m.entryCSSFiles, ...(js ? { entryJSFiles: m.entryJSFiles } : {}) }))
    .map((m) => JSON.parse(JSON.stringify(m)));
  assert.deepEqual(manifestsOf(Buffer.from(COMPACT_FILE), { js: true }), want(true));
  assert.deepEqual(manifestsOf(Buffer.from(COMPACT_FILE)), want(false));
  assert.equal(manifestsOf(Buffer.from(COMPACT_FILE))[0].clientModules['[project]/app/b.tsx'].id, 7);
  // never run: any other code, an unknown helper or a call of a non-helper is an error naming the form, not an empty map
  for (const bad of [
    COMPACT_FILE.replace('const p0 = ', 'const p0 = require("fs"), q = '),
    COMPACT_FILE.replace('parts.length === 1', 'parts.length == 1'),
    COMPACT_FILE.replace('e(7,r(1,2,4,1))', 'e(7,s(1))'),
    COMPACT_FILE.replace('(globalThis.__RSC_MANIFEST ??= {})["/about/page"] = m;', '(globalThis.__RSC_MANIFEST ??= {})["/about/page"] = m2;'),
  ]) assert.throws(() => manifestsOf(Buffer.from(bad)), ManifestFormError);
});

// What else Turbopack 16.5's writer emits (next.js crates/next-core/src/next_manifests/{client_reference_manifest,
// chunk_tables}.rs): `,!0)` for an async client module (@react-pdf/renderer's yoga-layout has a top-level await: `next
// build` failed, broken-libs-fix), the runtime deployment id lines (Vercel's builds: experimental.runtimeServerDeploymentId),
// merged chunks `[s[url],r(…),[sizes]]` (turbopackChunking.generateComponentChunks) and inlined CSS `"content":s[i]`.
const DPL = 'const q = `?dpl=${process.env.NEXT_DEPLOYMENT_ID}`, d = new Map();\n'
  + 'for (const v of Object.values(m.clientModules)) { let c = d.get(v.chunks); if (!c) d.set(v.chunks, c = v.chunks.map((x) => typeof x === \'string\' ? x + q : [x[0] + q, x[1], x[2]])); v.chunks = c; }\n';
const FORMS_FILE = compact('/p/react-pdf-renderer/page',
  'const m = {"moduleLoading":{"prefix":"","crossOrigin":"anonymous"},"clientModules":{"[project]/components/react-pdf-renderer.tsx":e(742703,[s[0],s[3]],!0),"[project]/app/x.tsx":e(5,[[s[1],r(0,2),[120,7]],s[2]]),"[project]/app/y.tsx":e(6,[s[0]],!1)},'
  + '"ssrModuleMapping":{"742703":n(929365,[s[1]],!0),"5":{"*":e(9,[]),"Named":e(10,[],!0)}},"edgeSSRModuleMapping":{},"rscModuleMapping":{},"edgeRscModuleMapping":{},'
  + '"entryCSSFiles":{"[project]/app/layout":[{"path":s[4],"inlined":true,"content":s[5]}]},"entryJSFiles":{"[project]/app/layout":[s[0]]}};\n' + DPL,
  'const p0 = "/_next/static/chunks/";\nconst s = [p0+"a.js",p0+"b.js",p0+"c.js",p0+"d.js","static/chunks/e.css","body{color:red}"];\n' + COMPACT_HELPERS);

test('client-reference manifests: the async flag (!0), the runtime deployment id, merged chunks and inlined CSS read as evaluating them gives', () => {
  const was = process.env.NEXT_DEPLOYMENT_ID;
  process.env.NEXT_DEPLOYMENT_ID = 'dpl_test';
  try {
    const g: { __RSC_MANIFEST?: Record<string, { clientModules: unknown; entryCSSFiles?: unknown; entryJSFiles?: unknown }> } = {};
    new Function('globalThis', 'process', FORMS_FILE)(g, process);
    const want = Object.entries(g.__RSC_MANIFEST!).map(([route, m]) => JSON.parse(JSON.stringify({ route, clientModules: m.clientModules, entryCSSFiles: m.entryCSSFiles, entryJSFiles: m.entryJSFiles })));
    const got = manifestsOf(Buffer.from(FORMS_FILE), { js: true });
    assert.deepEqual(JSON.parse(JSON.stringify(got)), want);
    const pdf = got[0].clientModules['[project]/components/react-pdf-renderer.tsx'] as unknown as { async: boolean; chunks: string[] };
    assert.equal(pdf.async, true);
    assert.deepEqual(pdf.chunks, ['/_next/static/chunks/a.js?dpl=dpl_test', '/_next/static/chunks/d.js?dpl=dpl_test']);
    // without the deployment id lines: the same, chunk URLs as written
    const plain = manifestsOf(Buffer.from(FORMS_FILE.replace(DPL, '')))[0].clientModules['[project]/app/x.tsx'] as unknown as { chunks: unknown[] };
    assert.deepEqual(plain.chunks, [['/_next/static/chunks/b.js', ['/_next/static/chunks/a.js', '/_next/static/chunks/b.js'], [120, 7]], '/_next/static/chunks/c.js']);
  } finally {
    if (was === undefined) delete process.env.NEXT_DEPLOYMENT_ID; else process.env.NEXT_DEPLOYMENT_ID = was;
  }
  // webpack's form (`]={…}`) with a value that is not JSON: read by the same grammar
  const webpack = 'globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});globalThis.__RSC_MANIFEST["/p/page"]={"clientModules":{"/abs/app/x.tsx":{"id":1,"name":"*","chunks":[],"async":!0}},"entryCSSFiles":{}};';
  assert.equal((manifestsOf(Buffer.from(webpack))[0].clientModules['/abs/app/x.tsx'] as unknown as { async: boolean }).async, true);
  // still never run: any other statement, a deployment id line changed, `!` of anything but 0 / 1, or a webpack value
  // outside the grammar is an error naming the form
  for (const bad of [
    FORMS_FILE.replace(DPL, DPL.replace('x + q', 'x + q + require("fs")')),
    FORMS_FILE.replace(DPL, 'process.exit(1);\n'),
    FORMS_FILE.replace(DPL, DPL.split('\n')[1] + '\n'), // the loop without its `const q`
    FORMS_FILE.replace('e(6,[s[0]],!1)', 'e(6,[s[0]],!2)'),
    webpack.replace('!0', '(() => 1)()'),
    // statements where m can still change (skeptic: node:vm gives ?dpl= chunks / {}, the reader returned the clientModules as
    // written): the deployment id lines after the assignment, a statement on the rest of the `const m` line or of the
    // assignment line, anything after the IIFE
    FORMS_FILE.replace(DPL, '').replace('] = m;\n', '] = m;\n' + DPL),
    FORMS_FILE.replace('[s[0]]}};\n', '[s[0]]}}; m.clientModules = {};\n'),
    FORMS_FILE.replace('[s[0]]}};\n', '[s[0]]}}, z = 1;\n'),
    FORMS_FILE.replace('] = m;\n', '] = m; m.clientModules = {};\n'),
    FORMS_FILE + 'globalThis.__RSC_MANIFEST["/p/react-pdf-renderer/page"].clientModules = {};\n',
    COMPACT_FILE.replace('["/api/products/route"] = m;', '["/api/products/route"] = m; m.clientModules = {"a": 1};'),
    COMPACT_FILE.replace('["/search/page"] = m;', '["/search/page"] = m; m.clientModules = {};'),
  ]) assert.throws(() => manifestsOf(Buffer.from(bad)), ManifestFormError);
});

test('tsconfig paths apply to modules the tsconfig excludes, as in Next (intentui\'s generated __registry__)', async () => {
  const dir = tempProject({
    'package.json': '{"name":"excluded-paths","private":true}',
    'next.config.mjs': 'export default { turbopack: { root: import.meta.dirname } };',
    'tsconfig.json': '{\n  "compilerOptions": { "jsx": "react-jsx", "paths": { "@/*": ["./src/*"], "#site/content": ["./.source/server"] } },\n  "include": ["**/*.ts", "**/*.tsx"],\n  "exclude": ["node_modules", "__registry__"],\n}\n',
    'src/components/ui/area-chart.tsx': 'export default function AreaChart() { return <p>AREA-CHART</p>; }\n',
    'src/components/ui/bar-chart.tsx': 'export default function BarChart() { return <p>BAR-CHART</p>; }\n',
    '.source/server.ts': 'export const docs = ["SOURCE-DOC"];\n',
    // generated, excluded from type checking: imports by alias, with and without the extension
    '__registry__/generated.ts': 'import * as React from "react";\nimport { docs } from "#site/content";\nexport const Index = { area: React.lazy(() => import("@/components/ui/area-chart.tsx")), bar: React.lazy(() => import("@/components/ui/bar-chart")), docs };\n',
    'src/app/preview.tsx': '"use client";\nimport { Suspense } from "react";\nimport { Index } from "../../__registry__/generated";\nexport default function Preview({ name }: { name: "area" | "bar" }) { const C = Index[name]; return <Suspense fallback={<p>{Index.docs[0]}</p>}><C /></Suspense>; }\n',
  });
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out', 'islands.js'), mode: 'release', loading: 'lazy' });
  assert.ok(r.ok, r.error);
  const text = [path.join(dir, 'out', 'islands.js'), ...(r.chunks ?? []).map((c) => path.join(dir, 'out', c.file))].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  for (const s of ['AREA-CHART', 'BAR-CHART', 'SOURCE-DOC']) assert.ok(text.includes(s), s);
});

// The app's `include`: with its own folders alone (base-ui-docs/docs: "src") no file directly in the project is the tsconfig's;
// Next asks as from the app whatever it says
for (const [src, include] of [['', '["**/*.ts", "**/*.tsx", "../compositions"]'], ['src/', '["src/**/*.ts", "src/**/*.tsx"]'],
  ['src/', '["src", "../compositions"]'], ['', '["app"]']])
test(`a sibling workspace folder's import of a package goes through the app's tsconfig paths, as in Next (chakra-ui.com's ../compositions: two copies of @chakra-ui/react): ${src}app, include ${include}`, async () => {
  const root = fs.realpathSync(tempProject({
    'package.json': '{"name":"paths-monorepo","private":true}',
    'packages/kit/package.json': '{"name":"@acme/kit","exports":{".":"./dist/index.js","./extra":"./dist/extra.js"}}',
    'packages/kit/src/index.ts': 'export const kit = "KIT-SRC";\n',
    'packages/kit/dist/index.js': 'export const kit = "KIT-DIST";\n',
    'packages/kit/dist/extra.js': 'export const extra = "KIT-EXTRA";\n',
    'apps/compositions/package.json': '{"name":"compositions","private":true}',
    // its own tsconfig knows no @acme/kit path
    'apps/compositions/tsconfig.json': '{ "compilerOptions": { "jsx": "react-jsx", "paths": { "compositions/*": ["./src/*"] } }, "include": ["**/*.ts", "**/*.tsx"] }',
    'apps/compositions/src/toaster.tsx': '"use client";\nimport { kit } from "@acme/kit";\nimport { extra } from "@acme/kit/extra";\nexport const Toaster = () => <p>{kit}{extra}</p>;\n',
    'apps/www/package.json': '{"name":"www","private":true}',
    'apps/www/next.config.mjs': 'import path from "node:path";\nexport default { turbopack: { root: path.resolve(import.meta.dirname, "../..") } };',
    'apps/www/tsconfig.json': `{ "compilerOptions": { "jsx": "react-jsx", "baseUrl": ".", "paths": { "@acme/kit": ["../../packages/kit/src"], "compositions/*": ["../compositions/src/*"] } }, "include": ${include} }`,
    [`apps/www/${src}app/provider.tsx`]: '"use client";\nimport { kit } from "@acme/kit";\nimport { Toaster } from "compositions/toaster";\nexport default function Provider() { return <div title={kit}><Toaster /></div>; }\n',
    [`apps/www/${src}app/web.tsx`]: '"use client";\n"use web";\nimport { kit } from "@acme/kit";\nimport { Toaster } from "compositions/toaster";\nexport default function Web() { return <div title={kit}><Toaster /></div>; }\n',
  }));
  for (const app of ['www', 'compositions']) {
    fs.mkdirSync(path.join(root, 'apps', app, 'node_modules/@acme'), { recursive: true });
    fs.symlinkSync('../../../../packages/kit', path.join(root, 'apps', app, 'node_modules/@acme/kit'));
  }
  const dir = path.join(root, 'apps/www');
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode: 'release' });
  assert.ok(r.ok, r.error);
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'web'), mode: 'release', modules: r.web, css: '' });
  for (const [what, text] of [['native', bundleText(path.join(dir, 'out/islands.js'))], ['web', webPage(path.join(dir, 'web'))]]) {
    assert.ok(text.includes('KIT-SRC') && text.includes('KIT-EXTRA'), `${what}: the source, and the subpath no path names from the package`);
    assert.ok(!text.includes('KIT-DIST'), `${what}: one copy of @acme/kit`); // MAIN: both (a provider's context missing in the other copy)
  }
});

test('an explicit tsconfig baseUrl resolves bare specifiers in its folder when no package has the name, as in Next (chakra-ui.com\'s ".velite")', async () => {
  const dir = tempProject({
    'package.json': '{"name":"base-url","private":true}',
    'next.config.mjs': 'export default { turbopack: { root: import.meta.dirname } };',
    'tsconfig.json': '{ "compilerOptions": { "jsx": "react-jsx", "baseUrl": ".", "paths": { "@/*": ["./*"] } } }',
    '.velite/index.js': 'export const docs = ["VELITE-DOC"];\n',
    'lib/search.ts': 'import { docs } from ".velite";\nimport { title } from "lib/title";\nexport const found = docs[0] + ":" + title;\n',
    'lib/title.ts': 'export const title = "BASEURL-TITLE";\n',
    'app/search.tsx': '"use client";\nimport { found } from "@/lib/search";\nimport { useState } from "react";\nexport default function Search() { const [s] = useState(found); return <p>{s}</p>; }\n',
    'app/page.tsx': 'import Search from "./search";\nexport default function Page() { return <Search />; }\n',
  });
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out', 'islands.js'), mode: 'release' });
  assert.ok(r.ok, r.error); // MAIN: UNRESOLVED_IMPORT ".velite"
  const text = [path.join(dir, 'out', 'islands.js'), ...(r.chunks ?? []).map((c) => path.join(dir, 'out', c.file))].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  for (const x of ['VELITE-DOC', 'BASEURL-TITLE']) assert.ok(text.includes(x), x);
});

test('the sloppy-globals filter reads a module of comments without a directive in linear time (webpack eval-devtool output: tailadmin\'s @react-jvectormap/core)', () => {
  // the directive test still holds
  for (const [code, strict] of [['"use strict"; x', true], ['/* a */\n// b\n  \'use strict\';', true], ['/** doc **/ "use strict"', true], ['/* a ** b */"use strict"', true],
    ['/* a *//* b */\n"use strict"', true], ['/* a */ x = 1; "use strict"', false], ['/* unclosed', false]] as const) assert.equal(STRICT.test(code), strict, code);
  // webpack's eval devtool: a header comment, then `/***/` and `/*!*** … ***!*/` markers, no directive. The lazy comment
  // pattern backtracked through every later `*/` (2^n: 12 pairs 0.3 s, 16 pairs > 60 s; the module has hundreds): run in a
  // child with a deadline, so the check fails instead of hanging
  const dir = tempProject({ 'vendor/eval.js': '/*\n * ATTENTION: The "eval" devtool has been used\n */\n' + '/***/ /*!*** ./src/m.js ***!*/\n'.repeat(40) + 'module.exports = { v: 1 };\n',
    'entry.mjs': 'import m from "./vendor/eval.js";\nexport const v = m.v;\n' });
  const code = `import { rolldown } from 'rolldown'; import { sloppyGlobals } from ${JSON.stringify(path.resolve(here, '../sloppy-cjs.ts'))};
    await (await rolldown({ input: ${JSON.stringify(path.join(dir, 'entry.mjs'))}, plugins: [sloppyGlobals()] })).write({ file: ${JSON.stringify(path.join(dir, 'out.mjs'))}, format: 'esm' }); console.log('built');`;
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', code], { cwd: path.resolve(here, '../../..'), encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.signal, null, 'the build did not finish in 60 s (the directive test backtracks)');
  assert.match(r.stdout, /built/, r.stderr);
});

test('a sloppy-mode CommonJS module\'s implicit globals work in the strict web islands chunks, as in Next (intentui\'s ntcjs)', async () => {
  // ntcjs' shape: assignments to names declared nowhere (`ndf2 = 0;`), which create globals in sloppy mode only
  assert.deepEqual(implicitGlobals('var a = 0; ndf2 = 0; ndf = 0; for (k in o) {} n++; function f(p) { p = 1; var q; q = 2; } try {} catch (e) { e = 1; } module.exports = {};'), ['k', 'n', 'ndf', 'ndf2']);
  assert.deepEqual(implicitGlobals('const { a, b: [c] } = o; a = 1; c = 2; exports.x = 1;'), []);
  const NTC = 'var ntc = {\n  name: function (c) {\n    var ndf1 = 0;\n    ndf2 = 0;\n    ndf = 0;\n    for (var i = 0; i < 3; i++) { ndf2 = i * 2; ndf = ndf1 + ndf2; }\n    return c + ":" + ndf;\n  }\n};\nmodule.exports = ntc;\n';
  const dir = tempProject({
    'package.json': '{"name":"sloppy-cjs","private":true}',
    'next-native.config.json': '{}',
    'next.config.mjs': 'export default { turbopack: { root: import.meta.dirname } };',
    'vendor/ntc.js': NTC,
    'entry.mjs': 'import ntc from "./vendor/ntc.js";\nexport const named = ntc.name("#0D6DFD");\n',
    'app/swatch.tsx': '"use client";\n"use web";\nimport ntc from "../vendor/ntc.js";\nexport default function Swatch() { return <p>{ntc.name("#0D6DFD")}</p>; }\n',
    'app/page.tsx': 'import Swatch from "./swatch";\nexport default function Page() { return <Swatch />; }\n',
  });
  // an ES module chunk is strict, as the web islands page's: the module runs with the plugin and throws without it
  // (without first: with the plugin the module creates the globals in this process)
  for (const [plugins, ok] of [[[], false], [[sloppyGlobals()], true]] as const) {
    const out = path.join(dir, `esm-${ok}.mjs`);
    await (await rolldown({ input: path.join(dir, 'entry.mjs'), plugins: [...plugins] })).write({ file: out, format: 'esm' });
    const run = import(out).then((m) => m.named);
    if (ok) assert.equal(await run, '#0D6DFD:4'); else await assert.rejects(run, /ndf2 is not defined/);
  }
  delete (globalThis as Record<string, unknown>).ndf2; delete (globalThis as Record<string, unknown>).ndf;
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/swatch.tsx']);
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'release', modules: r.web, css: '' });
  assert.match(webPage(path.join(dir, 'out')), /[`"']ndf2[`"']\s*in\s*globalThis/, 'the web islands build declares the module\'s implicit globals');
});

test('static image imports in client code are Next\'s image objects over the file Next emitted (form-builder\'s sponsors and hero video)', async () => {
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="12"><rect width="24" height="12"/></svg>';
  const dir = tempProject({
    'package.json': '{"name":"static-images","private":true}',
    'next-native.config.json': '{}',
    'next.config.mjs': 'export default { turbopack: { root: import.meta.dirname } };',
    'tsconfig.json': '{ "compilerOptions": { "jsx": "react-jsx", "paths": { "@/*": ["./*"] } } }',
    'assets/mark.svg': SVG,
    // webpack / Turbopack write static/media/<name>.<hash>.<ext>; another file with the stem but other bytes is not it
    '.next/static/media/mark.0a1b2c3d.svg': SVG,
    '.next/static/media/logo.zzzzzzzz.png': 'not the logo',
    'app/logo.tsx': '"use client";\nimport logo from "@/assets/logo.png";\nimport mark from "../assets/mark.svg";\nimport photo from "../assets/photo.png";\nexport default function Logo() { return <p>{JSON.stringify([logo, mark, photo])}</p>; }\n',
    'app/hero.tsx': '"use client";\n"use web";\nimport logo from "@/assets/logo.png";\nexport default function Hero() { return <img src={logo.src} width={logo.width} height={logo.height} alt="" />; }\n',
    'app/page.tsx': 'import Logo from "./logo";\nimport Hero from "./hero";\nexport default function Page() { return <><Logo /><Hero /></>; }\n',
  });
  fs.writeFileSync(path.join(dir, 'assets/logo.png'), PNG);
  fs.writeFileSync(path.join(dir, 'assets/photo.png'), PNG); // not emitted (next dev compiles lazily): a data: URL
  fs.writeFileSync(path.join(dir, '.next/static/media/logo.9f8e7d6c.png'), PNG);
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode: 'release' });
  assert.ok(r.ok, r.error); // MAIN: UNLOADABLE_DEPENDENCY "stream did not contain valid UTF-8"
  const text = [path.join(dir, 'out/islands.js'), ...(r.chunks ?? []).map((c) => path.join(dir, 'out', c.file))].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const q = '["\'`]?';
  assert.match(text, new RegExp(`${q}src${q}:\\s*${q}/_next/static/media/logo\\.9f8e7d6c\\.png${q},\\s*${q}height${q}:\\s*1,\\s*${q}width${q}:\\s*1\\b`));
  assert.match(text, new RegExp(`${q}src${q}:\\s*${q}/_next/static/media/mark\\.0a1b2c3d\\.svg${q},\\s*${q}height${q}:\\s*12,\\s*${q}width${q}:\\s*24\\b`));
  assert.ok(text.includes('data:image/png;base64,' + PNG.toString('base64')), 'a file Next did not emit is inlined');
  assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/hero.tsx']);
  let images: string[] = [];
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'release', modules: r.web, css: '',
    onReleaseChunks: (chunks) => { images = referencedStaticImages(dir, chunks); } });
  assert.deepEqual(images, ['_next/static/media/logo.9f8e7d6c.png']);
  assert.ok(webPage(path.join(dir, 'out')).includes('/_next/static/media/logo.9f8e7d6c.png'), 'the web islands build too');
});

test('next-view-transitions and nextjs-toploader are native shims: the layout they wrap is no whole-page web island (form-builder)', async () => {
  const dir = tempProject({
    'package.json': '{"name":"vt-shims","private":true}',
    'next-native.config.json': '{}',
    'next.config.mjs': 'export default { turbopack: { root: import.meta.dirname } };',
    'app/shell.tsx': `"use client";
import { ViewTransitions, Link, useTransitionRouter } from "next-view-transitions";
import NextTopLoader, { useTopLoader } from "nextjs-toploader";
import { useRouter } from "nextjs-toploader/app";
export default function Shell() {
  const router = useTransitionRouter(); const loader = useTopLoader(); const appRouter = useRouter();
  return <ViewTransitions><NextTopLoader color="#000" /><p>{["VT-CHILD", typeof router.push, typeof loader.start, typeof Link, typeof appRouter.push, typeof appRouter.replace].join(":")}</p></ViewTransitions>;
}
`,
    'app/page.tsx': 'import Shell from "./shell";\nexport default function Page() { return <Shell />; }\n',
  });
  // the packages as published: client modules that use the DOM (the scan made the layout one web island on MAIN)
  fs.rmSync(path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'node_modules'));
  for (const n of fs.readdirSync(path.join(REPO, 'node_modules'))) fs.symlinkSync(path.join(REPO, 'node_modules', n), path.join(dir, 'node_modules', n));
  const pkg = (name: string, files: Record<string, string>) => {
    for (const [f, src] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, 'node_modules', name, f)), { recursive: true }); fs.writeFileSync(path.join(dir, 'node_modules', name, f), src); }
  };
  pkg('next-view-transitions', { 'package.json': '{"name":"next-view-transitions","type":"module","exports":"./dist/index.js"}',
    'dist/index.js': '"use client";\nexport function ViewTransitions({ children }) { document.startViewTransition(() => {}); return children; }\nexport const Link = () => null; export const useTransitionRouter = () => ({});\n' });
  pkg('nextjs-toploader', { 'package.json': '{"name":"nextjs-toploader","main":"dist/index.js","exports":{".":"./dist/index.js","./app":"./dist/app.js"}}',
    'dist/index.js': '"use client";\nexports.default = function T() { document.querySelectorAll("a"); return null; }; exports.useTopLoader = () => ({});\n',
    // 3.9.17's app.js: Next's router whose push / replace start nprogress (a DOM bar) first; app.d.ts exports useRouter
    'dist/app.js': '"use client";\nvar nav = require("next/navigation");\nexports.useRouter = function useRouter() { var r = nav.useRouter(); return Object.assign({}, r, { push: function (h, o) { document.body.appendChild(document.createElement("div")); r.push(h, o); } }); };\n' });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), [], 'no web island');
  fs.writeFileSync(path.join(dir, 'scenario.js'), `globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/shell.tsx", "default", "{}", 1); } },
  { name: "the provider renders its children; the router and loader actions exist", run: function () { nn.check(nn.text(-1) === "VT-CHILD:function:function:function:function:function", nn.text(-1)); } },
];
`);
  const sc = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(sc.ok, sc.output);
});

test('a WOFF 1 font becomes the sfnt it wraps for Android (create-next-app\'s GeistVF.woff: "maybe invalid font data")', async () => {
  const { woffToSfnt } = await import('../bundle.ts');
  const zlib = await import('node:zlib');
  // an sfnt of three tables (lengths 5, 8 and 300 bytes: padding and a compressible one), then WOFF as the spec packs it
  const bodies: [string, Buffer][] = [['cmap', Buffer.from('abcde')], ['glyf', Buffer.from('01234567')], ['head', Buffer.alloc(300, 7)]];
  const n = bodies.length, log = Math.floor(Math.log2(n));
  const sfntHead = Buffer.alloc(12 + n * 16);
  sfntHead.writeUInt32BE(0x00010000, 0); sfntHead.writeUInt16BE(n, 4); sfntHead.writeUInt16BE(2 ** log * 16, 6); sfntHead.writeUInt16BE(log, 8); sfntHead.writeUInt16BE(n * 16 - 2 ** log * 16, 10);
  const sfntParts: Buffer[] = [sfntHead]; let at = sfntHead.length;
  const woffDir = Buffer.alloc(n * 20); const woffParts: Buffer[] = []; let wat = 44 + n * 20;
  bodies.forEach(([tag, body], i) => {
    sfntHead.write(tag, 12 + i * 16, 'latin1'); sfntHead.writeUInt32BE(1000 + i, 16 + i * 16); sfntHead.writeUInt32BE(at, 20 + i * 16); sfntHead.writeUInt32BE(body.length, 24 + i * 16);
    const pad = Buffer.alloc((4 - (body.length % 4)) % 4); sfntParts.push(body, pad); at += body.length + pad.length;
    const z = zlib.deflateSync(body); const stored = z.length < body.length ? z : body;
    woffDir.write(tag, i * 20, 'latin1'); woffDir.writeUInt32BE(wat, i * 20 + 4); woffDir.writeUInt32BE(stored.length, i * 20 + 8); woffDir.writeUInt32BE(body.length, i * 20 + 12); woffDir.writeUInt32BE(1000 + i, i * 20 + 16);
    const wpad = Buffer.alloc((4 - (stored.length % 4)) % 4); woffParts.push(stored, wpad); wat += stored.length + wpad.length;
  });
  const sfnt = Buffer.concat(sfntParts);
  const woffHead = Buffer.alloc(44); woffHead.write('wOFF', 0, 'latin1'); woffHead.writeUInt32BE(0x00010000, 4); woffHead.writeUInt32BE(wat, 8); woffHead.writeUInt16BE(n, 12); woffHead.writeUInt32BE(sfnt.length, 16);
  assert.ok(woffParts.some((p, i) => i % 2 === 0 && p.length < bodies[i / 2][1].length), 'one table is stored compressed');
  assert.deepEqual(woffToSfnt(Buffer.concat([woffHead, woffDir, ...woffParts])), sfnt);
  assert.throws(() => woffToSfnt(Buffer.from('wOF2' + '\0'.repeat(60))), /not a WOFF file/);
});

// glimm as published: one 'use client' chunk with the provider (its context; a WebGL <canvas> made at the first sweep) and
// GlimmScope; useGlimm throws outside the provider, as glimm's does
function fakeGlimm(dir: string): void {
  fs.rmSync(path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'node_modules'));
  for (const n of fs.readdirSync(path.join(REPO, 'node_modules'))) fs.symlinkSync(path.join(REPO, 'node_modules', n), path.join(dir, 'node_modules', n));
  const files: Record<string, string> = { 'package.json': '{"name":"glimm","type":"module","exports":{"./next":"./dist/next.js"}}',
    'dist/chunk-ABC123.js': '"use client";\nimport { createContext, createElement, useContext } from "react";\nconst Ctx = createContext(null);\nexport function GlimmProvider({ children }) { return createElement(Ctx.Provider, { value: { sweep: () => document.createElement("canvas").getContext("webgl2"), real: "glimm-real-provider" } }, children); }\nexport function useGlimm() { const c = useContext(Ctx); if (!c) throw new Error("useGlimm must be used inside <GlimmProvider>"); return c; }\nexport function GlimmScope({ children }) { const c = document.createElement("canvas"); c.getContext("webgl2"); return createElement("div", null, children); }\n',
    'dist/next.js': '"use client";\nimport { createElement } from "react";\nimport { useGlimm } from "./chunk-ABC123.js";\nexport { GlimmProvider, GlimmScope, useGlimm } from "./chunk-ABC123.js";\nexport function TransitionLink({ href, children }) { const { sweep } = useGlimm(); return createElement("a", { href, onClick: () => sweep(() => href) }, children); }\nexport const InterceptLinks = () => { document.addEventListener("click", () => {}); return null; };\nexport function useTransitionRouter() { const { sweep } = useGlimm(); return { push: (h) => sweep(() => h) }; }\n' };
  for (const [f, src] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, 'node_modules/glimm', f)), { recursive: true }); fs.writeFileSync(path.join(dir, 'node_modules/glimm', f), src); }
}

test('glimm\'s adapters are a native shim (the provider around the root layout\'s children, links, router), GlimmScope keeps the real package in a web island (ui-libs-check)', async () => {
  const dir = tempProject({
    'package.json': '{"name":"glimm-shim","private":true}',
    'next-native.config.json': '{}',
    'next.config.mjs': 'export default { turbopack: { root: import.meta.dirname } };',
    'app/shell.tsx': `"use client";
import { useEffect, useState } from "react";
import { GlimmProvider, InterceptLinks, TransitionLink, useGlimm, useTransitionRouter, type SweepOptions } from "glimm/next";
function Inner() {
  const { sweep } = useGlimm(); const router = useTransitionRouter(); const [step, setStep] = useState("before");
  useEffect(() => { sweep(() => setStep("navigated"), { onComplete: () => setStep((s) => s + "+done") } as SweepOptions); }, [sweep]);
  return <p>{["GLIMM", step, typeof router.push, typeof TransitionLink].join(":")}</p>;
}
export default function Shell() { return <GlimmProvider palette="prism"><InterceptLinks /><Inner /></GlimmProvider>; }
`,
    'app/scope.tsx': '"use client";\nimport { GlimmScope } from "glimm/next";\nexport default function Scope() { return <GlimmScope><p>box</p></GlimmScope>; }\n',
    'app/page.tsx': 'import Shell from "./shell";\nimport Scope from "./scope";\nexport default function Page() { return <><Shell /><Scope /></>; }\n',
  });
  fakeGlimm(dir);
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/scope.tsx'], 'only the GlimmScope file is a web island');
  fs.writeFileSync(path.join(dir, 'scenario.js'), `globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/shell.tsx", "default", "{}", 1); } },
  { name: "sweep ran the navigation at once, then onComplete; router and link (a forwardRef) exist", run: function () { nn.check(nn.text(-1) === "GLIMM:navigated+done:function:object", nn.text(-1)); } },
];
`);
  const sc = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(sc.ok, sc.output);
});

// native-shader-transitions: glimm's band is native (the Glimm module: Presentation/NNGlimmBand.swift, render/NNGlimmBand.kt).
// A TransitionLink tap, a useTransitionRouter push and an <InterceptLinks> link (native hands it over: __nnGlimmLink) cover
// first, navigate to the right route under the curtain (in a transition: native reports its commit), then reveal once
// it committed (lifting the curtain first when it is late); without the module (an older runtime) they navigate at once
test('glimm\'s TransitionLink / router / InterceptLinks: native band covers, the right route, reveal after its commit (native-shader-transitions)', async () => {
  const dir = tempProject({
    'package.json': '{"name":"glimm-band","private":true}',
    'next-native.config.json': '{}',
    'next.config.mjs': 'export default { turbopack: { root: import.meta.dirname } };',
    'app/shell.tsx': `"use client";
import { GlimmProvider, InterceptLinks, TransitionLink, useTransitionRouter } from "glimm/next";
function Go() { const router = useTransitionRouter(); return <button onClick={() => router.push("/work", { palette: "ember" })}>push work</button>; }
export default function Shell() {
  return <GlimmProvider palette="prism" sweepMs={900}><InterceptLinks /><TransitionLink href="/about" sweep={{ direction: "rtl" }}>about</TransitionLink><Go /></GlimmProvider>;
}
`,
    'app/page.tsx': 'import Shell from "./shell";\nexport default function Page() { return <Shell />; }\n',
  });
  fakeGlimm(dir);
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'no web island');
  fs.writeFileSync(path.join(dir, 'scenario.js'), `var calls = [], navs = [], missing = false, real = __nnModules.call, nav = __nn.navigate;
__nnModules.call = function (m, method, o) {
  if (m !== "Glimm") return real.apply(this, arguments);
  calls.push(method === "cover" ? "cover " + [o.direction, o.sweepMs, o.palette.d[0], o.easing.length].join(" ") : method);
  return missing ? Promise.reject(new Error("no native module Glimm")) : Promise.resolve(true);
};
__nn.navigate = function (url, o) { var p = JSON.parse(o); navs.push((p.replace ? "replace " : "") + url + (p.nav > 0 ? " (transition)" : "")); return nav(url, o); };
function last() { return calls[calls.length - 1]; }
globalThis.__scenario = [
  { name: "mount", run: function () {
    __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {}, segments: [] }), 1);
    __nnMountIsland(-1, "[project]/app/shell.tsx", "default", "{}", 1);
  } },
  { name: "TransitionLink tap: cover first", run: function () { nn.tap(nn.byText(-1, "about", "onClick")); },
    drain: function () { return navs.length === 1; } },
  { name: "covered: the link's route, in a transition; no reveal before its commit", run: function () {
    nn.check(calls.join() === "cover rtl 900 0.4942 65", "the link's sweep over the provider's: " + calls);
    nn.check(navs.join() === "/about (transition)", "navigated to /about: " + navs);
    __nnNavigationDone(1000);
  }, drain: function () { return last() === "reveal"; } },
  { name: "committed in time: revealed, the curtain never lifted early", run: function () {
    nn.check(calls.join() === "cover rtl 900 0.4942 65,reveal", "" + calls);
    calls = [];
    nn.tap(nn.byText(-1, "push work", "onClick"));
  }, drain: function () { return last() === "hide"; } },
  { name: "router.push: its options; late commit: the curtain lifts, the reveal waits", run: function () {
    nn.check(calls.join() === "cover ltr 900 0 65,hide" && navs[1] === "/work (transition)", calls + " / " + navs);
    __nnNavigationDone(1000);
  }, drain: function () { return last() === "reveal"; } },
  { name: "InterceptLinks: native hands an app link over (an external one stays native's)", run: function () {
    calls = [];
    nn.check(__nnGlimmLink(JSON.stringify({ href: "https://example.com/", replace: false, scroll: true })) === false, "external: not taken");
    nn.check(__nnGlimmLink(JSON.stringify({ href: "/docs?x=1", replace: true, scroll: true })) === true, "taken");
  }, drain: function () { return navs.length === 3; } },
  { name: "(the intercepted link navigated under the band)", run: function () {
    nn.check(navs[2] === "replace /docs?x=1 (transition)" && calls.join() === "cover ltr 900 0.4942 65", navs + " / " + calls);
    __nnNavigationDone(1000);
  }, drain: function () { return last() === "reveal"; } },
  { name: "no Glimm module: the tap navigates at once", run: function () { missing = true; calls = []; nn.tap(nn.byText(-1, "about", "onClick")); },
    drain: function () { return navs.length === 4; } },
  { name: "(navigated without a band)", run: function () { nn.check(navs[3] === "/about" && calls.join() === "cover rtl 900 0.4942 65", navs + " / " + calls); } },
];
`);
  const sc = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(sc.ok, sc.output);
});

// native-shader-transitions skeptic: an in-page anchor (a TOC entry, skip link, back-to-top) swept with the band and
// pushed instead of scrolling: glimm's defaultShouldIntercept and TransitionLink leave a link to the same pathname and
// search with a hash to the browser (`#team`, `/about#team`, `?tab=1#x` on /about?tab=1); another page's hash sweeps.
test('glimm\'s InterceptLinks / TransitionLink leave in-page anchors to native (same pathname + search with a hash)', async () => {
  const dir = tempProject({
    'package.json': '{"name":"glimm-hash","private":true}',
    'next-native.config.json': '{}',
    'next.config.mjs': 'export default { turbopack: { root: import.meta.dirname } };',
    'app/shell.tsx': `"use client";
import { GlimmProvider, InterceptLinks, TransitionLink } from "glimm/next";
export default function Shell() {
  return <GlimmProvider palette="prism" sweepMs={900}><InterceptLinks /><TransitionLink href="/about#team">team</TransitionLink>
    <TransitionLink href={{ pathname: "/about", query: { tab: "1" }, hash: "x" }}>tab</TransitionLink><TransitionLink href="/work#top">work</TransitionLink></GlimmProvider>;
}
`,
    'app/page.tsx': 'import Shell from "./shell";\nexport default function Page() { return <Shell />; }\n',
  });
  fakeGlimm(dir);
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  fs.writeFileSync(path.join(dir, 'scenario.js'), `var calls = [], navs = [], real = __nnModules.call, nav = __nn.navigate;
__nnModules.call = function (m, method, o) {
  if (m !== "Glimm") return real.apply(this, arguments);
  calls.push(method);
  return Promise.resolve(true);
};
__nn.navigate = function (url, o) { navs.push(url); return nav(url, o); };
function link(href) { return __nnGlimmLink(JSON.stringify({ href: href, replace: false, scroll: true })); }
globalThis.__scenario = [
  { name: "mount on /about", run: function () {
    __nnSetRoute(JSON.stringify({ pathname: "/about", search: "", params: {}, segments: [] }), 1);
    __nnMountIsland(-1, "[project]/app/shell.tsx", "default", "{}", 1);
  } },
  { name: "InterceptLinks: in-page anchors stay native's", run: function () {
    ["#team", "#", "/about#team", "about#team", "./about#team"].forEach(function (h) { nn.check(link(h) === false, h + " taken"); });
  } },
  { name: "TransitionLink to the same page with a hash: next/link's own navigation", run: function () { nn.tap(nn.byText(-1, "team", "onClick")); },
    drain: function () { return navs.length >= 1 || calls.length >= 1; } },
  { name: "(no band)", run: function () {
    nn.check(calls.length === 0 && navs.join() === "/about#team", "calls=" + calls.join() + " navs=" + navs.join());
    navs = [];
    __nnSetRoute(JSON.stringify({ pathname: "/about", search: "?tab=1", params: {}, segments: [] }), 1);
    nn.check(link("?tab=1#x") === false, "?tab=1#x taken");
    nn.tap(nn.byText(-1, "tab", "onClick"));
  }, drain: function () { return navs.length >= 1 || calls.length >= 1; } },
  { name: "(same search: no band)", run: function () {
    nn.check(calls.length === 0 && navs.join() === "/about?tab=1#x", "calls=" + calls.join() + " navs=" + navs.join());
    navs = [];
    nn.check(link("/about#team") === true, "another search with a hash: swept");
  }, drain: function () { return navs.length >= 1; } },
  { name: "another page's hash sweeps", run: function () {
    nn.check(calls[0] === "cover" && navs.join() === "/about#team", "calls=" + calls.join() + " navs=" + navs.join());
    __nnNavigationDone(1000);
  }, drain: function () { return calls[calls.length - 1] === "reveal"; } },
  { name: "TransitionLink to another page with a hash: the band", run: function () { calls = []; navs = []; nn.tap(nn.byText(-1, "work", "onClick")); },
    drain: function () { return navs.length >= 1; } },
  { name: "(swept)", run: function () { nn.check(calls[0] === "cover" && navs.join() === "/work#top", "calls=" + calls.join() + " navs=" + navs.join()); } },
];
`);
  const sc = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(sc.ok, sc.output);
});

// ui-libs-check skeptic: a web island that imports GlimmScope with TransitionLink (real glimm in the page) under the root
// layout's <GlimmProvider> (the native shim: its context has no id to cross) threw "useGlimm must be used inside
// <GlimmProvider>" at mount, an empty island. The shim provider is marked $nnWebProvider: the page re-creates the
// layout's provider island (the real one) around the web island (context-bridge.js shimProviderIslands).
test('a GlimmScope + TransitionLink web island under the layout\'s GlimmProvider gets the real provider re-created in the page (ui-libs-check)', async () => {
  const GLIMM = '[project]/node_modules/glimm/dist/next.js';
  const dir = tempProject({
    'package.json': '{"name":"glimm-web-provider","private":true}',
    'next-native.config.json': '{}',
    'next.config.mjs': 'export default { turbopack: { root: import.meta.dirname } };',
    'app/layout.tsx': 'import { GlimmProvider, InterceptLinks } from "glimm/next";\nexport default function RootLayout({ children }: { children: React.ReactNode }) { return <html><body><GlimmProvider palette="prism"><InterceptLinks />{children}</GlimmProvider></body></html>; }\n',
    'app/mixed/page.tsx': 'import Mixed from "../../components/mixed";\nexport default function Page() { return <Mixed />; }\n',
    'components/mixed.tsx': '"use client";\nimport { GlimmScope, TransitionLink } from "glimm/next";\nexport default function Mixed() { return <GlimmScope><TransitionLink href="/about">About</TransitionLink></GlimmScope>; }\n',
    '.next/server/app/mixed/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/mixed/page"] = {"clientModules":{'
      + `"${GLIMM}":{"id":"1"},"[project]/components/mixed.tsx":{"id":"2"}}};`,
  });
  fakeGlimm(dir);
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), ['[project]/components/mixed.tsx'], 'the GlimmScope file is the web island');
  fs.writeFileSync(path.join(dir, 'scenario.js'), `var web = function () { return nn.find(-12, function (n) { return n.tag === "nn-web"; }); };
var ctx = function () { var w = web(); return w && JSON.parse(w.props.props).$nnCtx; };
__nn.webReply = function () {};
globalThis.__scenario = [
  { name: "mount the layout's provider (the shim) with the web island in its children", run: function () {
    __nnMountIsland(-10, "${GLIMM}", "GlimmProvider", JSON.stringify({ palette: "prism", children: { $nnSlot: -11, islands: [{ at: -12, module: "[project]/components/mixed.tsx", export: "default", props: {} }] } }));
  } },
  { name: "the page re-creates the provider island around the web island", run: function () {
    var c = ctx();
    nn.check(JSON.stringify(c && c.wrap) === JSON.stringify([{ module: "${GLIMM}", export: "GlimmProvider", props: { palette: "prism" } }]), "wrap: " + JSON.stringify(c));
  } },
];
`);
  const sc = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(sc.ok, sc.output);
  // the page has the real glimm provider for that key (the one useGlimm reads there)
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'release', modules: r.web, deps: r.webDeps, css: '' });
  assert.ok(Object.keys(r.webDeps!.client).includes(GLIMM), 'the provider module is in the page (re-created)');
  assert.ok(webPage(path.join(dir, 'out')).includes('glimm-real-provider'), 'the page\'s copy is the real package');
});
