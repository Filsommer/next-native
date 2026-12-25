// <body>'s own event listeners in islands (client-first-frame): Vela's company-code form (app/_landing.tsx) listens for
// Enter with `document.body.addEventListener("keydown", …)` in an effect. document-lite's <body> lacked the member, so
// the DOM scan made the whole form a web island: the landing's card drew its logo, then grew when the WebView came, a
// second or more later. Now <body> takes addEventListener / removeEventListener / dispatchEvent like <html>
// (html-listeners.test.ts), on every event's path between <html> and the target, as in Chrome: window capture, document
// capture, <html> capture, <body> capture, the element path, <body> bubbling, <html> bubbling, document bubbling, window
// bubbling; native learns their types (documentEvents). In JavaScriptCore against the harness's fake native tree. Run:
// node --experimental-strip-types --no-warnings --test src/compiler/test/body-listeners.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-body-listeners-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// Vela's shape: the handler added and removed in an effect, Enter submits; no other `document.body` in the module (the
// release build's rewrite skipped such a module: a bare `document` there reads the throwing __nnNoDocument, and Vela's
// form failed after it was shown, rendering nothing)
const ISLAND = `"use client";
import { useEffect, useState } from "react";
export default function Landing() {
  const [code, setCode] = useState("");
  useEffect(() => {
    const log = (globalThis.__blog = []);
    const tag = (where) => (e) => log.push(where + ":" + e.type + ":" + e.eventPhase);
    window.addEventListener("keydown", tag("win-c"), true);
    window.addEventListener("keydown", tag("win"));
    document.addEventListener("keydown", tag("doc-c"), true);
    document.addEventListener("keydown", tag("doc"));
    document.documentElement.addEventListener("keydown", tag("html-c"), true);
    document.documentElement.addEventListener("keydown", tag("html"));
    document.body.addEventListener("keydown", tag("body-c"), true);
    const handleKeyDown = (e) => { log.push("body:" + e.type + ":" + e.eventPhase); if (e.key === "Enter") globalThis.__submitted = true; };
    document.body.addEventListener("keydown", handleKeyDown);
    globalThis.__off = () => document.body.removeEventListener("keydown", handleKeyDown);
  }, []);
  return <input name="code" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={() => globalThis.__blog.push("el:keydown:2")} />;
}
`;

const SCENARIO = `
function path(rootId, id) {
  var out = [];
  (function walk(n, up) { if (n.id === id) { out = [n].concat(up); return true; } return (n.children || []).some(function (c) { return walk(c, [n].concat(up)); }); })(nn.tree(rootId), []);
  return out;
}
var serial = 900;
function field() { return nn.find(-1, function (n) { return n.tag === "input"; }); }
// what NNDocument.dispatch does: the element path, then native's last call for the document (id 0)
function fire(name, payload) {
  var id = field().id, chain = path(-1, id).map(function (n) { return n.id; });
  var shared = Object.assign({ $nnTarget: id, $nnEvent: ++serial, $nnPath: chain }, payload), result = 0;
  path(-1, id).forEach(function (n) { if (n.props && (n.props.$events || []).indexOf(name) >= 0) { var r = __nnDispatch(n.id, name, JSON.stringify(shared)); result |= r; if (r & 4) shared.$nnPrevented = true; } });
  return result | __nnDispatch(0, name, JSON.stringify(shared));
}
var docEvents = [], formOp = __nn.formOp;
__nn.formOp = function (op, id, arg) { if (op === "documentEvents") { docEvents = JSON.parse(arg); return ""; } return formOp(op, id, arg); };
globalThis.__scenario = [
  { name: "mount: listening on <body> does not throw; native learns its type", run: function () {
    __nnMountIsland(-1, "[project]/app/landing.tsx", "default", "{}", 1);
    nn.check(Array.isArray(globalThis.__blog), "effect ran");
    nn.check(docEvents.indexOf("onKeyDown") >= 0, JSON.stringify(docEvents));
  } },
  { name: "a field's Enter reaches <body> between <html> and the field, both phases (Chrome's order)", run: function () {
    __blog.length = 0;
    fire("onKeyDown", { key: "Enter", code: "Enter" });
    var want = ["win-c:keydown:1", "doc-c:keydown:1", "html-c:keydown:1", "body-c:keydown:1", "el:keydown:2",
      "body:keydown:3", "html:keydown:3", "doc:keydown:3", "win:keydown:3"];
    nn.check(JSON.stringify(__blog) === JSON.stringify(want), JSON.stringify(__blog));
    nn.check(globalThis.__submitted === true, "the handler saw Enter");
  } },
  { name: "removeEventListener on <body>: gone", run: function () {
    __off(); __blog.length = 0;
    fire("onKeyDown", { key: "a", code: "KeyA" });
    nn.check(__blog.join(",").indexOf("body:") < 0, JSON.stringify(__blog));
  } },
  { name: "dispatchEvent on <body>: its listeners, then <html>'s, the document's and the window's", run: function () {
    var log = [], b = __nnDocument.body, h = function (e) { log.push((e.currentTarget === b ? "body" : e.currentTarget === __nnDocument.documentElement ? "html" : e.currentTarget === __nnDocument ? "doc" : "win") + ":" + e.eventPhase + ":" + (e.target === b)); };
    // (a UI event type: the document passes other types' listeners to the window)
    b.addEventListener("pointerdown", h); __nnDocument.documentElement.addEventListener("pointerdown", h); __nnDocument.addEventListener("pointerdown", h); window.addEventListener("pointerdown", h);
    var ok = b.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
    nn.check(JSON.stringify(log) === JSON.stringify(["body:2:true", "html:3:true", "doc:3:true", "win:3:true"]) && ok === true, JSON.stringify(log) + " " + ok);
    var threw = ""; try { b.dispatchEvent({ type: "x" }); } catch (e) { threw = e.name; }
    nn.check(threw === "TypeError", "not an Event: " + threw);
  } },
];
`;

test('<body> takes event listeners natively, on the path between <html> and the target (client-first-frame: Vela\'s landing)', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/landing.tsx'), ISLAND);
  fs.writeFileSync(path.join(dir, 'scenario.js'), SCENARIO);
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], '<body> listeners keep the island native');
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// client-first-frame-fix: a name bound to <body> that the minifier inlines. The scan reads the source
// (`const b = document.body`: a DOM use), then the rendered code again, where `b.addEventListener(…)` became
// `__nnNoDocument.body.addEventListener(…)` and read as document-lite's <body>: the island was native, but the rewrite to
// __nnDocument had run on the source form, so its effect read the throwing __nnNoDocument and the island failed after it
// was shown, drawing nothing. The source's use stands: a web island, as before client-first-frame.
// (`const d = document; d.title = …` needs nothing: the build writes the binding as __nnDocument.)
for (const effect of ['const b = document.body; b.addEventListener("keydown", h);', 'const b = document.body; b.classList.add("x");']) {
  test(`a name bound to <body> and inlined by the release minifier stays a DOM use: ${effect} (client-first-frame-fix)`, async () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'alias-'));
    fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
    fs.mkdirSync(path.join(dir, 'app'));
    fs.writeFileSync(path.join(dir, 'app/landing.tsx'), `"use client";
import { useEffect } from "react";
export default function Landing() {
  useEffect(() => { const h = () => {}; ${effect} }, []);
  return <input name="code" />;
}
`);
    const outFile = path.join(dir, 'out', 'islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web.map((w) => w.key), ['[project]/app/landing.tsx'], 'a web island (before: native, and it threw once shown)');
  });
}
