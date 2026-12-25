// IndexedDB's storage: one SQLite file per app behind `__nnWeb.idbExec(batch)` (iOS NNWebIndexedDB.swift, Android
// NNIndexedDB.kt: the system SQLite, opened on the first call). A batch is a JSON array of [sql, ...string args]
// (numbers are written into the SQL; strings bound, null allowed in writes); the answer is a JSON array with each
// statement's rows (arrays of column values) or null, or {"error": message}. One bridge call per batch, run in order.
//
// Tables: databases (name as a key encoding, version, schema JSON), records (store id, key encoding, value
// serialization) and index entries (index id, index key encoding, primary key encoding). Store and index ids are
// `database id * 2^20 + n`, n from the database's schema counter (never reused within a database).
const g = globalThis;
const SCHEMA = [
  ["CREATE TABLE IF NOT EXISTS idb_databases(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, version INTEGER NOT NULL, meta TEXT NOT NULL)"],
  ["CREATE TABLE IF NOT EXISTS idb_records(s INTEGER NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL, PRIMARY KEY(s, k)) WITHOUT ROWID"],
  ["CREATE TABLE IF NOT EXISTS idb_index(i INTEGER NOT NULL, k TEXT NOT NULL, p TEXT NOT NULL, PRIMARY KEY(i, k, p)) WITHOUT ROWID"],
  ["CREATE INDEX IF NOT EXISTS idb_index_p ON idb_index(i, p)"],
];
export const ID_SPAN = 1048576;

let ready = false;

/** Runs a batch; throws a DOMException-like {name, message} on a storage error. */
export function run(batch) {
  if (!ready) {
    ready = true;
    // "@reset": a JS context reloaded in the same process (Fast Refresh, an update) may have left a transaction open
    batch = [["@reset"], ...SCHEMA, ...batch];
    const out = exec(batch);
    return out.slice(SCHEMA.length + 1);
  }
  return exec(batch);
}

function exec(batch) {
  const text = g.__nnWeb.idbExec(JSON.stringify(batch));
  const out = JSON.parse(text);
  if (out && !Array.isArray(out)) {
    const e = new Error(String(out.error || "storage error"));
    e.storage = true;
    e.full = /full|disk|space|SQLITE_FULL|code 13/i.test(e.message);
    throw e;
  }
  return out;
}

/** WHERE conditions of a key range over `col`, its arguments appended to `args`. */
export function rangeSQL(col, r, args) {
  let s = "";
  if (r.lower !== null) { s += ` AND ${col} ${r.lowerOpen ? ">" : ">="} ?`; args.push(r.lower); }
  if (r.upper !== null) { s += ` AND ${col} ${r.upperOpen ? "<" : "<="} ?`; args.push(r.upper); }
  return s;
}

/** JSON whose text is well-formed Unicode (lone surrogates escaped), for names in schemas. */
export function json(v) {
  const t = JSON.stringify(v);
  return typeof t.isWellFormed !== "function" || t.isWellFormed() ? t : t.replace(/\p{Surrogate}/gu, (c) => "\\u" + c.charCodeAt(0).toString(16));
}

// ---- statements ---------------------------------------------------------------------------------------------------

export const q = {
  databases: () => ["SELECT id, name, version, meta FROM idb_databases"],
  database: (name) => ["SELECT id, version, meta FROM idb_databases WHERE name = ?", name],
  maxId: () => ["SELECT coalesce(max(id), 0) FROM idb_databases"],
  saveDatabase: (id, name, version, meta) => [`INSERT OR REPLACE INTO idb_databases(id, name, version, meta) VALUES(${id}, ?, ${version}, ?)`, name, meta],
  dropDatabase: (id) => [
    [`DELETE FROM idb_databases WHERE id = ${id}`],
    [`DELETE FROM idb_records WHERE s >= ${id * ID_SPAN} AND s < ${(id + 1) * ID_SPAN}`],
    [`DELETE FROM idb_index WHERE i >= ${id * ID_SPAN} AND i < ${(id + 1) * ID_SPAN}`],
  ],
  dropStore: (s) => [`DELETE FROM idb_records WHERE s = ${s}`],
  dropIndex: (i) => [`DELETE FROM idb_index WHERE i = ${i}`],
  value: (s, k) => [`SELECT v FROM idb_records WHERE s = ${s} AND k = ?`, k],
  put: (s, k, v) => [`INSERT OR REPLACE INTO idb_records(s, k, v) VALUES(${s}, ?, ?)`, k, v],
  del: (s, k) => [`DELETE FROM idb_records WHERE s = ${s} AND k = ?`, k],
  unindex: (i, p) => [`DELETE FROM idb_index WHERE i = ${i} AND p = ?`, p],
  index: (i, k, p) => [`INSERT OR IGNORE INTO idb_index(i, k, p) VALUES(${i}, ?, ?)`, k, p],
  /** Another record's entry with this index key (a unique index's constraint). */
  taken: (i, k, p) => [`SELECT 1 FROM idb_index WHERE i = ${i} AND k = ? AND p != ? LIMIT 1`, k, p],
};

