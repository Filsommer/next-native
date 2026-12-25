// React context and promises for islands (SPEC §12 "React context in web islands"):
// context ids in both bundles (compiler/context-ids.ts), the native bridge's three ways (runtime/context-bridge.js:
// data crosses, stateful functions cross calling native, otherwise the provider's island is re-created in the page or
// the island that owns it moves into a web island), and Flight `$@` promises as thenables React's use() reads
// (runtime/promises.js), in JavaScriptCore with the real islands bundle.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands, buildWebIslands } from '../index.ts';
import { createContextCalls, tagContexts } from '../context-ids.ts';
import { runScenario } from './jsc.ts';
import { webPage } from './web-page.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-ctx-'));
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

test('context ids: every createContext call form, in source order, wrapped with the file and its ordinal', () => {
  const code = 'import React, { createContext } from "react";\nconst A = createContext(null);\nconst B = React.createContext<string>("x");\n'
    + 'var C = (0, import_react.createContext)({ a: 1 });\nconst D = useContext(A); const helper = (d) => createContext(d);\n';
  assert.equal(createContextCalls(code, 'tsx').length, 4);
  const out = tagContexts(code, 'app/p.tsx', 'tsx')!;
  assert.match(out, /\(globalThis\.__nnCtx\|\|\(c=>c\)\)\(createContext\(null\),"app\/p\.tsx:0"\)/);
  assert.match(out, /\(React\.createContext<string>\("x"\),"app\/p\.tsx:1"\)/);
  assert.match(out, /\(\(0, import_react\.createContext\)\(\{ a: 1 \}\),"app\/p\.tsx:2"\)/);
  assert.match(out, /createContext\(d\),"app\/p\.tsx:3"\)/);
  assert.match(out, /const D = useContext\(A\);/, 'reads are left alone');
  assert.equal(tagContexts('const x = 1;', 'a.ts', 'ts'), null);
  // a minified library (use-intl): React's createContext under another local name; another module's `e` is not it
  assert.match(tagContexts('import{createContext as e,useContext as r}from"react";const g=e(void 0);', 'm.js', 'js')!, /\(e\(void 0\),"m\.js:0"\)/);
  assert.equal(tagContexts('import{e}from"./x";const g=e(void 0);', 'm.js', 'js'), null);
});

test('promises: a $@ marker revives as a thenable use() reads; pending keeps its object until a later marker settles it', async () => {
  const { revivePromise, promiseMarker } = await import('../../runtime/promises.js') as {
    revivePromise(m: object, r: (v: unknown) => unknown): Promise<unknown> & { status: string; value?: unknown; reason?: Error & { digest?: string } };
    promiseMarker(p: Promise<unknown>, settled: () => void): Record<string, unknown>;
  };
  const done = revivePromise({ $nnPromise: '1:a', status: 'fulfilled', value: 3 }, (v) => v);
  assert.equal(done.status, 'fulfilled');
  assert.equal(await done, 3);
  const p = revivePromise({ $nnPromise: '1:b', status: 'pending' }, (v) => v);
  assert.equal(revivePromise({ $nnPromise: '1:b', status: 'pending' }, (v) => v), p, 'one thenable per key while pending');
  assert.equal(revivePromise({ $nnPromise: '1:b', status: 'fulfilled', value: { n: 1 } }, (v) => v), p, 'settled by the next snapshot');
  assert.deepEqual([p.status, await p], ['fulfilled', { n: 1 }]);
  const r = revivePromise({ $nnPromise: '2:b', status: 'rejected', reason: { message: 'no cart', digest: 'D1' } }, (v) => v);
  assert.equal(r.status, 'rejected');
  assert.equal(r.reason!.message, 'no cart');
  assert.equal(r.reason!.digest, 'D1');
  // web-proxy.js: native promises as markers; a pending one calls back when it settles
  let settled = 0;
  let resolve!: (v: unknown) => void;
  const made = new Promise((res) => { resolve = res; });
  const m = promiseMarker(made, () => settled++);
  assert.equal(m.status, 'pending');
  resolve('ok');
  await made;
  await null;
  assert.equal(settled, 1);
  assert.deepEqual(promiseMarker(made, () => {}), { $nnPromise: m.$nnPromise, status: 'fulfilled', value: 'ok' });
  assert.deepEqual(promiseMarker(done, () => {}), { $nnPromise: '1:a', status: 'fulfilled', value: 3 }, 'a revived one keeps its key');
});

