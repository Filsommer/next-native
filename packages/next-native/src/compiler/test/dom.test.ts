// DOM fallback (SPEC §12): the DOM scan, `.native` variants, aliases, "use web" / auto web islands, dom.strict, the web
// islands page, and the proxy + dev trap in JavaScriptCore.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/dom.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands, buildWebIslands, scanModule, watchWebIslands, webIslandsCss } from '../index.ts';
import { bareDocuments, cjsNeedsDocument, domInstanceofChecks, domScan, downloadLinks, isoLayoutEffects, newScan } from '../dom.ts';
import { exportReach, summarize } from '../dom-exports.ts';
import { checkConfigAliases } from './config-aliases.ts';
import { runScenario } from './jsc.ts';
import { reachedKeys, readPack } from '../web-islands.ts';
import { webPage } from './web-page.ts';
import { WATCHER, watchSequence, within } from './within.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-dom-'));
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

test('scan: reading a CSS transform through either DOM matrix constructor needs a browser', () => {
  for (const ctor of ['DOMMatrix', 'DOMMatrixReadOnly']) {
    const read = `new ${ctor}(getComputedStyle(el).transform).m41`;
    assert.deepEqual(scanModule(`export function offset(el) { return ${read}; }`, 'offset.ts'),
      { apis: [ctor], guarded: [] });
    assert.deepEqual(scanModule(`export function offset(el) { return typeof ${ctor} === "function" ? ${read} : 0; }`, 'offset.ts'),
      { apis: [], guarded: [ctor] });
  }
});

test('scan: DOM globals, DOM-node members and react-dom entries; typeof guards, bindings and types', () => {
  const use = (code: string, file = 'x.tsx') => scanModule(code, file);
  assert.deepEqual(use('export const c = () => document.createElement("canvas");'), { apis: ['document.createElement'], guarded: [] });
  assert.deepEqual(use('const d = typeof document !== "undefined"; export const v = () => d && document.designMode;'),
    { apis: [], guarded: ['document.designMode'] }, 'SWR-style guard');
  assert.equal(use('export const v = () => document.activeElement;'), null, 'document.activeElement is document-lite (DOM/NNFocus)');
  assert.equal(use('export const v = () => document.visibilityState === "hidden" || document.cookie;'), null,
    'document-lite members (document.cookie, visibilityState…) are no DOM use: the islands bundle provides them');
  assert.equal(use('export const f = () => document.querySelector("#voting-form")?.requestSubmit();'), null, 'an #id query is document-lite');
  // dom-scan-matches-lite: document-lite answers every selector (the shown page's elements: web/document.js pageQuery)
  assert.equal(use('export const f = () => document.querySelector(".row");'), null, 'any other selector is document-lite too');
  assert.equal(use('export const f = (k) => document.querySelector(`[data-theme-lock="${k}"]`) ?? window.document.querySelectorAll(k);'), null, 'a computed selector, through window');
  assert.equal(use('export const f = () => document.referrer || document.location.host || document.URL;'), null, 'document.referrer, location, URL: document-lite');
  // document-head: the page's head is document-lite's (read-only): head queries, document.head's elements, document.title
  assert.equal(use('export const f = () => document.querySelector(\'meta[name="csrf-token"]\')?.getAttribute("content");'), null, 'a head query is document-lite');
  assert.equal(use('export const f = () => document.querySelectorAll("link[rel=alternate]").length + document.head.querySelector("title").textContent;'), null,
    'querySelectorAll of head elements, document.head.querySelector');
  assert.equal(use('export const f = () => document.querySelectorAll(".row");'), null, 'querySelectorAll of the page: document-lite');
  assert.deepEqual(use('export const f = () => document.createDocumentFragment();'), { apis: ['document.createDocumentFragment'], guarded: [] }, 'what document-lite lacks still needs a DOM');
  // (only a <style> can be added natively: the runtime throws for another element, which the scan sees made)
  assert.equal(use('export const f = (s) => document.head.appendChild(s);'), null, 'adding to the head: a run-time <style> (ui-sdk-native-gaps)');
  assert.equal(use('export const f = (s) => __nnDocument.head.insertBefore(s, null);'), null, 'rendered code: adding to the head (a run-time <style>)');
  assert.equal(use('export const f = () => { document.title = "x"; return __nnDocument.head.children.length; };'), null, 'document.title and the head\'s children');
  assert.equal(use('export const f = () => __nnDocument.querySelector(`#a`) || __nnDocument.cookie;'), null, 'rendered code: document-lite');
  // a download link (Rallly's CSV export): document-lite's <a> and body
  const download = 'const link = document.createElement("a"); link.setAttribute("download", "x.csv"); document.body.appendChild(link); link.click(); document.body.removeChild(link);';
  assert.equal(use(`export const f = () => { ${download} };`), null, 'a download link is document-lite');
  assert.equal(use(`export const f = () => { ${download.replaceAll('document.', '__nnDocument.')} };`), null, 'rendered code: document-lite');
  assert.deepEqual(use('export const f = () => document.createElement("canvas");'), { apis: ['document.createElement'], guarded: [] }, 'other elements need a DOM');
  assert.deepEqual(use('export const f = () => document.body.scrollHeight;'), { apis: ['document.body'], guarded: [] }, 'other uses of body need a DOM');
  assert.deepEqual(use('export const f = () => __nnDocument.body.querySelector("x");')?.apis, ['document.body'], 'rendered code: a DOM body');
  assert.equal(use('export const f = () => __nnDocument.body.classList.add("x");'), null, 'rendered code: document-lite\'s <body> classes');
  // element-leftovers: <body>'s attributes (react-remove-scroll-bar's lock counter) are document-lite's too, rewritten so
  assert.equal(use('export const f = () => document.body.id;'), null);
  const lock = 'const n = parseInt(document.body.getAttribute("data-scroll-locked") || "0", 10); document.body.setAttribute("data-scroll-locked", String(n + 1)); document.body.removeAttribute("data-x"); document.body.dataset.state = "";';
  assert.equal(use(`export const f = () => { ${lock} };`), null, '<body> attributes are document-lite');
  assert.equal((downloadLinks() as unknown as { transform: { handler: (code: string) => { code: string } } }).transform.handler(lock).code, lock.replaceAll('document.body.', '__nnDocument.body.'));
  // dom-scan-matches-lite: optional chains the scan reads as document-lite's <body> are rewritten too (Edge's theme sync
  // `document.body?.classList.toggle("dark-mode", …)` stayed `document` and threw natively)
  const optional = 'document.body?.classList.toggle("dark-mode", d); document?.body.style.overflow = "hidden";';
  assert.equal(use(`export const f = (d) => { ${optional} };`), null);
  assert.equal((downloadLinks() as unknown as { transform: { handler: (code: string) => { code: string } } }).transform.handler(optional).code,
    '__nnDocument.body?.classList.toggle("dark-mode", d); __nnDocument.body.style.overflow = "hidden";');
  // the islands build rewrites only those forms to document-lite; other uses of document stay as written (a <div> or
  // <span> is rewritten: document-lite's measuring element; the scan of the rendered code still decides if it is one)
  const rewrite = (downloadLinks() as unknown as { transform: { handler: (code: string) => { code: string } } }).transform.handler;
  assert.equal(rewrite(`${download} document.body.scrollTop = 0; document.body.style.overflow = "hidden"; document.createElement('div'); document.createElement('canvas');`).code,
    `${download.replace('document.createElement("a")', '__nnDocument.createElement("a")').replaceAll('document.body.', '__nnDocument.body.')} __nnDocument.body.scrollTop = 0; __nnDocument.body.style.overflow = "hidden"; __nnDocument.createElement("div"); document.createElement('canvas');`);
  // a private field named #document is the class's own document, not the global (pdf.js's DOMFilterFactory:
  // `this.#document.createElement("div")`, react-pdf): written as `this.#__nnDocument`, an undeclared private name, it
  // failed the islands build of the whole app (popular-libs-android-sweep)
  const priv = 'class F { #document; #window; constructor(d, w) { this.#document = d; this.#window = w; } f(x) { const div = this.#document.createElement("div"); this.#document.createElement("a"); this.#document.createElementNS("http://www.w3.org/2000/svg", "g"); this.#document.body.appendChild(div); this.#document.body.style.color = "red"; getComputedStyle(this.#document.body); createPortal(x, this.#document.body); return this.#window.document.createElement("span"); } }';
  assert.equal(rewrite(priv).code, priv, 'a private #document stays as written');
  assert.deepEqual(use('export const f = () => { const d = __nnDocument.createElement("div"); __nnDocument.body.appendChild(d); return d; };')?.apis, ['document.createElement'], 'rendered code: a <div> that leaves its function (a portal container) needs a DOM');
  // the page's scroll position: the root's (document.documentElement / scrollingElement) and <body>'s 0 (window-scroll)
  assert.equal(use('export const y = () => (document.documentElement.scrollTop || document.body.scrollTop) + document.scrollingElement.scrollHeight - document.documentElement.clientHeight;'), null);
  assert.equal(use('export const f = () => { document.scrollingElement.scrollTop = 500; document.documentElement.scrollTo({ top: 0, behavior: "smooth" }); window.scrollBy(0, 10); };'), null);
  assert.equal(use('export const f = () => { const el = document.scrollingElement; el.scrollTop = el.scrollHeight; };'), null, 'an alias of the root');
  assert.deepEqual(use('export const f = (n) => document.scrollingElement.appendChild(n);'), { apis: ['document.scrollingElement.appendChild'], guarded: [] });
  assert.equal(use('export const f = () => document.scrollingElement.getBoundingClientRect();'), null, 'the root\'s rect: document-lite\'s');
  // `instanceof HTMLElement` & co.: the islands' elements natively (prelude.js / forms.js __nnDomClass), so no DOM use is left
  const checks = (code: string) => (domInstanceofChecks() as unknown as { transform: { handler: (code: string, id: string) => { code: string } | null } }).transform.handler(code, 'x.tsx')?.code ?? null;
  assert.equal(checks('useEffect(() => () => { if (ref.current instanceof HTMLElement) ref.current.style.x = ""; }, [o]); const f = (e) => e.target instanceof window.Element || e instanceof SVGPathElement;'),
    'useEffect(() => () => { if (ref.current instanceof __nnDomClass("HTMLElement")) ref.current.style.x = ""; }, [o]); const f = (e) => e.target instanceof __nnDomClass("Element") || e instanceof __nnDomClass("SVGPathElement");');
  assert.equal(scanModule(checks('export function P({ children }) { useEffect(() => { const f = (e) => { if (e.target instanceof HTMLElement) {} }; document.addEventListener("keydown", f); return () => document.removeEventListener("keydown", f); }, []); return children; }')!, 'x.tsx'), null,
    'shadcn-v4\'s root provider needs no DOM');
  assert.equal(checks('export function Box({ as: Element }) { return x instanceof Element; }'), null, 'a binding of that name is left alone');
  assert.equal(checks('class Node {} export const n = (x) => x instanceof Node;'), null);
  assert.deepEqual(use('export const A = () => <div onClick={(e) => e.currentTarget.getRootNode().createRange().selectNode(e.currentTarget)} />;'),
    { apis: [], guarded: [], events: ['document.createRange'] }, 'inline event handlers: reported apart (what the root node, document-lite, lacks)');
  assert.equal(use('export const A = () => <div onClick={(e) => e.currentTarget.getRootNode().querySelector("input")?.focus()} />;'), null,
    'a query of the root node (document-lite) by any selector');
  assert.equal(use('export const A = () => <div onClick={(e) => e.currentTarget.parentElement?.querySelector("input")?.focus()} />;'), null,
    'querySelector on an element islands rendered: a host member (forms.js)');
  assert.deepEqual(use('export const A = () => jsx("div", { onPointerDown: function (e) { document.body.focus(); } });'),
    { apis: [], guarded: [], events: ['document.body'] }, 'compiled JSX too');
  assert.deepEqual(use('const f = () => document.body; export const A = () => <div onClick={() => document.body} ref={() => document.body} />;'),
    { apis: ['document.body'], guarded: [] }, 'a use outside handlers wins');
  assert.equal(use('export const f = () => __nnDocument.querySelector(".row");'), null, 'rendered code: document-lite\'s query');
  assert.equal(use('export const hidden = () => globalThis.document?.visibilityState === "hidden";'), null, 'optional chaining is a test');
  assert.equal(use('export const useLayoutEffect2 = globalThis?.document ? React.useLayoutEffect : () => {};'), null,
    'a chain in a test position (Radix\'s useLayoutEffect)');
  assert.equal(use('export const canUse = Boolean(window?.document) ? 1 : 0;'), null, 'Boolean(x) tests x');
  assert.deepEqual(use('export const canUseDOM = !!(window.document && window.document.createElement);'), { apis: [], guarded: ['window.document'] }, 'presence test');
  assert.equal(use('export { default as Image } from "./icons/image";'), null, 're-exported names are not uses');
  assert.equal(use('export function f(ref) { return ref.current.getBoundingClientRect().width + ref.current.scrollWidth + new ResizeObserver(f) + new IntersectionObserver(f); }'),
    null, "a ref's geometry and the observers are web APIs islands have (forms.js, web/observers.js)");
  assert.deepEqual(use('export function f(ref) { return ref.current.querySelector("x").insertAdjacentHTML("beforeend", "<b/>"); }'), { apis: ['.insertAdjacentHTML'], guarded: [] });
  assert.equal(use('export const w = () => window.getComputedStyle(x);'), null, 'an element\'s computed style: web/computed-style.js');
  assert.equal(use('var Image = AvatarImage; export const p = () => { const i = new window.Image(); i.src = "/a.png"; return i.complete && i.naturalWidth > 0; };'),
    null, 'preloading with new Image(): web/image.js (Radix Avatar)');
  assert.deepEqual(use('import { createPortal } from "react-dom"; import { createRoot } from "react-dom/client"; export { createPortal, createRoot };'),
    { apis: ['react-dom createPortal', 'react-dom/client'], guarded: [] });
  assert.equal(use('import Image from "next/image"; const document = {}; export const a = document.title, i = Image;'), null, 'bindings shadow globals');
  // a function's own binding shadows the global only inside it (pusher-js 8.x: `var document = context.getDocument()` in its
  // JSONP request, the global `document.body` read by Pusher's setup at evaluation: a ReferenceError natively)
  const pusher = 'function jsonp(context) { var document = context.getDocument(); return document.createElement("script"); }\n'
    + 'function onDocumentBody(cb) { if (document.body) cb(); }\nexport function setup(P) { onDocumentBody(P.ready); }';
  assert.deepEqual(use(pusher, '/a/node_modules/pusher-js/dist/web/pusher.js'), { apis: ['document.body'], guarded: [] });
  assert.equal(use('export function f(document) { return document.createElement("x"); }\nexport const g = (n) => { const document = parse(n); return document.children; };\n'
    + 'export function h() { var document = load(); function inner() { return document.title + document.children.length; } return inner; }', '/a/node_modules/lib/x.js'),
    null, 'parameters and locals shadow in their function and the functions inside it');
  assert.deepEqual(use('export const a = (Node) => Node.create();\nexport const b = () => new Node();', '/a/node_modules/lib/y.js'), { apis: ['Node'], guarded: [] }, "another function's parameter does not shadow");
  assert.equal(use('let el: HTMLElement | null = null; export const n = (x: Element) => (x as unknown as number) + 1;'), null, 'types are not uses');
  assert.equal(use('export const o = { document: 1, getBoundingClientRect: 2 }; export const s = "document";'), null, 'keys and strings are not uses');
  // canUseDOM (exenv, fbjs, rc-util, react-modal, @reach/utils): every operand of the chain is tested
  assert.deepEqual(use('export const canUseDOM = !!(typeof window !== "undefined" && window.document && window.document.createElement);'),
    { apis: [], guarded: ['window.document'] }, 'three-term presence test');
  assert.equal(use('export function Box({ as: Element = "div", children, ...Node }) { return [Element, children, Node]; }'), null, 'destructured parameters are bindings');
  assert.equal(use('const [Element, set] = useState(null); const { Image } = icons; export { Element, set, Image };'), null, 'destructured declarations are bindings');
  // a bare global in a test position throws in JavaScriptCore (it is undeclared): a use, not a guard
  assert.deepEqual(use('useEffect(() => { if (document) document.title = "x"; });'), { apis: ['document'], guarded: [] });
  assert.deepEqual(use('export const p = () => DOMParser && new DOMParser();'), { apis: ['DOMParser'], guarded: [] });
  assert.equal(use('export const mo = () => MutationObserver && new MutationObserver(() => {});'), null, 'MutationObserver: islands have it (web/mutation-observer.js)');
  assert.deepEqual(use('export const body = () => document?.body;'), { apis: ['document.body'], guarded: [] });
  assert.deepEqual(use('export function apply(t) { if (typeof document === "undefined") return; document.body.querySelector(t); }'),
    { apis: [], guarded: ['document.body'] }, 'a DOM member reached from a guarded global');
  assert.deepEqual(use('export const f = () => document.body.querySelector("x");'), { apis: ['document.body'], guarded: [] }, 'the same, unguarded');
  assert.equal(use('export const f = () => document.body.scrollTop = 0;'), null, '<body>\'s scrollTop: 0 in standards mode (document-lite)');
  // a modal's scroll lock (tailadmin's Modal) is document-lite's: no DOM use, so the modal stays native
  assert.equal(use('export function M() { useEffect(() => { document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = "unset"; }; }); }'), null);
  // <body>'s classes are document-lite's (shadcn-v4's ActiveThemeProvider)
  assert.equal(use('export function P() { useEffect(() => { Array.from(document.body.classList).filter((c) => c.startsWith("theme-")).forEach((c) => document.body.classList.remove(c)); document.body.classList.add("theme-x"); }); }'), null);
  // npm-sample-2-clusters: `innerHTML = <text without markup>` is the element's text in islands; anything that may hold
  // markup (countup.js' formatted value, a read) stays a DOM use
  assert.equal(use('export const f = (r, n) => { r.current.innerHTML = "1,234 &amp; up"; r.current.innerHTML = `${n * 2} items`; r.current.innerHTML = n > 1 ? Math.round(n) : ""; };'), null);
  assert.deepEqual(use('export const f = (el, v) => { el.innerHTML = v; };'), { apis: ['.innerHTML'], guarded: [] });
  assert.deepEqual(use('export const f = (el) => { el.innerHTML = "<b>x</b>"; };'), { apis: ['.innerHTML'], guarded: [] });
  assert.deepEqual(use('export const f = (el, n) => { el.innerHTML = `${n}`; };'), { apis: ['.innerHTML'], guarded: [] }, 'an unknown value');
  assert.deepEqual(use('export const f = (el) => { el.innerHTML += "x"; };'), { apis: ['.innerHTML'], guarded: [] }, 'a compound assignment writes markup');
  // inner-html-getter: reading innerHTML / outerHTML is native's serialization of the element (forms.js, web/document.js,
  // DOM/NNHTMLSerializer): an island's element, a page element, document-lite's <html> / <body> / <head>; writing markup
  // (outerHTML at all, or into <html> / <body> / <head>) still needs a DOM
  assert.equal(use('export const f = (el) => el.innerHTML;'), null, 'a read');
  assert.equal(use('export const f = (r) => [r.current?.innerHTML, r.current.outerHTML, `${r.current.innerHTML}`.length];'), null, 'reads');
  assert.deepEqual(use('export const f = (el) => { el.outerHTML = "<p>x</p>"; };'), { apis: ['.outerHTML'], guarded: [] }, 'outerHTML replaces the element');
  assert.deepEqual(use('export const f = (el) => { el.outerHTML = "x"; };'), { apis: ['.outerHTML'], guarded: [] }, 'even with text');
  assert.equal(use('export const f = () => [document.documentElement.innerHTML, document.documentElement.outerHTML, document.body.innerHTML, document.body.outerHTML, document.head.innerHTML];'), null, 'the document\'s markup');
  assert.equal(use('export const f = () => { const html = document.documentElement; return html.outerHTML; };'), null, 'through an alias of <html>');
  assert.deepEqual(use('export const f = () => { document.body.innerHTML = "<p>x</p>"; };'), { apis: ['document.body', 'document….innerHTML'], guarded: [] }, 'writing <body>');
  assert.deepEqual(use('export const f = () => { document.documentElement.innerHTML = ""; };'), { apis: ['document.documentElement.innerHTML'], guarded: [] }, 'writing <html>');
  assert.deepEqual(use('export const f = () => { document.head.innerHTML += "<meta>"; };'), { apis: ['document.head.innerHTML'], guarded: [] }, 'writing <head>');
  assert.deepEqual(use('export const f = () => { const html = document.documentElement; html.innerHTML = "x"; };'), { apis: ['document.documentElement.innerHTML'], guarded: [] }, 'writing through an alias');
  // (fix round) writes that are no `=`: destructuring targets and a for-in / for-of head; an object literal's value reads
  for (const code of ['[el.innerHTML] = a;', '({ h: el.innerHTML } = o);', '[el.innerHTML = "d"] = a;', '[...el.innerHTML] = a;', 'for (el.innerHTML of a);', 'for (el.innerHTML in o);'])
    assert.deepEqual(use(`export const f = (el, a, o) => { ${code} };`), { apis: ['.innerHTML'], guarded: [] }, code);
  assert.deepEqual(use('export const f = (el, a) => { [el.outerHTML] = a; };'), { apis: ['.outerHTML'], guarded: [] }, 'a destructured outerHTML');
  assert.equal(use('export const f = (el) => ({ h: el.innerHTML, list: [el.outerHTML] });'), null, 'reads in literals');
  // <html> for theming is document-lite's (a theme toggle, Mantine's color scheme): no DOM use, also when rendered
  assert.equal(use('export const f = () => { document.documentElement.classList.toggle("dark"); document.documentElement.setAttribute("data-theme", "dark"); };'), null);
  // <html>'s own listeners (ui-sdk-resizable-native: @ui-sdk's Resizable listens on `doc.documentElement`)
  assert.equal(use('export const f = (h) => { document.documentElement.addEventListener("pointerleave", h); document.documentElement.removeEventListener("pointerleave", h); };'), null);
  assert.equal(use('export const f = (e) => { const html = document.documentElement; html.addEventListener("pointerdown", e, true); return html.dispatchEvent(new Event("x")); };'), null, 'through an alias');
  // <body>'s own listeners (client-first-frame: Vela's landing listens for Enter on document.body)
  assert.equal(use('export const f = (h) => { document.body.addEventListener("keydown", h); document.body.removeEventListener("keydown", h); };'), null);
  assert.equal(use('export const f = () => __nnDocument.documentElement.classList.add("x");'), null, 'rendered code');
  assert.equal(use('const root = () => document.documentElement; export const f = (s) => root()?.setAttribute("data-mantine-color-scheme", s);'), null,
    'Mantine passes <html> around (getRootElement)');
  // an alias of <html> is document-lite's too (shadcn-admin's theme provider); a name also bound to a DOM node is not
  assert.equal(use('export function P({ children }) { useEffect(() => { const doc = document.documentElement; doc.classList.toggle("dark", false); doc.style.colorScheme = "dark"; }, []); return children; }'), null);
  assert.equal(use('const root = __nnDocument.documentElement; export const f = () => root.setAttribute("data-theme", "x");'), null, 'rendered code');
  assert.deepEqual(use('export const f = () => { const doc = document.documentElement; return doc.firstChild; };'),
    { apis: ['document.documentElement.firstChild'], guarded: [] });
  assert.deepEqual(use('export const f = (r) => { const el = document.documentElement; el.attachShadow(); }; export const g = (el) => el.attachShadow();'),
    { apis: ['.attachShadow'], guarded: [] }, '`el` is also a parameter: no alias');
  assert.equal(use('export const g = (el) => { el.classList.add("y"); el.classList.toggle("z"); };'), null,
    'an element\'s classList: islands\' host instances have one (dom-element.js)');
  assert.equal(use('export const w = (el) => document.createTreeWalker(el, 1);'), null, 'document-lite\'s createTreeWalker');
  // getComputedStyle of an element is a web API islands have (web/computed-style.js: chatbot's toast reads its line
  // height); of <html> / <body> too: the shown page's root, with its custom properties (@react-spring/web's
  // variableToRgba, a chart reading its theme colours; island-document-leftovers)
  assert.equal(use('export function T() { useEffect(() => { const lh = Number.parseFloat(getComputedStyle(ref.current).lineHeight); }); return null; }'), null);
  assert.equal(use('export const v = () => window.getComputedStyle(document.documentElement).getPropertyValue("--primary");'), null);
  assert.equal(use('export const v = () => { const root = document.documentElement; return getComputedStyle(root).getPropertyValue("--chart-1").trim(); };'), null);
  assert.equal(use('export const v = () => getComputedStyle(document.body).getPropertyValue("--radius");'), null);
  // with more arguments (a pseudo-element, null) too: what the scan passes, the islands build rewrites (a bare
  // `document` throws natively; island-document-leftovers-fix)
  for (const call of ['getComputedStyle(document.body)', 'getComputedStyle(document.body, null)', 'window.getComputedStyle(document.body, null)',
    'getComputedStyle( document.body ,"::before")', 'globalThis.getComputedStyle(\n  document.body,\n  null\n)']) {
    const code = `export const v = () => ${call}.getPropertyValue("--radius");`;
    assert.equal(use(code), null, call);
    assert.ok((downloadLinks() as unknown as { transform: { filter: { code: { include: RegExp } } } }).transform.filter.code.include.test(code), `filter: ${call}`);
    const out = rewrite(code).code;
    assert.ok(out.includes('__nnDocument.body') && !/\bdocument\.body/.test(out.replaceAll('__nnDocument.body', '')), `${call}: ${out}`);
  }
  assert.equal(rewrite('f(document.body, null);').code, 'f(document.body, null);', 'only getComputedStyle\'s argument');
  // document.title is document-lite's (base-ui-docs' root provider reads it)
  assert.equal(use('export function T() { useEffect(() => { document.title = document.title + " | Docs"; }); return null; }'), null);
  // its children: no document-lite counterpart (its scroll position, sizes and box are the page's)
  assert.equal(use('export const y = () => document.documentElement.scrollTop + document.documentElement.clientWidth;'), null);
  assert.deepEqual(use('export const y = () => document.documentElement.getBoundingClientRect().top + document.documentElement.children.length;'),
    { apis: ['document.documentElement.children'], guarded: [] });
  // `window.x` is the global whatever the module binds: Radix Avatar's `var Image = AvatarImage` beside `new
  // window.Image()` (portfolio tools/scan-probe.mjs), a module's own `Node` beside `window.Node`; a bare use stays shadowed
  assert.deepEqual(use('var Node = 1; export function f() { return new window.Node(); }', '/x/b.js'), { apis: ['window.Node'], guarded: [] });
  assert.deepEqual(use('var Node = 1; export const f = () => <a onClick={() => new globalThis.Node()} />;', '/x/b.jsx'), { apis: [], guarded: [], events: ['window.Node'] });
  assert.equal(use('var Node = 1; export function f() { return new Node(); }', '/x/b.js'), null);
  assert.deepEqual(use('var Node = 1; export const f = () => typeof window.Node !== "undefined" && new window.Node();', '/x/b.js'), { apis: [], guarded: ['window.Node'] });
});

