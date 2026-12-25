// IndexedDB (W3C IndexedDB 3.0) for the native JS runtime of both twins: the API's semantics live here, records in
// SQLite behind idb/backend.js. Nothing loads before a page touches `indexedDB` (web/index.js: lazy globals), and the
// SQLite file opens on the first request.
//
// Transactions follow the spec's lifetime: active in the task that created them and while a request's event is
// dispatched, including that task's microtasks (they become inactive in the next task, which also runs the next
// request), auto-committed once inactive with no request left. Scheduling: a transaction waits for every earlier
// unfinished one of the same database whose scope overlaps, unless both are readonly. Writes go straight to SQLite
// inside one SQL transaction (BEGIN at the first write, COMMIT when no writing IndexedDB transaction is live, which
// `complete` of every transaction in it waits for); an abort rolls back (the only writer) or replays the transaction's
// undo log (other writers interleaved). Events: success / error at the request with the transaction and its connection
// as parents (capture and bubbling), complete / abort at the transaction, versionchange / close at the connection,
// blocked / upgradeneeded at an open request.
import { DOMException, Event, EventTarget, defineEventHandlers, dispatchPath } from "./events.js";
import {
  IDBKeyRange, NO_VALUE, canInject, compareEncoded, decodeKey, encodeKey, extractKey, indexKeys, injectKey, keyPathValue,
  normalizeKeyPath, potentiallyRange, requireKey, toRange, validKeyPath,
} from "./idb/keys.js";
import { deserialize, serialize } from "./idb/value.js";
import { ID_SPAN, cursorStep, indexCount, indexRange, json, q, run, storeCount, storeRange } from "./idb/backend.js";

export { IDBKeyRange };

const S = Symbol("idb");
const INTERNAL = Symbol("internal");
const err = (name, message) => new DOMException(message, name);
const inactive = () => err("TransactionInactiveError", "The transaction is not active.");
const deletedErr = () => err("InvalidStateError", "The object store or index has been deleted.");
const MAX_GEN = 2 ** 53;
const task = () => new Promise((r) => setTimeout(r, 0));
const illegal = () => { throw new TypeError("Illegal constructor"); };

function enforceRange(v, what, max = 0xffffffff) {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new TypeError(`${what} is not finite.`);
  const t = Math.trunc(n);
  if (t < 0 || t > max) throw new TypeError(`${what} is outside the accepted range.`);
  return t;
}
const DIRECTIONS = ["next", "nextunique", "prev", "prevunique"];
function direction(v) {
  const d = v === undefined ? "next" : String(v);
  if (!DIRECTIONS.includes(d)) throw new TypeError(`The provided value '${d}' is not a valid enum value of type IDBCursorDirection.`);
  return d;
}
function storageError(e) {
  if (e instanceof DOMException) return e;
  if (e && e.storage) return err(e.full ? "QuotaExceededError" : "UnknownError", e.message);
  return e;
}

// ---- DOMStringList, IDBRecord, events -----------------------------------------------------------------------------

export class DOMStringList {
  constructor() { illegal(); }
  get length() { return this[S].length; }
  item(i) { return this[S][i >>> 0] ?? null; }
  contains(s) { return this[S].includes(String(s)); }
  [Symbol.iterator]() { return this[S][Symbol.iterator](); }
  get [Symbol.toStringTag]() { return "DOMStringList"; }
}
function stringList(names) {
  const list = Object.create(DOMStringList.prototype);
  const sorted = [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  Object.defineProperty(list, S, { value: sorted });
  sorted.forEach((n, i) => Object.defineProperty(list, i, { value: n, enumerable: true }));
  return list;
}

export class IDBRecord {
  constructor() { illegal(); }
  get key() { return this[S].key; }
  get primaryKey() { return this[S].primaryKey; }
  get value() { return this[S].value; }
  get [Symbol.toStringTag]() { return "IDBRecord"; }
}
function record(key, primaryKey, value) {
  const r = Object.create(IDBRecord.prototype);
  Object.defineProperty(r, S, { value: { key, primaryKey, value } });
  return r;
}

export class IDBVersionChangeEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    Object.defineProperty(this, S, { value: { oldVersion: Number(init.oldVersion ?? 0), newVersion: init.newVersion == null ? null : Number(init.newVersion) } });
  }
  get oldVersion() { return this[S].oldVersion; }
  get newVersion() { return this[S].newVersion; }
  get [Symbol.toStringTag]() { return "IDBVersionChangeEvent"; }
}

function trusted(e) { e.isTrusted = true; return e; }
const plainEvent = (type, bubbles = false, cancelable = false) => trusted(new Event(type, { bubbles, cancelable }));
const versionEvent = (type, oldVersion, newVersion) => trusted(new IDBVersionChangeEvent(type, { oldVersion, newVersion }));

// ---- databases and the SQL transaction ----------------------------------------------------------------------------

const dbs = new Map(); // name -> { name, key, id, version, meta: { n, stores: Map }, conns: Set, waiters: [] }
const queues = new Map(); // name -> pending open / delete steps (the spec's connection queue)
const live = []; // unfinished transactions, in creation order
let lastDbId = -1;
// The open SQL transaction: `all` that wrote in it, the `writers` still running, the databases whose row (schema, key
// generators) its COMMIT saves, and what the ended ones wait for (called after the COMMIT, with its error if it failed).
// Schema deletes have no undo log. Run them with COMMIT so a failed batch rolls back every statement.
const sqlTx = { drops: [], open: false, writers: new Set(), all: new Set(), rows: new Set(), ended: [] };

function loadDb(name) {
  if (dbs.has(name)) return dbs.get(name);
  const key = encodeKey(name);
  const row = run([q.database(key)])[0][0];
  if (!row) return null;
  const saved = JSON.parse(row[2]);
  const db = { name, key, id: row[0], version: row[1], meta: { n: saved.n, stores: new Map() }, conns: new Set(), waiters: [] };
  for (const s of saved.stores) {
    const store = { name: s.name, n: s.n, id: db.id * ID_SPAN + s.n, keyPath: s.keyPath, autoIncrement: s.autoIncrement, gen: s.gen ?? Infinity, indexes: new Map(), live: new Set(), deleted: false };
    for (const ix of s.indexes) store.indexes.set(ix.name, { ...ix, id: db.id * ID_SPAN + ix.n, deleted: false });
    store.live = new Set(store.indexes.values());
    db.meta.stores.set(s.name, store);
  }
  dbs.set(name, db);
  return db;
}

function newDb(name) {
  if (lastDbId < 0) lastDbId = run([q.maxId()])[0][0][0];
  const db = { name, key: encodeKey(name), id: ++lastDbId, version: 0, meta: { n: 1, stores: new Map() }, conns: new Set(), waiters: [], created: true };
  dbs.set(name, db);
  return db;
}

