// next-script-strategies: next/script's afterInteractive (the default) and lazyOnload scripts run natively, with
// onLoad / onReady / onError as Next 16.4's client loader calls them in Chrome 157 (runtime/shims/next-script.js;
// scenario jsc/next-script.js), and a server component's <Script> is an island of the shim (client-modules.ts). MAIN:
// nothing ran (a client component's Script threw at document.createElement), the server's was native-only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-next-script-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function project(files: Record<string, string>) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'project-')));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, text] of Object.entries({ 'package.json': '{"name":"script-lab","private":true}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  return dir;
}

test('a server component\'s next/script is an island of the shim; native still classifies it next/script', async () => {
  const dir = project({ 'app/page.tsx': 'export default () => null;\n' });
  const key = '[project]/node_modules/next/dist/client/script.js';
  fs.mkdirSync(path.join(dir, '.next/server/app'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.next/server/app/page_client-reference-manifest.js'),
    `globalThis.__RSC_MANIFEST={};globalThis.__RSC_MANIFEST["/page"]=${JSON.stringify({ clientModules: { [key]: { id: 313, name: '*', chunks: [], async: false } } })};`);
  const { discoverClientModules } = await import('../client-modules.ts');
  const { buildModuleMap } = await import('../module-map.ts');
  const found = discoverClientModules(dir, dir, 'release');
  assert.equal(found.idMap['313'], key);
  assert.match(found.modules.find((m) => m.key === key)!.file, /shims[\\/]next-script\.js$/);
  assert.equal((await buildModuleMap(dir, 'release'))['313'].builtin, 'next/script', 'native keeps its elements and decides by strategy');
});

test('next/script strategies and callbacks in JavaScriptCore, in Chrome 157\'s order', async () => {
  const dir = project({ 'app/lab.tsx': fs.readFileSync(fileURLToPath(new URL('./jsc/next-script-lab.tsx.fixture', import.meta.url)), 'utf8') });
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'no web island');
  const s = runScenario(outFile, 'next-script.js');
  assert.ok(s.ok, s.output);
});

