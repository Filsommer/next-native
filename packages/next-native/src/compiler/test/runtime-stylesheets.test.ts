// Run-time stylesheets in the DOM scan. npm-sample-2-fix made `document.createElement("style")` a DOM use (natively its
// rules never applied); since ui-sdk-native-gaps document-lite applies them (runtime/web/sheets.js), so a package that
// only creates a <style>, sets its text and puts it in <head> is native (UI SDK's writeStyle). Since edge-sileo-native the
// bundlers' CSS helper is too (style-inject, rollup-plugin-postcss's `inject`: react-type-animation's cursor; vaul's and
// sileo's `__insertCSS`): `document.head || document.getElementsByTagName("head")[0]`, `style.type`, a
// `document.createTextNode` appended to the <style>, its later text changes. A text node for any other element stays a
// DOM use (its importer a web island). What tree-shaking drops still needs no DOM.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/runtime-stylesheets.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { scanModule } from '../dom.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-runtime-sheets-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// react-type-animation 3.2.0's dist/esm/index.es.js, its stylesheet part as published (minified style-inject)
const TYPE_ANIMATION = '!function(e,t){void 0===t&&(t={});var r=t.insertAt;if(e&&"undefined"!=typeof document){var n=document.head||document.getElementsByTagName("head")[0],o=document.createElement("style");o.type="text/css","top"===r&&n.firstChild?n.insertBefore(o,n.firstChild):n.appendChild(o),o.styleSheet?o.styleSheet.cssText=e:o.appendChild(document.createTextNode(e))}}(".index-module_type__E-SaG::after {\\n  content: \'|\';\\n}\\n");\n'
  + 'import { createElement } from "react";\nexport function TypeAnimation() { return createElement("span", { className: "index-module_type__E-SaG" }, "TYPED"); }\n';
// rollup-plugin-postcss's styleInject, unminified, called at the module's top level
const STYLE_INJECT = 'function styleInject(css, ref) {\n  if (ref === void 0) ref = {};\n  var insertAt = ref.insertAt;\n'
  + '  if (!css || typeof document === "undefined") { return; }\n  var head = document.head || document.getElementsByTagName("head")[0];\n'
  + '  var style = document.createElement("style");\n  style.type = "text/css";\n  head.appendChild(style);\n  style.appendChild(document.createTextNode(css));\n}\n'
  + 'var css_248z = ".badge{color:red}";\nstyleInject(css_248z);\nimport { createElement } from "react";\nexport function Badge() { return createElement("b", { className: "badge" }, "BADGE"); }\n';
// a package whose sheet is only in a function the app never calls: tree-shaken, no DOM needed
const UNUSED = 'import { createElement } from "react";\nexport function injectTheme(css) { if (typeof document === "undefined") return; const s = document.createElement("style"); s.textContent = css; document.head.appendChild(s); }\n'
  + 'export function Plain() { return createElement("i", null, "PLAIN"); }\n';

// a typing effect that appends text nodes to its own element: a DOM use
const TEXT_ELSEWHERE = 'import { createElement, useEffect, useRef } from "react";\n'
  + 'export function Typer() { const r = useRef(null); useEffect(() => { r.current.appendChild(document.createTextNode("typed")); }, []); return createElement("p", { ref: r }); }\n';
// sileo 0.1.5's dist/index.js head (bunchee's helper; vaul ships the same), as published
const SILEO_HELPER = 'function __insertCSS(code) {\n  if (!code || typeof document == "undefined") return\n  let head = document.head || document.getElementsByTagName("head")[0]\n'
  + '  let style = document.createElement("style")\n  style.type = "text/css"\n  head.appendChild(style)\n'
  + '  ;style.styleSheet ? (style.styleSheet.cssText = code) : style.appendChild(document.createTextNode(code))\n}\n';

// UI SDK's writeStyle (foundation/platform/style.js), its DOM part as published in 0.1.0-beta.18
const WRITE_STYLE = 'function appendStyle(doc, id, css) {\n  const existing = doc.getElementById(id);\n  if (existing) { existing.textContent = css; return; }\n'
  + '  const style = doc.createElement("style");\n  style.id = id;\n  style.textContent = css;\n  const ours = doc.head.querySelectorAll(\':scope > style[id^="ui-sdk-"]\');\n'
  + '  if (ours.length) ours[ours.length - 1].after(style); else doc.head.prepend(style);\n}\n'
  + 'import { createElement, useLayoutEffect, useRef } from "react";\nexport function Hidden() { const r = useRef(null); useLayoutEffect(() => appendStyle(r.current.ownerDocument, "ui-sdk-hidden", "[hidden]{display:none}"), []); return createElement("p", { ref: r }, "HIDDEN"); }\n';

