// nav-transitions fix (skeptic §8.4): while a navigation started in a transition is pending, do other transitions of the app commit?
var K = "[project]/app/page.tsx";
var root = -70;
var S = { opts: [] };
var navigate = __nn.navigate;
__nn.navigate = function (url, options) { S.opts.push(JSON.parse(options)); return navigate(url, options); };
function text() { return nn.text(root); }
function tap(label) { var n = nn.byText(root, label); nn.check(n, "button " + label); return nn.tap(n); }
globalThis.__scenario = [
  { name: "mount", run: function () {
    __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {}, segments: [], screen: 3 }), 3);
    __nnMountIsland(root, K, "default", "{}", 3);
    nn.check(text().indexOf("go idle") >= 0, "first content: " + text());
  } },
  { name: "before any navigation: a transition commits", run: function () { tap("tcount"); } },
  { name: "(committed)", run: function () { nn.check(text().indexOf("tcount 1") >= 0, "tcount 1 with no navigation pending: " + text()); } },
  { name: "startTransition(() => router.push(href))", run: function () { tap("go"); } },
  { name: "pending", run: function () { nn.check(text().indexOf("go pending") >= 0, "pending: " + text()); tap("tcount"); } },
  { name: "another transition while the navigation is pending", run: function () {
    nn.check(text().indexOf("tcount 2") >= 0, "startTransition(setN) commits while a navigation is pending: " + text());
    tap("tab");
  } },
  { name: "a useTransition tab switch while the navigation is pending", run: function () {
    nn.check(text().indexOf("tab b") >= 0, "useTransition tab switch commits while a navigation is pending: " + text());
    tap("plain");
  } },
  { name: "a plain update", run: function () {
    nn.check(text().indexOf("plain 1") >= 0, "plain setState commits: " + text());
    __nnNavigationDone(S.opts[S.opts.length - 1].nav);
  } },
  { name: "after the navigation ended", run: function () {
    nn.check(text().indexOf("go idle") >= 0 && text().indexOf("tcount 2") >= 0 && text().indexOf("tab b") >= 0, "all committed after done: " + text());
  } },
];
