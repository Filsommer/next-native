// navigator.wakeLock (src/runtime/web/wake-lock.js) over a fake platform lock (`__fakeWakeLock`, the harness's
// __nnWeb.wakeLock). Expected values: the Screen Wake Lock spec's steps (request, release a wake lock, handling document
// loss of visibility) and Chrome 158 (wake_lock.cc, wake_lock_sentinel.cc: the
// same steps in headless Chrome; `__nnDocument` is the islands' `document`): messages, the sentinel's shape, the release event inside release(), the page hidden.
var check = nn.check;
var same = function (a, b, what) { check(JSON.stringify(a) === JSON.stringify(b), what + ": " + JSON.stringify(a)); };
var calls = [];
globalThis.__fakeWakeLock = function (on) { calls.push(on ? "on" : "off"); };
var emit = function (kind, value) { __nnWebEvent(kind, JSON.stringify(value)); };
var S = {}, log = [];
var settle = function (tag, p) { p.then(function (v) { S[tag] = { ok: v }; }, function (e) { S[tag] = { err: e.name + ": " + e.message, dom: e instanceof DOMException }; }); };
var thrown = function (f) { try { f(); return "none"; } catch (e) { return e.name + ": " + e.message; } };
var ENUM = "TypeError: Failed to execute 'request' on 'WakeLock': The provided value '%' is not a valid enum value of type WakeLockType.";

globalThis.__scenario = [
  {
    name: "wakeLock: the API's shape, argument errors; request() resolves in a task",
    run() {
      check("wakeLock" in navigator && "WakeLock" in window && "WakeLockSentinel" in window, "feature test: 'wakeLock' in navigator, the interfaces on window");
      check(navigator.wakeLock === navigator.wakeLock && navigator.wakeLock instanceof WakeLock, "[SameObject], a WakeLock");
      same(Object.prototype.toString.call(navigator.wakeLock), "[object WakeLock]", "toString tag");
      same(thrown(function () { new WakeLock(); }), "TypeError: Failed to construct 'WakeLock': Illegal constructor", "WakeLock: no constructor");
      same(thrown(function () { new WakeLockSentinel(); }), "TypeError: Failed to construct 'WakeLockSentinel': Illegal constructor", "WakeLockSentinel: no constructor");
      settle("bad", navigator.wakeLock.request("system"));
      settle("nul", navigator.wakeLock.request(null));
      settle("a", navigator.wakeLock.request());
      settle("b", navigator.wakeLock.request("screen"));
      settle("c", navigator.wakeLock.request(undefined));
      Promise.resolve().then(function () { S.microtask = S.a === undefined && S.bad !== undefined; });
    },
  },
  {
    name: "wakeLock: three sentinels, one platform lock; release() fires its event inside the call",
    run() {
      same(S.bad.err, ENUM.replace("%", "system"), "an unknown type: WebIDL's enum TypeError (a rejection, not a throw)");
      same(S.nul.err, ENUM.replace("%", "null"), "null");
      check(S.microtask, "rejected at once, resolved in a later task (the spec's queued task; Chrome's permission round trip)");
      var a = S.a.ok, b = S.b.ok, c = S.c.ok;
      check(a instanceof WakeLockSentinel && a instanceof EventTarget && a !== b && b !== c, "each request its own WakeLockSentinel");
      same([a.type, a.released, b.type, b.released], ["screen", false, "screen", false], "type, released");
      same(Object.prototype.toString.call(a), "[object WakeLockSentinel]", "toString tag");
      same(calls, ["on"], "the platform's lock taken once for three sentinels");
      check(a.onrelease === null, "onrelease starts null");
      b.onrelease = function (e) { log.push("onrelease " + e.type + " " + (this === b) + " " + e.isTrusted + " released:" + b.released); };
      b.addEventListener("release", function (e) { log.push("listener target:" + (e.target === b)); });
      var p = b.release();
      log.push("returned");
      check(p instanceof Promise, "release() returns a promise");
      p.then(function (v) { S.releasedValue = v === undefined ? "undefined" : String(v); });
      b.release();
      log.push("again");
      same(log, ["onrelease release true true released:true", "listener target:true", "returned", "again"], "the event inside release() (released already true), once");
      same(calls, ["on"], "two sentinels left: the lock stays");
      a.release();
      c.release();
      same(calls, ["on", "off"], "the last released: the lock goes");
      check(a.released && c.released, "released");
    },
  },
  {
    name: "wakeLock: two more sentinels before the page is hidden",
    run() {
      same(S.releasedValue, "undefined", "release() resolves undefined");
      log = [];
      settle("d", navigator.wakeLock.request("screen"));
      settle("e", navigator.wakeLock.request("screen"));
    },
  },
  {
    name: "wakeLock: hidden: every sentinel released, their events before visibilitychange; a request while hidden",
    run() {
      var d = S.d.ok, e = S.e.ok;
      same(calls, ["on", "off", "on"], "taken again");
      d.onrelease = function () { log.push("d " + __nnDocument.visibilityState); };
      e.addEventListener("release", function () { log.push("e " + calls.join(",")); });
      window.addEventListener("visibilitychange", function () { log.push("visibilitychange " + __nnDocument.visibilityState); });
      emit("lifecycle", { event: "visibilitychange", state: "hidden" });
      emit("lifecycle", { event: "pagehide", persisted: true });
      same(log, ["d hidden", "e on,off,on,off", "visibilitychange hidden"], "release events (state already hidden, the lock already gone), then visibilitychange");
      check(d.released && e.released, "released");
      settle("hidden", navigator.wakeLock.request("screen"));
    },
  },
  {
    name: "wakeLock: visible again: nothing taken back; hidden between the request and its task",
    run() {
      same(S.hidden.err, "NotAllowedError: Failed to execute 'request' on 'WakeLock': The requesting page is not visible", "a hidden page: NotAllowedError (Chrome's)");
      check(S.hidden.dom, "a DOMException");
      emit("lifecycle", { event: "visibilitychange", state: "visible" });
      same(calls, ["on", "off", "on", "off"], "no lock taken back on visible (an app requests again)");
      settle("raced", navigator.wakeLock.request("screen"));
      emit("lifecycle", { event: "visibilitychange", state: "hidden" });
    },
  },
  {
    name: "wakeLock: the task's re-check; and back again",
    run() {
      same(S.raced.err, "NotAllowedError: Failed to execute 'request' on 'WakeLock': The requesting page is not visible", "hidden before the task ran: rejected there (the spec's re-check)");
      same(calls, ["on", "off", "on", "off"], "and no lock taken");
      emit("lifecycle", { event: "visibilitychange", state: "visible" });
      settle("f", navigator.wakeLock.request());
    },
  },
  {
    name: "wakeLock: a request after coming back holds again",
    run() {
      check(S.f.ok instanceof WakeLockSentinel && !S.f.ok.released, "a sentinel");
      same(calls, ["on", "off", "on", "off", "on"], "taken");
      S.f.ok.release();
      same(calls, ["on", "off", "on", "off", "on", "off"], "and let go");
    },
  },
];
