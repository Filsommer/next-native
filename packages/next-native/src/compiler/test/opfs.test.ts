// The Origin Private File System (src/runtime/web/opfs.js over ios/Runtime/JS/Web/NNWebFileSystem.swift) in
// JavaScriptCore: files across two JS contexts (a relaunch), a writable's swap file renamed over the file on close, and
// nothing created by an app that never calls navigator.storage.getDirectory(). WPT fs/ runs through
//.
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/opfs.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const FIXTURES = fileURLToPath(new URL('../test-fixtures/', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-opfs-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function bundle() {
  const outFile = path.join(tmp, 'fixtures.js');
  if (fs.existsSync(outFile)) return outFile;
  const r = await buildIslands({ projectDir: FIXTURES, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  return outFile;
}

test('OPFS: files survive a new JS context; writes land on close', async () => {
  const file = await bundle();
  const dir = path.join(tmp, 'storage-a');
  const env = { NN_WEB_STORAGE: dir };
  const runs = [runScenario(file, 'opfs.js', env), runScenario(file, 'opfs.js', env)];
  assert.ok(runs.every((r) => r.ok), runs.map((r) => r.output).join('\n'));
  assert.match(runs[0].output, /PASS previous run: \[\] NotFoundError/);
  assert.match(runs[1].output, /PASS previous run: \["notes\/"\] run 1\n/);
  // on disk: the name percent-encoded (case-sensitive on any file system), no swap file left
  assert.equal(fs.readFileSync(path.join(dir, 'opfs/notes/%48ello %57orld.txt'), 'utf8'), 'run 1\nrun 2\n');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'opfs-swap')), []);
});

test('an app that never calls getDirectory creates no file system', async () => {
  const file = await bundle();
  const dir = path.join(tmp, 'storage-b');
  const r = runScenario(file, 'web-storage.js', { NN_WEB_STORAGE: dir });
  assert.ok(r.ok, r.output);
  assert.ok(!fs.existsSync(path.join(dir, 'opfs')), 'no opfs directory');
});

test('OPFS: names of any length and 12 levels of 100-character names (Chrome accepts both)', async () => {
  const file = await bundle();
  const dir = path.join(tmp, 'storage-names');
  const r = runScenario(file, 'opfs-names.js', { NN_WEB_STORAGE: dir });
  assert.ok(r.ok, r.output);
  assert.doesNotMatch(r.output, /FAIL/);
  assert.match(r.output, /PASS a file at depth 12: ok/);
  // on disk every name stays within NAME_MAX and the path within PATH_MAX; a short name keeps its readable form
  const names = fs.readdirSync(path.join(dir, 'opfs'));
  assert.ok(names.includes('%52eadme'), names.join(' '));
  assert.ok(names.every((n) => Buffer.byteLength(n) <= 64), names.join(' '));
});

// contrarian-review-merge sec (track 6, NNWebFileSystem.swift safeOffset): opfs.js lets any finite position or size
// through (position64), and MAIN's host converted it with off_t(number): 1e30 trapped there and the app died. Each of
// truncate / write at a position / seek + write with 1e30 now rejects (the host answers "invalid size" / "invalid
// offset"); the harness lives on, and truncate(1e6) still makes a 1 MB file. (Kotlin twin NNFileSystem.kt: toLong()
// saturates and the write fails with an IOException; no crash there.)
test('OPFS: a writable\'s truncate / write / seek at 1e30 rejects without killing the app; truncate(1e6) works', async () => {
  const file = await bundle();
  const dir = path.join(tmp, 'storage-huge');
  const scenario = path.join(tmp, 'opfs-huge.js');
  fs.writeFileSync(scenario, `function outcome(p) { return p.then(function () { return "ok"; }, function (e) { return e.name + ": " + e.message; }); }
globalThis.__scenario = [
  { name: "huge", run() {
    var R = globalThis.__oh = {};
    navigator.storage.getDirectory().then(async function (root) {
      var h = await root.getFileHandle("huge.bin", { create: true });
      var w = await h.createWritable(); R.truncate = await outcome(w.truncate(1e30)); await w.abort().catch(function () {});
      w = await h.createWritable(); R.write = await outcome(w.write({ type: "write", position: 1e30, data: "x" })); await w.abort().catch(function () {});
      w = await h.createWritable(); R.seek = await outcome(w.seek(1e30).then(function () { return w.write("x"); })); await w.abort().catch(function () {});
      w = await h.createWritable(); R.legit = await outcome(w.truncate(1e6).then(function () { return w.close(); }));
      R.size = (await h.getFile()).size;
    }).catch(function (e) { R.error = String(e); });
  } },
  { name: "answer", run() { var R = globalThis.__oh; nn.check(true, "OH " + JSON.stringify(R));
    ["truncate", "write", "seek"].forEach(function (k) { nn.check(R[k] && R[k] !== "ok", k + " at 1e30 rejects: " + R[k]); });
    nn.check(R.legit === "ok" && R.size === 1e6, "truncate(1e6): " + R.legit + " " + R.size); } },
];
`);
  const r = runScenario(file, scenario, { NN_WEB_STORAGE: dir }); // MAIN: throws "harness crashed" (the host trapped)
  console.log(r.output.split('\n').find((l) => l.includes('OH ')));
  assert.ok(r.ok, r.output);
});
