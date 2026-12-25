// IndexedDB (src/runtime/web/indexeddb.js) with write transactions that overlap, which all share one SQL transaction:
// `complete` only after its COMMIT, an abort that takes only its own writes and key generators with it, a database
// deleted meanwhile, and a failed BEGIN / COMMIT / undo. Over node:sqlite with the natives' contract (a batch of
// statements, "@reset"); a second connection reads what is really committed, and each JS context is a worker (a relaunch).
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/indexeddb-overlap.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { Worker } from 'node:worker_threads';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-idb-overlap-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const runtime = new URL('../../runtime/web/indexeddb.js', import.meta.url).href;
let files = 0;
const newFile = () => path.join(tmp, `${++files}.sqlite`);

const PRELUDE = `
const { DatabaseSync } = require('node:sqlite');
const { parentPort } = require('node:worker_threads');
const db = new DatabaseSync(FILE), other = new DatabaseSync(FILE);
db.exec('PRAGMA journal_mode=WAL');
let refuse = () => false; // a statement that fails (a full disk)
globalThis.__nnWeb = { idbExec(batch) {
  try {
    return JSON.stringify(JSON.parse(batch).map(([sql, ...args]) => {
      if (sql === '@reset') { try { db.exec('ROLLBACK'); } catch {} return null; }
      if (refuse(sql)) throw new Error('database or disk is full (code 13)');
      const s = db.prepare(sql);
      if (!sql.startsWith('SELECT')) { s.run(...args); return null; }
      return s.all(...args).map((row) => Object.values(row));
    }));
  } catch (e) { return JSON.stringify({ error: e.message }); }
} };
globalThis.reportError = () => {};
/** The records another connection sees: only what was committed. */
const committed = () => { try { return other.prepare('SELECT v FROM idb_records ORDER BY s, k').all().map((r) => JSON.parse(r.v)); } catch { return []; } };
const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = (e) => { e.preventDefault(); reject(r.error); }; });
const done = (tx) => new Promise((resolve) => { tx.oncomplete = () => resolve('complete'); tx.onabort = () => resolve('abort ' + (tx.error?.name ?? null)); });
const openDb = (name = 'notes', stores = ['a', 'b']) => {
  const r = indexedDB.open(name, 1);
  r.onupgradeneeded = () => { for (const s of stores) r.result.createObjectStore(s, { autoIncrement: true }); };
  return req(r);
};
const write = (conn, store) => { const tx = conn.transaction(store, 'readwrite'); return { tx, store: tx.objectStore(store), done: done(tx) }; };
/** Keeps a transaction running for \`n\` more requests, then \`then()\`. */
const busy = (w, n, then = () => {}) => { w.store.count().onsuccess = () => (n > 1 ? busy(w, n - 1, then) : then()); };
`;

/** Runs `body` (an async function's source) in a new JS context on the database file; its result. */
function context(file: string, body: string): Promise<any> {
  const code = `const FILE = ${JSON.stringify(file)};${PRELUDE}
    import(${JSON.stringify(runtime)}).then(async (m) => { globalThis.indexedDB = m.indexedDB; ${body} })
      .then((v) => parentPort.postMessage({ v }), (e) => parentPort.postMessage({ e: String(e?.stack ?? e) }));`;
  return new Promise((resolve, reject) => {
    const w = new Worker(code, { eval: true });
    w.on('message', (m) => { void w.terminate(); if (m.e) reject(new Error(m.e)); else resolve(m.v); });
    w.on('error', reject);
  });
}

test('`complete` fires after the COMMIT, also while another store is still being written', async () => {
  const file = newFile();
  const r = await context(file, `
    const conn = await openDb();
    const a = write(conn, 'a'), b = write(conn, 'b');
    a.store.add('important'); b.store.add('cache');
    busy(b, 12);
    await a.done;
    return committed();`); // and the app is killed here
  assert.ok(r.includes('important'), `at complete, on disk: ${JSON.stringify(r)}`);
  assert.equal(await context(file, `const conn = await openDb(); return req(conn.transaction('a').objectStore('a').get(1));`), 'important');
});