test('document.createElement("style") is document-lite; so is a text node that goes into one, not another', () => {
  const apis = (code: string, file = '/a/node_modules/x/index.js') => scanModule(code, file)?.apis ?? [];
  assert.deepEqual(apis(WRITE_STYLE), [], 'UI SDK\'s writeStyle: a <style> into <head>');
  assert.deepEqual(apis('export const f = (el) => { const s = el.ownerDocument.createElement("style"); s.textContent = "a{}"; el.ownerDocument.head.append(s); };'), [], 'a node\'s document');
  // (style-inject's createTextNode is under its `typeof document` test here: the build keeps that test the browser's
  // answer, runtimeSheetGuards, so the build test below sees it)
  assert.deepEqual(apis('export const f = () => typeof document !== "undefined" && document.createElement("div");'), [], 'another guarded element: its no-DOM path');
  // the bundlers' helper, unguarded: getElementsByTagName("head") and the text node are document-lite's
  assert.deepEqual(apis(SILEO_HELPER.replace('typeof document == "undefined"', 'false')), [], 'sileo\'s __insertCSS');
  assert.deepEqual(apis('let t; export function theme(css) { if (!t) { const s = document.createElement("style"); t = document.createTextNode(css); s.appendChild(t); document.head.appendChild(s); } else t.data = css; }'), [], 'a text node kept to change the sheet later');
  assert.deepEqual(apis('export const f = () => { const s = document.createElement("style"); const t = document.createTextNode("a{}"); s.insertBefore(t, null); document.head.append(s); };'), [], 'insertBefore');
  // a text node for something else: a DOM use
  assert.deepEqual(apis('export const f = (el) => el.appendChild(document.createTextNode("x"));'), ['document.createTextNode'], 'into an element');
  assert.deepEqual(apis('export const f = () => { const s = document.createElement("style"); const t = document.createTextNode("a{}"); s.appendChild(t); return t; };'), ['document.createTextNode'], 'returned');
  assert.deepEqual(apis('export const f = (el) => { const s = document.createElement("style"); const t = document.createTextNode("x"); el.append(t); };'), ['document.createTextNode'], 'bound, then put elsewhere');
  assert.deepEqual(apis('export const f = () => { const t = document.createTextNode("x"); t.splitText(1); };'), ['document.createTextNode'], 'a member document-lite\'s text node lacks');
  // getElementsByTagName answers an HTMLCollection (item / namedItem) of <head>, <html>, <body> or the page's elements;
  // no scripts natively: the loader snippet's `getElementsByTagName("script")[0].parentNode` stays a DOM use
  // (edge-sileo-native skeptic: native and throwing on the merge)
  assert.deepEqual(apis('export const f = () => document.getElementsByTagName("head").item(0);'), [], 'item(0)');
  assert.deepEqual(apis('export const f = (t) => document.getElementsByTagName(t).namedItem("x");'), [], 'a tag in a name');
  for (const c of ['document.getElementsByTagName("script")[0].parentNode', 'document.getElementsByTagName(`SCRIPT`)[0]', '__nnDocument.getElementsByTagName(`script`)[0]', 'el.ownerDocument.getElementsByTagName("script")[0]'])
    assert.deepEqual(apis(`export const f = (el) => ${c};`), ['document.getElementsByTagName'], c);
});

// dev decides as release (juno-gaps-triage fix: dev's document-probe rewrite once hid the rendered rescan's DOM uses)
for (const mode of ['release', 'dev'] as const) test(`${mode}: the bundlers' CSS helper (style-inject) and a plain run-time <style> are native, a text node for another element is a DOM use, tree-shaken sheets are none`, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  const pkg = (name: string, main: string) => ({
    [`node_modules/${name}/package.json`]: JSON.stringify({ name, version: '1.0.0', module: 'index.js', main: 'index.js' }),
    [`node_modules/${name}/index.js`]: main,
  });
  const files: Record<string, string> = {
    'package.json': '{"name":"sheets-lab","private":true}',
    ...pkg('type-anim', TYPE_ANIMATION), ...pkg('postcss-badge', STYLE_INJECT),
    ...pkg('unused-sheet', UNUSED), ...pkg('write-style', WRITE_STYLE), ...pkg('text-elsewhere', TEXT_ELSEWHERE),
    'app/typed.tsx': '"use client";\nimport { TypeAnimation } from "type-anim";\nexport default function T() { return <TypeAnimation />; }\n',
    'app/badge.tsx': '"use client";\nimport { Badge } from "postcss-badge";\nexport default function B() { return <Badge />; }\n',
    'app/plain.tsx': '"use client";\nimport { Plain } from "unused-sheet";\nexport default function P() { return <Plain />; }\n',
    'app/hidden.tsx': '"use client";\nimport { Hidden } from "write-style";\nexport default function H() { return <Hidden />; }\n',
    'app/owner.tsx': `"use client";
      import { useEffect, useState } from 'react';
      export default function Owner() {
        const [owner, set] = useState('');
        useEffect(() => set(document.styleSheets[0].ownerNode.nodeName), []);
        return <p>{owner}</p>;
      }`,
    'app/helper.tsx': `"use client";
      import { useEffect, useRef } from 'react';
      function put(a, e) { a[0] = e }
      export default function Helper() {
        const ref = useRef(null);
        useEffect(() => {
          const a = [document.createElement('style')];
          put(a, ref.current);
          a[0].appendChild(document.createTextNode('visible'));
        }, []);
        return <p ref={ref} />;
      }`,
    'app/typer.tsx': '"use client";\nimport { Typer } from "text-elsewhere";\nexport default function T() { return <Typer />; }\n',
    // (edge-sileo-native skeptic: getElementsByTagName's item() native; no scripts natively, so the loader's first script a web island)
    'app/gitem.tsx': '"use client";\nimport { useEffect, useState } from "react";\nexport default function C() { const [n, setN] = useState("before");\n  useEffect(() => { const head = document.getElementsByTagName("head").item(0); setN("head " + (head === document.head)); }, []);\n  return <p>{n}</p>; }\n',
    'app/gscript.tsx': '"use client";\nimport { useEffect, useState } from "react";\nexport default function C() { const [n, setN] = useState("before");\n  useEffect(() => { const first = document.getElementsByTagName("script")[0]; setN("first script parent " + (first.parentNode != null)); }, []);\n  return <p>{n}</p>; }\n',
  };
  fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  for (const e of fs.readdirSync(path.join(REPO, 'node_modules'))) if (e !== '.bin') fs.symlinkSync(path.join(REPO, 'node_modules', e), path.join(dir, 'node_modules', e));
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'islands.js'), mode });
  assert.ok(r.ok, r.error);
  const web = Object.fromEntries(r.web.map((m) => [m.key, m.reason]));
  assert.deepEqual(Object.keys(web).sort(), ['[project]/app/gscript.tsx', '[project]/app/helper.tsx', '[project]/app/owner.tsx', '[project]/app/typer.tsx'], JSON.stringify(r.web));
  assert.equal(web['[project]/app/typer.tsx'], 'auto');
  const why = r.web.find((m) => m.key === '[project]/app/typer.tsx')?.why;
  assert.match(why ?? '', /^auto: app\/typer\.tsx → text-elsewhere uses .*createTextNode/);
});

