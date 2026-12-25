// next-errors-redirects: notFound() / forbidden() / unauthorized() thrown by a client component reach native with Next's
// digest (`NEXT_HTTP_ERROR_FALLBACK;<status>`), which shows the nearest segment's fallback (NNScreenController /
// NNScreen.showClientError). MAIN's shim threw them without a digest: native took them for ordinary errors (error.tsx,
// else nothing), and Next's global-not-found fixture's /call-not-found stayed empty.
var K = "[project]/app/page.tsx";
globalThis.__scenario = [
  { name: "an island's notFound() / forbidden() / unauthorized() go to native with their digest; other errors as before", run: function () {
    var asked = [], error = console.error, had = __nn.islandError;
    console.error = function () {};
    __nn.islandError = function (at, message, digest, root) { asked.push(at + " " + digest); return true; };
    try {
      var islands = [["NotFound", -30], ["Forbidden", -31], ["Unauthorized", -32], ["Plain", -33]].map(function (x) {
        return __nnMountIsland(x[1], K, x[0], "{}");
      });
    } finally { console.error = error; __nn.islandError = had; }
    nn.check(asked.join(",") === "-30 NEXT_HTTP_ERROR_FALLBACK;404,-31 NEXT_HTTP_ERROR_FALLBACK;403,-32 NEXT_HTTP_ERROR_FALLBACK;401,-33 ",
      "native asked with the digest: " + asked.join(","));
    islands.forEach(__nnUnmountIsland);
  } },
];
