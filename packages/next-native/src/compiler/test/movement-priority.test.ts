// React DOM 19.3.1 in Chromium 159 delivers the move handlers synchronously.
// In one task, seven moves produced one subsequent commit. A click between
// moves committed the preceding updates and the click together.
// In a separate task, a DOM touchend capture listener updated before
// the next queued microtask, with or without a React handler on the path.
// A touchmove capture listener updated after that microtask.
// With an ordinary update pending at click or touchend, the first
// layout effect observed both updates. An explicit transition waited.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const island = `"use client";
import { startTransition, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
export default function Movements() {
  const [moves, setMoves] = useState(0);
  const [taps, setTaps] = useState(0);
  const ref = useRef(null);
  useLayoutEffect(() => {
    const node = ref.current;
    globalThis.__queueMove = (transition) => {
      const update = () => setMoves(n => n + 1);
      if (transition) startTransition(update);
      else update();
    };
    function count() { if (globalThis.__domOnly) setTaps(n => n + 1); }
    function countMove() { if (globalThis.__domOnly) setMoves(n => n + 1); }
    document.addEventListener("touchend", count, { capture: true, passive: true });
    document.addEventListener("touchmove", countMove, { capture: true, passive: true });
    node.addEventListener("click", count);
    return () => {
      delete globalThis.__queueMove;
      document.removeEventListener("touchend", count, true);
      document.removeEventListener("touchmove", countMove, true);
      node.removeEventListener("click", count);
    };
  }, []);
  useLayoutEffect(() => { globalThis.__commits.push([moves, taps].join("/")); });
  function move(e) {
    if (globalThis.__domOnly) return;
    globalThis.__moves.push(e.type);
    if (globalThis.__forceMove) flushSync(() => setMoves(n => n + 1));
    else setMoves(n => n + 1);
    if (e.type === "pointermove") e.preventDefault();
  }
  function tap(e) {
    if (globalThis.__domOnly) return;
    setTaps(n => n + 1);
    e.preventDefault();
  }
  return <div ref={ref} onScroll={move} onPointerMove={move} onTouchMove={move} onMouseMove={move}
    onWheel={move} onDrag={move} onClick={tap} onPointerUp={tap} onTouchEnd={tap}>{moves}/{taps}</div>;
}`;

const scenario = `
globalThis.__moves = [];
globalThis.__commits = [];
var serial = 0;
function fire(name) {
  var node = nn.find(-1, n => n.tag === "div");
  nn.check(node.props.$events.includes(name), "listens for " + name);
  return __nnDispatch(node.id, name, JSON.stringify({ $nnTarget: node.id, $nnEvent: ++serial, cancelable: true })) & 4;
}
function checkCommits(expected) {
  nn.check(__commits.join(",") === expected, "commits " + __commits + " expected " + expected);
}
globalThis.__scenario = [
  { name: "mount", run() { __nnMountIsland(-1, "[project]/app/moves.tsx", "default", "{}", 1); } },
  { name: "deliver every move before returning to native", run() {
    nn.check(nn.text(-1) === "0/0", "initial counts");
    __commits.length = 0; // Strict Mode repeats the mount effect in development.
    fire("onScroll");
    fire("onScroll");
    nn.check(fire("onPointerMove") === 4, "preventDefault returns synchronously");
    fire("onTouchMove");
    fire("onMouseMove");
    fire("onWheel");
    fire("onDrag");
    nn.check(__moves.join(",") === "scroll,scroll,pointermove,touchmove,mousemove,wheel,drag", "events " + __moves);
    checkCommits("");
  } },
  { name: "the next discrete event commits all earlier moves", run() {
    checkCommits("7/0");
    fire("onScroll");
    fire("onScroll");
    checkCommits("7/0");
    nn.check(fire("onClick") === 4, "click prevented");
    checkCommits("7/0,9/1");
    fire("onPointerMove");
    checkCommits("7/0,9/1");
    fire("onPointerUp");
    fire("onTouchMove");
    checkCommits("7/0,9/1,10/2");
    fire("onTouchEnd");
    checkCommits("7/0,9/1,10/2,11/3");
  } },
  { name: "an explicit flush applies to that update alone", run() {
    nn.check(nn.text(-1) === "11/3", nn.text(-1));
    __commits.length = 0;
    globalThis.__forceMove = true;
    fire("onScroll");
    globalThis.__forceMove = false;
    fire("onScroll");
    checkCommits("12/3");
  } },
  { name: "the ordinary scroll follows later", run() { checkCommits("12/3,13/3"); } },
  { name: "a document capture listener can replace a control before the next tap", run() {
    globalThis.__domOnly = true;
    __commits.length = 0;
    var node = nn.find(-1, n => n.tag === "div");
    var payload = JSON.stringify({ $nnTarget: node.id, $nnEvent: ++serial, cancelable: false });
    __nnDispatch(node.id, "onTouchEnd", payload);
    checkCommits("13/4");
    __nnDispatch(0, "onTouchEnd", payload);
    checkCommits("13/4");
    fire("onClick");
    checkCommits("13/4,13/5");
    fire("onTouchMove");
    checkCommits("13/4,13/5");
  } },
  { name: "the capture listener's movement update can wait", run() {
    checkCommits("13/4,13/5,14/5");
  } },
  { name: "a press during scroll must not reveal stale state", run() {
    __commits.length = 0;
    globalThis.__nnScrolls = true;
    try {
      __queueMove(false);
      fire("onClick");
      checkCommits("15/6");
      __queueMove(false);
      fire("onTouchEnd");
      checkCommits("15/6,16/7");
      __queueMove(true);
      fire("onClick");
      checkCommits("15/6,16/7,16/8");
    } finally { delete globalThis.__nnScrolls; }
  } },
  { name: "the transition follows the press", run() {
    checkCommits("15/6,16/7,16/8,17/8");
  } },
];`;

for (const platform of ['ios', 'android'] as const) {
  for (const mode of ['release', 'dev'] as const) {
    test(`movement updates can share a render while cancellation and taps stay synchronous (${platform}, ${mode})`, async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-movement-priority-'));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      fs.symlinkSync(fileURLToPath(new URL('../../../../../node_modules', import.meta.url)), path.join(dir, 'node_modules'));
      fs.mkdirSync(path.join(dir, 'app'));
      fs.writeFileSync(path.join(dir, 'app/moves.tsx'), island);
      fs.writeFileSync(path.join(dir, 'scenario.js'), scenario);
      const outFile = path.join(dir, 'out/islands.js');
      const result = await buildIslands({ projectDir: dir, outFile, platform, mode });
      assert.ok(result.ok, result.error);
      assert.deepEqual(result.web, []);
      const run = runScenario(outFile, path.join(dir, 'scenario.js'));
      assert.ok(run.ok, run.output);
    });
  }
}
