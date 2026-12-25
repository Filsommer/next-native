// `__nnWeb.idbExec` takes only the statements src/runtime/web/idb/backend.js writes (sec-runtime-native, review-2 #9):
// any JS of the app's context can call it, so ATTACH / VACUUM INTO (a file anywhere in the app's container), PRAGMA,
// a second statement after `;`, triggers / views / virtual tables and writes to sqlite_master fail, and nothing is
// created outside the database. `__idbProbeDir` (a file indexeddb.test.ts writes before this one): a directory the test
// checks for files afterwards. A NULL argument binds SQL NULL in a SELECT too (Android bound "" there; both twins NULL).
var dir = globalThis.__idbProbeDir || "/tmp";
function exec(batch) { return JSON.parse(__nnWeb.idbExec(JSON.stringify(batch))); }
function refused(batch, what) {
  var r = exec(batch);
  nn.check(r && typeof r.error === "string", what + " is refused: " + JSON.stringify(r));
}
globalThis.__scenario = [
  {
    name: "the backend's own statements run",
    run() {
      var r = exec([
        ["CREATE TABLE IF NOT EXISTS idb_records(s INTEGER NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL, PRIMARY KEY(s, k)) WITHOUT ROWID"],
        ["BEGIN"],
        ["INSERT OR REPLACE INTO idb_records(s, k, v) VALUES(7, ?, ?)", "k1", "v1"],
        ["COMMIT"],
        ["SELECT v FROM idb_records WHERE s = 7 AND k = ?", "k1"],
        ["SELECT count(*) FROM idb_records WHERE s = 7 AND k = ?", null],
        ["SELECT coalesce(max(s), 0) FROM idb_records"],
      ]);
      nn.check(Array.isArray(r) && JSON.stringify(r[4]) === '[["v1"]]', "insert + select: " + JSON.stringify(r));
      nn.check(Array.isArray(r) && JSON.stringify(r[5]) === "[[0]]", "a NULL argument binds NULL in a SELECT (k = NULL matches nothing): " + JSON.stringify(r && r[5]));
      nn.check(Array.isArray(r) && JSON.stringify(r[6]) === "[[7]]", "coalesce / max: " + JSON.stringify(r && r[6]));
    },
  },
  {
    name: "statements outside the backend's are refused",
    run() {
      refused([["ATTACH DATABASE ? AS x", dir + "/attached.sqlite"]], "ATTACH");
      refused([["attach ? as x", dir + "/attached2.sqlite"]], "attach (lower case)");
      refused([["VACUUM INTO ?", dir + "/copy.sqlite"]], "VACUUM INTO");
      refused([["VACUUM"]], "VACUUM");
      refused([["PRAGMA writable_schema = 1"]], "PRAGMA writable_schema");
      refused([["PRAGMA journal_mode = DELETE"]], "PRAGMA journal_mode");
      refused([["SELECT 1; ATTACH ? AS y", dir + "/attached3.sqlite"]], "a second statement after ;");
      refused([["INSERT INTO idb_records(s, k, v) VALUES(1, 'a', 'b'); ATTACH 'x' AS z"]], "a second statement after an INSERT");
      refused([["CREATE TRIGGER idb_t AFTER INSERT ON idb_records BEGIN DELETE FROM idb_records; END"]], "CREATE TRIGGER");
      refused([["CREATE VIEW idb_v AS SELECT * FROM idb_records"]], "CREATE VIEW");
      refused([["CREATE TABLE IF NOT EXISTS other(x)"]], "a table that is not the backend's");
      refused([["DROP TABLE idb_records"]], "DROP TABLE");
      refused([["DETACH x"]], "DETACH");
      refused([["WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c LIMIT 3) SELECT count(*) FROM c"]], "WITH");
      refused([["UPDATE sqlite_master SET sql = 'x'"]], "UPDATE sqlite_master");
      refused([["SELECT load_extension(?)", dir + "/x.dylib"]], "load_extension");
    },
  },
  {
    // src/compiler/test-fixtures/idb-statements.json (`__idbStatements`, written before this file by the test): every
    // statement shape backend.js builds passes the rule and the authorizer (it may still fail on its arguments: NULLs
    // here), every refused one is refused (the JVM test runs the same file against Android's rule)
    name: "the shared statement fixture",
    run() {
      var f = globalThis.__idbStatements || { allowed: [], refused: [] };
      var bad = [];
      // the tables first, then their index (sorted, CREATE INDEX came first and failed on its missing table: never authorized)
      var rank = function (sql) { return /^CREATE TABLE/.test(sql) ? 0 : /^CREATE INDEX/.test(sql) ? 1 : 2; };
      f.allowed.slice().sort(function (a, b) { return rank(a) - rank(b); }).forEach(function (sql) {
        var r = exec([[sql]]);
        if (r && r.error && /not an IndexedDB statement|not authorized/.test(r.error)) bad.push(sql + " -> " + r.error);
      });
      nn.check(f.allowed.length > 100 && bad.length === 0, f.allowed.length + " backend statements run: " + bad.slice(0, 3).join(" | "));
      var through = f.refused.filter(function (sql) { var r = exec([[sql, dir + "/x.sqlite"]]); return !(r && typeof r.error === "string"); });
      nn.check(f.refused.length > 20 && through.length === 0, f.refused.length + " other statements refused: " + through.join(" | "));
    },
  },
  {
    name: "the data is still there; no file was made",
    run() {
      var r = exec([["SELECT v FROM idb_records WHERE s = 7 AND k = ?", "k1"]]);
      nn.check(Array.isArray(r) && JSON.stringify(r[0]) === '[["v1"]]', "data intact after the refusals: " + JSON.stringify(r));
      nn.check(true, "probe dir " + dir);
    },
  },
];
