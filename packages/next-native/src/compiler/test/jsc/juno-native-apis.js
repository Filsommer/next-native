// juno-native-apis: @next-native/core/platform appVersion / appBuild from the binary
// (`__nnHost.native.runtime`), and a system-browser sign-in's end as the page sees it: visibilitychange + pagehide
// while the sheet is up, visibilitychange + pageshow(persisted) when it closes, then @next-native/core/auth
// onSystemSignInEnd's reason (the runtimes' `nn-system-sign-in` module event).
var PROBE = "[project]/app/probe.tsx [app-client] (ecmascript)";
function out() { var n = nn.find(-1, function (x) { return x.props["data-testid"] === "out"; }); return n ? nn.text(n) : "(none)"; }
function emit(kind, value) { __nnWebEvent(kind, JSON.stringify(value)); }
globalThis.__scenario = [
  {
    name: "mount (the binary's runtime, NN_TEST_NATIVE: version 1.4.2, build 42)",
    run: function () { __nnMountIsland(-1, PROBE, "default", "{}"); },
  },
  {
    name: "appVersion / appBuild",
    run: function () { nn.check(out().indexOf("v:1.4.2 b:42|") === 0, "version: " + out()); },
  },
  {
    name: "the sheet comes up, then is cancelled",
    run: function () {
      emit("lifecycle", { event: "visibilitychange", state: "hidden" });
      emit("lifecycle", { event: "pagehide", persisted: true });
      emit("lifecycle", { event: "visibilitychange", state: "visible" });
      emit("lifecycle", { event: "pageshow", persisted: true });
      emit("module", { type: "nn-system-sign-in", detail: { type: "cancel" } });
    },
  },
  {
    name: "the page saw it as a page left and given back, then the reason",
    run: function () {
      nn.check(out() === "v:1.4.2 b:42|pending vis:hidden hide:true vis:visible show:true end:cancel", "events: " + out());
    },
  },
  { name: "a second flow ends with an error", run: function () { emit("module", { type: "nn-system-sign-in", detail: { type: "error", message: "no network" } }); } },
  { name: "with its message", run: function () { nn.check(/ end:cancel end:error:no network$/.test(out()), "error: " + out()); } },
];
