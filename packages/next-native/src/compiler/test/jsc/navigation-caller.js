// nav-transitions fix (skeptic §8.2): next/navigation's calls say which island made them (`island`: its handle, `screen`:
// its screen root), so native tells a page's own call (a guard's effect, a client redirect() while it renders) from
// one of the page below it: the first commits the page, the second supersedes it (NNRouter.navigationFrom,
// NNNavigator.open).
var K = "[project]/app/page.tsx";
var S = { opts: [] };
var navigate = __nn.navigate;
__nn.navigate = function (url, options) { S.opts.push(Object.assign({ url: url }, JSON.parse(options))); return navigate(url, options); };
globalThis.__scenario = [
  { name: "a guard: router.replace from its first effect", run: function () {
    __nnSetRoute(JSON.stringify({ pathname: "/guard", search: "", params: {}, segments: [], screen: 4 }), 4);
    S.guard = __nnMountIsland(-71, K, "default", JSON.stringify({ mode: "guard" }), 4);
  } },
  { name: "(the effect's call)", run: function () {
    var o = S.opts.filter(function (o) { return o.url === "/login"; })[0];
    nn.check(o && o.replace === true && o.island === S.guard && o.screen === 4, "the guard's replace names its island " + S.guard + " and screen 4: " + JSON.stringify(S.opts));
  } },
  { name: "redirect() while rendering", run: function () {
    S.redirect = __nnMountIsland(-72, K, "default", JSON.stringify({ mode: "redirect" }), 4);
  } },
  { name: "(the render's call)", run: function () {
    var o = S.opts.filter(function (o) { return o.url === "/other"; })[0];
    nn.check(o && o.replace === true && o.island === S.redirect && o.screen === 4, "redirect() names its island " + S.redirect + " and screen 4: " + JSON.stringify(S.opts));
  } },
];
