// recharts natively (recharts-native): the DOM it reads is document-lite's, so the DOM scan keeps its modules native —
// a hidden <span> measuring text (util/DOMUtils getStringSize), a live getElementsByClassName of an axis' tick labels
// (CartesianAxis), document.elementFromPoint (the tooltip of a pie / radial chart under a finger), SVG getBBox, d3-
// interpolate's parseSvg (`createElementNS(SVG, "g")`, `transform.baseVal.consolidate()`), and a <style> an island
// renders (shadcn's ChartStyle: each chart's --color-* variables) as a run-time sheet. Recharts' Global.isSsr is false
// natively (the islands build's rechartsBrowser). The scan's verdicts, then the bundle in JavaScriptCore with the native
// ops (measureText, elementAt, bbox, runtimeSheets) stubbed.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/recharts-native.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands, scanModule } from '../index.ts';
import { downloadLinks, rechartsBrowser } from '../dom.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-recharts-native-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// recharts 3.11.3's es6/util/DOMUtils.js measureTextWithDOM (verbatim but the cache) and es6/util/Global.js
const DOM_UTILS = `import { Global } from './Global';
var SPAN_STYLE = { position: 'absolute', top: '-20000px', left: 0, padding: 0, margin: 0, border: 'none', whiteSpace: 'pre' };
var MEASUREMENT_SPAN_ID = 'recharts_measurement_span';
var measureTextWithDOM = (text, style) => {
  try {
    var measurementSpan = document.getElementById(MEASUREMENT_SPAN_ID);
    if (!measurementSpan) {
      measurementSpan = document.createElement('span');
      measurementSpan.setAttribute('id', MEASUREMENT_SPAN_ID);
      measurementSpan.setAttribute('aria-hidden', 'true');
      document.body.appendChild(measurementSpan);
    }
    Object.assign(measurementSpan.style, SPAN_STYLE, style);
    measurementSpan.textContent = "".concat(text);
    var rect = measurementSpan.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  } catch (_unused) {
    return { width: 0, height: 0 };
  }
};
export var getStringSize = function getStringSize(text) {
  var style = arguments.length > 1 && arguments[1] !== undefined ? arguments[1] : {};
  if (text === undefined || text === null || Global.isSsr) return { width: 0, height: 0 };
  return measureTextWithDOM(text, style);
};
`;
const GLOBAL = `var parseIsSsrByDefault = () => !(typeof window !== 'undefined' && window.document && Boolean(window.document.createElement) && window.setTimeout);
export var Global = { devToolsEnabled: true, isSsr: parseIsSsrByDefault() };
`;
// d3-interpolate 3's src/transform/parse.js parseSvg (decompose left out: the matrix itself)
const PARSE_SVG = `var svgNode;
export function parseSvg(value) {
  if (value == null) return null;
  if (!svgNode) svgNode = document.createElementNS("http://www.w3.org/2000/svg", "g");
  svgNode.setAttribute("transform", value);
  if (!(value = svgNode.transform.baseVal.consolidate())) return null;
  value = value.matrix;
  return [value.a, value.b, value.c, value.d, value.e, value.f];
}
`;
// recharts' CartesianAxis layer ref and touchEventsMiddleware's item lookup, cut down
const AXIS = `export function axisFont(el) {
  var tickNodes = el.getElementsByClassName('recharts-cartesian-axis-tick-value');
  var tick = tickNodes[0];
  return tick ? [tickNodes, window.getComputedStyle(tick).fontSize] : [tickNodes, ""];
}
export function itemAt(touch) {
  if (document.elementFromPoint == null || touch == null) return null;
  var target = document.elementFromPoint(touch.clientX, touch.clientY);
  if (!target || !target.getAttribute) return null;
  return target.getAttribute('data-recharts-item-index');
}
`;

