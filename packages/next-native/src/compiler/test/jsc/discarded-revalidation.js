// next-conformance-10: Next's action queue refreshes after an action a navigation discarded revalidated, once the queue
// is idle (app-router-instance.js `needsRefresh`); native tells with `discardedRevalidation` (next-conformance-10.test.ts).
var IDS = { a: "40" + "a".repeat(40), b: "40" + "b".repeat(40) };
var held = [];
function respond(result, extra) {
  var body = '0:{"a":"$@1","q":"","i":false}\n1:' + JSON.stringify(result) + "\n";
  return { ok: true, result: JSON.stringify(Object.assign({ status: 200, rsc: true, body: body }, extra || {})) };
}
globalThis.__fakeServer = function (requestJSON) {
  var r = JSON.parse(requestJSON);
  held.push(r.id);
  if (r.id === IDS.a) return respond("a-result", Object.assign({ discardedRevalidation: true }, S.redirects ? { redirect: "/t", redirectType: "push" } : {}));
  return respond("b-result");
};
var refreshes = function () { return __test.navigations().filter(function (n) { return n === "refresh"; }).length; };
var S = {};
globalThis.__scenario = [
  { name: "mount; A (discarded, revalidated) and B queued behind it", run: function () {
    __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {}, segments: [], screen: 4 }), 4);
    __nnMountIsland(-97, "[project]/app/page.tsx", "default", "{}", 4);
  } },
  { name: "start both", run: function () {
    var x = globalThis.__actions;
    x.a().then(function (v) { S.a = v; S.refreshesAtA = refreshes(); });
    x.b().then(function (v) { S.b = v; S.refreshesAtB = refreshes(); });
  } },
  { name: "(settled)", run: function () {} },
  { name: "(settled)", run: function () {} },
  { name: "one refresh, after B: the queue was idle only then", run: function () {
    nn.check(S.a === "a-result" && S.b === "b-result", "both resolved: " + JSON.stringify(S));
    nn.check(held.join() === [IDS.a, IDS.b].join(), "one at a time, A first: " + held.join());
    nn.check(S.refreshesAtA === 0, "no refresh while B waits: " + S.refreshesAtA);
    nn.check(refreshes() === 1, "one refresh once idle: " + JSON.stringify(__test.navigations()));
    globalThis.__actions.b();
  } },
  { name: "(settled)", run: function () {} },
  { name: "a later action that was not discarded refreshes nothing", run: function () {
    nn.check(refreshes() === 1, "still one refresh: " + JSON.stringify(__test.navigations()));
    S.redirects = true; // the user left before its redirect came: native did not follow it
    globalThis.__actions.a().catch(function (e) { S.digest = e.digest; });
  } },
  { name: "(settled)", run: function () {} },
  { name: "a discarded redirect that revalidated refreshes too, and rejects as Next's", run: function () {
    nn.check(S.digest === "NEXT_REDIRECT;push;/t;303;", "digest: " + S.digest);
    nn.check(refreshes() === 2, "a second refresh: " + JSON.stringify(__test.navigations()));
  } },
];