function saveStatement(db) {
  const gens = new Map(); // stores a transaction still runs on: their key generator as before it (it may abort)
  for (const tx of live) if (!tx[S].ended) for (const [store, gen] of tx[S].gens) gens.set(store, gen);
  const stores = [...db.meta.stores.values()].map((s) => ({
    name: s.name, n: s.n, keyPath: s.keyPath, autoIncrement: s.autoIncrement, gen: gens.get(s) ?? s.gen,
    indexes: [...s.indexes.values()].map((ix) => ({ name: ix.name, n: ix.n, keyPath: ix.keyPath, unique: ix.unique, multiEntry: ix.multiEntry })),
  }));
  return q.saveDatabase(db.id, db.key, db.version, json({ n: db.meta.n, stores }));
}

/** Runs writes of `tx` inside the SQL transaction (opening it). */
function write(tx, statements) {
  if (!statements.length) return;
  const opens = !sqlTx.open;
  sqlTx.open = true;
  sqlTx.writers.add(tx);
  sqlTx.all.add(tx);
  try {
    run(opens ? [["BEGIN"], ...statements] : statements);
  } catch (e) {
    if (opens) rollback(); // no SQL transaction for the next write to believe in
    throw e;
  }
}

/** Ends the SQL transaction without its writes, if there is one ("@reset"); returns what waited for its COMMIT. */
function rollback() {
  sqlTx.open = false;
  sqlTx.drops.length = 0;
  for (const set of [sqlTx.writers, sqlTx.all, sqlTx.rows]) set.clear();
  try { run([["@reset"]]); } catch (e) { globalThis.reportError?.(e); }
  return sqlTx.ended.splice(0);
}

/** `tx` writes nothing more; `done(error)` once its writes are committed: at once when it is the last writer. */
function sqlSettle(tx, done) {
  sqlTx.writers.delete(tx);
  if (done) sqlTx.ended.push(done);
  if (sqlTx.writers.size) return;
  let error = null;
  try {
    if (sqlTx.open || sqlTx.rows.size || sqlTx.drops.length) {
      run([...(sqlTx.open ? [] : [["BEGIN"]]), ...sqlTx.drops, ...[...sqlTx.rows].map(saveStatement), ["COMMIT"]]);
      sqlTx.drops.length = 0;
    }
    sqlTx.open = false;
    sqlTx.all.clear();
    sqlTx.rows.clear();
  } catch (e) { error = storageError(e); }
  for (const f of error ? rollback() : sqlTx.ended.splice(0)) f(error);
}

/** Writes or deletes (`text` null) one record with its index entries. `old`: the record existed. */
function recordStatements(store, k, text, value, old) {
  const out = [];
  const indexes = [...store.live];
  if (old) for (const ix of indexes) out.push(q.unindex(ix.id, k));
  if (text === null) { out.push(q.del(store.id, k)); return out; }
  out.push(q.put(store.id, k, text));
  for (const ix of indexes) for (const ik of indexKeys(value, ix.keyPath, ix.multiEntry)) out.push(q.index(ix.id, ik, k));
  return out;
}

// ---- IDBFactory ---------------------------------------------------------------------------------------------------

function enqueue(name, step) {
  let queue = queues.get(name);
  if (!queue) queues.set(name, (queue = []));
  queue.push(step);
  if (queue.length === 1) drain(name, queue);
}
async function drain(name, queue) {
  while (queue.length) {
    await task();
    try { await queue[0](); } catch (e) { globalThis.reportError?.(e); }
    queue.shift();
  }
  queues.delete(name);
}

export class IDBFactory {
  constructor() { illegal(); }

  open(name, version) {
    if (arguments.length === 0) throw new TypeError("IDBFactory.open: 1 argument required");
    name = String(name);
    if (version !== undefined) {
      version = enforceRange(version, "version", Number.MAX_SAFE_INTEGER);
      if (version === 0) throw new TypeError("The version provided must not be 0.");
    }
    const request = makeRequest(IDBOpenDBRequest.prototype, null, null);
    enqueue(name, () => openDatabase(request, name, version));
    return request;
  }

  deleteDatabase(name) {
    if (arguments.length === 0) throw new TypeError("IDBFactory.deleteDatabase: 1 argument required");
    name = String(name);
    const request = makeRequest(IDBOpenDBRequest.prototype, null, null);
    enqueue(name, () => deleteDatabase(request, name));
    return request;
  }

  databases() {
    // the committed databases now (an upgrade's database row is only written when it commits)
    let list, error;
    try { list = run([q.databases()])[0].map((row) => ({ name: decodeKey(row[1]), version: row[2] })); } catch (e) { error = storageError(e); }
    return task().then(() => { if (error) throw error; return list; });
  }

  cmp(first, second) {
    if (arguments.length < 2) throw new TypeError("IDBFactory.cmp: 2 arguments required");
    return compareEncoded(requireKey(first), requireKey(second));
  }

  get [Symbol.toStringTag]() { return "IDBFactory"; }
}

export const indexedDB = Object.create(IDBFactory.prototype);

function finishRequest(request, result, error) {
  const r = request[S];
  r.done = true;
  r.result = result;
  r.error = error;
}

async function waitForOthers(db, conn, oldVersion, newVersion, request) {
  const others = () => [...db.conns].filter((c) => c !== conn && !c[S].closed);
  const open = others();
  if (!open.length) return;
  // blocked is decided once the versionchange handlers and their microtasks ran, before any later task (a close in
  // a timer the handler set is too late, as in browsers)
  const check = task();
  for (const c of open) if (!c[S].closePending) dispatchPath(c, versionEvent("versionchange", oldVersion, newVersion), []);
  await check;
  if (!others().length) return;
  dispatchPath(request, versionEvent("blocked", oldVersion, newVersion), []);
  while (others().length) await new Promise((resolve) => db.waiters.push(resolve));
}

async function openDatabase(request, name, version) {
  let db;
  try { db = loadDb(name); } catch (e) { return fail(request, storageError(e)); }
  if (version === undefined) version = db ? db.version : 1;
  if (db && db.version > version) return fail(request, err("VersionError", `The requested version (${version}) is less than the existing version (${db.version}).`));
  if (!db) {
    try { db = newDb(name); } catch (e) { return fail(request, storageError(e)); }
  }
  const conn = makeConnection(db);
  if (version > db.version) {
    await waitForOthers(db, conn, db.version, version, request);
    const aborted = await upgrade(request, conn, version);
    if (aborted) return fail(request, err("AbortError", "The version change transaction was aborted."));
    if (conn[S].closePending) {
      closed(conn);
      return fail(request, err("AbortError", "The connection was closed before the upgrade finished."));
    }
  }
  finishRequest(request, conn, null);
  dispatchPath(request, plainEvent("success"), []);
}

function fail(request, error) {
  finishRequest(request, undefined, error);
  dispatchPath(request, plainEvent("error", true, true), []);
}