for (const [name, add, first] of [
  ['an aborted insert leaves the next id as it was', `b.store.add('gone')`, 1],
  ['an aborted explicit key of 2^53 does not exhaust the key generator', `b.store.add('gone', 2 ** 53)`, 1],
] as const) {
  test(name, async () => {
    const file = newFile();
    const r = await context(file, `
      const conn = await openDb();
      const a = write(conn, 'a'), b = write(conn, 'b');
      a.store.add('important'); ${add};
      busy(b, 12, () => b.tx.abort());
      return [await a.done, await b.done, committed()];`);
    assert.deepEqual(r, ['complete', 'abort null', ['important']]);
    // after a relaunch
    assert.equal(await context(file, `const conn = await openDb(); return req(write(conn, 'b').store.add('fresh'));`), first);
  });
}

test('a deleted database stays deleted when another database\'s transaction aborts', async () => {
  const file = newFile();
  const r = await context(file, `
    const conn = await openDb('cache');
    const secret = await openDb('session');
    const signIn = write(secret, 'a');
    signIn.store.add('token');
    await signIn.done;
    secret.close();
    const w = write(conn, 'a');
    await req(w.store.add('partial'));
    const deletion = req(indexedDB.deleteDatabase('session')).then(committed);
    busy(w, 12, () => w.tx.abort());
    return [await deletion, await w.done, (await indexedDB.databases()).map((d) => d.name)];`);
  assert.deepEqual(r, [[], 'abort null', ['cache']]);
  assert.deepEqual(await context(file, 'return (await indexedDB.databases()).map((d) => d.name);'), ['cache']);
});

test('a first write that fails (BEGIN refused) leaves no half-open transaction: an abort takes the later write along', async () => {
  const r = await context(newFile(), `
    const conn = await openDb();
    refuse = (sql) => sql === 'BEGIN';
    const w = write(conn, 'a');
    const error = await req(w.store.put('a', 1)).catch((e) => e.name);
    refuse = () => false;
    await req(w.store.put('b', 2));
    const before = committed();
    w.tx.abort();
    return [error, before, await w.done, committed()];`);
  assert.deepEqual(r, ['QuotaExceededError', [], 'abort null', []]);
});

test('a COMMIT that fails aborts every transaction it held, and the next write works', async () => {
  const file = newFile();
  const r = await context(file, `
    const conn = await openDb();
    refuse = (sql) => sql === 'COMMIT';
    const a = write(conn, 'a'), b = write(conn, 'b');
    a.store.add('one'); b.store.add('two');
    busy(b, 8);
    const ends = [await a.done, await b.done];
    refuse = () => false;
    const again = write(conn, 'a');
    const id = await req(again.store.add('three'));
    return [ends, id, await again.done, committed()];`);
  assert.deepEqual(r, [['abort QuotaExceededError', 'abort QuotaExceededError'], 1, 'complete', ['three']]);
});

test('an abort that cannot be undone alone aborts every transaction of its SQL transaction', async () => {
  const r = await context(newFile(), `
    const conn = await openDb('notes', ['a', 'b', 'c']);
    const a = write(conn, 'a'), b = write(conn, 'b'), c = write(conn, 'c');
    a.store.add('one'); b.store.add('two'); c.store.add('three');
    busy(c, 30);
    busy(b, 8, () => { refuse = (sql) => sql.startsWith('DELETE'); b.tx.abort(); refuse = () => false; });
    return [await a.done, await b.done, await c.done, committed()];`);
  assert.deepEqual(r, ['abort QuotaExceededError', 'abort null', 'abort QuotaExceededError', []]);
});

