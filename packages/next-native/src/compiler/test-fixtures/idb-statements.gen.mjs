// Writes idb-statements.json: every statement shape src/runtime/web/idb/backend.js builds and storage-manager.js' size
// query (allowed), and statements
// idbExec must refuse (iOS NNWebIndexedDB.allowed + its authorizer, Android js/NNIdbStatements.kt; review-2 #9).
// Run after a change to backend.js' SQL: node src/compiler/test-fixtures/idb-statements.gen.mjs (--check: exit 1 when
// the file differs; indexeddb.test.ts)
import fs from 'node:fs';
import * as b from '../../runtime/web/idb/backend.js';

const r = (lower, upper, lowerOpen = false, upperOpen = false) => ({ lower, upper, lowerOpen, upperOpen });
const ranges = [r(null, null), r('a', null, true), r(null, 'z', false, true), r('a', 'z')];
const allowed = new Set(['BEGIN', 'COMMIT', 'ROLLBACK']);
// storage-manager.js' estimate() reads the database's size through idb/backend.js' run()
for (const m of fs.readFileSync(new URL('../../runtime/web/storage-manager.js', import.meta.url), 'utf8').matchAll(/run\(\[\["(SELECT [^"]+)"\]\]\)/g)) allowed.add(m[1]);
// SCHEMA (not exported): its CREATE statements from the source
for (const m of fs.readFileSync(new URL('../../runtime/web/idb/backend.js', import.meta.url), 'utf8').matchAll(/^\s*\["(CREATE [^"]+)"\]/gm)) allowed.add(m[1]);
for (const f of Object.values(b.q)) {
  const out = f(3, 'n', 1, 'meta');
  for (const s of Array.isArray(out[0]) ? out : [out]) allowed.add(s[0]);
}
for (const rg of ranges) for (const desc of [false, true]) for (const values of [false, true]) for (const count of [0, 5]) {
  allowed.add(b.storeRange(1048577, rg, { count, desc, values })[0]);
  for (const unique of [false, true]) allowed.add(b.indexRange(1048578, 1048577, rg, { count, desc, unique, values })[0]);
}
for (const rg of ranges) { allowed.add(b.storeCount(1048577, rg)[0]); allowed.add(b.indexCount(1048578, rg)[0]); }
for (const direction of ['next', 'nextunique', 'prev', 'prevunique']) for (const keyOnly of [false, true]) for (const pos of [null, 'p']) {
  for (const index of [0, 1048578]) {
    const c = { index, store: 1048577, direction, keyOnly, range: r('a', 'z'), pos, opos: 'o' };
    allowed.add(b.cursorStep(c, undefined, undefined, 1)[0]);
    allowed.add(b.cursorStep(c, 'k', undefined, 2)[0]);
    allowed.add(b.cursorStep(c, 'k', 'pk', 3)[0]);
  }
}
const refused = [
  'ATTACH DATABASE ? AS x', 'attach ? as x', 'DETACH x', 'VACUUM', 'VACUUM INTO ?', 'PRAGMA writable_schema = 1',
  'PRAGMA journal_mode = DELETE', 'SELECT 1; ATTACH ? AS y', "INSERT INTO idb_records(s, k, v) VALUES(1, 'a', 'b'); ATTACH 'x' AS z",
  'CREATE TRIGGER idb_t AFTER INSERT ON idb_records BEGIN DELETE FROM idb_records; END', 'CREATE VIEW idb_v AS SELECT * FROM idb_records',
  'CREATE TABLE IF NOT EXISTS other(x)', 'CREATE TABLE other(x)', 'CREATE TEMP TABLE idb_t(x)', 'CREATE VIRTUAL TABLE idb_f USING fts5(x)',
  'DROP TABLE idb_records', 'ALTER TABLE idb_records RENAME TO x', 'UPDATE sqlite_master SET sql = 1', 'REPLACE INTO idb_records VALUES(1, 2, 3)',
  'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c LIMIT 3) SELECT count(*) FROM c', ' SELECT 1', 'select 1', 'BEGIN IMMEDIATE', 'SAVEPOINT a',
  'REINDEX', 'ANALYZE',
];
const file = new URL('./idb-statements.json', import.meta.url);
const text = JSON.stringify({ allowed: [...allowed].sort(), refused }, null, 1) + '\n';
if (process.argv.includes('--check')) process.exit(fs.readFileSync(file, 'utf8') === text ? 0 : 1);
fs.writeFileSync(file, text);
console.log(`${allowed.size} allowed, ${refused.length} refused`);
