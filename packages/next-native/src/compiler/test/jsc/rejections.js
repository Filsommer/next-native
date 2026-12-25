// Unhandled promise rejections in dev bundles on JavaScriptCore (refresh.test.ts builds app/rejects.tsx): only the
// rejections nothing handles are reported, once each: by the engine's rejection callback as window
// "unhandledrejection" events (ios/Runtime/JS/Web/NNUncaught.swift), or, without it (NN_NO_REJECTION_TRACKING=1),
// logged as `[unhandled rejection]` by runtime/dev/rejections.js.
var logged = [];
globalThis.__scenario = [
  {
    name: "mount (the effect's promises) and tap the async handler",
    run: function () {
      var error = console.error;
      console.error = function (a, e) { logged.push(String(a) + " " + (e && e.message)); error.apply(console, arguments); };
      if (__nnHost.tracksRejections) addEventListener("unhandledrejection", function (e) { logged.push("[unhandled rejection] " + e.reason.message); });
      __nnMountIsland(-1, "[project]/app/rejects.tsx", "default", "{}", 1);
      nn.tap(nn.byText(-1, "go"));
    },
  },
  {
    name: "after the next task",
    run: function () {
      var want = ["[unhandled rejection] effect chain", "[unhandled rejection] bare reject", "[unhandled rejection] async handler"];
      // strict dev roots run the effect twice (Chrome under next dev alike: strict-dev.js): its two rejections twice
      if (globalThis.__nnStrictDev) want.push("[unhandled rejection] effect chain", "[unhandled rejection] bare reject");
      var got = logged.filter(function (l) { return l.indexOf("[unhandled rejection]") === 0; }).sort();
      nn.check(JSON.stringify(got) === JSON.stringify(want.slice().sort()), "the unhandled ones, once each: " + JSON.stringify(logged));
      nn.check(logged.every(function (l) { return !/caught|awaited|all|later/.test(l); }), "none that a catch, an await, Promise.all or a handler in the same task handled");
    },
  },
];
