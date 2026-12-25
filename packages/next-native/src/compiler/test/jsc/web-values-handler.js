// web-values.test.ts: a client module's function (app/handlers.ts, not in the web islands page) given by the server to a
// web island (app/chart.tsx): it stays a call back to native ({"$nnFn"}); a {"$nnRef"} the page skips would lose it.
var CHART = "[project]/app/chart.tsx", H = "[project]/app/handlers.ts";
var web = function (rootId, key) { return nn.find(rootId, function (n) { return n.tag === "nn-web" && n.props.module === key; }); };
__nn.webReply = function () {};

globalThis.__scenario = [
  {
    name: "a client-module handler given by the server to a web island crosses as a call to native ($nnFn)",
    run: function () {
      __nnMountIsland(-1, CHART, "default", JSON.stringify({ onPick: { $nnRef: { module: H, export: "onPick" } }, label: "x" }));
      var w = web(-1, CHART);
      nn.check(w !== null, "chart is an nn-web element: " + nn.text(-1));
      var onPick = JSON.parse(w.props.props).onPick;
      nn.check(JSON.stringify(onPick) === JSON.stringify({ $nnFn: "onPick" }), "onPick: " + JSON.stringify(onPick));
    },
  },
];
