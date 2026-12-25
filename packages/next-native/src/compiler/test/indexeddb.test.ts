// IndexedDB (src/runtime/web/indexeddb.js over ios/Runtime/JS/Web/NNWebIndexedDB.swift) in JavaScriptCore: the
// transaction lifetime (a test that fails if a transaction commits before its task's microtasks ran), abort, data
// across two JS contexts (a relaunch), and nothing opened by an app that never touches indexedDB.
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/indexeddb.test.ts
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const FIXTURES = fileURLToPath(new URL('../test-fixtures/', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-idb-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function bundle() {
  const outFile = path.join(tmp, 'fixtures.js');
  if (fs.existsSync(outFile)) return outFile;
  const r = await buildIslands({ projectDir: FIXTURES, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  return outFile;
}

test('IndexedDB: transaction lifetime, abort, data across JS contexts', async () => {
  const file = await bundle();
  const env = { NN_WEB_STORAGE: path.join(tmp, 'storage-a') };
  const runs = [runScenario(file, 'indexeddb.js', env), runScenario(file, 'indexeddb.js', env)];
  assert.ok(runs.every((r) => r.ok), runs.map((r) => r.output).join('\n'));
  assert.match(runs[0].output, /PASS previous run: 0 items/);
  assert.match(runs[1].output, /PASS previous run: 2 items \(a:2026-11-12T00:00:00.000Z, b:1970-01-01T00:00:00.000Z\)/);
});

test('an app that never touches indexedDB opens no database', async () => {
  const file = await bundle();
  const dir = path.join(tmp, 'storage-b');
  const r = runScenario(file, 'web-storage.js', { NN_WEB_STORAGE: dir });
  assert.ok(r.ok, r.output);
  assert.ok(!fs.existsSync(path.join(dir, 'indexeddb.sqlite')), 'no SQLite file');
});

test('idbExec runs only the backend\'s statements: ATTACH, VACUUM INTO, PRAGMA, a second statement are refused (review-2 #9)', async () => {
  const file = await bundle();
  const probe = fs.mkdtempSync(path.join(tmp, 'probe-'));
  const pre = path.join(probe, 'dir.js');
  const statements = fs.readFileSync(path.join(FIXTURES, 'idb-statements.json'), 'utf8');
  fs.writeFileSync(pre, `globalThis.__idbProbeDir = ${JSON.stringify(probe)};\nglobalThis.__idbStatements = ${statements};\n`);
  const r = runScenario(file, pre, 'idb-guard.js', { NN_WEB_STORAGE: path.join(tmp, 'storage-guard') });
  assert.ok(r.ok, r.output);
  assert.deepEqual(fs.readdirSync(probe).filter((f) => f !== 'dir.js'), [], 'no file made outside the database');
});

test('idb-statements.json is current with backend.js (node src/compiler/test-fixtures/idb-statements.gen.mjs)', () => {
  const r = spawnSync(process.execPath, [path.join(FIXTURES, 'idb-statements.gen.mjs'), '--check']);
  assert.equal(r.status, 0, 'regenerate the fixture: backend.js builds other SQL');
});