async function upgrade(request, conn, version) {
  const db = conn[S].db;
  const oldVersion = db.version;
  db.version = conn[S].version = version;
  const tx = makeTransaction(conn, [...db.meta.stores.keys()], "versionchange", "default");
  tx[S].request = request;
  tx[S].oldVersion = oldVersion;
  tx[S].snapshot = snapshot(db);
  conn[S].upgrade = tx;
  const r = request[S];
  r.transaction = tx;
  finishRequest(request, conn, null);
  const done = new Promise((resolve) => (tx[S].onFinish = resolve));
  tx[S].state = "active";
  wake(tx);
  if (dispatchPath(request, versionEvent("upgradeneeded", oldVersion, version), [])) abort(tx, err("AbortError", "An exception was thrown in an upgradeneeded handler."));
  const aborted = await done;
  r.transaction = null;
  conn[S].upgrade = null;
  return aborted;
}

async function deleteDatabase(request, name) {
  let db;
  try { db = loadDb(name); } catch (e) { return fail(request, storageError(e)); }
  const oldVersion = db ? db.version : 0;
  if (db) {
    await waitForOthers(db, null, oldVersion, null, request);
    // inside the SQL transaction of whatever writes now (another database's abort would bring the rows back)
    sqlTx.drops.push(...q.dropDatabase(db.id));
    const error = await new Promise((resolve) => sqlSettle(null, resolve));
    if (error) return fail(request, error);
    dbs.delete(name);
  }
  finishRequest(request, undefined, null);
  dispatchPath(request, versionEvent("success", oldVersion, null), []);
}

// ---- IDBRequest ---------------------------------------------------------------------------------------------------

export class IDBRequest extends EventTarget {
  constructor() { super(); illegal(); }
  get result() { if (!this[S].done) throw err("InvalidStateError", "The request has not finished."); return this[S].result; }
  get error() { if (!this[S].done) throw err("InvalidStateError", "The request has not finished."); return this[S].error; }
  get source() { return this[S].source; }
  get transaction() { return this[S].transaction; }
  get readyState() { return this[S].done ? "done" : "pending"; }
  get [Symbol.toStringTag]() { return "IDBRequest"; }
}
defineEventHandlers(IDBRequest.prototype, ["success", "error"]);

export class IDBOpenDBRequest extends IDBRequest {
  get [Symbol.toStringTag]() { return "IDBOpenDBRequest"; }
}
defineEventHandlers(IDBOpenDBRequest.prototype, ["blocked", "upgradeneeded"]);

function makeRequest(proto, source, tx) {
  const r = Object.create(proto);
  Object.defineProperty(r, S, { value: { source, transaction: tx, done: false, result: undefined, error: null } });
  return r;
}

/** Queues an operation on a transaction; `op()` returns the result or throws a DOMException. */
function queueRequest(tx, source, op, request) {
  request = request || makeRequest(IDBRequest.prototype, source, tx);
  tx[S].queue.push({ request, op });
  wake(tx);
  return request;
}

// ---- IDBDatabase --------------------------------------------------------------------------------------------------

export class IDBDatabase extends EventTarget {
  constructor() { super(); illegal(); }
  get name() { return this[S].db.name; }
  get version() { return this[S].version; }
  get objectStoreNames() {
    const c = this[S];
    if (c.closed && c.names) return stringList(c.names);
    return stringList([...c.db.meta.stores.keys()]);
  }

  createObjectStore(name, options = {}) {
    if (arguments.length === 0) throw new TypeError("IDBDatabase.createObjectStore: 1 argument required");
    name = String(name);
    const keyPath = normalizeKeyPath(options?.keyPath);
    const autoIncrement = !!options?.autoIncrement;
    const tx = this[S].upgrade;
    if (!tx) throw err("InvalidStateError", "The database is not running a version change transaction.");
    if (tx[S].state !== "active") throw inactive();
    if (keyPath !== null && !validKeyPath(keyPath)) throw err("SyntaxError", "The keyPath argument contains an invalid key path.");
    const meta = this[S].db.meta;
    if (meta.stores.has(name)) throw err("ConstraintError", `An object store with the name '${name}' already exists.`);
    if (autoIncrement && (keyPath === "" || Array.isArray(keyPath))) throw err("InvalidAccessError", "autoIncrement requires a non-empty, non-array key path.");
    const n = meta.n++;
    // `live`: the indexes requests maintain, which change in request order (createIndex / deleteIndex queue it)
    const store = { name, n, id: this[S].db.id * ID_SPAN + n, keyPath, autoIncrement, gen: 1, indexes: new Map(), live: new Set(), deleted: false, created: tx };
    meta.stores.set(name, store);
    tx[S].scope.push(name);
    return storeHandle(tx, store);
  }

  deleteObjectStore(name) {
    if (arguments.length === 0) throw new TypeError("IDBDatabase.deleteObjectStore: 1 argument required");
    name = String(name);
    const tx = this[S].upgrade;
    if (!tx) throw err("InvalidStateError", "The database is not running a version change transaction.");
    if (tx[S].state !== "active") throw inactive();
    const meta = this[S].db.meta;
    const store = meta.stores.get(name);
    if (!store) throw err("NotFoundError", `No object store named '${name}'.`);
    meta.stores.delete(name);
    store.deleted = true;
    for (const ix of store.indexes.values()) ix.deleted = true;
    tx[S].dropped.push(store);
  }

  transaction(storeNames, mode = "readonly", options = {}) {
    if (arguments.length === 0) throw new TypeError("IDBDatabase.transaction: 1 argument required");
    mode = String(mode);
    if (mode !== "readonly" && mode !== "readwrite" && mode !== "versionchange") throw new TypeError(`The provided value '${mode}' is not a valid enum value of type IDBTransactionMode.`);
    const durability = options?.durability === undefined ? "default" : String(options.durability);
    if (!["default", "strict", "relaxed"].includes(durability)) throw new TypeError(`The provided value '${durability}' is not a valid enum value of type IDBTransactionDurability.`);
    const c = this[S];
    if (c.upgrade) throw err("InvalidStateError", "A version change transaction is running.");
    if (c.closePending || c.closed) throw err("InvalidStateError", "The database connection is closing.");
    const names = typeof storeNames === "string" ? [storeNames] : [...new Set(Array.from(storeNames, String))];
    for (const n of names) if (!c.db.meta.stores.has(n)) throw err("NotFoundError", `No object store named '${n}'.`);
    if (!names.length) throw err("InvalidAccessError", "The storeNames parameter was empty.");
    if (mode === "versionchange") throw new TypeError("The mode 'versionchange' cannot be requested.");
    return makeTransaction(this, names, mode, durability);
  }

  close() {
    const c = this[S];
    if (c.closePending) return;
    c.closePending = true;
    c.names = [...c.db.meta.stores.keys()];
    if (!c.txs.size) closed(this);
  }

  get [Symbol.toStringTag]() { return "IDBDatabase"; }
}
defineEventHandlers(IDBDatabase.prototype, ["abort", "close", "error", "versionchange"]);

