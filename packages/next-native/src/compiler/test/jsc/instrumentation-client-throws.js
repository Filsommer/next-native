// next-docs-feature-audit: an instrumentation-client that throws while loading is logged; the islands still start.
var K = "[project]/app/page.tsx";
globalThis.__scenario = [
  { name: "mount", run: function () {
    __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {}, segments: [], screen: 1 }), 1);
    __nnMountIsland(-1, K, "default", "{}", 1);
  } },
  { name: "rendered", run: function () { nn.check(nn.text(-1) === 'page sees ["started"]', "page: " + nn.text(-1)); } },
];
