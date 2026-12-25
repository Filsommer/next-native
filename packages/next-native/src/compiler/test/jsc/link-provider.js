// nda-link-form-details-fix: a client component around the page (a root layout's <Providers>{children}</Providers>):
// the page's client components are islands nested in its server children ("n<id>"). useLinkStatus under a server
// <Link> there follows the tap (native names the nested islands inside the link), router.bfcacheId is the nested
// island's own, and a fresh push to a page the back/forward cache kept renews its islands' ids (__nnRenewBfcache).
// MAIN 404827920: the status stayed idle (native named top-level islands only), every page read the provider's id.
var K = "[project]/app/page.tsx";
var S = {};
function nested(at, exp, props) { return { at: at, module: K, export: exp, props: props || {} }; }
function bf(root) { return nn.text(nn.find(root, function (n) { return n.tag === "i"; })); }
globalThis.__scenario = [
  { name: "mount: Providers, the page's islands nested in its server children (one more provider inside)", run: function () {
    __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {}, segments: [], screen: 3 }), 3);
    S.p = __nnMountIsland(-20, K, "Providers", JSON.stringify({ children: { $nnSlot: -21, islands: [
      nested(-22, "Status"), nested(-23, "Status"), nested(-24, "Bf"),
      nested(-25, "Providers", { children: { $nnSlot: -26, islands: [nested(-27, "Bf"), nested(-28, "Status")] } })] } }), 3);
    nn.check(nn.text(-22) === "idle" && nn.text(-23) === "idle" && nn.text(-28) === "idle", "idle at first");
    S.ids = [bf(-20), nn.text(-24), bf(-25), nn.text(-27)];
    nn.check(S.ids.every(function (id) { return /^_b_\d+_$/.test(id); }) && new Set(S.ids).size === 4, "one id per mount: " + S.ids.join(" "));
  } },
  { name: "a server <Link> around a nested island: native names it (\"n<id>\")", run: function () {
    S.nav = __nnLinkNavigation(["n-22"]);
    nn.check(S.nav > 0, "a navigation id: " + S.nav);
  } },
  { name: "(that island is pending, the others idle)", run: function () {
    nn.check(nn.text(-22) === "pending" && nn.text(-23) === "idle" && nn.text(-28) === "idle", "pending under the link only: " + [nn.text(-22), nn.text(-23), nn.text(-28)].join(" "));
    __nnNavigationDone(S.nav);
    S.nav2 = __nnLinkNavigation(JSON.stringify(["n-25"])); // (a link around the inner provider: the islands in it)
  } },
  { name: "(the islands inside a named island follow it)", run: function () {
    nn.check(nn.text(-22) === "idle" && nn.text(-28) === "pending", "inner island pending: " + nn.text(-22) + " " + nn.text(-28));
    __nnNavigationDone(S.nav2);
  } },
  { name: "(idle again)", run: function () {
    nn.check(nn.text(-28) === "idle", "idle: " + nn.text(-28));
    __nnRenewBfcache(JSON.stringify(["n-25"])); // a fresh push showed the kept page whose outermost island is n-25 (Android: JSON)
  } },
  { name: "a renewed island and the islands in it get new bfcacheIds, the others keep theirs", run: function () {
    var ids = [bf(-20), nn.text(-24), bf(-25), nn.text(-27)];
    nn.check(ids[0] === S.ids[0] && ids[1] === S.ids[1], "kept: " + ids.slice(0, 2).join(" ") + " was " + S.ids.slice(0, 2).join(" "));
    nn.check(ids[2] !== S.ids[2] && ids[3] !== S.ids[3] && S.ids.indexOf(ids[2]) < 0 && S.ids.indexOf(ids[3]) < 0,
      "new: " + ids.slice(2).join(" ") + " was " + S.ids.slice(2).join(" "));
  } },
];
