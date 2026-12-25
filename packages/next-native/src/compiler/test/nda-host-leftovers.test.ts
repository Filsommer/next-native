// nda-host-leftovers: the next.config options and Sass imports the islands builds
// did not apply, each rendered in JavaScriptCore with the real islands bundle against what Chrome showed for the probe
// app (scripts/oracle.sh on Next 16.4.3). Each fails on MAIN.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands, buildWebIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-nhl-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function project(name: string, files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(tmp, name + '-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  files['.next/server/app/page_client-reference-manifest.js'] ??= 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n' +
    `globalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"[project]/app/page.tsx":{"id":"1"}}};`;
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

/** app/page.tsx's island text in JavaScriptCore (after its effects ran). */
function islandText(outFile: string): string {
  const scenario = path.join(path.dirname(outFile), 'text.js');
  fs.writeFileSync(scenario, `globalThis.__scenario = [
  { name: "mount", run: function () {
    __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {}, segments: [], screen: 1 }), 1);
    __nnMountIsland(-1, "[project]/app/page.tsx", "default", "{}", 1);
  } },
  { name: "text", run: function () { globalThis.__text = nn.text(-1); nn.check(false, "TEXT" + JSON.stringify(nn.text(-1))); } },
];`);
  const s = runScenario(outFile, scenario);
  assert.equal(s.exceptions, 0, s.output);
  const line = s.fail.find((f) => f.startsWith('TEXT'));
  assert.ok(line, s.output);
  return JSON.parse(line.slice(4));
}

