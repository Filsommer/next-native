// web-island-exports.test.ts: app/consumer.tsx (native) imports app/prefs.ts and app/chart.tsx (web island modules): their
// factory, values, class, Map, PascalCase helper and call-made hook are the modules' own natively (used at consumer's top
// level and in its render); only what it renders as elements (PrefBadge, MemoBadge, chart's lowercase default, a lazy
// of it) are <nn-web>; leafy.tsx, which needs a DOM when it is evaluated, keeps its proxies.
var PREFS = "[project]/app/prefs.ts", CHART = "[project]/app/chart.tsx", CONSUMER = "[project]/app/consumer.tsx";
var webs = function (rootId) {
  var out = [], stack = [nn.tree(rootId)];
  while (stack.length) {
    var n = stack.shift();
    if (n.tag === "nn-web") out.push(n.props.module.replace("[project]/app/", "") + "#" + n.props.export);
    stack = (n.children || []).concat(stack);
  }
  return out.join(" ");
};
__nn.webReply = function () {};

globalThis.__scenario = [
  {
    name: "the consumer renders natively with prefs.ts's values, functions, class and hooks (no invalid hook call at load)",
    run: function () {
      __nnMountIsland(-1, CONSUMER, "default", "{}");
      var t = nn.text(-1);
      nn.check(t.indexOf("sanitized:a,b flag:true pref:init limit:3 count:7 periods:1w map:2 lookup:mapped new:n inst:inst price:$3.00 reg:1 same:true hooktag:T") >= 0, "consumer text: " + t);
    },
  },
  {
    name: "what it renders as elements are web islands: PrefBadge, MemoBadge, chart.tsx's lowercase default, a lazy of it, leafy.tsx",
    run: function () {
      var w = webs(-1);
      nn.check(w === "prefs.ts#PrefBadge prefs.ts#MemoBadge chart.tsx#default chart.tsx#default leafy.tsx#default", "nn-web elements: " + w);
      nn.check(nn.find(-1, function (n) { return n.tag === "canvas" || n.tag === "i" || n.tag === "b"; }) === null, "no native canvas / i / b: " + JSON.stringify(nn.tree(-1)));
    },
  },
];