const COMPONENTS = {
  'app/panel.tsx': `"use client";
import { useState } from "react";
import Chart from "./chart";
import Widget from "./widget";
const Native = () => <i>native</i>;
export default function Panel() {
  const [picked, setPicked] = useState(0);
  const Inner = () => <u>inner</u>;
  const title = <><b className="x" onClick={() => setPicked(-1)}>bold</b> <Widget n={1} /><Native /><Inner /></>;
  return <div><Chart points={[1, 2]} at={new Date(Date.UTC(2026, 9, 7))} onPick={(v: number) => { setPicked(v); return v * 2; }} title={title} /><Widget /><p>picked: {picked}</p></div>;
}`,
  'app/chart.tsx': `"use client";\n"use web";\nexport default function Chart(p: { points: number[] }) { return <canvas ref={(c) => c?.getContext("2d")}>{"chart-web-code " + p.points.length}</canvas>; }`,
  // server children and a next/link element given to a web island
  'app/frame.tsx': `"use client";\nimport Link from "next/link";\nimport Chart from "./chart";\nexport default function Frame({ children }: { children?: unknown }) { return <Chart points={[]} title={<Link href={{ pathname: "/x" }} className="l">go</Link>}>{children as never}</Chart>; }`,
  'app/widget.tsx': `"use client";\nimport { measure } from "../lib/measure";\nimport { save } from "./actions";\nexport default function Widget() { return <div onClick={() => save()}>{"widget-web-code " + measure}</div>; }`,
  'app/actions.ts': `"use server";\nimport "server-only";\nimport fs from "node:fs";\nexport async function save() { fs.writeFileSync("server-action-code", ""); }\n`,
  'lib/measure.ts': 'export const measure = () => document.createRange().getBoundingClientRect();\n',
  'app/spark.tsx': `"use client";\nexport default function Spark() { return <canvas ref={(c) => c?.getContext("2d")}>spark-web-variant</canvas>; }`,
  'app/spark.native.tsx': 'export default function Spark() { return <div>spark-native-variant</div>; }\n',
  'app/aliased.tsx': `"use client";\nimport { Fancy } from "fancy-dom-lib";\nexport default function Aliased() { return <Fancy />; }`,
  'native/fancy.tsx': 'export function Fancy() { return <span>fancy-native-replacement</span>; }\n',
  'app/touches-dom.tsx': `"use client";\nimport { useEffect } from "react";\nexport default function TouchesDom() { useEffect(() => { document.body.append("x"); }, []); return <p>touches</p>; }`,
  // vaul's cleanup and a provider's keydown guard (corpus crash 5: React #185 from a ReferenceError natively)
  'app/guard.tsx': `"use client";
import { useEffect, useRef, useState } from "react";
export default function Guard() {
  const ref = useRef(null);
  const [n, setN] = useState(0);
  useEffect(() => () => { if (ref.current instanceof HTMLElement) ref.current.style.x = ""; }, [n]);
  useEffect(() => { const f = (e: { target: unknown }) => { if (e.target instanceof window.HTMLElement) setN(9); }; document.addEventListener("keydown", f); return () => document.removeEventListener("keydown", f); }, []);
  return <p ref={ref} onClick={() => setN((v) => v + 1)}>{"guard " + n}</p>;
}`,
  'app/addon.tsx': `"use client";\nexport default function Addon() { return <div onClick={(e) => e.currentTarget.getRootNode().querySelector("input")?.focus()}>{"addon-native-code"}</div>; }`,
};
/** The native islands bundle: the entry plus, in a split release build (the default), its chunks under islands/. */
function nativeCode(outFile: string): string {
  const chunkDir = outFile.replace(/\.js$/, '');
  const chunks = fs.existsSync(chunkDir)
    ? fs.readdirSync(chunkDir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.js')).map((f) => path.join(chunkDir, f))
    : [];
  return [outFile, ...chunks].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
}
// `app/<key>.tsx#<name>` renders as its web island: the proxy's webModule(key, its exports, the names that do; null: all)
// (a web island module's code is in the native bundle too: its exports are its own values natively, web-island-exports.test.ts)
function rendersWeb(code: string, key: string, name: string, dir = 'app'): boolean {
  const m = new RegExp(`[\`"]\\[project\\]/${dir}/${key}\\.tsx[\`"],\\s*[\\w$.]+,\\s*(null|\\[[^\\]]*\\])\\)`).exec(code);
  return !!m && (m[1] === 'null' || (JSON.parse(m[1].replaceAll('`', '"')) as string[]).includes(name));
}
const CONFIG = (dom: object = {}) => JSON.stringify({ aliases: { 'fancy-dom-lib': './native/fancy.tsx' }, dom: { native: ['app/touches-dom.tsx'], ...dom } });

test('islands build: proxies for "use web" and detected islands, .native variants, aliases', async () => {
  const dir = tempProject({ ...COMPONENTS, 'next-native.config.json': CONFIG() });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => [m.key, m.reason]), [['[project]/app/chart.tsx', 'use web'], ['[project]/app/widget.tsx', 'auto']]);
  assert.deepEqual(r.dom.map((f) => [f.boundary, f.chain.join(' → '), f.apis.join()]),
    [['[project]/app/widget.tsx', 'app/widget.tsx → lib/measure.ts', 'document.createRange']]);
  const code = nativeCode(outFile);
  assert.ok(rendersWeb(code, 'chart', 'default') && rendersWeb(code, 'widget', 'default'), 'chart.tsx and widget.tsx render as their web islands');
  assert.ok(code.includes('addon-native-code'), 'a DOM use in an app\'s inline event handler keeps the island native');
  assert.ok(code.includes('spark-native-variant') && code.includes('fancy-native-replacement'), '.native variant and alias');
  assert.ok(!code.includes('spark-web-variant'), 'the web variant of spark is not bundled');

  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'release', modules: r.web, css: 'body{color:red}' });
  const web = webPage(path.join(dir, 'out'));
  assert.ok(web.includes('chart-web-code') && web.includes('widget-web-code') && web.includes('createRoot'), 'the web islands page has the real modules and react-dom');
  assert.ok(!web.includes('server-action-code') && web.includes('cannot run in a web island'), 'a web island\'s Server Actions are stubs, not server code');
  assert.equal(fs.readFileSync(path.join(dir, 'out/web/islands.css'), 'utf8'), 'body{color:red}');
  const page = fs.readFileSync(path.join(dir, 'out/web/index.html'), 'utf8');
  assert.match(page, /<script type="module" src="islands\.js">/, 'release: an ES module (dev: one classic script)');
  // release: islands.js is the page's runtime; each web island's module loads on its first mount (its chunks: the manifest)
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'out/web/islands-manifest.json'), 'utf8')) as { files: [string, number[]][]; islands: Record<string, number> };
  const closure = (i: number, seen = new Set<number>()): Set<number> => { if (!seen.has(i)) { seen.add(i); manifest.files[i][1].forEach((d) => closure(d, seen)); } return seen; };
  // the chunks: one pack, served by the shells as web/islands/<name> (no files of their own)
  const pack = readPack(path.join(dir, 'out/web'));
  assert.ok(!fs.existsSync(path.join(dir, 'out/web/islands')) && manifest.files.every(([f]) => pack.has(f)), 'every chunk is in islands.pack');
  const chunksOf = (key: string) => [...closure(manifest.islands[key])].map((i) => pack.get(manifest.files[i][0])!.toString('utf8')).join('\n');
  assert.ok(chunksOf('[project]/app/chart.tsx').includes('chart-web-code') && !chunksOf('[project]/app/chart.tsx').includes('widget-web-code'), 'a web island loads its own module');
  assert.ok(chunksOf('[project]/app/widget.tsx').includes('widget-web-code') && !chunksOf('[project]/app/widget.tsx').includes('createRoot'), 'not what the page already has');
  const runtime = fs.readFileSync(path.join(dir, 'out/web/islands.js'), 'utf8');
  assert.ok(runtime.includes('createRoot') && !runtime.includes('chart-web-code') && !runtime.includes('widget-web-code'), 'islands.js: React DOM and the runtime only');
  assert.match(page, /<html data-nn-platform="ios">/, 'the ios:/native: variants match inside web islands, as @next-native/core/platform says ios');
  assert.match(web, /x-nn-body/, 'request bodies reach the shell over the bridge (WebKit\'s scheme tasks get no Blob/File/stream bodies)');
});

test('a module partly needing a DOM: its other exports stay native (a provider beside a popper), a module whose DOM part is a component is the boundary', async () => {
  const dir = tempProject({
    'node_modules/pop-lib/package.json': '{"name":"pop-lib","module":"index.mjs","sideEffects":false}',
    'node_modules/pop-lib/index.mjs': 'export const measure = (p) => p.ref.current.ownerDocument.createElement("div");\nexport const createScope = () => [];\n',
    'node_modules/tip-lib/package.json': '{"name":"tip-lib","module":"index.mjs","sideEffects":false}',
    // Radix's shape: a context scope from the popper package, the provider beside parts that measure
    'node_modules/tip-lib/index.mjs': 'import * as Popper from "pop-lib";\nimport { createScope } from "pop-lib";\nconst [scope] = [createScope()];\n'
      + 'export const Provider = (p) => [scope, p.children];\nProvider.displayName = "TipProvider";\nexport const Content = (p) => Popper.measure(p) + "tip-content-web-code";\nContent.displayName = Popper.measure.name;\n',
    'app/tip.tsx': '"use client";\nimport * as P from "tip-lib";\nconst TipProvider = P.Provider;\nfunction TipContent(props: object) { return <span>{P.Content(props)}</span>; }\nexport { TipProvider, TipContent };\n',
    'app/button.tsx': '"use client";\nimport { measure } from "pop-lib";\nexport const buttonVariants = () => "btn-variants-native";\nexport function Button() { return <b ref={(r) => measure({ ref: { current: r } })}>button-web-code</b>; }\n',
    'app/form.tsx': '"use client";\nimport { Button, buttonVariants } from "./button";\nexport default function Form({ children }: { children?: unknown }) { return <form className={buttonVariants()}><Button />{"form-native-code"}{children as never}</form>; }\n',
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => [m.key, m.exports]), [['[project]/app/button.tsx', ['Button']], ['[project]/app/tip.tsx', ['TipContent']]]);
  const code = nativeCode(outFile);
  assert.ok(code.includes('btn-variants-native') && code.includes('form-native-code'), 'buttonVariants and the form stay native');
  assert.ok(rendersWeb(code, 'button', 'Button') && rendersWeb(code, 'tip', 'TipContent') && !rendersWeb(code, 'tip', 'TipProvider') && !rendersWeb(code, 'button', 'buttonVariants'),
    'the parts that need a DOM render as web islands, the others natively');
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'release', modules: r.web, css: '' });
  const web = webPage(path.join(dir, 'out'));
  assert.ok(web.includes('button-web-code') && web.includes('tip-content-web-code'), 'the web islands page has the whole modules');
});

