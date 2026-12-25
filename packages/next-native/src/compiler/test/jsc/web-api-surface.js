// web-api-surface.test.ts: the probe (web-api-surface-probe.js) in JavaScriptCore, then native events on an island's
// element as Chrome's interfaces. Prints `WASS <json>` (the probe's log) for the test to compare with Chrome's.
var out = {};
globalThis.__scenario = [
  { name: "probe (sync)", run: function () {
    out.events = __wassProbe.events(); out.window = __wassProbe.windowMembers(); out.errors = __wassProbe.reportErrors();
    var sync;
    try { new XMLHttpRequest().open("GET", location.origin + "/json", false); sync = "opened"; } catch (e) { sync = e.name; }
    nn.check(sync === "InvalidAccessError", "a synchronous open() throws InvalidAccessError natively: " + sync);
    var idle = [];
    var a = requestIdleCallback(function (d) { idle.push("a:" + d.didTimeout + ":" + (d.timeRemaining() > 0 && d.timeRemaining() <= 50)); });
    var b = requestIdleCallback(function () { idle.push("b"); });
    requestIdleCallback(function (d) { idle.push("c:" + d.didTimeout); }, { timeout: 10 });
    cancelIdleCallback(b);
    globalThis.__idle = idle;
    nn.check(typeof a === "number" && a > 0, "requestIdleCallback returns an id");
  } },
  { name: "idle callbacks ran", run: function () {
    nn.check(__idle.slice().sort().join() === "a:false:true,c:true", "idle callbacks: an idle period's, a timed-out one's, a canceled one skipped: " + __idle.join());
  } },
  { name: "xhr", run: function () { __wassProbe.xhr(location.origin, function (r) { out.xhr = r; }); }, drain: function () { return !!out.xhr; } },
  { name: "native events", run: function () { __nnMountIsland(-1, "[project]/app/events.tsx", "default", "{}", 1); } },
  { name: "native events arrive as Chrome's interfaces", run: function () {
    var input = nn.find(-1, function (n) { return n.tag === "input"; });
    [["onPointerDown", { buttons: 1 }], ["onClick", {}], ["onKeyDown", { key: "a", code: "KeyA" }], ["onFocus", {}], ["onInput", { value: "x" }]].forEach(function (f, i) {
      __nnDispatch(input.id, f[0], JSON.stringify(Object.assign({ $nnTarget: input.id, $nnEvent: 900 + i }, f[1])));
    });
    out.native = __evLog;
    (out.errors || []).forEach(function (row, i) { row.forEach(function (v, j) { try { JSON.stringify(v); } catch (e) { console.warn("WASS cyclic " + i + "." + j + " " + typeof v + " " + Object.keys(v).join()); } }); });
    console.warn("WASS " + JSON.stringify(out));
  } },
];