// The `document` global's `createElement("style")` (ui-sdk-native-gaps skeptic 1.1): scanned native, so the islands build
// must write it as document-lite (downloadLinks), or it throws natively (release: ReferenceError, dev: the no-DOM
// proxy's error) where it was a working web island before. Mounted in JavaScriptCore in both modes: the bare global in an
// effect, `window.document` / `globalThis.document` on a tap; every sheet's text must reach the natives.
const BARE = '"use client";\nimport { useEffect } from "react";\nconst L = globalThis.__skLog = [];\n'
  + 'function put(s, css) { s.textContent = css; document.head.appendChild(s); }\n'
  + 'export default function Lab() {\n'
  + '  useEffect(() => { try { put(document.createElement("style"), ".sk-bare { color: red }"); L.push("effect ok " + document.head.querySelectorAll("style").length); } catch (e) { L.push("effect THROW " + e); } }, []);\n'
  + '  const tap = () => { try { put(window.document.createElement(\'style\'), ".sk-win { color: blue }"); put(globalThis.document.createElement(`style`), ".sk-global { color: green }"); L.push("tap ok " + document.head.querySelectorAll("style").length); } catch (e) { L.push("tap THROW " + e); } };\n'
  + '  return <button onClick={tap}>inject</button>;\n}\n';
for (const mode of ['release', 'dev'] as const) test(`${mode}: the document global's createElement("style") mounts natively and its sheets reach the natives (JavaScriptCore)`, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'bare-'));
  fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'node_modules'));
  for (const e of fs.readdirSync(path.join(REPO, 'node_modules'))) if (e !== '.bin') fs.symlinkSync(path.join(REPO, 'node_modules', e), path.join(dir, 'node_modules', e));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"bare-sheet","private":true}');
  fs.writeFileSync(path.join(dir, 'app/lab.tsx'), BARE);
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'scanned native');
  const scenario = path.join(dir, 'scenario.js');
  fs.writeFileSync(scenario, `var sent = [];
var formOp = __nn.formOp;
__nn.formOp = function (op, id, arg) {
  if (op === "styleCascade") return JSON.stringify({ layers: [], runs: [0, 0, 0, 0, 1], end: 1 });
  if (op === "runtimeSheets") { sent.push(String(arg)); return ""; }
  return formOp.apply(this, arguments);
};
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/lab.tsx", "default", "{}"); } },
  { name: "tap", run: function () { nn.tap(nn.byText(-1, "inject")); } },
  { name: "wait", run: function () {} },
  { name: "check", run: function () {
    var log = globalThis.__skLog || [];
    nn.check(/^effect ok 1\\|(effect ok 2\\|)?tap ok [34]$/.test(log.join("|")), "log " + JSON.stringify(log)); // dev: StrictMode runs the effect twice
    var last = sent[sent.length - 1] || "";
    nn.check(['"sk-bare"', '"sk-win"', '"sk-global"'].every(function (c) { return last.indexOf(c) >= 0; }), "runtimeSheets " + sent.length + " " + last.slice(0, 400));
  } },
];
`);
  const s = runScenario(outFile, scenario);
  assert.ok(s.ok, s.output);
});

