// leaks.test.ts (skeptic's repro): pruning a screen forgets the nested keys ("n<placeholder id>") it rendered, but one
// a live screen renders too stays: screen 2's nested island, started over once (a redirect), must not start over again
// when screen 3, with the same page (the same placeholder ids), is pruned (MAIN 05aedbae: its effects ran again, [/a,/a]).
var PROV = "[project]/app/provider.tsx", PROBE = "[project]/app/probe.tsx";
var route = function (p, s) { return JSON.stringify({ pathname: p, search: "", params: {}, segments: [p.slice(1)], screen: s }); };
var props = function () { return JSON.stringify({ children: { $nnSlot: -10, islands: [{ at: -12, module: PROBE, export: "default", props: {} }] } }); };
globalThis.__effects = [];
globalThis.__scenario = [
  { name: "screen 2: a provider with a nested island", run: function () {
    __nnSetRoute(route("/a", 2), 2);
    __nnMountIsland(-1, PROV, "default", props(), 2);
  } },
  { name: "its segment starts over once (a redirect)", run: function () { __nnRemount(["n-12"], 0); } },
  { name: "screen 3 pushed: the same page", run: function () {
    __nnSetRoute(route("/b", 3), 3);
    __nnMountIsland(-21, PROV, "default", props(), 3);
  } },
  { name: "back to screen 2, screen 3 pruned", run: function () {
    __nnSetRoute(route("/a", 2), 2);
    __effects = [];
    __nnUnmountScreen(3);
  } },
  { name: "a later frozen-route notification", run: function () { __nnRemount([], 0); } },
  { name: "screen 2's nested island did not start over", run: function () {
    nn.check(__effects.length === 0, "effects: [" + __effects.join() + "]");
    nn.check(nn.text(-12) === "/a", "shows: " + nn.text(-12));
    nn.check(__nnSizes.islands().nestedScreens === 1, "kept: " + JSON.stringify(__nnSizes.islands()));
  } },
  { name: "screen 2 pruned too: nothing kept", run: function () {
    __nnUnmountScreen(2);
    var sizes = __nnSizes.islands();
    nn.check(sizes.nestedScreens === 0 && sizes.frozen === 0, "kept: " + JSON.stringify(sizes));
  } },
];
