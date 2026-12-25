// Fast Refresh patches (__patches, written by refresh.test.ts) applied to a mounted island, the way the native dev
// client does it: evaluate the patch, then __nnHotApply(changed module ids).
var COUNTER = "[project]/" + (typeof __root === "string" ? __root : "") + "app/counter.tsx"; // __root: refresh.test.ts
nn.check(globalThis.__nnDevPing() === true, "the dev bundle answers the toolbox JS probe");

function apply(name) {
  var p = __patches[name];
  (0, eval)(p.code);
  return JSON.parse(__nnHotApply(JSON.stringify(p.modules)));
}
function shows(text, what) { nn.check(nn.text(-1) === text, what + ": " + JSON.stringify(nn.text(-1))); }
function tapCount(times) { for (var i = 0; i < times; i++) nn.tap(nn.byText(-1, "")); }

globalThis.__scenario = [
  {
    name: "mount and tap 3x",
    run: function () {
      __nnMountIsland(-1, COUNTER, "default", "{}", 1);
      tapCount(3);
      shows("Count: 3", "counter at 3");
    },
  },
  {
    // a render error before the session's first Fast Refresh: React records the failed boundary only once a refresh
    // handler is set (dev/refresh.js primes it); before, the fixing save below left this island empty
    name: "a second island fails to render (5 taps) before any refresh",
    run: function () {
      __nnMountIsland(-2, COUNTER, "default", "{}", 1);
      var error = console.error;
      console.error = function () {};
      try { for (var i = 0; i < 5; i++) nn.tap(nn.byText(-2, "")); } finally { console.error = error; }
      nn.check(nn.text(-2) === "", "the failed island is empty: " + JSON.stringify(nn.text(-2)));
    },
  },
  {
    name: "apply text patch",
    run: function () {
      var r = apply("text");
      nn.check(r.status === "ok" && r.remounted === 0, "text edit refreshes in place: " + JSON.stringify(r));
      shows("Count = 3", "new text, state kept");
      nn.check(nn.text(-2) === "Count = 0", "the first refresh of the session renders the failed island again: " + JSON.stringify(nn.text(-2)));
      __nnUnmountIsland(-2);
    },
  },
  {
    name: "imported module",
    run: function () {
      var r = apply("imported module");
      nn.check(r.status === "ok", "a non-component module re-runs with its importing component: " + JSON.stringify(r));
      shows("Taps = 3", "new label, state kept");
    },
  },
  {
    name: "module throws",
    run: function () {
      var r = apply("module throws");
      nn.check(r.status === "error" && /module boom/.test(r.message), "a module that throws reports the error: " + JSON.stringify(r));
      shows("Taps = 3", "the island keeps its last good render");
    },
  },
  {
    name: "module fixed",
    run: function () {
      var r = apply("module fixed");
      nn.check(r.status === "ok", "the next good save recovers: " + JSON.stringify(r));
      shows("Taps: 3", "fixed module renders, state kept");
    },
  },
  {
    name: "render throws",
    run: function () {
      var r = apply("render throws");
      nn.check(r.status === "error" && /render boom/.test(r.message), "a render error is reported: " + JSON.stringify(r));
      shows("", "the island's error boundary shows its (empty) server children");
    },
  },
  {
    name: "render fixed",
    run: function () {
      var r = apply("render fixed");
      nn.check(r.status === "ok", "the failed island renders again: " + JSON.stringify(r));
      shows("Taps is 0", "remounted after the error");
      tapCount(1);
    },
  },
  {
    name: "syntax fixed",
    run: function () {
      var r = apply("syntax fixed");
      nn.check(r.status === "ok", "the save after a syntax error applies: " + JSON.stringify(r));
      shows("Taps ~ 1", "state kept across the failed build");
    },
  },
  {
    name: "hook added",
    run: function () {
      var r = apply("hook added");
      nn.check(r.status === "ok" && r.remounted === 1, "a changed hook signature remounts: " + JSON.stringify(r));
      shows("Taps ~ 0", "state reset by the remount");
    },
  },
  {
    name: "render error the app's own boundary catches",
    run: function () {
      var r = apply("caught");
      nn.check(r.status === "ok", "the app's handled error is no failed patch: " + JSON.stringify(r));
      shows("recovered", "the app's boundary shows its fallback");
      r = apply("caught fixed");
      nn.check(r.status === "ok", "and the next save applies: " + JSON.stringify(r));
      nn.check(nn.text(-1).indexOf("Taps ~ ") === 0, "the counter again: " + nn.text(-1));
    },
  },
  {
    name: "a save that only adds dev warnings",
    run: function () {
      var errors = [], log = console.error;
      console.error = function () { errors.push(String(arguments[0])); return log.apply(console, arguments); };
      try { var r = apply("warns"); } finally { console.error = log; }
      nn.check(r.status === "ok" && r.remounted === 0, "warnings fail no patch: " + JSON.stringify(r));
      nn.check(errors.some(function (e) { return /^Each child in a list/.test(e); })
        && errors.some(function (e) { return /^Unknown event handler property `onSwipe`/.test(e); })
        && errors.some(function (e) { return /^Invalid event handler property `onclick`/.test(e); }), "and they are logged: " + JSON.stringify(errors));
      nn.check(nn.text(-1).indexOf("12Taps !: ") === 0, "the patch applied: " + nn.text(-1));
    },
  },
  {
    name: "non-component export",
    run: function () {
      var r = apply("non-component export");
      nn.check(r.status === "reload" && /app\/counter\.tsx/.test(r.message), "a non-component export asks for a full reload: " + JSON.stringify(r));
    },
  },
];
