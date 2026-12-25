// CompressionStream / DecompressionStream (src/runtime/web/compression.js over ios/Runtime/JS/Web/NNWebZlib.swift) in
// JavaScriptCore against Chrome 157's answers to the same probe (jsc/compression-probe.js; jsc/compression-chrome.json
// recorded): formats, constructor errors, round
// trips, WPT's vectors byte by byte, TypeErrors for corrupt / truncated / trailing / empty input and bad chunks, a
// response body piped through, 4 MiB inflated in 64 KiB chunks. (Lazy: islands.test's startup chunks list has no
// compression chunk.)
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/compression.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const FIXTURES = fileURLToPath(new URL('../test-fixtures/', import.meta.url));
const CHROME = JSON.parse(fs.readFileSync(new URL('./jsc/compression-chrome.json', import.meta.url), 'utf8'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-cs-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function bundle() {
  const outFile = path.join(tmp, 'fixtures.js');
  if (fs.existsSync(outFile)) return outFile;
  const r = await buildIslands({ projectDir: FIXTURES, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  return outFile;
}

test('Compression streams answer as Chrome 157', async () => {
  const r = runScenario(await bundle(), 'compression-probe.js', 'compression.js');
  const line = r.output.split('\n').find((l) => l.includes('CS {'));
  assert.ok(line, r.output.split('\n').filter((l) => /FAIL|EXCEPTION|Error/.test(l)).join('\n').slice(0, 4000));
  const got = JSON.parse(line.slice(line.indexOf('CS ') + 3));
  const { browser, wasm, header, ...want } = CHROME;
  void browser;
  // engine facts, not the API: WebAssembly (JavaScriptCore on macOS has it), the gzip header's OS byte (zlib's build)
  assert.equal(typeof got.wasm, 'string');
  void wasm;
  assert.equal(got.header.gzip.slice(0, 18), header.gzip.slice(0, 18));
  assert.equal(got.header.deflate, header.deflate);
  const diff = Object.keys(want).filter((k) => JSON.stringify(got[k]) !== JSON.stringify(want[k])).map((k) => `${k}: ${JSON.stringify(got[k])} (Chrome ${JSON.stringify(want[k])})`);
  assert.deepEqual(diff, []);
});


// contrarian-review-merge sec (track 6, NNWebZlib.swift maxOutputBytes / nn_js_host.c NN_ZLIB_MAX_OUT): one written chunk
// of a gzip of 100 MiB of zeros (102 KB) inflated whole in one native call on MAIN (100 MiB for 102 KB from any server
// a fetch reaches; 1 MB of gzip: 1 GB). It fails with Chrome's TypeError name and the natives' "Out of memory." now; a
// chunk inflating to 20 MiB and compressing a 1 MiB chunk work as before.
test('DecompressionStream: one chunk inflating past 64 MiB rejects with TypeError "Out of memory."; 20 MiB still inflates; 1 MiB compresses', async () => {
  const zlib = await import('node:zlib');
  const hex = (n: number) => zlib.gzipSync(Buffer.alloc(n * 2 ** 20)).toString('hex');
  const scenario = path.join(tmp, 'zlib-cap.js');
  fs.writeFileSync(scenario, `var BOMB = "${hex(100)}", LEGIT = "${hex(20)}";
var bytes = function (h) { var b = new Uint8Array(h.length / 2); for (var i = 0; i < b.length; i++) b[i] = parseInt(h.substr(i * 2, 2), 16); return b; };
async function inflate(gz) {
  var ds = new DecompressionStream("gzip"), w = ds.writable.getWriter(), r = ds.readable.getReader(), n = 0;
  w.write(gz).catch(function () {}); w.close().catch(function () {});
  try { for (;;) { var x = await r.read(); if (x.done) break; n += x.value.byteLength; } return "inflated " + n; } catch (e) { return e.name + ": " + e.message + " after " + n; }
}
async function roundTrip() {
  var big = new Uint8Array(1 << 20); for (var i = 0; i < big.length; i++) big[i] = (i * 7) & 255;
  var cs = new CompressionStream("gzip"), w = cs.writable.getWriter(), r = cs.readable.getReader(), parts = [], n = 0;
  w.write(big); w.close();
  for (;;) { var x = await r.read(); if (x.done) break; parts.push(x.value); n += x.value.byteLength; }
  var gz = new Uint8Array(n), at = 0; parts.forEach(function (p) { gz.set(p, at); at += p.byteLength; });
  return (await inflate(gz)) + " from " + n;
}
globalThis.__scenario = [
  { name: "run", run() { var R = globalThis.__zr = {}; inflate(bytes(BOMB)).then(function (s) { R.bomb = s; }); inflate(bytes(LEGIT)).then(function (s) { R.legit = s; }); roundTrip().then(function (s) { R.trip = s; }, function (e) { R.trip = String(e); }); } },
  { name: "answer", run() { var R = globalThis.__zr; nn.check(true, "ZR " + JSON.stringify(R));
    nn.check(R.bomb === "TypeError: Out of memory. after 0", "100 MiB bomb: " + R.bomb);
    nn.check(R.legit === "inflated " + 20 * 1048576, "20 MiB: " + R.legit);
    nn.check(/^inflated 1048576 from /.test(R.trip), "1 MiB round trip: " + R.trip); } },
];
`);
  const r = runScenario(await bundle(), scenario);
  console.log(r.output.split('\n').find((l) => l.includes('ZR ')));
  assert.ok(r.ok, r.output.split('\n').filter((l) => /ZR|FAIL|EXCEPTION|crash/.test(l)).join('\n').slice(0, 2000));
});
