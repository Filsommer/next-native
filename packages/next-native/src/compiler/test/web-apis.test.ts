// Web APIs left out of release islands when no bundled code names them (compiler/web-apis.ts): which ones, the stub's
// message in JavaScriptCore, islands.webApis, and the table against runtime/web/index.js.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/web-apis.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { keptWebApis, PRUNABLE_WEB_APIS } from '../web-apis.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const RUNTIME = fileURLToPath(new URL('../../runtime/', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-web-apis-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const ALL = PRUNABLE_WEB_APIS.map((a) => a.api).sort();

function tempProject(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

// one island opens a WebSocket and listens to device motion (a string: the event's name); nothing names the others
const ISLANDS = {
  'app/live.tsx': `"use client";
import { useEffect } from "react";
export default function Live() {
  useEffect(() => {
    const ws = new WebSocket("wss://example.com");
    const tilt = () => {};
    window.addEventListener("devicemotion", tilt);
    return () => { ws.close(); window.removeEventListener("devicemotion", tilt); };
  }, []);
  return <p>live</p>;
}
`,
  'app/plain.tsx': '"use client";\nexport default function Plain() { return <p>{typeof location}</p>; }\n',
};

test('release split build: unnamed Web APIs become stubs that explain themselves; named ones stay', async () => {
  const dir = tempProject({
    ...ISLANDS,
    'scenario.js': `var thrown = function (f) { try { f(); return "none"; } catch (e) { return e.name + ": " + e.message; } };
globalThis.__scenario = [
  { name: "a computed name reaches the stub: its message, every time (never undefined)", run: function () {
    var first = thrown(function () { return globalThis["indexed" + "DB"]; });
    nn.check(first.indexOf("ReferenceError: next-native: IndexedDB is not in this app's islands bundle") === 0, first);
    nn.check(first.indexOf('"islands": { "webApis": ["IndexedDB"] }') > 0, first);
    nn.check(thrown(function () { return globalThis["indexed" + "DB"]; }) === first, "again");
    var opfs = thrown(function () { return navigator.storage.getDirectory(); });
    nn.check(opfs.indexOf("next-native: OPFS is not") > 0, opfs);
    var geo = thrown(function () { return navigator["geo" + "location"]; });
    nn.check(geo.indexOf("next-native: geolocation is not") > 0, geo);
  } },
  { name: "what stays: the named APIs, and the APIs that never left", run: function () {
    nn.check(typeof WebSocket === "function" && WebSocket.OPEN === 1, "WebSocket");
    nn.check(typeof DeviceMotionEvent === "function", "DeviceMotionEvent");
    nn.check(typeof URL === "function" && typeof fetch === "function" && typeof localStorage === "object", "the rest of runtime/web");
    // navigator.permissions no longer loads geolocation.js up front (permissions.js requires it for a geolocation query)
    navigator.permissions.query({ name: "notifications" }).then(function (s) { globalThis.__perm = s.state; });
  } },
  { name: "a permission other than geolocation answers without it", run: function () {
    nn.check(globalThis.__perm === "prompt", String(globalThis.__perm));
  } },
];
`,
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.webApisLeftOut, ALL.filter((a) => a !== 'WebSocket' && a !== 'DeviceMotion'));
  const chunk = (f: string) => fs.readFileSync(path.join(dir, 'out', 'islands/next-native', f), 'utf8');
  assert.ok(chunk('web/indexeddb.js').length < 600 && chunk('web/indexeddb.js').startsWith('(function (exports, require, module) {\n'));
  assert.ok(chunk('web/websocket.js').length > 2000, 'WebSocket kept');
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  assert.ok(s.ok, s.output);
});

test('islands.webApis keeps APIs ("all" or names, any case); lazy and dev builds keep everything', async () => {
  const dir = tempProject({ ...ISLANDS, 'next-native.config.json': JSON.stringify({ islands: { webApis: ['indexeddb', 'Geolocation'] } }) });
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out', 'islands.js'), mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.webApisLeftOut, ['BarcodeDetector', 'BroadcastChannel', 'EventSource', 'MediaRecorder', 'OPFS', 'RuntimeStylesheets', 'WakeLock', 'WebAudio', 'contacts', 'credentials']);
  fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ islands: { webApis: 'all' } }));
  const all = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out2', 'islands.js'), mode: 'release' });
  assert.equal(all.webApisLeftOut, undefined);
  fs.rmSync(path.join(dir, 'next-native.config.json'));
  for (const o of [{ mode: 'release', loading: 'lazy' }, { mode: 'dev' }] as const) {
    const b = await buildIslands({ projectDir: dir, outFile: path.join(dir, `out-${o.mode}`, 'islands.js'), ...o });
    assert.ok(b.ok, b.error);
    assert.equal(b.webApisLeftOut, undefined, o.mode);
  }
  const warnings: string[] = [];
  assert.deepEqual([...keptWebApis(['websocket', 'IndexedDb', 'fetch'], (m) => warnings.push(m))].sort(), ['IndexedDB', 'WebSocket']);
  assert.match(warnings.join(), /unknown Web API "fetch"/);
});