test('random overlapping transactions: what completed is on disk, what aborted left nothing (records, indexes, ids)', async () => {
  const file = newFile();
  const model = await context(file, `
    let seed = 7; const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
    const names = ['a', 'b', 'c'];
    const conns = [];
    for (const name of ['x', 'y']) {
      const r = indexedDB.open(name, 1);
      r.onupgradeneeded = () => { for (const s of names) r.result.createObjectStore(s, { autoIncrement: true }).createIndex('v', ''); };
      conns.push(await req(r));
    }
    // what each store holds once its transactions so far ended: changed only by a transaction that completed
    const model = {}; for (const c of conns) for (const s of names) model[c.name + s] = { rows: {}, gen: 1 };
    let value = 0; const wrong = [];
    const one = (conn, store) => {
      const w = write(conn, store), at = model[conn.name + store];
      let mine = null, left = 1 + rnd(9);
      const willAbort = rnd(3) === 0;
      const step = () => {
        mine ??= structuredClone(at); // (its store's earlier transactions ended)
        if (left-- <= 0) { if (willAbort) w.tx.abort(); return; }
        const v = 'v' + ++value, keys = Object.keys(mine.rows), k = keys.length ? Number(keys[rnd(keys.length)]) : 1;
        const op = rnd(5);
        let r;
        if (op < 2) { r = w.store.add(v); const id = mine.gen++; mine.rows[id] = v; }
        else if (op === 2) { r = w.store.put(v, k); mine.rows[k] = v; if (k >= mine.gen) mine.gen = k + 1; }
        else if (op === 3) { r = w.store.delete(k); delete mine.rows[k]; }
        else r = w.store.count();
        r.onsuccess = step;
      };
      w.store.count().onsuccess = step;
      return w.done.then((end) => {
        if (end !== (willAbort ? 'abort null' : 'complete')) wrong.push(end);
        if (willAbort) return;
        model[conn.name + store] = Object.assign(at, mine);
        const disk = committed();
        for (const v of Object.values(mine.rows)) if (!disk.includes(v)) wrong.push('complete without ' + v);
      });
    };
    for (let round = 0; round < 60; round++) {
      await Promise.all(Array.from({ length: 2 + rnd(6) }, () => one(conns[rnd(2)], names[rnd(3)])));
    }
    if (wrong.length) throw new Error(wrong.slice(0, 5).join('; '));
    return model;`);
  const disk = await context(file, `
    const out = {};
    for (const name of ['x', 'y']) {
      const conn = await openDb(name);
      for (const s of ['a', 'b', 'c']) {
        const store = () => conn.transaction(s).objectStore(s);
        const keys = await req(store().getAllKeys()), values = await req(store().getAll());
        const rows = Object.fromEntries(keys.map((k, i) => [k, values[i]]));
        if (JSON.stringify(await req(store().index('v').getAll())) !== JSON.stringify([...values].sort())) throw new Error('index of ' + name + s);
        out[name + s] = { rows, gen: await req(write(conn, s).store.add('next')) };
      }
    }
    return out;`);
  assert.deepEqual(disk, model);
});

for (const upgrade of [false, true]) {
  test(`a failed ${upgrade ? 'store drop' : 'database deletion'} cannot partially commit with another writer`, async () => {
    const file = newFile();
    const result = await context(file, `
      const open = indexedDB.open('notes', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('a').createIndex('value', '');
      const notes = await req(open);
      const save = write(notes, 'a');
      save.store.put('keep', 1);
      await save.done;
      notes.close();
      const otherDb = await openDb('other');
      const w = write(otherDb, 'a');
      await req(w.store.add('other'));
      busy(w, 10);
      // The first DELETE succeeded. Refuse the next one.
      refuse = sql => sql.startsWith('DELETE FROM ${upgrade ? 'idb_index' : 'idb_records'}');
      const drop = ${upgrade ? "indexedDB.open('notes', 2)" : "indexedDB.deleteDatabase('notes')"};
      drop.onupgradeneeded = () => drop.result.deleteObjectStore('a');
      const error = await req(drop).then(() => 'success', e => e.name);
      refuse = () => false;
      return [error, await w.done, committed()];`);
    const reopened = await context(file, `
      const notes = await req(indexedDB.open('notes'));
      return [notes.version, notes.objectStoreNames.contains('a') && await req(notes.transaction('a').objectStore('a').index('value').get('keep'))];`);
    assert.deepEqual(reopened, [1, 'keep']);
    assert.deepEqual(result, [upgrade ? 'AbortError' : 'QuotaExceededError', 'abort QuotaExceededError', ['keep']]);
  });
}
