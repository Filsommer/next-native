// nav-transitions: an island whose first render suspends outside every Suspense boundary (a client page that use()s
// data without a boundary or a loading.tsx) no longer stops the screen's other islands: it waits in a root of its own,
// native hears it is held (`__nn.islandHeld`) until it commits, which it does when its data arrives even while the
// navigation that showed it is pending in the caller's transition (native ends that one after the commit). MAIN:
// nothing of the screen committed while it waited (the layout's counter did not update) and native never knew.
var L = "[project]/app/layout-counter.tsx", P = "[project]/app/page.tsx";
var layout = -80, page = -81;
var S = { held: [], navs: [] };
__nn.islandHeld = function (at, waits, screen) { S.held.push([at, waits, screen]); };
var navigate = __nn.navigate;
__nn.navigate = function (url, options) { S.navs.push(JSON.parse(options)); return navigate(url, options); };
globalThis.__scenario = [
  { name: "the layout's island", run: function () {
    __nnSetRoute(JSON.stringify({ pathname: "/a", search: "", params: {}, segments: ["a"], screen: 4 }), 4);
    __nnMountIsland(layout, L, "default", "{}", 4);
    nn.check(nn.text(layout).indexOf("count 0") >= 0, "layout: " + nn.text(layout));
  } },
  { name: "a navigation in a transition (router.push)", run: function () { nn.tap(nn.byText(layout, "go idle")); } },
  { name: "the page's island suspends without a boundary", run: function () {
    nn.check(nn.text(layout).indexOf("go pending") >= 0 && S.navs.length === 1 && S.navs[0].nav > 0, "navigation pending: " + nn.text(layout) + " " + JSON.stringify(S.navs));
    __nnMountIsland(page, P, "default", "{}", 4);
    nn.check(S.held.length === 1 && S.held[0][0] === page && S.held[0][1] === true && S.held[0][2] === 4, "native hears it is held: " + JSON.stringify(S.held));
    nn.check(nn.text(page) === "", "nothing of the page yet: " + JSON.stringify(nn.text(page)));
  } },
  { name: "the layout's island still works", run: function () { nn.tap(nn.byText(layout, "count")); } },
  { name: "(its update committed)", run: function () {
    nn.check(nn.text(layout).indexOf("count 1") >= 0, "layout updated while the page waits: " + nn.text(layout));
    globalThis.__resolvePage("page data");
  } },
  { name: "the page commits once its data is there (the navigation still pending)", run: function () {
    nn.check(nn.text(page).indexOf("page data") >= 0, "page: " + JSON.stringify(nn.text(page)));
    nn.check(S.held.length === 2 && S.held[1][0] === page && S.held[1][1] === false, "native hears it committed: " + JSON.stringify(S.held));
    nn.check(nn.text(layout).indexOf("go pending") >= 0, "the navigation is still pending: " + nn.text(layout));
    __nnNavigationDone(S.navs[0].nav);
  } },
  { name: "native ended the navigation", run: function () {
    nn.check(nn.text(layout).indexOf("go idle") >= 0, "not pending: " + nn.text(layout));
    nn.tap(nn.byText(page, "page data"));
  } },
  { name: "(the page keeps working)", run: function () {
    nn.check(nn.text(page).indexOf("page data 1") >= 0, "page state: " + JSON.stringify(nn.text(page)));
    __nnUnmountIsland(2);
    nn.check(nn.text(page) === "", "unmounted: " + JSON.stringify(nn.text(page)));
  } },
  { name: "a held island unmounted before it commits ends its hold", run: function () {
    globalThis.__nextPage = new Promise(function () {});
    var h = __nnMountIsland(-82, P, "default", JSON.stringify({ again: true }), 4);
    nn.check(S.held.length === 3 && S.held[2][1] === true, "held again: " + JSON.stringify(S.held));
    __nnUnmountIsland(h);
    nn.check(S.held.length === 4 && S.held[3][0] === -82 && S.held[3][1] === false, "released on unmount: " + JSON.stringify(S.held));
    nn.tap(nn.byText(layout, "count"));
  } },
  { name: "(the layout still works)", run: function () {
    nn.check(nn.text(layout).indexOf("count 2") >= 0, "layout: " + nn.text(layout));
  } },
];