function makeConnection(db) {
  const conn = Object.create(IDBDatabase.prototype);
  Object.defineProperty(conn, S, { value: { db, version: db.version, closePending: false, closed: false, txs: new Set(), upgrade: null, names: null } });
  db.conns.add(conn);
  return conn;
}

function closed(conn) {
  const c = conn[S];
  if (c.closed) return;
  c.closePending = c.closed = true;
  c.names ||= [...c.db.meta.stores.keys()];
  c.db.conns.delete(conn);
  const waiters = c.db.waiters.splice(0);
  for (const w of waiters) w();
}

// ---- IDBTransaction -----------------------------------------------------------------------------------------------

export class IDBTransaction extends EventTarget {
  constructor() { super(); illegal(); }
  get objectStoreNames() {
    const t = this[S];
    return stringList(t.mode !== "versionchange" ? t.scope : t.names || [...t.conn[S].db.meta.stores.keys()]);
  }
  get mode() { return this[S].mode; }
  get durability() { return this[S].durability; }
  get db() { return this[S].conn; }
  get error() { return this[S].error; }

  objectStore(name) {
    if (arguments.length === 0) throw new TypeError("IDBTransaction.objectStore: 1 argument required");
    name = String(name);
    const t = this[S];
    if (t.state === "finished") throw err("InvalidStateError", "The transaction has finished.");
    const store = t.conn[S].db.meta.stores.get(name);
    if (!store || (t.mode !== "versionchange" && !t.scope.includes(name))) throw err("NotFoundError", `No object store named '${name}' in this transaction.`);
    return storeHandle(this, store);
  }

  commit() {
    const t = this[S];
    if (t.state !== "active") throw err(t.state === "finished" ? "InvalidStateError" : "InvalidStateError", "The transaction is not active.");
    t.state = "committing";
    wake(this);
  }

  abort() {
    const t = this[S];
    if (t.state === "finished" || t.state === "committing") throw err("InvalidStateError", "The transaction has finished or is committing.");
    abort(this, null);
  }

  get [Symbol.toStringTag]() { return "IDBTransaction"; }
}
defineEventHandlers(IDBTransaction.prototype, ["abort", "complete", "error"]);

function makeTransaction(conn, scope, mode, durability) {
  const tx = Object.create(IDBTransaction.prototype);
  Object.defineProperty(tx, S, {
    value: {
      conn, scope: [...scope].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), mode, durability, state: "active", error: null, queue: [], timer: 0,
      started: false, ended: false, handles: new Map(), undo: [], gens: new Map(), dirty: false, dropped: [], request: null, snapshot: null, onFinish: null,
    },
  });
  conn[S].txs.add(tx);
  live.push(tx);
  if (mode === "versionchange" || canStart(tx)) tx[S].started = true;
  wake(tx);
  return tx;
}

function canStart(tx) {
  const t = tx[S];
  const db = t.conn[S].db;
  for (const other of live) {
    if (other === tx) return true;
    const o = other[S];
    if (o.conn[S].db !== db || (o.mode === "readonly" && t.mode === "readonly")) continue;
    if (o.mode === "versionchange" || t.scope.some((n) => o.scope.includes(n))) return false;
  }
  return true;
}

function wake(tx) {
  const t = tx[S];
  if (!t.timer && t.state !== "finished") t.timer = setTimeout(() => tick(tx), 0);
}

/** One task of a transaction's life: ends the previous task's activity, then runs its next request or commits. */
function tick(tx) {
  const t = tx[S];
  t.timer = 0;
  if (t.state === "finished") return;
  if (t.state === "active") { // the task that last used it ended: the next request runs in a later task
    t.state = "inactive";
    if (t.started && !t.queue.length) commit(tx); // auto-commit starts at once (abort() now throws)
    else if (t.started) wake(tx);
    return;
  }
  if (!t.started) return;
  if (t.queue.length) {
    const { request, op } = t.queue.shift();
    let result, error = null;
    try { result = op(); } catch (e) { error = storageError(e); }
    if (t.state === "finished") return;
    if (!request) { // internal steps (index population)
      if (error) abort(tx, error);
      else wake(tx);
      return;
    }
    finishRequest(request, error ? undefined : result, error);
    if (t.state === "inactive") t.state = "active";
    wake(tx);
    const parents = [tx, t.conn];
    if (error) {
      const event = plainEvent("error", true, true);
      const threw = dispatchPath(request, event, parents);
      if (t.state === "finished") return;
      if (threw) abort(tx, err("AbortError", "An exception was thrown in an error handler."));
      else if (!event.defaultPrevented) abort(tx, error);
    } else if (dispatchPath(request, plainEvent("success"), parents) && t.state !== "finished") {
      abort(tx, err("AbortError", "An exception was thrown in a success handler."));
    }
    return;
  }
  commit(tx);
}

function commit(tx) {
  const t = tx[S];
  t.state = "committing";
  const db = t.conn[S].db;
  const done = (error) => {
    if (error) return abort(tx, error);
    if (t.mode === "versionchange") {
      db.created = false;
      for (const s of db.meta.stores.values()) { s.created = null; for (const ix of s.indexes.values()) ix.created = null; }
    }
    setTimeout(() => {
      t.state = "finished";
      if (t.mode === "versionchange") { t.conn[S].upgrade = null; t.names = [...db.meta.stores.keys()]; }
      dispatchPath(tx, plainEvent("complete"), [t.conn]);
      finish(tx, false);
    }, 0);
  };
  try {
    const statements = [];
    for (const store of t.dropped) {
      statements.push(q.dropStore(store.id));
      for (const ix of store.indexes.values()) statements.push(q.dropIndex(ix.id));
    }
    for (const ix of t.droppedIndexes || []) statements.push(q.dropIndex(ix.id));
    for (const statement of statements) sqlTx.drops.push(statement);
  } catch (e) { return done(storageError(e)); }
  t.ended = true;
  const row = t.mode === "versionchange" || t.dirty;
  if (row) sqlTx.rows.add(db);
  if (row || sqlTx.writers.has(tx)) sqlSettle(tx, done);
  else done(null);
}

function abort(tx, error) {
  const t = tx[S];
  if (t.state === "finished") return;
  clearTimeout(t.timer);
  t.timer = 0;
  const db = t.conn[S].db;
  const drops = t.mode === "versionchange" ? createdDrops(tx) : [];
  for (const [store, gen] of t.gens) store.gen = gen;
  if (t.mode === "versionchange") restore(tx, db, t.snapshot);
  try { revert(tx, drops); } catch (e) { globalThis.reportError?.(e); }
  if (t.mode === "versionchange") {
    db.version = t.oldVersion;
    t.conn[S].version = t.oldVersion;
    if (db.created) dbs.delete(db.name);
  }
  t.state = "finished";
  t.error = error;
  const pending = t.queue.filter((x) => x.request).map((x) => x.request);
  t.queue = [];
  for (const r of pending) finishRequest(r, undefined, err("AbortError", "The transaction was aborted."));
  setTimeout(() => {
    for (const r of pending) dispatchPath(r, plainEvent("error", true, true), [tx, t.conn]);
    if (t.mode === "versionchange") { t.conn[S].upgrade = null; t.names = [...db.meta.stores.keys()]; }
    dispatchPath(tx, plainEvent("abort", true), [t.conn]);
    if (t.mode === "versionchange") {
      closed(t.conn);
      t.request[S].transaction = null;
    }
    finish(tx, true);
  }, 0);
}