// chartlib-native: createPortal into document.body is the page's <body> natively (react-dom shim, host-config.js
// portalContainer ":body"); the islands build gives it document-lite's <body>. Other calls given document.body stay DOM uses.
test('scan: createPortal(x, document.body) in its written and compiled forms is no DOM use; other uses of document.body still are', () => {
  const use = (code: string) => scanModule(code, 'tip.tsx');
  // (the import of react-dom's createPortal, or its compiled member form, is its own finding in a source scan; the islands
  // build's rendered rescan keeps only the source's uses)
  assert.equal(use('export const Tip = () => createPortal(<div />, document.body);'), null);
  assert.ok(!use('export const Tip = () => (0, _reactDom.createPortal)(jsx("div", { children: [a, b] }), document.body);')?.apis.includes('document.body'), 'compiled');
  assert.deepEqual(use('export const f = () => mount(document.body);')?.apis, ['document.body'], 'another function given <body>');
  assert.deepEqual(use('export const f = () => createPortal(x, document.body.lastChild.firstChild);')?.apis, ['document.body'], 'a container read from it');
  const rewrite = (downloadLinks() as unknown as { transform: { handler: (code: string) => { code: string } } }).transform.handler;
  assert.equal(rewrite('return (0, i.createPortal)(p ? jsx("div", { style: { top: 1 } }) : null, document.body);').code,
    'return (0, i.createPortal)(p ? jsx("div", { style: { top: 1 } }) : null, __nnDocument.body);');
  assert.equal(rewrite('mount(document.body);').code, 'mount(document.body);', 'a module that does not portal keeps its document.body');
});

test('islands build: a tooltip portalling into document.body (the chart library\' ClientTooltip) is native, its container document-lite\'s <body>', async () => {
  const dir = tempProject({
    'app/tooltip.tsx': '"use client";\nimport * as React from "react";\nimport { createPortal } from "react-dom";\n'
      + 'export function TooltipContent({ children }: { children?: React.ReactNode }) {\n  const [tip] = React.useState<{ x: number } | undefined>({ x: 1 });\n'
      + '  if (!tip || typeof window === "undefined") return null;\n  return createPortal(<div className="fixed z-60" style={{ left: tip.x }}>{children}{"tip-native-code"}</div>, document.body);\n}\n',
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'MAIN: [project]/app/tooltip.tsx ("uses document.body")');
  const code = nativeCode(outFile);
  assert.match(code, /tip-native-code[^;]*,__nnDocument\.body\)/, 'the portal\'s container is document-lite\'s <body>');
});

// edge-logged-in-2: Edge's Watchlist, My Portfolio and Positions widgets import row-hover-actions.ts, whose mouse-move
// handler asks `typeof document.elementsFromPoint !== "function"` before using it. The scan read `typeof document` as a
// guard but not `typeof document.<member>`: the use counted and the three widgets were web islands (WebViews up to
// 24,100 pt tall on the phone). A member document-lite lacks, tested so, is guarded; the build writes the test on
// document-lite, where it is "undefined": natively the handler returns as a browser without the member does.
test('scan: a typeof test of a document member islands lack guards its uses; the build writes the test on document-lite', () => {
  const use = (code: string) => scanModule(code, 'row-hover-actions.ts');
  const edge = 'export function stepAside(row, x, y) {\n  const strip = row.querySelector("[data-row-actions]");\n'
    + '  if (!strip || typeof document.elementsFromPoint !== "function") return false;\n'
    + '  for (const hit of document.elementsFromPoint(x, y)) { if (strip.contains(hit)) continue; return true; }\n  return false;\n}\n';
  assert.deepEqual(use(edge), { apis: [], guarded: ['document.elementsFromPoint'] }, "Edge's early return (MAIN: apis)");
  assert.deepEqual(use('export const f = (x, y) => { if (typeof document.caretRangeFromPoint === "function") return document.caretRangeFromPoint(x, y); };'),
    { apis: [], guarded: ['document.caretRangeFromPoint'] }, 'an if block');
  assert.deepEqual(use('export const f = (x, y) => document.elementsFromPoint(x, y);'), { apis: ['document.elementsFromPoint'], guarded: [] }, 'untested: a use');
  assert.deepEqual(use('export const f = (x, y) => { if (typeof document.elementsFromPoint !== "function") return; return document.caretRangeFromPoint(x, y); };'),
    { apis: ['document.caretRangeFromPoint'], guarded: [] }, 'a test of one member guards that member only');
  assert.ok(use('export const f = () => { if (typeof document.createElement === "function") document.createElement("canvas").getContext("2d"); };')!.apis
    .includes('document.createElement'), 'a member document-lite has in part: its test would hold natively, the use still counts');
  const rewrite = (bareDocuments() as unknown as { transform: { handler: (code: string, id: string) => { code: string } | null } }).transform.handler;
  const out = rewrite(edge, 'row-hover-actions.ts')!.code;
  assert.match(out, /typeof __nnDocument\.elementsFromPoint !== "function"/, 'the test reads document-lite');
  assert.match(out, /of document\.elementsFromPoint\(x, y\)/, 'the guarded use is left as written');
});

test('islands build: a component whose mouse handler feature-tests document.elementsFromPoint is native (Edge\'s Watchlist)', async () => {
  const dir = tempProject({
    'app/rows.ts': 'export function stepAside(row: HTMLElement, x: number, y: number): boolean {\n'
      + '  if (typeof document.elementsFromPoint !== "function") return false;\n'
      + '  return document.elementsFromPoint(x, y).some((hit) => row.contains(hit));\n}\n',
    'app/watchlist.tsx': '"use client";\nimport { stepAside } from "./rows";\n'
      + 'export function Watchlist() {\n  return <div onMouseMove={(e) => { if (stepAside(e.currentTarget, e.clientX, e.clientY)) e.currentTarget.toggleAttribute("data-aside", true); }}>{"watchlist-native-code"}</div>;\n}\n',
  });
  for (const mode of ['release', 'dev'] as const) {
    const outFile = path.join(dir, `out-${mode}/islands.js`);
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web, [], `${mode}: MAIN [project]/app/watchlist.tsx ("rows.ts uses document.elementsFromPoint")`);
    const code = nativeCode(outFile);
    assert.match(code, /watchlist-native-code/);
    assert.match(code, /typeof __nnDocument\.elementsFromPoint/, `${mode}: the test reads document-lite`);
  }
});

