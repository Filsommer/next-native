// The demo app's client components (app/components/*.tsx) in JavaScriptCore, the way the native shell drives them.
var CAMERA = "[project]/apps/demo/app/components/camera-card.tsx";
var BADGE = "[project]/apps/demo/app/components/platform-badge.tsx";
var state = {};

globalThis.__scenario = [
  {
    name: "mount CameraCard (first mount)",
    run: function () {
      __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {} }));
      // release bundles: native mounts by the Flight I-row id (module-map / idMap); dev: by the named id
      var ref = nn.flightId(CAMERA) || CAMERA + " [app-client] (ecmascript)";
      state.camera = __nnMountIsland(-1, ref, "default", "{}");
      nn.check(nn.text(-1).indexOf("Open camera") >= 0 && nn.text(-1).indexOf("Count: 0") >= 0, "CameraCard mounted by id " + JSON.stringify(ref) + " renders 'Open camera' and 'Count: 0'");
      __test.mutations();
    },
  },
  {
    name: "tap Count",
    run: function () {
      state.countButton = nn.byText(-1, "Count:");
      nn.check(nn.tap(state.countButton) === 1, "__nnDispatch(onClick) handled");
      nn.check(nn.text(-1).indexOf("Count: 1") >= 0, "counter shows 'Count: 1' right after dispatch returns (sync commit)");
      var muts = __test.mutations();
      nn.check(muts.length === 1 && muts[0].indexOf("updateText") === 0, "one commit with a single updateText op: " + muts.join(" | "));
    },
  },
  { name: "tap Count x500 (update latency)", repeat: 500, run: function () { nn.tap(state.countButton); } },
  {
    name: "tap Open camera",
    run: function () {
      __test.mutations();
      nn.tap(nn.byText(-1, "Open camera"));
      var calls = __test.moduleCalls();
      nn.check(calls[calls.length - 1] === 'Camera.takePhoto([{"fallbackToLibrary":true,"maxSize":1024}])', "Camera.takePhoto called via __nnHost.callModule: " + calls[calls.length - 1]);
    },
  },
  {
    name: "photo shown after the native module resolved",
    run: function () {
      var img = nn.find(-1, function (n) { return n.tag === "img"; });
      nn.check(img && img.props.src === "file:///tmp/nn-harness-photo.jpg" && img.props.width === 160, "next/image shim renders <img src=file:///… width=160>");
      nn.check(img && /\bw-40\b/.test(img.props.className), "img keeps its className");
      nn.check(/Taken at \d\d:\d\d:\d\d/.test(nn.text(-1)), "date-fns format(): " + nn.text(-1).replace(/.*(Taken at.*)/, "$1"));
      nn.check(nn.text(-1).indexOf("Count: 501") >= 0, "counter state survived the async update");
    },
  },
  {
    name: "mount PlatformBadge in a screen root",
    run: function () {
      state.badge = __nnMountIsland(-2, nn.flightId(BADGE) || BADGE, "default", "{}", -1000);
      nn.check(nn.text(-2) === "Running on the web", "PlatformBadge renders 'Running on the web'");
    },
  },
  {
    name: "native modules: sync call and rejection",
    run: function () {
      nn.check(JSON.stringify(__nnModules.callSync("Echo", "echo", { a: 1 })) === '[{"a":1}]', "__nnModules.callSync returns the parsed result");
      __nnModules.call("Nope", "missing").then(
        function () { nn.check(false, "unknown module rejects"); },
        function (e) { nn.check(e.code === "E_NO_MODULE" && /Nope\.missing/.test(e.message), "unknown module rejects with its code: " + e.message); }
      );
    },
  },
  {
    name: "unmount",
    run: function () {
      __nnUnmountIsland(state.camera);
      __nnUnmountScreen(-1000);
      nn.check(nn.tree(-1).children.length === 0 && nn.tree(-2).children.length === 0, "island containers are empty after unmount");
    },
  },
];