/** The rows of stores and indexes an aborted upgrade created (dropped unless the abort rolls back anyway). */
function createdDrops(tx) {
  const t = tx[S];
  const created = (x) => x.created === tx;
  const out = [];
  const stores = [...t.conn[S].db.meta.stores.values(), ...t.dropped];
  for (const store of stores) {
    if (created(store)) out.push(q.dropStore(store.id));
    for (const ix of store.indexes.values()) if (created(ix) || created(store)) out.push(q.dropIndex(ix.id));
  }
  for (const ix of t.droppedIndexes || []) if (created(ix)) out.push(q.dropIndex(ix.id));
  return out;
}

/** Undoes the transaction's writes: ROLLBACK when it was the SQL transaction's only writer, else its undo log. */
function revert(tx, drops) {
  const t = tx[S];
  if (!sqlTx.all.has(tx)) return;
  if (sqlTx.all.size === 1 && !sqlTx.ended.length) return void rollback();
  const statements = [];
  const created = (x) => x.created === tx;
  for (let i = t.undo.length - 1; i >= 0; i--) {
    const [store, k, old] = t.undo[i];
    if (created(store)) continue;
    const indexes = [...store.live];
    for (const ix of indexes) statements.push(q.unindex(ix.id, k));
    if (old === null) statements.push(q.del(store.id, k));
    else {
      statements.push(q.put(store.id, k, old));
      const value = indexes.length ? deserialize(old) : null;
      for (const ix of indexes) for (const ik of indexKeys(value, ix.keyPath, ix.multiEntry)) statements.push(q.index(ix.id, ik, k));
    }
  }
  statements.push(...drops);
  try { write(tx, statements); } catch (e) { // not undone: nothing of this SQL transaction can be committed
    const others = [...sqlTx.writers].filter((x) => x !== tx);
    for (const f of rollback()) f(storageError(e));
    for (const other of others) abort(other, storageError(e));
    throw e;
  }
  sqlTx.all.delete(tx);
  sqlSettle(tx);
}

function snapshot(db) {
  return {
    n: db.meta.n,
    stores: new Map(db.meta.stores),
    detail: [...db.meta.stores.values()].map((s) => ({ s, name: s.name, gen: s.gen, indexes: new Map(s.indexes), live: new Set(s.live), names: [...s.indexes.values()].map((ix) => [ix, ix.name]) })),
  };
}

/** An aborted upgrade's metadata as it was, and its handles' names with it. */
function restore(tx, db, snap) {
  const kept = new Set(snap.detail.map((d) => d.s));
  for (const s of db.meta.stores.values()) if (!kept.has(s)) { s.deleted = true; for (const ix of s.indexes.values()) ix.deleted = true; }
  db.meta.n = snap.n;
  db.meta.stores = snap.stores;
  for (const d of snap.detail) {
    for (const ix of d.s.indexes.values()) if (!d.indexes.has(ix.name) || d.indexes.get(ix.name) !== ix) ix.deleted = true;
    Object.assign(d.s, { name: d.name, gen: d.gen, deleted: false, indexes: d.indexes, live: d.live });
    for (const [ix, name] of d.names) { ix.name = name; ix.deleted = false; }
  }
  for (const h of tx[S].handles.values()) {
    h[S].name = h[S].store.name;
    for (const ih of h[S].indexes.values()) ih[S].name = ih[S].ix.name;
  }
}

function finish(tx, aborted) {
  const t = tx[S];
  live.splice(live.indexOf(tx), 1);
  t.conn[S].txs.delete(tx);
  t.onFinish?.(aborted);
  for (const other of live) if (!other[S].started && canStart(other)) { other[S].started = true; wake(other); }
  const c = t.conn[S];
  if (c.closePending && !c.txs.size && !(t.mode === "versionchange" && !aborted)) closed(t.conn);
}

function remember(tx, store) {
  const t = tx[S];
  if (!t.gens.has(store)) t.gens.set(store, store.gen);
}

// ---- IDBObjectStore -----------------------------------------------------------------------------------------------

function storeHandle(tx, store) {
  const t = tx[S];
  let h = t.handles.get(store);
  if (!h) {
    h = Object.create(IDBObjectStore.prototype);
    Object.defineProperty(h, S, { value: { tx, store, indexes: new Map(), name: store.name, keyPath: undefined } });
    t.handles.set(store, h);
  }
  return h;
}

function usable(h, write) {
  const { tx, store } = h[S];
  if (store.deleted) throw deletedErr();
  if (tx[S].state !== "active") throw inactive();
  if (write && tx[S].mode === "readonly") throw err("ReadOnlyError", "The transaction is read-only.");
}

/** StructuredSerialize with the transaction inactive (getters run during it may not use it), then a copy. */
function cloneValue(tx, value) {
  const t = tx[S];
  const state = t.state;
  t.state = "inactive";
  try {
    const text = serialize(value);
    return { text, value: deserialize(text) };
  } finally {
    if (t.state === "inactive") t.state = state;
  }
}

/** "Store a record into an object store" (the operation of add / put / cursor.update). */
function storeRecord(tx, store, clone, key, noOverwrite) {
  if (store.autoIncrement) {
    if (key === undefined) {
      if (store.gen > MAX_GEN) throw err("ConstraintError", "The key generator has reached its maximum.");
      remember(tx, store);
      const n = store.gen++;
      tx[S].dirty = true;
      key = encodeKey(n);
      if (store.keyPath !== null) {
        injectKey(clone.value, n, store.keyPath);
        clone.text = serialize(clone.value);
      }
    } else if (key[0] === "a") {
      const n = Math.floor(Math.min(decodeKey(key), MAX_GEN));
      if (n >= store.gen) { remember(tx, store); store.gen = n >= MAX_GEN ? Infinity : n + 1; tx[S].dirty = true; }
    }
  }
  const indexes = [...store.live];
  const keysOf = indexes.map((ix) => indexKeys(clone.value, ix.keyPath, ix.multiEntry));
  const checks = [q.value(store.id, key)];
  indexes.forEach((ix, i) => { if (ix.unique) for (const ik of keysOf[i]) checks.push(q.taken(ix.id, ik, key)); });
  const found = run(checks);
  const old = found[0].length ? found[0][0][0] : null;
  if (noOverwrite && old !== null) throw err("ConstraintError", "A record with the given key already exists.");
  for (let i = 1; i < found.length; i++) if (found[i].length) throw err("ConstraintError", "A unique index already has a record with this key.");
  const statements = [];
  if (old !== null) for (const ix of indexes) statements.push(q.unindex(ix.id, key));
  statements.push(q.put(store.id, key, clone.text));
  indexes.forEach((ix, i) => { for (const ik of keysOf[i]) statements.push(q.index(ix.id, ik, key)); });
  tx[S].undo.push([store, key, old]);
  write(tx, statements);
  return decodeKey(key);
}

