// next-docs-feature-audit: an island calling useReportWebVitals mounts and renders (MAIN: ReferenceError __dirname from
// next/dist/compiled/web-vitals at load, an empty island).
var K = "[project]/app/page.tsx";
globalThis.__scenario = [
  { name: "mount", run: function () {
    __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {}, segments: [], screen: 1 }), 1);
    __nnMountIsland(-1, K, "default", "{}", 1);
  } },
  { name: "rendered, __dirname / __filename as Next's client builds mock them", run: function () {
    nn.check(nn.text(-1) === "vitals string /index.js", "island text: " + JSON.stringify(nn.text(-1)));
    nn.check(globalThis.__metrics === undefined, "no metrics natively: " + JSON.stringify(globalThis.__metrics));
  } },
];
