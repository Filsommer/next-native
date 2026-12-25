// juno-gaps-triage: what a real app port (an Expo app moved to next-native) hit.
// window-document-probe / react-query-retry-document: `typeof window.document !== "undefined"` (@supabase/ssr's
// isBrowser) and `globalThis.document?.visibilityState` (@tanstack/react-query's focusManager) answer in an island
// without throwing, in a dev bundle as in a release one (MAIN: the dev DOM trap threw on both reads once islands ran).
// Since typeof-document-libraries isBrowser() answers true (a probe function: typeof-document-libraries.test.ts). Unguarded
// uses through the global object still make their file a web island in both modes (the scan reads them as written).
// juno-gaps-triage fix: the dev rewrite stays out of the DOM scan's build (its rendered rescan saw no DOM in
// `globalThis.document?.createElement` and the like) and leaves `window.document?.<document-lite member>` to DOCUMENT_LITE.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/juno-gaps.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { appSources, scanUseClient } from '../client-modules.ts';
import { buildIslands } from '../index.ts';
import { serverRendersAnew } from '../routing.ts';
import { hasServerActions } from '../server-actions.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-juno-gaps-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function project(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries({ 'package.json': '{"name":"lab","private":true}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

const PROBE = '"use client";\nimport { useEffect, useState } from "react";\n' +
  // @supabase/ssr utils/helpers.js isBrowser(); @tanstack/query-core focusManager.isFocused()
  'const isBrowser = () => typeof window !== "undefined" && typeof window.document !== "undefined";\n' +
  'const isFocused = () => globalThis.document?.visibilityState !== "hidden";\n' +
  // its legacy build (Babel-lowered optional chaining)
  'var _gd; const isFocusedLegacy = () => ((_gd = globalThis.document) === null || _gd === void 0 ? void 0 : _gd.visibilityState) !== "hidden";\n' +
  // the document-lite members through `window.document?.` read the island's document as in release (DOCUMENT_LITE)
  'const lite = () => `${typeof window.document?.cookie}/${window.document?.visibilityState}`;\n' +
  'export default function Probe() {\n  const [s, setS] = useState("");\n' +
  '  useEffect(() => { try { setS(`browser:${isBrowser()} visible:${isFocused() && isFocusedLegacy()} typeof:${typeof document} lite:${lite()}`); } catch (e) { setS("threw: " + String(e).slice(0, 80)); } }, []);\n' +
  '  return <p data-testid="out">{s}</p>;\n}\n';

// 'watch': the dev engine of `next-native dev` (islands-dev.ts), its DOM scan a one-shot build of its own
type Mode = 'release' | 'dev' | 'watch';
async function build(dir: string, outFile: string, mode: Mode) {
  const r = await buildIslands({ projectDir: dir, outFile, mode: mode === 'release' ? 'release' : 'dev', watch: mode === 'watch' });
  await r.close?.();
  return r;
}

for (const mode of ['release', 'dev', 'watch'] as const) {
  test(`${mode}: window.document and globalThis.document?.x probes answer in an island as in release`, async () => {
    const dir = project({ 'app/probe.tsx': PROBE });
    const outFile = path.join(dir, 'islands.js');
    const r = await build(dir, outFile, mode);
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web, [], 'no web island');
    const s = runScenario(outFile, 'juno-gaps.js');
    assert.ok(s.ok, s.output);
  });
}

test('unguarded window / globalThis / self.document uses make web islands in dev as in release', async () => {
  const uses: Record<string, string> = {
    w: 'export const f = () => window.document.createElement("canvas").getContext("2d");',
    g: 'export const f = () => globalThis.document.createElement("canvas").width;',
    s: 'export const f = () => self.document.body.getBoundingClientRect().width;',
    // what the dev-only probe rewrite turns into "no DOM" still decides as written (the rendered rescan reads the scan
    // build, which has no rewrite)
    o: 'export const f = () => globalThis.document?.createElement("canvas").getContext("2d");',
    t: 'export const f = () => { if (typeof window.document !== "undefined") { return window.document.createElement("canvas").getContext("2d"); } return null; };',
  };
  const files: Record<string, string> = {};
  for (const [k, src] of Object.entries(uses)) {
    files[`lib/${k}.ts`] = src;
    files[`app/${k}.tsx`] = `"use client";\nimport { f } from "../lib/${k}";\nexport default function C() { return <button onClick={() => console.log(f())}>x</button>; }\n`;
  }
  const web: Record<string, string[]> = {};
  for (const mode of ['release', 'dev', 'watch'] as const) {
    const dir = project(files);
    const r = await build(dir, path.join(dir, 'islands.js'), mode);
    assert.ok(r.ok, r.error);
    web[mode] = r.web.map((m) => m.key).sort();
  }
  assert.deepEqual(web.release, ['[project]/app/g.tsx', '[project]/app/o.tsx', '[project]/app/s.tsx', '[project]/app/t.tsx', '[project]/app/w.tsx']);
  assert.deepEqual(web.dev, web.release);
  assert.deepEqual(web.watch, web.release);
});

