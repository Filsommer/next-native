// MutationObserver over an island (web/mutation-observer.js): mutation-observer-lab.tsx.fixture's steps, each a step of
// its own (its records are delivered in a microtask, its React render in the drain after it); the log is compared
// with Chrome's for the same component and steps (EXPECTED: mutation-observer-chrome.json, set by the test before this
// file).
var LAB = "[project]/app/lab.tsx";
var steps = [{ name: "mount", run: function () { __nnMountIsland(-1, LAB, "default", "{}"); } }];
for (var i = 0; i < 8; i++) steps.push({ name: "step " + i, run: (function (i) { return function () { globalThis.__moStep(i); }; })(i) });
steps.push({
  name: "the records as Chrome's",
  run: function () {
    var log = globalThis.__moLog || [];
    var n = Math.max(log.length, EXPECTED.length);
    for (var j = 0; j < n; j++) nn.check(log[j] === EXPECTED[j], "line " + j + "\n  islands: " + log[j] + "\n  chrome:  " + EXPECTED[j]);
  },
});
globalThis.__scenario = steps;