// vaul 0.9's dist (vela-eap-revamp-ios): its module body inserts the drawer's sheet with `document.createTextNode`. The
// importer is a web island (the scan sees that DOM use), but a native island that takes a plain part of the same file
// (shadcn's drawer.tsx: DrawerHeader / DrawerFooter are divs, native twins of the split) puts vaul in the native bundle,
// where its module body ran `document.createTextNode` on a missing `document` at load: every island of Vela's EAP app
// was blank ("undefined is not an object (evaluating 'document.createTextNode')"). The islands build writes that text node
// as document-lite's after the scan: the island kinds stay, the bundle loads, the sheet reaches the natives.
const VAUL = 'function __insertCSS(code) {\n  if (!code || typeof document == "undefined") return;\n  let head = document.head || document.getElementsByTagName("head")[0];\n'
  + '  let style = document.createElement("style");\n  style.type = "text/css";\n  head.appendChild(style);\n'
  + '  style.styleSheet ? (style.styleSheet.cssText = code) : style.appendChild(document.createTextNode(code));\n}\n'
  + 'import { createElement } from "react";\n__insertCSS("[data-vaul-drawer]{touch-action:none}.vaul-x{color:red}");\n'
  + 'export function Root(p) { return createElement("div", { "data-vaul-drawer": "" }, p.children); }\n';
for (const mode of ['release', 'dev'] as const) test(`${mode}: a module whose body inserts a sheet through document.createTextNode loads in the native bundle (vaul; JavaScriptCore)`, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'vaul-'));
  const files: Record<string, string> = {
    'package.json': '{"name":"vaul-lab","private":true}',
    'node_modules/vaul-like/package.json': JSON.stringify({ name: 'vaul-like', version: '0.9.1', module: 'index.mjs', main: 'index.mjs' }),
    'node_modules/vaul-like/index.mjs': VAUL,
    'app/drawer.tsx': '"use client";\nimport { Root } from "vaul-like";\nexport function Drawer(p) { return <Root {...p} />; }\nexport function DrawerHeader(p) { return <div className="hdr" {...p} />; }\n',
    'app/card.tsx': '"use client";\nimport { DrawerHeader } from "./drawer";\nexport default function Card() { return <DrawerHeader>HEADER</DrawerHeader>; }\n',
  };
  fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  for (const e of fs.readdirSync(path.join(REPO, 'node_modules'))) if (e !== '.bin') fs.symlinkSync(path.join(REPO, 'node_modules', e), path.join(dir, 'node_modules', e));
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode });
  assert.ok(r.ok, r.error);
  assert.ok(!r.web.some((m) => m.key === '[project]/app/card.tsx'), `card is native: ${JSON.stringify(r.web)}`);
  const scenario = path.join(dir, 'scenario.js');
  fs.writeFileSync(scenario, `var sent = [];
var formOp = __nn.formOp;
__nn.formOp = function (op, id, arg) {
  if (op === "styleCascade") return JSON.stringify({ layers: [], runs: [0, 0, 0, 0, 1], end: 1 });
  if (op === "runtimeSheets") { sent.push(String(arg)); return ""; }
  return formOp.apply(this, arguments);
};
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/card.tsx", "default", "{}"); } },
  { name: "wait", run: function () {} },
  { name: "check", run: function () {
    nn.check(nn.text(-1).indexOf("HEADER") >= 0, "the native island drew: " + nn.text(-1));
    // (dev evaluates the whole bundle before this scenario's formOp hook: the sheet is in document-lite's <head> there)
    var styles = [].slice.call(__nnDocument.head.querySelectorAll("style")).map(function (s) { return s.textContent; }).join("");
    var last = sent[sent.length - 1] || "";
    nn.check(styles.indexOf(".vaul-x{color:red}") >= 0 && (${mode === 'dev'} || last.indexOf("vaul-x") >= 0), "runtimeSheets " + sent.length + " " + last.slice(0, 300) + " | head " + styles.slice(0, 200));
  } },
];
`);
  const s = runScenario(outFile, scenario);
  assert.ok(s.ok, s.output);
});

// sileo (Edge's login toasts, edge-sileo-native): the helper runs at load, its importer is a native island, the sheet's
// text reaches the natives, a later change of the text node's data restyles, two helpers' sheets keep document order,
// and there is no `styleSheet` (Chrome's createTextNode branch); natives without a style table yet while the bundle
// loads (a device before the first page) get the sheets at the first island's mount. JavaScriptCore, both modes.
const TOASTS = SILEO_HELPER + '__insertCSS("[data-toast-a]{color:red}");\n__insertCSS("[data-toast-b]{color:blue}");\n'
  + 'let theme = null;\nexport function setTheme(css) { if (!theme) { const s = document.createElement("style"); theme = document.createTextNode(css); s.appendChild(theme); document.head.appendChild(s); } else theme.data = css; }\n'
  + 'import { createElement } from "react";\nexport function Toaster() { return createElement("section", { "data-toast-a": "" }, "TOASTER"); }\n';
