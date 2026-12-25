// Two contexts with functions; the page reads the second one first and keeps its function; a late read of the first one
// (before it in contexts() order) puts it before the other in $nnCtx.values: the kept function stays its context's.
var K = function (name) { return "[project]/app/" + name + ".tsx"; };
var ID = function (n) { return "app/two.tsx:" + n; };
var web = function () { return nn.find(-12, function (n) { return n.tag === "nn-web"; }); };
var ctx = function () { var w = web(); return w && JSON.parse(w.props.props).$nnCtx; };
var kept, callId = 0;
var call = function (fn, args) { __nnDispatch(web().id, "onWebCall", JSON.stringify({ fn: fn, args: args || [], callId: ++callId })); };
var replies = [];
__nn.webReply = function (view, id, ok, json) { replies.push(ok + " " + json); };
// the functions the page holds, by context: {id: {toggle: path}}
var values = function () { var o = {}; ctx().values.forEach(function (v) { o[v[0]] = v[1]; }); return o; };
var ns = function () { var v = values(); return [ID(0), ID(1)].map(function (id) { return v[id] ? v[id].n : "-"; }).join(" "); };

globalThis.__scenario = [
  {
    name: "both held; the page reads Theme",
    run: function () {
      __nnMountIsland(-10, K("two"), "Provs", JSON.stringify({ children: { $nnSlot: -11, islands: [{ at: -12, module: K("two-reader"), export: "default", props: {} }] } }));
    },
  },
  { name: "reported", run: function () { nn.check(web(), "a web island"); call("$nnNeeds", [[ID(1)]]); } },
  {
    name: "the page keeps Theme's toggle and calls it",
    run: function () { nn.check(ns() === "- 0", "Theme only: " + ns()); kept = values()[ID(1)].toggle.$nnFn; call(kept); },
  },
  { name: "a late read of Sidebar", run: function () { nn.check(ns() === "- 1", "Theme 1: " + ns()); call("$nnNeeds", [[ID(0)]]); } },
  {
    name: "the kept function is still Theme's",
    run: function () {
      nn.check(ns() === "0 1", "both: " + ns());
      nn.check(values()[ID(1)].toggle.$nnFn === kept, "one path, so one function in the page: " + kept + " " + values()[ID(1)].toggle.$nnFn);
      call(kept);
    },
  },
  { name: "Sidebar's own", run: function () { nn.check(ns() === "0 2", "Theme 2, Sidebar 0: " + ns()); call(values()[ID(0)].toggle.$nnFn); } },
  { name: "a path of none rejects", run: function () { nn.check(ns() === "1 2", "Sidebar 1: " + ns()); call("$nnCtx.values.no.1.toggle"); } },
  {
    name: "replies",
    run: function () {
      var bad = replies.filter(function (r) { return r.indexOf("true") !== 0; });
      nn.check(bad.length === 1 && bad[0].indexOf("no function prop") > 0, "one rejection: " + JSON.stringify(replies));
    },
  },
];
