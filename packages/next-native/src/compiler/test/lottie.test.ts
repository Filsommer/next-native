// Native Lottie (SPEC §4.9.3): lottie-web and @lottiefiles/dotlottie-web resolve to
// their islands-bundle shims (src/runtime/shims/lottie-web.js, dotlottie-web.js), so a component using them through a
// wrapper (lottie-react, dotlottie-react) stays a native island and drives the element's `lottie` op; the CLI links
// Lottie only into apps that depend on an engine (src/cli/lottie.ts). The engines here are stand-ins with a DOM use
// (the real ones' svg / canvas work): without the shims their importers are web islands.
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/lottie.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';
import { lottieDependency, lottieUse } from '../../cli/lottie.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-lottie-'));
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

const pkg = (name: string, extra: object = {}) => JSON.stringify({ name, version: '1.0.0', type: 'module', main: 'index.js', ...extra });
const ENGINES = {
  'vendor/node_modules/lottie-web/package.json': pkg('lottie-web'),
  'vendor/node_modules/lottie-web/index.js': 'export default { loadAnimation(p) { const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"); p.container.appendChild(svg); return { play() {}, addEventListener() {} }; } };\n',
  'vendor/node_modules/@lottiefiles/dotlottie-web/package.json': pkg('@lottiefiles/dotlottie-web'),
  'vendor/node_modules/@lottiefiles/dotlottie-web/index.js': 'export class DotLottie { constructor(c) { this.ctx = c.canvas.getContext("2d"); } addEventListener() {} }\nexport class DotLottieWorker extends DotLottie {}\n',
  // lottie-react's shape: the container <div ref>, loadAnimation in an effect, listeners on the item
  'vendor/node_modules/lottie-wrap/package.json': pkg('lottie-wrap', { dependencies: { 'lottie-web': '1.0.0' } }),
  'vendor/node_modules/lottie-wrap/index.js': `import { createElement, useEffect, useRef } from "react";
import lottie from "lottie-web";
export default function Lottie(props) {
  const ref = useRef(null);
  const item = useRef(null);
  useEffect(() => {
    const a = lottie.loadAnimation({ container: ref.current, animationData: props.animationData, loop: props.loop, autoplay: true });
    if (props.lottieRef) props.lottieRef.current = a;
    item.current = a;
    return () => a.destroy();
  }, [props.animationData, props.loop]);
  // as lottie-react: the handlers again after every render (an inline handler is a new function each time)
  useEffect(() => {
    const a = item.current;
    const off = props.onLoopComplete ? a.addEventListener("loopComplete", props.onLoopComplete) : null;
    const done = props.onComplete ? a.addEventListener("complete", props.onComplete) : null;
    return () => { off && off(); done && done(); };
  }, [props.onLoopComplete, props.onComplete]);
  return createElement("div", { ref, className: props.className });
}
`,
  // dotlottie-react's shape: a <canvas ref> handed to the constructor
  'vendor/node_modules/dot-wrap/package.json': pkg('dot-wrap', { dependencies: { '@lottiefiles/dotlottie-web': '1.0.0' } }),
  'vendor/node_modules/dot-wrap/index.js': `import { createElement, useCallback, useRef } from "react";
import { DotLottie } from "@lottiefiles/dotlottie-web";
export function DotLottieReact(props) {
  const inst = useRef(null);
  const ref = useCallback((el) => { if (el) { inst.current = new DotLottie({ canvas: el, src: props.src, loop: props.loop, autoplay: props.autoplay }); props.dotLottieRefCallback && props.dotLottieRefCallback(inst.current); } else if (inst.current) inst.current.destroy(); }, []);
  return createElement("div", { style: { width: "100%", height: "100%", lineHeight: 0 } }, createElement("canvas", { ref, style: { width: "100%", height: "100%" } }));
}
`,
};
const APP = {
  'app/anim.tsx': `"use client";
import { useRef, useState } from "react";
import Lottie from "../vendor/node_modules/lottie-wrap";
const data = { v: "5.7.4", w: 100, h: 50, ip: 0, op: 60, fr: 30, layers: [] };
export default function Anim() {
  const ref = useRef(null);
  const [loops, setLoops] = useState(0);
  const [done, setDone] = useState(0);
  return <section>
    <Lottie className="logo" lottieRef={ref} animationData={data} loop onLoopComplete={() => setLoops((n) => n + 1)} />
    <Lottie className="once" animationData={data} loop={false} onComplete={() => setDone((n) => n + 1)} />
    <button onClick={() => ref.current.pause()}>pause</button>
    <button onClick={() => ref.current.playSegments([10, 20], true)}>segment</button>
    <button onClick={() => ref.current.playSegments([[0, 30], [30, 60]], true)}>segments</button>
    <button onClick={() => ref.current.playSegments([40, 50])}>queue</button>
    <button onClick={() => { ref.current.setDirection(-1); }}>reverse</button>
    <p>loops={loops} done={done}</p>
  </section>;
}
`,
  'app/dot.tsx': `"use client";
import { useEffect, useState } from "react";
import { DotLottieReact } from "../vendor/node_modules/dot-wrap";
export default function Dot() {
  const [p, setP] = useState(null);
  const [n, setN] = useState({ load: 0, loop: 0, pause: 0 });
  useEffect(() => { if (!p) return; for (const k of ["load", "loop", "pause"]) p.addEventListener(k, () => setN((s) => ({ ...s, [k]: s[k] + 1 }))); }, [p]);
  return <div><DotLottieReact src="/a.lottie" loop autoplay dotLottieRefCallback={setP} /><button onClick={() => p.pause()}>pause</button><p>load={n.load} loop={n.loop} pause={n.pause} frames={p ? p.totalFrames : "?"}</p></div>;
}
`,
};

