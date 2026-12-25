// dom-scan-matches-lite: the DOM scan and document-lite read one table (runtime/web/document-members.js). Each list
// here is checked against the objects web/document.js makes, both ways, and the scan against the table: before, the scan
// counted `document.querySelector(".x")` and `document.referrer` as DOM use (Edge's AuthProvider, language dialog and
// landing analytics became web islands) while document-lite answered the first and lacked the second.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/document-members.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands, scanModule } from '../index.ts';
import { runScenario } from './jsc.ts';
import { DOCUMENT_MEMBERS } from '../dom.ts';
import { LITE, PARTIAL } from '../../runtime/web/document-members.js';

/** An object's members, own and inherited (not Object.prototype's, nor the probe's in front of it), without the runtime's own (`$nn…`, `$up`, an island
 *  element's `nnId` / `fiber`, a head node's `attrs` / `props`). */
function members(o: object): string[] {
  const out = new Set<string>();
  for (let p = o; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    for (const k of Reflect.ownKeys(p)) if (typeof k === 'string' && !/^\$/.test(k) && !['nnId', 'fiber', 'attrs', 'props', 'constructor'].includes(k)) out.add(k);
  }
  return [...out].sort();
}

test('document-lite has exactly the members the table lists, per receiver', async () => {
  const { document, pageProto } = await import('../../runtime/web/document.js');
  const objects = { document, head: document.head, documentElement: document.documentElement, body: document.body, page: Object.create(pageProto) };
  for (const [receiver, object] of Object.entries(objects) as [keyof typeof LITE, object][]) {
    const table = [...new Set([...LITE[receiver], ...PARTIAL[receiver]])].sort();
    assert.equal(table.length, LITE[receiver].length + PARTIAL[receiver].length, `${receiver}: a member in both lists`);
    assert.deepEqual(members(object), table, `${receiver}: document-lite's members vs document-members.js`);
  }
  assert.equal(document.referrer, '', 'no document led here');
  assert.equal(document.querySelector('.none-here'), null, 'any selector: a query (no native page in tests: none)');
});

test('the DOM scan reads the table: LITE members are no DOM use on any receiver form, what document-lite lacks is', () => {
  const apis = (code: string) => scanModule(code, 'x.js')?.apis ?? [];
  assert.equal(DOCUMENT_MEMBERS, LITE.document);
  for (const m of LITE.document) {
    for (const form of [`document.${m}`, `window.document.${m}`, `el.ownerDocument.${m}`, `el.getRootNode().${m}`]) {
      assert.deepEqual(apis(`export const f = (el, x) => [${form}, ${form}?.(x)];`), [], form);
    }
  }
  for (const m of LITE.head) assert.deepEqual(apis(`export const f = () => document.head.${m};`), [], `document.head.${m}`);
  for (const m of LITE.documentElement) assert.deepEqual(apis(`export const f = () => document.documentElement.${m};`), [], `document.documentElement.${m}`);
  for (const m of LITE.body) assert.deepEqual(apis(`export const f = (el) => el.ownerDocument.body.${m};`), [], `<a node's document>.body.${m}`);
  // the members document-lite has for some forms only, used otherwise; and members it has not
  for (const m of ['createElement', 'createElementNS', 'createTextNode', 'getSelection', 'createDocumentFragment', 'createRange', 'elementsFromPoint', 'execCommand']) {
    assert.deepEqual(apis(`export const f = (x) => document.${m}(x);`), [`document.${m}`], `document.${m}`);
  }
  assert.deepEqual(apis('export const f = () => document.head.remove();'), ['document.head.remove']);
  assert.deepEqual(apis('export const f = () => document.documentElement.requestFullscreen();'), ['document.documentElement.requestFullscreen']);
});

// Edge's three causes as one client component (its shapes, not its code): a theme lock found by an attribute query, the
// tab stops a dialog keeps focus in, the referrer an analytics event sends, the body class its theme sync sets through
// an optional chain. MAIN made it a web island; now it builds
// native and its queries and referrer answer in JavaScriptCore from document-lite (the native page's rows: formOp "query").
const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-docmembers-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const KEY = '[project]/app/theme.tsx';
const THEME = `"use client";
import { useEffect, useState } from "react";
export function Theme() {
  const [seen, setSeen] = useState("none");
  useEffect(() => {
    const lock = document.querySelector('[data-theme-lock="dark"]') ? "dark" : "auto";
    const stops = document.querySelectorAll("a[href], button:not([disabled])").length;
    document.body?.classList.toggle("dark-mode", lock === "dark");
    setSeen(lock + " " + stops + " [" + document.referrer + "] " + window.document.location.pathname + " " + document.body.className);
  }, []);
  return <p>{"theme " + seen}</p>;
}
`;
test('a client component querying the document and reading its referrer builds native and runs (JavaScriptCore)', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.mkdirSync(path.join(dir, 'node_modules'));
  for (const e of fs.readdirSync(path.join(REPO, 'node_modules'))) if (e !== '.bin') fs.symlinkSync(path.join(REPO, 'node_modules', e), path.join(dir, 'node_modules', e));
  const manifest = `globalThis.__RSC_MANIFEST = { "/page": {"clientModules":{"${KEY}":{"id":"0"}}} };`;
  for (const [file, src] of Object.entries({ 'app/theme.tsx': THEME, '.next/server/app/page_client-reference-manifest.js': manifest })) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), [], JSON.stringify(r.dom));
  fs.writeFileSync(path.join(dir, 'scenario.js'), `var formOp = __nn.formOp;
var rows = [[-1, "html", -1, {}], [-2, "main", 0, { "data-theme-lock": "dark" }], [-3, "a", 1, { href: "/x" }], [-4, "button", 1, {}], [-5, "button", 1, { disabled: "" }]];
__nn.formOp = function (op) { return op === "query" ? JSON.stringify(rows) : formOp.apply(this, arguments); };
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "${KEY}", "Theme", "{}"); } },
  { name: "wait", run: function () {} },
  { name: "read", run: function () { console.warn("DM " + JSON.stringify(nn.tree(-1))); } },
];
`);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.match(s.output, /theme dark 2 \[\] \/ dark-mode/, s.output);
  assert.doesNotMatch(s.output, /threw natively|EXCEPTION|js ERROR/, s.output);
});