test('scan: recharts\' measuring span, axis ticks, elementFromPoint and d3\'s parseSvg are document-lite; a <div> or <span> that leaves its function is not', () => {
  const use = (code: string, file = 'x.js') => scanModule(code, file)?.apis ?? null;
  const rendered = (code: string) => (downloadLinks() as unknown as { transform: { handler: (code: string) => { code: string } } }).transform.handler(code).code;
  assert.equal(use(DOM_UTILS), null, 'DOMUtils');
  assert.equal(use(rendered(DOM_UTILS)), null, 'DOMUtils, rendered (__nnDocument)');
  assert.equal(use(PARSE_SVG), null, 'parseSvg');
  assert.equal(use(rendered(PARSE_SVG)), null, 'parseSvg, rendered');
  assert.equal(use(AXIS), null, 'getElementsByClassName, getComputedStyle, elementFromPoint');
  assert.equal(use('export const f = (e) => "getBBox" in e.currentTarget ? e.currentTarget.getBBox() : null;'), null, 'getBBox');
  // what document-lite's measuring element cannot be: a container (a portal's), one returned, one never measured
  assert.deepEqual(use('export function f() { const d = document.createElement("div"); document.body.appendChild(d); return d; }'), ['document.createElement'], 'returned');
  assert.deepEqual(use('export function f(c) { const d = document.createElement("div"); d.className = "x"; document.body.appendChild(d); c.appendChild(d); }'), ['document.createElement'], 'given to another element');
  assert.deepEqual(use('export function f() { const s = document.createElement("span"); s.innerHTML = "<b>x</b>"; document.body.appendChild(s); return s.offsetWidth; }'), ['.innerHTML', 'document.createElement'], 'innerHTML');
  assert.deepEqual(use('let keep; export function f() { const s = document.createElement("span"); keep = s; s.textContent = "x"; document.body.appendChild(s); return s.offsetWidth; }'), ['document.createElement'], 'kept in another name');
  assert.deepEqual(use('export function f() { const g = document.createElementNS("http://www.w3.org/2000/svg", "g"); return g.getCTM(); }'), ['document.createElementNS'], 'an SVG g for something else');
  assert.deepEqual(use('export function f() { return document.createElementNS("http://www.w3.org/2000/svg", "path"); }'), ['document.createElementNS'], 'another SVG element');
});