const SCENARIO = `
var ops = [];
var formOp = __nn.formOp;
var INFO = { w: 100, h: 50, ip: 0, op: 60, fr: 30, markers: [] };
__nn.formOp = function (op, id, arg) {
  if (op !== "lottie") return formOp(op, id, arg);
  var a = JSON.parse(arg);
  var line = id + " " + a.do;
  if (a.do === "load") line += a.data ? " data fit=" + a.fit : " src=" + a.src + " natural=" + a.natural.join("x");
  if (a.do === "play") line += " " + [a.from, a.to, a.at, a.loops, a.speed, a.events].join(",");
  if (a.do === "seek") line += " " + a.frame;
  ops.push(line);
  if (a.do === "load") return JSON.stringify(a.data ? INFO : { pending: true });
  if (a.do === "pause") return JSON.stringify({ frame: 12 });
  if (a.do === "state") return JSON.stringify({ frame: 12, playing: true });
  return "{}";
};
var take = function () { var o = ops.map(function (l) { return l.replace(/^-?\\d+ /, ""); }); ops = []; return o.join(" | "); };
var host = function (root, cls) { return nn.find(root, function (n) { return n.tag === "div" && n.props.className === cls; }); };
var canvas = function (root) { return nn.find(root, function (n) { return n.tag === "canvas"; }); };
var send = function (node, detail) { __nnDispatch(node.id, "onNnLottie", JSON.stringify({ detail: detail })); };
var button = function (root, label) { return nn.byText(root, label); };
globalThis.__scenario = [
  { name: "mount lottie", run: function () { __nnMountIsland(-1, "[project]/app/anim.tsx", "default", "{}", 1); } },
  { name: "loads the JSON and plays the whole animation natively", run: function () {
    var o = take();
    // (the wrapper adds its loopComplete listener after loadAnimation: native then reports each wrap, from the frame it is at)
    nn.check(o === "load data fit=contain | seek 0 | play 0,60,0,-1,1,false | state | play 0,60,12,-1,1,true | load data fit=contain | seek 0 | play 0,60,0,0,1,true", o);
    var logo = host(-1, "logo");
    nn.check(logo && (logo.props.$events || []).indexOf("onNnLottie") >= 0, "the container listens to the player's events");
  } },
  { name: "loop events count as loopComplete", run: function () { send(host(-1, "logo"), { type: "loop", frame: 0 }); send(host(-1, "logo"), { type: "loop", frame: 0 }); } },
  { name: "…counted, and the handlers added again by the re-renders restart nothing", run: function () { nn.check(nn.text(-1).indexOf("loops=2 done=0") >= 0, nn.text(-1)); var o = take(); nn.check(o === "", "no op: " + o); } },
  { name: "the end of a non-looping animation is complete", run: function () { send(host(-1, "once"), { type: "end", frame: 60 }); } },
  { name: "…shown at its last frame (lottie-web's totalFrames - 1)", run: function () { nn.check(nn.text(-1).indexOf("loops=2 done=1") >= 0, nn.text(-1)); var o = take(); nn.check(o === "seek 59", o); } },
  { name: "pause", run: function () { nn.tap(button(-1, "pause")); var o = take(); nn.check(o === "pause", o); } },
  { name: "playSegments([10, 20], true) plays the segment from its start", run: function () {
    nn.tap(button(-1, "segment"));
    var o = take();
    nn.check(o === "play 10,20,10.001,-1,1,true", o);
  } },
  { name: "playSegments of two while looping: one cycle of the first, then the second (lottie-web takes it at the wrap)", run: function () {
    nn.tap(button(-1, "segments"));
    var o = take();
    nn.check(o === "play 0,30,0.001,0,1,true", o);
    send(host(-1, "logo"), { type: "end", frame: 30 });
    o = take();
    nn.check(o === "play 30,60,30.001,-1,1,true", o);
    nn.check(nn.text(-1).indexOf("loops=2 ") >= 0, "the wrap that takes a segment is no loopComplete: " + nn.text(-1));
  } },
  { name: "playSegments(seg) queued while looping: the loop ends at its wrap, then the segment loops", run: function () {
    nn.tap(button(-1, "queue"));
    var o = take();
    nn.check(o === "state | play 30,60,30,0,1,true", o);
    send(host(-1, "logo"), { type: "end", frame: 60 });
    o = take();
    nn.check(o === "play 40,50,40.001,-1,1,true", o);
  } },
  { name: "…and back to [10, 20]", run: function () { nn.tap(button(-1, "segment")); var o = take(); nn.check(o === "play 10,20,10.001,-1,1,true", o); } },
  { name: "setDirection(-1) plays backwards from the current frame", run: function () {
    nn.tap(button(-1, "reverse"));
    var o = take();
    nn.check(o === "state | play 20,10,12,-1,1,true", o);
  } },
  { name: "mount dotLottie", run: function () { __nnMountIsland(-2, "[project]/app/dot.tsx", "default", "{}", 1); } },
  { name: "a src loads by URL, the canvas's 300 × 150 ratio", run: function () {
    var o = take();
    nn.check(/^load src=\\S*\\/a\\.lottie natural=300x150$/.test(o), o);
    nn.check(canvas(-2) && (canvas(-2).props.$events || []).indexOf("onNnLottie") >= 0, "the canvas listens");
    send(canvas(-2), { type: "load", w: 100, h: 100, ip: 0, op: 180, fr: 30 });
  } },
  { name: "…then plays: a plain loop loops natively", run: function () {
    var o = take();
    nn.check(o === "seek 0 | play 0,180,0,-1,1,true", o);
    send(canvas(-2), { type: "loop", frame: 0 });
  } },
  { name: "…events: load, loop, pause; totalFrames", run: function () { nn.tap(button(-2, "pause")); } },
  { name: "…", run: function () { var t = nn.text(-2); nn.check(t.indexOf("load=1 loop=1 pause=1 frames=180") >= 0, t); nn.check(take() === "pause", "paused"); } },
];
`;

