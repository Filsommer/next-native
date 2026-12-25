// web-values.test.ts (android-island-input): two islands of the same package module (a web fallback) under one server
// slot, both throwing natively in the same render: both re-mount as their web island; native is never asked for
// global-error.js (MAIN: the second instance asked, and the page became "This page couldn't load").
var LABEL = "[project]/vendor/node_modules/nn-styled/label.mjs", ROOT = "[project]/app/root.tsx";
var web = function (rootId) { return nn.find(rootId, function (n) { return n.tag === "nn-web" && n.props.module === LABEL; }); };
__nn.webReply = function () {};

globalThis.__scenario = [
  {
    name: "both instances become web islands; no global error asked",
    run: function () {
      var asked = [], had = __nn.islandError, error = console.error, warn = console.warn;
      __nn.islandError = function (at, message, digest, root, global) { asked.push(at + " " + global + " " + message); return false; };
      console.error = function () {}; console.warn = function () {};
      try {
        __nnMountIsland(-20, ROOT, "default", JSON.stringify({ children: { $nnSlot: -21, islands: [
          { at: -22, module: LABEL, export: "Label", props: { text: "a" } },
          { at: -23, module: LABEL, export: "Label", props: { text: "b" } },
        ] } }));
      } finally { __nn.islandError = had; console.error = error; console.warn = warn; }
      nn.check(asked.every(function (a) { return / false /.test(a); }), "no island asks for global-error.js: " + asked.join(" | "));
      nn.check(web(-22) !== null && web(-23) !== null, "both are nn-web elements: " + nn.text(-22) + " / " + nn.text(-23));
    },
  },
];
