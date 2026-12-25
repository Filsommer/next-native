// next-docs-feature-audit: Next 16.4 client APIs whose docs behaviour the
// islands did not give, in JavaScriptCore with the real islands bundle. Each fails on MAIN.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands, buildWebIslands } from '../index.ts';
import { bundleText, runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-nda-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function project(name: string, files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(tmp, name + '-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const keys = Object.keys(files).filter((f) => f.startsWith('app/'));
  files['.next/server/app/page_client-reference-manifest.js'] = 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n' +
    `globalThis.__RSC_MANIFEST["/page"] = {"clientModules":{${keys.map((k, i) => `"[project]/${k}":{"id":"${i + 1}"}`).join(',')}}};`;
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

// Next's compiled web-vitals (ncc) reads `__dirname + "/"` when it loads; Next's client builds mock it as "/" (webpack's
// node.__dirname: 'mock'): MAIN threw ReferenceError, the island using useReportWebVitals rendered nothing
test('useReportWebVitals: the island renders (natively and in a web island, __dirname is mocked as in Next\'s client builds)', async () => {
  const dir = project('vitals', {
    'vendor/node_modules/web-vitals/dist/web-vitals.js': 'export function onFCP() { throw new Error("browser-paint-observer"); }',
    'app/page.tsx': `"use client";
import { useReportWebVitals } from "next/web-vitals";
import { onFCP } from "../vendor/node_modules/web-vitals/dist/web-vitals";
export default function Vitals() { onFCP(() => { throw Error("fake metric"); }); useReportWebVitals((m) => { (globalThis as any).__metrics = ((globalThis as any).__metrics || []).concat(m.name); }); return <p>{"vitals " + typeof __dirname + " " + __filename}</p>; }`,
    'app/web.tsx': `"use client";
"use web";
import { useReportWebVitals } from "next/web-vitals";
export default function W() { useReportWebVitals(() => {}); return <p>web-vitals-island</p>; }`,
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, 'web-vitals.js');
  assert.ok(s.ok, s.output);
  assert.equal(s.exceptions, 0, s.output);
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'dev', modules: r.web, css: '' });
  const web = fs.readFileSync(path.join(dir, 'out/web/islands.js'), 'utf8');
  assert.ok(web.includes('web-vitals-island'), 'the web island is in the page');
  assert.ok(!/[^\w$."']__dirname\b/.test(web.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')), 'no free __dirname left in the web islands page');
});

// useLinkStatus: Next's Link sets `pending` optimistically inside the navigation's transition, until the destination
// commits. MAIN: the shim's context had no provider, `pending` was false for good
test('useLinkStatus is pending from a Link tap until native reports the navigation done', async () => {
  const dir = project('link-status', {
    'app/page.tsx': `"use client";
import Link, { useLinkStatus } from "next/link";
function Hint() { const { pending } = useLinkStatus(); return <span>{pending ? " pending" : " idle"}</span>; }
export default function Page() {
  return <div>
    <Link href="/next">next<Hint /></Link>
    <Link href="/kept" onNavigate={(e) => e.preventDefault()}>kept<Hint /></Link>
    <Link href="/swap" replace scroll={false}>swap<Hint /></Link>
  </div>;
}`,
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, 'link-status.js');
  assert.ok(s.ok, s.output);
});

// instrumentation-client.js: Next runs it before hydration and calls its onRouterTransitionStart(url, type) at each
// router navigation. MAIN never ran it (no analytics / error tracking init natively, no hook)
test('instrumentation-client runs before the first island, onRouterTransitionStart sees push / replace / traverse; a throwing file does not stop the islands', async () => {
  const page = `"use client";
export default function Page() { return <p>{"page sees " + JSON.stringify((globalThis as any).__instr)}</p>; }`;
  const dir = project('instr', {
    'app/page.tsx': page,
    'src/instrumentation-client.ts': `(globalThis as any).__instr = ["loaded", typeof window.addEventListener];
performance.mark("app-init");
export function onRouterTransitionStart(url: string, type: "push" | "replace" | "traverse") { (globalThis as any).__instr.push(type + " " + url); }`,
  });
  fs.mkdirSync(path.join(dir, 'src/app')); // (Next reads src/ when app/ is in src; the file is found either way)
  let outFile = path.join(dir, 'out/islands.js');
  let r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  let s = runScenario(outFile, 'instrumentation-client.js');
  assert.ok(s.ok, s.output);
  const broken = project('instr-throws', { 'app/page.tsx': page, 'instrumentation-client.js': 'globalThis.__instr = ["started"]; throw new Error("tracker failed");' });
  outFile = path.join(broken, 'out/islands.js');
  r = await buildIslands({ projectDir: broken, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  s = runScenario(outFile, 'instrumentation-client-throws.js');
  assert.ok(s.ok, s.output);
  assert.match(s.output, /instrumentation-client threw while loading/);
});

// next/link, next/navigation and next/offline details the docs promise (MAIN: <Link download> navigated in the app,
// legacyBehavior nested a second `a` and dropped the child's props, ReadonlyURLSearchParams was no URLSearchParams and
// has(name, value) ignored the value, javascript: URLs went out, useOffline was false for good)
test('Link download / legacyBehavior, ReadonlyURLSearchParams, javascript: URLs, useOffline with experimental.useOffline', async () => {
  const files = {
    'app/page.tsx': `"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useOffline } from "next/offline";
export default function Page() {
  const router = useRouter(), sp = useSearchParams(), offline = useOffline();
  (globalThis as any).__probe = { router, sp };
  return <div>
    <Link href="/files/report.pdf" download="report.pdf">report</Link>
    <Link href="/nodl" download={false}>nodl</Link>
    <Link href="file:///var/mobile/Library/nn-cookies.plist" download>leak</Link>
    <Link href="/legacy" legacyBehavior><a className="btn" onClick={() => { (globalThis as any).__childClick = true; }}>legacy</a></Link>
    <p>{offline ? "offline" : "online"}</p>
  </div>;
}`,
  };
  for (const flag of [true, false]) {
    const dir = project(flag ? 'shims-offline' : 'shims', { ...files, ...(flag ? { 'next.config.mjs': 'export default { experimental: { useOffline: true } };' } : {}) });
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
    assert.ok(r.ok, r.error);
    const flagFile = path.join(dir, 'flag.js');
    fs.writeFileSync(flagFile, `globalThis.__offlineFlag = ${flag};`);
    const s = runScenario(outFile, flagFile, 'link-navigation-details.js');
    assert.ok(s.ok, s.output);
  }
});

// new URLSearchParams(useSearchParams()) (next-learn, the app-router playground): a96c8512 chained the read-only stand-in
// to URLSearchParams.prototype and the constructor then read its missing list (TypeError: the island rendered nothing)
test('new URLSearchParams(useSearchParams()) copies the read-only params', async () => {
  const dir = project('sp-copy', {
    'app/page.tsx': `"use client";
import { useSearchParams } from "next/navigation";
export default function Page() { const sp = useSearchParams(); const p = new URLSearchParams(sp); p.set("page", "1"); return <p>{p.toString()}</p>; }`,
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, 'search-params-copy.js');
  assert.ok(s.ok, s.output);
});

// pageExtensions: Next routes a page.md (@next/mdx's setup) or page.page.tsx when next.config lists the extension; the
// native route table hard-coded page.(tsx|ts|jsx|js|mdx) (MAIN: /notes missing, so iOS answered it with the embedded
// 404 without asking the server, and useParams was empty)
test('the route table follows next.config pageExtensions (the loaded config, release and dev)', async () => {
  const { buildRouting } = await import('../index.ts');
  const dir = project('page-ext', {
    'app/layout.page.tsx': 'export default function L({ children }: { children: React.ReactNode }) { return <html><body>{children}</body></html>; }',
    'app/page.page.tsx': 'export default function P() { return <p>home</p>; }',
    'app/notes/[slug]/page.md': '# Notes',
    'app/notes/[slug]/loading.page.tsx': 'export default function L() { return <p>…</p>; }',
    'app/draft/page.tsx': 'export default function D() { return <p>not a page with these extensions</p>; }',
    'next.config.mjs': "export default { pageExtensions: ['page.tsx', 'md'] };",
  });
  const routing = await buildRouting(dir, 'release');
  assert.deepEqual(routing.pages.map((p) => p.page), ['/', '/notes/[slug]'], 'page.page.tsx and page.md are pages, page.tsx is not');
  // the loaded next.config, in both modes: next dev writes no required-server-files.json, and the OTA publish step runs
  // inside next build before Next writes it (a96c8512: ['/draft'] in both, the default extensions)
  const configured = project('page-ext-config', {
    'next.config.mjs': "export default { pageExtensions: ['page.tsx', 'page.ts'] };",
    'app/layout.page.tsx': 'export default function L({ children }: { children: React.ReactNode }) { return <html><body>{children}</body></html>; }',
    'app/page.page.tsx': 'export default function P() { return <p>home</p>; }',
    'app/notes/[slug]/page.page.tsx': 'export default function N() { return <p>note</p>; }',
    'app/draft/page.tsx': 'export default function D() { return <p>not a page with these extensions</p>; }',
  });
  for (const mode of ['release', 'dev'] as const) {
    assert.deepEqual((await buildRouting(configured, mode)).pages.map((p) => p.page), ['/', '/notes/[slug]'], `${mode}: no required-server-files.json`);
  }
});

// distDir: next build writes to next.config's distDir (`.next` when output: 'export' names the export folder with it),
// next dev to <distDir>/dev. MAIN read `.next` alone: the route table lost the server's rules (and a native build
// failed on .next/BUILD_ID, or bundled a stale older .next)
test('next.config distDir: the native build reads Next\'s output where next build wrote it', async () => {
  const { buildRouting } = await import('../index.ts');
  const { applyDistDir, nextDir } = await import('../next-config.ts');
  const redirect = { source: '/old', destination: '/new', statusCode: 308, regex: '^/old(?:/)?$' };
  const routes = JSON.stringify({ redirects: [redirect], rewrites: { beforeFiles: [], afterFiles: [], fallback: [] } });
  const dir = project('dist-dir', {
    'app/page.tsx': 'export default function P() { return <p>home</p>; }',
    'next.config.mjs': "export default { distDir: 'build' };",
    'build/routes-manifest.json': routes,
    'build/dev/routes-manifest.json': routes,
    '.next/routes-manifest.json': JSON.stringify({ redirects: [], rewrites: [] }), // a stale older build
  });
  for (const mode of ['release', 'dev'] as const) {
    const restore = await applyDistDir(dir, mode);
    try {
      assert.equal(nextDir(dir), path.join(dir, 'build'), `${mode}: Next's output is build/`);
      assert.deepEqual((await buildRouting(dir, mode)).redirects.map((r) => r.source), ['/old'], `${mode}: the server's rules from build/`);
    } finally { restore(); }
  }
  assert.equal(process.env.NN_DIST_DIR, undefined, 'put back after the build');
  const exported = project('dist-dir-export', { 'app/page.tsx': 'export default function P() { return null; }', 'next.config.mjs': "export default { output: 'export', distDir: 'out' };" });
  const restore = await applyDistDir(exported, 'release');
  assert.equal(nextDir(exported), path.join(exported, '.next'), 'output: export with a distDir: the build stays in .next');
  restore();
});

// turbopack.resolveAlias: Next's client build resolves aliased imports (`@lib/…`, a package swapped for another, the
// `browser` condition, an array's fallbacks); MAIN's islands builds did not (UNRESOLVED_IMPORT: the build failed). The
// config is one `next build` 16.4.3 (Turbopack) compiles; its webpack forms (`'@lib': './src/lib'` for `@lib/greet`,
// `exact$`) are "Module not found" there, and fail the islands build as well (a96c8512 had webpack semantics)
test('next.config turbopack.resolveAlias applies to the islands bundles (native and web), with Turbopack\'s semantics', async () => {
  const lib = {
    'src/lib/greet.ts': 'export const greet = "alias-lib-greeting";',
    'src/greeter.ts': 'export default "alias-package-swap";',
    'src/light.ts': 'export const weight = "alias-browser-condition";',
    'src/heavy.ts': 'export const weight = "alias-default-condition";',
    'src/fallback.ts': 'export const fallback = "alias-array-fallback";',
  };
  const dir = project('resolve-alias', {
    ...lib,
    'next.config.mjs': "export default { turbopack: { resolveAlias: { '@lib/*': './src/lib/*', 'legacy-greeter': './src/greeter.ts', heavy: { browser: './src/light.ts', default: './src/heavy.ts' }, arr: ['./src/missing.ts', './src/fallback.ts'] } } };",
    'app/page.tsx': `"use client";
import { greet } from "@lib/greet";
import swapped from "legacy-greeter";
import { weight } from "heavy";
import { fallback } from "arr";
export default function Page() { return <p>{[greet, swapped, weight, fallback].join(" ")}</p>; }`,
    'app/web.tsx': `"use client";
"use web";
import { greet } from "@lib/greet";
export default function W() { return <p>{greet + " in-web-island"}</p>; }`,
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const code = bundleText(outFile);
  for (const s of ['alias-lib-greeting', 'alias-package-swap', 'alias-browser-condition', 'alias-array-fallback']) assert.ok(code.includes(s), s);
  assert.ok(!code.includes('alias-default-condition'), 'the browser condition, not default');
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'dev', modules: r.web, css: '' });
  assert.ok(fs.readFileSync(path.join(dir, 'out/web/islands.js'), 'utf8').includes('alias-lib-greeting'), 'the web island resolved it too');
  for (const [alias, imported] of [["'@lib': './src/lib'", '@lib/greet'], ["'exact$': './src/greeter.ts'", 'exact']]) {
    const webpackForm = project('resolve-alias-webpack', {
      ...lib,
      'next.config.mjs': `export default { turbopack: { resolveAlias: { ${alias} } } };`,
      'app/page.tsx': `"use client";\nimport x from "${imported}";\nexport default function Page() { return <p>{String(x)}</p>; }`,
    });
    const w = await buildIslands({ projectDir: webpackForm, outFile: path.join(webpackForm, 'out/islands.js'), mode: 'release' });
    assert.ok(!w.ok, `${alias}: not an alias of ${imported} in Turbopack`);
  }
});

// catchError (next/error, new in 16.4): Next's boundary refreshes the page on retry() and clears on a navigation to
// another route, through its app router context, which islands do not have (MAIN: no refresh, the error stayed).
// A Server Component's error in its server children (the slot's `error`, native: NNIslandScreen) is thrown inside the
// island's tree: the boundary shows it (app-router-conformance-15; MAIN rendered the children with native's message box)
test('next/error catchError: retry() refreshes natively, a navigation clears the error, the default export stays, server children errors', async () => {
  const dir = project('catch-error', {
    'app/page.tsx': `"use client";
import NextError, { catchError } from "next/error";
import { usePathname } from "next/navigation";
const Boundary = catchError((props: { title: string }, { error, retry }: any) => <div><p>{props.title + ": " + error.message}</p><button onClick={() => retry()}>Try again</button></div>);
function Boom() { const p = usePathname(); if (p === "/a") throw new Error("boom"); return <p>{"fine at " + p}</p>; }
(globalThis as any).__nextError = typeof NextError;
export default function Page() { return <Boundary title="caught"><Boom /></Boundary>; }
export function Wrapper({ children }: { children: any }) { return <Boundary title="server">{children}</Boundary>; }
export function Plain({ children }: { children: any }) { return <section>{children}</section>; }`,
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'stays a native island');
  const s = runScenario(outFile, 'catch-error.js');
  assert.ok(s.ok, s.output);
});

// nda-link-form-details: a client <Form> with a string action navigates with the native router (MAIN: Next's Form bailed
// out without its app router, the native GET ran: a new document on iOS, replace / scroll ignored); useLinkStatus in an
// island inside a server-rendered <Link> follows the tap native reports (MAIN: idle for good); router.bfcacheId (MAIN:
// undefined); router.prefetch's onInvalidate (MAIN: never called)
test('next/form on the native router, useLinkStatus under a server Link, bfcacheId, prefetch onInvalidate', async () => {
  const dir = project('link-form', {
    'app/page.tsx': `"use client";
import Form from "next/form";
import { useLinkStatus } from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
export function Forms() {
  const router = useRouter();
  const [inv, setInv] = useState(0);
  return <div>
    <Form action="/s" replace><input name="q" defaultValue="c" /><button>replace</button></Form>
    <Form action="/s?drop=1" scroll={false} prefetch={false}><input name="q" defaultValue="k" /><input name="n" defaultValue="2" /><button>keep</button></Form>
    <Form action="/s" onSubmit={(e) => { e.preventDefault(); (globalThis as any).__guarded = 1; }}><button>guarded</button></Form>
    <Form action={async () => {}}><button>fn</button></Form>
    <button onClick={() => router.prefetch("/a", { onInvalidate: () => setInv((n) => n + 1) } as any)}>prefetch</button>
    <p>{"inv " + inv}</p>
  </div>;
}
export function Status() { const { pending } = useLinkStatus(); return <span>{pending ? "pending" : "idle"}</span>; }
export function Bf() {
  const router = useRouter();
  ((globalThis as any).__routers ??= []).push(router);
  return <span>{String(router.bfcacheId)}</span>;
}
export function Providers({ children }: any) { const router = useRouter(); return <div><i>{String(router.bfcacheId)}</i>{children}</div>; }
export default Forms;`,
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, 'link-form-details.js');
  assert.ok(s.ok, s.output);
  // a client component around the page (nda-link-form-details-fix: MAIN 404827920 idle, the provider's id everywhere)
  const p = runScenario(outFile, 'link-provider.js');
  assert.ok(p.ok, p.output);
});

// next/link in a web island (MAIN: a plain `a`, replace / scroll / onNavigate / transitionTypes dropped: the shell's
// navigation policy pushed every tap, the docs' "blocking navigation" guard did nothing)
test('web islands: next/link runs onNavigate and navigates with replace / scroll / transitionTypes', async () => {
  globalThis.location = new URL('http://app.test/web') as unknown as Location;
  const nav = await import('../../runtime/webview/next-navigation.js');
  const { default: Link } = await import('../../runtime/webview/next-link.js');
  const calls: unknown[][] = [];
  nav.setRoute(null, async (...a: unknown[]) => { calls.push(a); });
  const click = (props: Record<string, unknown>, ev: Record<string, unknown> = {}) => {
    let prevented = false;
    const e = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, get defaultPrevented() { return prevented; }, preventDefault() { prevented = true; }, ...ev };
    (Link(props as never) as { props: { onClick: (e: unknown) => void } }).props.onClick(e);
    return prevented;
  };
  let guarded = 0;
  assert.equal(click({ href: '/b', onNavigate: (e: { preventDefault(): void }) => { guarded++; e.preventDefault(); } }), true);
  assert.equal(guarded, 1); assert.deepEqual(calls, [], 'onNavigate preventDefault: no navigation');
  assert.equal(click({ href: '/a', replace: true, scroll: false, transitionTypes: ['slide'] }), true);
  assert.deepEqual(calls.pop(), ['replace', '/a', { scroll: false, transitionTypes: ['slide'] }]);
  assert.equal(click({ href: { pathname: '/p', query: { x: '1' } } }), true);
  assert.deepEqual(calls.pop(), ['push', '/p?x=1', { scroll: true, transitionTypes: undefined }]);
  // the browser's: another origin, a modified click, target, download
  for (const [props, ev] of [[{ href: 'https://other.test/' }, {}], [{ href: '/a' }, { metaKey: true }], [{ href: '/a', target: '_blank' }, {}], [{ href: '/f.pdf', download: true }, {}]] as const) {
    assert.equal(click(props, ev), false, JSON.stringify(props));
  }
  assert.deepEqual(calls, []);
  // download={false} / {null}: React renders no attribute, the browser navigates (nda-link-form-details-fix: MAIN 404827920 left it to the browser)
  for (const download of [false, null]) {
    assert.equal(click({ href: '/a', download }), true, String(download));
    assert.deepEqual(calls.pop(), ['push', '/a', { scroll: true, transitionTypes: undefined }]);
  }
});
