// Islands' host instances as DOM elements (src/runtime/dom-element.js): listeners and the DOM event order for native
// events (React capture, DOM capture → target → bubble, React bubble), classList, dataset, style, the node tree,
// compareDocumentPosition, document.createTreeWalker, dangerouslySetInnerHTML — in JavaScriptCore against the
// harness's fake native tree. Run: node --experimental-strip-types --no-warnings src/compiler/test/dom-element.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-dom-element-'));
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

const LISTENERS = `"use client";
import { useEffect, useRef, useState } from "react";
export const log = [];
globalThis.__log = log;
export default function Listeners() {
  const outer = useRef(null), inner = useRef(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    const o = outer.current, i = inner.current;
    i.addEventListener("animationend", e => log.push([e instanceof AnimationEvent, e.target === i, e.animationName, e.elapsedTime, e.pseudoElement, e.cancelable].join(":")), {once: true});
    const form = o.querySelector("form"), file = form.firstElementChild;
    const cancel = e => {
      e.preventDefault();
      log.push([e.currentTarget.localName, e.bubbles, e.cancelable, e.defaultPrevented].join(":"));
    };
    file.addEventListener("cancel", cancel);
    form.addEventListener("cancel", cancel);
    o.querySelector("dialog").addEventListener("cancel", cancel);
    document.addEventListener("cancel", e => log.push("doc:" + (e.target === file)), { once: true });
    const abort = new AbortController();
    globalThis.__abortEnd = () => abort.abort();
    i.addEventListener("transitionend", e => log.push([e instanceof TransitionEvent, e.propertyName, e.elapsedTime, e.bubbles].join(":")), {signal: abort.signal});
    o.addEventListener("click", (e) => log.push("o-cap:" + e.eventPhase), true);
    o.addEventListener("click", (e) => log.push("o:" + e.eventPhase + ":" + (e.target === i)));
    i.addEventListener("click", (e) => log.push("i:" + e.eventPhase + ":" + e.clientX));
    i.addEventListener("click", () => log.push("i-once"), { once: true });
    i.addEventListener("pointerenter", () => log.push("i:enter"));
    o.addEventListener("pointerenter", () => log.push("o:enter"));
    o.addEventListener("pointerleave", () => log.push("o:leave"));
    i.addEventListener("pointerleave", () => log.push("i:leave"));
    i.addEventListener("mouseout", (e) => log.push("out:" + (e.relatedTarget === o)));
    i.addEventListener("mouseleave", (e) => log.push("leave:" + (e.relatedTarget === o)));
    const stop = (e) => { if (globalThis.__stopAt === "inner") e.stopPropagation(); };
    i.addEventListener("click", stop);
    o.addEventListener("pointerdown", (e) => log.push("o:down:" + e.pointerType + ":" + e.button));
  }, []);
  return (
    <section ref={outer} id="outer" onAnimationEndCapture={e => log.push("capture:" + e.animationName)}
      onTransitionEnd={e => log.push("bubble:" + e.propertyName)} onClickCapture={() => log.push("R-o-cap")} onClick={() => log.push("R-o")}
      onMouseEnter={(e) => { log.push("R-o:in"); if (globalThis.__stopAt === "outer") e.stopPropagation(); }}
      onMouseLeave={() => log.push("R-o:out")}
      onPointerEnter={(e) => log.push("R-o:enter:" + e.type)} onPointerLeave={() => log.push("R-o:leave")}>
      <button ref={inner} onMouseEnter={() => log.push("R-i:in")}
        onMouseLeave={(e) => { log.push("R-i:out:" + (e.relatedTarget === outer.current)); if (globalThis.__stopAt === "inner") e.stopPropagation(); }}
        onClick={() => { log.push("R-i"); setN((x) => x + 1); }}>tap {n}</button>
      <form onCancel={e => log.push("react:" + e.bubbles + ":" + e.cancelable)}><input type="file" /></form>
      <dialog />
    </section>
  );
}
`;
const MEMBERS = `"use client";
import { useEffect, useRef, useState } from "react";
export default function Members() {
  const box = useRef(null);
  const [out, setOut] = useState("");
  const [cls, setCls] = useState("start");
  globalThis.__setCls = setCls;
  useEffect(() => {
    const el = box.current, r = [];
    el.classList.add("added", "two"); el.classList.toggle("two"); el.classList.toggle("three", true); el.classList.remove("three");
    r.push("class=" + el.getAttribute("class") + "|" + el.className + "|" + el.classList.contains("added") + "|" + el.classList.length);
    el.dataset.fooBar = "baz"; r.push("data=" + el.getAttribute("data-foo-bar") + "|" + el.dataset.initial + "|" + ("fooBar" in el.dataset));
    r.push("toggle=" + el.toggleAttribute("data-on") + "|" + el.hasAttribute("data-on") + "|" + el.toggleAttribute("data-on") + "|" + el.hasAttribute("data-on"));
    el.style.setProperty("--x", "4px"); el.style.color = "red"; el.style.setProperty("padding-left", "20px");
    r.push("style=" + el.style.color + "|" + el.style.getPropertyValue("--x") + "|" + el.style.paddingLeft + "|" + el.style.marginTop);
    el.style.removeProperty("padding-left");
    r.push("nodes=" + el.nodeType + "|" + el.nodeName + "|" + el.childNodes.length + "|" + el.children.length + "|" + el.firstChild.nodeName
      + "|" + el.firstElementChild.nextElementSibling.tagName + "|" + el.lastElementChild.previousElementSibling.tagName + "|" + el.textContent
      + "|" + el.firstChild.nextSibling.nodeName + "|" + el.firstChild.nextSibling.nodeValue);
    r.push("pos=" + el.compareDocumentPosition(el.lastElementChild) + "|" + el.firstElementChild.compareDocumentPosition(el.lastElementChild)
      + "|" + el.lastElementChild.compareDocumentPosition(el) + "|" + el.lastElementChild.compareDocumentPosition(el.firstElementChild));
    const w = __nnDocumentTreeWalker(el);
    const seen = []; while (w.nextNode()) seen.push(w.currentNode.tagName); r.push("walker=" + seen.join(","));
    let n = 0; const f = (e) => { n++; r.push("ev=" + e.eventPhase + ":" + (e.target === el.firstElementChild)); };
    el.addEventListener("ping", f); el.firstElementChild.dispatchEvent(new Event("ping", { bubbles: true })); el.firstElementChild.dispatchEvent(new Event("ping"));
    r.push("dispatched=" + n);
    setOut(r.join("\\n"));
  }, []);
  return (
    <div>
      <div ref={box} className={cls} data-initial="yes" style={{ marginTop: 3 }}><span>first</span>{"mid"}<i>middle</i><b>last <em>t</em></b></div>
      <pre>{out}</pre>
      <p dangerouslySetInnerHTML={{ __html: "<b>bold " + cls + "</b>" }} />
    </div>
  );
}
`;

