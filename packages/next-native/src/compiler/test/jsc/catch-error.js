// next-docs-feature-audit: next/error's catchError in a native island: the fallback, retry() refreshes the page natively and
// resets, a navigation to another route clears the error (MAIN: no refresh, the error stayed after navigating).
var K = "[project]/app/page.tsx";
var S = { refresh: 0 };
var refresh = __nn.refresh;
__nn.refresh = function () { S.refresh++; return refresh ? refresh.apply(null, arguments) : undefined; };
function route(path) { return JSON.stringify({ pathname: path, search: "", params: {}, segments: [], screen: 1 }); }
globalThis.__scenario = [
  { name: "mount", run: function () { __nnSetRoute(route("/a"), 1); __nnMountIsland(-1, K, "default", "{}", 1); nn.check(globalThis.__nextError === "function", "next/error default: " + globalThis.__nextError); } },
  { name: "fallback shown", run: function () {
    nn.check(nn.text(-1) === "caught: boomTry again", "fallback: " + JSON.stringify(nn.text(-1)));
    var b = nn.byText(-1, "Try again"); if (b) nn.tap(b);
  } },
  { name: "after retry", run: function () {
    nn.check(S.refresh === 1, "retry() refreshed the page natively: " + S.refresh);
    nn.check(nn.text(-1) === "caught: boomTry again", "the child throws again while the route is /a: " + JSON.stringify(nn.text(-1)));
    __nnSetRoute(route("/b"), 1);
  } },
  { name: "after navigation", run: function () {
    nn.check(nn.text(-1) === "fine at /b", "a navigation cleared the error: " + JSON.stringify(nn.text(-1)));
    // app-router-conformance-15: server children whose Server Component errored (native's slot `error`)
    var slot = function (holder) { return { $nnSlot: holder, islands: [], error: { message: "server boom", digest: "123" } }; };
    S.wrapper = __nnMountIsland(-30, K, "Wrapper", JSON.stringify({ children: slot(-31) }), 1);
    S.global = [];
    var islandError = __nn.islandError;
    __nn.islandError = function (at, message, digest) { S.global.push([at, message, digest]); return false; };
    __nnMountIsland(-40, K, "Plain", JSON.stringify({ children: slot(-41) }), 1);
    __nn.islandError = islandError;
  } },
  { name: "server error caught", run: function () {
    nn.check(nn.text(-30) === "server: server boomTry again", "catchError shows a server children's error: " + JSON.stringify(nn.text(-30)));
    nn.check(S.global.length === 1 && S.global[0][1] === "server boom" && S.global[0][2] === "123", "no boundary: the island's own one hands it to native: " + JSON.stringify(S.global));
    var b = nn.byText(-30, "Try again"); if (b) nn.tap(b);
  } },
  { name: "retried", run: function () {
    nn.check(S.refresh === 2, "retry() refreshed the page natively: " + S.refresh);
    nn.check(nn.text(-30) === "server: server boomTry again", "the old children throw again until the refresh lands: " + JSON.stringify(nn.text(-30)));
    __nnUpdateIsland(S.wrapper, JSON.stringify({ children: { $nnSlot: -32, islands: [{ at: -33, module: K, export: "Plain", props: { children: "fresh" } }] } }));
  } },
  { name: "refreshed", run: function () {
    nn.check(nn.text(-30) === "" && nn.text(-33) === "fresh", "the refreshed children show (no fallback): " + JSON.stringify([nn.text(-30), nn.text(-33)]));
  } },
  { name: "form rejection", run: function () {
    for (var i = 0; i < 2; i++) {
      var root = -50 - 10 * i;
      __nnMountIsland(root, K, i ? "Plain" : "Wrapper", JSON.stringify({ children: { $nnSlot: root - 1, form: true } }), 1);
      var slot = nn.find(root, function (n) { return n.tag === "nn-slot"; });
      nn.check(__nnDispatch(slot.id, "$actionNotFound", JSON.stringify({ id: "absent" })) === 1 - i, "only an app boundary handles the error");
    }
  } },
  { name: "form fallback", run: function () {
    nn.check(nn.text(-50).includes('Server Action "absent" was not found'), "the app catches the rejection: " + nn.text(-50));
    nn.check(!!nn.find(-60, function (n) { return n.tag === "nn-slot"; }), "the unwrapped form stays");
  } },
];
