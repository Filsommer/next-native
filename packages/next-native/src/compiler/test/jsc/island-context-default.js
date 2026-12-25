// A stateful provider whose value starts at createContext's default and goes back to it (src/runtime/context-bridge.js:
// provided is the fiber tree's answer, not the value's), on the temp project of island-context.test.ts.
var K = function (name) { return "[project]/app/" + name + ".tsx"; };
var ID = "app/mode.tsx:0";
var web = function () { return nn.find(-12, function (n) { return n.tag === "nn-web" && n.props.module === K("mode-reader"); }); };
var ctx = function () { var w = web(); return w && JSON.parse(w.props.props).$nnCtx; };
var mode = function () { var c = ctx(); return JSON.stringify(c && c.values); };
__nn.webReply = function () {};

globalThis.__scenario = [
  {
    name: "a provider at the default value ('light') is held, like any provider",
    run: function () {
      __nnMountIsland(-10, K("mode"), "ModeProvider", JSON.stringify({ children: { $nnSlot: -11, islands: [{ at: -12, module: K("mode-reader"), export: "default", props: {} }] } }));
      nn.check(JSON.stringify(ctx()) === JSON.stringify({ values: [], held: [ID], wrap: [] }), "held: " + JSON.stringify(ctx()));
      __nnDispatch(web().id, "onWebCall", JSON.stringify({ fn: "$nnNeeds", args: [[ID]], callId: 1 }));
    },
  },
  { name: "read: the default crosses", run: function () { nn.check(mode() === JSON.stringify([[ID, "light"]]), "light: " + mode()); globalThis.__setMode("dark"); } },
  { name: "native sets dark", run: function () { nn.check(mode() === JSON.stringify([[ID, "dark"]]), "dark: " + mode()); globalThis.__setMode("light"); } },
  { name: "back to the default", run: function () { nn.check(mode() === JSON.stringify([[ID, "light"]]), "light again: " + mode()); globalThis.__setMode("dark"); } },
  { name: "dark again", run: function () { nn.check(mode() === JSON.stringify([[ID, "dark"]]), "dark again: " + mode()); } },
];
