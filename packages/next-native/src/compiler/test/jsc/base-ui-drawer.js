// A Base UI Drawer in JavaScriptCore (edge-logged-in-2): Base UI's Drawer has no handle part, so on the web every handle
// is the app's (Edge's phone sheet draws `.phone-sheet__grabber`); the native sheet shows no system grabber beside it.
var LAB = "[project]/app/lab.tsx [app-client] (ecmascript)";
function overlay() {
  var out = null;
  (function walk(n) { if (n.tag === "nn-overlay") out = n; (n.children || []).forEach(walk); })(nn.tree(-1));
  return out;
}
globalThis.__scenario = [
  {
    name: "an open Base UI Drawer: a kind drawer sheet without the system's grabber; the app's own handle is in it",
    run: function () {
      __nnMountIsland(-1, LAB, "default", "{}");
      var o = overlay();
      nn.check(o && o.props.kind === "drawer" && o.props.open === true, "the drawer's nn-overlay, open: " + JSON.stringify(o && o.props));
      nn.check(o.props.grabber === false, "no system grabber (MAIN: " + JSON.stringify(o.props.grabber) + ")");
      nn.check(o.props.dismissible === false && o.props.swipeDismissible === true, "disablePointerDismissal still allows a swipe");
      nn.check(!!nn.find(o.id, function (n) { return n.props.className === "app-grabber"; }), "the app's handle is in the sheet");
    },
  },
];