// passkeys skeptic §2.3: static reads of navigator.credentials other than `.credentials.get(` (a destructuring, a
// ternary, a guard) stubbed credentials.js, so the release app threw where dev worked; fetch's option alone still prunes it
test('credentials.js stays for every static read of navigator.credentials; fetch\'s credentials option alone drops it', async () => {
  const page = (body: string) => `"use client";\nimport { useEffect, useState } from "react";\nexport default function P() {\n  const [s, set] = useState("");\n  useEffect(() => { (async () => { ${body} })().catch((e) => set(String(e))); }, []);\n  return <p>{s}</p>;\n}\n`;
  const get = 'await cc.get({ publicKey: { challenge: new Uint8Array(32) } }); set("ok");';
  const cases: [string, string, boolean][] = [
    ['destructured', `const { credentials: cc } = navigator; ${get}`, true],
    ['ternary', `const cc = typeof navigator !== "undefined" ? navigator.credentials : null; ${get}`, true],
    ['guard, then destructured', `if (navigator.credentials === undefined) return; const { credentials: cc } = navigator; ${get}`, true],
    ['"in" guard, then destructured', `if (!("credentials" in navigator)) return; const { credentials: cc } = window.navigator; ${get}`, true],
    ['fetch option only', 'const init = { credentials: "include" }; const { credentials } = init; init.credentials = credentials; const r = await fetch("/x", init); set(String(r.status));', false],
  ];
  const got = await Promise.all(cases.map(async ([, body]) => {
    const dir = tempProject({ 'app/page.tsx': page(body) });
    const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out', 'islands.js'), mode: 'release' });
    assert.ok(r.ok, r.error);
    return !(r.webApisLeftOut ?? []).includes('credentials');
  }));
  assert.deepEqual(Object.fromEntries(cases.map(([name], i) => [name, got[i]])), Object.fromEntries(cases.map(([name, , kept]) => [name, kept])));
});

// every global runtime/web/index.js installs from a prunable module, and every lazy require of one in runtime/web,
// is something its API's names match (a new global or loader must keep the scan conservative)
test('the table covers runtime/web: index.js globals and lazy requires of each prunable module', () => {
  const index = fs.readFileSync(path.join(RUNTIME, 'web/index.js'), 'utf8');
  for (const api of PRUNABLE_WEB_APIS) {
    const base = path.basename(api.file);
    const globals = [...index.matchAll(new RegExp(`^\\s+(\\w+): \\(\\) => .*require\\("\\./${base.replace('.', '\\.')}"\\)`, 'gm'))].map((m) => m[1]);
    // (run-time stylesheets have no global: document-lite loads sheets.js for a connected <style>, `reached` below)
    if (api.api !== 'RuntimeStylesheets') assert.ok(globals.length, `${api.api}: index.js installs a global from ${base}`);
    // (WebAudio's globals exist only where its names do: webAudioMark, tested below)
    if (api.api !== 'WebAudio') for (const g of globals) assert.ok(api.names.test(g), `${api.api}: ${g}`);
  }
  // the other loaders, by what reaches them: a property name, an event name, a method
  const reached: Record<string, string> = { 'navigator.js': 'geolocation contacts navigator.credentials mediaDevices wakeLock', 'web-audio.js': 'createMediaStreamSource', 'window.js': 'devicemotion', 'storage-manager.js': 'estimate getDirectory', 'permissions.js': 'geolocation', 'document.js': 'document.createElement("style")' };
  for (const f of fs.readdirSync(path.join(RUNTIME, 'web'), { recursive: true, encoding: 'utf8' })) {
    if (!f.endsWith('.js') || f === 'index.js') continue;
    const src = fs.readFileSync(path.join(RUNTIME, 'web', f), 'utf8');
    for (const api of PRUNABLE_WEB_APIS) {
      if (f === path.basename(api.file) || !new RegExp(`require\\("[./]*${path.basename(api.file).replace('.', '\\.')}"\\)`).test(src)) continue;
      // clone.js / idb/value.js: a FileSystemHandle in a value, which only OPFS hands out
      if (api.api === 'OPFS' && /clone\.js$|value\.js$/.test(f)) continue;
      assert.ok(reached[path.basename(f)] && api.names.test(reached[path.basename(f)]), `${f} loads ${api.file}: add what reaches it to the names`);
    }
    // a static import of a prunable module keeps its chunk in every build (webApiPruning keeps imported chunks)
    for (const api of PRUNABLE_WEB_APIS) assert.ok(!new RegExp(`from "[./]*${path.basename(api.file).replace('.', '\\.')}"`).test(src), `${f} imports ${api.file}`);
  }
});