test('release build: lottie-web and dotlottie-web users stay native islands on the shims, driving the lottie op', async () => {
  const dir = tempProject({ ...ENGINES, ...APP, 'scenario.js': SCENARIO });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), [], 'no web island');
  const js = fs.readFileSync(outFile, 'utf8');
  assert.ok(!js.includes('createElementNS') && !js.includes('getContext("2d")'), 'the engines\' own code is not bundled');
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

test('an app links Lottie when a direct dependency is an engine or depends on one', () => {
  const dir = tempProject({
    ...ENGINES,
    'package.json': JSON.stringify({ name: 'app', dependencies: { 'lottie-wrap': '1.0.0', next: '16.4.6' } }),
  });
  // the wrappers resolve from node_modules: link vendor's in place of the repo's symlink
  fs.rmSync(path.join(dir, 'node_modules'));
  fs.renameSync(path.join(dir, 'vendor', 'node_modules'), path.join(dir, 'node_modules'));
  assert.equal(lottieDependency(dir), 'lottie-wrap');
  assert.deepEqual(lottieUse(dir, false), { splash: false, component: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'app', dependencies: { '@lottiefiles/dotlottie-web': '1.0.0' } }));
  assert.equal(lottieDependency(dir), '@lottiefiles/dotlottie-web');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'app', dependencies: { next: '16.4.6' }, devDependencies: { 'lottie-wrap': '1.0.0' } }));
  assert.equal(lottieDependency(dir), null, 'devDependencies do not count');
  assert.equal(lottieUse(dir, false), null, 'no Lottie: nothing linked');
  assert.deepEqual(lottieUse(dir, true), { splash: true, component: false });
});

test('an app links Lottie through a workspace package that depends on a wrapper (any depth), not through a missing peer', () => {
  // a monorepo: apps/web depends on @acme/ui (packages/ui, a workspace symlink) -> lottie-wrap -> lottie-web
  const root = tempProject({
    ...ENGINES,
    'packages/ui/package.json': pkg('@acme/ui', { dependencies: { 'lottie-wrap': '1.0.0' } }),
    'packages/ui/index.js': 'export { default as Logo } from "lottie-wrap";\n',
    'packages/peer/package.json': pkg('@acme/peer', { peerDependencies: { 'lottie-web': '*' }, peerDependenciesMeta: { 'lottie-web': { optional: true } } }),
    'apps/web/package.json': JSON.stringify({ name: 'web', dependencies: { '@acme/ui': '*', next: '16.4.6' } }),
  });
  fs.rmSync(path.join(root, 'node_modules'));
  fs.renameSync(path.join(root, 'vendor', 'node_modules'), path.join(root, 'node_modules')); // hoisted to the root
  fs.mkdirSync(path.join(root, 'node_modules', '@acme'));
  fs.symlinkSync(path.join(root, 'packages', 'ui'), path.join(root, 'node_modules', '@acme', 'ui'));
  fs.symlinkSync(path.join(root, 'packages', 'peer'), path.join(root, 'node_modules', '@acme', 'peer'));
  const app = path.join(root, 'apps', 'web');
  assert.equal(lottieDependency(app), '@acme/ui');
  assert.deepEqual(lottieUse(app, false), { splash: false, component: true });
  // an optional peer on an engine that is not installed links nothing
  fs.rmSync(path.join(root, 'node_modules', 'lottie-web'), { recursive: true });
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'web', dependencies: { '@acme/peer': '*' } }));
  assert.equal(lottieDependency(app), null);
});

