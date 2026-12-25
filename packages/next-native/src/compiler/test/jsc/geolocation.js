// navigator.geolocation and navigator.permissions (src/runtime/web/geolocation.js, permissions.js) over a fake native
// (`__nnWeb.geo`, set here: the macOS harness has no location service). Expected values are headless Chrome 157's
//. Async results are checked in the next step (the harness drains
// timers between steps).
var S = { log: [] };
var check = nn.check;
var same = function (a, b, what) { check(JSON.stringify(a) === JSON.stringify(b), what + ": " + JSON.stringify(a)); };
var G = { state: "prompt", calls: [] };
__nnWeb.geo = function (op, high) {
  G.calls.push(op === "start" ? "start:" + high : op);
  return op === "state" ? G.state : undefined;
};
var calls = function () { var c = G.calls.filter(function (x) { return x !== "state"; }); G.calls = []; return c; };
var emit = function (e) { __nnWebEvent("geo", JSON.stringify(e)); };
var fix = function (lat, extra) {
  return { position: Object.assign({ latitude: lat, longitude: -9.1393, accuracy: 25, altitude: null, altitudeAccuracy: null, heading: null, speed: null, timestamp: Date.now() }, extra) };
};
var log = function (tag) {
  return [
    function (p) { S.log.push(tag + " ok " + p.coords.latitude); },
    function (e) { S.log.push(tag + " err " + e.code + " " + e.message); },
  ];
};
var take = function () { var l = S.log; S.log = []; return l; };
var thrown = function (f) { try { f(); return "none"; } catch (e) { return e.name + ": " + e.message; } };

