// next-lost-tests: useRouter()'s identity across navigations to the same page (Next's navigation e2e "should preserve
// identity when navigating to the same page"). navt-fix made the router one per (island, screen, transition wait):
// when the route context of a mounted island changed (Android: the router-change counter reached 2 on the first push),
// the router was a new object. It is one per hook now, stable while the component stays mounted, and its calls name
// the island and screen as of the last commit.
var K = "[project]/app/page.tsx";
var S = { opts: [] };
var navigate = __nn.navigate;
__nn.navigate = function (url, options) { S.opts.push(Object.assign({ url: url }, JSON.parse(options))); return navigate(url, options); };
function route(search, screen) { return JSON.stringify({ pathname: "/same", search: search, params: {}, segments: ["same"], screen: screen }); }
globalThis.__scenario = [
  { name: "mount on screen 4", run: function () {
    globalThis.__routers = [];
    __nnSetRoute(route("", 4), 4);
    S.h = __nnMountIsland(-81, K, "default", JSON.stringify({ n: 0 }), 4);
  } },
  // Android before the fix, for a push to the same page: the web `route` event alone (web/location.js: a route without
  // native's screen and segments), native's route state only at the next event dispatch
  { name: "the same page with another query: the web route event first", run: function () {
    __nnWebEvent("route", JSON.stringify({ screen: 4, route: "/same?count=1", depth: 1, pop: false, urls: ["/same?count=1"], index: 0 }));
    __nnUpdateIsland(S.h, JSON.stringify({ n: 1 }));
  } },
  { name: "then native's route state", run: function () {
    __nnSetRoute(route("?count=1", 4), 4);
    __nnUpdateIsland(S.h, JSON.stringify({ n: 2 }));
  } },
  { name: "(one router across the renders)", run: function () {
    var r = globalThis.__routers;
    nn.check(r.length >= 3, "rendered at least 3 times: " + r.length);
    nn.check(r.every(function (x) { return x === r[0]; }), "useRouter() kept its identity over " + r.length + " renders");
    r[0].push("/next");
  } },
  { name: "(its call names the island and the screen of the last commit)", run: function () {
    var o = S.opts.filter(function (o) { return o.url === "/next"; })[0];
    nn.check(o && o.island === S.h && o.screen === 4 && o.replace === false, "push names island " + S.h + " and screen 4: " + JSON.stringify(S.opts));
  } },
];
