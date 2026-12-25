// A finger's touch events in islands (wad-touch-events-native): native sends touchstart / touchmove / touchend /
// touchcancel after the pointer events (NNDocument.pointer), dom-element.js builds them as Chrome 157 on Android
// dispatches them (TouchEvent, a UIEvent; one Touch, identifier 0, targeted where it began; touchend: no touches, the
// lifted one changed), React's onTouchStart / onTouchMove are passive (their preventDefault reaches nothing), a
// listener's preventDefault on touchstart / touchend reaches native (no tap: no mouse events, no click), a scroll's
// touchmoves and touchend (after pointercancel; no touchcancel) are uncancelable, and the feature
// tests libraries use answer as Chrome on Android; document / window listeners get them (touchstart / touchmove passive
// by default there, Chrome's intervention) (-*.txt). In
// JavaScriptCore against the harness's fake native tree. Run: node --experimental-strip-types --no-warnings --test
// src/compiler/test/touch-events.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-touch-events-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const ISLAND = `"use client";
import { useEffect, useRef } from "react";
const str = (o) => Object.prototype.toString.call(o).slice(8, -1);
export default function Touches() {
  const box = useRef(null), plain = useRef(null);
  useEffect(() => {
    const log = (globalThis.__tlog = []), el = box.current;
    for (const t of ["pointerdown", "pointermove", "pointerup", "pointercancel", "touchstart", "touchmove", "touchend", "touchcancel"]) {
      el.addEventListener(t, (e) => {
        const c = e.changedTouches && e.changedTouches[0];
        log.push(e.type + (c ? " " + [str(e), e instanceof UIEvent, e instanceof MouseEvent, e.touches.length + "/" + e.targetTouches.length + "/" + e.changedTouches.length,
          c.identifier, c.target === el, c.clientX + "," + c.clientY, c.pageY, c.screenX, c.force, e.cancelable, str(e.touches), str(c),
          e.touches.length === 0 || e.touches.item(0) === e.touches[0], e.view === window].join(" ") : ""));
        if (globalThis.__prevent === e.type) e.preventDefault();
      }, { passive: false });
    }
    plain.current.addEventListener("touchmove", () => {}, { passive: true }); // passive: no wait for it (juno-gap-long-press-drag)
    const g = globalThis;
    let ctor;
    try {
      const t = new Touch({ identifier: 7, target: el, clientX: 3, clientY: 4 });
      const e = new TouchEvent("touchstart", { touches: [t], changedTouches: [t], bubbles: true, cancelable: true });
      ctor = "ctor id=" + t.identifier + " x=" + t.clientX + " page=" + t.pageX + " force=" + t.force + " n=" + e.touches.length + "/" + e.targetTouches.length + "/" + e.changedTouches.length
        + " cls=" + str(e) + "/" + str(e.touches) + " mouse=" + (e instanceof MouseEvent) + " ui=" + (e instanceof UIEvent);
    } catch (err) { ctor = "ctor threw " + err.name; }
    let missing = "", illegal = "";
    try { new Touch({ target: el }); } catch (err) { missing = err.name; }
    try { new TouchList(); } catch (err) { illegal = err.name; }
    g.__features = ["features ontouchstart=" + ("ontouchstart" in window) + " docEl=" + ("ontouchstart" in document.documentElement)
      + " TouchEvent=" + typeof g.TouchEvent + " Touch=" + typeof g.Touch + " TouchList=" + typeof g.TouchList + " maxTouchPoints=" + navigator.maxTouchPoints, ctor, missing + "/" + illegal];
  }, []);
  const r = (e) => { e.preventDefault(); globalThis.__tlog.push("R:" + e.type + " " + e.touches.length + " " + e.isDefaultPrevented() + " " + e.nativeEvent.defaultPrevented + " " + (e.nativeEvent instanceof TouchEvent)); };
  return <><div ref={box} onTouchStart={r} onTouchMove={r} onTouchEnd={(e) => globalThis.__tlog.push("R:touchend " + e.changedTouches[0].identifier)}>box</div>
    <p ref={plain} onTouchCancel={() => globalThis.__tlog.push("R:touchcancel")}>plain</p></>;
}
`;

const SCENARIO = `
function path(rootId, id) {
  var out = [];
  (function walk(n, up) { if (n.id === id) { out = [n].concat(up); return true; } return (n.children || []).some(function (c) { return walk(c, [n].concat(up)); }); })(nn.tree(rootId), []);
  return out;
}
var serial = 900;
function fire(rootId, id, name, payload) { // what NNDocument.dispatch does: bubbling to elements whose $events name it
  var shared = Object.assign({ $nnTarget: id, $nnEvent: ++serial }, payload || {}), result = 0;
  path(rootId, id).forEach(function (n) {
    if (result & 2 || (n.props && (n.props.$events || []).indexOf(name) < 0)) return;
    var r = __nnDispatch(n.id, name, JSON.stringify(shared)); result |= r; if (r & 4) shared.$nnPrevented = true;
  });
  return result;
}
function box() { return nn.find(-1, function (n) { return n.tag === "div"; }); }
var at = { x: 10, y: 20, clientX: 10, clientY: 20 };
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/touches.tsx", "default", "{}", 1); } },
  { name: "native sends the touch events listened to", run: function () {
    var ev = box().props.$events;
    ["onTouchStart", "onTouchMove", "onTouchEnd", "onTouchCancel", "onPointerDown"].forEach(function (k) { nn.check(ev.indexOf(k) >= 0, k + " " + JSON.stringify(ev)); });
  } },
  { name: "a touchmove listener that may cancel it is marked for native (it waits for the first touchmove before a pan)", run: function () {
    nn.check(box().props.$events.indexOf("onTouchMoveActive") >= 0, "box (passive: false) " + JSON.stringify(box().props.$events));
    var p = nn.find(-1, function (n) { return n.tag === "p"; });
    nn.check(p.props.$events.indexOf("onTouchMove") >= 0 && p.props.$events.indexOf("onTouchMoveActive") < 0, "plain (passive: true) " + JSON.stringify(p.props.$events));
    var docEvents = null, formOp = __nn.formOp;
    __nn.formOp = function (op, id, arg) { if (op === "documentEvents") { docEvents = JSON.parse(arg); return ""; } return formOp(op, id, arg); };
    var f = function () {};
    window.addEventListener("touchmove", f); // the window's: passive by default (Chrome's intervention)
    nn.check(docEvents && docEvents.indexOf("onTouchMove") >= 0 && docEvents.indexOf("onTouchMoveActive") < 0, "window passive " + JSON.stringify(docEvents));
    window.addEventListener("touchmove", f, { passive: false, capture: true }); // react-beautiful-dnd's
    nn.check(docEvents.indexOf("onTouchMoveActive") >= 0, "window passive: false " + JSON.stringify(docEvents));
    window.removeEventListener("touchmove", f, { capture: true });
    window.removeEventListener("touchmove", f);
    nn.check(docEvents.indexOf("onTouchMoveActive") < 0, "removed " + JSON.stringify(docEvents));
    __nn.formOp = formOp;
  } },
  { name: "feature tests as Chrome 157 on Android", run: function () {
    var f = globalThis.__features;
    nn.check(f[0] === "features ontouchstart=true docEl=true TouchEvent=function Touch=function TouchList=function maxTouchPoints=5", f[0]);
    nn.check(f[1] === "ctor id=7 x=3 page=0 force=0 n=1/0/1 cls=TouchEvent/TouchList mouse=false ui=true", f[1]);
    nn.check(f[2] === "TypeError/TypeError", f[2]);
  } },
  { name: "a tap: touchstart after pointerdown, touchend after pointerup; React's touchstart is passive", run: function () {
    __tlog.length = 0;
    var id = box().id;
    fire(-1, id, "onPointerDown", Object.assign({ buttons: 1 }, at));
    var rs = fire(-1, id, "onTouchStart", Object.assign({ buttons: 1 }, at));
    fire(-1, id, "onPointerUp", Object.assign({ buttons: 0 }, at));
    var re = fire(-1, id, "onTouchEnd", Object.assign({ buttons: 0 }, at));
    nn.check(!(rs & 4) && !(re & 4), "nothing prevented " + rs + " " + re);
    var want = ["pointerdown", "touchstart TouchEvent true false 1/1/1 0 true 10,20 20 10 0 true TouchList Touch true true", "R:touchstart 1 true false true",
      "pointerup", "touchend TouchEvent true false 0/0/1 0 true 10,20 20 10 0 true TouchList Touch true true", "R:touchend 0"];
    nn.check(JSON.stringify(__tlog) === JSON.stringify(want), JSON.stringify(__tlog));
  } },
  { name: "a drag past the slop: touchmove (React's passive too)", run: function () {
    __tlog.length = 0;
    var id = box().id;
    fire(-1, id, "onPointerDown", Object.assign({ buttons: 1 }, at));
    fire(-1, id, "onTouchStart", Object.assign({ buttons: 1 }, at));
    fire(-1, id, "onPointerMove", { buttons: 1, x: 40, y: 20, clientX: 40, clientY: 20 });
    var rm = fire(-1, id, "onTouchMove", { buttons: 1, x: 40, y: 20, clientX: 40, clientY: 20 });
    nn.check(!(rm & 4), "touchmove not prevented by React " + rm);
    nn.check(__tlog[4] === "touchmove TouchEvent true false 1/1/1 0 true 40,20 20 40 0 true TouchList Touch true true", JSON.stringify(__tlog));
    nn.check(__tlog[5] === "R:touchmove 1 true false true", JSON.stringify(__tlog));
    fire(-1, id, "onPointerCancel", at);
    var rc = fire(-1, id, "onTouchCancel", at);
    nn.check(__tlog[__tlog.length - 1] === "touchcancel TouchEvent true false 0/0/1 0 true 10,20 20 10 0 false TouchList Touch true true", JSON.stringify(__tlog));
    nn.check(!(rc & 4), "touchcancel cannot be prevented " + rc);
  } },
  { name: "a touch the page takes for a scroll: pointercancel, then uncancelable touchmoves and touchend at the lift (no touchcancel)", run: function () {
    __tlog.length = 0;
    var id = box().id, lift = { x: 10, y: -300, clientX: 10, clientY: -300 };
    fire(-1, id, "onPointerDown", Object.assign({ buttons: 1 }, at));
    fire(-1, id, "onTouchStart", Object.assign({ buttons: 1 }, at));
    ["onPointerCancel", "onPointerOut", "onPointerLeave"].forEach(function (n) { fire(-1, id, n, at); });
    globalThis.__prevent = "touchmove";
    var rm = fire(-1, id, "onTouchMove", { buttons: 1, x: 10, y: -20, clientX: 10, clientY: -20, cancelable: false });
    globalThis.__prevent = "touchend";
    var re = fire(-1, id, "onTouchEnd", Object.assign({ buttons: 0, cancelable: false }, lift));
    globalThis.__prevent = null;
    nn.check(!(rm & 4) && !(re & 4), "a scroll's touchmove / touchend cannot be prevented " + rm + " " + re);
    nn.check(__tlog[3] === "pointercancel" && __tlog[4] === "touchmove TouchEvent true false 1/1/1 0 true 10,-20 -20 10 0 false TouchList Touch true true", JSON.stringify(__tlog));
    nn.check(__tlog[6] === "touchend TouchEvent true false 0/0/1 0 true 10,-300 -300 10 0 false TouchList Touch true true", JSON.stringify(__tlog));
    nn.check(__tlog[7] === "R:touchend 0" && __tlog.length === 8, JSON.stringify(__tlog));
  } },
  { name: "a touch's page coordinates use one fresh scroll position per move", run: function () {
    var id = box().id, formOp = __nn.formOp, reads = 0, first, touches = [];
    function sample(e) { touches.push(e.changedTouches[0]); }
    window.addEventListener("touchmove", sample, true);
    __nn.formOp = function (op, id, arg) {
      if (op !== "page") return formOp(op, id, arg);
      reads++;
      return JSON.stringify({ x: reads * 100, y: reads * 10 });
    };
    try {
      fire(-1, id, "onTouchMove", at);
      first = reads;
      fire(-1, id, "onTouchMove", Object.assign({ cancelable: false }, at));
    } finally {
      __nn.formOp = formOp;
      window.removeEventListener("touchmove", sample, true);
    }
    var positions = touches.map(function (t) { return t.pageX + "," + t.pageY; }).join("|");
    nn.check(first === 1 && reads === 2 && positions === "110,30|210,40", "page reads per move " + first + "," + (reads - first) + " at " + positions);
  } },
  { name: "a listener's preventDefault on touchstart / touchend reaches native", run: function () {
    var id = box().id;
    globalThis.__prevent = "touchstart";
    fire(-1, id, "onPointerDown", Object.assign({ buttons: 1 }, at));
    nn.check((fire(-1, id, "onTouchStart", Object.assign({ buttons: 1 }, at)) & 4) === 4, "touchstart prevented");
    globalThis.__prevent = "touchend";
    nn.check((fire(-1, id, "onTouchEnd", at) & 4) === 4, "touchend prevented");
    globalThis.__prevent = null;
  } },
  { name: "document / window listeners: native learns the touch types; touchstart passive by default (Chrome)", run: function () {
    var docEvents = [], formOp = __nn.formOp;
    __nn.formOp = function (op, id, arg) { if (op === "documentEvents") { docEvents = JSON.parse(arg); return ""; } return formOp(op, id, arg); };
    var log = globalThis.__dlog = [];
    __nnDocument.addEventListener("touchstart", function (e) { e.preventDefault(); log.push("doc:" + e.type + ":" + e.defaultPrevented + ":" + (e.target && e.target.localName)); });
    window.addEventListener("touchend", function (e) { log.push("win:" + e.type + ":" + e.changedTouches.length); e.preventDefault(); });
    __nnDocument.addEventListener("touchmove", function (e) { e.preventDefault(); log.push("doc:" + e.type + ":" + e.defaultPrevented); }, { passive: false });
    ["onTouchStart", "onTouchEnd", "onTouchMove"].forEach(function (k) { nn.check(docEvents.indexOf(k) >= 0, k + " " + JSON.stringify(docEvents)); });
    var id = box().id, chain = path(-1, id).map(function (n) { return n.id; });
    function docFire(name, payload) { // the element path, then native's last call for the document (id 0)
      var shared = Object.assign({ $nnTarget: id, $nnEvent: ++serial, $nnPath: chain }, payload), result = 0;
      path(-1, id).forEach(function (n) { if (n.props && (n.props.$events || []).indexOf(name) >= 0) { var r = __nnDispatch(n.id, name, JSON.stringify(shared)); result |= r; if (r & 4) shared.$nnPrevented = true; } });
      return result | __nnDispatch(0, name, JSON.stringify(shared));
    }
    var rs = docFire("onTouchStart", Object.assign({ buttons: 1 }, at)), rm = docFire("onTouchMove", Object.assign({ buttons: 1 }, at)), re = docFire("onTouchEnd", at);
    nn.check(JSON.stringify(log) === JSON.stringify(["doc:touchstart:false:div", "doc:touchmove:true", "win:touchend:1"]), JSON.stringify(log));
    nn.check(!(rs & 4) && (rm & 4) && (re & 4), "passive touchstart, touchmove / touchend prevented: " + [rs, rm, re]);
  } },
  { name: "React's onTouchCancel on an element without DOM listeners", run: function () {
    __tlog.length = 0;
    var p = nn.find(-1, function (n) { return n.tag === "p"; });
    nn.check(p.props.$events.indexOf("onTouchCancel") >= 0, JSON.stringify(p.props.$events));
    fire(-1, p.id, "onTouchCancel", at);
    nn.check(JSON.stringify(__tlog) === JSON.stringify(["R:touchcancel"]), JSON.stringify(__tlog));
  } },
];
`;

test('native touches arrive as Chrome 157 on Android dispatches them (TouchEvent, Touch, TouchList, feature tests)', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/touches.tsx'), ISLAND);
  fs.writeFileSync(path.join(dir, 'scenario.js'), SCENARIO);
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'touch feature tests and listeners keep the island native');
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});
