// See client-redirect.test.ts.
var K = "[project]/app/page.tsx", S = { navs: [], remounts: [], asked: [], errors: [], islands: [] };
var had = { navigate: __nn.navigate, islandError: __nn.islandError, between: __nn.boundariesBetween, error: console.error };
__nn.navigate = function (url, options) { S.navs.push([url, JSON.parse(options)]); };
__nn.islandError = function (at, message, digest) { S.asked.push(at + " " + (digest || message)); return false; };
__nn.remountSegment = function (at, root) { S.remounts.push(at + "@" + root); };
console.error = function (m) { S.errors.push(String(m)); };
function mount(at, name, props, screen) { var h = __nnMountIsland(at, K, name, JSON.stringify(props || {}), screen); S.islands.push(h); return h; }
function last() { return S.navs[S.navs.length - 1]; }
globalThis.__scenario = [
  { name: "redirect() in a render: navigates, no error.tsx / global-error.js, the island empty", run: function () {
    S.go = mount(-50, "Go", {}, 7);
    S.count = mount(-51, "Count", {}, 7);
    nn.tap(nn.byText(-51, "n0"));
    nn.check(nn.text(-51) === "n1", "state: " + nn.text(-51));
    nn.tap(nn.byText(-50, "client redirect"));
    nn.check(S.navs.length >= 1 && last()[0] === "/v/a?x=7" && last()[1].replace === true && last()[1].nav > 0, "navigated with an id: " + JSON.stringify(S.navs));
    nn.check(S.asked.length === 0 && S.errors.length === 0, "nothing shows an error: " + JSON.stringify(S.asked.concat(S.errors)));
    nn.check(nn.text(-50) === "" && S.remounts.length === 0, "empty while it navigates: " + JSON.stringify([nn.text(-50), S.remounts]));
    __nnNavigationDone(last()[1].nav);
  } },
  { name: "its navigation ended: it starts over, native is asked for its segment", run: function () {
    nn.check(nn.text(-50) === "client redirect", "starts over: " + JSON.stringify(nn.text(-50)));
    nn.check(S.remounts.join() === "-50@7", "native asked: " + S.remounts.join());
    var mounts = globalThis.__mounts;
    __nnRemount([S.go, S.count], -50);
    nn.check(nn.text(-51) === "n0", "the segment's other island starts over: " + nn.text(-51));
    nn.check(globalThis.__mounts === mounts, "the island that redirected does not start over twice");
    __nnRemount(JSON.stringify([S.go]), 0);
    nn.check(globalThis.__mounts === mounts + 1, "(a server-rendered form's action: every island)");
  } },
  { name: "a page parked for going back starts over when it shows again", run: function () {
    S.remounts.length = 0;
    nn.tap(nn.byText(-50, "client redirect"));
    __nnFreezeRoute([S.go], JSON.stringify({ pathname: "/v/a", search: "", params: {} }));
    __nnNavigationDone(last()[1].nav);
  } },
  { name: "(parked)", run: function () {
    nn.check(nn.text(-50) === "" && S.remounts.length === 0, "nothing while parked: " + JSON.stringify([nn.text(-50), S.remounts]));
    __nnFreezeRoute([S.go], null);
    nn.check(nn.text(-50) === "client redirect", "shown again: " + JSON.stringify(nn.text(-50)));
  } },
  { name: "a Server Action's redirect error: starts over at once, native is asked", run: function () {
    S.remounts.length = 0;
    mount(-52, "Action", {}, 7);
    nn.tap(nn.byText(-52, "action"));
    nn.check(nn.text(-52) === "action" && S.remounts.join() === "-52@7", "starts over: " + JSON.stringify([nn.text(-52), S.remounts]));
    nn.check(S.asked.length === 0 && S.errors.length === 0, "reports nothing: " + JSON.stringify(S.asked.concat(S.errors)));
  } },
  { name: "inside an app's own error boundary: a segment between takes it, else the app's boundary", run: function () {
    [["redirect", false], ["error,redirect", false], ["", true]].forEach(function (c, i) {
      var at = -60 - i * 3;
      __nn.boundariesBetween = function () { return c[0]; };
      S.asked.length = 0;
      mount(at, "Catcher", { children: { $nnSlot: at - 1, islands: [{ at: at - 2, module: K, export: "Always", props: {} }] } }, 7);
      var caught = nn.text(at).indexOf("app caught NEXT_REDIRECT;replace;/login;308;") === 0;
      nn.check(caught === c[1] && S.asked.length === 0, "between " + JSON.stringify(c[0]) + ": " + JSON.stringify([nn.text(at), S.asked]));
    });
    __nn.boundariesBetween = had.between;
  } },
  { name: "one that always redirects stops", run: function () { S.navs.length = 0; mount(-80, "Always", {}, 8); S.n = 0; } },
].concat([1, 2, 3, 4, 5, 6].map(function (i) {
  return { name: "(round " + i + ")", run: function () { if (S.navs.length) { S.n++; var nav = last()[1].nav; S.navs.length = 0; __nnNavigationDone(nav); } } };
}), [
  { name: "(three times over)", run: function () {
    nn.check(S.n === 4, "navigated once and after three restarts: " + S.n);
    S.islands.forEach(__nnUnmountIsland);
    __nn.navigate = had.navigate; __nn.islandError = had.islandError; console.error = had.error; delete __nn.remountSegment;
  } },
]);
