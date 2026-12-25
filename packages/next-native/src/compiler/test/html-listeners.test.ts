// <html>'s own event listeners in islands (ui-sdk-resizable-native): document-lite's `documentElement` takes
// addEventListener / removeEventListener / dispatchEvent, as @ui-sdk/core's Resizable needs (`listen(el.ownerDocument)`:
// `doc.documentElement.addEventListener("pointerleave", …)` threw "undefined is not a function" in every
// ResizableHandle on iOS and Android). A native UI event reaches them on its path between <body> and the document, as in
// Chrome: window capture, document capture, <html> capture, the element path, <html> bubbling, document bubbling, window
// bubbling; native learns their types (documentEvents), a non-passive touchmove one included; touchstart / touchmove
// ones are passive by default (Chrome's intervention covers <html>). The islands build keeps such a module native (the
// DOM scan counts these members as document-lite's). In JavaScriptCore against the harness's fake native tree. Run:
// node --experimental-strip-types --no-warnings --test src/compiler/test/html-listeners.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-html-listeners-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// @ui-sdk/core's resizable-handles.js shape: the document reached through the element (`el.ownerDocument`, passed to a
// function), a direct `document.documentElement` use beside it
const ISLAND = `"use client";
import { useEffect, useRef } from "react";
function listen(doc, log) {
  const tag = (where) => (e) => log.push(where + ":" + e.type + ":" + e.eventPhase + ":" + (e.currentTarget === doc.documentElement ? "html" : e.currentTarget === doc ? "doc" : e.currentTarget === window ? "win" : "?"));
  window.addEventListener("pointerdown", tag("win-c"), true);
  window.addEventListener("pointerdown", tag("win"));
  doc.addEventListener("pointerdown", tag("doc-c"), true);
  doc.addEventListener("pointerdown", tag("doc"));
  doc.documentElement.addEventListener("pointerdown", tag("html-c"), true);
  doc.documentElement.addEventListener("pointerdown", tag("html"));
  doc.documentElement.addEventListener("pointerleave", tag("html"));
}
export default function Handle() {
  const ref = useRef(null);
  useEffect(() => {
    const log = (globalThis.__hlog = []), el = ref.current;
    listen(el.ownerDocument, log);
    el.addEventListener("pointerdown", (e) => log.push("el:" + e.type + ":" + e.eventPhase));
    document.documentElement.addEventListener("pointerleave", () => log.push("direct"));
    globalThis.__html = document.documentElement;
  }, []);
  return <div ref={ref} role="separator" style={{ touchAction: "none" }}>handle</div>;
}
`;

const SCENARIO = `
function path(rootId, id) {
  var out = [];
  (function walk(n, up) { if (n.id === id) { out = [n].concat(up); return true; } return (n.children || []).some(function (c) { return walk(c, [n].concat(up)); }); })(nn.tree(rootId), []);
  return out;
}
var serial = 900;
function handle() { return nn.find(-1, function (n) { return n.tag === "div"; }); }
// what NNDocument.dispatch does: the element path, then native's last call for the document (id 0)
function fire(name, payload) {
  var id = handle().id, chain = path(-1, id).map(function (n) { return n.id; });
  var shared = Object.assign({ $nnTarget: id, $nnEvent: ++serial, $nnPath: chain }, payload), result = 0;
  path(-1, id).forEach(function (n) { if (n.props && (n.props.$events || []).indexOf(name) >= 0) { var r = __nnDispatch(n.id, name, JSON.stringify(shared)); result |= r; if (r & 4) shared.$nnPrevented = true; } });
  return result | __nnDispatch(0, name, JSON.stringify(shared));
}
var docEvents = [], formOp = __nn.formOp;
__nn.formOp = function (op, id, arg) { if (op === "documentEvents") { docEvents = JSON.parse(arg); return ""; } return formOp(op, id, arg); };
var at = { x: 10, y: 20, clientX: 10, clientY: 20, buttons: 1 };
globalThis.__scenario = [
  { name: "mount: listening on <html> does not throw", run: function () { __nnMountIsland(-1, "[project]/app/handle.tsx", "default", "{}", 1); nn.check(Array.isArray(globalThis.__hlog), "effect ran"); } },
  { name: "a pointerdown reaches <html> between the document and the element, both phases (Chrome's order)", run: function () {
    __hlog.length = 0;
    fire("onPointerDown", at);
    var want = ["win-c:pointerdown:1:win", "doc-c:pointerdown:1:doc", "html-c:pointerdown:1:html", "el:pointerdown:2",
      "html:pointerdown:3:html", "doc:pointerdown:3:doc", "win:pointerdown:3:win"];
    nn.check(JSON.stringify(__hlog) === JSON.stringify(want), JSON.stringify(__hlog));
  } },
  { name: "stopPropagation at <html> keeps the document's and the window's bubbling listeners from it", run: function () {
    __hlog.length = 0;
    var stop = function (e) { e.stopPropagation(); };
    __html.addEventListener("pointerdown", stop);
    fire("onPointerDown", at);
    __html.removeEventListener("pointerdown", stop);
    nn.check(__hlog.slice(-1)[0] === "html:pointerdown:3:html" && __hlog.indexOf("doc:pointerdown:3:doc") < 0, JSON.stringify(__hlog));
  } },
  { name: "native learns <html>'s types; a non-passive touchmove listener there waits for the first touchmove", run: function () {
    var f = function (e) { e.preventDefault(); };
    __html.addEventListener("touchmove", f); // passive by default (Chrome's intervention): no wait
    nn.check(docEvents.indexOf("onTouchMove") >= 0 && docEvents.indexOf("onTouchMoveActive") < 0, "passive " + JSON.stringify(docEvents));
    __html.removeEventListener("touchmove", f);
    nn.check(docEvents.indexOf("onTouchMove") < 0, "removed " + JSON.stringify(docEvents));
    __html.addEventListener("touchmove", f, { passive: false, capture: true });
    nn.check(docEvents.indexOf("onTouchMoveActive") >= 0, "passive: false " + JSON.stringify(docEvents));
    var r = fire("onTouchMove", at);
    nn.check((r & 4) === 4, "its preventDefault reaches native " + r);
    __html.removeEventListener("touchmove", f, { capture: true });
    nn.check(docEvents.indexOf("onTouchMoveActive") < 0, "removed " + JSON.stringify(docEvents));
  } },
  { name: "dispatchEvent on <html>: its listeners, then the document's and the window's", run: function () {
    var log = [], h = function (e) { log.push((e.currentTarget === __html ? "html" : e.currentTarget === __nnDocument ? "doc" : "win") + ":" + e.eventPhase + ":" + (e.target === __html)); };
    __html.addEventListener("pointerdown", h); __nnDocument.addEventListener("pointerdown", h); window.addEventListener("pointerdown", h);
    var ok = __html.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
    nn.check(JSON.stringify(log) === JSON.stringify(["html:2:true", "doc:3:true", "win:3:true"]) && ok === true, JSON.stringify(log) + " " + ok);
    __html.removeEventListener("pointerdown", h); __nnDocument.removeEventListener("pointerdown", h); window.removeEventListener("pointerdown", h);
    var threw = ""; try { __html.dispatchEvent({ type: "x" }); } catch (e) { threw = e.name; }
    nn.check(threw === "TypeError", "not an Event: " + threw);
  } },
];
`;

test('<html> takes event listeners natively, on the path between <body> and the document (ui-sdk-resizable-native)', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/handle.tsx'), ISLAND);
  fs.writeFileSync(path.join(dir, 'scenario.js'), SCENARIO);
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], '<html> listeners keep the island native');
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});
