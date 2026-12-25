// The Web APIs found missing in native client components, against Chrome 157's
// answers to the same probe (jsc/web-api-surface-probe.js; jsc/web-api-surface-chrome.json recorded by
//): the DOM's event interfaces (usehooks-ts' `new
// StorageEvent`, @mantine/hooks' `instanceof MouseEvent`) and native events built as them, window.parent / top / frames /
// opener / origin, FileList, requestIdleCallback, reportError's ErrorEvent and window.onerror, XMLHttpRequest over fetch
// (socket.io-client's polling, papaparse) against the real natives and test/jsc/web-server.mjs.
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/web-api-surface.test.ts
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const JSC = fileURLToPath(new URL('./jsc/', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-wass-'));
let server: ChildProcess;
let origin: string;
before(async () => {
  server = spawn(process.execPath, [path.join(JSC, 'web-server.mjs')], { stdio: ['ignore', 'pipe', 'inherit'] });
  origin = await new Promise((resolve) => server.stdout!.on('data', (d) => { const p = /PORT (\d+)/.exec(String(d))?.[1]; if (p) resolve(`http://127.0.0.1:${p}`); }));
});
after(() => { server.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });

const EVENTS = `"use client";
import { useEffect, useRef } from "react";
export default function Events() {
  const el = useRef(null);
  useEffect(() => {
    const log = (globalThis.__evLog = []);
    const note = (e) => log.push([e.type, Object.prototype.toString.call(e), e instanceof UIEvent, e.view === window, e instanceof MouseEvent].join(":"));
    for (const t of ["pointerdown", "click", "keydown", "focus", "input"]) el.current.addEventListener(t, note);
  }, []);
  return <><input ref={el} onClick={(e) => globalThis.__evLog.push("react nativeEvent PointerEvent:" + (e.nativeEvent instanceof PointerEvent))} />
    <button onClick={() => { throw new Error("in a handler"); }}>throws</button></>;
}
`;

test('event interfaces, window members, FileList, idle callbacks, reportError and XMLHttpRequest as Chrome 157', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/events.tsx'), EVENTS);
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, 'web-api-surface-probe.js', 'web-api-surface.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage') });
  assert.ok(s.ok, s.output);
  const line = s.output.split('\n').find((l) => l.includes('WASS '))!;
  const got = JSON.parse(line.slice(line.indexOf('WASS ') + 5).split(origin).join('ORIGIN'));
  const chrome = JSON.parse(fs.readFileSync(path.join(JSC, 'web-api-surface-chrome.json'), 'utf8'));
  // the paths where JavaScriptCore's answer differs from Chrome's
  const diff = (a: unknown, b: unknown, at = ''): string[] => {
    if (JSON.stringify(a) === JSON.stringify(b)) return [];
    if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a)) {
      return [...new Set([...Object.keys(a), ...Object.keys(b as object)])].flatMap((k) => diff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${at}.${k}`));
    }
    return [`${at}: native ${JSON.stringify(a)}, Chrome ${JSON.stringify(b)}`];
  };
  const { chrome: _version, ...want } = chrome;
  assert.deepEqual(diff({ events: got.events, window: got.window, errors: got.errors, xhr: got.xhr }, want), [],
    'event interfaces (constructors, defaults, init dictionaries, a StorageEvent on window), window members, reportError, XMLHttpRequest');
  // Chrome 157, a tap on an <input>: pointerdown and click are PointerEvents, keydown a KeyboardEvent, focus a FocusEvent,
  // input an InputEvent; all UIEvents with view === window (chrome-probe.mjs' events step, by hand in DevTools)
  assert.deepEqual(got.native, ['pointerdown:[object PointerEvent]:true:true:true', 'click:[object PointerEvent]:true:true:true',
    'react nativeEvent PointerEvent:true', 'keydown:[object KeyboardEvent]:true:true:false', 'focus:[object FocusEvent]:true:true:false',
    'input:[object InputEvent]:true:true:false']);

  // errors no JS caught and promises nothing handled reach window as in Chrome (uncaught-probe.js; native:
  // ios/Runtime/JS/Web/NNUncaught.swift: the exception handler, JavaScriptCore's rejection callback)
  const scen = path.join(dir, 'uncaught.js');
  fs.writeFileSync(scen, `globalThis.__scenario = [
  { name: "start", run: function () {
    // (the harness stops at an exception nothing canceled: these two are meant to reach window, logged in Chrome)
    addEventListener("error", function (e) { if (/^(timer|in a handler)$/.test(e.error && e.error.message)) e.preventDefault(); });
    __uncaughtProbe.start();
  }, drain: function () { return __uncaughtProbe.settled(); } },
  { name: "a native event handler throws", run: function () {
    __nnMountIsland(-1, "[project]/app/events.tsx", "default", "{}", 1);
  } },
  { name: "tap", run: function () { nn.tap(nn.byText(-1, "throws")); } },
  { name: "report", run: function () {
    console.warn("UNCAUGHT " + JSON.stringify(__uncaughtProbe.log()));
  } },
  { name: "upload 5 MB to a slow reader", run: function () {
    var x = new XMLHttpRequest(), log = globalThis.__up = [];
    x.upload.onprogress = function (e) { log.push(["progress", e.loaded, e.total, x.readyState]); };
    x.upload.onload = function (e) { log.push(["load", e.loaded, x.readyState]); };
    x.onload = function () { log.push(["done", x.status, JSON.parse(x.responseText).bytes]); console.warn("UPLOAD " + JSON.stringify(log)); };
    x.open("POST", location.origin + "/slow-upload");
    x.send(new Uint8Array(5 << 20));
  }, drain: function () { return __up.some(function (r) { return r[0] === "done"; }); } },
];`);
  const u = runScenario(outFile, 'uncaught-probe.js', scen, { NN_WEB_ORIGIN: origin });
  const logged = u.output.split('\n');
  const line2 = logged.find((l) => l.includes('UNCAUGHT '))!;
  assert.ok(line2, u.output);
  const rows: string[] = JSON.parse(line2.slice(line2.indexOf('UNCAUGHT ') + 9));
  const handler = rows.filter((r) => r.includes('in a handler'));
  const chromeLog: string[] = JSON.parse(fs.readFileSync(path.join(JSC, 'uncaught-chrome.json'), 'utf8')).log;
  assert.deepEqual(rows.filter((r) => !r.includes('in a handler')), chromeLog, 'the same events as Chrome 157');
  // React 19 reports a throwing event handler (reportError in Chrome): error + onerror
  assert.deepEqual(handler.map((r) => JSON.parse(r)[0]).sort(), ['error', 'onerror']);
  // the unhandled rejections no listener canceled are logged, as Chrome's console shows them
  assert.ok(u.ok, u.output);
  // XMLHttpRequest's upload progress while native sends the body (URLSession didSendBodyData), before the response;
  // MAIN: one progress at the headers. (On loopback the socket buffers take ~3 MB at once: one partial report here,
  // more on a device:)
  const up: [string, number, number, number][] = JSON.parse(logged.find((l) => l.includes('UPLOAD '))!.replace(/^.*UPLOAD /, ''));
  const total = 5 << 20;
  const partial = up.filter((r) => r[0] === 'progress' && r[1] > 0 && r[1] < total);
  assert.ok(partial.length >= 1 && partial.every((r) => r[2] === total && r[3] === 1), JSON.stringify(up));
  assert.deepEqual(up.slice(-3), [['progress', total, total, 1], ['load', total, 1], ['done', 200, total]]);
  assert.deepEqual(logged.filter((l) => l.includes('[unhandled rejection]')).map((l) => l.replace(/^.*\[unhandled rejection\] /, '').split('\n')[0]).sort(),
    ['Error: in a then', 'Error: rejected', 'RangeError: handled later', 'TypeError: async function']);
});

// Motion (runtime/shims/motion.js): its documented hooks and utilities the shim lacked failed the whole islands build
// (MISSING_EXPORT: useMotionValueEvent, useMotionTemplate, useVelocity, useAnimationFrame, useTime, frame…); they run
// natively now, and an import of a name the shim does not have gives that module the real Motion, which the DOM scan
// makes a web island. A stand-in `motion` package (the repo does not install Motion): its react entry exports those
// names, a DOM-using VisualElement and a DOM-using `motion` (as Motion's: a module that gets it is a web island).
/** A project whose node_modules are the repo's, plus stand-in packages of its own (`files` under node_modules/ win). */
function ownProject(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'own-'));
  fs.mkdirSync(path.join(dir, 'node_modules'));
  const own = new Set(Object.keys(files).filter((f) => f.startsWith('node_modules/')).map((f) => f.split('/')[1]));
  for (const e of fs.readdirSync(path.join(REPO, 'node_modules'))) if (!own.has(e)) fs.symlinkSync(path.join(REPO, 'node_modules', e), path.join(dir, 'node_modules', e));
  for (const [f, src] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), src); }
  return dir;
}

test('Motion names the shim lacks: documented hooks run natively, other names make their module a web island', async () => {
  const files: Record<string, string> = {
    'node_modules/motion/package.json': JSON.stringify({ name: 'motion', version: '12.0.0', type: 'module', exports: { '.': './index.mjs', './react': './react.mjs' } }),
    'node_modules/motion/index.mjs': 'export * from "./react.mjs";\n',
    'node_modules/motion/react.mjs': 'export const motion = { p: () => document.createElement("p") };\nexport function useMotionValueEvent() {}\nexport function useMotionTemplate() {}\n'
      + 'export class VisualElement { mount() { return document.createElement("div"); } }\n',
    'app/hooks.tsx': `"use client";
import { useEffect, useState } from "react";
import { motion, useMotionValue, useMotionValueEvent, useMotionTemplate, useVelocity, useAnimationFrame, MotionValue, frame, cancelFrame, mix, clamp, wrap, transform } from "motion/react";
export default function Hooks() {
  const x = useMotionValue(1);
  const t = useMotionTemplate\`translateX(\${x}px)\`;
  const v = useVelocity(x);
  const [log] = useState(() => (globalThis.__motionLog = []));
  useMotionValueEvent(x, "change", (n) => log.push("change:" + n + ":" + t.get()));
  useAnimationFrame((time, delta) => { if (log.indexOf("frame") < 0) log.push("frame"); });
  useEffect(() => {
    const job = frame.render(() => log.push("render"));
    const gone = frame.update(() => log.push("never"));
    cancelFrame(gone);
    x.set(5);
    log.push("velocity>0:" + (v.get() > 0), "instance:" + (x instanceof MotionValue), "mix:" + mix(0, 10, 0.5), "clamp:" + clamp(0, 1, 2),
      "wrap:" + wrap(0, 10, 12), "transform:" + transform(5, [0, 10], [0, 100]));
  }, []);
  return <motion.span>{t.get()}</motion.span>;
}
`,
    'app/internal.tsx': `"use client";
import { motion, VisualElement } from "motion/react";
export default function Internal() { return <motion.div>{String(new VisualElement())}</motion.div>; }
`,
    // a type named without `type` (Magic UI's BlurFade: `import { motion, Variants }`), an unused import and an
    // `import type` after a value import of the same module (base-ui-docs): TypeScript drops them, so the module keeps
    // the shim (corpus-resweep-6: portfolio's text became web islands)
    'app/typed.tsx': `"use client";
import { motion, Variants, VisualElement } from "motion/react";
import type { HTMLMotionProps } from "motion/react";
const fade: Variants = { hidden: { opacity: 0 }, visible: { opacity: 1 } };
export default function Typed(props: HTMLMotionProps<"p">) { return <motion.p variants={fade} {...props} />; }
`,
    'scenario.js': `globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/hooks.tsx", "default", "{}", 1); }, drain: 300 },
  { name: "hooks", run: function () {
    var log = __motionLog.join(" ");
    ["change:5:translateX(5px)", "velocity>0:true", "instance:true", "mix:5", "clamp:1", "wrap:2", "transform:50", "render", "frame"].forEach(function (w) {
      nn.check(log.indexOf(w) >= 0, w + " in " + log);
    });
    nn.check(log.indexOf("never") < 0, "a canceled frame job does not run: " + log);
  } },
];`,
  };
  const dir = ownProject(files);
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((w) => [w.key, w.reason]), [['[project]/app/internal.tsx', 'auto']], 'only the module importing VisualElement is a web island');
  assert.match(r.web[0].why, /motion uses document\.createElement/);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

// axios, jszip, localforage: a client file using them stays native (MAIN: a whole web island each). jszip / localforage
// (dom.ts DOM_OPTIONAL): the `immediate` polyfill's createTextNode runs only where a MutationObserver exists; axios 1.x:
// its browser path's document.baseURI is the page's location natively (dom.ts axiosBrowserEnv, next test). Stand-ins with the same shape; the real
// packages ran natively in (§4.4).
test('axios, jszip and localforage stay native (their DOM code needs a DOM to run)', async () => {
  const immediate = 'var Mutation = globalThis.MutationObserver || globalThis.WebKitMutationObserver; var schedule;\n'
    + 'if (Mutation) { var n = 0, o = new Mutation(function () {}), el = globalThis.document.createTextNode(""); o.observe(el, { characterData: true }); schedule = function () { el.data = (n = ++n % 2); }; }\n'
    + 'else schedule = function (f) { setTimeout(f, 0); };\n';
  const dir = ownProject({
    'node_modules/axios/package.json': JSON.stringify({ name: 'axios', version: '1.0.0', type: 'module', main: 'index.mjs' }),
    'node_modules/axios/index.mjs': 'const platform = { hasStandardBrowserEnv: typeof window !== "undefined" && typeof document !== "undefined" };\n'
      + 'const sameOrigin = platform.hasStandardBrowserEnv ? (url) => new URL(url, document.baseURI).origin === location.origin : () => true;\n'
      + 'export default { get: (url) => fetch(url).then((r) => ({ data: r, same: sameOrigin(url) })) };\n',
    'node_modules/jszip/package.json': JSON.stringify({ name: 'jszip', version: '3.0.0', main: 'index.js' }),
    'node_modules/jszip/index.js': immediate + 'module.exports = function JSZip() { this.files = {}; }; module.exports.schedule = schedule;\n',
    'node_modules/localforage/package.json': JSON.stringify({ name: 'localforage', version: '1.0.0', main: 'index.js' }),
    'node_modules/localforage/index.js': immediate + 'module.exports = { getItem: function (k) { return new Promise(function (r) { schedule(function () { r(k); }); }); } };\n',
    'app/data.tsx': '"use client";\nimport axios from "axios";\nimport JSZip from "jszip";\nimport localforage from "localforage";\n'
      + 'export default function Data() { return <p onClick={() => { axios.get("/x"); new JSZip(); localforage.getItem("k"); }}>data</p>; }\n',
  });
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out', 'islands.js'), mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'no web island');
});

// axios takes its browser path natively, as in Chrome (dom.ts axiosBrowserEnv): with `typeof document` folded its
// `hasBrowserEnv` was false, so a FormData post kept application/x-www-form-urlencoded on the multipart body and no
// same-origin POST carried X-XSRF-TOKEN (Laravel Sanctum). A stand-in with axios 1.21's three spots (platform/common/
// utils.js, helpers/cookies.js read, helpers/isURLSameOrigin.js); the real package against Chrome 157:
//.
test('axios: FormData posts as multipart, X-XSRF-TOKEN from the cookie on same-origin requests only', async () => {
  const other = origin.replace('127.0.0.1', 'localhost');
  const dir = ownProject({
    'node_modules/axios/package.json': JSON.stringify({ name: 'axios', version: '1.21.1', type: 'module', main: 'index.mjs' }),
    'node_modules/axios/index.mjs': `const hasBrowserEnv = typeof window !== 'undefined' && typeof document !== 'undefined';
const origin = (hasBrowserEnv && window.location.href) || 'http://localhost';
const isURLSameOrigin = hasBrowserEnv ? ((o) => (url) => { url = new URL(url, document.baseURI || origin); return o.protocol === url.protocol && o.host === url.host; })(new URL(origin)) : () => true;
const read = (name) => { if (typeof document === 'undefined') return null; const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)')); return m ? decodeURIComponent(m[1]) : null; };
const post = (url, data) => new Promise((resolve, reject) => {
  const xhr = new XMLHttpRequest(); xhr.open('POST', url);
  if (!(hasBrowserEnv && data instanceof FormData)) xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
  const token = hasBrowserEnv && isURLSameOrigin(url) && read('nn-a'); if (token) xhr.setRequestHeader('X-XSRF-TOKEN', token);
  xhr.onload = () => resolve(JSON.parse(xhr.responseText)); xhr.onerror = () => reject(new Error('network')); xhr.send(data);
});
export default { post, get: (url) => fetch(url) };
`,
    'app/data.tsx': `"use client";
import { useEffect } from "react";
import axios from "axios";
export default function Data() {
  useEffect(() => {
    const log = (globalThis.__axLog = {});
    const f = new FormData(); f.append("t", "1");
    axios.get("/set-cookie").then(() => Promise.all([axios.post("/echo", f), axios.post("/echo", "a=1"), axios.post(${JSON.stringify(other)} + "/echo", "a=1")]))
      .then(([form, same, other]) => { log.form = form.headers["content-type"]; log.body = form.body.slice(0, 2); log.same = same.headers["x-xsrf-token"] || null; log.other = other.headers["x-xsrf-token"] || null; log.done = true; },
        (e) => { log.error = String(e); log.done = true; });
  }, []);
  return <p>data</p>;
}
`,
    'scenario.js': `globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/data.tsx", "default", "{}", 1); }, drain: function () { return globalThis.__axLog && __axLog.done; } },
  { name: "axios", run: function () {
    var l = JSON.stringify(__axLog);
    nn.check(/^multipart\\/form-data; boundary=/.test(__axLog.form) && __axLog.body === "--", "FormData as multipart: " + l);
    nn.check(__axLog.same === "1", "X-XSRF-TOKEN on a same-origin POST: " + l);
    nn.check(__axLog.other === null, "no X-XSRF-TOKEN to another origin: " + l);
  } },
];`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web, [], 'no web island');
  const s = runScenario(outFile, path.join(dir, 'scenario.js'), { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-ax') });
  assert.ok(s.ok, s.output);
});