for (const mode of ['release', 'dev'] as const) {
  test(`classic script declaring var document keeps its globals and callbacks (${mode})`, async () => {
    const dir = project({
      'app/page.tsx': '"use client"; export {default} from "next/script";',
      'scenario.js': `globalThis.__scenario = [{name:"script",run(){
        globalThis.priorDocument = Object.getOwnPropertyDescriptor(globalThis,"document");
        __nnMountIsland(-1,"[project]/app/page.tsx","default",JSON.stringify({id:"classic",
          children:"var document; var loadedFrom = document.currentScript.id; function readDoc(){return document}"}));
        __nnMountIsland(-2,"[project]/app/page.tsx","default",JSON.stringify({id:"local",
          children:"var document = {title:'local'}; var localTitle = document.title;"}));
      }},{name:"after script",run(){
        nn.check(globalThis.loadedFrom === "classic", "global var and currentScript");
        nn.check(globalThis.localTitle === "local", "an initialized var is local to this script's document binding");
        nn.check(typeof readDoc === "function" && readDoc() === __nnDocument, "callback retains document");
        const after = Object.getOwnPropertyDescriptor(globalThis,"document");
        nn.check(priorDocument ? after.get === priorDocument.get : !after, "preserve dev trap or absent release document");
        nn.check(__nnDocument.currentScript == null, "currentScript restored");
      }}]`,
    });
    const outFile = path.join(dir, 'islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    const s = runScenario(outFile, path.join(dir, 'scenario.js'));
    assert.ok(s.ok, s.output);
  });
}

// contrarian-review-2 (cr2-sec): a classic script's own `document` (rewritten to document-lite: evaluate's withDocument)
// past what a hand-written tokenizer misreads: regex literals holding a quote or `//` (gtag.js `/\//g`, PostHog
// `/[\s<>"]/`), `}` or a comment inside a nested template's `${}`. An outside scanner (395314b6d6) took `/'/` for a
// string and `/\//` for a line comment and left the rest of the line's `document`s alone: 3 of gtag.js's 6, all 9 of
// PostHog's array.js, 83 of axe-core's 95. MAIN's regex has them all.
test('a classic script\'s own `document` is document-lite past regex literals with quotes or `//` and nested templates', async () => {
  const { evaluate } = await import('../../runtime/shims/next-script.js');
  const g = globalThis as { __nnDocument?: unknown };
  const doc = { currentScript: null as unknown, title: '' };
  g.__nnDocument = doc;
  const warn = console.warn, warned: unknown[] = [];
  console.warn = (...a: unknown[]) => { warned.push(a); };
  try {
    const cases = [
      `var q = "a'b".replace(/'/g, "\\\\'"); document.title = "ok";`,
      `var r = /"/.test("x"); document.title = "ok";`,
      `var u = "a/b".replace(/\\//g, "-"); document.title = "ok";`,
      `var a=/^\\/\\//.test("//x");if(a){document.title="ok"}`,
      `var s="a/b".split(/\\//g);function xG(a){a=a===void 0?document:a;return a}xG().title="ok";`,
      `var i=/[\\s<>"]/.test(" ")&&typeof document>"u"?void 0:document;i.title="ok";`,
      'var t = `a ${ `}` } b`; document.title = "ok";',
      'var t = `a ${ /* } */ 1 } b`; document.title = "ok";',
      // what the rewrite must keep doing: a value after `?`, `case`, `(`; not a member or a property key
      'var o = {document: 1}; globalThis.document; document.title = Object.keys(o)[0] === "document" && (1 ? document : 0) === document ? "ok" : "no";',
      'var obj = { document: 1 }; document.title = obj.document === 1 && "open document now".length === 17 && / document /.test(" document ") ? "ok" : "no";',
      'document.title = `your document is ready`.length === 22 ? "ok" : "no";',
      'switch (document) { case document: document.title = "ok"; }',
    ];
    const failed = [];
    for (const code of cases) {
      doc.title = '';
      warned.length = 0;
      evaluate(code, null, 'case');
      if (doc.title !== 'ok' || warned.length) failed.push(code + ' -> ' + String((warned[0] as unknown[] | undefined)?.[1] ?? doc.title));
    }
    assert.deepEqual(failed, []);
  } finally {
    console.warn = warn;
    delete g.__nnDocument;
  }
});

// antigravity-security H5: a src redirected to http: (from an https app) or to file: is refused, as the initial src is
// (the fetched code runs with the islands' bridge, so a network attacker's 302 to plain http must not supply it)
test('next/script fetchScript: the final URL after redirects is checked as the src is (no http: from https, no file:)', async () => {
  const { fetchScript } = await import('../../runtime/shims/next-script.js');
  const g = globalThis as unknown as { location?: unknown; fetch: unknown };
  const had = Object.getOwnPropertyDescriptor(g, 'location'), fetch = g.fetch;
  Object.defineProperty(g, 'location', { value: { href: 'https://app.example/', protocol: 'https:' }, configurable: true });
  const body = new TextEncoder().encode('void 0').buffer;
  const served = (url: string) => { g.fetch = async () => ({ ok: true, status: 200, url, redirected: true, arrayBuffer: async () => body }); };
  try {
    served('https://cdn.example/a.js');
    assert.equal(await fetchScript('https://cdn.example/a.js'), 'void 0');
    for (const final of ['http://cdn.example/a.js', 'file:///var/mobile/x.js', 'FILE:///x.js']) {
      served(final);
      await assert.rejects(fetchScript('https://cdn.example/a.js'), /blocked/, final);
    }
    await assert.rejects(fetchScript('http://cdn.example/a.js'), /blocked/, 'the src itself');
  } finally {
    g.fetch = fetch;
    if (had) Object.defineProperty(g, 'location', had); else delete g.location;
  }
});

test('strict Hermes scripts can shadow document without replacing document-lite', async () => {
  const { evaluate } = await import('../../runtime/shims/next-script.js');
  const g = globalThis as typeof globalThis & {
    HermesInternal?: object; __nnDocument?: unknown; nnOne?: string; nnTwo?: () => string; nnStrict?: boolean;
  };
  const doc = { cookie: 'outer', currentScript: null };
  const warn = console.warn;
  const warnings: unknown[] = [];
  try {
    g.HermesInternal = {};
    g.__nnDocument = doc;
    console.warn = (...args) => { warnings.push(args); };
    evaluate('"use strict"; const document = {cookie:"local"}; globalThis.nnOne = document.cookie;', null, 'const');
    evaluate("'use strict'; let document = {cookie:'second'}; this.nnTwo = () => document.cookie;", null, 'let');
    evaluate('"use strict"; this.nnStrict = (function(){return this === undefined})(); this.nnOne += "/" + document.cookie;', null, 'next');
    assert.deepEqual(warnings, []);
    assert.equal(g.nnOne, 'local/outer');
    assert.equal(g.nnTwo?.(), 'second');
    assert.equal(g.nnStrict, true);
    assert.equal(Object.hasOwn(g, 'document'), false);
    assert.equal(doc.currentScript, null);
  } finally {
    console.warn = warn;
    delete g.nnOne;
    delete g.nnTwo;
    delete g.nnStrict;
    delete g.HermesInternal;
    delete g.__nnDocument;
  }
});

test('classic scripts read the font cookie when nested eval cannot see locals (Hermes)', async () => {
  const { evaluate } = await import('../../runtime/shims/next-script.js');
  const g = globalThis as typeof globalThis & { HermesInternal?: object; __nnDocument?: unknown; readFont?: () => string };
  const doc = { cookie: 'halo-font=inter', currentScript: null, documentElement: { dataset: { font: '' } } };
  const original = globalThis.eval;
  const warn = console.warn;
  const warnings: unknown[] = [];
  try {
    g.HermesInternal = {};
    g.__nnDocument = doc;
    // An eval indirection reproduces Hermes' global lookup even on V8.
    globalThis.eval = (source: string) => original(source);
    console.warn = (...args) => { warnings.push(args); };
    evaluate('document.documentElement.dataset.font = document.cookie.split("=")[1]; globalThis.readFont = () => document.documentElement.dataset.font; // trailing comment', null, 'font');
    assert.equal(doc.documentElement.dataset.font, 'inter');
    assert.equal(g.readFont?.(), 'inter');
    assert.equal(Object.hasOwn(g, 'document'), false);
    evaluate('/* app */ "use strict"; var privateFont = document.cookie; this.readFont = () => privateFont;', null, 'strict');
    assert.equal(g.readFont?.(), doc.cookie);
    assert.equal(Object.hasOwn(g, 'privateFont'), false);
    assert.deepEqual(warnings, []);
  } finally {
    globalThis.eval = original;
    console.warn = warn;
    delete g.readFont;
    delete g.HermesInternal;
    delete g.__nnDocument;
  }
});