// juno-gap-isnative-scan-fold (report §2.5 (b)): DOM code in a branch `@next-native/core/platform`'s build-time constants make
// dead natively (`if (!isNative)`, `isNative ? … : canvas`, `if (isNative) return`, `platform === "web"`) is no use: README
// "Logic" tells apps to branch so. A live branch (`if (isNative)`, `platform === "ios"`) still counts (MAIN: every one of
// these files was a web island, `dom: .getContext, OffscreenCanvas`).
test('DOM code under a natively dead isNative / platform branch is no use, in dev as in release', async () => {
  const CANVAS = 'const c = new OffscreenCanvas(8, 8); c.getContext("2d")?.fillRect(0, 0, 1, 1); return c.convertToBlob();';
  const bodies: Record<string, string> = {
    not: `if (!isNative) { ${CANVAS} } return null;`,
    eqfalse: `if (isNative === false) { ${CANVAS} } else { return null; }`,
    ternary: `return isNative ? null : (() => { ${CANVAS} })();`,
    and: `return !isNative && (() => { ${CANVAS} })();`,
    or: `return (isNative || (() => { ${CANVAS} })()) && null;`,
    early: `if (isNative) return null;\n  ${CANVAS}`,
    web: `if (P === "web") { ${CANVAS} } return null;`,
    notweb: `if (P !== "web") return null; else { ${CANVAS} }`,
    // live natively: still web islands
    live: `if (isNative) { ${CANVAS} } return null;`,
    ios: `if (P === "ios") { ${CANVAS} } return null;`,
    shadow: `const f = (isNative: boolean) => { if (!isNative) { ${CANVAS} } return null; }; return f(true);`,
    // a function declaration after `if (isNative) return` is hoisted: called from the return or before it, it runs
    // natively (juno-gap-isnative-scan-fold skeptic, MAIN b551f1f8 built both native: JSC ReferenceError OffscreenCanvas)
    hoisted: `if (isNative) return measure();\n  return 0;\n  function measure() { ${CANVAS} }`,
    hoistedvia: `const f = () => thumb();\n  if (isNative) return f();\n  function thumb() { ${CANVAS} }`,
  };
  const files: Record<string, string> = {};
  for (const [k, body] of Object.entries(bodies)) {
    files[`app/${k}.tsx`] = `"use client";\nimport P, { isNative } from "@next-native/core/platform";\n`
      + `function go() {\n  ${body}\n}\nexport default function C() { return <button onClick={() => console.log(go(), P)}>x</button>; }\n`;
  }
  const web: Record<string, string[]> = {};
  for (const mode of ['release', 'dev'] as const) {
    const dir = project(files);
    const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'islands.js'), mode });
    assert.ok(r.ok, r.error);
    web[mode] = r.web.map((m) => m.key).sort();
  }
  assert.deepEqual(web.release, ['[project]/app/hoisted.tsx', '[project]/app/hoistedvia.tsx', '[project]/app/ios.tsx',
    '[project]/app/live.tsx', '[project]/app/shadow.tsx']);
  assert.deepEqual(web.dev, web.release);
});

// dev-save-overhead: juno keeps repros of its gaps in `gaps/<name>/app/` (another app's routes), whose client modules
// and "use web" files went into the dev islands and web islands page. Skipped: folders outside the app directory with
// their own app/ (or src/app/) holding a route file, or a next.config. Not a bare page.tsx (dev-save-overhead fix).
test('client modules: folders outside the app directory that are apps of their own are not scanned', () => {
  const client = '"use client";\nexport default function C() { return null; }\n';
  const dir = project({ 'app/page.tsx': 'export default function P() { return null; }\n', 'app/a.tsx': client, 'app/x/page.tsx': '', 'app/x/b.tsx': client,
    'src/app/c.tsx': client, 'components/d.tsx': client, 'components/app/shell.tsx': client,
    'gaps/one/app/page.tsx': '', 'gaps/one/app/probe.tsx': '"use client";\n"use web";\n',
    'gaps/nested/app/fv/[v]/page.tsx': '', 'gaps/nested/app/fv/[v]/probe.tsx': client, 'gaps/nested/helper.tsx': client,
    'gaps/cfg/next.config.ts': 'export default {};\n', 'gaps/cfg/e.tsx': client, 'gaps/cfg/sub/f.tsx': client });
  assert.deepEqual(scanUseClient(dir).map((f) => path.relative(dir, f)).sort(),
    ['app/a.tsx', 'app/x/b.tsx', 'components/app/shell.tsx', 'components/d.tsx', 'src/app/c.tsx']);
});