test('rechartsBrowser: Global.isSsr is false natively (recharts 3\'s parseIsSsrByDefault, 2\'s isSsr: !(…)); other files are left alone', () => {
  const plugin = rechartsBrowser() as unknown as { transform: { filter: { id: RegExp }; handler: (code: string) => { code: string } } };
  assert.ok(plugin.transform.filter.id.test('/a/node_modules/recharts/es6/util/Global.js') && plugin.transform.filter.id.test('C:\\a\\node_modules\\recharts\\lib\\util\\Global.js'));
  assert.ok(!plugin.transform.filter.id.test('/a/node_modules/recharts/es6/util/DOMUtils.js') && !plugin.transform.filter.id.test('/a/src/util/Global.js'));
  const v3 = plugin.transform.handler(GLOBAL).code;
  assert.match(v3, /parseIsSsrByDefault = \(\) => false && !\(typeof window/);
  assert.equal(new Function(`${v3.replace('export var', 'var')}; return Global.isSsr;`)(), false);
  const v2 = plugin.transform.handler('var Global = { isSsr: !(typeof window !== "undefined" && window.document && window.setTimeout), get: function get(key) { return Global[key]; } };').code;
  assert.match(v2, /isSsr: false && !\(typeof window/);
});

const LAB = `"use client";
import { useLayoutEffect, useRef, useState } from "react";
import { getStringSize, Global, parseSvg, axisFont, itemAt } from "recharts";
export default function Lab() {
  const axis = useRef(null), box = useRef(null), path = useRef(null);
  const [ticks, setTicks] = useState(["Jan", "Feb"]);
  const [color, setColor] = useState("red");
  const [out, setOut] = useState(""), [at, setAt] = useState("");
  useLayoutEffect(() => {
    if (out) return;
    const [live, font] = axisFont(axis.current);
    const before = live.length;
    const w = getStringSize("Jan", { fontSize: "12px", letterSpacing: "normal" }), wide = getStringSize("Februar", { fontSize: "14px", fontWeight: 600 });
    const span = document.getElementById("recharts_measurement_span");
    span.style.display = "none";
    const hidden = span.getBoundingClientRect().width;
    span.style.display = "";
    globalThis.__live = live;
    setOut([
      "ssr=" + Global.isSsr,
      "ticks=" + before + "|" + (parseFloat(font) > 0 && font.endsWith("px")) + "|" + live[0].textContent + "|" + live.item(1).textContent + "|" + [...live].length,
      "size=" + w.width + "x" + w.height + "|" + wide.width,
      "span=" + span.id + "|" + span.getAttribute("aria-hidden") + "|" + span.isConnected + "|" + span.parentNode.localName + "|" + hidden,
      "svg=" + parseSvg("translate(10, 20) scale(2)").join(",") + "|" + parseSvg("rotate(90)").map((v) => Math.round(v)).join(",") + "|" + parseSvg("") + "|" + parseSvg("bogus(1)"),
      "bbox=" + JSON.stringify(path.current.getBBox()) + "|" + typeof box.current.getBBox + "|" + typeof axis.current.getBBox,
      "styleattr=" + box.current.getAttribute("style") + "|" + axis.current.getAttribute("style"),
    ].join(" "));
  });
  return (
    <div ref={box} data-chart="c1" style={{ position: "relative", width: 300, "--x": 2 }}>
      <style dangerouslySetInnerHTML={{ __html: "[data-chart=c1] { --color-desktop: " + color + "; }" }} />
      <style>{".line { color: "}{color}{"; }"}</style>
      <style>{color === "red" ? ".initial { color: red }" : ""}</style>
      <svg width="300" height="200">
        <g ref={axis} className="recharts-cartesian-axis-ticks">
          {ticks.map((t) => <text key={t} className="recharts-cartesian-axis-tick-value" fontSize="12">{t}</text>)}
        </g>
        <path ref={path} d="M0 0L10 10" data-recharts-item-index="3" />
      </svg>
      <button onClick={() => {
        // (a tap: native's tree is there for elementAt)
        setAt("at=" + itemAt({ clientX: 30, clientY: 40 }) + "|" + document.elementFromPoint(30, 40).localName + "|" + document.elementFromPoint(-1, 40) + "|" + document.elementFromPoint(5000, 40) + "|" + document.elementFromPoint(1, 1).localName);
        setTicks((t) => [...t, "Mar"]); setColor("blue");
      }}>more</button>
      <p>{out}</p><p>{at}</p>
    </div>
  );
}
`;

test('JavaScriptCore: recharts\' DOM reads in a native island, through the native ops; an island\'s <style> is a run-time sheet', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'lab-'));
  fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'node_modules'));
  for (const e of fs.readdirSync(path.join(REPO, 'node_modules'))) if (e !== '.bin' && e !== 'recharts') fs.symlinkSync(path.join(REPO, 'node_modules', e), path.join(dir, 'node_modules', e));
  const pkg = path.join(dir, 'node_modules', 'recharts');
  fs.mkdirSync(path.join(pkg, 'es6', 'util'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"recharts","version":"3.11.3","main":"es6/index.js","module":"es6/index.js"}');
  fs.writeFileSync(path.join(pkg, 'es6', 'index.js'), 'export { getStringSize } from "./util/DOMUtils";\nexport { Global } from "./util/Global";\nexport { parseSvg } from "./util/parse";\nexport { axisFont, itemAt } from "./util/axis";\n');
  fs.writeFileSync(path.join(pkg, 'es6', 'util', 'DOMUtils.js'), DOM_UTILS);
  fs.writeFileSync(path.join(pkg, 'es6', 'util', 'Global.js'), GLOBAL);
  fs.writeFileSync(path.join(pkg, 'es6', 'util', 'parse.js'), PARSE_SVG);
  fs.writeFileSync(path.join(pkg, 'es6', 'util', 'axis.js'), AXIS);
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"recharts-lab","private":true}');
  fs.writeFileSync(path.join(dir, 'app', 'lab.tsx'), LAB);
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'scanned native');
  const scenario = path.join(dir, 'scenario.js');
  fs.writeFileSync(scenario, `var measured = [], sheets = [], hit = [];
var formOp = __nn.formOp;
__nn.formOp = function (op, id, arg) {
  // native's text layout: 7 px per character at 12px, scaled by the font size
  if (op === "measureText") { var a = JSON.parse(arg); measured.push(a); var fs = parseFloat(a.style.fontSize || "16"); return JSON.stringify({ width: a.text.length * 7 * fs / 12, height: fs * 1.25 }); }
  if (op === "elementAt") { var p = JSON.parse(arg); return JSON.stringify(p.x === 30 && p.y === 40 ? [999, hit[0], hit[1]] : [0]); }
  if (op === "bbox") return JSON.stringify({ x: 1, y: 2, width: 10, height: 10 });
  if (op === "styleCascade") return JSON.stringify({ layers: [], runs: [0, 0, 0, 0, 1], end: 1 });
  if (op === "runtimeSheets") { sheets.push(String(arg)); return ""; }
  return formOp.apply(this, arguments);
};
function find(tag) { return nn.find(-1, function (n) { return n.tag === tag; }); }
globalThis.__scenario = [
  { name: "mount", run: function () {
    globalThis.handle = __nnMountIsland(-1, "[project]/app/lab.tsx", "default", "{}");
  } },
  { name: "hit ids", run: function () { var p = find("path"), s = find("svg"); hit = [p.id, s.id]; } },
  { name: "a tap reads elementFromPoint, adds a tick, recolours", run: function () { nn.tap(nn.byText(-1, "more")); } },
  { name: "wait", run: function () {} },
  { name: "check", run: function () {
    var t = nn.text(-1);
    ["ssr=false", "ticks=2|true|Jan|Feb|2", "size=21x15|57.166666666666664", "span=recharts_measurement_span|true|true|body|0",
      "svg=2,0,0,2,10,20|0,1,-1,0,0,0|null|null", 'bbox={"x":1,"y":2,"width":10,"height":10}|undefined|function',
      "at=3|path|null|null|body", "styleattr=position: relative; width: 300px; --x: 2;|null"].forEach(function (w) { nn.check(t.indexOf(w) >= 0, w + " in " + t); });
    // the span's style reached native as CSSOM keeps it: unitless 0s, the px strings, a number font weight
    var m = measured[0];
    nn.check(m.text === "Jan" && m.style.position === "absolute" && m.style.top === "-20000px" && m.style.left === "0" && m.style.whiteSpace === "pre" && m.style.fontSize === "12px", JSON.stringify(m));
    nn.check(measured[1].style.fontWeight === "600" && measured[1].style.fontSize === "14px", JSON.stringify(measured[1]));
    // getElementsByClassName is live: the third tick is in the same collection
    nn.check(globalThis.__live.length === 3 && globalThis.__live[2].textContent === "Mar", "live " + globalThis.__live.length);
    // the island's <style> reached native as a run-time sheet, and its new text replaced it
    nn.check(sheets.length >= 2 && sheets[0].indexOf("--color-desktop") >= 0 && sheets[0].indexOf("red") >= 0, "first " + sheets[0]);
    var before = JSON.parse(sheets[0]).classes;
    nn.check(before.initial && JSON.stringify(before.line).includes("red"), "initial style text: " + sheets[0]);
    var last = sheets[sheets.length - 1];
    var after = JSON.parse(last).classes;
    nn.check(!after.initial && JSON.stringify(after.line).includes("blue"), "updated and cleared style text: " + last);
    nn.check(last.indexOf("blue") >= 0 && last.indexOf("red") < 0, "last " + last);
  } },
  { name: "unmount", run: function () { __nnUnmountIsland(globalThis.handle); } },
  { name: "wait", run: function () {} },
  { name: "the sheet left with its island", run: function () {
    var last = sheets[sheets.length - 1];
    nn.check(last.indexOf("--color-desktop") < 0, "after unmount " + last);
  } },
];
`);
  const s = runScenario(outFile, scenario);
  assert.ok(s.ok, s.output);
});