// chartlib-native: the chart library's bar chart imports d3's math (scaleLinear: d3-scale → d3-interpolate) and renders a
// tooltip whose content needs a DOM (here: a portal into an element it creates). Its export reached a DOM use (the tooltip's), and the finding took the graph's
// path to d3-interpolate's parseSvg (inside a function only interpolateTransformSvg calls; kept in the bundle by another
// importer): "d3 → d3-interpolate uses document.createElementNS" made the chart a web island. A finding holds only when the
// boundary's exports reach its own module: the chart stays native, the tooltip's content and real DOM users are islands.
test('a finding holds when the boundary reaches ITS module: d3 math beside a DOM-using tooltip stays native; d3-selection and parseSvg users do not', async () => {
  const dir = tempProject({
    'node_modules/d3-like/package.json': '{"name":"d3-like","type":"module","module":"index.mjs","sideEffects":false}',
    'node_modules/d3-like/index.mjs': 'export * from "./scale.mjs";\nexport * from "./interpolate.mjs";\nexport * from "./selection.mjs";\n',
    // d3-interpolate's shape: the DOM use inside a function, a top-level value built from it
    'node_modules/d3-like/interpolate.mjs': 'var svgNode;\nfunction parseSvg(v) { if (!svgNode) svgNode = document.createElementNS("http://www.w3.org/2000/svg", "g"); svgNode.setAttribute("transform", v); return "svg-parse-web-code"; }\n'
      + 'export function interpolate(a, b) { return (t) => a * (1 - t) + b * t; }\nexport var interpolateTransformSvg = (a, b) => (t) => parseSvg(t < 0.5 ? a : b);\n',
    'node_modules/d3-like/scale.mjs': 'import { interpolate } from "./interpolate.mjs";\nexport function scaleLinear() { const i = interpolate(0, 100); return (x) => i(x) + "scale-native-code"; }\n',
    'node_modules/d3-like/selection.mjs': 'export function select(s) { return document.createElementNS("http://www.w3.org/2000/svg", s).tagName + "select-web-code"; }\n',
    'app/tooltip.tsx': '"use client";\nimport { createPortal } from "react-dom";\nexport function Tip({ children }: { children?: unknown }) { return <g>{children as never}{"tip-native-code"}</g>; }\n'
      + 'export function TipContent({ children }: { children?: unknown }) { return createPortal(<div>{children as never}</div>, document.createElement("section")); }\n',
    'app/bar-chart.tsx': 'import { scaleLinear } from "d3-like";\nimport { Tip, TipContent } from "./tooltip";\n'
      + 'export function BarChart() { const x = scaleLinear(); return <Tip><div style={{ width: x(0.5) }}>{"bar-native-code"}</div><TipContent>{"value"}</TipContent></Tip>; }\n',
    'app/bar-client.tsx': '"use client";\nexport { BarChart } from "./bar-chart";\n',
    'app/select-chart.tsx': '"use client";\nimport { scaleLinear, select } from "d3-like";\nexport function SelectChart() { return <svg ref={() => select("g")}>{scaleLinear()(1)}</svg>; }\n',
    'app/morph.tsx': '"use client";\nimport { interpolateTransformSvg } from "d3-like";\nexport function Morph() { return <g transform={interpolateTransformSvg("scale(1)", "scale(2)")(1)} />; }\n',
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  // MAIN: also ['[project]/app/bar-chart.tsx', undefined] ("bar-chart.tsx → d3-like uses document.createElementNS")
  assert.deepEqual(r.web.map((m) => [m.key, m.exports]), [['[project]/app/morph.tsx', undefined], ['[project]/app/select-chart.tsx', undefined], ['[project]/app/tooltip.tsx', ['TipContent']]]);
  const code = nativeCode(outFile);
  assert.ok(code.includes('bar-native-code') && code.includes('scale-native-code') && code.includes('tip-native-code'), 'the chart, d3\'s math and the tooltip\'s trigger stay native');
});

// wass-export-star-boundary: `"use client"; export * from "react-leaflet"` (Next's wrapper for a package without "use
// client", in its star form) stayed native: the scan read the file's named exports only (none), so react-leaflet
// evaluated natively and threw at import (ReferenceError: document). Its names are the star's now.
for (const mode of ['release', 'dev'] as const) {
  test(`a client file that re-exports a DOM package with export * is its web island; a star's DOM-free names stay native; a CommonJS star target: the whole module (${mode})`, async () => {
    const dir = tempProject({
      // react-leaflet's shape: a DOM use when the module is evaluated
      'node_modules/leaf-lib/package.json': '{"name":"leaf-lib","module":"index.mjs","sideEffects":false}',
      'node_modules/leaf-lib/index.mjs': 'customElements.define("leaf-pane", class extends HTMLElement {});\nexport const MapContainer = () => "leaf-web-code";\nexport const TileLayer = () => "tile-web-code";\nexport default "leaf-default";\n',
      // a DOM use in one export only, the other reached through a nested star
      'node_modules/map-lib/package.json': '{"name":"map-lib","module":"index.mjs","sideEffects":false}',
      'node_modules/map-lib/index.mjs': 'export const Map = () => document.createElement("div").tagName + "map-web-code";\nexport * from "./hooks.mjs";\n',
      'node_modules/map-lib/hooks.mjs': 'export const useZoom = () => "zoom-native-code";\n',
      'node_modules/cjs-chart/package.json': '{"name":"cjs-chart","main":"index.js"}',
      'node_modules/cjs-chart/index.js': '"use strict";\nexports.Chart = function Chart() { return document.createElement("canvas").tagName + "chart-web-code"; };\n',
      'app/leaf.tsx': '"use client";\nexport * from "leaf-lib";\n',
      'app/labels.ts': 'export const mapLabel = "map-label-native";\n',
      'app/map.tsx': '"use client";\nexport * from "map-lib";\nexport * from "./labels";\n',
      'app/chart.tsx': '"use client";\nexport * from "cjs-chart";\n',
      'app/page.tsx': '"use client";\nimport { MapContainer, TileLayer } from "./leaf";\nimport { Map, useZoom, mapLabel } from "./map";\nimport { Chart } from "./chart";\n'
        + 'export default function Page() { return <main>{mapLabel}{useZoom()}<MapContainer><TileLayer /></MapContainer><Map /><Chart /></main>; }\n',
    });
    const outFile = path.join(dir, `out/islands.${mode}.js`);
    const r = await buildIslands({ projectDir: dir, outFile, mode, watch: mode === 'dev' });
    try {
      assert.ok(r.ok, r.error);
      // MAIN: [] (all three native, throwing at import)
      assert.deepEqual(r.web.map((m) => [m.key, m.exports]), [['[project]/app/chart.tsx', undefined], ['[project]/app/leaf.tsx', undefined], ['[project]/app/map.tsx', ['Map']]]);
      const code = mode === 'dev' ? fs.readFileSync(outFile, 'utf8') : nativeCode(outFile);
      if (mode === 'release') assert.ok(code.includes('zoom-native-code') && code.includes('map-label-native'), 'the names a star brings that need no DOM stay native');
      // the proxies export what the stars bring (an import of a name the proxy lacks fails the build)
      for (const [key, name] of [['leaf', 'MapContainer'], ['leaf', 'TileLayer'], ['map', 'Map'], ['chart', 'Chart']]) assert.ok(rendersWeb(code, key, name), `${key}.tsx#${name} renders in its web island`);
      assert.ok(!rendersWeb(code, 'map', 'zoom'), 'a star\'s DOM-free name renders natively');
    } finally {
      await (r as { close?: () => Promise<void> }).close?.();
    }
  });
}

// wass-export-star-boundary-skeptic §3.1: a star to a CommonJS package whose names Rolldown does not list (Babel / tsc
// `Object.defineProperty(exports, "X", …)`, tsc's __exportStar, esbuild's __toCommonJS, `module.exports = { X }`)
// failed the build ([MISSING_EXPORT] "Link" is not exported by "app/scroll.tsx": react-scroll, react-resizable,
// react-custom-scrollbars-2, react-responsive-carousel), and the file fell back as a whole (its own hook a web proxy)
const cjsStarFiles = {
  // Babel: defineProperty getters over requires, and a star re-export (Object.keys(_x).forEach)
  'node_modules/babel-scroll/package.json': '{"name":"babel-scroll","main":"lib/index.js"}',
  'node_modules/babel-scroll/lib/index.js': '"use strict";\nObject.defineProperty(exports, "__esModule", { value: true });\nvar _exportNames = { Link: true };\n'
    + 'Object.defineProperty(exports, "Link", { enumerable: true, get: function get() { return _link.Link; } });\nvar _link = require("./link.js");\n'
    + 'var _element = _interopRequireWildcard(require("./element.js"));\nObject.keys(_element).forEach(function (key) { if (key === "default" || key === "__esModule") return; '
    + 'if (Object.prototype.hasOwnProperty.call(_exportNames, key)) return; Object.defineProperty(exports, key, { enumerable: true, get: function get() { return _element[key]; } }); });\n'
    + 'function _interopRequireWildcard(m) { return m; }\n',
  'node_modules/babel-scroll/lib/link.js': '"use strict";\nexports.Link = void 0;\nconst Link = () => document.createElement("canvas").getContext("2d") + "scroll-link-web-code";\nexports.Link = Link;\n',
  'node_modules/babel-scroll/lib/element.js': '"use strict";\nObject.defineProperty(exports, "Element", { enumerable: true, get: function () { return Element; } });\nfunction Element() { return "scroll-element-web-code"; }\n',
  // tsc: `exports.a = exports.b = void 0` and __exportStar
  'node_modules/tsc-box/package.json': '{"name":"tsc-box","main":"dist/index.js"}',
  'node_modules/tsc-box/dist/index.js': '"use strict";\nvar __exportStar = (this && this.__exportStar) || function (m, exports) { for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports, p)) exports[p] = m[p]; };\n'
    + 'Object.defineProperty(exports, "__esModule", { value: true });\nexports.Handle = void 0;\n__exportStar(require("./box"), exports);\nexports.Handle = () => "box-handle-web-code";\n',
  'node_modules/tsc-box/dist/box.js': '"use strict";\nObject.defineProperty(exports, "__esModule", { value: true });\nexports.ResizableBox = void 0;\n'
    + 'const ResizableBox = () => document.body.tagName + "box-web-code";\nexports.ResizableBox = ResizableBox;\n',
  // esbuild: module.exports = __toCommonJS(…) and its `0 && (module.exports = { … })` annotation
  'node_modules/esb-carousel/package.json': '{"name":"esb-carousel","main":"index.cjs"}',
  'node_modules/esb-carousel/index.cjs': '"use strict";\nvar __defProp = Object.defineProperty;\nvar __export = (t, all) => { for (var n in all) __defProp(t, n, { get: all[n], enumerable: true }); };\n'
    + 'var __toCommonJS = (m) => __defProp({}, "__esModule", { value: true }) && Object.assign({}, m);\nvar src_exports = {};\n__export(src_exports, { Carousel: () => Carousel });\n'
    + 'module.exports = __toCommonJS(src_exports);\nfunction Carousel() { return document.createElement("canvas").getContext("2d") + "carousel-web-code"; }\n0 && (module.exports = { Carousel });\n',
  // hand-written
  'node_modules/obj-slider/package.json': '{"name":"obj-slider","main":"index.js"}',
  'node_modules/obj-slider/index.js': 'function Slider() { return document.body.getContext("2d") + "slider-web-code"; }\nmodule.exports = { Slider };\n',
  // a DOM-free one, beside a barrel's helpers (the skeptic's R2t)
  'node_modules/pure-cjs/package.json': '{"name":"pure-cjs","main":"index.js"}',
  'node_modules/pure-cjs/index.js': '"use strict";\nObject.defineProperty(exports, "__esModule", { value: true });\nObject.defineProperty(exports, "clamp", { enumerable: true, get: function () { return clamp; } });\n'
    + 'function clamp(n) { return Math.min(n, 1) + "clamp-native-code"; }\n',
  // a UMD bundle: no names to list; they pass through the split proxy natively (MAIN: whole, MISSING_EXPORT "tipText")
  'node_modules/umd-tip/package.json': '{"name":"umd-tip","main":"index.js"}',
  'node_modules/umd-tip/index.js': '(function (g, f) { typeof exports === "object" && typeof module !== "undefined" ? module.exports = f() : g.Tip = f(); })(this, function () { return { tipText: function () { return "umd-tip-native-code"; } }; });\n',
  'app/tip.tsx': '"use client";\nexport * from "umd-tip";\nexport function TipCanvas() { return document.createElement("canvas").getContext("2d") + "tip-canvas-web-code"; }\nexport const tipLabel = "tip-label-native-code";\n',
  'app/scroll.tsx': '"use client";\nexport * from "babel-scroll";\nexport function useActiveSection() { return "own-hook-native-code"; }\n',
  'app/box.tsx': '"use client";\nexport * from "tsc-box";\n',
  'app/carousel.tsx': '"use client";\nexport * from "esb-carousel";\n',
  'app/slider.tsx': '"use client";\nexport * from "obj-slider";\n',
  'app/ui/cn.ts': 'export const cn = (...a: string[]) => a.join(" ") + "cn-native-code";\n',
  'app/ui/measure.ts': 'export const measure = () => document.createElement("canvas").getContext("2d");\n',
  'app/ui/card.tsx': 'export function Card() { return <section>{"card-native-code"}</section>; }\n',
  'app/ui/index.tsx': 'export * from "./cn";\nexport * from "./card";\nexport * from "./measure";\nexport * from "pure-cjs";\n',
  // (Tools reaches a DOM use through Canvas: the barrel's canvas helper, kept in the bundle by the star into CommonJS,
  // made Tools a whole web island before carries() in domFindings)
  'app/canvas.tsx': '"use client";\nexport function Canvas() { return <i>{String(document.createElement("canvas").getContext("2d"))}{"canvas-web-code"}</i>; }\n',
  'app/tools.tsx': '"use client";\nimport { cn, clamp, Card } from "./ui";\nimport { Canvas } from "./canvas";\nexport function Tools() { return <p>{cn("a")}{clamp(2)}<Card /><Canvas /></p>; }\n',
  'app/page.tsx': '"use client";\nimport { Link, Element, useActiveSection } from "./scroll";\nimport { ResizableBox, Handle } from "./box";\nimport { Carousel } from "./carousel";\nimport { Slider } from "./slider";\nimport { Tools } from "./tools";\nimport { TipCanvas, tipText, tipLabel } from "./tip";\n'
    + 'export default function Page() { return <main>{useActiveSection()}{tipText()}{tipLabel}<TipCanvas /><Tools /><Link /><Element /><ResizableBox /><Handle /><Carousel /><Slider /></main>; }\n',
};
for (const mode of ['release', 'dev'] as const) {
  test(`export * from a CommonJS package: its names as Babel, tsc, esbuild and module.exports = {} write them; the file splits by reach (${mode})`, async () => {
    const dir = tempProject(cjsStarFiles);
    const outFile = path.join(dir, `out/islands.${mode}.js`);
    const r = await buildIslands({ projectDir: dir, outFile, mode, watch: mode === 'dev' });
    try {
      // MAIN: [MISSING_EXPORT] "Link" is not exported by "app/scroll.tsx" (and Handle, Carousel, Slider)
      assert.ok(r.ok, r.error);
      // MAIN: scroll.tsx whole (useActiveSection a web proxy), ui/index.tsx whole (cn, clamp, Card in a WebView)
      assert.deepEqual(r.web.map((m) => [m.key, m.exports]), [['[project]/app/box.tsx', undefined], ['[project]/app/canvas.tsx', undefined], ['[project]/app/carousel.tsx', undefined],
        ['[project]/app/scroll.tsx', ['Element', 'Link']], ['[project]/app/slider.tsx', undefined], ['[project]/app/tip.tsx', ['TipCanvas']]]);
      const code = mode === 'dev' ? fs.readFileSync(outFile, 'utf8') : nativeCode(outFile);
      for (const [key, name] of [['scroll', 'Link'], ['scroll', 'Element'], ['box', 'ResizableBox'], ['box', 'Handle'], ['carousel', 'Carousel'], ['slider', 'Slider'], ['tip', 'TipCanvas']]) {
        assert.ok(rendersWeb(code, key, name), `${key}.tsx#${name} renders in its web island`);
      }
      for (const native of ['own-hook-native-code', 'umd-tip-native-code', 'tip-label-native-code', 'cn-native-code', 'clamp-native-code', 'card-native-code']) assert.ok(code.includes(native), `${native} is in the native bundle`);
    } finally {
      await (r as { close?: () => Promise<void> }).close?.();
    }
  });
}

test('dom-exports: cjsExports lists Babel, tsc, esbuild, module.exports = {} and NODE_ENV-switched re-exports; a UMD bundle is not known', () => {
  const names = (code: string) => { const s = summarize(code, 'x.js'); return s.cjs ? { names: s.cjs, stars: s.stars } : null; };
  assert.deepEqual(names(cjsStarFiles['node_modules/babel-scroll/lib/index.js']), { names: ['Link'], stars: ['./element.js'] });
  assert.deepEqual(names(cjsStarFiles['node_modules/tsc-box/dist/index.js']), { names: ['Handle'], stars: ['./box'] });
  assert.deepEqual(names(cjsStarFiles['node_modules/esb-carousel/index.cjs']), { names: ['Carousel'], stars: [] });
  assert.deepEqual(names('exports["a-b"] = 1;\nmodule.exports.c = 2;\nmodule.exports = { d, e: 1, ...require("./f") };'), { names: ['a-b', 'c', 'd', 'e'], stars: ['./f'] });
  assert.deepEqual(names('if (process.env.NODE_ENV === "production") { module.exports = require("./p.js"); } else { module.exports = require("./d.js"); }'), { names: [], stars: ['./p.js', './d.js'] });
  assert.equal(names('(function (g, f) { typeof exports === "object" ? module.exports = f() : g.X = f(); })(this, function () { return {}; });'), null);
  assert.equal(names('module.exports = factory(require("react"));'), null, 'a call around require is no re-export');
});

// wass-export-star-boundary-skeptic §3.2: a DOM-free name two package stars down was read as "has no export" (the
// empty summary of a module the scan did not summarize = no names), a DOM use: the page importing it a web island
for (const mode of ['release', 'dev'] as const) {
  test(`a DOM-free name two package stars down stays native beside a DOM name of the same star (${mode})`, async () => {
    const dir = tempProject({
      'node_modules/nested-lib/package.json': '{"name":"nested-lib","module":"index.mjs"}',
      'node_modules/nested-lib/index.mjs': 'export * from "./hooks/index.mjs";\n',
      'node_modules/nested-lib/hooks/index.mjs': 'export * from "./pure.mjs";\nexport { DomThing } from "./dom.mjs";\n',
      'node_modules/nested-lib/hooks/pure.mjs': 'export const usePure = () => "pure-native-code";\nexport const Label = () => "label-native-code";\n',
      'node_modules/nested-lib/hooks/dom.mjs': 'export const DomThing = () => document.createElement("b").tagName + "dom-thing-web-code";\n',
      'app/thing.tsx': '"use client";\nimport { DomThing } from "nested-lib";\nexport default function Thing() { return <DomThing />; }\n',
      'app/page.tsx': '"use client";\nimport { usePure, Label } from "nested-lib";\nexport default function Page() { return <main>{usePure()}<Label /></main>; }\n',
    });
    const outFile = path.join(dir, `out/islands.${mode}.js`);
    const r = await buildIslands({ projectDir: dir, outFile, mode, watch: mode === 'dev' });
    try {
      assert.ok(r.ok, r.error);
      // MAIN: app/page.tsx too (whole)
      assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/thing.tsx']);
    } finally {
      await (r as { close?: () => Promise<void> }).close?.();
    }
  });
}

test('shadcn-showcase: a component file without "use client" below a page-sized client module is the web island, not the page', async () => {
  // the user's showcase (2026-11-06): shadcn's generator left "use client" out of navigation-menu.tsx; a file imported
  // into client code is client code, so the island is that file (its components), and the showcase stays native
  const dir = tempProject({
    'node_modules/nav-lib/package.json': '{"name":"nav-lib","module":"index.mjs","sideEffects":false}',
    'node_modules/nav-lib/index.mjs': 'export const Root = (p) => [new DOMParser(), p.children];\nexport const List = (p) => p.children;\n',
    'components/ui/navigation-menu.tsx': 'import * as Nav from "nav-lib";\nconst navigationMenuTriggerStyle = () => "trigger-style-native";\n'
      + 'function NavigationMenu({ children }: { children?: unknown }) { return <nav>{Nav.Root({ children })}{"nav-web-code"}</nav>; }\n'
      + 'function NavigationMenuItem({ children }: { children?: unknown }) { return <li>{children as never}</li>; }\n'
      + 'export { NavigationMenu, NavigationMenuItem, navigationMenuTriggerStyle };\n',
    'app/showcase.tsx': '"use client";\nimport { NavigationMenu, NavigationMenuItem, navigationMenuTriggerStyle } from "@/components/ui/navigation-menu";\n'
      + 'export function Showcase() { return <main className={navigationMenuTriggerStyle()}>{"showcase-native-code"}<NavigationMenu><NavigationMenuItem>a</NavigationMenuItem></NavigationMenu></main>; }\n',
    'tsconfig.json': '{"compilerOptions":{"jsx":"preserve","paths":{"@/*":["./*"]}}}',
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => [m.key, m.exports]), [['[project]/components/ui/navigation-menu.tsx', ['NavigationMenu']]]);
  assert.equal(r.web[0].why, 'auto: components/ui/navigation-menu.tsx → nav-lib uses DOMParser (imported by app/showcase.tsx)');
  const code = nativeCode(outFile);
  assert.ok(code.includes('showcase-native-code') && code.includes('trigger-style-native'), 'the showcase and the style helper stay native');
  assert.ok(rendersWeb(code, 'navigation-menu', 'NavigationMenu', 'components/ui') && !rendersWeb(code, 'navigation-menu', 'navigationMenuTriggerStyle', 'components/ui'), 'the navigation menu renders as its web island');
});

test('dom-exports: an import() or require() references the whole module (next/dynamic, React.lazy)', () => {
  const files: Record<string, string> = {
    'lazy.tsx': 'import dynamic from "next/dynamic";\nimport { lazy } from "react";\nexport const LazyEditor = dynamic(() => import("./editor").then((m) => m.Editor), { ssr: false });\n'
      + 'export const LazyPanel = lazy(() => Promise.resolve(require(`./panel`)));\nexport const LazyNative = lazy(() => import("./plain"));\nexport const label = "x";\n',
    'editor.tsx': 'export const Editor = () => document.createElement("div");\n',
    'panel.tsx': 'export default () => window.getSelection();\n',
    'plain.tsx': 'export default () => "plain";\n',
  };
  const summaries = new Map(Object.entries(files).map(([f, code]) => [f, summarize(code, f)]));
  const reach = exportReach((id) => summaries.get(id) ?? (/^(next|react)/.test(id) ? summarize('', 'empty.js') : null),
    (_, spec) => spec.startsWith('./') ? spec.slice(2) + '.tsx' : spec, () => [],
    (id, i) => (id === 'editor.tsx' || id === 'panel.tsx') && i >= 0 && /document|window/.test(files[id].split('\n')[i]));
  assert.deepEqual(reach('editor.tsx', 'Editor')?.chain, ['editor.tsx']);
  assert.deepEqual(reach('lazy.tsx', 'LazyEditor')?.chain, ['lazy.tsx', 'editor.tsx'], 'next/dynamic\'s import() is followed');
  assert.deepEqual(reach('lazy.tsx', 'LazyPanel')?.chain, ['lazy.tsx', 'panel.tsx'], 'require() is followed');
  assert.equal(reach('lazy.tsx', 'LazyNative'), null, 'a lazily loaded module without a DOM use stays native');
  assert.equal(reach('lazy.tsx', 'label'), null);
});

test('the per-export structure is collected only by the build whose findings decide the web islands (not the proxied rebuild, not dev)', async () => {
  const dir = tempProject({
    'app/a.tsx': 'import { b } from "./b";\nexport const a = () => b();\n',
    'app/b.tsx': 'export const b = () => document.createRange();\n',
  });
  const { build } = await import('rolldown');
  const scanned = async (scan: ReturnType<typeof newScan>) => {
    await build({ input: path.join(dir, 'app/a.tsx'), plugins: [domScan(scan, () => false)], write: false, logLevel: 'silent' });
    return [scan.uses.size, scan.graph.size, scan.summaries.size, scan.resolved.size];
  };
  assert.deepEqual(await scanned(newScan(true)), [1, 2, 2, 2]);
  assert.deepEqual(await scanned(newScan()), [1, 2, 0, 0], 'uses and the module graph only');
});

test('a next/dynamic export of a DOM library is a web island (Rallly\'s lazy editor); a lazy module\'s DOM-free exports stay native', async () => {
  const dir = tempProject({
    'node_modules/edit-lib/package.json': '{"name":"edit-lib","module":"index.mjs","sideEffects":false}',
    'node_modules/edit-lib/index.mjs': 'export const Editor = () => document.createElement("div").tagName + "editor-web-code";\n',
    'node_modules/edit-lib/panel.mjs': 'export default () => window.getSelection() + "panel-web-code";\n',
    'app/lazy-editor.tsx': '"use client";\nimport type { Editor } from "edit-lib";\nimport dynamic from "next/dynamic";\n'
      + 'export const LazyEditor = dynamic(() => import("edit-lib").then((m) => m.Editor), { ssr: false }) as typeof Editor;\n',
    'app/lazy-panel.tsx': '"use client";\nimport { lazy } from "react";\nexport const LazyPanel = lazy(() => import("edit-lib/panel.mjs"));\nexport const label = "lazy-label-native";\n',
    'app/form.tsx': '"use client";\nimport { LazyEditor } from "./lazy-editor";\nimport { LazyPanel, label } from "./lazy-panel";\n'
      + 'export default function Form() { return <form>{label}<LazyEditor /><LazyPanel /></form>; }\n',
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => [m.key, m.exports]), [['[project]/app/lazy-editor.tsx', undefined], ['[project]/app/lazy-panel.tsx', ['LazyPanel']]]);
  const code = nativeCode(outFile);
  assert.ok(code.includes('lazy-label-native'), 'the label beside the lazy panel stays native');
  assert.ok(rendersWeb(code, 'lazy-editor', 'LazyEditor') && rendersWeb(code, 'lazy-panel', 'LazyPanel') && !rendersWeb(code, 'lazy-panel', 'label'), 'the lazily loaded editor and panel render as their web islands');
});

// corpus-new-apps: package client modules a Server Component renders directly, which the DOM scan says need a DOM as a
// whole. MUI's example (page.tsx imports Box/Typography from @mui/material, which reach Emotion's sheet): MAIN listed them
// as web islands but shipped them native, where Emotion's browser build has no cache and every MUI island threw ("null
// is not an object (evaluating 't.registered')"): the page a line of unstyled text. Proxying them at build time would
// also take pliny's search provider (starter-blog: one export, around the whole layout, a DOM use only in the modal it
// opens) into a whole-page web island. So they render natively and re-mount as their web island when they throw.
const FALLBACK_FILES = {
  'vendor/node_modules/nn-css-in-js/package.json': '{"name":"nn-css-in-js","module":"index.mjs"}',
  // Text in a non-style element still requires a DOM. Style lists are covered in runtime-stylesheets.test.ts.
  'vendor/node_modules/nn-css-in-js/index.mjs': 'export const insert = (css) => document.createElement("section").appendChild(document.createTextNode(css));\n',
  'vendor/node_modules/nn-ui/package.json': '{"name":"nn-ui","module":"box.mjs"}',
  'vendor/node_modules/nn-ui/box.mjs': '"use client";\nimport { insert } from "nn-css-in-js";\nexport default function Box(p) { insert(".b{}"); return ["box-native-code", p.children]; }\n',
  'vendor/node_modules/nn-ui/plain.mjs': '"use client";\nexport default function Plain(p) { return ["plain-native-code", p.children]; }\n',
  'vendor/node_modules/nn-portal/package.json': '{"name":"nn-portal","module":"index.mjs"}',
  'vendor/node_modules/nn-portal/index.mjs': 'export const portal = (c) => { const host = document.createElement("div"); return [host, c]; };\n',
  'vendor/node_modules/nn-search/package.json': '{"name":"nn-search","module":"provider.mjs"}',
  'vendor/node_modules/nn-search/provider.mjs': '"use client";\nimport { portal } from "nn-portal";\nfunction Modal() { return portal("modal"); }\nexport function SearchProvider(p) { return [p.open ? Modal() : "provider-native-code", p.children]; }\n',
  '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{'
    + '"[project]/vendor/node_modules/nn-ui/box.mjs":{"id":"1"},"[project]/vendor/node_modules/nn-ui/plain.mjs":{"id":"2"},"[project]/vendor/node_modules/nn-search/provider.mjs":{"id":"3"}}};',
};
for (const mode of ['release', 'dev'] as const) {
  test(`a package's client module that needs a DOM renders natively and becomes its web island when it throws (a non-style element), not when it renders (pliny's provider) (${mode})`, async () => {
    // next dev writes the client manifests under .next/dev/server; `next-native dev` builds through watchIslands
    const manifest = FALLBACK_FILES['.next/server/app/page_client-reference-manifest.js'];
    const dir = tempProject(mode === 'dev' ? { ...FALLBACK_FILES, '.next/dev/server/app/page_client-reference-manifest.js': manifest } : FALLBACK_FILES);
    const outFile = path.join(dir, `out/islands.${mode}.js`);
    const r = await buildIslands({ projectDir: dir, outFile, mode, watch: mode === 'dev' });
    try {
      assert.ok(r.ok, r.error);
      const box = '[project]/vendor/node_modules/nn-ui/box.mjs', provider = '[project]/vendor/node_modules/nn-search/provider.mjs';
      assert.deepEqual(r.web.map((m) => [m.key, m.reason]), [[provider, 'auto'], [box, 'auto']].sort());
      {
        const code = mode === 'dev' ? fs.readFileSync(outFile, 'utf8') : nativeCode(outFile);
        assert.ok(code.includes('box-native-code') && code.includes('provider-native-code') && code.includes('plain-native-code'), 'they render natively first');
        // dev (corpus-new-apps fix): MAIN 836061c9's dev bundle had `new Set([])`, so MUI stayed unstyled text under next-native dev
        assert.match(code, /new Set\(\[[`"]\[project\]\/vendor\/node_modules\/nn-search\/provider\.mjs[`"],\s*[`"]\[project\]\/vendor\/node_modules\/nn-ui\/box\.mjs[`"]\]\)/,
          'the build hands them to the runtime (next-native:web-fallback); MAIN: no such list');
        if (mode === 'dev') return;
        await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'release', modules: r.web, deps: r.webDeps, css: '' });
        assert.ok(webPage(path.join(dir, 'out')).includes('box-native-code'), 'the web islands page has them');
        const s = runScenario(outFile, 'web-fallback.js');
        assert.ok(s.ok, s.output);
        assert.match(s.output, /client component \[project\]\/vendor\/node_modules\/nn-ui\/box\.mjs#default threw natively; it renders as a web island/);
      }
    } finally {
      await (r as { close?: () => Promise<void> }).close?.();
    }
  });
}

test('what a native island renders into a web island is in the web islands page: imports, its own components, a package\'s exports by name', async () => {
  const dir = tempProject({
    'node_modules/nn-test-icons/package.json': '{"name":"nn-test-icons","module":"index.mjs","sideEffects":false}',
    'node_modules/nn-test-icons/index.mjs': 'export const Used = () => "used-icon-code";\nexport const Unused = () => "unused-icon-code";\n',
    'app/sheet.tsx': '"use client";\n"use web";\nexport function Sheet({ children }: { children?: unknown }) { return <dialog>{children as never}</dialog>; }\n',
    'app/button.tsx': 'export function Button() { return <button>{"button-code"}</button>; }\nexport type Size = "sm";\n',
    // a components/ui barrel's `export *` (wass-export-star-boundary: MAIN left Badge untagged, a native element in the web island)
    'app/ui/index.ts': 'export * from "./badge";\n',
    'app/ui/badge.tsx': 'export function Badge() { return <em>{"badge-code"}</em>; }\n',
    'app/menu.tsx': '"use client";\nimport { useState } from "react";\nimport { Sheet } from "./sheet";\nimport { Button, Size } from "./button";\nimport { Used } from "nn-test-icons";\nimport { Badge } from "./ui";\n'
      + 'function Logo() { return <i>{"logo-code"}</i>; }\nexport default function Menu() { const [s] = useState<Size>("sm"); return <Sheet><Button />{s}<Used /><Logo /><Badge /></Sheet>; }\n',
    // a Server Component's reference to next-themes' own file (a root layout's ThemeProvider): the shim, not a web island
    'vendor/node_modules/next-themes/dist/index.mjs': 'export const ThemeProvider = (p) => document.documentElement.classList.add(p.theme) && "next-themes-dom-code";\n',
    'app/theme.tsx': '"use client";\nexport { ThemeProvider } from "../vendor/node_modules/next-themes/dist/index.mjs";\n',
    // the routes' client modules (Next's manifests): /menu renders the web island Sheet, which takes children
    '.next/server/app/menu/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/menu/page"] = {"clientModules":{"[project]/app/menu.tsx":{"id":"1"}}};',
    '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"[project]/app/theme.tsx":{"id":"2"}}};',
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/sheet.tsx'], 'next-themes is its shim, not a web island');
  const real = fs.realpathSync(dir);
  assert.deepEqual(r.webDeps?.locals, { [path.join(real, 'app/menu.tsx')]: ['Logo'] });
  assert.deepEqual(Object.entries(r.webDeps?.deps ?? {}).map(([k, d]) => [k.replace(/.*node_modules\//, ''), d.exports]),
    [['[project]/app/button.tsx', ['Button']], ['nn-test-icons/index.mjs', ['Used']], ['[project]/app/menu.tsx', ['__nnLocal$Logo']], ['[project]/app/ui/index.ts', ['Badge']]]);
  assert.deepEqual(Object.keys(r.webDeps!.client), ['[project]/app/menu.tsx'], 'server children may hold the client modules of a route with a web island');
  assert.match(nativeCode(outFile), /__nnLocal\$Logo/, 'the native module tags what it renders');
  assert.ok(!nativeCode(outFile).includes('next-themes-dom-code'));
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'release', modules: r.web, deps: r.webDeps, css: '' });
  const web = webPage(path.join(dir, 'out'));
  assert.ok(web.includes('button-code') && web.includes('logo-code') && web.includes('used-icon-code') && web.includes('badge-code'), 'the web copies are in the page');
  assert.ok(!web.includes('unused-icon-code'), 'a package\'s other exports stay out');
});

test('elements a native module gives a component that passes its children on to a web island are in the web islands page (Vela\'s RegistrationCard)', async () => {
  // vela-copy-both-platforms: the signup form renders <Card><Heading/><Field/></Card> (through a components barrel); Card
  // renders <Slide>{children}</Slide>, Slide a web island. MAIN tagged only what Card renders itself: the form's elements
  // were "not in the web islands bundle and left out" (signup and recover password empty on iOS and Android)
  const dir = tempProject({
    'app/slide.tsx': '"use client";\n"use web";\nexport function Slide({ children }: { children?: unknown }) { return <section>{children as never}</section>; }\n',
    'app/ui/card.tsx': '"use client";\nimport { Slide } from "../slide";\nexport function Card({ children }: { children?: unknown }) { return <div><Slide>{children}</Slide></div>; }\n',
    // a component that imports the web island but takes no children: what its importers render stays untagged
    'app/ui/stats.tsx': '"use client";\nimport { Slide } from "../slide";\nexport function Stats({ n }: { n: number }) { return <Slide><b>{n}</b></Slide>; }\n',
    'app/ui/field.tsx': 'export function Field() { return <input placeholder="field-code" />; }\n',
    'app/ui/heading.tsx': 'export function Heading() { return <h2>{"heading-code"}</h2>; }\n',
    'app/ui/index.ts': 'export * from "./card";\nexport * from "./field";\nexport * from "./heading";\nexport * from "./stats";\n',
    'app/form.tsx': '"use client";\nimport { Card, Field, Heading } from "./ui";\nexport default function Form() { return <Card><Heading /><Field /></Card>; }\n',
    'app/note.tsx': 'export function Note() { return <p>{"note-code"}</p>; }\n',
    'app/dash.tsx': '"use client";\nimport { Stats } from "./ui/stats";\nimport { Note } from "./note";\nexport default function Dash() { return <main><Stats n={1} /><Note /></main>; }\n',
    // vela-island-tag-scope: importing another export of the barrel (its Field) is not rendering the card; a layout that
    // takes children and renders only Field passes nothing on to the web island either (Vela: 40 modules tagged, 7 needed)
    'app/promo.tsx': 'export function Promo() { return <p>{"promo-code"}</p>; }\n',
    'app/shell.tsx': '"use client";\nimport { Field } from "./ui";\nexport function Shell({ children }: { children?: unknown }) { return <main><Field />{children as never}</main>; }\n',
    'app/policy.tsx': '"use client";\nimport { Shell } from "./shell";\nimport { Promo } from "./promo";\nexport default function Policy() { return <Shell><Promo /></Shell>; }\n',
    // vela-island-tag-scope fix: a forwarder loading the web island with next/dynamic or React.lazy renders a local name
    'app/ui/deck.tsx': '"use client";\nimport dynamic from "next/dynamic";\nconst Slide = dynamic(() => import("../slide").then((m) => m.Slide));\nexport function Deck({ children }: { children?: unknown }) { return <div><Slide>{children}</Slide></div>; }\n',
    'app/ui/pane.tsx': '"use client";\nimport { lazy } from "react";\nconst Slide = lazy(() => import("../slide").then((m) => ({ default: m.Slide })));\nexport function Pane({ children }: { children?: unknown }) { return <div><Slide>{children}</Slide></div>; }\n',
    'app/title.tsx': 'export function Title() { return <h1>{"title-code"}</h1>; }\n',
    'app/hint.tsx': 'export function Hint() { return <small>{"hint-code"}</small>; }\n',
    'app/wizard.tsx': '"use client";\nimport { Deck } from "./ui/deck";\nimport { Pane } from "./ui/pane";\nimport { Title } from "./title";\nimport { Hint } from "./hint";\nexport default function Wizard() { return <main><Deck><Title /></Deck><Pane><Hint /></Pane></main>; }\n',
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/slide.tsx']);
  const deps = Object.fromEntries(Object.entries(r.webDeps?.deps ?? {}).map(([k, d]) => [k, d.exports.sort()]));
  assert.deepEqual(deps['[project]/app/ui/index.ts'], ['Card', 'Field', 'Heading'], 'the form\'s elements cross as the page\'s copies');
  assert.ok(!deps['[project]/app/note.tsx'], 'a module importing a component that takes no children tags nothing');
  assert.ok(!deps['[project]/app/shell.tsx'] && !deps['[project]/app/promo.tsx'], 'a module rendering only other exports of the barrel tags nothing');
  assert.deepEqual([deps['[project]/app/title.tsx'], deps['[project]/app/hint.tsx']], [['Title'], ['Hint']], 'through a next/dynamic and a React.lazy web island too');
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'release', modules: r.web, deps: r.webDeps, css: '' });
  const web = webPage(path.join(dir, 'out'));
  assert.ok(web.includes('field-code') && web.includes('heading-code') && web.includes('title-code') && web.includes('hint-code'), 'the web copies are in the page');
  assert.ok(!web.includes('note-code') && !web.includes('promo-code'));
});

test('a component giving a render function to a web island renders in it (the boundary moves up: island-lift.ts)', async () => {
  const { liftedComponents } = await import('../island-lift.ts');
  const web = (n: string) => /^(Combo|ComboList|Ns\.Item)$/.test(n);
  assert.deepEqual(liftedComponents([
    'function Plain() { return <Combo onPick={() => 1} label="x"><b>{[1].map((i) => <i>{i}</i>)}</b></Combo>; }',
    'function Native() { return <Local>{(i) => <b>{i}</b>}</Local>; }',
    'function Kids() { return <Section><Combo><ComboList>{(item) => <b>{item}</b>}</ComboList></Combo></Section>; }',
    'export const Render = () => <Ns.Item render={(p) => <i {...p} />} />;',
    'export default function Prop() { return <Combo children={(s) => s} />; }',
  ].join('\n'), 'a.tsx', web).map((l) => [l.component, l.via, l.prop]),
  [['Kids', 'ComboList', 'children'], ['Render', 'Ns.Item', 'render'], ['Prop', 'Combo', 'children']]);
  const dir = tempProject({
    'app/combo.tsx': '"use client";\n"use web";\nexport function Combo({ children }: { children?: unknown }) { return <div>{children as never}</div>; }\n'
      + 'export function ComboList({ children }: { children: (s: string) => unknown }) { return <ul>{["a", "b"].map((s) => children(s)) as never}</ul>; }\n',
    'app/demo.tsx': '"use client";\nimport { Combo, ComboList } from "./combo";\n'
      + 'function Section({ children }: { children?: unknown }) { return <section>{"section-code"}{children as never}</section>; }\n'
      + 'function ComboDemo() { return <Section><Combo><ComboList>{(item: string) => <li key={item}>{"lifted-item-code " + item}</li>}</ComboList></Combo></Section>; }\n'
      + 'const ArrowDemo = () => <Combo><ComboList>{(s: string) => <i>{s}</i>}</ComboList></Combo>;\n'
      + 'const demos = { combo: ComboDemo, arrow: ArrowDemo };\n' // read at module evaluation (shadcn-compare\'s /c/<name> route)
      + 'export default function Page() { const D = demos.combo, E = demos.arrow; return <main><D /><E /><ComboDemo /><Combo>{"plain"}</Combo><p>{"native-page-code"}</p></main>; }\n',
    'scenario.js': 'globalThis.__scenario = [{ name: "lifted", run: function () { __nnMountIsland(-1, "[project]/app/demo.tsx", "default", "{}", 1);\n'
      + '  var webs = []; (function walk(n) { if (n.tag === "nn-web") webs.push(n.props.export); (n.children || []).forEach(walk); })(nn.tree(-1));\n'
      + '  nn.check(webs.join() === "__nnLocal$ComboDemo,__nnLocal$ArrowDemo,__nnLocal$ComboDemo,Combo", webs.join());\n'
      + '  nn.check(nn.text(-1).indexOf("lifted-item-code") < 0, "not rendered natively: " + nn.text(-1)); } }];\n',
    'next-native.config.json': '{}',
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.webDeps?.lifted, ['app/demo.tsx ComboDemo: gives a render function to <ComboList>', 'app/demo.tsx ArrowDemo: gives a render function to <ComboList>']);
  assert.deepEqual(r.webDeps?.deps['[project]/app/demo.tsx']?.exports.sort(), ['__nnLocal$ArrowDemo', '__nnLocal$ComboDemo', '__nnLocal$Section']);
  const code = nativeCode(outFile);
  assert.ok(code.includes('native-page-code'), 'the module stays native');
  for (const c of ['ComboDemo', 'ArrowDemo']) {
    assert.match(code, new RegExp('[\\w$]+\\s*=\\s*[\\w$.]+\\(["`]\\[project\\]/app/demo\\.tsx["`],\\s*["`]__nnLocal\\$' + c + '["`]\\)'), c + ' is the web island proxy natively');
  }
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'release', modules: r.web, deps: r.webDeps, css: '' });
  const page = webPage(path.join(dir, 'out'));
  assert.ok(page.includes('lifted-item-code') && page.includes('section-code'), 'the web islands page renders it, with what it renders');
});

test('a web island\'s props revive server children, a native island\'s components (a clone reaches them), members and missing modules', async () => {
  const { createElement, cloneElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { reviver } = await import('../../runtime/webview/props.js');
  const Button = (p: { className?: string; 'data-state'?: string; children?: unknown }) => createElement('button', { className: p.className, 'data-state': p['data-state'] }, p.children as never);
  const modules = { b: () => ({ Button }), m: () => ({ motion: { div: (p: { children?: unknown }) => createElement('div', { id: 'm' }, p.children as never) } }) };
  const revive = reviver(modules, (path: string) => () => path, () => {});
  const Slot = ({ children }: { children: never }) => cloneElement(children, { 'data-state': 'open' }); // Radix's asChild
  const el = (e: object) => ({ $nnEl: e });
  const props = revive(JSON.stringify({
    children: el({ tag: null, props: { children: [
      el({ tag: 'p', props: { className: 's', children: ['server ', el({ module: 'b', export: 'Button', props: { className: 'x', children: 'go' } })] } }),
      el({ module: 'm', export: 'motion.div', props: { children: ['in motion'] } }),
      el({ module: 'missing', export: 'X', props: { children: ['its children'] } }),
    ] } }),
    trigger: el({ module: 'b', export: 'Button', props: { children: 't' } }),
  }));
  assert.equal(renderToStaticMarkup(createElement('div', null, props.children, createElement(Slot, null, props.trigger))),
    '<div><p class="s">server <button class="x">go</button></p><div id="m">in motion</div>its children<button data-state="open">t</button></div>');
});

test('next/navigation (and nuqs\' next/navigation.js) is the shim in both bundles: web islands get the screen\'s route and the native router', async () => {
  const dir = tempProject({
    'app/board.tsx': '"use client";\n"use web";\nimport { useRouter, useSearchParams } from "next/navigation";\n'
      + 'export default function Board() { const p = useSearchParams(); const r = useRouter(); return <p onClick={() => r.push("/x")}>{"view-" + (p.get("view") ?? "board")}</p>; }\n',
    'app/tabs.tsx': '"use client";\nimport { usePathname } from "next/navigation.js";\nexport default function Tabs() { return <p>{"tabs-" + usePathname()}</p>; }\n',
    'next-native.config.json': '{}',
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'release', modules: r.web, css: '' });
  const web = webPage(path.join(dir, 'out'));
  for (const [name, code] of [['native', nativeCode(outFile)], ['web', web]]) {
    assert.doesNotMatch(code, /expected app router to be mounted/, `${name}: Next's own next/navigation is not bundled`);
  }
  assert.match(web, /ReadonlyURLSearchParams cannot be modified/, 'the web islands page has the web shim');

  // the proxy sends the screen's route (segments below the island's layout) and the router; the page's shim reads them
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { webComponent } = await import('../../runtime/web-proxy.js');
  const { RouteContext, SegmentDepthContext } = await import('../../runtime/route.js');
  const route = { pathname: '/team/7', search: '?view=list', params: { id: '7' }, segments: ['team', '7', 'settings'] };
  const Board = webComponent('[project]/app/board.tsx', 'default');
  const html = renderToStaticMarkup(createElement(RouteContext.Provider as never, { value: route },
    createElement(SegmentDepthContext.Provider, { value: 1 }, createElement(Board, { title: 'b' }))));
  const props = JSON.parse(html.match(/props="([^"]*)"/)![1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  assert.deepEqual(props, { title: 'b', $nnRoute: { ...route, segments: ['7', 'settings'] }, $nnNav: { $nnFn: '$nnNav' } });
  const shim = await import('../../runtime/webview/next-navigation.js') as unknown as {
    setRoute(route: unknown, nav: (...a: unknown[]) => Promise<void>): void; useSearchParams(): URLSearchParams; usePathname(): string;
    useParams(): Record<string, string>; useSelectedLayoutSegment(): string | null; useRouter(): { push(href: string, o?: object): void };
    ReadonlyURLSearchParams: typeof URLSearchParams;
  };
  const calls: unknown[][] = [];
  shim.setRoute(props.$nnRoute, async (...a: unknown[]) => { calls.push(a); });
  const Probe = () => {
    const q = shim.useSearchParams();
    shim.useRouter().push('/team/8', { scroll: false });
    return createElement('p', null, [shim.usePathname(), q.get('view'), shim.useParams().id, shim.useSelectedLayoutSegment()].join(' '));
  };
  assert.equal(renderToStaticMarkup(createElement(Probe)), '<p>/team/7 list 7 7</p>');
  assert.deepEqual(calls, [['push', '/team/8', { scroll: false }]]);
  assert.throws(() => new shim.ReadonlyURLSearchParams('a=1').set('a', '2'), /cannot be modified/);
});

test('config aliases win over tsconfig paths (@/lib/data -> ./native/data.ts), also for a key prefix', async () => {
  await checkConfigAliases(tempProject({}), buildIslands, 'ios');
});

test('the web islands page runtime names nothing it does not declare (a refactor left island.js calling an undefined component())', async () => {
  const { Linter } = await import('eslint');
  const browser = ['window', 'document', 'ResizeObserver', 'requestAnimationFrame', 'performance', 'addEventListener', 'getComputedStyle', 'matchMedia', 'Element',
    'console', 'location', 'navigator', 'fetch', 'XMLHttpRequest', 'Blob', 'File', 'FormData', 'URL', 'URLSearchParams', 'Request', 'Response', 'Headers',
    'ReadableStream', 'TextEncoder', 'btoa', 'atob', 'FileReader', 'Event', 'MutationObserver', 'NodeFilter', 'PointerEvent', 'MouseEvent', 'innerHeight', 'innerWidth', 'screen', 'HTMLFormElement', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Node', 'crypto', 'Response', 'navigator', 'setTimeout', 'clearTimeout', 'process', 'EventTarget', 'MediaQueryListEvent',
    'CustomEvent', 'Storage', 'StorageEvent', 'localStorage', 'sessionStorage', // window-events.js
    'Document', // cookies.js
    'HTMLAnchorElement', // downloads.js
    'history']; // next-navigation.js (the page's URL is the screen's)
  const dir = path.join(REPO, 'packages/next-native/src/runtime/webview');
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.js'))) {
    const messages = new Linter().verify(fs.readFileSync(path.join(dir, f), 'utf8'), {
      languageOptions: { sourceType: 'module', ecmaVersion: 'latest', globals: Object.fromEntries(browser.map((g) => [g, 'readonly'])) },
      rules: { 'no-undef': 'error' },
    });
    assert.deepEqual(messages.map((m) => `${f}:${m.line} ${m.message}`), []);
  }
});

test('the Android web islands page: data-nn-platform and @next-native/core/platform say android, Chromium target', async () => {
  const dir = tempProject({
    'app/plat.tsx': `"use client";\n"use web";\nimport { platform } from "@next-native/core/platform";\nexport default function Plat() { return <p>{"plat-is-" + platform}</p>; }`,
    'next-native.config.json': '{}',
  });
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode: 'release', platform: 'android' });
  assert.ok(r.ok, r.error);
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'release', modules: r.web, css: '', platform: 'android' });
  assert.match(fs.readFileSync(path.join(dir, 'out/web/index.html'), 'utf8'), /<html data-nn-platform="android">/);
  const web = webPage(path.join(dir, 'out'));
  // (strictExecutionOrder keeps modules in initializers, so `"plat-is-" + platform` is no longer folded to one string)
  assert.match(web, /plat-is-/);
  assert.match(web, /=\s*["'`]android["'`]/, '@next-native/core/platform is the Android module');
  assert.doesNotMatch(web, /=\s*["'`]ios["'`]/, 'not the iOS one');
  assert.match(web, /\.ports/, 'the page takes the Android shell\'s MessagePort');
  assert.match(web, /x-nn-body/, 'request bodies reach the Android shell over the bridge (shouldInterceptRequest has none)');
  assert.ok(web.indexOf('x-nn-body') < web.indexOf('plat-is-'), 'the body bridge is installed before the page\'s modules run');
});

// antigravity-security H4: the shells answer a web island page's native module calls only for the modules its code names
// (manifest web.native): a script injected into a page whose islands never use SecureStore cannot read it.
test('web islands: the native modules the page may call are those its code names (SecureStore only when imported)', async () => {
  const build = async (files: Record<string, string>) => {
    const dir = tempProject({ ...files, 'next-native.config.json': '{}' });
    const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode: 'release' });
    assert.ok(r.ok, r.error);
    return (await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'release', modules: r.web, css: '' })).native;
  };
  assert.deepEqual(await build({ 'app/chart.tsx': '"use client";\n"use web";\nexport default function Chart() { return <svg>{"chart"}</svg>; }' }), []);
  assert.deepEqual(await build({ 'app/vault.tsx': '"use client";\n"use web";\nimport { getItem } from "@next-native/core/secure-store";\nexport default function Vault() { void getItem("k"); return <p>vault</p>; }' }), ['SecureStore']);
  assert.deepEqual(await build({ 'app/acme.tsx': '"use client";\n"use web";\nimport { callNative } from "@next-native/core/platform";\nexport default function Acme() { void callNative("Updates", "state"); return <p>acme</p>; }' }), ['Updates']);
});

