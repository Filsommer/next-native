// juno-gaps-triage: "am I in a browser" probes in an island, dev and release alike.
var PROBE = "[project]/app/probe.tsx [app-client] (ecmascript)";
function out() { var n = nn.find(-1, function (x) { return x.props["data-testid"] === "out"; }); return n ? nn.text(n) : "(none)"; }
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, PROBE, "default", "{}"); } },
  {
    name: "window.document / globalThis.document probes answer as in release (no throw)",
    run: function () {
      var s = out();
      // browser: @supabase/ssr's isBrowser() is a probe function, true in islands since typeof-document-libraries
      nn.check(s === "browser:true visible:true typeof:undefined lite:string/visible", "probes: " + s);
    },
  },
];