for (const mode of ['release', 'dev'] as const) test(`${mode}: sileo's helper: a native island, its sheets in document order, a text node's later change restyles, the load-time sheets reach the natives at the first mount (JavaScriptCore)`, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'sileo-'));
  const files: Record<string, string> = {
    'package.json': '{"name":"sileo-lab","private":true}',
    'node_modules/toast-like/package.json': JSON.stringify({ name: 'toast-like', version: '0.1.5', main: 'index.js' }),
    'node_modules/toast-like/index.js': '"use client";\n' + TOASTS,
    'app/login.tsx': '"use client";\nimport { Toaster, setTheme } from "toast-like";\nexport default function Login() {\n'
      + '  return <div><Toaster /><button onClick={() => setTheme(".theme-one{color:green}")}>one</button><button onClick={() => setTheme(".theme-two{color:green}")}>two</button></div>;\n}\n',
  };
  fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  for (const e of fs.readdirSync(path.join(REPO, 'node_modules'))) if (e !== '.bin') fs.symlinkSync(path.join(REPO, 'node_modules', e), path.join(dir, 'node_modules', e));
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'login.tsx is native');
  const scenario = path.join(dir, 'scenario.js');
  fs.writeFileSync(scenario, `var sent = [], tableReady = false;
var formOp = __nn.formOp;
__nn.formOp = function (op, id, arg) {
  // (no style table while the bundle loads, as on a device before the app's first page)
  if (op === "styleCascade") return tableReady ? JSON.stringify({ layers: [], runs: [0, 0, 0, 0, 1], end: 1 }) : "";
  if (op === "runtimeSheets") { sent.push(String(arg)); return ""; }
  return formOp.apply(this, arguments);
};
var heads = function () { return [].slice.call(__nnDocument.head.querySelectorAll("style")).map(function (s) { return s.textContent; }).join("|"); };
globalThis.__scenario = [
  { name: "mount", run: function () { tableReady = true; __nnMountIsland(-1, "[project]/app/login.tsx", "default", "{}"); } },
  { name: "wait", run: function () {} },
  { name: "sent at the first mount", run: function () {
    var last = sent[sent.length - 1] || "";
    nn.check(last.indexOf("data-toast-a") >= 0 && last.indexOf("data-toast-b") >= 0, "the sheets the bundle inserted as it loaded reach the natives at the first mount: " + sent.length + " " + last.slice(0, 300));
  } },
  { name: "one", run: function () { nn.tap(nn.byText(-1, "one")); } },
  { name: "wait", run: function () {} },
  { name: "check one", run: function () {
    nn.check(nn.text(-1).indexOf("TOASTER") >= 0, "drew: " + nn.text(-1));
    var h = heads();
    nn.check(h === "[data-toast-a]{color:red}|[data-toast-b]{color:blue}|.theme-one{color:green}", "head in document order: " + h);
    var styles = __nnDocument.head.querySelectorAll("style");
    nn.check(styles[0].styleSheet === undefined && styles[0].type === "text/css" && styles[0].childNodes.length === 1 && styles[0].firstChild.nodeType === 3, "a <style> with one text node, no styleSheet");
    nn.check(__nnDocument.getElementsByTagName("head")[0] === __nnDocument.head, "getElementsByTagName('head')");
    var heads0 = __nnDocument.getElementsByTagName("head"), headStyles = __nnDocument.head.getElementsByTagName("style");
    nn.check(heads0.item(0) === __nnDocument.head && heads0.item(1) === null && heads0.namedItem("x") === null && headStyles.item(0) === styles[0]
      && typeof __nnDocument.getElementsByTagName("p").namedItem === "function", "getElementsByTagName: an HTMLCollection (item, namedItem)");
    var last = sent[sent.length - 1] || "";
    var a = last.indexOf("data-toast-a"), b = last.indexOf("data-toast-b"), t = last.indexOf("theme-one");
    nn.check(a >= 0 && a < b && b < t, "runtimeSheets in document order " + sent.length + " " + last.slice(0, 400));
  } },
  { name: "two", run: function () { nn.tap(nn.byText(-1, "two")); } },
  { name: "wait", run: function () {} },
  { name: "check two", run: function () {
    var last = sent[sent.length - 1] || "";
    nn.check(last.indexOf("theme-two") >= 0 && last.indexOf("theme-one") < 0, "the text node's change restyled: " + last.slice(0, 400));
    nn.check(heads().indexOf(".theme-two{color:green}") >= 0, "head " + heads());
  } },
];
`);
  const s = runScenario(outFile, scenario);
  assert.ok(s.ok, s.output);
});