globalThis.__scenario = [
  {
    name: "geolocation: the API's shape and argument errors (Chrome's)",
    run() {
      var g = navigator.geolocation;
      check(g === navigator.geolocation && Object.prototype.toString.call(g) === "[object Geolocation]", "one Geolocation object");
      check(typeof GeolocationPosition === "function" && typeof GeolocationCoordinates === "function", "the interfaces are globals");
      same([GeolocationPositionError.PERMISSION_DENIED, GeolocationPositionError.POSITION_UNAVAILABLE, GeolocationPositionError.TIMEOUT], [1, 2, 3], "error codes");
      same([
        thrown(function () { g.getCurrentPosition(); }),
        thrown(function () { g.getCurrentPosition(1); }),
        thrown(function () { g.getCurrentPosition(function () {}, 1); }),
        thrown(function () { g.getCurrentPosition(function () {}, undefined, 1); }),
        thrown(function () { g.watchPosition(); }),
        thrown(function () { g.clearWatch(); }),
        thrown(function () { g.clearWatch("a"); }),
        thrown(function () { new GeolocationPositionError(); }),
        thrown(function () { new Geolocation(); }),
      ], [
        "TypeError: Failed to execute 'getCurrentPosition' on 'Geolocation': 1 argument required, but only 0 present.",
        "TypeError: Failed to execute 'getCurrentPosition' on 'Geolocation': parameter 1 is not of type 'Function'.",
        "TypeError: Failed to execute 'getCurrentPosition' on 'Geolocation': parameter 2 is not of type 'Function'.",
        "TypeError: Failed to execute 'getCurrentPosition' on 'Geolocation': The provided value is not of type 'PositionOptions'.",
        "TypeError: Failed to execute 'watchPosition' on 'Geolocation': 1 argument required, but only 0 present.",
        "TypeError: Failed to execute 'clearWatch' on 'Geolocation': 1 argument required, but only 0 present.",
        "none",
        "TypeError: Failed to construct 'GeolocationPositionError': Illegal constructor",
        "TypeError: Failed to construct 'Geolocation': Illegal constructor",
      ], "TypeErrors as Chrome's");
      same(calls(), [], "no request reached native");
      // the first request asks for the permission (prompt): native starts, which prompts
      navigator.permissions.query({ name: "geolocation" }).then(function (s) {
        S.status = s;
        S.queried = [s.state, s.name, Object.prototype.toString.call(s)];
        s.onchange = function (e) { S.log.push("change " + s.state + " " + e.isTrusted); };
      });
      S.log.push("before");
      S.ret = g.getCurrentPosition.apply(g, log("a").concat([{ timeout: 30 }]));
      g.getCurrentPosition.apply(g, log("b").concat([{ enableHighAccuracy: true }]));
      S.log.push("after");
      same(calls(), ["start:false", "start:true"], "a prompt: native starts (and asks), at high accuracy once a request wants it");
    },
  },
  {
    name: "geolocation: the prompt answered, the first position",
    run() {
      same(S.queried, ["prompt", "geolocation", "[object PermissionStatus]"], "permissions.query before the answer");
      same(take(), ["before", "after"], "nothing called back while the prompt is open (the timeout waits for the answer)");
      G.state = "granted";
      emit({ permission: "granted" });
      emit(fix(38.7223));
      same(take(), ["change granted true", "a ok 38.7223", "b ok 38.7223"], "change event, then each request in call order");
      same(calls(), ["stop"], "native stops when nothing waits");
      check(S.ret === undefined, "getCurrentPosition returns undefined");
    },
  },
  {
    name: "geolocation: maximumAge and timeout",
    run() {
      var g = navigator.geolocation;
      g.getCurrentPosition.apply(g, log("cached").concat([{ maximumAge: Infinity, timeout: 0 }]));
      g.getCurrentPosition.apply(g, log("t0").concat([{ timeout: 0 }]));
      g.getCurrentPosition.apply(g, log("t20").concat([{ timeout: 20, maximumAge: 0 }]));
      same(take(), [], "never inside the call");
      same(calls(), ["start:false"], "only the request without a usable cache starts native");
    },
  },
  {
    name: "geolocation: maximumAge and timeout settled",
    run() {
      same(take(), ["cached ok 38.7223", "t0 err 3 Timeout expired", "t20 err 3 Timeout expired"], "the cached position, timeout 0 at once, timeout 20 later");
      same(calls(), ["stop"], "native stops after the timeout");
      var g = navigator.geolocation;
      // a watch: its timeout covers only its first position (Chrome: no TIMEOUT after a fix however long the next takes)
      S.w1 = g.watchPosition.apply(g, log("w1").concat([{ timeout: 40 }]));
      S.w2 = g.watchPosition.apply(g, log("w2"));
      check(S.w2 === S.w1 + 1 && S.w1 >= 1, "watch ids count up: " + S.w1 + ", " + S.w2);
      same(calls(), ["start:false"], "a watch starts native");
      emit(fix(10));
      same(take(), ["w1 ok 10", "w2 ok 10"], "each watch gets the position");
    },
  },
  {
    name: "geolocation: watches after their first position",
    run() {
      same(take(), [], "no TIMEOUT after a watch's first position");
      emit(fix(11));
      emit({ error: 2 });
      emit(fix(12));
      same(take(), ["w1 ok 11", "w2 ok 11", "w1 err 2 Position update is unavailable", "w2 err 2 Position update is unavailable", "w1 ok 12", "w2 ok 12"],
        "updates, an unavailable error that keeps the watches");
      navigator.geolocation.clearWatch(S.w1);
      emit(fix(13));
      same(take(), ["w2 ok 13"], "a cleared watch hears nothing");
      navigator.geolocation.clearWatch(S.w2);
      navigator.geolocation.clearWatch(S.w2);
      same(calls(), ["stop"], "the last watch cleared: native stops");
      emit(fix(14));
      same(take(), [], "after clearWatch, nothing");
    },
  },
  {
    name: "geolocation: the position object (as Chrome's)",
    run() {
      var g = navigator.geolocation;
      g.getCurrentPosition(function (p) { S.p = p; });
      emit(fix(1, { longitude: 2, accuracy: 3, altitude: 4, altitudeAccuracy: 5, heading: 6, speed: 0, timestamp: 1794442480757.6 }));
      var p = S.p;
      same(p.toJSON(), { timestamp: 1794442480757, coords: { accuracy: 3, latitude: 1, longitude: 2, altitude: 4, altitudeAccuracy: 5, heading: 6, speed: 0 } }, "toJSON");
      same(JSON.parse(JSON.stringify(p.coords)), p.coords.toJSON(), "JSON.stringify uses toJSON");
      same(Object.keys(Object.getPrototypeOf(p.coords)).length >= 0 && [Object.prototype.toString.call(p), Object.prototype.toString.call(p.coords)],
        ["[object GeolocationPosition]", "[object GeolocationCoordinates]"], "toStringTag");
      g.getCurrentPosition(function (q) { S.q = q; }, null, { maximumAge: 0 });
      emit(fix(5));
      same([S.q.coords.altitude, S.q.coords.altitudeAccuracy, S.q.coords.heading, S.q.coords.speed], [null, null, null, null], "unknown values are null");
      check(thrown(function () { new GeolocationPosition(); }) === "TypeError: Failed to construct 'GeolocationPosition': Illegal constructor", "GeolocationPosition: illegal constructor");
      calls();
    },
  },
  {
    name: "geolocation: denied",
    run() {
      G.state = "denied";
      emit({ permission: "denied" });
      same(take(), ["change denied true"], "a change event");
      var g = navigator.geolocation;
      g.getCurrentPosition.apply(g, log("d"));
      S.dw = g.watchPosition.apply(g, log("dw"));
      g.getCurrentPosition(function () { S.log.push("no error callback"); });
      same(take(), [], "denied: called back as a task");
      same(calls(), [], "native is not started");
    },
  },
  {
    name: "geolocation: denied settled; a prompt answered no",
    run() {
      same(take(), ["d err 1 User denied Geolocation", "dw err 1 User denied Geolocation"], "PERMISSION_DENIED (Chrome's message)");
      G.state = "prompt";
      emit({ permission: "prompt" });
      var g = navigator.geolocation;
      g.getCurrentPosition.apply(g, log("p"));
      var w = g.watchPosition.apply(g, log("pw"));
      G.state = "denied";
      emit({ permission: "denied" });
      emit(fix(20));
      same(take(), ["change prompt true", "change denied true", "p err 1 User denied Geolocation", "pw err 1 User denied Geolocation"], "the waiting requests fail; the watch ends");
      same(calls(), ["start:false", "stop"], "native started for the prompt, stopped after the answer");
      g.clearWatch(w);
    },
  },
  {
    name: "permissions.query (Chrome 157's answers)",
    run() {
      var q = function (key, d) {
        (arguments.length > 1 ? navigator.permissions.query(d) : navigator.permissions.query()).then(
          function (s) { S[key] = s.state; }, function (e) { S[key] = e.name + ": " + e.message; });
      };
      q("none"); q("str", "geolocation"); q("empty", {}); q("foo", { name: "foo" }); q("push", { name: "push" });
      q("pushOk", { name: "push", userVisibleOnly: true }); q("clip", { name: "clipboard-write" }); q("cam", { name: "camera" });
      q("geo", { name: "geolocation" });
      navigator.permissions.query({ name: "geolocation" }).then(function (a) {
        navigator.permissions.query({ name: "geolocation" }).then(function (b) { S.distinct = a !== b; });
      });
      check(Object.prototype.toString.call(navigator.permissions) === "[object Permissions]" && navigator.permissions === navigator.permissions, "one Permissions object");
      check(thrown(function () { new PermissionStatus(); }) === "TypeError: Failed to construct 'PermissionStatus': Illegal constructor", "PermissionStatus: illegal constructor");
    },
  },
  {
    name: "permissions.query settled",
    run() {
      var w = "Failed to execute 'query' on 'Permissions': ";
      same([S.none, S.str, S.empty, S.foo, S.push, S.pushOk, S.clip, S.cam, S.geo, S.distinct], [
        "TypeError: " + w + "1 argument required, but only 0 present.",
        "TypeError: " + w + "parameter 1 is not of type 'object'.",
        "TypeError: " + w + "Failed to read the 'name' property from 'PermissionDescriptor': Required member is undefined.",
        "TypeError: " + w + "Failed to read the 'name' property from 'PermissionDescriptor': The provided value 'foo' is not a valid enum value of type PermissionName.",
        "NotSupportedError: " + w + "Push Permission without userVisibleOnly:true isn't supported yet.",
        "prompt", "granted", "prompt", "denied", true,
      ], "answers and rejections");
    },
  },
  {
    name: "Settings: denied notification and location statuses, with and without listeners",
    run() {
      S.native = __nnHost.native;
      S.modules = __nnModules;
      __nnHost.native = { features: ["push"], runtime: { platform: "ios" } };
      S.permission = "denied";
      __nnModules = {
        callSync: function (module, method) {
          check(module === "Push" && method === "permission", "read the synchronous notification permission");
          return S.permission;
        },
        call: function (module, method) {
          check(module === "Push" && method === "queryPermission", "refresh without prompting");
          return Promise.resolve().then(function () { return S.permission = S.settings || S.permission; });
        },
      };
      navigator.permissions.query({ name: "notifications" }).then(function (s) {
        S.notifications = s;
        s.onchange = function (e) { S.log.push("notifications " + s.state + " " + e.isTrusted); };
      });
      navigator.permissions.query({ name: "geolocation" }).then(function (s) { S.quiet = s; });
      navigator.permissions.query({ name: "push", userVisibleOnly: true }).then(function (s) { S.push = s; });
    },
  },
  {
    name: "Settings: return before the asynchronous notification settings read completes",
    run() {
      same([S.notifications.state, S.push.state, S.quiet.state], ["denied", "denied", "denied"], "initial states");
      S.life = function (event, state) { __nnWebEvent("lifecycle", JSON.stringify({ event: event, state: state })); };
      S.life("visibilitychange", "hidden");
      S.visible = function () { S.log.push("visible " + S.permission + " " + S.quiet.state); };
      S.shown = function () { S.log.push("pageshow"); };
      addEventListener("visibilitychange", S.visible);
      addEventListener("pageshow", S.shown);
      G.state = S.settings = "granted";
      S.life("visibilitychange", "visible");
      S.life("pageshow");
      S.life("focus");
    },
  },
  {
    name: "Settings: the first visible read is current and repeated focus doesn't duplicate a change",
    run() {
      S.life("focus");
      same(take(), ["change granted true", "notifications granted true", "visible granted granted", "pageshow"], "permission changes and lifecycle order");
      same([S.notifications.state, S.push.state, S.quiet.state], ["granted", "granted", "granted"], "live statuses");
      removeEventListener("visibilitychange", S.visible);
      removeEventListener("pageshow", S.shown);
      navigator.geolocation.watchPosition.apply(navigator.geolocation, log("revoke"));
      same(calls(), ["start:false"], "new request after a settings grant");
      G.state = "denied";
      S.life("focus");
      same(take(), ["change denied true", "revoke err 1 User denied Geolocation"], "foreground revocation ends a watch");
      same(calls(), ["stop"], "revocation stops native");
      G.state = "prompt";
      navigator.geolocation.getCurrentPosition.apply(navigator.geolocation, log("pending"));
      G.state = "granted";
      S.life("focus"); // the authorization delegate has not fired yet
      emit({ permission: "granted" });
      emit(fix(25));
      same(take(), ["change prompt true", "change granted true", "pending ok 25"], "foreground grant starts a pending request once");
      same(calls(), ["start:false", "stop"], "one native subscription");
      __nnHost.native.runtime.platform = "android";
      S.permission = "default";
      __nnWebEvent("module", JSON.stringify({ type: "nn-push:permissionchange" }));
      S.life("focus");
      same(take(), ["notifications prompt true"], "default maps to prompt and focus deduplicates the native event");
      __nnHost.native = S.native;
      __nnModules = S.modules;
    },
  },
];