// islands-depth: a theme menu in a web island (starter-blog's ThemeSwitch: Headless UI's Menu) called next-themes' own
// useTheme in the page, whose context nothing there provides: the menu opened and set nothing. The page has the native
// islands' shim for next-themes, whose context has one id in both bundles: the native ThemeProvider's value crosses.
test('the web islands page has the next-themes shim, its context bridged by a fixed id', async () => {
  const dir = tempProject({
    'app/providers.tsx': `"use client";\nimport { ThemeProvider } from "next-themes";\nexport default function Providers({ children }) { return <ThemeProvider attribute="class">{children}</ThemeProvider>; }`,
    'app/switch.tsx': `"use client";\n"use web";\nimport { useTheme } from "next-themes";\nexport default function Switch() { const { setTheme } = useTheme(); return <button onClick={() => setTheme("dark")}>theme</button>; }`,
    'next-native.config.json': '{}',
  });
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode: 'release', platform: 'ios' });
  assert.ok(r.ok, r.error);
  await buildWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'release', modules: r.web, css: '', platform: 'ios' });
  const web = webPage(path.join(dir, 'out'));
  assert.ok(web.includes('next-native/next-themes:0'), 'the shim\'s context, by its id');
  assert.ok(!/storageKey:\w+="theme"|e\.storageKey/.test(web) || web.includes('next-native/next-themes:0'), 'not the package\'s own module');
  const native = (d: string): string => fs.readdirSync(d, { withFileTypes: true }).map((e) => e.isDirectory() ? (e.name === 'web' ? '' : native(path.join(d, e.name)))
    : e.name.endsWith('.js') ? fs.readFileSync(path.join(d, e.name), 'utf8') : '').join('\n');
  assert.ok(native(path.join(dir, 'out')).includes('next-native/next-themes:0'), 'the same id natively');
});

