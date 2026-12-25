// next-docs-feature-audit: useLinkStatus under a Link is pending from the tap until native reports the navigation
// committed (__nnNavigationDone with the navigation's id), as Next's Link (an optimistic status in the navigation's
// transition). MAIN: always idle.
var K = "[project]/app/page.tsx";
var root = -90;
var S = { opts: [] };
var navigate = __nn.navigate;
__nn.navigate = function (url, options) { S.opts.push(Object.assign({ url: url }, JSON.parse(options))); return navigate(url, options); };
function text() { return nn.text(root); }
function tap(label) { var n = nn.byText(root, label); nn.check(n, "link " + label); return nn.tap(n); }
globalThis.__scenario = [
  { name: "mount", run: function () {
    __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {}, segments: [], screen: 2 }), 2);
    __nnMountIsland(root, K, "default", "{}", 2);
    nn.check(text() === "next idlekept idleswap idle", "first content: " + JSON.stringify(text()));
  } },
  { name: "tap next", run: function () { tap("next"); } },
  { name: "pending while native navigates", run: function () {
    var o = S.opts[S.opts.length - 1];
    nn.check(o && o.url === "/next" && o.nav > 0 && o.replace === false && o.scroll === true, "the push carries its id: " + JSON.stringify(o));
    nn.check(text() === "next pendingkept idleswap idle", "only the tapped link is pending: " + JSON.stringify(text()));
    S.next = o.nav;
    __nnNavigationDone(S.next);
  } },
  { name: "committed: idle", run: function () {
    nn.check(text() === "next idlekept idleswap idle", "idle once committed: " + JSON.stringify(text()));
  } },
  { name: "onNavigate preventDefault: no navigation", run: function () { S.count = S.opts.length; tap("kept"); } },
  { name: "(nothing pending)", run: function () {
    nn.check(S.opts.length === S.count, "no navigation: " + JSON.stringify(S.opts.slice(S.count)));
    nn.check(text() === "next idlekept idleswap idle", "still idle: " + JSON.stringify(text()));
  } },
  { name: "replace + scroll={false}", run: function () { tap("swap"); } },
  { name: "(its options reach native)", run: function () {
    var o = S.opts[S.opts.length - 1];
    nn.check(o && o.url === "/swap" && o.replace === true && o.scroll === false && o.nav > S.next, "replace, no scroll: " + JSON.stringify(o));
    nn.check(text() === "next idlekept idleswap pending", "swap pending: " + JSON.stringify(text()));
    __nnNavigationDone(o.nav);
  } },
  { name: "(idle)", run: function () { nn.check(text() === "next idlekept idleswap idle", "idle: " + JSON.stringify(text())); } },
];