// The skeptic's regression: with every query document-lite's, a
// component that uses what it found on a SERVER-rendered element (a page node) stays native, and a member a page node
// lacked threw in its effect and took the page down ("This page couldn't load"), where MAIN's web island found nothing.
// Each shape here threw before; now it runs, and what it changes reaches native's op for that element.
const SHAPES = [
  'document.querySelector(".site-header")?.classList.add("scrolled")',
  'document.querySelectorAll("section").forEach((s) => s.classList.add("visible"))',
  'document.querySelector("html").classList.toggle("dark", true)',
  'document.querySelector("body").style.overflow = "hidden"',
  'document.querySelector("main")?.scrollTo({ top: 0 })',
  'document.querySelector("[data-menu]")?.addEventListener("click", () => {})',
  'document.querySelector("input[name=q]")?.focus()',
  'document.querySelector("button.submit")?.click()',
  'document.querySelector(".toast")?.remove()',
  '(() => { const el = document.querySelector(".bar"); if (el) el.style.width = "50%"; return el.style.width; })()',
  'document.querySelector("[data-state]")?.dataset.state',
  'document.querySelector("nav")?.querySelectorAll("a").length',
  'document.querySelector("ul")?.children.length',
  'document.getElementById("site-header")?.classList.toggle("open")',
];
const PAGE = `"use client";
import { useEffect, useState } from "react";
export function Page() {
  const [seen, setSeen] = useState("none");
  useEffect(() => {
    const out = [${SHAPES.map((x) => `(() => { try { return JSON.stringify(${x}) ?? "-"; } catch (e) { return "THREW " + e.message; } })()`).join(', ')}];
    setSeen(out.join(" | ") + " | html=" + document.documentElement.className);
  }, []);
  return <p>{"page " + seen}</p>;
}
`;
test('a native component uses what it queried on server-rendered elements: no throw, native ops by element', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.mkdirSync(path.join(dir, 'node_modules'));
  for (const e of fs.readdirSync(path.join(REPO, 'node_modules'))) if (e !== '.bin') fs.symlinkSync(path.join(REPO, 'node_modules', e), path.join(dir, 'node_modules', e));
  const key = '[project]/app/page-nodes.tsx';
  const manifest = `globalThis.__RSC_MANIFEST = { "/page": {"clientModules":{"${key}":{"id":"0"}}} };`;
  for (const [file, src] of Object.entries({ 'app/page-nodes.tsx': PAGE, '.next/server/app/page_client-reference-manifest.js': manifest })) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), [], JSON.stringify(r.dom));
  fs.writeFileSync(path.join(dir, 'scenario.js'), `var formOp = __nn.formOp;
var rows = [[-1, "html", -1, {}], [-2, "body", 0, {}], [-3, "header", 1, { className: "site-header" }], [-4, "nav", 2, {}], [-5, "a", 3, { href: "/x" }],
  [-6, "main", 1, {}], [-7, "section", 5, {}], [-8, "section", 5, {}], [-10, "button", 5, { "data-menu": "" }], [-11, "input", 5, { name: "q" }],
  [-12, "button", 5, { className: "submit" }], [-13, "div", 5, { className: "toast" }], [-14, "div", 5, { className: "bar" }],
  [-15, "div", 5, { "data-state": "open" }], [-16, "ul", 5, {}], [-17, "li", 14, {}], [-18, "header", 1, { id: "site-header" }]];
var sent = [];
__nn.formOp = function (op, id, arg) {
  if (op === "query") return JSON.stringify(rows);
  if (op === "elementById") return JSON.parse(arg) === "site-header" ? JSON.stringify({ tag: "header" }) : "";
  if (op === "attributes" || op === "focus" || op === "click" || op === "scrollTo") sent.push(op + " " + id + " " + arg);
  return formOp.apply(this, arguments);
};
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "${key}", "Page", "{}"); } },
  { name: "wait", run: function () {} },
  { name: "read", run: function () { console.warn("DM " + JSON.stringify(nn.tree(-1))); console.warn("SENT " + JSON.stringify(sent)); } },
];
`);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.doesNotMatch(s.output, /THREW|threw natively|EXCEPTION|js ERROR/, s.output);
  assert.match(s.output, /page - \| - \| true \| \\"hidden\\" \| - \| - \| - \| - \| - \| \\"50%\\" \| \\"open\\" \| 1 \| 1 \| true \| html=dark/, s.output);
  const sent = JSON.parse(/SENT (\[.*\])/.exec(s.output)?.[1] ?? '[]') as string[];
  assert.deepEqual(sent, [
    'attributes -3 {"className":"site-header scrolled"}',
    'attributes -7 {"className":"visible"}', 'attributes -8 {"className":"visible"}',
    'scrollTo -6 {"y":0}',
    'focus -11 {}',
    'click -12 ',
    'attributes -18 {"className":"open"}',
  ]);
});