/** Records of store `s` in a range: [[k, v?], …] in key order (`desc`: reversed), at most `count` (0: all). */
export function storeRange(s, r, { count = 0, desc = false, values = true } = {}) {
  const args = [];
  const where = rangeSQL("k", r, args);
  return [`SELECT k${values ? ", v" : ""} FROM idb_records WHERE s = ${s}${where} ORDER BY k${desc ? " DESC" : ""}${count ? ` LIMIT ${count}` : ""}`, ...args];
}

export function storeCount(s, r) {
  const args = [];
  return [`SELECT count(*) FROM idb_records WHERE s = ${s}${rangeSQL("k", r, args)}`, ...args];
}

/** Index entries in a range with their records: [[k, p, v?], …] ordered by (key, primary key); `unique`: the
 *  lowest primary key of each key (getAll with "nextunique"/"prevunique"). */
export function indexRange(i, s, r, { count = 0, desc = false, unique = false, values = true } = {}) {
  const args = [];
  const where = rangeSQL("x.k", r, args);
  const dir = desc ? " DESC" : "";
  if (unique) {
    const inner = `SELECT x.k AS k, min(x.p) AS p FROM idb_index x WHERE x.i = ${i}${where} GROUP BY x.k ORDER BY x.k${dir}${count ? ` LIMIT ${count}` : ""}`;
    return [`SELECT u.k, u.p${values ? ", r.v" : ""} FROM (${inner}) u${values ? ` JOIN idb_records r ON r.s = ${s} AND r.k = u.p` : ""} ORDER BY u.k${dir}`, ...args];
  }
  return [`SELECT x.k, x.p${values ? ", r.v" : ""} FROM idb_index x${values ? ` JOIN idb_records r ON r.s = ${s} AND r.k = x.p` : ""} WHERE x.i = ${i}${where} ORDER BY x.k${dir}, x.p${dir}${count ? ` LIMIT ${count}` : ""}`, ...args];
}

export function indexCount(i, r) {
  const args = [];
  return [`SELECT count(*) FROM idb_index WHERE i = ${i}${rangeSQL("k", r, args)}`, ...args];
}

/**
 * "Iterate a cursor" as one query: the record `count` steps past the cursor's position (`pos` its key, `opos` its
 * primary key; null before the first step), at or past `key` / (`key`, `pk`) when given. Rows: [k, p, v?] for an
 * index (p = primary key), [k, v?] for a store.
 */
export function cursorStep(c, key, pk, count) {
  const args = [];
  const next = c.direction === "next" || c.direction === "nextunique";
  const unique = c.direction.endsWith("unique");
  const gt = next ? ">" : "<", ge = next ? ">=" : "<=";
  if (c.index) {
    let where = `x.i = ${c.index}` + rangeSQL("x.k", c.range, args);
    if (pk !== undefined) { where += ` AND (x.k ${gt} ? OR (x.k = ? AND x.p ${ge} ?))`; args.push(key, key, pk); }
    else if (key !== undefined) { where += ` AND x.k ${ge} ?`; args.push(key); }
    if (c.pos !== null) {
      if (unique) { where += ` AND x.k ${gt} ?`; args.push(c.pos); }
      else { where += ` AND (x.k ${gt} ? OR (x.k = ? AND x.p ${gt} ?))`; args.push(c.pos, c.pos, c.opos); }
    }
    const value = c.keyOnly ? "" : ", r.v";
    const join = c.keyOnly ? "" : ` JOIN idb_records r ON r.s = ${c.store} AND r.k = `;
    if (unique) {
      // the step-th distinct key, then its lowest primary key (also for "prevunique", as the spec asks)
      const keySQL = `SELECT x.k FROM idb_index x WHERE ${where} GROUP BY x.k ORDER BY x.k${next ? "" : " DESC"} LIMIT 1 OFFSET ${count - 1}`;
      return [`SELECT y.k, y.p${value} FROM idb_index y${join ? join + "y.p" : ""} WHERE y.i = ${c.index} AND y.k = (${keySQL}) ORDER BY y.p LIMIT 1`, ...args];
    }
    const dir = next ? "" : " DESC";
    return [`SELECT x.k, x.p${value} FROM idb_index x${join ? join + "x.p" : ""} WHERE ${where} ORDER BY x.k${dir}, x.p${dir} LIMIT 1 OFFSET ${count - 1}`, ...args];
  }
  let where = `s = ${c.store}` + rangeSQL("k", c.range, args);
  if (key !== undefined) { where += ` AND k ${ge} ?`; args.push(key); }
  if (c.pos !== null) { where += ` AND k ${gt} ?`; args.push(c.pos); }
  return [`SELECT k${c.keyOnly ? "" : ", v"} FROM idb_records WHERE ${where} ORDER BY k${next ? "" : " DESC"} LIMIT 1 OFFSET ${count - 1}`, ...args];
}