// Scripts of the server markup run natively in the islands' JS context without being bundled (a server component's
// inline <script>, its next/script): their files' code counts, and the app files they import (a script's text in a
// constant beside it). Comments count nowhere: Rolldown's rendered code has none, and the server files are read
// without them.
test('server-markup scripts keep the APIs they name; comments keep nothing', async () => {
  const dir = tempProject({
    'app/layout.tsx': `import { theme } from "./theme";
// new WebSocket("wss://x") /* indexedDB */
export default function Layout({ children }: { children: React.ReactNode }) {
  return <html><head><script dangerouslySetInnerHTML={{ __html: theme }} /></head><body>{children}</body></html>;
}
`,
    'app/theme.ts': 'export const theme = `if (typeof EventSource !== "undefined") document.documentElement.dataset.sse = "1";`;\n',
    'app/page.tsx': `import Script from "next/script";
import Plain from "./plain";
export default function Page() {
  return <><Script id="bc">{\`var bc = new BroadcastChannel("x");\`}</Script><Plain /></>;
}
`,
    'app/plain.tsx': `"use client";
// new WebSocket("wss://x")
/** uses geolocation */
/*! DeviceMotionEvent */
export default function Plain() { return <p>{typeof location}</p>; }
`,
    // a server file that renders no script: its names run on the server only
    'app/api/route.ts': 'export function GET() { return new Response(typeof indexedDB); }\n',
  });
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out', 'islands.js'), mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.webApisLeftOut, ['BarcodeDetector', 'DeviceMotion', 'IndexedDB', 'MediaRecorder', 'OPFS', 'RuntimeStylesheets', 'WakeLock', 'WebAudio', 'WebSocket', 'contacts', 'credentials', 'geolocation']);
});

// Web Audio's level-meter subset: its globals only where bundled code feeds a microphone stream into a graph; a playback
// library's feature test (howler / use-sound: `typeof AudioContext`, then createGain) finds none, as before the subset
test('WebAudio: AudioContext only for code that names createMediaStreamSource (release and dev builds)', async () => {
  const meter = '"use client";\nexport default function M() { return <button onClick={async () => { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); const c = new AudioContext(); c.createMediaStreamSource(s).connect(c.createAnalyser()); }}>m</button>; }\n';
  const sound = '"use client";\nexport default function S() { return <button onClick={() => { if (typeof AudioContext !== "undefined") new AudioContext().createGain(); }}>s</button>; }\n';
  const scenario = (want: string) => `globalThis.__scenario = [{ name: "typeof AudioContext", run: function () {
    nn.check([typeof AudioContext, typeof AnalyserNode, typeof MediaStreamAudioSourceNode].join() === "${want}", typeof AudioContext);
  } }];\n`;
  for (const [file, src, want] of [['app/meter.tsx', meter, 'function,function,function'], ['app/sound.tsx', sound, 'undefined,undefined,undefined']] as const) {
    const dir = tempProject({ [file]: src, 'scenario.js': scenario(want) });
    for (const mode of ['release', 'dev'] as const) {
      const outFile = path.join(dir, `out-${mode}`, 'islands.js');
      const r = await buildIslands({ projectDir: dir, outFile, mode });
      assert.ok(r.ok, r.error);
      if (mode === 'release') assert.equal(r.webApisLeftOut?.includes('WebAudio'), want.startsWith('undefined'), file);
      const s = runScenario(outFile, path.join(dir, 'scenario.js'));
      assert.ok(s.ok, `${file} ${mode}: ${s.output}`);
    }
  }
});

test('BarcodeDetector: kept where code names it or ImageBitmap; an Android release links ZXing only for BarcodeDetector', async () => {
  const { nativeUse } = await import('../native-use.ts');
  const build = async (files: Record<string, string>) => {
    const dir = tempProject(files);
    const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out', 'islands.js'), mode: 'release' });
    assert.ok(r.ok, r.error);
    return { left: r.webApisLeftOut ?? [], chunk: fs.readFileSync(path.join(dir, 'out', 'islands/next-native/web/barcode.js'), 'utf8'), zxing: nativeUse(dir, path.join(dir, 'out')).barcode };
  };
  const scan = await build({ 'app/scan.tsx': `"use client";
export default function Scan({ file }: { file: Blob }) {
  return <button onClick={async () => console.log(await new BarcodeDetector({ formats: ["qr_code"] }).detect(file))}>scan</button>;
}
` });
  assert.ok(!scan.left.includes('BarcodeDetector'));
  assert.equal(scan.zxing, true, 'code naming BarcodeDetector: the decoder');
  // Dexie's cloneable types (minified dexie: "…,ImageBitmap,ImageData,…".split(",").filter(n => globalThis[n])): the
  // chunk stays (a stub would throw on that read), the decoder does not join (+160 KiB)
  const dexie = await build({ 'app/db.tsx': `"use client";
const types = "Blob,File,ImageBitmap,ImageData,Map".split(",").filter((n) => (globalThis as any)[n]);
export default function Db() { return <p>{types.join(" ")}</p>; }
` });
  assert.ok(!dexie.left.includes('BarcodeDetector'), 'kept: Dexie reads globalThis.ImageBitmap');
  assert.equal(dexie.zxing, false, 'ImageBitmap alone: no decoder');
  const plain = await build({ 'app/plain.tsx': '"use client";\nexport default function Plain() { return <p>plain</p>; }\n' });
  assert.ok(plain.left.includes('BarcodeDetector'));
  assert.ok(plain.chunk.includes('BarcodeDetector is not in this app'), 'the stub');
  assert.equal(plain.zxing, false, 'the stub: no decoder');
});
