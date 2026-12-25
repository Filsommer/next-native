// instrumentation-browser-globals: instrumentation-client's modules see a browser window and document (the shapes of
// mixpanel-browser, Sentry, a CJS module), the islands keep none, a script an SDK adds runs, late throws leave the app.
var K = "[project]/app/page.tsx";
var same = function (a, b, what) { nn.check(JSON.stringify(a) === JSON.stringify(b), what + ": " + JSON.stringify(a)); };
globalThis.__scenario = [
  { name: "loaded", run: function () {
    var r = globalThis.__ibg;
    same(r.mixpanel, { hasDoc: true, readyState: "complete", listened: true }, "mixpanel's `win.document` at import");
    same(r.sentry, ["object", "complete", "object", "visible", "function"], "Sentry's GLOBAL_OBJ.document, bare typeof document, window.PerformanceObserver");
    same(r.cjs, { t: "object", w: "object" }, "a CJS module");
    same(r.elements, ["SCRIPT", "boolean", "IFRAME"], "script / img / inert iframe");
    same(r.window, [true, true, "1", true], "window: self, writes reach the global, location");
    __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {}, segments: [], screen: 1 }), 1);
    __nnMountIsland(-1, K, "default", "{}", 1);
  } },
  { name: "the island keeps no document; the inline script ran; the late throws left the app", run: function () {
    nn.check(nn.text(-1).indexOf("island undefined undefined false shared object sdk complete") === 0, "island: " + nn.text(-1));
    same(globalThis.__inline, ["object", "complete", true], "the inline script SDK code added");
    same(globalThis.__late.slice().sort(), ["rejection", "reported", "timer"].sort(), "the late throws ran, the timer's reached the window's error listener");
  } },
  { name: "a native scroll and tap: instrumentation-client's UI listeners stay inert, the island's handler runs", run: function () {
    __test.setPage(JSON.stringify({ y: 120 }));
    __webTest.emit("scroll", JSON.stringify({}));
    nn.tap(nn.byText(-1, "tap", "onClick"));
    window.dispatchEvent(new Event("online"));
  } },
  { name: "nothing reached the recorders", run: function () {
    same(globalThis.__ui, ["window online"], "the UI listeners heard nothing, the lifecycle one its event");
    nn.check(globalThis.__tapped === 1, "the island's onClick: " + globalThis.__tapped);
  } },
];
