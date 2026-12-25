// next-docs-feature-audit: instrumentation-client.ts ran when the bundle loaded (before any island), and its
// onRouterTransitionStart sees native's pushes, replaces and pops ("route" events). MAIN: never ran.
var K = "[project]/app/page.tsx";
function route(path, screen) { return JSON.stringify({ pathname: path, search: "", params: {}, segments: [], screen: screen }); }
function ev(screen, path, depth, pop) { __nnWebEvent("route", JSON.stringify({ screen: screen, route: path, depth: depth, pop: pop, urls: [path], index: 0 })); }
globalThis.__scenario = [
  { name: "loaded before the first island", run: function () {
    nn.check(JSON.stringify(globalThis.__instr) === '["loaded","function"]', "ran at load: " + JSON.stringify(globalThis.__instr));
    __nnSetRoute(route("/", 1), 1);
    __nnMountIsland(-1, K, "default", "{}", 1);
  } },
  { name: "the page saw it", run: function () {
    nn.check(nn.text(-1) === 'page sees ["loaded","function"]', "page: " + nn.text(-1));
    nn.check(performance.getEntriesByName("app-init").length === 1, "performance.mark from the file");
    ev(1, "/", 1, false); // the launch page shown: no transition
    ev(2, "/a?x=1", 2, false);
  } },
  { name: "a replace (same depth), then back", run: function () {
    ev(3, "/b", 2, false);
    ev(1, "/", 1, true);
  } },
  { name: "the hook's calls", run: function () {
    var got = globalThis.__instr.slice(2);
    nn.check(JSON.stringify(got) === JSON.stringify(["push /a?x=1", "replace /b", "traverse /"]), "transitions: " + JSON.stringify(got));
  } },
];