test('the web islands page CSS resolves urls against their chunk', () => {
  const css = '@font-face{src:url(../media/f.woff2)format("woff2")}a{background:url("data:x,y") url(/x.png) url(\'i.svg?v=1\')}';
  assert.equal(webIslandsCss([{ href: '/_next/static/chunks/a.css', css }, { href: '/_next/static/chunks/b.css', css: 'b{}' }]),
    '@font-face{src:url(/_next/static/media/f.woff2)format("woff2")}a{background:url("data:x,y") url(/x.png) url(\'/_next/static/chunks/i.svg?v=1\')}\nb{}');
});

// corpus-depth: a web island's page is as tall as its content, so its own viewport is the island's box; viewport units
// there are the app screen's (--nn-vh / --nn-vw, set from the mount's viewport: viewport.js): shadcn-admin's invoice
// preview `min-h-[calc(100svh-15rem)]` grew with the box it made (iOS ~1 000 000 px, Android blank below 1 141 px);
// island-viewport-media: `vw` / `vmin` / `vmax` too
test('the web islands page CSS takes the screen\'s viewport for vh/svh/lvh/dvh/vw/vmin/vmax in declarations, not in selectors', () => {
  const css = '.min-h-\\[calc\\(100svh-15rem\\)\\]{min-height:calc(100svh - 15rem)}.h-screen{height:100vh}' +
    '@media (min-height:40vh){.md\\:h-\\[50dvh\\]:hover{height:50dvh;margin:-1lvh .5vh;width:100vw;--h:10vh}}.u{background:url(a100vh.png)}';
  assert.equal(webIslandsCss([{ href: '/_next/static/chunks/a.css', css }]),
    '.min-h-\\[calc\\(100svh-15rem\\)\\]{min-height:calc(calc(var(--nn-vh, 1vh) * 100) - 15rem)}.h-screen{height:calc(var(--nn-vh, 1vh) * 100)}' +
    '@media (min-height:40vh){.md\\:h-\\[50dvh\\]:hover{height:calc(var(--nn-vh, 1vh) * 50);margin:calc(var(--nn-vh, 1vh) * -1) calc(var(--nn-vh, 1vh) * .5);' +
    'width:calc(var(--nn-vw, 1vw) * 100);--h:calc(var(--nn-vh, 1vh) * 10)}}.u{background:url(/_next/static/chunks/a100vh.png)}');
  assert.equal(webIslandsCss([{ href: '/a.css', css: '.w-\\[50vw\\]{width:50dvw;max-width:min(100vmin,4rem);font-size:2vmax}' }]),
    '.w-\\[50vw\\]{width:calc(var(--nn-vw, 1vw) * 50);max-width:min(calc(min(var(--nn-vw, 1vw), var(--nn-vh, 1vh)) * 100),4rem);' +
    'font-size:calc(max(var(--nn-vw, 1vw), var(--nn-vh, 1vh)) * 2)}');
  const island = fs.readFileSync(new URL('../../runtime/webview/island.js', import.meta.url), 'utf8');
  assert.match(island, /setViewport\(m\.viewport\)/, 'the mount applies the screen\'s viewport');
});

test('dom.strict fails the build with the import chain; dom.fallback "off" only reports', async () => {
  const strict = tempProject({ ...COMPONENTS, 'next-native.config.json': CONFIG({ strict: true }) });
  const r = await buildIslands({ projectDir: strict, outFile: path.join(strict, 'islands.js'), mode: 'release' });
  assert.equal(r.ok, false);
  assert.match(r.error!, /1 client component\(s\) need a DOM[\s\S]*app\/widget\.tsx → lib\/measure\.ts uses document\.createRange/);
  const off = tempProject({ ...COMPONENTS, 'next-native.config.json': CONFIG({ fallback: 'off' }) });
  const o = await buildIslands({ projectDir: off, outFile: path.join(off, 'islands.js'), mode: 'release' });
  assert.ok(o.ok, o.error);
  assert.deepEqual(o.web.map((m) => m.reason), ['use web']);
  assert.equal(o.dom.length, 1);
  assert.ok(nativeCode(path.join(off, 'islands.js')).includes('widget-web-code'));
});

for (const mode of ['release', 'dev'] as const) {
  test(`web island proxy and DOM errors in JavaScriptCore (${mode})`, async () => {
    const dir = tempProject({ ...COMPONENTS, 'next-native.config.json': CONFIG() });
    const outFile = path.join(dir, `islands.${mode}.js`);
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    const s = runScenario(outFile, ...(mode === 'dev' ? ['strict-dev.js'] : []), 'dom-fallback.js');
    assert.ok(s.ok, s.output);
    // island-safety-net: next-native's own error in both modes (release: was JavaScriptCore's ReferenceError); it failed
    // in an effect, after it was shown, so it keeps its server children
    assert.match(s.output, /next-native: client component app\/touches-dom\.tsx#default needs a DOM \(`document` is not available in native client components\); safety net: it failed after it was shown natively/);
    assert.doesNotMatch(s.output, /variable: HTMLElement|HTMLElement is not defined|error \#185|Maximum update depth/, 'no ReferenceError, no render loop');
    if (mode === 'dev') assert.match(s.output, /app\/chart\.tsx: the element of a native component \(Inner\) in prop title\.\$nnEl\.props\.children\.4 is not in the web islands bundle/);

  });
}

test('dev: a file that gains "use web" restarts the islands build; the web page rebuilds on edits', async (t) => {
  watchSequence(t);
  const dir = tempProject({ ...COMPONENTS, 'next-native.config.json': CONFIG() });
  let rebuilt: () => void = () => {};
  const w = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'islands.js'), mode: 'dev', watch: true, onRebuild: () => rebuilt() });
  let built: (r: { ok: boolean; changed?: string[] }) => void = () => {};
  const first = new Promise<{ ok: boolean }>((resolve) => (built = resolve));
  const page = watchWebIslands({ projectDir: dir, outDir: path.join(dir, 'out'), mode: 'dev', modules: w.web, css: '' }, (r) => built(r));
  try {
    assert.deepEqual(w.web.map((m) => m.reason), ['use web', 'auto']);
    assert.equal((await within(first, 180, `the web page's first build`)).ok, true);

    const touches = path.join(dir, 'app/touches-dom.tsx');
    const restarted = new Promise<void>((resolve) => (rebuilt = resolve));
    fs.writeFileSync(touches, fs.readFileSync(touches, 'utf8').replace('"use client";', '"use client";\n"use web";'));
    await within(restarted, 180, `no restart after app/touches-dom.tsx gained "use web": ${WATCHER}`);
    assert.deepEqual(w.web.map((m) => m.reason), ['use web', 'use web', 'auto'], 'the result reports the current web islands');
    assert.equal(w.web[1].key, '[project]/app/touches-dom.tsx');

    const edited = new Promise<{ ok: boolean; changed?: string[] }>((resolve) => (built = resolve));
    const chart = path.join(dir, 'app/chart.tsx');
    fs.writeFileSync(chart, fs.readFileSync(chart, 'utf8').replace('chart-web-code', 'chart-web-edit'));
    const r = await within(edited, 180, `no web page build after editing app/chart.tsx: ${WATCHER}`);
    assert.equal(r.ok, true);
    // dev-save-overhead: the page's module the save reached (the shells reload only the islands that render it)
    assert.deepEqual(r.changed, ['[project]/app/chart.tsx']);
    assert.ok(webPage(path.join(dir, 'out')).includes('chart-web-edit'));
  } finally {
    await page.close();
    await w.close!();
  }
});

test('documentElement.getElementsByClassName finds current descendants, including literal punctuation', async () => {
  const { document } = await import('../../runtime/web/document.js');
  const g = globalThis as { __nn?: unknown };
  const old = g.__nn;
  let rows = [[-890, 'html', -1, { className: 'tile active' }], [-891, 'body', 0, {}],
    [-892, 'div', 1, { id: 'item', className: 'tile active md:p-4' }], [-893, 'p', 1, { className: 'tile' }]];
  g.__nn = { formOp: (op: string) => op === 'query' ? JSON.stringify(rows) : '' };
  try {
    const html = document.documentElement;
    const items = html.getElementsByClassName(' tile\tactive ');
    assert.equal(items.length, 1);
    assert.equal(items.namedItem('item'), items[0]);
    assert.equal(html.getElementsByClassName('md:p-4').item(0), items[0]);
    assert.equal(html.getElementsByClassName('active.tile').length, 0);
    assert.equal(html.getElementsByClassName('  ').length, 0);
    rows = rows.slice(0, 2);
    assert.equal(items.item(0), null);
    assert.deepEqual([...items], []);
  } finally { if (old === undefined) delete g.__nn; else g.__nn = old; }
});

test('document-lite\'s documentElement: classes and attributes on <html> go to the native documents (setRootTheme)', async () => {
  const calls: [string, string][] = [];
  (globalThis as { __nnWeb?: unknown }).__nnWeb = { setRootTheme: (a: string, v: string) => calls.push([a, v]) };
  const { document } = await import('../../runtime/web/document.js');
  const html = document.documentElement;
  html.setAttribute('data-mantine-color-scheme', 'dark'); // Mantine's MantineProvider (color scheme "auto": matchMedia)
  html.classList.add('dark'); // a theme toggle
  assert.equal(html.classList.toggle('dark'), false);
  html.dataset.colorScheme = 'light';
  html.className = 'a b';
  html.removeAttribute('data-mantine-color-scheme');
  assert.deepEqual(calls, [['html data-mantine-color-scheme', '=dark'], ['class', 'dark'], ['class', ''], ['html data-color-scheme', '=light'], ['class', 'a b'],
    ['html data-mantine-color-scheme', '']]);
  assert.deepEqual([html.getAttribute('data-color-scheme'), html.dataset.colorScheme, html.classList.contains('b'), html.hasAttribute('data-mantine-color-scheme')],
    ['light', 'light', true, false]);
  // island-scheme: `style.colorScheme` is `style="color-scheme: …"` (web islands' pages take it); other properties ignored
  calls.length = 0;
  html.style.colorScheme = 'dark';
  html.style.setProperty('--radius', '1rem');
  assert.deepEqual([html.style.colorScheme, html.style.getPropertyValue('color-scheme'), html.getAttribute('style')], ['dark', 'dark', 'color-scheme: dark;']);
  html.style.setProperty('color-scheme', 'light');
  assert.equal(html.style.removeProperty('color-scheme'), 'light');
  html.style.colorScheme = 'dark';
  (html.style as unknown as { colorScheme: string | null }).colorScheme = null; // as React DOM clears it (CSSStyleDeclaration takes null)
  assert.deepEqual(calls, [['style', 'color-scheme: dark;'], ['var --radius', '1rem'], ['style', 'color-scheme: light;'], ['style', ''], ['style', 'color-scheme: dark;'], ['style', '']]);
  assert.equal(html.style.colorScheme, '');
  // runtime-rem: `style.fontSize` (`setProperty("font-size")`) joins color-scheme in the style attribute: <html>'s font
  // size natively, which rem follows (NNDocument.rootFontChanged)
  calls.length = 0;
  html.style.colorScheme = 'dark';
  html.style.fontSize = '20px';
  assert.deepEqual([html.style.fontSize, html.style.getPropertyValue('font-size'), html.getAttribute('style')], ['20px', '20px', 'color-scheme: dark; font-size: 20px;']);
  html.style.setProperty('font-size', '125%');
  assert.equal(html.style.removeProperty('font-size'), '125%');
  html.style.colorScheme = '';
  assert.deepEqual(calls, [['style', 'color-scheme: dark;'], ['style', 'color-scheme: dark; font-size: 20px;'], ['style', 'color-scheme: dark; font-size: 125%;'],
    ['style', 'color-scheme: dark;'], ['style', '']]);
  // script-custom-properties: custom properties on <html>'s / <body>'s style are their inline ones natively ("var",
  // "body-var": the native documents restyle), trimmed, sent when they change; removeProperty sends ""
  calls.length = 0;
  html.style.setProperty('--primary', ' #16a34a ');
  html.style.setProperty('--primary', '#16a34a');
  assert.equal(html.style.getPropertyValue('--primary'), '#16a34a');
  assert.equal(html.style.removeProperty('--primary'), '#16a34a');
  assert.equal(html.style.removeProperty('--primary'), '');
  (document.body as unknown as { style: CSSStyleDeclaration }).style.setProperty('--gap', '4px');
  (html.style as unknown as { cssText: string }).cssText = '--a: 1px; --b: red';
  (html.style as unknown as { cssText: string }).cssText = '--b: blue';
  assert.equal((html.style as unknown as { cssText: string }).cssText, '--b: blue;');
  html.style.removeProperty('--b');
  assert.deepEqual(calls, [['var --primary', '#16a34a'], ['var --primary', ''], ['body-var --gap', '4px'],
    ['var --radius', ''], ['var --a', '1px'], ['var --b', 'red'], ['var --a', ''], ['var --b', 'blue'], ['var --b', '']]); // cssText replaces them all
  (document.body as unknown as { style: CSSStyleDeclaration }).style.removeProperty('--gap');
  html.style.removeProperty('--radius');
  // ui-libs-check: a scroll lock saves a property with its priority before it sets it (UI SDK's modal setStyle)
  assert.deepEqual([html.style.getPropertyPriority('overflow'), (document.body as unknown as { style: CSSStyleDeclaration }).style.getPropertyPriority('--gap')], ['', '']);
  // npm-sample-2-clusters fix: cssText replaces the whole inline style: what it leaves out goes, color-scheme too (the
  // page returns to light, as Chrome's)
  calls.length = 0;
  const css = html.style as unknown as { cssText: string };
  html.style.colorScheme = 'dark';
  css.cssText = 'color-scheme: light; --c: 1px';
  assert.equal(css.cssText, 'color-scheme: light; --c: 1px;');
  css.cssText = '';
  assert.deepEqual([html.style.colorScheme, html.getAttribute('style'), css.cssText], ['', null, '']);
  assert.deepEqual(calls, [['style', 'color-scheme: dark;'], ['style', 'color-scheme: light;'], ['var --c', '1px'], ['style', ''], ['var --c', '']]);
  // <body>'s classes (shadcn-v4's ActiveThemeProvider): "body-class", iterable as the provider reads them
  calls.length = 0;
  const body = document.body as unknown as { classList: DOMTokenList & Iterable<string>; className: string };
  body.classList.add('theme-default');
  for (const c of Array.from(body.classList)) if (c.startsWith('theme-')) body.classList.remove(c);
  body.classList.add('theme-blue', 'theme-scaled');
  assert.deepEqual([body.className, body.classList.contains('theme-blue'), body.classList.length], ['theme-blue theme-scaled', true, 2]);
  assert.deepEqual(calls, [['body-class', 'theme-default'], ['body-class', ''], ['body-class', 'theme-blue theme-scaled']]);
  // element-leftovers (a, b): an empty value is an attribute ("=", `[data-x]` matches it), removal sends ""; <body>'s
  // attributes as <html>'s (react-remove-scroll-bar: `body.setAttribute("data-scroll-locked", "1")`, read back with getAttribute)
  calls.length = 0;
  html.setAttribute('data-empty', '');
  const b = document.body as unknown as Element & { dataset: DOMStringMap };
  b.setAttribute('data-scroll-locked', String(parseInt(b.getAttribute('data-scroll-locked') || '0', 10) + 1));
  b.dataset.state = '';
  assert.deepEqual([html.hasAttribute('data-empty'), html.getAttribute('data-empty'), b.getAttribute('data-scroll-locked'), b.hasAttribute('data-state'), 'state' in b.dataset],
    [true, '', '1', true, true]);
  assert.equal(b.toggleAttribute('data-open'), true);
  b.removeAttribute('data-scroll-locked');
  delete b.dataset.state;
  b.toggleAttribute('data-open');
  html.removeAttribute('data-empty');
  b.removeAttribute('data-never-set'); // nothing to remove: nothing sent
  assert.deepEqual(calls, [['html data-empty', '='], ['body data-scroll-locked', '=1'], ['body data-state', '='], ['body data-open', '='],
    ['body data-scroll-locked', ''], ['body data-state', ''], ['body data-open', ''], ['html data-empty', '']]);
  assert.deepEqual([b.hasAttribute('data-scroll-locked'), b.getAttribute('data-state')], [false, null]);
  // ios-fixed-pans fix: `overflow: hidden` on <body> (tailadmin's Modal) or <html> (Headless UI) is a scroll lock: the
  // page stops taking pans ("scroll-lock") while either element holds it; every lock is sent (a navigation drops it natively)
  calls.length = 0;
  const bodyStyle = (document.body as unknown as { style: CSSStyleDeclaration }).style;
  bodyStyle.overflow = 'hidden';
  Object.assign(html.style, { overflow: 'hidden', paddingRight: '15px' }); // Headless UI's lock (and its scrollbar gap)
  bodyStyle.overflow = '';
  assert.equal(html.style.removeProperty('overflow'), 'hidden');
  bodyStyle.setProperty('overflow', 'clip');
  bodyStyle.setProperty('padding-right', '0px');
  assert.deepEqual([bodyStyle.overflow, bodyStyle.getPropertyValue('padding-right'), html.style.colorScheme], ['clip', '0px', '']);
  bodyStyle.overflow = 'auto';
  assert.deepEqual(calls, [['scroll-lock', '1'], ['scroll-lock', '1'], ['scroll-lock', ''], ['scroll-lock', '1'], ['scroll-lock', '']]);
  delete (globalThis as { __nnWeb?: unknown }).__nnWeb;
});

