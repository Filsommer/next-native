// islands-dev-module-patch: a new client module comes as a patch of the dev entry's `added` module (compiler/
// islands-dev.ts), not a new bundle. hot.js runs it again: the module joins the running registry, the roots a held
// module suspended render again with it, and the islands mounted before keep their state. __patches: written by
// islands-dev-incremental.test.ts ("add c", "edit c", "remove c", "remove r": a module the engine started with).
var held, mounted;
var A = "[project]/app/a.tsx", R = "[project]/app/r.tsx", C = "[project]/app/c.tsx";

function apply(name) {
  var p = __patches[name];
  (0, eval)(p.code);
  return JSON.parse(__nnHotApply(JSON.stringify(p.modules)));
}

globalThis.__scenario = [
  { name: "an island with state; a new module's islands held (one before mounting, one passed as a value)", run: function () {
    __nnMountIsland(-1, A, "default", "{}", 1);
    nn.tap(nn.byText(-1, "")); nn.tap(nn.byText(-1, ""));
    nn.check(nn.text(-1) === "a: 2", "a at 2: " + JSON.stringify(nn.text(-1)));
    __nn.missingModule = function () { return ""; };
    nn.check(__nnHolds(JSON.stringify([C + " [app-client] (ecmascript)"])) === true, "c is held before the patch");
    held = __nnMountIsland(-3, R, "Render", JSON.stringify({ as: { $nnRef: { module: C, export: "default" } } }), 3);
    nn.check(nn.text(-3) === "", "a held $nnRef suspends its screen: " + JSON.stringify(nn.text(-3)));
  } },
  { name: "the patch adding c: ok, added, no reload", run: function () {
    var r = apply("add c");
    nn.check(r.status === "ok" && r.added === true, "added: " + JSON.stringify(r));
  } },
  { name: "c is in the running registry; the suspended screen rendered it; state kept", run: function () {
    nn.check(__nnHolds(JSON.stringify([C + " [app-client] (ecmascript)"])) === false, "c is no longer held (native mounts its screen)");
    mounted = __nnMountIsland(-2, C, "default", "{}", 2);
    nn.check(nn.text(-2) === "c-new", "c mounts: " + JSON.stringify(nn.text(-2)));
    nn.check(nn.text(-3) === "c-new", "the screen c's $nnRef suspended renders it: " + JSON.stringify(nn.text(-3)));
    nn.check(nn.text(-1) === "a: 2", "a keeps its state: " + JSON.stringify(nn.text(-1)));
  } },
  { name: "Fast Refresh of the patched-in module", run: function () {
    var r = apply("edit c");
    nn.check(r.status === "ok" && !r.added, "edit: " + JSON.stringify(r));
    nn.check(nn.text(-2) === "c-edited" && nn.text(-3) === "c-edited", "both show the edit: " + nn.text(-2) + " / " + nn.text(-3));
  } },
  { name: "c deleted: out of the registry, the rest unchanged", run: function () {
    __nnUnmountIsland(mounted); __nnUnmountIsland(held);
    var r = apply("remove c");
    nn.check(r.status === "ok" && !r.added, "remove: " + JSON.stringify(r));
    var asked = [];
    __nn.missingModule = function (key) { asked.push(key); return ""; };
    nn.check(__nnHolds(JSON.stringify([C])) === true && asked[0] === C, "c is missing again: " + asked.join(" | "));
    nn.check(nn.text(-1) === "a: 2", "a keeps its state: " + JSON.stringify(nn.text(-1)));
    delete __nn.missingModule;
  } },
  { name: "r deleted (in the bundle the shells started with): out of the registry as a patch, a's state kept", run: function () {
    var r = apply("remove r");
    nn.check(r.status === "ok" && !r.added, "remove r: " + JSON.stringify(r));
    var asked = [];
    __nn.missingModule = function (key) { asked.push(key); return ""; };
    nn.check(__nnHolds(JSON.stringify([R])) === true && asked[0] === R, "r is missing: " + asked.join(" | "));
    nn.check(nn.text(-1) === "a: 2", "a keeps its state: " + JSON.stringify(nn.text(-1)));
    delete __nn.missingModule;
  } },
];