function deleteRange(tx, store, range) {
  const rows = run([storeRange(store.id, range)])[0];
  if (!rows.length) return;
  const statements = [];
  for (const [k, v] of rows) {
    tx[S].undo.push([store, k, v]);
    statements.push(...recordStatements(store, k, null, null, true));
  }
  write(tx, statements);
}

function parseGetAll(queryOrOptions, count, args) {
  if (args > 0 && !potentiallyRange(queryOrOptions) && queryOrOptions !== null && queryOrOptions !== undefined && typeof queryOrOptions === "object") {
    const o = queryOrOptions;
    const c = o.count === undefined ? 0 : enforceRange(o.count, "count");
    return { query: o.query, count: c, direction: direction(o.direction) };
  }
  return { query: queryOrOptions, count: count === undefined ? 0 : enforceRange(count, "count"), direction: "next" };
}

export class IDBObjectStore {
  constructor() { illegal(); }
  get name() { return this[S].name; }
  set name(value) {
    const { tx, store } = this[S];
    value = String(value);
    if (store.deleted) throw deletedErr();
    if (tx[S].mode !== "versionchange") throw err("InvalidStateError", "Object stores can only be renamed in a version change transaction.");
    if (tx[S].state !== "active") throw inactive();
    if (store.name === value) return;
    const stores = tx[S].conn[S].db.meta.stores;
    if (stores.has(value)) throw err("ConstraintError", `An object store with the name '${value}' already exists.`);
    stores.delete(store.name);
    store.name = this[S].name = value;
    stores.set(value, store);
    const scope = tx[S].scope;
    scope.length = 0;
    scope.push(...[...stores.keys()].sort());
  }
  get keyPath() { const h = this[S]; return h.keyPath === undefined ? (h.keyPath = keyPathValue(h.store.keyPath)) : h.keyPath; }
  get indexNames() { const store = this[S].store; return stringList(store.deleted ? [] : [...store.indexes.keys()]); }
  get transaction() { return this[S].tx; }
  get autoIncrement() { return this[S].store.autoIncrement; }

  put(value, key) { return addOrPut(this, value, key, arguments.length, false); }
  add(value, key) { return addOrPut(this, value, key, arguments.length, true); }

  delete(query) {
    if (arguments.length === 0) throw new TypeError("IDBObjectStore.delete: 1 argument required");
    usable(this, true);
    const { tx, store } = this[S];
    const range = toRange(query, true);
    return queueRequest(tx, this, () => { deleteRange(tx, store, range); return undefined; });
  }

  clear() {
    usable(this, true);
    const { tx, store } = this[S];
    return queueRequest(tx, this, () => { deleteRange(tx, store, toRange(null)); return undefined; });
  }

  get(query) {
    if (arguments.length === 0) throw new TypeError("IDBObjectStore.get: 1 argument required");
    usable(this);
    const { tx, store } = this[S];
    const range = toRange(query, true);
    return queueRequest(tx, this, () => {
      const row = run([storeRange(store.id, range, { count: 1 })])[0][0];
      return row ? deserialize(row[1]) : undefined;
    });
  }

  getKey(query) {
    if (arguments.length === 0) throw new TypeError("IDBObjectStore.getKey: 1 argument required");
    usable(this);
    const { tx, store } = this[S];
    const range = toRange(query, true);
    return queueRequest(tx, this, () => {
      const row = run([storeRange(store.id, range, { count: 1, values: false })])[0][0];
      return row ? decodeKey(row[0]) : undefined;
    });
  }

  getAll(queryOrOptions, count) { return storeGetAll(this, "values", queryOrOptions, count, arguments.length); }
  getAllKeys(queryOrOptions, count) { return storeGetAll(this, "keys", queryOrOptions, count, arguments.length); }
  getAllRecords(options) { return storeGetAll(this, "records", options ?? {}, undefined, 1, true); }

  count(query) {
    usable(this);
    const { tx, store } = this[S];
    const range = toRange(query);
    return queueRequest(tx, this, () => run([storeCount(store.id, range)])[0][0][0]);
  }

  openCursor(query, dir) { return openCursor(this, query, dir, false); }
  openKeyCursor(query, dir) { return openCursor(this, query, dir, true); }

  index(name) {
    if (arguments.length === 0) throw new TypeError("IDBObjectStore.index: 1 argument required");
    name = String(name);
    const { tx, store, indexes } = this[S];
    if (store.deleted) throw deletedErr();
    if (tx[S].state === "finished") throw err("InvalidStateError", "The transaction has finished.");
    const ix = store.indexes.get(name);
    if (!ix) throw err("NotFoundError", `No index named '${name}'.`);
    let h = indexes.get(ix);
    if (!h) {
      h = Object.create(IDBIndex.prototype);
      Object.defineProperty(h, S, { value: { store: this, ix, name: ix.name, keyPath: undefined } });
      indexes.set(ix, h);
    }
    return h;
  }

  createIndex(name, keyPath, options = {}) {
    if (arguments.length < 2) throw new TypeError("IDBObjectStore.createIndex: 2 arguments required");
    name = String(name);
    keyPath = normalizeKeyPath(keyPath);
    const unique = !!options?.unique, multiEntry = !!options?.multiEntry;
    const { tx, store } = this[S];
    if (tx[S].mode !== "versionchange") throw err("InvalidStateError", "Indexes can only be created in a version change transaction.");
    if (store.deleted) throw deletedErr();
    if (tx[S].state !== "active") throw inactive();
    if (store.indexes.has(name)) throw err("ConstraintError", `An index with the name '${name}' already exists.`);
    if (!validKeyPath(keyPath)) throw err("SyntaxError", "The keyPath argument contains an invalid key path.");
    if (multiEntry && Array.isArray(keyPath)) throw err("InvalidAccessError", "multiEntry is not allowed with an array key path.");
    const db = tx[S].conn[S].db;
    const n = db.meta.n++;
    const ix = { name, n, id: db.id * ID_SPAN + n, keyPath, unique, multiEntry, deleted: false, created: tx };
    store.indexes.set(name, ix);
    // populate in request order; a unique index whose records collide aborts the upgrade with a ConstraintError
    tx[S].queue.push({
      request: null,
      op: () => {
        const rows = run([storeRange(store.id, toRange(null))])[0];
        const statements = [];
        const seen = new Map();
        for (const [k, v] of rows) {
          for (const ik of indexKeys(deserialize(v), keyPath, multiEntry)) {
            if (unique) {
              if (seen.has(ik)) throw err("ConstraintError", `Unable to add key to index '${name}': at least one key does not satisfy the uniqueness requirements.`);
              seen.set(ik, k);
            }
            statements.push(q.index(ix.id, ik, k));
          }
        }
        write(tx, statements);
        store.live.add(ix);
      },
    });
    wake(tx);
    return this.index(name);
  }