// racketshop-trial: a project installed on its own inside the app's folder (its own lockfile: a Shopify extension app
// with Polaris <s-*> elements) is not this app's code; check reported ~200 of its elements as not supported
test('client modules: a folder with its own lockfile is another project, not scanned', () => {
  const client = '"use client";\nexport default function X() { return null; }\n';
  const dir = project({ 'app/page.tsx': 'export default function P() { return null; }\n', 'components/a.tsx': client,
    'shopify-app/package.json': '{}', 'shopify-app/pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
    'shopify-app/extensions/home/src/Page.jsx': 'export default function Page() { return <s-page />; }\n',
    'tools/yarn-proj/yarn.lock': '', 'tools/yarn-proj/b.tsx': client });
  assert.deepEqual(appSources(dir).map((f) => path.relative(dir, f)), ['app/page.tsx', 'components/a.tsx']);
});

// racketshop skeptic: a lockfile folder the app imports from (a vendored library, a git submodule) is this app's code:
// skipping it lost its client modules and Server Actions (check 1 not supported, 1 partial -> 0, hasServerActions false)
test('client modules: a folder with its own lockfile that the app imports from is scanned', () => {
  const dir = project({ 'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['./*'] } } }),
    'app/page.tsx': 'import { Chart } from "@/shared/ui/chart";\nimport X from "../vendor/lib";\nexport default function P() { return <Chart />; }\n',
    'shared/ui/package.json': '{}', 'shared/ui/package-lock.json': '{"lockfileVersion":3}',
    'shared/ui/chart.tsx': '"use client";\nimport { save } from "./actions";\nexport function Chart() { return null; }\n',
    'shared/ui/actions.ts': '"use server";\nexport async function save() { return 1; }\n',
    'vendor/lib/yarn.lock': '', 'vendor/lib/index.ts': 'import "../../tools/deep";\nexport default 1;\n',
    'tools/deep/pnpm-lock.yaml': '', 'tools/deep/index.ts': 'export {};\n',
    'shopify-app/pnpm-lock.yaml': '', 'shopify-app/Page.jsx': 'export default function Page() { return <s-page />; }\n' });
  assert.deepEqual(appSources(dir).map((f) => path.relative(dir, f)),
    ['app/page.tsx', 'shared/ui/actions.ts', 'shared/ui/chart.tsx', 'tools/deep/index.ts', 'vendor/lib/index.ts']);
  assert.deepEqual(scanUseClient(dir).map((f) => path.relative(dir, f)), ['shared/ui/chart.tsx']);
  assert.equal(hasServerActions(dir), true);
});

// dev-save-overhead fix (the skeptic's repro): a feature folder with a page.tsx the app re-exports, and a page.tsx
// beside a component, are this app's code. Skipping them (MAIN 771ebbc5) lost the "use client" sidebar, the "use server"
// actions (release islands' withActions: the real module bundled instead of stubs) and their revalidatePath
// (serverRendersAnew false for /admin).
test('client modules: a folder outside the app directory that holds a page.tsx is scanned', () => {
  const dir = project({ 'app/page.tsx': 'export default function P() { return null; }\n',
    'app/admin/page.tsx': "export { default } from '../../features/admin/page';\n",
    'features/admin/page.tsx': "import { save } from './actions';\nexport default function Admin() { return <form action={save} />; }\n",
    'features/admin/actions.ts': "'use server';\nimport { revalidatePath } from 'next/cache';\nexport async function save() { revalidatePath('/admin'); }\n",
    'components/layout/page.tsx': "import Sidebar from './sidebar';\nexport default function Page() { return <Sidebar />; }\n",
    'components/layout/sidebar.tsx': '"use client";\nexport default function Sidebar() { return null; }\n' });
  assert.deepEqual(appSources(dir).map((f) => path.relative(dir, f)),
    ['app/admin/page.tsx', 'app/page.tsx', 'components/layout/page.tsx', 'components/layout/sidebar.tsx', 'features/admin/actions.ts', 'features/admin/page.tsx']);
  assert.deepEqual(scanUseClient(dir).map((f) => path.relative(dir, f)), ['components/layout/sidebar.tsx']);
  assert.equal(hasServerActions(dir), true);
  assert.equal(serverRendersAnew(dir, path.join(dir, '.next'), { routes: {} })('/admin'), true);
});
