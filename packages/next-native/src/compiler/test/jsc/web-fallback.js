// corpus-new-apps: package client modules the DOM scan lists render natively; one that throws re-mounts as its web
// island (runtime/islands.js IslandBoundary), one that renders stays native. On dom.test.ts's FALLBACK_FILES project.
var K = function (file) { return "[project]/vendor/node_modules/" + file; };
var web = function (rootId, key) { return nn.find(rootId, function (n) { return n.tag === "nn-web" && n.props.module === key; }); };

globalThis.__scenario = [
  {
    name: "a listed package island that throws natively (Emotion's sheet) re-mounts as its web island",
    run: function () {
      __nnMountIsland(-1, K("nn-ui/box.mjs"), "default", JSON.stringify({ children: "box child" }));
      var w = web(-1, K("nn-ui/box.mjs"));
      nn.check(w !== null && w.props.export === "default", "Box is an nn-web element: " + nn.text(-1));
      nn.check(nn.text(-1).indexOf("box-native-code") < 0, "no native Box: " + nn.text(-1));
    },
  },
  {
    name: "a listed package island that renders natively stays native (pliny's provider around the layout)",
    run: function () {
      __nnMountIsland(-2, K("nn-search/provider.mjs"), "SearchProvider", JSON.stringify({ children: "layout" }));
      nn.check(nn.text(-2).indexOf("provider-native-code") >= 0, "native: " + nn.text(-2));
      nn.check(nn.find(-2, function (n) { return n.tag === "nn-web"; }) === null, "no web island");
    },
  },
  {
    name: "a package island not in the list renders natively",
    run: function () {
      __nnMountIsland(-3, K("nn-ui/plain.mjs"), "default", "{}");
      nn.check(nn.text(-3).indexOf("plain-native-code") >= 0, "native: " + nn.text(-3));
    },
  },
];