  deleteIndex(name) {
    if (arguments.length === 0) throw new TypeError("IDBObjectStore.deleteIndex: 1 argument required");
    name = String(name);
    const { tx, store } = this[S];
    if (tx[S].mode !== "versionchange") throw err("InvalidStateError", "Indexes can only be deleted in a version change transaction.");
    if (store.deleted) throw deletedErr();
    if (tx[S].state !== "active") throw inactive();
    const ix = store.indexes.get(name);
    if (!ix) throw err("NotFoundError", `No index named '${name}'.`);
    store.indexes.delete(name);
    ix.deleted = true;
    (tx[S].droppedIndexes ||= []).push(ix);
    tx[S].queue.push({ request: null, op: () => { store.live.delete(ix); } });
    wake(tx);
  }

  get [Symbol.toStringTag]() { return "IDBObjectStore"; }
}

function addOrPut(h, value, key, args, noOverwrite) {
  if (args === 0) throw new TypeError(`IDBObjectStore.${noOverwrite ? "add" : "put"}: 1 argument required`);
  usable(h, true);
  const { tx, store } = h[S];
  const inline = store.keyPath !== null;
  if (inline && key !== undefined) throw err("DataError", "The object store uses in-line keys and the key parameter was provided.");
  if (!inline && !store.autoIncrement && key === undefined) throw err("DataError", "The object store uses out-of-line keys and has no key generator and the key parameter was not provided.");
  let k;
  if (key !== undefined) k = requireKey(key);
  const clone = cloneValue(tx, value);
  if (inline) {
    const kpk = extractKey(clone.value, store.keyPath);
    if (kpk === null) throw err("DataError", "Evaluating the object store's key path yielded a value that is not a valid key.");
    if (kpk === NO_VALUE) {
      if (!store.autoIncrement) throw err("DataError", "Evaluating the object store's key path did not yield a value.");
      if (!canInject(clone.value, store.keyPath)) throw err("DataError", "A generated key could not be inserted into the value.");
    } else k = kpk;
  }
  return queueRequest(tx, h, () => storeRecord(tx, store, clone, k, noOverwrite));
}

function storeGetAll(h, kind, queryOrOptions, count, args, optionsOnly) {
  const o = optionsOnly ? parseGetAll(queryOrOptions ?? {}, undefined, 1) : parseGetAll(queryOrOptions, count, args);
  usable(h);
  const { tx, store } = h[S];
  const range = toRange(o.query);
  return queueRequest(tx, h, () => {
    const desc = o.direction.startsWith("prev");
    const rows = run([storeRange(store.id, range, { count: o.count, desc, values: kind !== "keys" })])[0];
    if (kind === "keys") return rows.map((r) => decodeKey(r[0]));
    if (kind === "values") return rows.map((r) => deserialize(r[1]));
    return rows.map((r) => record(decodeKey(r[0]), decodeKey(r[0]), deserialize(r[1])));
  });
}

// ---- IDBIndex -----------------------------------------------------------------------------------------------------

function indexUsable(h) {
  const { store, ix } = h[S];
  if (ix.deleted || store[S].store.deleted) throw deletedErr();
  if (store[S].tx[S].state !== "active") throw inactive();
}

export class IDBIndex {
  constructor() { illegal(); }
  get name() { return this[S].name; }
  set name(value) {
    const { store, ix } = this[S];
    const tx = store[S].tx;
    value = String(value);
    if (tx[S].mode !== "versionchange") throw err("InvalidStateError", "Indexes can only be renamed in a version change transaction.");
    if (tx[S].state !== "active") throw inactive();
    if (ix.deleted || store[S].store.deleted) throw deletedErr();
    if (ix.name === value) return;
    const indexes = store[S].store.indexes;
    if (indexes.has(value)) throw err("ConstraintError", `An index with the name '${value}' already exists.`);
    indexes.delete(ix.name);
    ix.name = this[S].name = value;
    indexes.set(value, ix);
  }
  get objectStore() { return this[S].store; }
  get keyPath() { const h = this[S]; return h.keyPath === undefined ? (h.keyPath = keyPathValue(h.ix.keyPath)) : h.keyPath; }
  get multiEntry() { return this[S].ix.multiEntry; }
  get unique() { return this[S].ix.unique; }

  get(query) {
    if (arguments.length === 0) throw new TypeError("IDBIndex.get: 1 argument required");
    indexUsable(this);
    const { store, ix } = this[S];
    const range = toRange(query, true);
    return queueRequest(store[S].tx, this, () => {
      const row = run([indexRange(ix.id, store[S].store.id, range, { count: 1 })])[0][0];
      return row ? deserialize(row[2]) : undefined;
    });
  }

  getKey(query) {
    if (arguments.length === 0) throw new TypeError("IDBIndex.getKey: 1 argument required");
    indexUsable(this);
    const { store, ix } = this[S];
    const range = toRange(query, true);
    return queueRequest(store[S].tx, this, () => {
      const row = run([indexRange(ix.id, store[S].store.id, range, { count: 1, values: false })])[0][0];
      return row ? decodeKey(row[1]) : undefined;
    });
  }

  getAll(queryOrOptions, count) { return indexGetAll(this, "values", queryOrOptions, count, arguments.length); }
  getAllKeys(queryOrOptions, count) { return indexGetAll(this, "keys", queryOrOptions, count, arguments.length); }
  getAllRecords(options) { return indexGetAll(this, "records", options ?? {}, undefined, 1, true); }

  count(query) {
    indexUsable(this);
    const { store, ix } = this[S];
    const range = toRange(query);
    return queueRequest(store[S].tx, this, () => run([indexCount(ix.id, range)])[0][0][0]);
  }

  openCursor(query, dir) { return openCursor(this, query, dir, false); }
  openKeyCursor(query, dir) { return openCursor(this, query, dir, true); }

  get [Symbol.toStringTag]() { return "IDBIndex"; }
}

function indexGetAll(h, kind, queryOrOptions, count, args, optionsOnly) {
  const o = optionsOnly ? parseGetAll(queryOrOptions ?? {}, undefined, 1) : parseGetAll(queryOrOptions, count, args);
  indexUsable(h);
  const { store, ix } = h[S];
  const range = toRange(o.query);
  return queueRequest(store[S].tx, h, () => {
    const desc = o.direction.startsWith("prev");
    const unique = o.direction.endsWith("unique");
    const rows = run([indexRange(ix.id, store[S].store.id, range, { count: o.count, desc, unique, values: kind !== "keys" })])[0];
    if (kind === "keys") return rows.map((r) => decodeKey(r[1]));
    if (kind === "values") return rows.map((r) => deserialize(r[2]));
    return rows.map((r) => record(decodeKey(r[0]), decodeKey(r[1]), deserialize(r[2])));
  });
}