const FILES = {
  'next-native.config.json': '{}',
  // providers (native islands)
  'app/providers.tsx': `"use client";
import { createContext, useState, useMemo } from "react";
export const Greeting = createContext<string | null>(null);
export const Theme = createContext<{ theme: string; toggle: () => void } | null>(null);
export const Intl = createContext<{ locale: string; format: (n: number) => string } | null>(null);
export const Form = createContext<{ values: Map<string, string> } | null>(null);
export function GreetingProvider({ children }: { children?: React.ReactNode }) { return <Greeting.Provider value="hello from context">{children}</Greeting.Provider>; }
export function ThemeProvider({ children }: { children?: React.ReactNode }) {
  const [theme, setTheme] = useState("light");
  return <Theme value={{ theme, toggle: () => setTheme((t) => (t === "light" ? "dark" : "light")) }}>{children}</Theme>;
}
export function IntlProvider({ locale, children }: { locale: string; children?: React.ReactNode }) {
  const value = useMemo(() => ({ locale, format: (n: number) => n.toFixed(2) + " " + locale }), [locale]);
  return <Intl.Provider value={value}>{children}</Intl.Provider>;
}
`,
  // a web island reading each
  'app/reader.tsx': `"use client";
"use web";
import { useContext } from "react";
import { Greeting, Theme, Intl } from "./providers";
export default function Reader() {
  const g = useContext(Greeting), t = useContext(Theme), i = useContext(Intl);
  return <p>{"reader-web-code " + g + (t ? t.theme : "") + (i ? i.format(1) : "")}</p>;
}
`,
  'app/actions.ts': '"use server";\nexport async function ping(n: number) { return n + 1; }\n',
  'app/field.tsx': `"use client";
"use web";
import { useContext } from "react";
import { Form } from "./providers";
import { ping } from "./actions";
export default function Field() { return <input onFocus={() => ping(1)} defaultValue={useContext(Form)!.values.get("name")} />; }
`,
  // a native island that owns a provider of a value that cannot cross and renders the web island inside it
  'app/owner.tsx': `"use client";
import { useState } from "react";
import { Form } from "./providers";
import Field from "./field";
export default function Owner() {
  const [values] = useState(() => new Map([["name", "Acme"]]));
  return <Form.Provider value={{ values }}><Field /><span>{"owner-native-code"}</span></Form.Provider>;
}
`,
  // a native island that reads a Server Component's promise
  'app/cart.tsx': `"use client";
import { Suspense, use } from "react";
function Count({ cart }: { cart: Promise<{ n: number }> }) { return <p>{"resolved: " + use(cart).n}</p>; }
export default function Cart({ cart }: { cart: Promise<{ n: number }> }) { return <Suspense fallback={<p>{"loading"}</p>}><Count cart={cart} /></Suspense>; }
`,
  '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{'
    + '"[project]/app/providers.tsx":{"id":"1"},"[project]/app/owner.tsx":{"id":"2"},"[project]/app/reader.tsx":{"id":"3"}}};',
};

for (const mode of ['release', 'dev'] as const) {
  test(`web islands get the React context of the native islands above them; $@ promises (${mode})`, async () => {
    const dir = tempProject(FILES);
    const outFile = path.join(dir, `islands.${mode}.js`);
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/field.tsx', '[project]/app/reader.tsx']);
    const s = runScenario(outFile, 'island-context.js');
    assert.ok(s.ok, s.output);
    if (mode === 'release') {
      // the page: the same ids, React's reads reported, the providers' modules there to re-create or hoist
      await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode, modules: r.web, deps: r.webDeps, css: '' });
      const web = webPage(path.join(dir, 'out'));
      for (let i = 0; i < 4; i++) assert.match(web, new RegExp(`["'\`]app/providers\\.tsx:${i}["'\`]`), `context ${i} has its id in the page`);
      assert.match(web, /__nnCtxRead/, 'React\'s useContext reports reads');
      assert.ok(web.includes('owner-native-code'), 'the owner is in the page (hoist)');
      assert.ok(Object.keys(r.webDeps!.client).includes('[project]/app/providers.tsx'), 'the providers are in the page (re-created)');
      assert.match(web, /__nnWebAction\([`'"]\[project\]\/app\/actions\.ts#ping[`'"]/, 'a Server Action asks native to call it by key');
    }
  });
}

test('a stateful provider at createContext\'s default value: held, crosses, and keeps crossing after going back to it', async () => {
  const dir = tempProject({
    'next-native.config.json': '{}',
    'app/mode.tsx': `"use client";
import { createContext, useState } from "react";
export const Mode = createContext("light");
export function ModeProvider({ children }: { children?: React.ReactNode }) {
  const [mode, setMode] = useState("light");
  (globalThis as any).__setMode = setMode;
  return <Mode value={mode}>{children}</Mode>;
}
`,
    'app/mode-reader.tsx': `"use client";
"use web";
import { useContext } from "react";
import { Mode } from "./mode";
export default function ModeReader() { return <p>{"mode " + useContext(Mode)}</p>; }
`,
  });
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, 'island-context-default.js');
  assert.ok(s.ok, s.output);
});

test('a context function the page keeps calls its own context\'s after a late read of an earlier one', async () => {
  const dir = tempProject({
    'next-native.config.json': '{}',
    'app/two.tsx': `"use client";
import { createContext, useState } from "react";
export const Sidebar = createContext<{ n: number; toggle: () => void } | null>(null);
export const Theme = createContext<{ n: number; toggle: () => void } | null>(null);
export function Provs({ children }: { children?: React.ReactNode }) {
  const [s, setS] = useState(0), [t, setT] = useState(0);
  return <Sidebar value={{ n: s, toggle: () => setS((x) => x + 1) }}><Theme value={{ n: t, toggle: () => setT((x) => x + 1) }}>{children}</Theme></Sidebar>;
}
`,
    'app/two-reader.tsx': `"use client";
"use web";
import { useContext } from "react";
import { Theme } from "./two";
export default function TwoReader() { return <p>{"theme " + useContext(Theme)!.n}</p>; }
`,
    '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{'
      + '"[project]/app/two.tsx":{"id":"1"},"[project]/app/two-reader.tsx":{"id":"2"}}};',
  });
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, 'island-context-late.js');
  assert.ok(s.ok, s.output);
});
