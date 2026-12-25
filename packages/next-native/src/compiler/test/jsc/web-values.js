// web-values.test.ts: MUI's ThemeProvider (a package island that falls back to its web island) given the app's theme.ts
// (a web island module) as a value. Native Flight passes it as {"$nnRef"}: natively that is theme.ts's own theme.
var THEMING = "[project]/vendor/node_modules/nn-theming/provider.mjs", THEME = "[project]/app/theme.ts";
var web = function (rootId, key) { return nn.find(rootId, function (n) { return n.tag === "nn-web" && n.props.module === key; }); };
__nn.webReply = function () {};

globalThis.__scenario = [
  {
    name: "ThemeProvider gets the theme itself natively; its DOM use throws: it re-mounts as its web island",
    run: function () {
      __nnMountIsland(-1, THEMING, "ThemeProvider", JSON.stringify({ theme: { $nnRef: { module: THEME, export: "default" } }, children: "page" }));
      nn.check(globalThis.__nnTheme && globalThis.__nnTheme.color === "teal" && globalThis.__nnTheme.made === true, "the native theme: " + JSON.stringify(globalThis.__nnTheme));
      var w = web(-1, THEMING);
      nn.check(w !== null, "ThemeProvider is an nn-web element: " + nn.text(-1));
      nn.check(nn.text(-1).indexOf("themed-") < 0, "no native ThemeProvider left: " + nn.text(-1));
    },
  },
  {
    name: "its theme crosses as the page's theme.ts ($nnRef), not as a function calling native ($nnFn)",
    run: function () {
      var props = JSON.parse(web(-1, THEMING).props.props);
      nn.check(JSON.stringify(props.theme) === JSON.stringify({ $nnRef: { module: THEME, export: "default" } }), "theme: " + JSON.stringify(props.theme));
    },
  },
];
