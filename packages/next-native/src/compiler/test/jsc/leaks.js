// leaks.test.ts: 10 navigations to warm up, then 100 and 100 more, each as native drives it (NNIslandsRuntime): a screen
// without islands pushed and popped, a push to a new screen (__nnSetRoute, its islands, the "route" event; the screen popped before is pruned now, as at
// NNIslandsRuntime.attach), an in-screen navigation that parks its page (__nnFreezeRoute + __nnParkIslands; the new page
// renewed and started over: __nnRenewBfcache, __nnRemount), the pop back to the home screen, and there a page parked and
// freed (__nnUnmountIsland, NNIslandsRuntime.willFree). After each batch: a full collection, the heap and the tables'
// sizes (`__nnSizes`, dev builds). Prints `LEAKS [rows]`.
var HOME = "[project]/app/home.tsx", ROOT = "[project]/app/root-layout.tsx", ITEM = "[project]/app/item/page.tsx";
var WARM = 10, BATCH = 100;
var route = function (pathname, screen) { return JSON.stringify({ pathname: pathname, search: "", params: {}, segments: pathname.split("/").filter(Boolean), screen: screen }); };
var emit = function (e) { __webTest.emit("route", JSON.stringify(e)); };
// FlightTreeBuilder's markers: an object holding itself (keyed by the Flight row it came in), a promise not resolved yet
var props = function (n, row, settled) {
  return JSON.stringify({ n: n, data: { $nnId: row + ":props:data", self: { $nnCycle: row + ":props:data" } },
    later: settled ? { $nnPromise: "5", status: "fulfilled", value: "later " + n } : { $nnPromise: "5", status: "pending" } });
};
var popped = null, rows = [];

function sizes() {
  var out = {};
  for (var k in __nnSizes) if (k !== "listenersOf") out[k] = __nnSizes[k]();
  out.signal = { abortListeners: __nnSizes.listenersOf(globalThis.__appSignal, "abort") };
  return out;
}

function navigation(i) {
  var S = i + 2, item, more;
  return [
    { name: "plain " + i, run: function () { // a screen without islands, pushed and popped (pruned at once)
      emit({ screen: 100000 + i, route: "/plain/" + i, depth: 2 });
      emit({ screen: 1, route: "/", depth: 1, pop: true });
      __nnUnmountScreen(100000 + i);
    } },
    { name: "push " + i, run: function () {
      if (popped != null) __nnUnmountScreen(popped);
      __nnSetRoute(route("/item/" + i, S), S);
      __nnMountIsland(-1, ROOT, "default", "{}", S);
      item = __nnMountIsland(-2, ITEM, "default", props(i, 2 * i + 10), S);
      emit({ screen: S, route: "/item/" + i, depth: 2 });
    } },
    { name: "in-screen " + i, run: function () {
      __nnFreezeRoute([item], route("/item/" + i, S));
      __nnParkIslands([item]);
      __nnSetRoute(route("/item/" + i + "/more", S), S);
      more = __nnMountIsland(-3, ITEM, "default", props(i + 1000, 2 * i + 11), S);
      __nnRenewBfcache([more]);
      __nnRemount([more]);
    } },
    { name: "pop " + i, run: function () {
      popped = S;
      __nnSetRoute(route("/", 1), 1);
      emit({ screen: 1, route: "/", depth: 1, pop: true });
      // (its stream ends while it is shown: the next snapshot settles the promise. One that never settles stays the
      // screen's (promises.js, by screen and row) and gathers the reactions of each page that reads that row: +4
      // promises a navigation here until one settles)
      var page = __nnMountIsland(-2, ITEM, "default", props(-i, 3), 1);
      __nnUpdateIsland(page, props(-i, 3, true));
      __nnFreezeRoute([page], route("/", 1));
      __nnParkIslands([page]);
      __nnUnmountIsland(page);
    } },
  ];
}

function measure(at) {
  return [
    { name: "collect " + at, run: function () {
      __nnUnmountScreen(popped); // (as the next push would)
      popped = null;
      __webTest.emit("layout", "{}"); // native, after each layout pass
      nn.gc();
    }, drain: 50 }, // (finalizers: a turn of the run loop)
    { name: "measure " + at, run: function () {
      nn.gc();
      rows.push({ at: at, heap: nn.heap(), sizes: sizes() });
    } },
  ];
}

var steps = [{ name: "home", run: function () {
  __nnSetRoute(route("/", 1), 1);
  emit({ screen: 1, route: "/", depth: 1 });
  __nnMountIsland(-1, HOME, "default", "{}", 1);
  nn.check(nn.text(-1).indexOf("home 0") >= 0, "home: " + nn.text(-1));
} }];
for (var i = 0; i < WARM + 2 * BATCH; i++) {
  steps = steps.concat(navigation(i));
  if (i + 1 === WARM || i + 1 === WARM + BATCH || i + 1 === WARM + 2 * BATCH) steps = steps.concat(measure(i + 1));
}
steps.push({ name: "report", run: function () {
  console.warn("LEAKS " + JSON.stringify(rows));
  nn.check(nn.text(-1) === "home 0", "home shown: " + nn.text(-1));
  // a navigation leaves nothing behind: every table is as big after 200 as after 100, the MutationObserver count of
  // registrations too (an observer of an unmounted element that was never disconnected: MAIN 17adea6b kept it, 80 / 880 /
  // 1680, so `observing()` stayed true for good and every later commit queued its records: mutation-observer.js)
  var a = rows[1].sizes, b = rows[2].sizes;
  for (var m in b) for (var k in b[m]) {
    nn.check(b[m][k] === a[m][k], m + "." + k + " after " + rows[1].at + " / " + rows[2].at + " navigations: " + a[m][k] + " / " + b[m][k]);
  }
} });
globalThis.__scenario = steps;
