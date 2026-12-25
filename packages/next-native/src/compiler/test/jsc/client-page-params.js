// next-conformance: a "use client" page.tsx / layout.tsx gets `params` / `searchParams` as promises (Next's
// ClientPageRoot / ClientSegmentRoot, which native unwraps to the page's own module with the server's
// `serverProvidedParams`). MAIN passed serverProvidedParams as a prop: use(params) threw (React #438), a blank page.
var K = "[project]/app/page.tsx";
globalThis.__scenario = [
  { name: "mount a client page with the server's params and searchParams", run: function () {
    __nnMountIsland(-10, K, "default", JSON.stringify({ serverProvidedParams: { params: { id: "a" }, searchParams: { q: "1", status: "2" } } }));
  } },
  { name: "it read them with use()", run: function () {
    nn.check(nn.text(-10) === "id=a q=1 status=2", "page: " + JSON.stringify(nn.text(-10)));
  } },
  { name: "mount a client layout (params only)", run: function () {
    __nnMountIsland(-20, K, "Layout", JSON.stringify({ serverProvidedParams: { params: { id: "b" } } }));
  } },
  { name: "it read params, and has no searchParams", run: function () {
    nn.check(nn.text(-20) === "layout id=b searchParams=undefined", "layout: " + JSON.stringify(nn.text(-20)));
  } },
];
