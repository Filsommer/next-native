// next-conformance-10: Next's client global window.next ({version, appDir, router}; see next-conformance-10.test.ts).
var K = "[project]/app/page.tsx";
var root = -96;
var S = { navs: [], refreshes: 0 };
var navigate = __nn.navigate;
__nn.navigate = function (url, options) { S.navs.push(url); return navigate(url, options); };
__nn.refresh = function () { S.refreshes++; };
globalThis.__scenario = [
  { name: "mount", run: function () {
    __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {}, segments: [], screen: 4 }), 4);
    __nnMountIsland(root, K, "default", "{}", 4);
  } },
  { name: "window.next: version, appDir, the router", run: function () {
    var n = window.next;
    nn.check(n && typeof n === "object", "window.next: " + typeof n);
    nn.check(n.version === globalThis.__nextVersion, "version: " + n.version + " (want " + globalThis.__nextVersion + ")");
    nn.check(n.appDir === true, "appDir: " + n.appDir);
    nn.check(n.router && typeof n.router.push === "function" && typeof n.router.refresh === "function" && typeof n.router.prefetch === "function", "router methods");
    n.router.refresh();
    n.router.push("/elsewhere");
  } },
  { name: "window.next.router reaches the native router", run: function () {
    nn.check(S.refreshes === 1, "refresh: " + S.refreshes);
    nn.check(S.navs[S.navs.length - 1] === "/elsewhere", "push: " + JSON.stringify(S.navs));
    nn.check(nn.text(root).indexOf("no navigation import") >= 0, "the island rendered: " + nn.text(root));
  } },
];