// The real lottie-react 2.4.2 (test/fixtures/lottie-react-2.4.2: its build/index.es.js, MIT) on the lottie-web shim.
// lottie-web 5.13's advanceTime (player/js/animation/AnimationItem.js:500-512) takes the next queued segment at every
// wrap (checkSegments before loopComplete), looping or not: a queued segment must end a native loop at its wrap.
const REAL_SCENARIO = `
var ops = [];
var formOp = __nn.formOp;
__nn.formOp = function (op, id, arg) {
  if (op !== "lottie") return formOp(op, id, arg);
  var a = JSON.parse(arg);
  ops.push(a.do + (a.do === "play" ? " " + [a.from, a.to, a.at, a.loops, a.speed, a.events].join(",") : ""));
  if (a.do === "load") return JSON.stringify({ w: 100, h: 50, ip: 0, op: 120, fr: 30, markers: [] });
  if (a.do === "state") return JSON.stringify({ frame: 70, playing: true });
  return "{}";
};
var take = function () { var o = ops.join(" | "); ops = []; return o; };
var host = function () { return nn.find(-1, function (n) { return (n.props.$events || []).indexOf("onNnLottie") >= 0; }); };
var send = function (d) { __nnDispatch(host().id, "onNnLottie", JSON.stringify({ detail: d })); };
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/seg.tsx", "default", "{}", 1); } },
  // (lottie-react's resetSegments(true) after the load restarts the whole animation at lottie-web's 0.001, as lottie-web)
  { name: "a plain loop loops natively without events", run: function () { var o = take(); nn.check(o === "load | seek | play 0,120,0,-1,1,false | play 0,120,0.001,-1,1,false", o); } },
  { name: "playSegments([[0,60],[60,120]], true): one cycle of 0-60, its end takes 60-120, which loops", run: function () {
    nn.tap(nn.byText(-1, "two"));
    var o = take();
    nn.check(o === "play 0,60,0.001,0,1,true", "two: " + o);
    send({ type: "end", frame: 60 });
    o = take();
    nn.check(o === "play 60,120,60.001,-1,1,false", "after end: " + o);
  } },
  { name: "playSegments([30,40]) while looping: the loop ends at its wrap, then 30-40 loops", run: function () {
    nn.tap(nn.byText(-1, "queue"));
    var o = take();
    nn.check(o === "state | play 60,120,70,0,1,true", "queue: " + o);
    send({ type: "end", frame: 120 });
    o = take();
    nn.check(o === "play 30,40,30.001,-1,1,false", "after end: " + o);
  } },
];
`;

test('real lottie-react 2.4.2: segments queued while looping start at the wrap, as lottie-web 5.13 advanceTime', async () => {
  const real = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'lottie-react-2.4.2');
  const dir = tempProject({
    'vendor/node_modules/lottie-web/package.json': ENGINES['vendor/node_modules/lottie-web/package.json'],
    'vendor/node_modules/lottie-web/index.js': ENGINES['vendor/node_modules/lottie-web/index.js'],
    'vendor/node_modules/lottie-react/package.json': pkg('lottie-react', { version: '2.4.2', main: 'build/index.es.js', dependencies: { 'lottie-web': '^5.13.0' } }),
    'vendor/node_modules/lottie-react/build/index.es.js': fs.readFileSync(path.join(real, 'index.es.js'), 'utf8'),
    'app/seg.tsx': `"use client";
import { useRef } from "react";
import Lottie from "../vendor/node_modules/lottie-react";
const data = { v: "5.7.4", w: 100, h: 50, ip: 0, op: 120, fr: 30, layers: [] };
export default function Seg() {
  const ref = useRef(null);
  return <section><Lottie animationData={data} lottieRef={ref} loop autoplay /><button onClick={() => ref.current.playSegments([[0, 60], [60, 120]], true)}>two</button><button onClick={() => ref.current.playSegments([30, 40])}>queue</button></section>;
}
`,
    'scenario.js': REAL_SCENARIO,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), [], 'no web island');
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});