test('DOM listeners and React handlers in DOM order; members of host instances; innerHTML', async () => {
  const dir = tempProject({
    'app/listeners.tsx': LISTENERS,
    'app/members.tsx': MEMBERS.replace('__nnDocumentTreeWalker(el)', 'document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT, { acceptNode: (n) => (n.tagName === "EM" ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_ACCEPT) })'),
    'scenario.js': `
function path(rootId, id) { // the native ancestors of id (its fake tree), target first
  var out = [];
  (function walk(n, up) { if (n.id === id) { out = [n].concat(up); return true; } return (n.children || []).some(function (c) { return walk(c, [n].concat(up)); }); })(nn.tree(rootId), []);
  return out;
}
var serial = 100;
function fire(rootId, id, name, payload) { // what NNDocument.dispatch does: bubbling to elements whose $events name it
  var shared = Object.assign({ $nnTarget: id, $nnEvent: ++serial }, payload || {}), result = 0;
  path(rootId, id).forEach(function (n) {
    if (result & 2 || (n.props && (n.props.$events || []).indexOf(name) < 0)) return;
    var r = __nnDispatch(n.id, name, JSON.stringify(shared)); result |= r; if (r & 4) shared.$nnPrevented = true;
  });
  return result;
}
function enterLeave(rootId, id, name) { // NNDocument.pointer: every element of the path, each its own target, no serial
  var chain = path(rootId, id), r = 0;
  if (/Enter$/.test(name)) chain.reverse();
  chain.forEach(function (n) { if (n.props && (n.props.$events || []).indexOf(name) >= 0) r |= __nnDispatch(n.id, name, JSON.stringify({ $nnTarget: n.id })); });
  return r;
}
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/listeners.tsx", "default", "{}", 1); __nnMountIsland(-2, "[project]/app/members.tsx", "default", "{}", 1); } },
  { name: "listeners put their events in $events", run: function () {
    var b = nn.find(-1, function (n) { return n.tag === "button"; }), s = nn.find(-1, function (n) { return n.tag === "section"; });
    nn.check(b.props.$events.indexOf("onPointerEnter") >= 0 && b.props.$events.indexOf("onClick") >= 0, JSON.stringify(b.props.$events));
    nn.check(s.props.$events.indexOf("onPointerDown") >= 0 && s.props.$events.indexOf("onClick") >= 0, JSON.stringify(s.props.$events));
  } },
  { name: "file cancel bubbles and cannot be prevented; dialog cancel stays local and preventable", run: function () {
    var file = nn.find(-1, n => n.tag === "input"), dialog = nn.find(-1, n => n.tag === "dialog");
    __log.length = 0;
    var result = fire(-1, file.id, "onCancel");
    __nnDispatch(0, "onCancel", JSON.stringify({ $nnTarget: file.id, $nnEvent: serial }));
    nn.check(!(result & 4) && __log.join(" ") === "input:true:false:false form:true:false:false react:true:false doc:true", "file cancel: " + __log.join(" "));
    __log.length = 0;
    result = __nnDispatch(dialog.id, "onCancel", JSON.stringify({ $nnTarget: dialog.id }));
    nn.check((result & 4) && __log.join(" ") === "dialog:false:true:true", "dialog cancel: " + __log.join(" "));
  } },
  { name: "CSS end events bubble once and retire the last ref subscription", run: function () {
    var button = function () { return nn.find(-1, function (n) { return n.tag === "button"; }); };
    var b = button();
    nn.check(b.props.$events.includes("onAnimationEnd") && b.props.$events.includes("onTransitionEnd"), JSON.stringify(b.props.$events));
    __log.length = 0;
    fire(-1, b.id, "onAnimationEnd", {animationName:"exit", elapsedTime:0, pseudoElement:"::before"});
    fire(-1, b.id, "onTransitionEnd", {propertyName:"background-color", elapsedTime:0.2, pseudoElement:""});
    nn.check(__log.join(" ") === "capture:exit true:true:exit:0:::before:false true:background-color:0.2:true bubble:background-color", __log.join(" "));
    __abortEnd();
  } },
  { name: "once and abort removed the native names too", run: function () {
    var events = nn.find(-1, function (n) { return n.tag === "button"; }).props.$events;
    nn.check(!events.includes("onAnimationEnd") && !events.includes("onTransitionEnd"), JSON.stringify(events));
  } },
  { name: "a click in DOM order", run: function () {
    var b = nn.find(-1, function (n) { return n.tag === "button"; });
    __log.length = 0; fire(-1, b.id, "onClick", { clientX: 12 });
    nn.check(__log.join(" ") === "R-o-cap o-cap:1 i:2:12 i-once o:3:true R-i R-o", __log.join(" "));
    nn.check(nn.text(-1).indexOf("tap 1") >= 0, nn.text(-1));
    __log.length = 0; fire(-1, b.id, "onClick", {});
    nn.check(__log.join(" ") === "R-o-cap o-cap:1 i:2:0 o:3:true R-i R-o", "once: " + __log.join(" "));
  } },
  { name: "stopPropagation at the target: no bubble listener, no React handler", run: function () {
    var b = nn.find(-1, function (n) { return n.tag === "button"; });
    globalThis.__stopAt = "inner"; __log.length = 0; var r = fire(-1, b.id, "onClick", {}); globalThis.__stopAt = null;
    nn.check(__log.join(" ") === "R-o-cap o-cap:1 i:2:0" && (r & 2), __log.join(" ") + " " + r);
  } },
  { name: "pointer events: down bubbles to the outer listener", run: function () {
    var b = nn.find(-1, function (n) { return n.tag === "button"; });
    __log.length = 0; fire(-1, b.id, "onPointerDown", { buttons: 1 });
    nn.check(__log.join(" ") === "o:down:touch:0", __log.join(" "));
  } },
  { name: "a touch on the inner element enters and leaves the outer one too; React's handlers come from over/out", run: function () {
    var b = nn.find(-1, function (n) { return n.tag === "button"; }), s = nn.find(-1, function (n) { return n.tag === "section"; });
    nn.check(s.props.$events.indexOf("onPointerOver") >= 0 && s.props.$events.indexOf("onPointerOut") >= 0, JSON.stringify(s.props.$events));
    __log.length = 0; fire(-1, b.id, "onPointerOver", {}); enterLeave(-1, b.id, "onPointerEnter");
    fire(-1, b.id, "onPointerOut", {}); enterLeave(-1, b.id, "onPointerLeave");
    nn.check(__log.join(" ") === "R-o:enter:pointerenter o:enter i:enter R-o:leave i:leave o:leave", __log.join(" "));
  } },
  { name: "a tap moves the compatibility mouse inside a section, then outside it", run: function () {
    var b = nn.find(-1, function (n) { return n.tag === "button"; }), s = nn.find(-1, function (n) { return n.tag === "section"; });
    nn.check(s.props.$events.includes("onMouseOut") && s.props.$events.includes("onMouseOver"), JSON.stringify(s.props.$events));
    __log.length = 0;
    fire(-1, b.id, "onMouseOver", {});
    fire(-1, b.id, "onMouseOut", { $nnRelatedPath: [s.id, -1] });
    __nnDispatch(b.id, "onMouseLeave", JSON.stringify({ $nnTarget: b.id, $nnRelatedPath: [s.id, -1] }));
    fire(-1, s.id, "onMouseOver", { $nnRelatedPath: [b.id, s.id, -1] });
    nn.check(__log.join(" ") === "R-o:in R-i:in out:true R-i:out:true leave:true", __log.join(" "));
    fire(-1, s.id, "onMouseOut", { $nnRelatedPath: [-1] });
    nn.check(__log.join(" ") === "R-o:in R-i:in out:true R-i:out:true leave:true R-o:out", __log.join(" "));
  } },
  { name: "stopping a React mouse leave skips the parent only for that transition", run: function () {
    var b = nn.find(-1, function (n) { return n.tag === "button"; });
    __log.length = 0; globalThis.__stopAt = "inner";
    fire(-1, b.id, "onMouseOut", { $nnRelatedPath: [-1] });
    globalThis.__stopAt = null;
    fire(-1, b.id, "onMouseOut", { $nnRelatedPath: [-1] });
    nn.check(__log.join(" ") === "out:false R-i:out:false out:false R-i:out:false R-o:out", __log.join(" "));
  } },
  { name: "stopping a React mouse enter at the parent skips the child", run: function () {
    var b = nn.find(-1, function (n) { return n.tag === "button"; });
    __log.length = 0; globalThis.__stopAt = "outer";
    fire(-1, b.id, "onMouseOver", {});
    globalThis.__stopAt = null;
    nn.check(__log.join(" ") === "R-o:in", __log.join(" "));
  } },
  { name: "a mouse's and a stylus's hover (native setHovered: enter alone, with its pointerType) reach React's enter handler", run: function () {
    var s = nn.find(-1, function (n) { return n.tag === "section"; });
    __log.length = 0;
    __nnDispatch(s.id, "onPointerEnter", JSON.stringify({ $nnTarget: s.id, pointerType: "mouse" }));
    __nnDispatch(s.id, "onPointerEnter", JSON.stringify({ $nnTarget: s.id, pointerType: "pen" }));
    nn.check(__log.filter(function (l) { return l === "R-o:enter:pointerenter"; }).length === 2, __log.join(" "));
  } },
  { name: "members", run: function () {
    var t = nn.text(-2);
    var want = ["class=start added|start added|true|2", "data=baz|yes|true", "toggle=true|true|false|false", "style=red|4px|20px|3px",
      "nodes=1|DIV|4|3|SPAN|I|I|firstmidmiddlelast t|#text|mid", "pos=20|4|10|2", "walker=SPAN,I,B", "ev=3:true", "dispatched=1"];
    want.forEach(function (w) { nn.check(t.indexOf(w) >= 0, w + " in " + t); });
    var box = nn.find(-2, function (n) { return n.props && n.props["data-initial"] === "yes"; });
    nn.check(box.props.className === "start added" && box.props["data-foo-bar"] === "baz" && box.props.style.color === "red" && box.props.style["--x"] === "4px" && !("paddingLeft" in box.props.style) && box.props.style.marginTop === 3, JSON.stringify(box.props));
  } },
  { name: "React re-renders the class", run: function () { __setCls("next"); } },
  { name: "React's className wins after it changes; JS style stays", run: function () {
    var box = nn.find(-2, function (n) { return n.props && n.props["data-initial"] === "yes"; });
    nn.check(box.props.className === "next" && box.props.style.color === "red", JSON.stringify(box.props));
  } },
  { name: "dangerouslySetInnerHTML crosses as {__html}", run: function () {
    var p = nn.find(-2, function (n) { return n.tag === "p"; });
    nn.check(p.props.dangerouslySetInnerHTML && p.props.dangerouslySetInnerHTML.__html === "<b>bold next</b>", JSON.stringify(p.props));
  } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// shadcn's message scroller: `Array.from(content.children).filter((r) => r instanceof HTMLElement)` lists its items; with
// none it never scrolls to the newest one (shadcn-leftovers item 3)
test('instanceof HTMLElement & co. is true for the elements an island renders (forms.js __nnDomClass)', async () => {
  const dir = tempProject({
    'app/kinds.tsx': `"use client";
import { useLayoutEffect, useRef, useState } from "react";
export default function Kinds() {
  const box = useRef(null), svg = useRef(null), input = useRef(null);
  const [out, setOut] = useState("");
  useLayoutEffect(() => {
    const el = box.current, p = svg.current.firstElementChild;
    setOut([
      "items=" + Array.from(el.children).filter((r) => r instanceof HTMLElement).length,
      "el=" + (el instanceof Element) + (el instanceof Node) + (el instanceof HTMLDivElement) + (el instanceof HTMLSpanElement) + (el instanceof window.HTMLElement),
      "svg=" + (p instanceof SVGElement) + (p instanceof HTMLElement) + (svg.current instanceof SVGSVGElement) + (svg.current instanceof SVGElement),
      "input=" + (input.current instanceof HTMLInputElement) + (input.current instanceof HTMLTextAreaElement),
      "other=" + ({} instanceof HTMLElement) + (null instanceof Element) + (el instanceof Text) + (el instanceof HTMLMarqueeElement),
    ].join(" "));
  }, []);
  return <div><div ref={box}><p>a</p><p>b</p><span>c</span></div><svg ref={svg}><path d="M0 0" /></svg><input ref={input} /><pre>{out}</pre></div>;
}
`,
    'scenario.js': `globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/kinds.tsx", "default", "{}", 1); } },
  { name: "kinds", run: function () {
    var t = nn.text(-1);
    ["items=3", "el=truetruetruefalsetrue", "svg=truefalsetruetrue", "input=truefalse", "other=falsefalsefalsefalse"].forEach(function (w) { nn.check(t.indexOf(w) >= 0, w + " in " + t); });
  } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'no web island');
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// ui-sdk-real-core: what @ui-sdk/core's popups read natively once its `isBrowser` holds. The scan keeps such a module
// native (MAIN: a web island for `document` in an array and in an identity test, `document.fonts`, and
// `HTMLElement.prototype`), and document-lite answers as Chrome does while nothing loads or is selected: the top-layer
// feature test finds the Popover API on the island's elements' prototype, the listener table's document and fonts take
// listeners, `(el.ownerDocument ?? document) === document` holds, `document.fonts` is loaded and ready, and the
// selection is empty (sel.tsx: forced native, as REAL_CORE_USES reviews UI SDK's own reads).
test('UI SDK core popup reads: element prototypes, document.fonts, getSelection, document as a value (ui-sdk-real-core)', async () => {
  const dir = tempProject({
    'next-native.config.json': JSON.stringify({ dom: { native: ['app/sel.tsx'] } }),
    'app/core.tsx': `"use client";
import { useLayoutEffect, useRef, useState } from "react";
const targets = () => [[document, ["scroll", "pointermove"]], [window, ["resize"]], [document.fonts, ["loadingdone"]]];
export default function Core() {
  const box = useRef(null);
  const [out, setOut] = useState("");
  useLayoutEffect(() => {
    const el = box.current;
    let added = 0;
    for (const [target, types] of targets()) for (const type of types) { target?.addEventListener(type, () => {}); added++; }
    const words = ["top=" + (typeof HTMLElement.prototype.showPopover === "function"), "focus=" + ("focus" in HTMLElement.prototype),
      "own=" + ((el.ownerDocument ?? document) === document), "added=" + added,
      "fonts=" + document.fonts.status + "," + document.fonts.check("12px x") + "," + document.fonts.size];
    document.fonts.ready.then((f) => setOut(words.concat("ready=" + (f === document.fonts)).join(" ")));
  }, []);
  return <div ref={box}><pre>{out}</pre></div>;
}
`,
    'app/sel.tsx': `"use client";
import { useLayoutEffect, useRef, useState } from "react";
export default function Sel() {
  const box = useRef(null);
  const [out, setOut] = useState("");
  useLayoutEffect(() => {
    const s = box.current.ownerDocument.getSelection();
    s.removeAllRanges();
    let threw = "no";
    try { s.getRangeAt(0); } catch (e) { threw = e.name; }
    setOut("sel=" + s.rangeCount + "," + s.type + "," + s.isCollapsed + "," + (s.anchorNode === null) + "," + JSON.stringify(String(s)) + "," + threw);
  }, []);
  return <div ref={box}><pre>{out}</pre></div>;
}
`,
    'scenario.js': `globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/core.tsx", "default", "{}", 1); __nnMountIsland(-2, "[project]/app/sel.tsx", "default", "{}", 1); } },
  { name: "core", run: function () {
    var t = nn.text(-1);
    ["top=true", "focus=true", "own=true", "added=4", "fonts=loaded,true,0", "ready=true"].forEach(function (w) { nn.check(t.indexOf(w) >= 0, w + " in " + t); });
    var u = nn.text(-2);
    nn.check(u.indexOf('sel=0,None,true,true,"",IndexSizeError') >= 0, "selection in " + u);
  } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((w: { key: string }) => w.key), [], 'no web island');
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// ui-sdk-real-core-fix: the prototype feature test passes only on the element classes islands define (DOM_INTERFACES);
// `HTMLDialogElement.prototype` & co. stay a DOM use (a web island), as before ui-sdk-real-core: natively the class is
// an unknown global and the island threw ("Can't find variable: HTMLDialogElement") and rendered nothing
test('a prototype feature test on an element class islands lack stays a web island (ui-sdk-real-core-fix)', async () => {
  const comp = (fn: string, body: string) => `"use client";
import { useEffect, useState } from "react";
export default function ${fn}() {
  const [out, setOut] = useState("-");
  useEffect(() => { setOut(String(${body})); }, []);
  return <p>{out}</p>;
}
`;
  const dir = tempProject({
    'app/dialog.tsx': comp('DialogTest', 'typeof HTMLDialogElement.prototype.showModal === "function"'),
    'app/form.tsx': comp('FormTest', '"requestSubmit" in HTMLFormElement.prototype'),
    'app/video.tsx': comp('VideoTest', '"requestVideoFrameCallback" in HTMLVideoElement.prototype'),
    'app/label.tsx': comp('LabelTest', '"htmlFor" in HTMLLabelElement.prototype'),
    'app/ok.tsx': comp('Ok', 'typeof HTMLInputElement.prototype.showPicker + "," + ("popover" in HTMLElement.prototype) + "," + typeof Element.prototype.animate'),
    'scenario.js': `globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/ok.tsx", "default", "{}", 1); } },
  { name: "ok", run: function () { var t = nn.text(-1); nn.check(t !== "-" && t.length > 0, "ok renders: " + t); } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((w: { key: string }) => w.key).sort(),
    ['dialog', 'form', 'label', 'video'].map((f) => `[project]/app/${f}.tsx`), 'the four lacking classes are web islands, ok.tsx native');
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// base-ui-docs G7: Dialog.createHandle() + <Dialog.Trigger handle> before (outside) its <Dialog.Root handle>
test('Base UI detached triggers open their Root through the handle', async () => {
  const dir = tempProject({
    'app/detached.tsx': `"use client";
import { useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
export default function Detached() {
  const [handle] = useState(() => Dialog.createHandle());
  return (
    <div>
      <Dialog.Trigger handle={handle} payload={{ from: "header" }}>Navigation</Dialog.Trigger>
      <Dialog.Root handle={handle}>
        {({ payload }) => (
          <Dialog.Portal>
            <Dialog.Popup><Dialog.Title>Docs navigation {payload ? payload.from : "-"}</Dialog.Title></Dialog.Popup>
          </Dialog.Portal>
        )}
      </Dialog.Root>
    </div>
  );
}
`,
    'scenario.js': `globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/detached.tsx", "default", "{}", 1); } },
  { name: "the trigger renders, anchored to the Root", run: function () {
    var t = nn.byText(-1, "Navigation"); nn.check(t && t.tag === "button" && t.props.$nnTrigger, JSON.stringify(t && t.props));
    nn.check(!nn.find(-1, function (n) { return n.tag === "nn-overlay"; }), "closed: no overlay");
  } },
  { name: "tap", run: function () { nn.tap(nn.byText(-1, "Navigation")); } },
  { name: "the Root opened with the trigger's payload", run: function () {
    var o = nn.find(-1, function (n) { return n.tag === "nn-overlay"; }), t = nn.byText(-1, "Navigation");
    nn.check(o && o.props.open === true && o.props.for === t.props.$nnTrigger, JSON.stringify(o && o.props));
    nn.check(nn.text(-1).indexOf("Docs navigation header") >= 0, nn.text(-1));
  } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// html-elements-2: <output> (value = its text, defaultValue's override, reset, htmlFor, form, labels; HTML §4.10.12),
// `labels` of labelable elements, and an <img>'s currentSrc (native's pick, resolved against the page's URL). Chrome 156
// on the same markup: "out=5|5|8|5|a b|2|true|form|1|L|reset=5|5".
test('<output> value/defaultValue/htmlFor/form/labels and img.currentSrc', async () => {
  const dir = tempProject({
    'app/out.tsx': `"use client";
import { useEffect, useRef, useState } from "react";
export default function Out() {
  const o = useRef(null), f = useRef(null), img = useRef(null);
  const [log, setLog] = useState("");
  useEffect(() => {
    const el = o.current, r = [];
    r.push(el.value, el.defaultValue);
    el.value = "8";
    r.push(el.value, el.defaultValue, el.htmlFor.value, el.htmlFor.length, el.htmlFor.contains("b"), el.form === f.current ? "form" : "no form",
      el.labels.length, el.labels[0] && el.labels[0].textContent, el.type === "output" && el instanceof __nnDomClass("HTMLOutputElement"));
    f.current.reset();
    r.push("reset=" + el.value, el.defaultValue);
    globalThis.__img = img.current;
    setLog("out=" + r.join("|"));
  }, []);
  return (
    <form ref={f} id="f">
      <label htmlFor="o">L</label>
      <input id="a" name="a" defaultValue="2" /><input id="b" name="b" defaultValue="3" />
      <output ref={o} id="o" name="sum" htmlFor="a b">5</output>
      <picture><source srcSet="/dark.png" media="(prefers-color-scheme: dark)" /><img ref={img} src="/light.png" alt="pic" /></picture>
      <p>{log}</p>
    </form>
  );
}
`,
    'scenario.js': `globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/out.tsx", "default", "{}", 1); } },
  { name: "output members", run: function () {
    var t = nn.text(-1);
    nn.check(t.indexOf("out=5|5|8|5|a b|2|true|form|1|L|true|reset=5|5") >= 0, t);
    var o = nn.find(-1, function (n) { return n.tag === "output"; });
    nn.check(nn.text(-1).indexOf("L5") >= 0 || JSON.stringify(o).indexOf('"5"') >= 0, "native text back to 5: " + JSON.stringify(o));
  } },
  { name: "currentSrc", run: function () {
    var u = __img.currentSrc;
    nn.check(u.slice(-10) === "/light.png" && u.indexOf("://") > 0, u);
  } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// html-elements-2: <select multiple> / <option> members over native's selection (the `state` op's `selected`
// indices, `set {selected}`): selectedOptions, selectedIndex, option.selected (set adds to a multiple select, replaces
// in a single one), value, text, label, index, defaultSelected, form, type, as HTML defines them (the probe's /select
// compares the same members with Chrome 156 on a device:).
test('<select multiple> and <option> members', async () => {
  const dir = tempProject({
    'app/sel.tsx': `"use client";
import { useEffect, useRef, useState } from "react";
export default function Sel() {
  const m = useRef(null), one = useRef(null), f = useRef(null);
  const [log, setLog] = useState("");
  useEffect(() => {
    const s = m.current, o = s.options;
    o[1].selected = true; o[3].selected = true;
    const r = [s.type, s.selectedOptions.length, [...s.selectedOptions].map((x) => x.value).join(","), s.selectedIndex, s.value,
      [...o].map((x) => (x.selected ? 1 : 0)).join(""), o[1].text, o[4].label, o[2].index, o[4].defaultSelected, o[0].form === f.current ? "form" : "-"];
    const t = one.current; t.options[1].selected = true;
    setLog("m=" + r.join("|") + " single=" + [t.type, t.selectedIndex, t.value].join("|"));
  }, []);
  return (
    <form ref={f}>
      <select ref={m} name="m" multiple><option value="a">Alpha</option><option value="b">  Bravo
      </option><option value="c">Charlie</option><optgroup label="g"><option value="d">Delta</option><option value="e" label="L">Echo</option></optgroup></select>
      <select ref={one} name="one"><option value="x">X</option><option value="y">Y</option></select>
      <p>{log}</p>
    </form>
  );
}
`,
    'scenario.js': `globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/sel.tsx", "default", "{}", 1); } },
  { name: "select members", run: function () {
    var t = nn.text(-1);
    nn.check(t.indexOf("m=select-multiple|2|b,d|1|b|01010|Bravo|L|2|false|form single=select-one|1|y") >= 0, t);
  } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// npm-dom-lite-members: what @tanstack/react-virtual, react-window, react-virtuoso, floating-ui and zag-js read on a node
// (its ownerDocument, the document's defaultView and the DOM classes there, getRootNode, offsetParent), a bare `document`
// value, document.hasFocus() and pointer capture with touch input, in the order Chrome 157 fires it on a touch
//
test('ownerDocument / defaultView / getRootNode / offsetParent, bare document values, hasFocus and pointer capture', async () => {
  const dir = tempProject({
    'app/owner.tsx': `"use client";
import { useRef, useState } from "react";
const pick = (el) => el?.ownerDocument ?? document;
const env = { getRootNode: () => document, getDocument() { return document; } };
function fallback(doc = document) { return doc; }
export const log = [];
globalThis.__capLog = log;
export default function Owner() {
  const box = useRef(null), inner = useRef(null), btn = useRef(null), other = useRef(null);
  const [out, setOut] = useState("");
  globalThis.__ownerCheck = () => {
    const el = inner.current, doc = el.ownerDocument, win = doc.defaultView, r = [];
    r.push("same=" + (doc === box.current.ownerDocument) + (pick(el) === doc) + (pick(null) === doc) + (env.getRootNode() === doc) + (env.getDocument() === doc)
      + (fallback() === doc) + (win === doc.defaultView) + (el.getRootNode() === doc) + (doc.getRootNode() === doc) + (el.firstChild.ownerDocument === doc));
    r.push("node=" + doc.nodeType + doc.nodeName + (doc.ownerDocument === null) + (doc.documentElement.ownerDocument === doc) + (doc.body.ownerDocument === doc)
      + (doc.documentElement.parentNode === doc) + doc.body.parentNode.nodeName);
    r.push("classes=" + (el instanceof win.HTMLElement) + (el instanceof win.Element) + (el instanceof win.Node) + (el instanceof win.SVGElement)
      + (doc instanceof win.Document) + (doc.body instanceof win.HTMLElement) + (doc.documentElement instanceof win.HTMLHtmlElement) + ("HTMLElement" in win) + (typeof HTMLElement));
    let pinged = 0; const ping = () => { pinged++; };
    win.addEventListener("nn-ping", ping); window.dispatchEvent(new Event("nn-ping")); win.removeEventListener("nn-ping", ping); window.dispatchEvent(new Event("nn-ping"));
    r.push("win=" + (win.window === win) + typeof win.requestAnimationFrame + typeof win.getComputedStyle + typeof win.ResizeObserver + (win.innerWidth === innerWidth)
      + (win.document === doc) + Object.prototype.toString.call(win) + pinged);
    r.push("top=" + (win.top === win) + (win.parent === win) + (win.self === win) + (win.frameElement === null));
    r.push("contains=" + doc.contains(el) + doc.body.contains(el) + doc.contains(doc.body) + doc.body.contains({}) + doc.documentElement.contains(el));
    r.push("offset=" + (el.offsetParent === box.current) + (box.current.offsetParent === doc.body) + (other.current.offsetParent === null));
    r.push("focus=" + doc.hasFocus());
    // ndlm-fix: the usual offsetParent walk ends at <body> (offsetParent null, offsets 0), the document dispatches to its listeners
    let y = 0, walked = 0; for (let e = el; e; e = e.offsetParent) { y += e.offsetTop + e.clientTop; walked++; }
    let heard = 0; const hear = () => { heard++; };
    doc.addEventListener("nn-doc", hear); el.ownerDocument.dispatchEvent(new Event("nn-doc")); doc.removeEventListener("nn-doc", hear);
    r.push("walk=" + walked + (doc.body.offsetParent === null) + doc.body.offsetTop + doc.body.offsetLeft + doc.body.clientTop + doc.body.clientLeft + typeof y + ":" + heard);
    setOut(r.join(" "));
  };
  globalThis.__mode = "implicit";
  globalThis.__btnRef = btn;
  const listen = (el, name) => { el.addEventListener(name, (e) => { if (e.currentTarget === e.target) log.push(name.replace(/^pointer/, "").replace("pointercapture", "") + "@" + e.target.id + (e.type.startsWith("pointer") ? ":" + e.target.hasPointerCapture(e.pointerId) : "")); }); };
  const mount = (el) => { if (el && !el.$listened) { el.$listened = true; for (const t of ["pointermove", "pointerup", "pointercancel", "gotpointercapture", "lostpointercapture"]) listen(el, t); } };
  return (
    <div ref={box} style={{ position: "relative" }}>
      <span ref={inner}>x</span><pre>{out}</pre>
      <button id="a" ref={(el) => { btn.current = el; mount(el); }} onGotPointerCapture={() => log.push("R-got")} onPointerDown={(e) => {
        const a = btn.current, b = other.current;
        log.push("down@a:" + a.hasPointerCapture(e.pointerId) + ":" + b.hasPointerCapture(e.pointerId));
        if (globalThis.__mode === "release") a.releasePointerCapture(e.pointerId);
        if (globalThis.__mode === "to-b") b.setPointerCapture(e.pointerId);
        try { a.setPointerCapture(99); } catch (err) { log.push("bad-id:" + err.name); }
      }}>A</button>
      <i id="b" ref={(el) => { other.current = el; mount(el); }} style={{ display: "none" }}>B</i>
    </div>
  );
}
`,
    'scenario.js': `
function path(rootId, id) {
  var out = [];
  (function walk(n, up) { if (n.id === id) { out = [n].concat(up); return true; } return (n.children || []).some(function (c) { return walk(c, [n].concat(up)); }); })(nn.tree(rootId), []);
  return out;
}
var serial = 500;
function fire(rootId, id, name, payload) {
  var shared = Object.assign({ $nnTarget: id, $nnEvent: ++serial }, payload || {}), result = 0;
  path(rootId, id).forEach(function (n) {
    if (result & 2 || (n.props && (n.props.$events || []).indexOf(name) < 0)) return;
    var r = __nnDispatch(n.id, name, JSON.stringify(shared)); result |= r; if (r & 4) shared.$nnPrevented = true;
  });
  return result;
}
function touch(end) {
  var a = nn.find(-1, function (n) { return n.tag === "button"; });
  __capLog.length = 0;
  fire(-1, a.id, "onPointerDown", { buttons: 1 }); fire(-1, a.id, "onPointerMove", { buttons: 1 }); fire(-1, a.id, "onPointerMove", { buttons: 1 }); fire(-1, a.id, end, {});
  return __capLog.join(" ");
}
globalThis.__scenario = [
  { name: "mount", run: function () { __test.setRect(0, JSON.stringify({ connected: true, x: 0, y: 0, width: 10, height: 10 })); __nnMountIsland(-1, "[project]/app/owner.tsx", "default", "{}", 1); } },
  { name: "check", run: function () { __ownerCheck(); } },
  { name: "the document, its window and the node members", run: function () {
    var t = nn.text(-1);
    ["same=truetruetruetruetruetruetruetruetruetrue", "node=9#documenttruetruetruetrueHTML", "classes=truetruetruefalsetruetruetruetrueundefined",
      "win=truefunctionfunctionfunctiontruetrue[object Window]1", "top=truetruetruetrue", "contains=truetruetruefalsetrue", "offset=truetruetrue", "focus=true", "walk=3true0000number:1"]
      .forEach(function (w) { nn.check(t.indexOf(w) >= 0, w + " in " + t); });
  } },
  { name: "a capture listener has native send a touch's start and end", run: function () {
    var a = nn.find(-1, function (n) { return n.tag === "button"; }), b = nn.find(-1, function (n) { return n.tag === "i"; });
    ["onPointerDown", "onPointerUp", "onPointerCancel", "onGotPointerCapture"].forEach(function (k) { nn.check(a.props.$events.indexOf(k) >= 0, k + " " + JSON.stringify(a.props.$events)); });
    nn.check(b.props.$events.indexOf("onPointerUp") >= 0, JSON.stringify(b.props.$events));
  } },
  { name: "implicit capture (Chrome: pointerdown has it, got before the first move, lost after the end)", run: function () {
    var got = touch("onPointerCancel");
    nn.check(got === "down@a:true:false bad-id:NotFoundError got@a R-got move@a:true move@a:true cancel@a:true lost@a", got);
    got = touch("onPointerUp");
    nn.check(got === "down@a:true:false bad-id:NotFoundError got@a R-got move@a:true move@a:true up@a:true lost@a", got);
  } },
  { name: "released in pointerdown: no got / lost", run: function () {
    globalThis.__mode = "release"; var got = touch("onPointerCancel");
    nn.check(got === "down@a:true:false bad-id:NotFoundError move@a:false move@a:false cancel@a:false", got);
  } },
  { name: "captured by another element: got / lost there (native keeps the touch's events on its target)", run: function () {
    globalThis.__mode = "to-b"; var got = touch("onPointerCancel");
    nn.check(got === "down@a:true:false bad-id:NotFoundError got@b move@a:false move@a:false cancel@a:false lost@b", got);
  } },
  { name: "no active pointer: NotFoundError", run: function () {
    var a = nn.find(-1, function (n) { return n.tag === "button"; });
    globalThis.__mode = "implicit"; touch("onPointerUp");
    var name = ""; try { __btnRef.current.setPointerCapture(1); } catch (e) { name = e.name; }
    nn.check(name === "NotFoundError", name);
  } },
  { name: ":active from a touch's pointerdown to its end, on its element and the ancestors; :focus / :focus-within", run: function () {
    var a = nn.find(-1, function (n) { return n.tag === "button"; }), el = __btnRef.current, up = el.parentElement, r = [el.matches(":active")];
    globalThis.__mode = "implicit";
    fire(-1, a.id, "onPointerDown", { buttons: 1 });
    r.push(el.matches(":active"), up.matches("div:active"), up.querySelector(":active") === el, el.matches("button:not(:active)"), up.firstChild.matches(":active"));
    fire(-1, a.id, "onPointerUp", {});
    r.push(el.matches(":active"));
    __nnDispatch(a.id, "onFocus", JSON.stringify({ $nnTarget: a.id }));
    r.push(el.matches(":focus"), up.matches(":focus-within"), up.matches(":focus"), el.matches(":enabled"), el.matches(":disabled"), up.matches(":enabled"));
    __nnDispatch(a.id, "onBlur", JSON.stringify({ $nnTarget: a.id }));
    r.push(el.matches(":focus"), up.matches(":focus-within"));
    nn.check(r.join() === "false,true,true,true,false,false,false,true,true,false,true,false,false,false,false", r.join());
  } },
  { name: "the app loses the focus", run: function () { __webTest.emit("lifecycle", JSON.stringify({ event: "blur" })); __ownerCheck(); } },
  { name: "hasFocus false after blur", run: function () { nn.check(nn.text(-1).indexOf("focus=false") >= 0, nn.text(-1)); __webTest.emit("lifecycle", JSON.stringify({ event: "focus" })); __ownerCheck(); } },
  { name: "and true after focus", run: function () { nn.check(nn.text(-1).indexOf("focus=true") >= 0, nn.text(-1)); } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'no web island: every member used is an island member');
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

test('getComputedStyle(<html> / <body> / an element) custom properties; getElementById prefers the shown page (island-document-leftovers)', async () => {
  const dir = tempProject({
    'app/ids.tsx': `"use client";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
export default function Ids({ name }) {
  const [out, setOut] = useState("");
  const counter = useRef(null);
  const typed = useRef(null);
  globalThis["__check_" + name] = () => {
    const el = document.getElementById("act");
    counter.current.textContent = "count " + 42; // react-spring's animated text child
    // react-type-animation types into an empty span: the first write adds a text node, the next ones change it
    typed.current.textContent = "We p"; const first = typed.current.textContent;
    typed.current.textContent = "We produce food"; const typedOut = first + "/" + typed.current.textContent + "/" + typed.current.childNodes.length;
    // @react-spring/web's variableToRgba, a chart reading its theme colours
    const cs = window.getComputedStyle(document.documentElement);
    const held = getComputedStyle(counter.current);
    const before = held.marginLeft;
    const many = getComputedStyle(typed.current);
    const props = ["paddingTop", "paddingBottom", "borderTopWidth", "borderBottomWidth", "boxSizing",
      "lineHeight", "fontSize", "display", "position", "overflowY"];
    globalThis.__multi = props.map(p => many[p]).join(",");
    counter.current.style.marginLeft = "13px";
    const after = held.getPropertyValue("margin-left");
    document.documentElement.style.setProperty("--own", " 3px ");
    globalThis.__theme = held.marginLeft;
    flushSync(() => setOut("commit"));
    globalThis.__afterCommit = held.marginLeft;
    globalThis.__heldStyle = held;
    setOut(["who=" + (el && el.dataset.who), cs.getPropertyValue("--chart-1"), "missing=" + JSON.stringify(cs.getPropertyValue("--missing")),
      getComputedStyle(document.body).getPropertyValue("--radius"), cs.fontSize, cs["--chart-1"] === undefined,
      getComputedStyle(document.documentElement).getPropertyValue("--own"), document.documentElement.style.getPropertyValue("--own"),
      getComputedStyle(el).getPropertyValue("--local"), getComputedStyle(el).display, "typed=" + typedOut, "live=" + before + "/" + after].join("|"));
  };
  return <div><div id="act" data-who={name}>x</div><span ref={counter}>{"count 0"}</span><i ref={typed} /><pre>{out}</pre></div>;
}
`,
    'scenario.js': `
var formOp = __nn.formOp, calls = [], rootVars = {}, spacingId, spacingReads = 0, multiReads = 0;
// <html>'s custom properties go to native (setRootTheme "var"), which answers them as the root's inline ones
var web = globalThis.__nnWeb || (globalThis.__nnWeb = {}), setRootTheme = web.setRootTheme;
web.setRootTheme = function (a, v) { if (a.indexOf("var ") === 0) { calls.push("root:" + a + "=" + v); rootVars[a.slice(4)] = v; } return setRootTheme && setRootTheme.apply(web, arguments); };
__nn.formOp = function (op, id, arg) {
  // native's answers (NNFormsBridge): the top page is screen 2's root -2; custom properties as the style table resolves them
  if (op === "topmost") { calls.push(op + ":" + arg); var ids = JSON.parse(arg), top = nn.find(-2, function (n) { return ids.indexOf(n.id) >= 0; }); return top ? String(top.id) : "0"; }
  if (op === "customProperty") {
    var a = JSON.parse(arg); calls.push(op + ":" + id + ":" + (a.root || "el") + ":" + a.name);
    var v = a.root === "html" && rootVars[a.name] ? rootVars[a.name] : { "--chart-1": "oklch(.646 .222 41.116)", "--radius": ".625rem", "--local": "4px" }[a.name];
    return JSON.stringify(v === undefined ? "" : v);
  }
  if (op === "style" && id) {
    if (!spacingId) spacingId = id;
    if (id === spacingId) return JSON.stringify({ "margin-left": ["0px", "13px", "21px", "25px", "32px", "37px"][spacingReads++] });
    if (id === nn.find(-2, function (n) { return n.tag === "i"; }).id) {
      multiReads++;
      return JSON.stringify({ "padding-top": "2px", "box-sizing": "border-box", "font-size": "14px", display: "block" });
    }
  }
  if (op === "style" && id === 0) { calls.push("style:0:" + arg); return JSON.stringify({ display: "block", position: "static", "font-size": "16px" }); }
  return formOp(op, id, arg);
};
globalThis.__scenario = [
  { name: "mount two screens", run: function () { __nnMountIsland(-1, "[project]/app/ids.tsx", "default", '{"name":"below"}', 1); __nnMountIsland(-2, "[project]/app/ids.tsx", "default", '{"name":"shown"}', 2); } },
  { name: "check", run: function () { __check_shown(); } },
  { name: "the shown page's #act; native's custom properties of <html>, <body> and the element", run: function () {
    var t = nn.text(-2);
    nn.check(t.indexOf("who=shown|oklch(.646 .222 41.116)|missing=\\"\\"|.625rem|16px|true|3px|3px|4px|") >= 0, t);
    nn.check(calls.filter(function (c) { return c.indexOf("topmost:") === 0; }).length === 1, calls.join(" "));
    nn.check(t.indexOf("live=0px/13px") >= 0 && __theme === "21px", "held style after inline and root writes: " + t);
    nn.check(__afterCommit === "25px" && __heldStyle.marginLeft === "32px", "held style after renderer commits");
    nn.check(multiReads === 1 && __multi === "2px,,,,border-box,,14px,block,,", "clean style reads: " + multiReads + " " + __multi);
    nn.check(t.indexOf("count 42") >= 0 && t.indexOf("count 0") < 0, "textContent = v on an element with one text child: " + t);
    var typed = nn.find(-2, function (n) { return n.tag === "i"; });
    nn.check(nn.text(typed.id) === "We produce food", "textContent = v on an element without children (npm-sample-2): " + JSON.stringify(nn.text(typed.id)));
    nn.check(t.indexOf("typed=We p/We produce food/0") >= 0, "read back, no React child: " + t);
    nn.check(calls.indexOf("customProperty:0:html:--chart-1") >= 0 && calls.indexOf("customProperty:0:body:--radius") >= 0, calls.join(" "));
    nn.check(calls.indexOf("root:var --own=3px") >= 0 && calls.indexOf("customProperty:0:html:--own") >= 0,
      "an inline custom property on <html> is native's (setRootTheme), read back from it: " + calls.join(" "));
  } },
  { name: "no intervening JS write", run: function () {
    nn.check(__heldStyle.marginLeft === "37px", "held style refreshes on a later turn");
  } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'getComputedStyle(document.documentElement) is an island member now');
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

test('a held computed style refreshes between synchronous form events and across modal dialogs', async () => {
  const dir = tempProject({
    'app/held.tsx': `"use client";
import { useRef } from "react";
export default function Held() {
  const field = useRef(null), form = useRef(null), pop = useRef(null);
  globalThis.runHeld = () => {
    const cs = getComputedStyle(field.current);
    globalThis.listener = () => globalThis.inside.push(cs.opacity);
    return [() => field.current.click(), () => form.current.reset(), () => field.current.focus(),
      () => pop.current.showPopover(), () => alert(), () => confirm(), () => prompt()].map(action => {
        action();
        return cs.opacity;
      });
  };
  const read = () => globalThis.listener();
  return <form ref={form}><input ref={field} type="checkbox" onClick={read} onInput={read} /><div popover="auto" ref={pop} /></form>;
}`,
    'scenario.js': `
var original = __nn.formOp, inside = [], version = 0;
__nnWeb.dialog = function () { version++; };
__nn.formOp = function (op, id, arg) {
  if (op === "style") return JSON.stringify({ opacity: "0." + version });
  if (["click", "reset", "focus", "topLayer"].indexOf(op) >= 0) {
    // Native dispatches click/reset/blur/beforetoggle before applying the default action.
    if (op === "click") __nnDispatch(id, "onClick", JSON.stringify({ $nnTarget: id, $nnEvent: 1 }));
    else listener();
    version++;
    // Both hosts toggle the checkbox before sending input, still inside formOp.
    if (op === "click") __nnDispatch(id, "onInput", JSON.stringify({ $nnTarget: id, $nnEvent: 2 }));
    return op === "topLayer" ? "{}" : "true";
  }
  return original(op, id, arg);
};
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/held.tsx", "default", '{}', 1); } },
  { name: "read on both sides of each default action", run: function () {
    var after = runHeld();
    nn.check(inside.join() === "0.0,0.1,0.1,0.2,0.3", "click,input,reset,focus,popover: " + inside);
    nn.check(after.join() === "0.1,0.2,0.3,0.4,0.5,0.6,0.7", "after: " + after);
  } },
];`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// app-router-conformance-14: document.querySelector(All) by a selector other than #id finds the shown page's elements
// (Next's app-css specs: `getComputedStyle(document.querySelector('h1')).color`); MAIN found head elements only (null)
test('document.querySelector by tag / class / combinator: the shown page\'s elements, an island\'s as its instance (app-router-conformance-14)', async () => {
  const dir = tempProject({
    'app/btn.tsx': `"use client";
export default function Btn() { return <button className="red big">go</button>; }
`,
    'scenario.js': `
var formOp = __nn.formOp, calls = [], needs = [];
// the native page: <html><body><main class="m"><h1 class="t">(server, -5) <nn-island><button>(the island's) </button></nn-island></main></body></html>
__nn.formOp = function (op, id, arg) {
  if (op === "query") {
    calls.push("query"); needs.push(arg);
    var btn = nn.find(-1, function (n) { return n.tag === "button"; });
    return JSON.stringify([[-1, "html", -1, {}], [-2, "body", 0, {}], [-3, "main", 1, { className: "m" }], [-5, "h1", 2, { className: "t", id: "" }],
      [btn.id, "button", 2, { className: "red big" }], [-6, "p", 1, { "data-x": "1" }]]);
  }
  if (op === "style" && id === -5) { calls.push("style:-5"); return JSON.stringify({ color: "rgb(255, 0, 0)" }); }
  if (op === "rect" && id === -5 && arg === "1") return JSON.stringify({ x: 0, y: 10, width: 100, height: 20 });
  if (op === "rect" && id === -5 && arg === "2") return JSON.stringify([104, 22.5, 100, 20, 3, 2, 45]);
  if (op === "rect" && id === -5) return JSON.stringify({ offsetTop: 10, scrollWidth: 120 });
  return formOp(op, id, arg);
};
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/btn.tsx", "default", "{}", 1); } },
  { name: "queries", run: function () {
    var d = __nnDocument, h1 = d.querySelector("h1");
    nn.check(h1 && h1.tagName === "H1" && h1.className === "t", "a server-rendered element: " + (h1 && h1.tagName));
    nn.check(getComputedStyle(h1).color === "rgb(255, 0, 0)" && calls.indexOf("style:-5") >= 0, "its computed style by its native id: " + calls.join(" "));
    nn.check(h1.getBoundingClientRect().y === 10, "its rect");
    nn.check([h1.offsetWidth, h1.offsetHeight, h1.clientWidth, h1.clientHeight, h1.clientLeft, h1.clientTop, h1.scrollHeight,
      h1.offsetTop, h1.scrollWidth].join() === "104,23,100,20,3,2,45,10,120", "compact dimensions and full position and overflow");
    nn.check(d.querySelector("main > h1.t") === h1 && d.querySelector("body h1") === h1 && d.querySelector("p > h1") === null, "combinators");
    var b = d.querySelector(".red.big");
    nn.check(b && typeof b.nnId === "number" && b.nnId > 0 && b.matches("button.red"), "an island's element is its instance: " + (b && b.nnId));
    nn.check(d.querySelectorAll("main *").length === 2 && d.querySelector("[data-x='1']").getAttribute("data-x") === "1", "querySelectorAll, attributes");
    nn.check(d.querySelector("h2") === null && d.querySelector("h1") === h1, "none: null; one object per element");
    // what each query asks native to list (edge-signed-in-load: only the elements its subject can match, and their
    // ancestors; the whole page cost Edge ~64 ms per query): the subject's tag, data-* / aria- / id names, classes
    needs.length = 0;
    d.querySelector('[data-theme-lock="dark"]'); d.querySelector("main > h1.t"); d.querySelector("#a, p[aria-x] .k:not(.z)");
    d.querySelectorAll("main *"); d.querySelector("a:hover"); d.querySelector("[title]");
    nn.check(needs.join(" | ") === '{"any":[{"a":["data-theme-lock"],"c":[]}]} | {"any":[{"a":[],"c":["t"],"t":"h1"}]} | '
      + '{"any":[{"a":["id"],"c":[]},{"a":[],"c":["k"]}]} |  |  | ', "the needs: " + needs.join(" | "));
  } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// npm-sample-2-clusters: innerHTML of text without markup is the element's text (countup.js); getComputedStyle of a page
// element getElementById found asks native by its id (script-custom-properties §6); <html>'s color-scheme reaches native
test('innerHTML = text, getComputedStyle of a page element, <html> color-scheme (npm-sample-2-clusters)', async () => {
  const dir = tempProject({
    'app/count.tsx': `"use client";
import { useRef, useState } from "react";
export default function Count() {
  const [out, setOut] = useState("");
  const num = useRef(null), kids = useRef(null), many = useRef(null), mixed = useRef(null);
  globalThis.__check = () => {
    const read = "inner" + "HTML"; // (a read is a DOM use for the scan: read back as code listed in dom.native would)
    num.current.innerHTML = "1,234"; const a = num.current[read];
    num.current.innerHTML = "5 &amp; 6&nbsp;&#x41;&#66;&copy2026 &unknown; &lt;b&gt;"; const b = num.current.textContent, c = num.current[read];
    // the children an innerHTML / textContent text replaces (the skeptic's /sk/kids): Chrome's 'new | done | ""'
    kids.current.innerHTML = "new"; many.current.innerHTML = "done"; mixed.current.innerHTML = "";
    const k = [kids.current.textContent, kids.current.childNodes.length, kids.current.querySelector("i") === null, kids.current.children.length,
      many.current.textContent, many.current.childNodes.length, JSON.stringify(mixed.current.textContent), mixed.current.childNodes.length].join(",");
    const page = document.getElementById("server-box"), cs = getComputedStyle(page);
    const html = document.documentElement;
    html.style.colorScheme = "dark"; const s1 = html.style.colorScheme;
    html.style.removeProperty("color-scheme");
    html.style.setProperty("color-scheme", "light dark");
    setOut(["a=" + a, "b=" + b, "c=" + c, "kids=" + k, "page=" + cs.getPropertyValue("--brand") + "/" + cs.display, "s1=" + s1].join("|"));
  };
  // after the replacement React still updates its (replaced) "3": unseen, as Chrome's detached text node
  globalThis.__read = () => many.current.textContent + "/" + mixed.current.textContent;
  return <div><span ref={num} /><b ref={kids}><i>old</i></b><span id="many" ref={many}>{out ? 4 : 3} of {7}</span><div id="mixed" ref={mixed}>D: <em>..</em></div><pre>{out}</pre></div>;
}
`,
    'scenario.js': `
var formOp = __nn.formOp, calls = [], themes = [];
// the text native shows: hidden nodes (SET_HIDDEN) left out
function shown(n) { return n.hidden ? "" : n.tag === "#text" ? n.text : (n.children || []).map(shown).join(""); }
var web = globalThis.__nnWeb || (globalThis.__nnWeb = {}), setRootTheme = web.setRootTheme;
web.setRootTheme = function (a, v) { themes.push(a + "=" + v); return setRootTheme && setRootTheme.apply(web, arguments); };
__nn.formOp = function (op, id, arg) {
  if (op === "elementById") { calls.push(op + ":" + arg); return JSON.parse(arg) === "server-box" ? JSON.stringify({ tag: "section" }) : ""; }
  if (op === "customProperty" && id === 0) { calls.push(op + ":" + arg); return JSON.stringify(JSON.parse(arg).domId === "server-box" ? "#0a141e" : ""); }
  if (op === "style" && id === 0) { calls.push("style:" + arg); return JSON.stringify(JSON.parse(arg).domId === "server-box" ? { display: "grid" } : {}); }
  return formOp(op, id, arg);
};
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/count.tsx", "default", "{}", 1); } },
  { name: "check", run: function () { __check(); } },
  { name: "innerHTML's text, entities decoded; a page element's computed custom property; <html>'s color-scheme sent", run: function () {
    var t = nn.text(-1), span = nn.find(-1, function (n) { return n.tag === "span"; });
    nn.check(t.indexOf("a=1,234|") >= 0, t);
    nn.check(nn.text(span.id) === "5 & 6\u00a0AB\u00a92026 &unknown; <b>", JSON.stringify(nn.text(span.id)));
    nn.check(t.indexOf("c=5 &amp; 6&nbsp;AB\u00a92026 &amp;unknown; &lt;b&gt;|") >= 0, t);
    nn.check(t.indexOf('kids=new,1,true,0,done,1,"",0|') >= 0, "innerHTML's text replaces the children (read back): " + t);
    var byId = function (id) { return nn.find(-1, function (n) { return n.props.id === id; }); };
    var kidsEl = nn.find(-1, function (n) { return n.tag === "b"; });
    nn.check([shown(kidsEl), shown(byId("many")), shown(byId("mixed"))].join("|") === "new|done|", "shown as Chrome: " +
      [shown(kidsEl), shown(byId("many")), shown(byId("mixed"))].join("|"));
    nn.check(__read() === "done/", "React's update of a replaced text node stays unseen: " + __read() + " " + shown(byId("many")));
    nn.check(t.indexOf("page=#0a141e/grid|") >= 0, t + " " + calls.join(" "));
    nn.check(t.indexOf("s1=dark") >= 0, t);
    nn.check(themes.join(",") === "style=color-scheme: dark;,style=,style=color-scheme: light dark;", themes.join(","));
  } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'text-only innerHTML, getElementById and <html>\'s style are island members');
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// inner-html-getter: reading innerHTML / outerHTML keeps a component native: an island's element asks native for its
// serialization (formOp "html" with its id), a page element getElementById found by its id attribute (domId), <body> and
// <html> the shown page's (root), <html> with the head's elements between its start tag and <body> (as Chrome's
// documentElement.outerHTML). Writing markup is a DOM use (dom.test.ts). Native's serializer: the DOM suites.
test('innerHTML / outerHTML read native\'s serialization (inner-html-getter)', async () => {
  const dir = tempProject({
    'app/copy.tsx': `"use client";
import { useRef, useState } from "react";
export default function Copy() {
  const [out, setOut] = useState("");
  const box = useRef(null);
  globalThis.__copyCheck = () => {
    const page = document.getElementById("server-box"), html = document.documentElement;
    setOut([box.current.innerHTML, box.current.outerHTML, page.innerHTML, page.outerHTML, document.body.innerHTML, document.head.innerHTML,
      html.outerHTML].join("|"));
  };
  return <div><article ref={box} className="note"><b>Hi</b> &amp; you</article><pre>{out}</pre></div>;
}
`,
    'scenario.js': `
var formOp = __nn.formOp, calls = [];
__nn.formOp = function (op, id, arg) {
  if (op === "elementById") return JSON.parse(arg) === "server-box" ? JSON.stringify({ tag: "section" }) : "";
  if (op === "head" && id === 0) return JSON.stringify({ head: [{ tag: "title", attrs: {}, order: [], text: "A & B" }, { tag: "meta", attrs: { name: "x", content: "a\\"b" }, order: ["name", "content"], text: "" }], body: [] });
  if (op !== "html") return formOp(op, id, arg);
  var a = JSON.parse(arg);
  calls.push((id > 0 ? "island" : "page") + ":" + JSON.stringify(a));
  if (id > 0) return JSON.stringify({ html: a.outer ? "<article class=\\"note\\"><b>Hi</b> &amp; you</article>" : "<b>Hi</b> &amp; you" });
  if (a.domId) return JSON.stringify({ html: a.outer ? "<section id=\\"server-box\\"><p>s</p></section>" : "<p>s</p>" });
  if (a.root === "html") return JSON.stringify({ start: "<html lang=\\"en\\" class=\\"dark\\">", body: "<body><main>m</main></body>" });
  if (a.root === "body") return JSON.stringify({ html: a.outer ? "<body><main>m</main></body>" : "<main>m</main>" });
  return "";
};
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/copy.tsx", "default", "{}", 1); } },
  { name: "check", run: function () { __copyCheck(); } },
  { name: "the island's, a page element's, <body>'s, <head>'s and <html>'s markup", run: function () {
    var t = nn.text(-1);
    nn.check(t.indexOf('<b>Hi</b> &amp; you|<article class="note"><b>Hi</b> &amp; you</article>|<p>s</p>|<section id="server-box"><p>s</p></section>|<main>m</main>|') >= 0, t);
    nn.check(t.indexOf('|<title>A &amp; B</title><meta name="x" content="a&quot;b">|') > 0, "the head: " + t);
    nn.check(t.indexOf('|<html lang="en" class="dark"><head><title>A &amp; B</title><meta name="x" content="a&quot;b"></head><body><main>m</main></body></html>') > 0, "<html>: " + t);
    nn.check(calls[0].indexOf("island:") === 0 && calls[0].indexOf('"outer":false') > 0 && calls[1].indexOf('"outer":true') > 0, calls.join(" "));
    nn.check(calls.some(function (c) { return c.indexOf('"domId":"server-box"') > 0; }), calls.join(" "));
  } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'reading innerHTML / outerHTML (an element\'s, the document\'s) keeps the island native');
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// npm-sample-2 §3.3: input masks (react-number-format, react-phone-number-input's input-format) call setSelectionRange in
// every change handler; it was missing, so the handler threw and the field showed its old value after each keystroke
test('setSelectionRange / selectionStart = v on text fields: native places the caret (clamped); other types throw', async () => {
  const dir = tempProject({
    'app/mask.tsx': `"use client";
import { useRef, useState } from "react";
export default function Mask() {
  const [out, setOut] = useState("");
  const text = useRef(null), email = useRef(null), area = useRef(null);
  globalThis.__maskCheck = () => {
    const r = [];
    text.current.setSelectionRange(2, 2);
    text.current.setSelectionRange(9, 99); // clamped to the value's length (6)
    text.current.setSelectionRange(4, 1); // start after end: both at end
    text.current.selectionStart = 3;
    area.current.setSelectionRange(0, 2);
    try { email.current.setSelectionRange(0, 1); r.push("email:no-throw"); } catch (e) { r.push("email:" + e.name); }
    r.push(typeof text.current.setSelectionRange, text.current.selectionDirection, String(email.current.selectionDirection));
    setOut(r.join(" "));
  };
  return <div><input ref={text} defaultValue="$1,234" /><input ref={email} type="email" defaultValue="a@b.co" /><textarea ref={area} defaultValue="hello" /><p>{out}</p></div>;
}
`,
    'scenario.js': `
var formOp = __nn.formOp, sel = [];
__nn.formOp = function (op, id, arg) {
  if (op === "setSelection") { sel.push(arg); return ""; }
  if (op === "state") { var n = nn.find(-1, function (x) { return x.id === id; }); var v = n && n.tag === "textarea" ? "hello" : n && n.props.type === "email" ? "a@b.co" : "$1,234"; return JSON.stringify({ value: v, selectionStart: 6, selectionEnd: 6 }); }
  return formOp(op, id, arg);
};
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/mask.tsx", "default", "{}", 1); } },
  { name: "check", run: function () { __maskCheck(); } },
  { name: "the selections native was asked for", run: function () {
    nn.check(sel.join(" ") === '{"start":2,"end":2} {"start":6,"end":6} {"start":1,"end":1} {"start":3,"end":6} {"start":0,"end":2}', sel.join(" "));
    nn.check(nn.text(-1).indexOf("email:InvalidStateError function none null") >= 0, nn.text(-1));
  } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'no web island');
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// twin-parity-code-read: Android's form state carries selectionStart / End for every control and its colour field has
// no native control (value ""); HTML: no selection on a checkbox / range / colour field (null), a colour field's value
// is a valid simple colour, lowercase, else #000000
test('selectionStart / End are null on non-text controls; a colour field reads a sanitized #rrggbb', async () => {
  const dir = tempProject({
    'app/kinds.tsx': `"use client";
import { useRef, useState } from "react";
export default function Kinds() {
  const [out, setOut] = useState("");
  const box = useRef(null), range = useRef(null), color = useRef(null), color2 = useRef(null), text = useRef(null);
  globalThis.__kindsCheck = () => {
    setOut([box.current.selectionStart, box.current.selectionEnd, range.current.selectionStart, color.current.selectionStart,
      text.current.selectionStart, text.current.selectionEnd, color.current.value, color2.current.value].map(String).join(" "));
  };
  return <div><input ref={box} type="checkbox" /><input ref={range} type="range" /><input ref={color} type="color" />
    <input ref={color2} type="color" defaultValue="#AABBCC" /><input ref={text} defaultValue="abc" /><p>{out}</p></div>;
}
`,
    'scenario.js': `
var formOp = __nn.formOp;
__nn.formOp = function (op, id, arg) {
  if (op === "state") {
    var n = nn.find(-1, function (x) { return x.id === id; }), t = n && n.props.type;
    // Android's state: numbers for every control, "" for a colour field (no control), the attribute's case otherwise
    return JSON.stringify({ value: t === "color" ? (n.props.defaultValue || "") : t ? "on" : "abc", selectionStart: 1, selectionEnd: 2 });
  }
  return formOp(op, id, arg);
};
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/kinds.tsx", "default", "{}", 1); } },
  { name: "check", run: function () { __kindsCheck(); } },
  { name: "null selections off text fields, sanitized colours", run: function () {
    nn.check(nn.text(-1).indexOf("null null null null 1 2 #000000 #aabbcc") >= 0, nn.text(-1));
  } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// wass-document-listeners: native events reach document / window listeners in DOM order (window capture → the island's
// path → React → document / window bubble), registered with native as `documentEvents` (no JS while none listens);
// an outside-click hook (usehooks-ts useOnClickOutside / @mantine/hooks useClickOutside: document mousedown +
// `ref.contains(e.target)`) closes its menu on a tap elsewhere, not on one inside (server content inside: `$nnPath`)
const OUTSIDE = `"use client";
import { useEffect, useRef, useState } from "react";
export const log = [];
globalThis.__log = log;
function useClickOutside(ref, handler) {
  useEffect(() => {
    const listener = (event) => {
      const t = event.target;
      if (!t || !t.isConnected) return;
      if (ref.current && !ref.current.contains(t)) handler(event);
    };
    document.addEventListener("pointerdown", listener, true);
    document.addEventListener("mousedown", listener);
    document.addEventListener("touchstart", listener);
    return () => {
      document.removeEventListener("pointerdown", listener, true);
      document.removeEventListener("mousedown", listener);
      document.removeEventListener("touchstart", listener);
    };
  }, [ref, handler]);
}
function Menu() {
  const ref = useRef(null);
  const [open, setOpen] = useState(true);
  globalThis.__setOpen = setOpen;
  useClickOutside(ref, () => { log.push("outside:" + (globalThis.__lastTarget = "x")); setOpen(false); });
  useEffect(() => {
    const cap = (e) => log.push("win-cap:" + e.eventPhase + ":" + e.target.nodeName + ":" + (e.composedPath().at(-1) === window));
    const doc = (e) => { log.push("doc:" + e.eventPhase + (e.currentTarget && e.currentTarget.nodeType === 9 ? ":doc" : ":" + e.currentTarget)); if (globalThis.__preventAtDoc) e.preventDefault(); if (globalThis.__stopAtDoc) e.stopPropagation(); };
    const docCap = (e) => log.push("doc-cap:" + e.eventPhase);
    const winBub = (e) => log.push("win-bub:" + e.eventPhase);
    const focusCap = (e) => log.push("doc-focus-cap:" + e.type + ":" + e.target.nodeName);
    const focusIn = (e) => log.push("doc-focusin:" + e.eventPhase);
    window.addEventListener("click", cap, true);
    document.addEventListener("click", doc);
    document.addEventListener("click", docCap, true);
    window.addEventListener("click", winBub);
    document.addEventListener("focus", focusCap, true);
    document.addEventListener("focusin", focusIn);
    return () => { window.removeEventListener("click", cap, true); document.removeEventListener("click", doc);
      document.removeEventListener("click", docCap, true); window.removeEventListener("click", winBub);
      document.removeEventListener("focus", focusCap, true); document.removeEventListener("focusin", focusIn); };
  }, []);
  return (
    <div>
      <section ref={ref} id="menu" onClick={() => log.push("R-menu")} onClickCapture={() => log.push("R-menu-cap")}>
        {open ? "open" : "closed"}
        <button onClick={(e) => { log.push("R-btn"); if (globalThis.__stopAtBtn) e.stopPropagation(); }}>in</button>
        <input id="field" onFocus={() => log.push("R-focus")} />
      </section>
      <p id="other">elsewhere</p>
      <button id="stopper" onMouseDown={(e) => { log.push("R-stop-down"); e.stopPropagation(); }}>stops</button>
    </div>
  );
}
export default function App() { const [on, setOn] = useState(true); globalThis.__setOn = setOn; return on ? <Menu /> : null; }
`;

test('document / window listeners get native events in DOM order; an outside-click hook closes on a tap elsewhere (wass-document-listeners)', async () => {
  const dir = tempProject({
    'app/outside.tsx': OUTSIDE,
    'scenario.js': `
var docEvents = [], sent = [];
function path(rootId, id) {
  var out = [];
  (function walk(n, up) { if (n.id === id) { out = [n].concat(up); return true; } return (n.children || []).some(function (c) { return walk(c, [n].concat(up)); }); })(nn.tree(rootId), []);
  return out;
}
var serial = 500, jsCalls = 0;
// what NNDocument.dispatch + NNIslandsRuntime do: elements whose $events name it, then (document listeners) the root's
// last call with id 0 and the target's ancestors ($nnPath); ids: a fake native chain [target, ...above]
function fire(rootId, id, name, chain) {
  var nodes = chain ? chain : path(rootId, id).map(function (n) { return n.id; });
  var byId = {}; path(rootId, nn.tree(rootId).id).length; (function all(n) { byId[n.id] = n; (n.children || []).forEach(all); })(nn.tree(rootId));
  var doc = docEvents.indexOf(name) >= 0;
  var shared = { $nnTarget: nodes[0], $nnEvent: ++serial }, result = 0;
  if (doc) shared.$nnPath = nodes;
  for (var i = 0; i < nodes.length; i++) {
    var n = byId[nodes[i]];
    if (!n || !n.props || (n.props.$events || []).indexOf(name) < 0) continue;
    jsCalls++;
    var r = __nnDispatch(n.id, name, JSON.stringify(shared)); result |= r; if (r & 4) shared.$nnPrevented = true;
    if (r & 2) return result;
  }
  if (doc) { jsCalls++; result |= __nnDispatch(0, name, JSON.stringify(shared)); }
  return result;
}
function find(pred) { return nn.find(-1, pred); }
globalThis.__scenario = [
  { name: "mount", run: function () {
    var formOp = __nn.formOp;
    // (as on a device, a mounted element answers isConnected: usehooks-ts skips disconnected targets)
    __nn.formOp = function (op, id, arg) {
      if (op === "documentEvents") { docEvents = JSON.parse(arg); sent.push(arg); return ""; }
      var r = formOp(op, id, arg);
      if (op === "rect") { var o = r ? JSON.parse(r) : {}; o.connected = true; return JSON.stringify(o); }
      return r;
    };
    __nnMountIsland(-1, "[project]/app/outside.tsx", "default", "{}", 1);
  } },
  { name: "the document's listeners register their native names", run: function () {
    ["onMouseDown", "onClick", "onFocus"].forEach(function (n) { nn.check(docEvents.indexOf(n) >= 0, n + " in " + JSON.stringify(docEvents)); });
    // touch events are native events since wad-touch-events-native (Chrome sends the hook's touchstart too)
    nn.check(docEvents.indexOf("onTouchStart") >= 0, "touchstart registers too: " + JSON.stringify(docEvents));
  } },
  { name: "a click: window capture, React capture, document capture, target, React bubble, document bubble, window bubble", run: function () {
    var b = find(function (n) { return n.tag === "button"; });
    __log.length = 0; fire(-1, b.id, "onClick");
    nn.check(__log.join(" ") === "win-cap:1:BUTTON:true R-menu-cap doc-cap:1 R-btn R-menu doc:3:doc win-bub:3", __log.join(" "));
  } },
  { name: "stopPropagation in React: the document's listeners still run, the window's bubbling ones do not (Chrome: React's root is the document)", run: function () {
    var b = find(function (n) { return n.tag === "button"; });
    globalThis.__stopAtBtn = true; __log.length = 0; var r = fire(-1, b.id, "onClick"); globalThis.__stopAtBtn = false;
    nn.check(__log.join(" ") === "win-cap:1:BUTTON:true R-menu-cap doc-cap:1 R-btn doc:3:doc" && (r & 2), __log.join(" ") + " " + r);
  } },
  { name: "a document bubbling listener's stopPropagation stops the window's bubbling listeners", run: function () {
    var p = find(function (n) { return n.tag === "p"; });
    globalThis.__stopAtDoc = true; __log.length = 0; fire(-1, p.id, "onClick"); globalThis.__stopAtDoc = false;
    nn.check(__log.join(" ") === "win-cap:1:P:true doc-cap:1 doc:3:doc", __log.join(" "));
  } },
  { name: "a document listener's preventDefault reaches native (a link stays put)", run: function () {
    var p = find(function (n) { return n.tag === "p"; });
    globalThis.__preventAtDoc = true; __log.length = 0; var r = fire(-1, p.id, "onClick"); globalThis.__preventAtDoc = false;
    nn.check(__log.join(" ") === "win-cap:1:P:true doc-cap:1 doc:3:doc win-bub:3" && (r & 4), __log.join(" ") + " " + r);
  } },
  { name: "mousedown inside the menu (no element listens): the hook keeps it open", run: function () {
    var b = find(function (n) { return n.tag === "button"; });
    __log.length = 0; jsCalls = 0; fire(-1, b.id, "onMouseDown");
    nn.check(__log.join(" ") === "" && jsCalls === 1 && nn.text(-1).indexOf("open") >= 0, __log.join(" ") + " calls " + jsCalls);
  } },
  { name: "mousedown on server content inside the menu (a node in the section): still open", run: function () {
    var s = find(function (n) { return n.tag === "section"; });
    var chain = [987654].concat(path(-1, s.id).map(function (n) { return n.id; }));
    __log.length = 0; fire(-1, 987654, "onMouseDown", chain);
    nn.check(__log.join(" ") === "" && nn.text(-1).indexOf("open") >= 0, __log.join(" ") + " " + nn.text(-1));
  } },
  { name: "capturing pointerdown stays inside the menu, then dismisses on the bare page", run: function () {
    var b = find(function (n) { return n.tag === "button"; });
    __log.length = 0; fire(-1, b.id, "onPointerDown");
    nn.check(__log.length === 0 && nn.text(-1).includes("open"), __log.join(" "));
    fire(-1, 987655, "onPointerDown", [987655, 987656]);
    nn.check(__log.join(" ") === "outside:x" && nn.text(-1).includes("closed"), __log.join(" ") + " " + nn.text(-1));
    __setOpen(true);
  } },
  { name: "mousedown on page content no island rendered: target <body>, the menu closes", run: function () {
    __log.length = 0; fire(-1, 987655, "onMouseDown", [987655, 987656]);
    nn.check(__log.join(" ") === "outside:x" && nn.text(-1).indexOf("closed") >= 0, __log.join(" ") + " " + nn.text(-1));
  } },
  { name: "mousedown on a button whose React onMouseDown stops it: the document's hook still closes the menu (react-use useClickAway)", run: function () {
    __setOpen(true);
  } },
  { name: "(the tap)", run: function () {
    var s = find(function (n) { return n.props && n.props.id === "stopper"; });
    nn.check(nn.text(-1).indexOf("open") >= 0, "reopened: " + nn.text(-1));
    __log.length = 0; var r = fire(-1, s.id, "onMouseDown");
    nn.check(__log.join(" ") === "R-stop-down outside:x" && (r & 2), __log.join(" ") + " " + r);
  } },
  { name: "closed", run: function () { nn.check(nn.text(-1).indexOf("closed") >= 0, nn.text(-1)); } },
  { name: "focus: the document's capture listener, React's onFocus, then focusin bubbling to the document", run: function () {
    var f = find(function (n) { return n.tag === "input"; });
    __log.length = 0; fire(-1, f.id, "onFocus");
    nn.check(__log.join(" ") === "doc-focus-cap:focus:INPUT R-focus doc-focusin:3", __log.join(" "));
  } },
  { name: "unmount removes them: native stops calling JS", run: function () { __setOn(false); } },
  { name: "no document events left", run: function () {
    nn.check(docEvents.length === 0, JSON.stringify(docEvents) + " sent " + sent.join(" | "));
  } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// android-color-picker: HTML's defaultValue reflects the `value` attribute (Chrome for Android: a color input with
// defaultValue="#000000" reads "#000000", one without "", a controlled field its value as react-dom syncs it; a textarea
// its default text); <select> has none; setting it updates the default (a field not edited yet shows it)
test('input / textarea defaultValue reflects React\'s defaultValue (or value); select has none', async () => {
  const dir = tempProject({
    'app/defaults.tsx': `"use client";
import { useRef, useState } from "react";
export default function Defaults() {
  const [out, setOut] = useState("");
  const c = useRef(null), e = useRef(null), t = useRef(null), ctl = useRef(null), a = useRef(null), s = useRef(null);
  globalThis.__defaultsCheck = () => {
    t.current.defaultValue = "next";
    setOut([c.current.defaultValue, JSON.stringify(e.current.defaultValue), t.current.defaultValue, ctl.current.defaultValue,
      a.current.defaultValue, String(s.current.defaultValue)].join(" "));
  };
  return <div><input ref={c} type="color" defaultValue="#000000" /><input ref={e} type="color" /><input ref={t} defaultValue="abc" />
    <input ref={ctl} value="x1" onChange={() => {}} /><textarea ref={a} defaultValue="hi" />
    <select ref={s} defaultValue="b"><option>a</option><option>b</option></select><p>{out}</p></div>;
}
`,
    'scenario.js': `

globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/defaults.tsx", "default", "{}", 1); } },
  { name: "check", run: function () { __defaultsCheck(); } },
  { name: "defaultValue as Chrome reads it", run: function () {
    nn.check(nn.text(-1).indexOf('#000000 "" next x1 hi undefined') >= 0, nn.text(-1));
  } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// A server node has one identity across ID and selector reads. React can keep a handle or observe it
// while hundreds of other nodes are queried. Native IDs distinguish a new page with the same markup.
test('a live page node keeps its identity across selectors and large queries, and a replacement gets its own', async () => {
  const dir = tempProject({
    'app/identity.tsx': `"use client";
export default function Sample() { return <button>go</button>; }
`,
    'scenario.js': `
var original = __nn.formOp, first = -31, count = 1, queries = 0, stable = true;
var rowTitle = "title", parentNumber = -3, active = "before", htmlId = "r0", indexed = true;
var pathReads = 0, pathRows = 0, focusedNode = 0;
__nn.formOp = function (op, id, arg) {
  if (op === "activeElement") return String(focusedNode);
  if (op === "elementById") {
    if (id && indexed) return id === first ? JSON.stringify({htmlId:htmlId}) : "";
    return JSON.parse(arg) === htmlId && htmlId ? JSON.stringify({ tag: "p", node: first, stable: stable }) : "";
  }
  if (op === "query") {
    var rows = [[-1,"html",-1,{}], [-2,"body",0,{}], [parentNumber,"main",1,{className:active}]];
    var one = id && indexed;
    var start = one ? first-id : 0;
    for (var i = start; i >= 0 && i < count; i++) {
      var props = {className:"row "+active, title:rowTitle+i, "data-version":active, "aria-label":active};
      if (i || htmlId) props.id = i ? "r"+i : htmlId;
      rows.push([first-i, "p", 2, props]);
      if (one) break;
    }
    if (one && start < 0 && id !== parentNumber) rows = [];
    if (one) { pathReads++; pathRows += rows.length; }
    else queries++;
    return JSON.stringify(rows);
  }
  if (op === "rect") return JSON.stringify({ connected: true, x:0, y:0, width:64, height:20, contentWidth:64, contentHeight:20 });
  if (op === "sizes") return JSON.stringify(JSON.parse(arg).map(function () { return [64,20,64,20]; }));
  return original(op, id, arg);
};
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/identity.tsx", "default", "{}", 1); } },
  { name: "server elements", run: function () {
    var d = __nnDocument;
    nn.check(d.activeElement === d.body && d.activeElement.id === "", "unfocused body has an empty id");
    d.body.setAttribute("id", "app");
    nn.check(d.activeElement.id === "app", "body id reflects setAttribute");
    d.body.removeAttribute("id");
    focusedNode = first;
    var activeRow = d.activeElement;
    nn.check(activeRow.id === "r0" && activeRow.tagName === "P", "server focus before a selector lookup");
    var byId = d.getElementById("r0");
    nn.check(d.activeElement === byId && activeRow === byId && pathReads === 1, "focus shares the live node and reads one path");
    nn.check(byId.id === "r0" && byId.getBoundingClientRect().width === 64 && queries === 0, "ID and rect must not query the tree");
    nn.check(byId.getAttribute("title") === "title0" && byId.parentElement.localName === "main", "read attributes on demand");
    var row = d.querySelector("main .row");
    nn.check(row === byId && d.querySelector("#r0") === row, "same element");
    nn.check(row.$nnPortalId === "r0", "the native portal binding is still available");
    var parentNode = row.parentElement;
    active = "updated"; rowTitle = "revised";
    nn.check(row.getAttribute("title") === "revised0" && row.dataset.version === "updated", "held reference sees patched attributes");
    nn.check(parentNode.className === "updated" && row.parentElement === parentNode, "held parent stays live");
    var same = d.getElementById("r0");
    nn.check(same === row && same.classList.contains("updated") && same.getAttribute("aria-label") === "updated", "ID lookup sees the same patch");
    parentNumber = -7; active = "moved";
    nn.check(row.parentNode !== parentNode && row.closest("main.moved") === row.parentNode, "held reference follows the current parent");
    var before = queries;
    nn.check(d.getElementById("r0") === row && row.id === "r0" && row.getBoundingClientRect().width === 64 && queries === before, "only metadata reads query the tree");
    nn.check(d.querySelector("main .row") === row && queries === before + 1, "selector matching uses one snapshot");
    var notified = 0;
    var observer = new ResizeObserver(function (entries) { notified += entries.length; });
    observer.observe(row); observer.observe(byId); observer._check();
    nn.check(notified === 1, "one ResizeObserver entry, got " + notified);
    observer.unobserve(byId); nn.check(observer._targets.size === 0, "unobserve by either handle");
    observer.disconnect();
    count = 600;
    var many = d.querySelectorAll("p");
    nn.check(many.length === 600 && many[0] === row && d.querySelector("p") === row, "held past 500 matches");
    var beforePaths = pathReads, beforeRows = pathRows, beforeQueries = queries;
    for (var i = 0; i < 100; i++) {
      row.getAttribute("title");
      row.closest("main.moved");
    }
    nn.check(pathReads === beforePaths+200 && pathRows === beforeRows+800 && queries === beforeQueries, "metadata scales with ancestor depth");
    beforePaths = pathReads;
    for (var i = 0; i < 100; i++) row.getBoundingClientRect();
    nn.check(pathReads === beforePaths && queries === beforeQueries, "geometry needs no metadata rows");
    htmlId = "renamed";
    nn.check(row.id === htmlId && row.$nnPortalId === htmlId && d.getElementById(htmlId) === row && !d.getElementById("r0"), "renamed server node keeps identity");
    htmlId = "";
    nn.check(row.id === "" && row.$nnPortalId === undefined && row.getAttribute("id") === null, "removed HTML id");
    nn.check(d.activeElement === row && d.activeElement.id === "", "focus survives removing the id");
    focusedNode = -9000;
    nn.check(d.activeElement === d.body, "a missing focused node falls back to body");
    indexed = false; htmlId = "again";
    focusedNode = first - 599;
    nn.check(d.activeElement === many[599], "focus on another server node");
    nn.check(row.id === htmlId && row.getAttribute("id") === htmlId, "older host resolves a renamed id");
    htmlId = ""; rowTitle = "legacy";
    nn.check(!row.id && row.getAttribute("title") === "legacy0", "older host resolves a removed id");
    indexed = true; htmlId = "r0"; rowTitle = "revised";
    nn.check(row.getAttribute("title") === "revised0", "native patch restored");
    first = -800; count = 1;
    var other = d.querySelector("p");
    rowTitle = "selector";
    nn.check(other.getAttribute("title") === "selector0", "held selector works before any ID lookup");
    nn.check(other !== row && d.getElementById("r0") === other, "selector first on another screen");
    nn.check(row.__nnNode === -31 && other.__nnNode === -800, "old handle does not follow a reused HTML id");
    rowTitle = "next";
    nn.check(other.getAttribute("title") === "next0", "selector-first handle refreshes after an ID lookup");
    nn.check(row.getAttribute("title") === "revised0", "a hidden handle must not read another page's attributes");
    first = -31;
    nn.check(d.getElementById("r0") === row, "Back finds the original object");
    stable = false;
    var lazy = d.getElementById("r0");
    first = -901;
    nn.check(lazy.__nnNode === -901 && lazy.__nnDomId === "r0", "older hosts and recycled server rows resolve IDs again");
  } }
];
// Finalization callbacks can be delayed by the host. A long feed must also shed dead entries
// during subsequent queries. Allow multiple turns and substantial slack for the collector.
var originalRow;
for (var batch = 0; batch < 32; batch++) __scenario.push({
  name: "query another page", run: function () {
    stable = true; first -= 1000; count = 600;
    var list = __nnDocument.querySelectorAll(".row");
    if (!originalRow) originalRow = list[0];
    nn.gc();
  }
});
__scenario.push({ name: "retained handles", run: function () {
  nn.gc();
  var refs = nn.heap().types.WeakRef || 0;
  nn.check(refs < 12000, "weak handle count after 19200 fresh rows: " + refs);
  first = -1901;
  nn.check(__nnDocument.querySelector(".row") === originalRow, "keeps the handle the caller still owns");
} });
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

test('layout effects skip absent style removals and unchanged React strings, but restore overrides', async () => {
  const { domMembers, reconcileJsProps } = await import('../../runtime/dom-element.js' as string);
  const sent: unknown[] = [];
  const props = { style: { width: '12px', height: 7 } };
  const el = Object.defineProperties({ props }, domMembers({}, () => {},
    (_el: unknown, style: unknown) => sent.push(style))) as { props: typeof props; style: CSSStyleDeclaration };
  for (let i = 0; i < 76; i++) assert.equal(el.style.removeProperty('--size-' + i), '');
  el.style.width = '12px';
  el.style.marginTop = '';
  assert.equal(sent.length, 0);
  el.style.width = '16px';
  el.style.width = '12px';
  el.style.width = '12px';
  assert.equal(el.style.removeProperty('width'), '12px');
  assert.equal(el.style.removeProperty('width'), '');
  assert.deepEqual(sent, [{ width: '16px', height: 7 }, { width: '12px', height: 7 }, { height: 7 }]);
  const next = { style: { width: '14px', height: 7 } };
  assert.deepEqual(reconcileJsProps(el, props, next, { ...next }), next);
  el.props = next;
  el.style.width = '14px';
  assert.equal(sent.length, 3);
});
