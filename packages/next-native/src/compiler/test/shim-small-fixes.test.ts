// shim-small-fixes (popular-libs-shim-audit rows 4, 5, 9): the DOM scan reads Apollo's
// `typeof maybe(() => window.document.createElement)` as a feature test, and streamdown's remaining DOM uses as ones
// document-lite answers (a focus trap comparing with <body>, a portal container a helper returns, a PNG export's canvas
// whose code checks for a 2D context; parse5's tree adapter method named createTextNode); react-textarea-autosize is a
// shim over native `field-sizing: content` (test/jsc/small-fixes.js: JavaScriptCore; Android runs the same JS on Hermes).
// Each fails on MAIN 7e445a65.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/shim-small-fixes.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands, scanModule } from '../index.ts';
import { bareDocuments } from '../dom.ts';
import { bundleText, runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-small-fixes-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const scan = (code: string) => scanModule(code, '/app/node_modules/lib/index.js');
const apis = (code: string) => scan(code)?.apis ?? [];

test('scan: a thunk inside a typeof is a feature test (Apollo\'s canUseDOM); a bare call or a block thunk is not', () => {
  // MAIN: ["window.document"]
  assert.deepEqual(apis('import { maybe } from "./globals";\nexport const canUseDOM = typeof maybe(() => window.document.createElement) === "function";'), []);
  assert.deepEqual(apis('export const d = maybe(() => window.document.createElement);'), ['window.document'], 'not in a typeof');
  assert.deepEqual(apis('export const t = typeof maybe(() => { return window.document.body; });'), ['window.document'], 'a block body');
  assert.deepEqual(apis('export const t = typeof maybe(() => window.document.createElement("div"));'), ['window.document'], 'a call, not a read');
});

test('scan: document.body compared, or returned as a portal\'s container, is document-lite\'s (and written as such)', () => {
  // MAIN: ["document.body"] for each
  assert.deepEqual(apis('export const trap = (c, e) => { if (e.target !== document.body && !c.contains(e.target)) return; };'), []);
  const portal = 'import { createPortal } from "react-dom";\nvar target = (p) => { let t = typeof p == "function" ? p() : p; return t != null ? t : document.body; };\n'
    + 'export const Modal = ({ portal, children }) => createPortal(children, target(portal));\n';
  assert.ok(!scan(portal)?.apis.includes('document.body'), JSON.stringify(scan(portal)));
  assert.deepEqual(apis('var target = () => document.body;\nexport const f = () => mount(1, target());'), ['document.body'], 'a helper not given to createPortal');
  assert.deepEqual(apis('export const f = (x) => { const b = document.body; return x === b; };'), ['document.body'], 'kept in a name');
  const rewrite = (code: string) => bareDocuments().transform.handler(code, '/app/node_modules/lib/index.js')?.code ?? code;
  assert.equal(rewrite('export const trap = (e) => e.target !== document.body;'), 'export const trap = (e) => e.target !== __nnDocument.body;');
  assert.match(rewrite(portal), /return t != null \? t : __nnDocument\.body;/);
});

test('scan: a canvas whose code checks it got a 2D context is document-lite\'s (streamdown\'s PNG export); one drawn on unchecked is not', () => {
  const png = 'export const toPng = (svg) => new Promise((ok, fail) => { const img = new Image(); img.onload = () => {\n'
    + '  let c = document.createElement("canvas"); c.width = img.width; c.height = img.height;\n  let ctx = c.getContext("2d");\n'
    + '  if (!ctx) { fail(new Error("no 2D context")); return; }\n  ctx.drawImage(img, 0, 0); c.toBlob((b) => ok(b), "image/png");\n}; img.src = svg; });\n';
  assert.deepEqual(apis(png), [], JSON.stringify(scan(png))); // MAIN: [".getContext", "document.createElement"]
  assert.deepEqual(apis(png.replace('if (!ctx) { fail(new Error("no 2D context")); return; }\n', '')), ['.getContext', 'document.createElement'], 'no check');
  assert.deepEqual(apis('export const f = () => { const c = document.createElement("canvas"); c.getContext("2d").fillRect(0, 0, 1, 1); return 1; };'), ['.getContext', 'document.createElement'], 'used on the spot');
  assert.deepEqual(apis('export const f = (host) => { const c = document.createElement("canvas"); const x = c.getContext("2d"); if (!x) return; host.appendChild(c); };'), ['.getContext', 'document.createElement'], 'put in the page');
  // the test must come before any use and its null branch throw or reject: a fallback would be a wrong answer natively
  // (measure-lite's getTextWidth returning 0, not the width), a test after the use a TypeError on null
  const canvasUse = ['.getContext', 'document.createElement'];
  const measure = 'export function getTextWidth(text, font) { const canvas = document.createElement("canvas"); const context = canvas.getContext("2d"); if (!context) return 0; context.font = font; return context.measureText(text).width; }';
  assert.deepEqual(apis(measure), canvasUse, 'a fallback'); // MAIN 32ba8e9ef3: []
  assert.deepEqual(apis('export const w = (t) => { const c = document.createElement("canvas"); const ctx = c.getContext("2d"); ctx.font = "1px a"; const m = ctx.measureText(t); if (!ctx) throw new Error("x"); return m.width; };'), canvasUse, 'tested after the use'); // MAIN: []
  assert.deepEqual(apis('export const w = (t) => { const c = document.createElement("canvas"); const ctx = c.getContext("2d"); if (ctx) { ctx.font = "1px a"; return ctx.measureText(t).width; } return 0; };'), canvasUse, 'if (ctx) {…}'); // MAIN: []
  assert.deepEqual(apis('export const w = (t) => { const c = document.createElement("canvas"); const ctx = c.getContext("2d"); return ctx?.measureText(t).width ?? 0; };'), canvasUse, 'ctx?.'); // MAIN: []
  assert.deepEqual(apis('export const w = (t) => { const c = document.createElement("canvas"); const ctx = c.getContext("2d"); if (!ctx) { console.error(new Error("x")); return 0; } return ctx.measureText(t).width; };'), canvasUse, 'logged, then a fallback');
  // what does count: a throw, a reject (streamdown 2.3.0's minified shape)
  assert.deepEqual(apis('export const w = (t) => { const c = document.createElement("canvas"); const ctx = c.getContext("2d"); if (ctx == null) throw new Error("no 2D"); return ctx.measureText(t).width; };'), [], 'throws');
  assert.deepEqual(apis('var vt=(e)=>new Promise((s,r)=>{let c=new Image;c.onload=()=>{let a=document.createElement("canvas");a.width=1;let d=a.getContext("2d");if(!d){r(new Error("Failed to create 2D canvas context for PNG export"));return}d.drawImage(c,0,0),a.toBlob(p=>{s(p)},"image/png")};c.src=e});export{vt};'), [], 'streamdown 2.3.0');
  // the build writes document-lite's createElement where the scan found it checked, only there
  const rewrite = (code: string) => bareDocuments().transform.handler(code, '/app/node_modules/lib/index.js')?.code ?? code;
  assert.match(rewrite(png), /let c = __nnDocument\.createElement\("canvas"\);/);
  const drawn = 'export const f = () => { const c = document.createElement("canvas"); c.getContext("2d").fillRect(0, 0, 1, 1); return 1; };';
  assert.equal(rewrite(drawn), drawn);
});

test('scan: a method of the module\'s own object named like a DOM member is no DOM use (parse5\'s tree adapter)', () => {
  const adapter = 'export const adapter = {\n  createTextNode(value) { return { nodeName: "#text", value }; },\n'
    + '  insertText(parent, text) { parent.childNodes.push(adapter.createTextNode(text)); },\n};\n';
  assert.deepEqual(apis(adapter), []); // MAIN: [".createTextNode"]
  assert.deepEqual(apis('export const f = (doc) => doc.createTextNode("x");'), ['.createTextNode'], 'a parameter\'s');
  assert.deepEqual(apis('let a = { createTextNode() {} };\na = other;\nexport const f = () => a.createTextNode("x");'), ['.createTextNode'], 'a name bound to something else too');
  assert.deepEqual(apis('const a = { appendChild() {} };\nexport const f = () => a.createTextNode("x");'), ['.createTextNode'], 'a member it does not have');
});

/** A project with stand-ins for the three packages, shaped as their published builds. */
function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  for (const e of fs.readdirSync(path.join(REPO, 'node_modules'))) if (!/^(react-textarea-autosize|apollo-like|streamdown-like|\.bin)$/.test(e)) fs.symlinkSync(path.join(REPO, 'node_modules', e), path.join(dir, 'node_modules', e));
  const all: Record<string, string> = {
    'package.json': '{"name":"small-fixes-lab","private":true}',
    'node_modules/react-textarea-autosize/package.json': '{"name":"react-textarea-autosize","version":"8.5.9","module":"index.js","main":"index.js"}',
    'node_modules/react-textarea-autosize/index.js': 'export default function T() { const t = document.createElement("textarea"); document.body.appendChild(t); return "REAL_AUTOSIZE"; }\n',
    'node_modules/apollo-like/package.json': '{"name":"apollo-like","version":"1.0.0","type":"module","module":"index.js","sideEffects":false}',
    'node_modules/apollo-like/index.js': 'import { maybe } from "./maybe.js";\nexport const canUseDOM = typeof maybe(() => window.document.createElement) === "function";\n'
      + 'export function useQuery() { return { data: canUseDOM ? "apollo-native-code" : "server" }; }\n',
    'node_modules/apollo-like/maybe.js': 'export function maybe(thunk) { try { return thunk(); } catch {} }\n',
    'node_modules/streamdown-like/package.json': '{"name":"streamdown-like","version":"1.0.0","type":"module","module":"index.js","sideEffects":false}',
    'node_modules/streamdown-like/index.js': 'import { jsx } from "react/jsx-runtime";\nimport { useEffect } from "react";\nimport { createPortal } from "react-dom";\n'
      + 'var target = (p) => { let t = typeof p == "function" ? p() : p; return t != null ? t : document.body; };\n'
      + 'var toPng = (src) => new Promise((ok, fail) => { let img = new Image(); img.onload = () => { let c = document.createElement("canvas"); let ctx = c.getContext("2d"); if (!ctx) { fail(new Error("no 2D")); return; } ctx.drawImage(img, 0, 0); c.toBlob(ok); }; img.src = src; });\n'
      + 'var download = (name, text) => { let url = URL.createObjectURL(new Blob([text])); let a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url); };\n'
      + 'var adapter = { createTextNode(value) { return { value }; }, insert(p, t) { p.push(adapter.createTextNode(t)); } };\n'
      + 'export function Streamdown({ children, portal, open }) {\n'
      + '  useEffect(() => { if (!open) return; let f = (e) => { if (e.key === "Tab" && e.target !== document.body) e.preventDefault(); }; document.addEventListener("keydown", f); return () => document.removeEventListener("keydown", f); }, [open]);\n'
      + '  let nodes = []; adapter.insert(nodes, children);\n'
      + '  return jsx("div", { children: [nodes.map((n) => n.value).join("") + "streamdown-native-code", jsx("button", { onClick: () => toPng("x").then(() => download("a.png", "x")), children: "png" }), open ? createPortal(jsx("div", { children: "full" }), target(portal)) : null] });\n}\n',
    ...files,
  };
  for (const [file, src] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

test('islands build: Apollo, streamdown and react-textarea-autosize stand-ins render natively (both platforms, release)', async () => {
  const dir = project({
    'app/apollo.tsx': '"use client";\nimport { useQuery } from "apollo-like";\nexport default function A() { return <p>{useQuery().data}</p>; }\n',
    'app/answer.tsx': '"use client";\nimport { Streamdown } from "streamdown-like";\nexport default function S() { return <Streamdown open={false}>{"# hi"}</Streamdown>; }\n',
    'app/input.tsx': '"use client";\nimport TextareaAutosize from "react-textarea-autosize";\nexport default function I() { return <TextareaAutosize minRows={2} maxRows={6} />; }\n',
  });
  for (const platform of ['ios', 'android'] as const) {
    const outFile = path.join(dir, platform, 'islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode: 'release', platform });
    assert.ok(r.ok, r.error);
    // MAIN: apollo.tsx (window.document), answer.tsx (.createTextNode, .getContext, document.body, document.createElement), input.tsx
    assert.deepEqual(r.web.map((m) => m.key), [], 'no web island: ' + JSON.stringify(r.web.map((m) => m.why)));
    const code = bundleText(outFile);
    assert.ok(!code.includes('REAL_AUTOSIZE') && code.includes('fieldSizing'), 'the textarea shim, not the package');
    assert.ok(code.includes('apollo-native-code') && code.includes('streamdown-native-code'));
    assert.match(code, /__nnDocument\.createElement\(["'`]canvas["'`]\)/, 'the PNG export\'s canvas is document-lite\'s');
    assert.match(code, /!==\s*__nnDocument\.body/, 'the focus trap compares with document-lite\'s <body>');
    assert.match(code, /:\s*__nnDocument\.body/, 'the portal container helper returns document-lite\'s <body>');
  }
});

test('react-textarea-autosize\'s shim, a Blob download and a canvas without a 2D context in JavaScriptCore (dev)', async () => {
  const dir = project({ 'app/lab.tsx': fs.readFileSync(fileURLToPath(new URL('./jsc/small-fixes-lab.tsx.fixture', import.meta.url)), 'utf8'),
    'next.config.js': 'module.exports = { reactStrictMode: false };\n' });
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'dev' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'no web island');
  const s = runScenario(outFile, 'small-fixes.js');
  assert.ok(s.ok, s.output);
});
