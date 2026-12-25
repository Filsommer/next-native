// Web island proxies (src/runtime/web-proxy.js) and DOM errors, on the temp project of dom.test.ts.
var K = function (name) { return "[project]/app/" + name + ".tsx"; };
var replies = [];
__nn.webReply = function (viewId, callId, ok, json) { replies.push([viewId, callId, ok, json]); };
// next/navigation in web islands: the route (islands without a screen: the last one set) and the router function
var NAV = { $nnRoute: { pathname: "/", search: "", params: {}, segments: [] }, $nnNav: { $nnFn: "$nnNav" } };
var withNav = function (props) { return Object.assign(props, NAV); };
var web = function (rootId, module) { return nn.find(rootId, function (n) { return n.tag === "nn-web" && n.props.module === K(module); }); };

globalThis.__scenario = [
  {
    name: "a native island renders web islands as nn-web elements with JSON props",
    run: function () {
      __nnMountIsland(-1, K("panel"), "default", "{}");
      var chart = web(-1, "chart");
      nn.check(chart && chart.props.export === "default", "chart is an nn-web element");
      var b = { $nnEl: { tag: "b", props: { className: "x", onClick: { $nnFn: "title.$nnEl.props.children.0.$nnEl.props.onClick" }, children: "bold" } } };
      var widget = { $nnEl: { module: K("widget"), export: "default", props: { n: 1 } } };
      // a native component of the module crosses as the web islands page's copy (its module's local, exported there);
      // one declared inside the component cannot and is left out
      var native = { $nnEl: { module: K("panel"), export: "__nnLocal$Native", props: {} } };
      var props = { points: [1, 2], at: { $nnDate: "2026-10-07T00:00:00.000Z" }, onPick: { $nnFn: "onPick" },
        title: { $nnEl: { tag: null, props: { children: [b, " ", widget, native, null] } } } };
      nn.check(chart.props.props === JSON.stringify(withNav(props)), "props JSON: " + chart.props.props);
      nn.check((chart.props.$events || []).indexOf("onWebCall") >= 0, "listens to onWebCall");
      nn.check(web(-1, "widget") !== null, "the detected island is a web island too");
      nn.check(nn.text(-1) === "picked: 0", "no web code runs natively: " + nn.text(-1));
      __nnDispatch(chart.id, "onWebCall", JSON.stringify({ fn: "onPick", args: [21], callId: 7 }));
      nn.check(nn.text(-1) === "picked: 21", "the call updated the native island: " + nn.text(-1));
      __nnDispatch(chart.id, "onWebCall", JSON.stringify({ fn: "title.$nnEl.props.children.0.$nnEl.props.onClick", args: [], callId: 6 }));
      nn.check(nn.text(-1) === "picked: -1", "a function prop of an element prop: " + nn.text(-1));
    },
  },
  {
    name: "the call's result goes back with __nn.webReply; unknown functions fail",
    run: function () {
      var chart = web(-1, "chart");
      nn.check(JSON.stringify(replies) === JSON.stringify([[chart.id, 7, true, "42"], [chart.id, 6, true, "null"]]), "replies: " + JSON.stringify(replies));
      __nnDispatch(chart.id, "onWebCall", JSON.stringify({ fn: "nope", args: [], callId: 8 }));
      nn.check(replies[2][1] === 8 && replies[2][2] === false && /no function prop nope/.test(replies[2][3]), "error reply: " + JSON.stringify(replies[2]));
      // the web island's useRouter().push (webview/next-navigation.js) is the native router's
      var navigated = [];
      var navigate = __nn.navigate;
      __nn.navigate = function (href, options) { navigated.push([href, options]); };
      __nnDispatch(chart.id, "onWebCall", JSON.stringify({ fn: "$nnNav", args: ["push", "/team?view=list", { scroll: false }], callId: 9 }));
      __nnDispatch(chart.id, "onWebCall", JSON.stringify({ fn: "$nnNav", args: ["constructor", "x"], callId: 10 }));
      __nn.navigate = navigate;
      nn.check(JSON.stringify(navigated) === JSON.stringify([["/team?view=list", JSON.stringify({ replace: false, scroll: false })]]), "router.push: " + JSON.stringify(navigated));
    },
  },
  {
    name: "server children cross into a web island as the tree native rendered; a next/link element as its <a>",
    run: function () {
      var tree = [{ $nnEl: { tag: "p", props: { className: "s", children: ["server ", { $nnEl: { module: K("widget"), export: "default", props: {} } }] } } }];
      var asked = [];
      var formOp = __nn.formOp;
      __nn.formOp = function (op, id, arg) { if (op !== "slot") return formOp(op, id, arg); asked.push(id); return JSON.stringify(tree); };
      __nnMountIsland(-4, K("frame"), "default", JSON.stringify({ children: { $nnSlot: -50, islands: [] } }));
      __nn.formOp = formOp;
      var chart = web(-4, "chart");
      var props = { points: [], title: { $nnEl: { tag: "a", props: { className: "l", children: "go", href: "/x" } } },
        children: tree[0] }; // one server element crosses as itself (web-proxy.js slotElement: asChild in the page)
      nn.check(chart && chart.props.props === JSON.stringify(withNav(props)), "props JSON: " + (chart && chart.props.props));
      // (once per render: twice with strict dev roots, which render twice: strict-dev.js)
      nn.check(asked.join() === (globalThis.__nnStrictDev ? "-50,-50" : "-50"), "asked native for the holder's tree: " + asked.join());
    },
  },
  {
    name: "`instanceof HTMLElement` in a native island is false, not a ReferenceError (no render loop)",
    run: function () {
      __nnMountIsland(-3, K("guard"), "default", "{}");
      nn.check(web(-3, "guard") === null && nn.text(-3) === "guard 0", "native: " + nn.text(-3));
      var p = nn.find(-3, function (n) { return n.tag === "p"; });
      __nnDispatch(p.id, "onClick", "{}");
      __nnDispatch(p.id, "onClick", "{}");
    },
  },
  {
    name: "…its effects' cleanups ran with the check",
    run: function () { nn.check(nn.text(-3) === "guard 2", "re-rendered twice: " + nn.text(-3)); },
  },
  {
    name: "an island touching the DOM in an effect…",
    run: function () { __nnMountIsland(-2, K("touches-dom"), "default", "{}"); },
  },
  {
    name: "…falls back to its server children (after its passive effects ran)",
    run: function () { nn.check(nn.text(-2) === "", "boundary rendered the (empty) server children: " + nn.text(-2)); },
  },
];