// goober 2.2.0 (notistack's and react-hot-toast's CSS-in-JS; popular-libs-android-sweep skeptic 2.1): its getSheet as
// published (src/core/get-sheet.js + update.js, minus the SSR branch) runs on every css() call: it finds its <style> as
// `window._goober` (named access) and writes each rule into `style.firstChild.data`. Natively that text node was a new
// detached copy per read (the rules never applied: notistack's snackbar was plain text in the flow; live text nodes since
// edge-sileo-native) and `window._goober` was undefined (another <style> per call). Mounted in JavaScriptCore: one
// <style>, both rules reach the natives.
const GOOBER = 'let getSheet = (target) => { let el; return ((el = (target ? target.querySelector("#_goober") : window._goober) || ((el = document.createElement("style")), (el.id = "_goober"), el)),\n'
  + '  el.firstChild || (el.textContent = " "), (el.nonce = window.__nonce__), el.parentNode || (target || document.head).appendChild(el), el.firstChild); };\n'
  + 'let update = (css, sheet, append) => sheet.data.includes(css) || (sheet.data = append ? css + sheet.data : sheet.data + css);\n'
  + 'export function css(cls, rule) { update("." + cls + "{" + rule + "}", getSheet()); return cls; }\n';
const GOOBER_APP = '"use client";\nimport { useState } from "react";\nimport { css } from "goober-like";\n'
  + 'export default function Snack() {\n  const [open, setOpen] = useState(false);\n'
  + '  return <div className={css("go-root", "display:flex")}><button onClick={() => setOpen(true)}>show</button>{open && <div className={css("go-snack", "background-color:#313131")}>That was easy!</div>}</div>;\n}\n';
for (const mode of ['release', 'dev'] as const) test(`${mode}: goober's sheet (window._goober, rules written into its firstChild's data) reaches the natives as one <style> (JavaScriptCore)`, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'goober-'));
  const files: Record<string, string> = {
    'package.json': '{"name":"goober-lab","private":true}',
    'node_modules/goober-like/package.json': JSON.stringify({ name: 'goober-like', version: '2.2.0', module: 'index.mjs', main: 'index.mjs' }),
    'node_modules/goober-like/index.mjs': GOOBER,
    'app/snack.tsx': GOOBER_APP,
  };
  fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  for (const e of fs.readdirSync(path.join(REPO, 'node_modules'))) if (e !== '.bin') fs.symlinkSync(path.join(REPO, 'node_modules', e), path.join(dir, 'node_modules', e));
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'scanned native');
  const scenario = path.join(dir, 'scenario.js');
  fs.writeFileSync(scenario, `var sent = [];
var formOp = __nn.formOp;
__nn.formOp = function (op, id, arg) {
  if (op === "styleCascade") return JSON.stringify({ layers: [], runs: [0, 0, 0, 0, 1], end: 1 });
  if (op === "runtimeSheets") { sent.push(String(arg)); return ""; }
  return formOp.apply(this, arguments);
};
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/snack.tsx", "default", "{}"); } },
  { name: "tap", run: function () { nn.tap(nn.byText(-1, "show")); } },
  { name: "wait", run: function () {} },
  { name: "check", run: function () {
    var styles = [].slice.call(__nnDocument.head.querySelectorAll("style"));
    var last = sent[sent.length - 1] || "";
    nn.check(nn.text(-1).indexOf("That was easy!") >= 0, "the snackbar rendered: " + nn.text(-1));
    nn.check(styles.length === 1 && styles[0].textContent === " .go-root{display:flex}.go-snack{background-color:#313131}", "one <style>: " + styles.length + " " + JSON.stringify(styles.map(function (s) { return s.textContent; })));
    nn.check(last.indexOf("go-root") >= 0 && last.indexOf("go-snack") >= 0, "runtimeSheets " + sent.length + " " + last.slice(0, 300));
  } },
];
`);
  const s = runScenario(outFile, scenario);
  assert.ok(s.ok, s.output);
});

