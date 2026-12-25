// web-island-slots.test.ts: a web island's useSelectedLayoutSegment(s)(slot) (webview/next-navigation.js) reads the
// route its proxy sends (web-proxy.js): `children` and each of the app's parallel slots, as a native island's hook
// answers them (shims/next-navigation.js: native's slotSegments op for another slot). MAIN sent `children` only.
var TABS = "[project]/app/tabs.tsx";
var web = function (rootId) { return nn.find(rootId, function (n) { return n.tag === "nn-web" && n.props.module === TABS; }); };
__nn.webReply = function () {};
var asked = [];
var formOp = __nn.formOp;
__nn.formOp = function (op, id, arg) {
  if (op !== "slotSegments") return formOp ? formOp(op, id, arg) : "";
  var a = JSON.parse(arg);
  asked.push(a.slot + "@" + a.depth);
  // the root layout's @modal shows photo 3 intercepted; @team (another layout's slot) is not at depth 0
  return JSON.stringify(a.slot === "modal" && a.depth === 0 ? ["(__SLOT__)", "(.)photos", "3"] : []);
};

globalThis.__scenario = [
  {
    name: "a web island in the root layout gets children's and every slot's segments",
    run: function () {
      __nnSetRoute(JSON.stringify({ pathname: "/photos/3", search: "", params: { id: "3" }, segments: ["photos", "3"] }));
      __nnMountIsland(-1, TABS, "default", JSON.stringify({ $nnDepth: 0 }));
      var w = web(-1);
      nn.check(w !== null, "tabs.tsx is an nn-web element: " + nn.text(-1));
      var route = JSON.parse(w.props.props).$nnRoute;
      nn.check(JSON.stringify(route.segments) === '["photos","3"]', "children: " + JSON.stringify(route.segments));
      nn.check(JSON.stringify(route.slots) === '{"modal":["(__SLOT__)","(.)photos","3"],"team":[]}', "slots: " + JSON.stringify(route.slots));
      nn.check(asked.indexOf("modal@0") >= 0 && asked.indexOf("team@0") >= 0, "asked native: " + asked.join());
    },
  },
  {
    name: "an island inside the modal slot's subtree: children is that slot's chain below its segment",
    run: function () {
      __nnMountIsland(-2, TABS, "default", JSON.stringify({ $nnDepth: 1, $nnInSlot: ["modal", 1] }));
      var route = JSON.parse(web(-2).props.props).$nnRoute;
      nn.check(JSON.stringify(route.segments) === '["(.)photos","3"]', "children in the slot: " + JSON.stringify(route.segments));
    },
  },
];
