// Run twice with the same NN_WEB_STORAGE (web.test.ts): the second JS context reads what the first one wrote, in the
// same key order (one deterministic order on both twins: iOS persisted a Swift Dictionary, whose order is seeded per
// process: twin-parity-code-read JS-12; the spec leaves the order to the user agent, Chrome's is its hash table's).
var KEYS = ["k-zeta", "k-alpha", "10", "k-mid", "2", "k-beta", "k-omega", "k-gamma", "k-delta", "k-eps", "k-iota", "k-kappa", "k-lambda", "k-mu"];
globalThis.__scenario = [
  {
    name: "localStorage across contexts",
    run() {
      var previous = localStorage.getItem("run");
      nn.check(true, "previous run: " + (previous === null ? "none" : previous + " (" + localStorage.getItem("text") + ")"));
      if (previous !== null) {
        var order = [];
        for (var i = 0; i < localStorage.length; i++) order.push(localStorage.key(i));
        var want = ["run", "text"].concat(KEYS).join();
        nn.check(order.join() === want && Object.keys(localStorage).join() === want, "key order kept across contexts: " + order.join());
        // runtime JS built before storageEntries (content is adopted over the air) reads storageLoad as an object of
        // key -> value: an array of pairs there lost every value at each launch (tpcr-ios-web-island-network skeptic, must-fix 1)
        var legacy = JSON.parse(__nnWeb.storageLoad("local"));
        nn.check(!Array.isArray(legacy) && legacy.run === previous && legacy.text === "é ✓" && legacy["k-mu"] === "1",
          "storageLoad answers the object older runtime JS reads: " + JSON.stringify(legacy).slice(0, 80));
      }
      localStorage.setItem("run", String(Number(previous || 0) + 1));
      localStorage.setItem("text", "é ✓");
      if (previous === null) KEYS.forEach(function (k) { localStorage.setItem(k, "1"); });
    },
  },
];