test('style factories, aliases, lists and instance fields stay scoped to the style writer', () => {
  const uses = (src: string) => scanModule(src, 'sheet.js')?.apis ?? [];
  assert.deepEqual(uses('export const all = () => document.styleSheets[0].cssRules'), ['document.styleSheets']);
  assert.deepEqual(uses('export function byTag(t){for (const s of document.styleSheets) if(s.ownerNode===t) return s}'), []);
  assert.deepEqual(uses('export function byTag(t){for(let i=0;i<document.styleSheets.length;i++) if(document.styleSheets[i].ownerNode===t) return document.styleSheets[i]}'), []);
  assert.deepEqual(uses('export function byTag(t){const a=t.getRootNode().styleSheets??document.styleSheets; for(let i=0,n=a.length;i<n;i++){const s=a[i];if(s.ownerNode===t)return s}}'), []);
  const make = 'function make() { const s = document.createElement("style"); document.head.appendChild(s); return s }';
  const clone = 'const tags = [make()]; const tag = tags[0]; tag.cloneNode(true); ';
  assert.deepEqual(uses(make + clone + 'tag.sheet.insertRule(".x{}")'), ['document.createElement']);
  assert.ok(uses(make + clone + 'tag.append(document.createTextNode(css))').includes('document.createTextNode'));
  for (const code of [
    'const s = make(), alias = s; alias.appendChild(document.createTextNode(css))',
    'const tags = [make()]; tags[0].append(document.createTextNode(css))',
    'const tags = [make()]; const state = {tags: []}; state.tags[0] = other; if (tags) tags[0].append(document.createTextNode(css))',
    'function put(a,e){a[0]=e} const tags=[]; put(tags,make()); tags[0].append(document.createTextNode(css))',
    'function last(a){return a[a.length-1]} const tags=[make()]; last(tags).append(document.createTextNode(css))',
    'const tags = []; const alias=tags; alias.push(make()); tags[0].append(document.createTextNode(css))',
    'const tags = []; tags.push(make()); const t = tags[tags.length - 1]; t.appendChild(document.createTextNode(css))',
    'function put(tag, css) { tag.appendChild(document.createTextNode(css)) } put(make(), css)',
    'class List { tags=[]; add(s){this.tags.push(s)} write(css){this.add(make());this.tags[0].append(document.createTextNode(css))} }',
    'class Writer { constructor() { this.el = make() } add(css) { const n = document.createTextNode(css); this.el.insertBefore(n, null) } }',
    'function Writer(){var self=this;this.add=function(tag){self.tags.push(tag)};this.tags=[]} var p=Writer.prototype; p.insert=function(css){this.add(make());var t=this.tags[this.tags.length-1];t.appendChild(document.createTextNode(css))}',
  ]) assert.deepEqual(uses(make + code), [], code);
  for (const code of [
    'const tags = [make()]; const alias = tags; alias.push(other); tags[0].append(document.createTextNode(css))',
    'const tags = [make()]; mutate(tags); tags[0].append(document.createTextNode(css))',
    'const tags = [make(), other]; tags[0].appendChild(document.createTextNode(css))',
    'const tags = []; tags.push(make()); tags.push(other); tags[0].appendChild(document.createTextNode(css))',
    'const tags = [make()]; tags[0] = other; tags[0].appendChild(document.createTextNode(css))',
    'const tag = make(); function put(tag){tag.append(document.createTextNode(css))} put(other)',
    'function put(tag){tag.append(document.createTextNode(css))} put(make()); put(other)',
    'const tag = make(); const t = document.createTextNode(css); tag.appendChild(t); returnIt({t})',
    'const tag = make(); const t = document.createTextNode(css); tag.appendChild(t); const get = () => t',
    'let s = make(); s = other; s.appendChild(document.createTextNode(css))',
    'const s = make(); s.insertBefore(other, document.createTextNode(css))',
  ]) assert.deepEqual(uses(make + code), ['document.createTextNode'], code);
});

test('a sheet inventory is not a runtime owner lookup', () => {
  for (const body of [
    'return document.styleSheets[0].ownerNode.nodeName',
    'return document.styleSheets.item(0).ownerNode',
    'const sheets=document.styleSheets; return sheets[0].ownerNode',
    'for(const s of document.styleSheets) if(s.ownerNode===t) return s; return document.styleSheets[0]',
    'return document.styleSheets.length /* .ownerNode */',
    'const a=document.styleSheets; for(let i=0,n=a.length;i<n;i++){const s=a[i];if(s.ownerNode===t)return s} return a[0]',
  ]) assert.deepEqual(scanModule('export function read(t){' + body + '}', 'inventory.js')?.apis, ['document.styleSheets'], body);
});

const indirectWrites = {
  property: 'const state = { tags }; state.tags[0] = ref.current',
  conditional: 'const dst = active ? tags : []; dst[0] = ref.current',
  pattern: '[tags[0]] = [ref.current]',
  parameter: 'function put(list = tags) { list[0] = ref.current } put()',
};

function listClient(mutation: string) {
  return `"use client";
    import { useEffect, useRef } from 'react';
    export default function Writer({ active = true }) {
      const ref = useRef(null);
      useEffect(() => {
        const tags = [document.createElement('style')];
        ${mutation};
        tags[0].appendChild(document.createTextNode('visible'));
      }, [active]);
      return <p ref={ref} />;
    }`;
}

for (const [name, mutation] of Object.entries(indirectWrites)) test(`indirect style list write via ${name} needs a DOM`, () => {
  assert.deepEqual(scanModule(listClient(mutation), 'writer.tsx')?.apis, ['document.createTextNode']);
});

for (const mode of ['release', 'dev'] as const) test(`${mode}: indirect style list writes select web islands`, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'lists-'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"lists","private":true}');
  for (const [name, mutation] of Object.entries({ ...indirectWrites, control: 'tags[0] = document.createElement("style")' })) {
    fs.writeFileSync(path.join(dir, 'app', name + '.tsx'), listClient(mutation));
  }
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'islands.js'), mode });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map(m => m.key).sort(), Object.keys(indirectWrites).map(name => `[project]/app/${name}.tsx`).sort());
});

test('writes through helper parameters reach the caller’s tag list', () => {
  for (const mutation of [
    'function put(a,e){a[0]=e} put(tags,ref.current)',
    'function put(a,e){const b=a; b.push(e)} put(tags,ref.current)',
    'function put(a,e){a.splice(0,1,e)} function pass(b){put(b,ref.current)} pass(tags)',
    'function pass(a){unknown(a)} pass(tags)',
    'function put(a=[]){a[0]=ref.current} put(tags)',
    'function put(a){const state={list:a}; state.list[0]=ref.current} put(tags)',
    '({list: [, tags[0] = ref.current]} = {list: []})',
    'const get=()=>tags; get()[0]=ref.current',
  ]) {
    const src = 'const tags=[document.createElement("style")]; ' + mutation + '; tags[0].appendChild(document.createTextNode("visible"))';
    assert.deepEqual(scanModule(src, 'helper.js')?.apis, ['document.createTextNode'], mutation);
  }
});

