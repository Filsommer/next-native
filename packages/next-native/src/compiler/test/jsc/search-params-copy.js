// next-docs-feature-audit fix: new URLSearchParams(useSearchParams()) copies Next's read-only params (next-learn's
// search.tsx / pagination.tsx, the playground's search-params pattern). The stand-in chains to URLSearchParams.prototype,
// so the constructor's URLSearchParams branch read a list the stand-in lacks (TypeError, the island rendered nothing).
var K = "[project]/app/page.tsx";
var root = -96;
globalThis.__scenario = [
  { name: "mount on /?query=shoes&page=2", run: function () {
    __nnSetRoute(JSON.stringify({ pathname: "/", search: "?query=shoes&page=2", params: {}, segments: [], screen: 4 }), 4);
    __nnMountIsland(root, K, "default", "{}", 4);
  } },
  { name: "the copy is mutable and keeps the read-only one's entries", run: function () {
    nn.check(nn.text(root) === "query=shoes&page=1", "text: " + JSON.stringify(nn.text(root)));
  } },
];
