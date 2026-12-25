// leaks.test.ts (contrarian-review-merge-2 / js, outside track 13 A): screens of different pages, each with an island
// and a nested island at placeholder ids no other page has, pushed and pruned (__nnUnmountScreen, as at the next push).
// MAIN deleted only the screen's own container: each island's and nested island's portal container (`containers`, one
// per native view id) and the nested island's bfcache number stayed, +2 / +1 per screen for good.
var PROV = "[project]/app/provider.tsx", PROBE = "[project]/app/probe.tsx";
var route = function (p, s) { return JSON.stringify({ pathname: p, search: "", params: {}, segments: [p.slice(1)], screen: s }); };
var props = function (at) { return JSON.stringify({ children: { $nnSlot: at - 1, islands: [{ at: at - 2, module: PROBE, export: "default", props: {} }] } }); };
var N = 40, rows = [];
globalThis.__effects = [];
var steps = [{ name: "home", run: function () { __nnSetRoute(route("/", 1), 1); __nnMountIsland(-1, PROV, "default", props(-1), 1); } }];
for (var i = 0; i < N; i++) (function (i) {
  var S = i + 2, at = -100 - 10 * i;
  steps.push({ name: "push " + i, run: function () {
    if (i > 0) __nnUnmountScreen(S - 1); // (the screen popped before: pruned at this push)
    __nnSetRoute(route("/p" + i, S), S);
    __nnMountIsland(at, PROV, "default", props(at), S);
  } });
  steps.push({ name: "pop " + i, run: function () {
    __nnSetRoute(route("/", 1), 1);
    if (i === 4 || i === N - 1) { __nnUnmountScreen(S); rows.push(__nnSizes.islands()); }
  } });
})(i);
steps.push({ name: "nothing kept from the pruned screens", run: function () {
  var a = rows[0], b = rows[1];
  for (var k in b) nn.check(b[k] === a[k], "islands." + k + " after 5 / " + N + " screens: " + a[k] + " / " + b[k]);
  nn.check(nn.text(-3).indexOf("/") === 0, "home's nested island: " + nn.text(-3));
} });
globalThis.__scenario = steps;
