// next-docs-feature-audit: next/link, next/navigation and next/offline details (see next-docs-audit.test.ts).
var K = "[project]/app/page.tsx";
var root = -95;
var S = { navs: [], shares: [] };
var navigate = __nn.navigate;
__nn.navigate = function (url, options) { S.navs.push(url); return navigate(url, options); };
var web = globalThis.__nnWeb;
web.share = function (json) { S.shares.push(JSON.parse(json)); };
function text() { return nn.text(root); }
globalThis.__scenario = [
  { name: "mount on /?a=1&a=2", run: function () {
    __nnSetRoute(JSON.stringify({ pathname: "/", search: "?a=1&a=2", params: {}, segments: [], screen: 4 }), 4);
    __nnMountIsland(root, K, "default", "{}", 4);
  } },
  { name: "legacyBehavior: one a, the child's props and href", run: function () {
    var as = []; (function walk(n) { if (n.tag === "a") as.push(n); (n.children || []).forEach(walk); })(nn.tree(root));
    var legacy = as.filter(function (a) { return nn.text(a) === "legacy"; });
    nn.check(as.length === 4 && legacy.length === 1, "four links, one a each: " + JSON.stringify(as.map(function (a) { return [a.tag, a.props.className, a.props.href]; })));
    nn.check(legacy[0] && legacy[0].props.className === "btn" && legacy[0].props.href === "/legacy", "the child a has its class and the href: " + JSON.stringify(legacy[0] && legacy[0].props));
    nn.tap(legacy[0]);
  } },
  { name: "(the tap ran the child's onClick, then navigated)", run: function () {
    nn.check(globalThis.__childClick === true, "child onClick ran");
    nn.check(S.navs[S.navs.length - 1] === "/legacy", "navigated: " + JSON.stringify(S.navs));
    nn.tap(nn.byText(root, "report"));
  } },
  { name: "download: the share sheet, no navigation", run: function () {
    nn.check(S.navs.indexOf("/files/report.pdf") < 0, "no navigation: " + JSON.stringify(S.navs));
    var sh = S.shares[0];
    nn.check(sh && /^https?:\/\/[^/]+\/files\/report\.pdf$/.test(sh.file) && sh.name === "report.pdf", "shared the file: " + JSON.stringify(S.shares));
    nn.tap(nn.byText(root, "nodl"));
  } },
  { name: "download={false}: no attribute, a navigation (nda-link-form-details-fix)", run: function () {
    nn.check(S.navs[S.navs.length - 1] === "/nodl" && S.shares.length === 1, "navigated, nothing shared: " + JSON.stringify(S.navs) + " " + JSON.stringify(S.shares));
    nn.tap(nn.byText(root, "leak"));
  } },
  { name: "a file: download shares nothing, as a browser on an https page (antigravity-security H7); document-lite's <a> neither", run: function () {
    var a = __nnDocument.createElement("a");
    a.href = "FILE:///var/mobile/Library/local-storage.json"; a.download = "x"; a.click();
    a.href = "vbscript:x"; a.click();
    nn.check(S.shares.length === 1, "nothing shared: " + JSON.stringify(S.shares));
    a.href = "data:text/csv,a%2Cb"; a.download = "x.csv"; a.click();
    a.href = "/files/r.pdf"; a.click();
    nn.check(S.shares.length === 3 && S.shares[1].file === "data:text/csv,a%2Cb" && S.shares[2].file === "/files/r.pdf", "data: and app paths still download: " + JSON.stringify(S.shares));
  } },
  { name: "ReadonlyURLSearchParams", run: function () {
    var sp = globalThis.__probe.sp;
    nn.check(sp instanceof URLSearchParams, "instanceof URLSearchParams");
    nn.check(sp.has("a", "2") && !sp.has("a", "3") && sp.has("a"), "has(name, value)");
    nn.check(sp.getAll("a").join() === "1,2" && sp.toString() === "a=1&a=2", "values: " + sp.toString());
    var threw = null; try { sp.set("a", "3"); } catch (e) { threw = String(e.message); }
    nn.check(threw && threw.indexOf("ReadonlyURLSearchParams") >= 0, "set throws Next's error: " + threw);
  } },
  { name: "javascript: URLs throw", run: function () {
    var r = globalThis.__probe.router, msgs = [];
    ["javascript:alert(1)", " JaVa\tScRiPt:void(0)"].forEach(function (u) { try { r.push(u); msgs.push("no throw"); } catch (e) { msgs.push(e.message); } });
    try { r.prefetch("javascript:x"); msgs.push("no throw"); } catch (e) { msgs.push(e.message); }
    nn.check(msgs.every(function (m) { return m === "Next.js has blocked a javascript: URL as a security precaution."; }), "blocked: " + JSON.stringify(msgs));
    nn.check(S.navs.every(function (u) { return !/script:/i.test(u); }), "nothing reached native: " + JSON.stringify(S.navs));
  } },
  { name: "useOffline online", run: function () {
    nn.check(text().indexOf("online") >= 0, "online at first: " + text());
    __nnWebEvent("network", JSON.stringify({ online: false }));
  } },
  { name: "the device went offline", run: function () {
    var expected = globalThis.__offlineFlag ? "offline" : "online"; // (the build's experimental.useOffline: flag.js)
    nn.check(text().indexOf(expected) >= 0 && navigator.onLine === false, "with experimental.useOffline " + globalThis.__offlineFlag + ": " + text());
    __nnWebEvent("network", JSON.stringify({ online: true }));
  } },
  { name: "back online", run: function () { nn.check(text().indexOf("online") >= 0 && text().indexOf("offline") < 0, "online again: " + text()); } },
  // next-conformance-9: Next's global handle (app-bootstrap's window.next, app-router-instance's router)
  { name: "window.next.router is the native router", run: function () {
    var n = globalThis.window && globalThis.window.next;
    nn.check(n && n.appDir === true && typeof n.router.refresh === "function" && typeof n.router.push === "function", "window.next: " + JSON.stringify(n && Object.keys(n.router)));
    n.router.push("/from-global");
    nn.check(S.navs[S.navs.length - 1] === "/from-global", "push reached native: " + JSON.stringify(S.navs));
  } },
];