// ---- IDBCursor ----------------------------------------------------------------------------------------------------

export class IDBCursor {
  constructor() { illegal(); }
  get source() { return this[S].source; }
  get direction() { return this[S].direction; }
  get key() { const c = this[S]; return c.key === undefined ? undefined : (c.keyValue ??= decodeKey(c.key)); }
  get primaryKey() { const c = this[S]; return c.pk === undefined ? undefined : (c.pkValue ??= c.index ? decodeKey(c.pk) : this.key); }
  get request() { return this[S].request; }

  advance(count) {
    if (arguments.length === 0) throw new TypeError("IDBCursor.advance: 1 argument required");
    count = enforceRange(count, "count");
    if (count === 0) throw new TypeError("A count argument with value 0 (zero) was supplied, must be greater than 0.");
    const c = cursorUsable(this);
    if (!c.gotValue) throw err("InvalidStateError", "The cursor is being iterated or has iterated past its end.");
    iterateLater(this, undefined, undefined, count);
  }

  continue(key) {
    const c = cursorUsable(this);
    if (!c.gotValue) throw err("InvalidStateError", "The cursor is being iterated or has iterated past its end.");
    let k;
    if (key !== undefined) {
      k = requireKey(key);
      const next = c.direction.startsWith("next");
      if (next ? k <= c.pos : k >= c.pos) throw err("DataError", "The parameter is less than or equal to this cursor's position.");
    }
    iterateLater(this, k, undefined, 1);
  }

  continuePrimaryKey(key, primaryKey) {
    if (arguments.length < 2) throw new TypeError("IDBCursor.continuePrimaryKey: 2 arguments required");
    const c = cursorUsable(this);
    if (!c.index) throw err("InvalidAccessError", "The cursor's source is not an index.");
    if (c.direction !== "next" && c.direction !== "prev") throw err("InvalidAccessError", "The cursor's direction is not 'next' or 'prev'.");
    if (!c.gotValue) throw err("InvalidStateError", "The cursor is being iterated or has iterated past its end.");
    const k = requireKey(key), pk = requireKey(primaryKey);
    if (c.direction === "next" ? k < c.pos || (k === c.pos && pk <= c.opos) : k > c.pos || (k === c.pos && pk >= c.opos)) {
      throw err("DataError", "The key is before this cursor's position.");
    }
    iterateLater(this, k, pk, 1);
  }

  update(value) {
    if (arguments.length === 0) throw new TypeError("IDBCursor.update: 1 argument required");
    const c = this[S];
    if (c.tx[S].state !== "active") throw inactive();
    if (c.tx[S].mode === "readonly") throw err("ReadOnlyError", "The transaction is read-only.");
    if (c.storeMeta.deleted || (c.ixMeta && c.ixMeta.deleted)) throw deletedErr();
    if (!c.gotValue) throw err("InvalidStateError", "The cursor is being iterated or has iterated past its end.");
    if (c.keyOnly) throw err("InvalidStateError", "The cursor is a key cursor.");
    const clone = cloneValue(c.tx, value);
    if (c.storeMeta.keyPath !== null) {
      const kpk = extractKey(clone.value, c.storeMeta.keyPath);
      if (typeof kpk !== "string" || kpk !== c.pk) throw err("DataError", "The effective object store of this cursor uses in-line keys and evaluating the key path of the value parameter results in a different value than the cursor's effective key.");
    }
    const store = c.storeMeta, pk = c.pk, tx = c.tx;
    return queueRequest(tx, this, () => storeRecord(tx, store, clone, pk, false));
  }

  delete() {
    const c = this[S];
    if (c.tx[S].state !== "active") throw inactive();
    if (c.tx[S].mode === "readonly") throw err("ReadOnlyError", "The transaction is read-only.");
    if (c.storeMeta.deleted || (c.ixMeta && c.ixMeta.deleted)) throw deletedErr();
    if (!c.gotValue) throw err("InvalidStateError", "The cursor is being iterated or has iterated past its end.");
    if (c.keyOnly) throw err("InvalidStateError", "The cursor is a key cursor.");
    const store = c.storeMeta, pk = c.pk, tx = c.tx;
    return queueRequest(tx, this, () => { deleteRange(tx, store, { lower: pk, upper: pk, lowerOpen: false, upperOpen: false }); return undefined; });
  }

  get [Symbol.toStringTag]() { return "IDBCursor"; }
}

export class IDBCursorWithValue extends IDBCursor {
  get value() { const c = this[S]; return c.text === undefined ? undefined : c.valueObject !== undefined ? c.valueObject : (c.valueObject = deserialize(c.text)); }
  get [Symbol.toStringTag]() { return "IDBCursorWithValue"; }
}

function cursorUsable(cursor) {
  const c = cursor[S];
  if (c.tx[S].state !== "active") throw inactive();
  if (c.storeMeta.deleted || (c.ixMeta && c.ixMeta.deleted)) throw deletedErr();
  return c;
}

function openCursor(source, query, dir, keyOnly) {
  const d = direction(dir);
  const isIndex = source instanceof IDBIndex;
  if (isIndex) indexUsable(source); else usable(source);
  const range = toRange(query);
  const storeH = isIndex ? source[S].store : source;
  const tx = storeH[S].tx;
  const cursor = Object.create((keyOnly ? IDBCursor : IDBCursorWithValue).prototype);
  const request = makeRequest(IDBRequest.prototype, source, tx);
  Object.defineProperty(cursor, S, {
    value: {
      source, direction: d, range, keyOnly, tx, request, storeMeta: storeH[S].store, ixMeta: isIndex ? source[S].ix : null,
      store: storeH[S].store.id, index: isIndex ? source[S].ix.id : 0, pos: null, opos: null, key: undefined, pk: undefined, text: undefined, gotValue: false,
    },
  });
  return queueRequest(tx, source, () => iterate(cursor, undefined, undefined, 1), request);
}

function iterateLater(cursor, key, pk, count) {
  const c = cursor[S];
  c.gotValue = false;
  c.request[S].done = false;
  queueRequest(c.tx, cursor, () => iterate(cursor, key, pk, count), c.request);
}

function iterate(cursor, key, pk, count) {
  const c = cursor[S];
  const row = run([cursorStep(c, key, pk, count)])[0][0];
  c.keyValue = c.pkValue = c.valueObject = undefined;
  if (!row) {
    c.key = c.pk = c.text = undefined;
    return null;
  }
  if (c.index) { c.key = c.pos = row[0]; c.pk = c.opos = row[1]; c.text = c.keyOnly ? undefined : row[2]; }
  else { c.key = c.pk = c.pos = row[0]; c.text = c.keyOnly ? undefined : row[1]; }
  c.gotValue = true;
  return cursor;
}