test('next-themes shim: <html>\'s theme and, with enableColorScheme (default), its color-scheme as next-themes sets them', async () => {
  const { createElement } = await import('react');
  const { renderToString } = await import('react-dom/server');
  const g = globalThis as { __nnWeb?: unknown; localStorage?: unknown };
  let n = 0;
  // a fresh shim per case (it remembers what <html> has); `stored`: the theme in localStorage
  const root = async (props: Record<string, unknown>, stored?: string) => {
    const calls: [string, string][] = [];
    g.__nnWeb = { setRootTheme: (a: string, v: string) => calls.push([a, v]) };
    g.localStorage = { getItem: () => stored ?? null, setItem() {} };
    const { ThemeProvider } = await import(`../../runtime/shims/next-themes.js?case=${n++}`);
    renderToString(createElement(ThemeProvider, props, createElement('span')));
    return Object.fromEntries(calls);
  };
  try {
    // the probe's setup (shadcn): the class, and the scheme of the theme
    assert.deepEqual(await root({ attribute: 'class', defaultTheme: 'light', enableSystem: false }), { class: 'light', style: 'color-scheme: light;' });
    assert.deepEqual(await root({ attribute: 'class' }, 'dark'), { class: 'dark', style: 'color-scheme: dark;' });
    assert.deepEqual(await root({ attribute: 'class', forcedTheme: 'dark' }), { class: 'dark', style: 'color-scheme: dark;' });
    assert.deepEqual(await root({ value: { dark: 'theme-dark' } }, 'dark'), { 'data-theme': 'theme-dark', style: 'color-scheme: dark;' });
    // a theme that is neither light nor dark: the default theme's scheme if it is one, else none (next-themes 0.4)
    assert.deepEqual(await root({ themes: ['light', 'dark', 'blue'], defaultTheme: 'dark' }, 'blue'), { 'data-theme': 'blue', style: 'color-scheme: dark;' });
    assert.deepEqual(await root({ themes: ['light', 'dark', 'blue'] }, 'blue'), { 'data-theme': 'blue', style: '' });
    assert.deepEqual(await root({ attribute: 'class', enableColorScheme: false }, 'dark'), { class: 'dark' });
    // npm-sample-2-clusters: natively through document-lite's <html> when there is one, so code reading
    // `documentElement.className` / `style.colorScheme` sees the theme (as in Chrome); it sends them on
    const ops: string[] = [];
    (g as { __nnDocument?: unknown }).__nnDocument = { documentElement: {
      classList: { add: (c: string) => ops.push('+' + c), remove: (c: string) => ops.push('-' + c) },
      style: { set colorScheme(v: string) { ops.push('scheme ' + v); } },
      setAttribute: (a: string, v: string) => ops.push(a + '=' + v), removeAttribute: (a: string) => ops.push('!' + a) } };
    assert.deepEqual(await root({ attribute: 'class', defaultTheme: 'light', enableSystem: false }), {}, 'nothing sent directly');
    assert.deepEqual(ops, ['+light', 'scheme light']);
    ops.length = 0;
    await root({ attribute: 'data-theme' }, 'dark');
    assert.deepEqual(ops, ['data-theme=dark', 'scheme dark']);
  } finally {
    delete (g as { __nnDocument?: unknown }).__nnDocument;
    delete g.__nnWeb;
    delete g.localStorage;
  }
});

// contrarian-review-2 (cr2-sec): useTheme().resolvedTheme with a forcedTheme is next-themes' own (0.4.6: the stored or
// system theme, not the forced one: `resolvedTheme: theme === "system" ? systemTheme : theme`; code reads forcedTheme for
// that). An outside change (395314b6d6) made it the forced theme.
test('next-themes shim: useTheme().resolvedTheme with a forcedTheme is next-themes\' own', async () => {
  const { createElement } = await import('react');
  const { renderToString } = await import('react-dom/server');
  const g = globalThis as { window?: unknown; localStorage?: unknown; matchMedia?: unknown; __nnWeb?: unknown };
  const had = { window: g.window, matchMedia: g.matchMedia };
  g.window ??= globalThis; // (next-themes reads localStorage / matchMedia only in a browser)
  g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} }); // (server rendering: the shim's system theme is light)
  g.__nnWeb = { setRootTheme() {} };
  let n = 0;
  const seen = async (mod: { ThemeProvider: unknown; useTheme(): Record<string, unknown> }, props: Record<string, unknown>, stored?: string) => {
    g.localStorage = { getItem: () => stored ?? null, setItem() {} };
    let v: Record<string, unknown> = {};
    const Probe = () => { v = mod.useTheme(); return null; };
    renderToString(createElement(mod.ThemeProvider as never, props, createElement(Probe)));
    return v.resolvedTheme;
  };
  try {
    const real = await import('next-themes');
    for (const [props, stored] of [[{ forcedTheme: 'dark' }, 'light'], [{ forcedTheme: 'light' }, 'dark'], [{ forcedTheme: 'dark', enableSystem: false }, 'light'], [{ forcedTheme: 'light', defaultTheme: 'dark' }, undefined]] as const) {
      const shim = await import(`../../runtime/shims/next-themes.js?resolved=${n++}`);
      assert.equal(await seen(shim, props, stored), await seen(real as never, props, stored), JSON.stringify([props, stored]));
    }
  } finally {
    if (had.window === undefined) delete g.window; else g.window = had.window;
    if (had.matchMedia === undefined) delete g.matchMedia; else g.matchMedia = had.matchMedia;
    delete g.localStorage;
    delete g.__nnWeb;
  }
});

test('npm-dom-scan: optional chaining lowered by tsc / Babel / terser guards a global as `?.` does (use-debounce)', () => {
  const use = (code: string) => scanModule(code, '/a/node_modules/lib/index.mjs');
  // use-debounce 10's minified flush on visibilitychange
  assert.equal(use('export function f(x) { var r, h; "hidden" === (null == (r = globalThis.document) ? void 0 : r.visibilityState) && x(); '
    + 'null == (h = globalThis.document) || null == h.addEventListener || h.addEventListener("visibilitychange", x); }'), null);
  assert.equal(use('export const f = () => { var _a; return (_a = window.document) === null || _a === void 0 ? void 0 : _a.hidden; };'), null, 'tsc\'s form');
  assert.deepEqual(use('export const f = () => window.HTMLElement != null ? window.HTMLElement : class {};'), { apis: [], guarded: ['window.HTMLElement'] }, 'x != null');
  assert.deepEqual(use('export const f = () => null == document ? 0 : document.designMode;'), { apis: ['document', 'document.designMode'], guarded: [] },
    'a bare global is no guard: it throws where undeclared');
  assert.deepEqual(use('export const f = () => null == (r = 1) ? window.document.designMode : 0;'), { apis: ['window.document'], guarded: [] }, 'only the compared value is tested');
  // an absent global is `undefined`, never `null`: a strict comparison with null alone guards nothing
  assert.deepEqual(use('export const title = () => window.document !== null ? "t:" + window.document.designMode.length : "no-dom";'),
    { apis: ['window.document'], guarded: [] }, 'x !== null is no guard');
  assert.deepEqual(use('export const f = (x) => window.HTMLElement !== null && x instanceof window.HTMLElement;'),
    { apis: ['window.HTMLElement'], guarded: [] }, 'x !== null && … is no guard');
  assert.deepEqual(use('export const f = () => null === window.document ? 0 : window.document.designMode;'), { apis: ['window.document'], guarded: [] }, 'null === x');
  assert.deepEqual(use('export const f = () => { var _a; return (_a = window.document) === null || _b === void 0 ? void 0 : _a.hidden; };'),
    { apis: ['window.document'], guarded: [] }, 'the pair must compare the same value');
  assert.deepEqual(use('export const f = () => window.document !== undefined ? window.document.designMode : 0;'), { apis: [], guarded: ['window.document'] }, 'x !== undefined');
  assert.deepEqual(use('export const f = () => void 0 === window.document ? 0 : window.document.designMode;'), { apis: [], guarded: ['window.document'] }, 'void 0 === x');
  assert.deepEqual(use('export const f = () => { var _a; return (_a = window.document) !== null && _a !== void 0 ? _a : 0; };'), null, '`??` lowered');
  assert.deepEqual(use('export const f = () => window.document == undefined ? 0 : window.document.designMode;'), { apis: [], guarded: ['window.document'] }, 'x == undefined');
});

test('npm-dom-scan: a rendered rescan keeps only uses the module\'s source had (an import named Node, scope-hoisted, is no DOM global)', async () => {
  // tiptap's extensions call `Node.create(…)` with @tiptap/core's Node; in the tree-shaken bundle that import is a free name
  const dir = tempProject({
    'node_modules/doc-core/package.json': '{"name":"doc-core","module":"index.mjs","sideEffects":false}',
    'node_modules/doc-core/index.mjs': 'export class Node { constructor(c) { this.config = c; } static create(c) { return new Node(c); } }\n',
    'node_modules/doc-ext/package.json': '{"name":"doc-ext","module":"index.mjs","sideEffects":false}',
    // its only DOM use is guarded (scanned, then folded away by the build's typeof define): Node.create is all that is left
    'node_modules/doc-ext/index.mjs': 'import { Node } from "doc-core";\nexport const fontsReady = () => typeof document !== "undefined" && document.fonts.ready;\n'
      + 'export const Paragraph = Node.create({ name: "paragraph" });\n',
    'app/doc.tsx': '"use client";\nimport { Paragraph } from "doc-ext";\nexport default function Doc() { return <p>{Paragraph.name + "doc-native-code"}</p>; }\n',
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), [], 'no web island');
  assert.ok(nativeCode(outFile).includes('doc-native-code'));
});