// Next compiles Sass with the app's `sass` into the CSS chunks and the same class maps as CSS modules
// (`[project]/app/card.module.scss [app-ssr] (css module)` in the SSR chunks' source maps; Chrome: WDM-Ra_card in a
// release build). MAIN: the islands build parsed the .scss as JavaScript (`PARSE_ERROR Invalid characters after number`)
test('a .module.scss / .module.sass / global .scss import in a client component: Next\'s class names, nothing for global sheets', async () => {
  const map = (file: string, names: Record<string, string>) => ({ sources: [`turbopack:///[project]/app/${file} [app-ssr] (css module)`],
    sourcesContent: [`__turbopack_context__.v(${JSON.stringify(names, null, 2)});\n`] });
  const dir = project('sass', {
    'app/card.module.scss': '$pad: 4px;\n.card { padding: $pad; .title { color: red; } &-wide { width: 10px; } }\n',
    'app/list.module.sass': '.list\n  margin: 0\n',
    'app/global.scss': '$c: blue;\nbody { color: $c; }\n',
    'app/page.tsx': `"use client";
import styles from "./card.module.scss";
import list from "./list.module.sass";
import "./global.scss";
export default function Page() { return <p className={styles.card}>{[styles.card, styles.title, styles["card-wide"], list.list].join(" ")}</p>; }`,
    '.next/server/chunks/ssr/app_page.js.map': JSON.stringify({ version: 3, sections: [
      { offset: { line: 0, column: 0 }, map: map('card.module.scss', { card: 'WDM-Ra_card', 'card-wide': 'WDM-Ra_card-wide', title: 'WDM-Ra_title' }) },
      { offset: { line: 9, column: 0 }, map: map('list.module.sass', { list: 'Xy12ab_list' }) }] }),
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.equal(islandText(outFile), 'WDM-Ra_card WDM-Ra_title WDM-Ra_card-wide Xy12ab_list');
});

// typescript.tsconfigPath: Next resolves the app's `paths` with that tsconfig (Chrome: lib-b); turbopack.resolveExtensions:
// an extensionless import tries the app's list in order (Chrome: variant.web.tsx), also through tsconfig paths;
// compiler.define: JSON-serialized values; compiler.removeConsole { exclude: ['error'] }: log / warn calls gone with
// their arguments (Chrome: "console error"), packages' console calls kept. MAIN: lib-a, variant.tsx, undefined,
// "console log,warn,error"; the web islands bundle the same
test('next.config typescript.tsconfigPath, turbopack.resolveExtensions, compiler.define / removeConsole in the islands builds', async () => {
  const files: Record<string, string> = {
    'next.config.js': `module.exports = {
  compiler: { define: { __NHL_DEFINE__: 'defined-value', 'process.env.NHL_DEFINED': 'env-defined', __NHL_NUM__: 3 }, removeConsole: { exclude: ['error'] } },
  turbopack: { resolveExtensions: ['.web.tsx', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.json'] },
  typescript: { tsconfigPath: 'tsconfig.build.json' },
};`,
    'tsconfig.json': JSON.stringify({ compilerOptions: { jsx: 'react-jsx', paths: { '@lib/*': ['./lib-a/*'] } } }),
    'tsconfig.build.json': JSON.stringify({ compilerOptions: { jsx: 'react-jsx', paths: { '@lib/*': ['./lib-b/*'] } } }),
    'lib-a/name.ts': 'export const lib = "lib-a";',
    'lib-b/name.ts': 'export const lib = "lib-b";',
    'lib-b/kind.tsx': 'export const kind = "kind.tsx";',
    'lib-b/kind.web.tsx': 'export const kind = "kind.web.tsx";',
    'app/variant.tsx': 'export const which = "variant.tsx";',
    'app/variant.web.tsx': 'export const which = "variant.web.tsx";',
    'app/page.tsx': `"use client";
import { useEffect, useState } from "react";
import { which } from "./variant";
import { lib } from "@lib/name";
import { kind } from "@lib/kind";
declare const __NHL_DEFINE__: string, __NHL_NUM__: number;
const calls: string[] = [];
const mark = (s: string) => { calls.push(s); return s; };
export default function Page() {
  const [logged, setLogged] = useState("");
  useEffect(() => { console.log(mark("log")); console.warn(mark("warn")); console["info"](mark("info")); console.error(mark("error")); setLogged(calls.join(",")); }, []);
  return <p>{[typeof __NHL_DEFINE__ !== "undefined" ? __NHL_DEFINE__ : "undefined", process.env.NHL_DEFINED, __NHL_NUM__ + 1, which, lib, kind, "console " + logged].join(" | ")}</p>;
}`,
  };
  const dir = project('config', { ...files });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.equal(islandText(outFile), 'defined-value | env-defined | 4 | variant.web.tsx | lib-b | kind.web.tsx | console error');
  // the web islands bundle: the same options (the page is a web island when it says "use web")
  fs.writeFileSync(path.join(dir, 'app/page.tsx'), files['app/page.tsx'].replace('"use client";', '"use client";\n"use web";'));
  const w = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out2/islands.js'), mode: 'release' });
  assert.ok(w.ok, w.error);
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out2'), mode: 'dev', modules: w.web, css: '' });
  const web = fs.readFileSync(path.join(dir, 'out2/web/islands.js'), 'utf8');
  for (const s of ['defined-value', 'env-defined', 'variant.web.tsx', 'lib-b', 'kind.web.tsx']) assert.ok(web.includes(s), `web islands bundle has ${s}`);
  for (const s of ['lib-a', '"variant.tsx"', 'mark("log")', 'mark("warn")']) assert.ok(!web.includes(s), `web islands bundle has no ${s}`);
  assert.ok(web.includes('mark("error")'), 'console.error kept (exclude)');
});

// removeConsole leaves node_modules alone (Next: "application code (not node_modules)")
test('compiler.removeConsole: a package\'s console calls are kept', async () => {
  const dir = project('console-pkg', {
    'next.config.js': 'module.exports = { compiler: { removeConsole: true } };',
    'app/page.tsx': `"use client";
import { pkg } from "nhl-console-pkg";
export default function Page() { console.log("app-call"); return <p>{pkg()}</p>; }`,
  });
  fs.rmSync(path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'node_modules/nhl-console-pkg'), { recursive: true });
  for (const p of fs.readdirSync(path.join(REPO, 'node_modules'))) fs.symlinkSync(path.join(REPO, 'node_modules', p), path.join(dir, 'node_modules', p));
  fs.writeFileSync(path.join(dir, 'node_modules/nhl-console-pkg/package.json'), '{"name":"nhl-console-pkg","main":"index.js"}');
  fs.writeFileSync(path.join(dir, 'node_modules/nhl-console-pkg/index.js'), 'exports.pkg = function () { console.log("pkg-call"); return "pkg"; };');
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  assert.ok(r.ok, r.error);
  const code = fs.readFileSync(outFile, 'utf8');
  assert.ok(code.includes('console.log("pkg-call")'), 'the package keeps its console.log');
  assert.ok(!code.includes('"app-call"'), 'the app\'s console.log is gone');
});

// reactStrictMode: Next's app router renders in <StrictMode> unless it is false; next dev double-invokes effects (Chrome:
// "effects 2", with reactStrictMode: false "effects 1"); release React never does. MAIN: roots were never strict ("effects 1")
test('reactStrictMode: island roots are strict in dev unless next.config turns it off (effects run twice, as in Chrome)', async () => {
  const page = `"use client";
import { useEffect, useState } from "react";
let mounts = 0;
export default function Page() { const [n, setN] = useState(0); useEffect(() => { mounts++; setN(mounts); }, []); return <p>{"effects " + n}</p>; }`;
  for (const [config, mode, expected] of [['module.exports = {};', 'dev', 'effects 2'], ['module.exports = { reactStrictMode: false };', 'dev', 'effects 1'],
    ['module.exports = {};', 'release', 'effects 1']] as const) {
    const dir = project('strict', { 'next.config.js': config, 'app/page.tsx': page });
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    assert.equal(islandText(outFile), expected, `${config} ${mode}`);
  }
});

// NEXT_PUBLIC_* as Next inlines them (docs: environment variables, load order): process.env, then .env.$(NODE_ENV).local,
// .env.local (not when NODE_ENV is test), .env.$(NODE_ENV), .env, for each mode, and asked in any order in one process
// (Next's @next/env keeps state between loads). The file order held on MAIN; the process.env part did not after a first load
test('NEXT_PUBLIC_* precedence of clientEnv is Next\'s: process.env > .env.<mode>.local > .env.local > .env.<mode> > .env', async () => {
  const { clientEnv } = await import('../next-config.ts');
  const files: Record<string, string> = {
    '.env': 'NEXT_PUBLIC_A=env\nNEXT_PUBLIC_B=env\nNEXT_PUBLIC_C=env\nNEXT_PUBLIC_D=env\nNEXT_PUBLIC_E=env\n',
    '.env.production': 'NEXT_PUBLIC_A=production\nNEXT_PUBLIC_B=production\nNEXT_PUBLIC_C=production\n',
    '.env.development': 'NEXT_PUBLIC_A=development\nNEXT_PUBLIC_B=development\nNEXT_PUBLIC_C=development\n',
    '.env.local': 'NEXT_PUBLIC_A=local\nNEXT_PUBLIC_B=local\n',
    '.env.production.local': 'NEXT_PUBLIC_A=production.local\n',
    '.env.development.local': 'NEXT_PUBLIC_A=development.local\n',
    'app/page.tsx': '"use client";\nexport default function Page() { return <p>{process.env.NEXT_PUBLIC_A}</p>; }',
  };
  const dir = project('env', files);
  const value = (env: Record<string, string>, k: string) => (env[`process.env.NEXT_PUBLIC_${k}`] === undefined ? undefined : JSON.parse(env[`process.env.NEXT_PUBLIC_${k}`]));
  const want = {
    release: { A: 'production.local', B: 'local', C: 'production', D: 'env', E: 'shell' },
    dev: { A: 'development.local', B: 'local', C: 'development', D: 'env', E: 'shell' },
  };
  const saved = process.env.NEXT_PUBLIC_E;
  // a load before the variable is set: @next/env snapshots the environment at its first load in the process and put that
  // snapshot back before each reload (MAIN: E was "env", the shell's value dropped; next-config.ts withAppEnv)
  await clientEnv(dir, 'release');
  process.env.NEXT_PUBLIC_E = 'shell';
  try {
    for (const mode of ['release', 'dev', 'release', 'dev'] as const) {
      const env = await clientEnv(dir, mode);
      assert.deepEqual(Object.fromEntries(['A', 'B', 'C', 'D', 'E'].map((k) => [k, value(env, k)])), want[mode], mode);
    }
    assert.equal(process.env.NEXT_PUBLIC_A, undefined, 'the CLI\'s own environment is put back');
  } finally {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_E; else process.env.NEXT_PUBLIC_E = saved;
  }
});

// nda-host-leftovers skeptic must-fix 1: the resolveExtensions resolver
// ran before the split web-island proxy and answered its imports first, so with a non-default turbopack.resolveExtensions a
// module whose Button alone needs a DOM (dom.test.ts's "a module partly needing a DOM") had Button's code in the native
// bundle while the manifest listed it as a web island. MAIN 5d003045: fails with the next.config, passes without.
for (const withConfig of [false, true]) {
  test(`a split web module stays split ${withConfig ? 'with' : 'without'} turbopack.resolveExtensions`, async () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'split-'));
    // a node_modules of its own (pop-lib) beside links to the repository's packages
    fs.mkdirSync(path.join(dir, 'node_modules'));
    for (const p of fs.readdirSync(path.join(REPO, 'node_modules'))) fs.symlinkSync(path.join(REPO, 'node_modules', p), path.join(dir, 'node_modules', p));
    const files: Record<string, string> = {
      'node_modules/pop-lib/package.json': '{"name":"pop-lib","module":"index.mjs","sideEffects":false}',
      'node_modules/pop-lib/index.mjs': 'export const measure = (p) => p.ref.current.ownerDocument.createElement("div");\n',
      'app/button.tsx': '"use client";\nimport { measure } from "pop-lib";\nexport const buttonVariants = () => "btn-variants-native";\nexport function Button() { return <b ref={(r) => measure({ ref: { current: r } })}>button-web-code</b>; }\n',
      'app/form.tsx': '"use client";\nimport { Button, buttonVariants } from "./button";\nexport default function Form() { return <form className={buttonVariants()}><Button />{"form-native-code"}</form>; }\n',
      ...(withConfig ? { 'next.config.js': `module.exports = { turbopack: { resolveExtensions: ['.web.tsx', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.json'] } };` } : {}),
    };
    for (const [file, src] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), src);
    }
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web.map((m) => [m.key, m.exports]), [['[project]/app/button.tsx', ['Button']]]);
    const chunks = outFile.replace(/\.js$/, '');
    const code = [outFile, ...(fs.existsSync(chunks) ? fs.readdirSync(chunks, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.js')).map((f) => path.join(chunks, f)) : [])]
      .map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    assert.ok(code.includes('form-native-code') && code.includes('btn-variants-native'), 'the native parts are bundled');
    // the split proxy registers only Button as a web island (its code is native too: SPEC §12, web-island-exports.test.ts)
    assert.match(code, /["`]\[project\]\/app\/button\.tsx["`],\s*[\w$.]+,\s*\[["`]Button["`]\]\)/, 'the DOM part (Button) renders as a web island, buttonVariants natively');
  });
}
