// IndexedDB in JavaScriptCore over the real SQLite natives (indexeddb.test.ts runs it twice with one NN_WEB_STORAGE:
// the second JS context reads what the first one committed, as an app does after a kill + relaunch).
var log = [];
function req(r) { return new Promise(function (resolve, reject) { r.onsuccess = function () { resolve(r.result); }; r.onerror = function () { reject(r.error); }; }); }
globalThis.__scenario = [
  {
    name: "open",
    run() {
      var open = indexedDB.open("nn-test", 1);
      open.onupgradeneeded = function () {
        var s = open.result.createObjectStore("items", { keyPath: "id", autoIncrement: true });
        s.createIndex("by_tag", "tags", { multiEntry: true });
      };
      open.onsuccess = function () { globalThis.db = open.result; };
      open.onerror = function () { nn.check(false, "open: " + open.error); };
    },
  },
  {
    name: "previous run",
    run() {
      var tx = db.transaction("items");
      req(tx.objectStore("items").getAll()).then(function (all) {
        nn.check(true, "previous run: " + all.length + " items" + (all.length ? " (" + all.map(function (x) { return x.name + ":" + x.when.toISOString(); }).join(", ") + ")" : ""));
      });
    },
  },
  {
    // A transaction stays active through the microtasks of the task that created it and of each request's event,
    // and auto-commits only after them: `await` between requests (the idb / Dexie pattern) must not commit it early.
    name: "awaits between requests keep the transaction",
    run() {
      var tx = db.transaction("items", "readwrite");
      var store = tx.objectStore("items");
      var committed = false;
      tx.oncomplete = function () { committed = true; log.push("complete"); };
      tx.onabort = function () { nn.check(false, "transaction aborted: " + tx.error); };
      (async function () {
        await Promise.resolve();
        await null;
        nn.check(!committed, "not committed in the creating task's microtasks");
        var id = await req(store.add({ name: "a", tags: ["x", "y"], when: new Date(Date.UTC(2026, 10, 12)) }));
        log.push("added " + id);
        for (var i = 0; i < 5; i++) await Promise.resolve();
        nn.check(!committed, "not committed in a success event's microtasks");
        var n = await req(store.index("by_tag").count("y"));
        nn.check(n >= 1, "same transaction, request from a microtask chain: count " + n);
        await req(store.put({ name: "b", tags: ["y"], when: new Date(0) }));
        nn.check(!committed, "still not committed before the last request's microtasks ran");
      })().catch(function (e) { nn.check(false, "awaits: " + e); });
    },
  },
  {
    name: "committed after the last task",
    run() {
      nn.check(log.indexOf("complete") > 0, "complete fired after the requests: " + log.join(", "));
      // inactive in a later task: a request now throws TransactionInactiveError
      var tx = db.transaction("items");
      setTimeout(function () {
        try { tx.objectStore("items").get(1); nn.check(false, "request in a later task should throw"); }
        catch (e) { nn.check(e.name === "TransactionInactiveError", "later task: " + e.name); }
      }, 0);
    },
  },
  {
    name: "abort rolls back",
    run() {
      var tx = db.transaction("items", "readwrite");
      tx.objectStore("items").add({ name: "rolled back", tags: [], when: new Date() });
      tx.objectStore("items").add({ name: "dup", tags: [], when: new Date(), id: 1 }).onerror = function (e) { log.push("dup " + e.target.error.name); };
      tx.onabort = function () {
        req(db.transaction("items").objectStore("items").index("by_tag").getAll()).then(function (all) {
          nn.check(log.indexOf("dup ConstraintError") >= 0 && !all.some(function (x) { return x.name === "rolled back"; }), "abort rolled back: " + log.join(", "));
        });
      };
    },
  },
  {
    name: "storage",
    run() {
      sessionStorage.setItem("s", "1");
      nn.check(sessionStorage.getItem("s") === "1", "sessionStorage");
      navigator.storage.estimate().then(function (e) { nn.check(e.usage > 0 && e.quota > e.usage, "estimate " + JSON.stringify(e)); });
    },
  },
];