test('npm-dom-scan: packages whose DOM uses their components never reach run natively (checked on both platforms)', async () => {
  // react-syntax-highlighter's refractor grammars and prism-react-renderer bundle Prism's highlightElement (innerHTML)
  const dir = tempProject({
    'node_modules/prism-react-renderer/package.json': '{"name":"prism-react-renderer","module":"index.mjs","sideEffects":false}',
    'node_modules/prism-react-renderer/index.mjs': 'export const highlightElement = (el, html) => { el.innerHTML = html; };\n'
      + 'export const Highlight = (p) => p.children({ tokens: [[{ content: p.code }]] });\n',
    'app/code.tsx': '"use client";\nimport { Highlight, highlightElement } from "prism-react-renderer";\nconst keep = highlightElement;\n'
      + 'export default function Code() { return <pre>{Highlight({ code: "x", children: ({ tokens }: { tokens: { content: string }[][] }) => tokens[0][0].content + "code-native" })}{String(!!keep)}</pre>; }\n',
  });
  const outFile = path.join(dir, 'out/islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), []);
  assert.ok(nativeCode(outFile).includes('code-native'));
});

test('npm-package-build-bugs: a CommonJS module whose every export is under `typeof document` needs a DOM (lottie-web\'s UMD)', () => {
  const umd = (test: string) => `${test} && (function (global, factory) {\n  typeof exports === 'object' && typeof module !== 'undefined' ? module.exports = factory() : (global.x = factory());\n})(this, function () { return {}; });\n`;
  assert.ok(cjsNeedsDocument(umd('(typeof document !== "undefined") && (typeof navigator !== "undefined")'), 'lottie.js'));
  assert.ok(cjsNeedsDocument(umd('"undefined" != typeof document'), 'min.js'));
  assert.ok(cjsNeedsDocument('if (typeof document !== "undefined") { module.exports = require("./dom.js"); }\n', 'if.js'));
  // not: exports outside the test, the test negated, ESM, no test at all, an else branch that exports
  assert.ok(!cjsNeedsDocument('module.exports = {};\nif (typeof document !== "undefined") module.exports.dom = 1;\n', 'partial.js'));
  assert.ok(!cjsNeedsDocument(umd('(typeof document === "undefined")'), 'negated.js'));
  assert.ok(!cjsNeedsDocument('export const x = typeof document !== "undefined" && 1;\n', 'esm.js'));
  assert.ok(!cjsNeedsDocument('module.exports = typeof document !== "undefined" ? 1 : 2;\n', 'ternary.js'));
  assert.ok(!cjsNeedsDocument('if (typeof document !== "undefined") module.exports = 1; else module.exports = 2;\n', 'else.js'));
});

// npm-dom-lite-members (npm-dom-scan §5 #1, #2, #3, #9): a node's ownerDocument (document-lite), its defaultView, getRootNode(),
// offsetParent, pointer capture and document.hasFocus() are island members; what is read on the document they return is a
// use as `document.x` is; a bare `document` value is document-lite (bareDocuments). The code is each package's own.
test('scan: ownerDocument / defaultView / getRootNode / offsetParent / pointer capture / hasFocus, bare document values', () => {
  const use = (code: string, file = 'x.js') => scanModule(code, file);
  // @tanstack/virtual-core, react-window, react-virtuoso, react-toastify, react-resizable-panels (its capture calls)
  assert.equal(use('export function f(el) { if (el && "ownerDocument" in el) return el.ownerDocument.defaultView; }'), null);
  assert.equal(use('export function Z(e) { return e?.ownerDocument.defaultView ?? window; } export const ro = (e) => Z(e).ResizeObserver;'), null);
  assert.equal(use('export const rtl = (e) => e.ownerDocument.defaultView.getComputedStyle(e).direction === "rtl"; export const v = (u) => u.offsetParent !== null;'), null);
  assert.equal(use('export function h() { document.hasFocus() || b(); window.addEventListener("focus", y); }'), null);
  assert.equal(use('export const s = (r, e) => { r.isConnected && !r.hasPointerCapture?.(e.pointerId) && r.setPointerCapture?.(e.pointerId); r.releasePointerCapture(e.pointerId); };'),
    null, 'capture: no reason since touch-action keeps a touch\'s moves where it rules out the pan (ui-sdk-native-gaps)');
  // react-hotkeys-hook / floating-ui: the root node and its focus
  assert.equal(use('export const l = (ref) => { const root = ref.getRootNode(); return root.activeElement !== ref && !ref.contains(root.activeElement); };'), null);
  assert.equal(use('export const q = (el) => el.getRootNode().querySelector("#menu") ?? el.ownerDocument.getElementById("x");'), null, 'by #id: document-lite');
  // zag-js' scope (a library's own getRootNode()), floating-ui's viewport rect (the owner's <body> and compatMode)
  assert.equal(use('export const v = (html) => { const doc = html.ownerDocument; return html.ownerDocument.body.clientWidth + (doc.compatMode === "CSS1Compat"); };'), null);
  // what document-lite has not
  assert.deepEqual(use('export const m = (el) => el.ownerDocument.createElement("div");'), { apis: ['document.createElement'], guarded: [] });
  assert.equal(use('export const m = (el) => el?.getRootNode().querySelectorAll(".row");'), null, 'a query by any selector: document-lite\'s');
  assert.deepEqual(use('export const m = (el) => el?.getRootNode().createDocumentFragment();'), { apis: ['document.createDocumentFragment'], guarded: [] });
  assert.deepEqual(use('export const m = (doc) => new doc.defaultView.DOMParser(f);'), { apis: ['window.DOMParser'], guarded: [] });
  assert.deepEqual(use('export const m = (doc) => doc.defaultView.DOMParser ? new doc.defaultView.DOMParser(f) : 0;'), { apis: [], guarded: ['window.DOMParser'] }, 'tested: guarded');
  assert.equal(use('export const m = (doc) => new doc.defaultView.MutationObserver(f);'), null, 'the window\'s MutationObserver: islands have it');
  assert.equal(use('export const isH = (n) => n instanceof n.ownerDocument.defaultView.HTMLElement;'), null, 'its DOM classes (dnd-kit, floating-ui)');
  // bare `document` values become document-lite; tests of it, typeof and `document.x` stay as they were
  const bare = (code: string) => (bareDocuments() as unknown as { transform: { handler: (code: string, id: string) => { code: string } | null } }).transform.handler(code, 'x.js')?.code ?? null;
  assert.equal(bare('function De(e = !1, t = document) {} const Z = (e) => e?.ownerDocument ?? document; const g = { getRootNode: () => document, getDocument() { return document; }, document }; f(document); const d = ref || o?.document || document;'),
    'function De(e = !1, t = __nnDocument) {} const Z = (e) => e?.ownerDocument ?? __nnDocument; const g = { getRootNode: () => __nnDocument, getDocument() { return __nnDocument; }, document: __nnDocument }; f(__nnDocument); const d = ref || o?.document || __nnDocument;');
  assert.equal(bare('if (document) x(); const a = typeof document; document.body.x = 1; const b = document && 1; const c = document?.title; const { document: d } = o; o.document = 2;'), null, 'tests, typeof, members, names');
  assert.equal(bare('const document = globalThis.x; export const f = () => document;'), null, 'a binding of that name');
  assert.equal(use(bare('export function De(e = !1, t = document) { return t; } export const env = { getDocument: () => document };')!), null);
  assert.deepEqual(use('export const f = () => { if (document) return 1; };'), { apis: ['document'], guarded: [] }, 'a bare `document` in a test is still a use');
  // isomorphic layout effects are React's layout effects natively, as in a browser, in every form the packages write
  const iso = (code: string) => (isoLayoutEffects() as unknown as { transform: { handler: (code: string) => { code: string } | null } }).transform.handler(code)?.code ?? null;
  assert.equal(iso('const Le = typeof document > "u" ? E.useEffect : E.useLayoutEffect;'), 'const Le = false ? E.useEffect : E.useLayoutEffect;', 'react-virtuoso');
  assert.equal(iso('var isClient = typeof document !== \'undefined\';\nvar index = isClient ? useLayoutEffect : noop;'), 'var isClient = typeof document !== \'undefined\';\nvar index = true ? useLayoutEffect : noop;', 'floating-ui/react-dom');
  assert.equal(iso('var u = typeof document < "u" ? a.useLayoutEffect : a.useEffect;'), 'var u = true ? a.useLayoutEffect : a.useEffect;');
  assert.equal(iso('const y = typeof document > "u" ? 1 : 2;'), null, 'other tests stay');
  // what still needs native work keeps them web islands, with the reason (npm-dom-lite-members §3)
  assert.match(use('export function useMachine() {}', '/a/node_modules/@zag-js/react/dist/machine.mjs')!.apis[0], /zag-js machine/);
  assert.match(use('const virtuoso = 1;', '/a/node_modules/react-virtuoso/dist/index.mjs')!.apis[0], /renders every item natively/);
  assert.equal(use('const Toastify = 1;', '/a/node_modules/react-toastify/dist/index.mjs'), null);
  assert.equal(use(bare('export const s = (props) => { const getRootNode = () => props.getRootNode?.() ?? document; return (id) => getRootNode().getElementById(id); };')!), null);
});

// ndlm-fix (ndlm-skeptic's must-fix): a document or window held in a name is checked as the direct chain is; a captured
// drag still ends at the touch slop natively (setPointerCapture a reason); floating-ui's useDismiss waits for an outside
// press no document listener gets natively; TanStack's window virtualizer keeps the window as its scroll element.
test('scan: documents held in names, setPointerCapture, useDismiss; the window as a value', () => {
  const use = (code: string, file = 'x.js') => scanModule(code, file)?.apis ?? null;
  const bare = (code: string) => (bareDocuments() as unknown as { transform: { handler: (code: string, id: string) => { code: string } | null } }).transform.handler(code, 'x.js')?.code ?? code;
  // ndlm-skeptic's scan-probe forms that document-lite cannot serve (web islands before npm-dom-lite-members, native after it)
  assert.equal(use('export function f(el) { const doc = el.ownerDocument; const s = doc.createElement("style"); doc.head.appendChild(s); }'), null, 'a run-time <style>: document-lite\'s (ui-sdk-native-gaps)');
  assert.deepEqual(use('function getDocument(n) { return n?.ownerDocument ?? document; }\nexport function f(el) { const d = getDocument(el).createElement("div"); getDocument(el).body.appendChild(d); }'.replace('?? document', '?? __nnDocument')),
    ['document.body.appendChild', 'document.createElement'], 'a module\'s own helper returning the document');
  assert.deepEqual(use('export function f(el) { const doc = el.ownerDocument; const r = doc.createRange(); r.selectNodeContents(el); doc.getSelection().addRange(r); }'), ['document.createRange', 'document.getSelection']);
  assert.equal(use('export function f(el, x, y) { const doc = el.ownerDocument; return doc.elementFromPoint(x, y); }'), null, 'elementFromPoint: document-lite\'s (recharts-native)');
  assert.deepEqual(use('function getWindow(n) { return n?.ownerDocument?.defaultView || window; }\nexport function f(el, cb) { const win = getWindow(el); const o = new win.DOMParser(cb); o.parseFromString(el, "text/html"); }'), ['window.DOMParser']);
  assert.deepEqual(use('export function f(el) { const root = el.getRootNode(); return root.createRange(); }'), ['document.createRange']);
  assert.deepEqual(use(bare('export function f() { const d = document; const c = d.createElement("canvas"); return c.getContext; }')), ['.getContext', 'document.createElement']);
  assert.deepEqual(use(bare('export function f(container) { const root = container || document; return root.createRange(); }')), ['document.createRange']);
  assert.equal(use(bare('export function f(container) { const root = container || document; return root.querySelectorAll(".item"); }')), null);
  assert.deepEqual(use(bare('export function f(doc = document) { return doc.createElement("textarea"); }')), ['document.createElement']);
  assert.deepEqual(use(bare('const getDoc = () => document;\nexport function f(n) { getDoc().body.appendChild(n); getDoc().body.style.overflow = "hidden"; }')), ['document.body.appendChild']);
  assert.deepEqual(use('export const f = (el, n) => el.ownerDocument.body.appendChild(n);'), ['document.body.appendChild'], 'adding to <body>: a no-op natively');
  assert.deepEqual(use('export const f = (el) => el.ownerDocument.body.querySelectorAll("[data-x]");'), ['document.body.querySelectorAll'], 'what document-lite\'s <body> has not');
  // what document-lite has stays native through a name; a name bound twice is no alias (as rootAlias)
  assert.equal(use('export function f(el) { const root = el.getRootNode(); return root.activeElement; }'), null);
  assert.equal(use('export function f(el) { const root = el.getRootNode(); return isShadowRoot(root) ? root.host : null; }'), null, 'a document has no host (undefined, as in Chrome)');
  assert.equal(use('export function f(el, h) { const doc = el.ownerDocument; doc.addEventListener("keydown", h); doc.body.style.overflow = "hidden"; return [doc.querySelector("#id"), doc.documentElement.clientWidth, doc.body.clientWidth]; }'), null);
  assert.equal(use('export function f(el) { const win = el.ownerDocument.defaultView; return [win.getComputedStyle(el).overflowY, win.innerHeight, el instanceof win.HTMLElement, win.ResizeObserver ? 1 : 0]; }'), null);
  assert.deepEqual(scanModule('export function f(el) { const win = el.ownerDocument.defaultView; return win.DOMParser && new win.DOMParser(g); }', 'x.js'), { apis: [], guarded: ['window.DOMParser'] });
  assert.equal(use('export function a(doc) { return doc.createElement("x"); }\nexport function b(el) { const doc = el.ownerDocument; return doc.createElement("y"); }'), null, 'bound twice: not followed');
  // pointer capture: no reason (ui-sdk-native-gaps: a ref's capture in an effect, as an app's own handler)
  assert.equal(use('export function D() { const r = useRef(null); useEffect(() => { const el = r.current; el.addEventListener("pointerdown", (e) => el.setPointerCapture(e.pointerId)); }, []); }'), null);
  assert.equal(scanModule('export const S = () => <span onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)} />;', 'x.jsx'), null);
  // floating-ui's useDismiss, at its own top-level statement (dom-exports.ts: importers of its other exports stay native)
  const fui = '/a/node_modules/@floating-ui/react/dist/floating-ui.react.mjs';
  const d = scanModule('function useFloating() { return 1; }\nfunction useDismiss(context, props) { return {}; }\nexport { useFloating, useDismiss };', fui, true)!;
  assert.match(d.apis[0], /^useDismiss \(an outside press/);
  assert.deepEqual(d.at, { [d.apis[0]]: [1] });
  assert.match(use('function useDismiss$1(c) {}', fui)![0], /^useDismiss/, 'renamed by the bundler');
  assert.equal(use('function useFloating() { return 1; }', fui), null, 'tree-shaken: no useDismiss');
  assert.equal(use('function useDismiss() {}', '/a/app/x.js'), null, 'only floating-ui\'s');
  // the window as TanStack Virtual's scroll element and first offset: the browser's arm, which islands have
  const iso = (code: string) => (isoLayoutEffects() as unknown as { transform: { handler: (code: string) => { code: string } | null } }).transform.handler(code)?.code ?? null;
  assert.equal(iso('getScrollElement: () => typeof document !== "undefined" ? window : null,\n    initialOffset: () => typeof document !== "undefined" ? window.scrollY : 0,'),
    'getScrollElement: () => true ? __nnDocument.defaultView : null,\n    initialOffset: () => true ? __nnDocument.defaultView.scrollY : 0,');
  assert.equal(iso('const w = "undefined"!=typeof document?window:void 0;'), 'const w = true ? __nnDocument.defaultView :void 0;');
  assert.equal(iso('const w = typeof document !== "undefined" ? window.document : null;'), null, 'the window\'s document: not the window');
});

test('web islands page: a save reaches the page module keys that import it, else every island (dev-save-overhead)', () => {
  const E = '\0nn-web-islands-entry';
  const importers = new Map([['/a.tsx', [E]], ['/b.tsx', [E]], ['/lazy.tsx', [E]], ['/shared.ts', ['/a.tsx', '/lazy.tsx']],
    ['/deep.ts', ['/shared.ts']], ['/runtime.js', [E]], ['/pkg.js', ['/a.tsx', E]]]);
  const roots = new Map([['/a.tsx', 'A'], ['/b.tsx', 'B'], ['/lazy.tsx', 'L']]);
  assert.deepEqual(reachedKeys(['/deep.ts'], importers, roots), ['A', 'L'], 'through every importer');
  assert.deepEqual(reachedKeys(['/b.tsx'], importers, roots), ['B']);
  assert.equal(reachedKeys(['/runtime.js'], importers, roots), undefined, 'the page runtime (or a package the entry imports): every island');
  assert.equal(reachedKeys(['/pkg.js'], importers, roots), undefined);
  assert.equal(reachedKeys(['/new.ts'], importers, roots), undefined, 'no module of the page');
});

test('Web Animations on a host ref need a web island before the effect runs', async () => {
  const component = (call: string, tag = 'div', ref = 'item') => `"use client";
    import { useEffect, useRef } from 'react';
    export default function Sample() {
      const item = useRef(null);
      useEffect(() => { ${call} }, []);
      return <${tag} ref={${ref}} />;
    }`;
  const call = 'item.current.animate([{opacity: 0}, {opacity: 1}], {duration: 180})';
  const dir = tempProject({
    'app/fade.tsx': component(call),
    'app/page.tsx': 'export {default} from "./fade"',
    'app/wrapped/fade.tsx': component('(item.current.animate!)([], 180)', 'div', '(item)'),
    'app/wrapped/page.tsx': 'export {default} from "./fade"',
  });
  for (const platform of ['ios', 'android'] as const) {
    const result = await buildIslands({ projectDir: dir, outFile: path.join(dir, platform, 'islands.js'), platform, mode: 'release' });
    assert.ok(result.ok, result.error);
    assert.deepEqual(result.web.map(m => m.key).sort(), ['[project]/app/fade.tsx', '[project]/app/wrapped/fade.tsx'], platform);
    assert.deepEqual(result.dom.map(f => f.apis), [['.animate'], ['.animate']], platform);
  }
  for (const source of [component(call, 'Player'), component('item.current.animate?.([], 200)'),
    component('if (item.current.animate) ' + call), component('const f = item => ' + call),
    component('controls.animate([], 200)')]) {
    assert.equal(scanModule(source, 'sample.tsx'), null, source);
  }
});

const animationStudy = (...effects: string[]) => `function Sample() {
  const item = useRef<HTMLDivElement>(null);
  ${effects.map(body => `useEffect(() => { ${body} }, []);`).join('\n')}
  return <div ref={item} />;
}`;

test('a TypeScript assertion on the host ref does not hide Element.animate', () => {
  for (const receiver of ['item.current!', '(item.current as HTMLElement)', '(item.current!)']) {
    assert.deepEqual(scanModule(animationStudy(`${receiver}.animate([], 180)`), 'sample.tsx')?.apis, ['.animate']);
  }
  assert.equal(scanModule(animationStudy('item.current!.animate?.([], 180)'), 'sample.tsx'), null);
});

test('Web Animations recognize wrapped JSX refs on host elements only', () => {
  const study = animationStudy('item.current.animate([], 180)');
  for (const ref of ['(item)', 'item as React.RefObject<HTMLDivElement>', '(item satisfies React.Ref<HTMLDivElement>)!']) {
    const source = study.replace('ref={item}', `ref={${ref}}`);
    assert.deepEqual(scanModule(source, 'sample.tsx')?.apis, ['.animate'], ref);
    assert.equal(scanModule(source.replace('<div ', '<Player '), 'sample.tsx'), null, ref);
  }
});

test('Web Animations distinguish wrapped method calls from guards, optional calls and reads', () => {
  for (const method of ['(item.current.animate)', 'item.current.animate!', '((item.current.animate as Function)!)']) {
    const call = `${method}([], 180)`;
    assert.deepEqual(scanModule(animationStudy(call), 'sample.tsx')?.apis, ['.animate'], method);
    for (const body of [`if (${method}) ${call}`, `${method}?.([], 180)`, `consume(${method})`]) {
      assert.equal(scanModule(animationStudy(body), 'sample.tsx'), null, body);
    }
  }
});

test('a feature test guards only the animation calls it controls', () => {
  const call = 'item.current.animate([], 180);';
  const guarded = 'if (item.current.animate) ' + call;
  for (const source of [animationStudy(guarded, call), animationStudy(call, guarded),
    animationStudy(guarded + call), animationStudy('if (!item.current.animate) ' + call),
    animationStudy('if (item.current.animate || fallback) ' + call),
    animationStudy('if (item.current.animate !== null) ' + call)]) {
    assert.deepEqual(scanModule(source, 'sample.tsx')?.apis, ['.animate'], source);
  }
  for (const guard of ['if (item.current!.animate)', 'item.current.animate &&',
    'if (!item.current.animate) return;', 'if (typeof item.current.animate === "function")',
    'if (item.current && item.current.animate != null)', 'if (undefined === item.current.animate) return;']) {
    assert.equal(scanModule(animationStudy(guard + ' ' + call), 'sample.tsx'), null, guard);
  }
});

test('a side-effect import of window.customElements.define puts the rendering wrapper on the web', async () => {
  const dir = tempProject({
    'app/choice.tsx': `"use client";
      import "./register";
      export default function Choice() { return <choice-group />; }`,
    'app/register.ts': `window.customElements.define("choice-group", class extends HTMLElement {});
      export {};`,
    'app/page.tsx': 'export { default } from "./choice"',
  });
  const result = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode: 'release' });
  assert.ok(result.ok, result.error);
  assert.deepEqual(result.web.map(m => m.key), ['[project]/app/choice.tsx']);
});

test('a registration-only module needs the web island around the element it activates', async () => {
  const dir = tempProject({
    'app/choice.tsx': `"use client";
      import { useEffect } from "react";
      export function Choice() {
        useEffect(() => { void import("./register"); }, []);
        return <choice-group><button>Pick</button></choice-group>;
      }
      export function Label() { return <span>Label</span>; }`,
    'app/register.ts': `class ChoiceGroup extends HTMLElement {}
      if (!customElements.get("choice-group")) customElements.define("choice-group", ChoiceGroup);
      export {};`,
    'app/page.tsx': 'export { Choice as default } from "./choice"',
  });
  const result = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode: 'release' });
  assert.ok(result.ok, result.error);
  const uses = result.dom.filter(f => f.boundary === '[project]/app/choice.tsx');
  assert.deepEqual(uses.map(f => f.exports), [['Choice']]);
  assert.ok(uses[0].apis.includes('customElements.define'));
});

test('the hotkey hook needs a focused document for keyboard events', () => {
  const file = '/app/node_modules/react-hotkeys-hook/packages/react-hotkeys-hook/dist/index.js';
  assert.match(scanModule('function useHotkeys() {}', file)?.apis[0] ?? '', /document keyboard events/);
  assert.equal(scanModule('function useHotkeysContext() {}', file), null);
  assert.equal(scanModule('function useHotkeys() {}', '/app/client.js'), null);
});

test('Helmet with a React 19 dispatcher can render a title without its legacy DOM writer', () => {
  const file = '/app/node_modules/react-helmet-async/lib/index.esm.js';
  const legacy = 'function updateTags(newElement, tag) { newElement.innerHTML = tag.innerHTML; }';
  const modern = legacy + 'var isReact19 = major >= 19; function render(){ if (isReact19) return React.createElement(React19Dispatcher, props); return updateTags(node, data); }';
  assert.equal(scanModule(modern, file), null);
  assert.deepEqual(scanModule(legacy, file)?.apis, ['.innerHTML']);
  assert.deepEqual(scanModule(modern, '/app/client.js')?.apis, ['.innerHTML']);
  assert.deepEqual(scanModule(modern + 'el.innerHTML = html;', file)?.apis, ['.innerHTML']);
});
