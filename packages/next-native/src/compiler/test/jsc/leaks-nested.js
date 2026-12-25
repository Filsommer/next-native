// leaks.test.ts: an island nested in a client component's server children is keyed by its placeholder ("n<id>"), a
// document's id, which a later screen's same page has again. Parked with its page (an in-screen navigation), then its
// screen pruned: MAIN kept its frozen route and parking, so the later screen's nested island showed the old route and
// never ran its effects (a parked page's hidden <Activity>).
var PROV = "[project]/app/provider.tsx", PROBE = "[project]/app/probe.tsx";
var route = function (p, s) { return JSON.stringify({ pathname: p, search: "", params: {}, segments: [p.slice(1)], screen: s }); };
var props = function () { return JSON.stringify({ children: { $nnSlot: -10, islands: [{ at: -12, module: PROBE, export: "default", props: {} }] } }); };
var h;
globalThis.__effects = [];
globalThis.__scenario = [
  { name: "screen 2: a provider with a nested island", run: function () {
    __nnSetRoute(route("/a", 2), 2);
    h = __nnMountIsland(-1, PROV, "default", props(), 2);
  } },
  { name: "its page parked (an in-screen navigation), then the screen pruned", run: function () {
    nn.check(__effects.length && __effects.every(function (p) { return p === "/a"; }), "effects: " + __effects.join()); // (dev: StrictMode runs them twice)
    __effects = [];
    __nnFreezeRoute([h, "n-12"], route("/a", 2));
    __nnParkIslands([h, "n-12"]);
    __nnUnmountScreen(2);
  } },
  { name: "screen 3: the same page (the same placeholder ids)", run: function () {
    __nnSetRoute(route("/b", 3), 3);
    __nnMountIsland(-1, PROV, "default", props(), 3);
  } },
  { name: "its nested island runs its effects, with its own route", run: function () {
    nn.check(__effects.length && __effects.every(function (p) { return p === "/b"; }), "effects: " + __effects.join());
    nn.check(nn.text(-12) === "/b", "shows: " + nn.text(-12));
    var sizes = __nnSizes.islands();
    nn.check(sizes.frozen === 0 && sizes.parkedIslands === 0 && sizes.nestedScreens === 1, "kept: " + JSON.stringify(sizes));
  } },
];
