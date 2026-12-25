// island-boundary-at-use.test.ts: the login page (native) imports the workspace store, whose manifests import() the chart
// widget (a web island) and whose side-effect import needs a DOM at load (inside its proxy's try): the page renders
// natively and the lazily loaded chart widget is its web island where it is rendered; the list renders natively around
// measure.tsx's and tag-badge.tsx's web islands (the badge reads TAG of register-tag.ts); the zoom page calls map.tsx's
// zoom (map.tsx defines a custom element at load) and is a web island as a whole.
var webs = function (rootId) {
  var out = [], stack = [nn.tree(rootId)];
  while (stack.length) {
    var n = stack.shift();
    if (n.tag === "nn-web") out.push(n.props.module.replace("[project]/", "") + "#" + n.props.export);
    stack = (n.children || []).concat(stack);
  }
  return out.join(" ");
};
__nn.webReply = function () {};

globalThis.__scenario = [
  {
    name: "the login page renders natively with the store's state",
    run: function () {
      __nnMountIsland(-1, "[project]/app/login/page.tsx", "default", "{}");
      __nnMountIsland(-2, "[project]/app/list.tsx", "default", "{}");
      var t = nn.text(-1);
      nn.check(t.indexOf("login-native-code ws") >= 0, "login text: " + t);
      nn.check(nn.text(-2).indexOf("list-native-code") >= 0, "list text: " + nn.text(-2));
    },
  },
  {
    name: "the chart widget is a web island where the page renders it; measure.tsx's component where the list does",
    run: function () {
      nn.check(webs(-1) === "app/chart-widget.tsx#ChartWidget", "page nn-web: " + webs(-1));
      nn.check(nn.find(-1, function (n) { return n.tag === "canvas"; }) === null, "no native canvas: " + JSON.stringify(nn.tree(-1)));
      nn.check(webs(-2) === "app/measure.tsx#Measured app/tag-badge.tsx#TagBadge app/map.tsx#Map", "list nn-web: " + webs(-2));
    },
  },
  {
    // (what reads register-tag.ts' TAG or calls map.tsx's zoom is the web island: natively those are proxies)
    name: "the zoom page, which calls an export of a module that needs a DOM when evaluated, is its own web island",
    run: function () {
      __nnMountIsland(-3, "[project]/app/zoom.tsx", "default", "{}");
      nn.check(webs(-3) === "app/zoom.tsx#default", "zoom nn-web: " + webs(-3) + " text: " + nn.text(-3));
    },
  },
];