for (const mode of ['release', 'dev'] as const) test(`${mode}: insertion effects publish the new rules before the class commit`, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'insertion-'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"insertion","private":true}');
  fs.writeFileSync(path.join(dir, 'app/change.tsx'), `"use client";
    import { useInsertionEffect, useState } from "react";
    export default function Change() {
      const [on, set] = useState(false);
      const name = on ? 'second' : 'first';
      useInsertionEffect(() => {
        const tag = document.createElement('style');
        document.head.appendChild(tag);
        tag.appendChild(document.createTextNode('.text-' + name + '{color:blue}'));
        tag.sheet.insertRule('.' + name + '{color:red}');
        return () => tag.remove();
      }, [name]);
      return <button className={name} onClick={() => set(true)}>change</button>;
    }`);
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, []);
  const scenario = path.join(dir, 'scenario.js');
  fs.writeFileSync(scenario, `
    var order = [], commit = __nn.commit, formOp = __nn.formOp;
    __nn.formOp = function(op, id, arg) {
      if (op === 'styleCascade') return JSON.stringify({layers:[],runs:[0,0,0,0,1],end:1});
      if (op === 'runtimeSheets') {
        var classes = JSON.parse(arg).classes;
        order.push('rules ' + Object.keys(classes).sort().join(','));
        return '';
      }
      return formOp.apply(this, arguments);
    };
    __nn.commit = function(ops) {
      if (ops.includes('className')) order.push(ops.includes('second') ? 'commit second' : 'commit first');
      return commit.apply(this, arguments);
    };
    globalThis.__scenario = [
      { name:'mount', run:function(){ __nnMountIsland(-1, '[project]/app/change.tsx', 'default', '{}'); } },
      { name:'tap', run:function(){ nn.tap(nn.byText(-1, 'change')); } },
      { name:'check', run:function(){
        nn.check(order.join('|') === 'rules first,text-first|commit first|rules second,text-second|commit second', order.join('|'));
      } }
    ];`);
  const s = runScenario(outFile, scenario);
  assert.ok(s.ok, s.output);
});

for (const mode of ['release', 'dev'] as const) test(`${mode}: server-only pages install and retire Flight styles even with identical script lists`, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'server-'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"server","private":true}');
  fs.writeFileSync(path.join(dir, 'app/page.tsx'), 'export default function Page(){return <style>{".first{color:red}"}</style>}');
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode });
  assert.ok(r.ok, r.error);
  const { islandsManifest } = await import('../islands-manifest.ts');
  assert.equal(islandsManifest(r).islands, 'islands.js');
  assert.ok(!r.webApisLeftOut?.includes('RuntimeStylesheets'));
  const scenario = path.join(dir, 'scenario.js');
  fs.writeFileSync(scenario, `
    var order = [], formOp = __nn.formOp, page;
    __nn.formOp = function(op, id, arg) {
      if (op === 'head') return JSON.stringify(page);
      if (op === 'styleCascade') return JSON.stringify({layers:[],runs:[0,0,0,0,1],end:1});
      if (op === 'runtimeSheets') {
        order.push(Object.keys(JSON.parse(arg).classes).join(','));
        return '';
      }
      return formOp.apply(this, arguments);
    };
    globalThis.__scenario = [
      { name:'head', run:function(){
        page = {head:[{tag:'style',attrs:{},text:'.first{color:red}'}]};
        __nnBoot(true);
      } },
      { name:'body', run:function(){
        page = {body:[{tag:'style',attrs:{type:'text/css'},text:'.second{color:blue}'},
          {tag:'style',attrs:{type:'text/plain'},text:'.ignore{color:pink}'},
          {tag:'style',attrs:{media:'print'},text:'.paper{color:black}'}]};
        __nnBoot(true);
      } },
      { name:'leave', run:function(){ page = {}; __nnBoot(false); } },
      { name:'check', run:function(){ nn.check(order.join('|') === 'first|second|', JSON.stringify(order)); } }
    ];`);
  const s = runScenario(outFile, scenario);
  assert.ok(s.ok, s.output);
});

test('release: Next inlineCss keeps the stylesheet reader without literal style tags', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'inline-'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"inline","private":true}');
  fs.writeFileSync(path.join(dir, 'next.config.mjs'), 'export default {experimental:{inlineCss:true}}');
  fs.writeFileSync(path.join(dir, 'app/page.tsx'), 'export default function Page(){return <p>Hi</p>}');
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'islands.js'), mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.equal(r.serverStyles, true);
  assert.ok(!r.webApisLeftOut?.includes('RuntimeStylesheets'));
});
