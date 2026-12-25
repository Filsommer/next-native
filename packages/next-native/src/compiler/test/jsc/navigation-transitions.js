// nav-transitions: router.push / replace / back inside the caller's transition keep it pending until native reports
// the destination committed (__nnNavigationDone), in both body forms, as Next's router transition does (MAIN: false at
// once: the shim handed the navigation to native and returned).
var K = "[project]/app/page.tsx";
var root = -70;
var S = { opts: [] };
var navigate = __nn.navigate, back = __nn.back;
__nn.navigate = function (url, options) { S.opts.push(JSON.parse(options)); return navigate(url, options); };
__nn.back = function (nav) { S.opts.push({ back: true, nav: nav }); };
function text() { return nn.text(root); }
function tap(label) { var n = nn.byText(root, label); nn.check(n, "button " + label); return nn.tap(n); }
globalThis.__scenario = [
  { name: "mount", run: function () {
    __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {}, segments: [], screen: 3 }), 3);
    __nnMountIsland(root, K, "default", "{}", 3);
    nn.check(text().indexOf("arrow idle") >= 0 && text().indexOf("block idle") >= 0, "first content: " + text());
  } },
  { name: "startTransition(() => router.push(href))", run: function () { tap("arrow"); } },
  { name: "pending until native reports it committed", run: function () {
    var o = S.opts[S.opts.length - 1];
    nn.check(o && o.nav > 0 && o.replace === false, "the navigation carries its id: " + JSON.stringify(o));
    nn.check(text().indexOf("arrow pending") >= 0, "isPending true while native navigates: " + text());
    S.arrow = o.nav;
    __nnNavigationDone(S.arrow);
  } },
  { name: "committed: not pending", run: function () {
    nn.check(text().indexOf("arrow idle") >= 0, "isPending false once committed: " + text());
  } },
  { name: "startTransition(() => { router.replace(href) }) (a block body)", run: function () { tap("block"); } },
  { name: "the block body waits too", run: function () {
    var o = S.opts[S.opts.length - 1];
    nn.check(o && o.nav > S.arrow && o.replace === true, "replace with its id: " + JSON.stringify(o));
    nn.check(text().indexOf("block pending") >= 0, "isPending true: " + text());
    S.block = o.nav;
  } },
  { name: "a later navigation's end ends the earlier one (superseded)", run: function () { tap("back"); } },
  { name: "back in a transition, then done", run: function () {
    var o = S.opts[S.opts.length - 1];
    nn.check(o && o.back && o.nav > S.block, "back with its id: " + JSON.stringify(o));
    nn.check(text().indexOf("block pending") >= 0 && text().indexOf("back pending") >= 0, "both pending: " + text());
    __nnNavigationDone(o.nav);
  } },
  { name: "both ended", run: function () {
    nn.check(text().indexOf("block idle") >= 0 && text().indexOf("back idle") >= 0, "both idle: " + text());
  } },
  { name: "outside a transition: no id", run: function () { tap("plain"); } },
  { name: "(no id)", run: function () {
    var o = S.opts[S.opts.length - 1];
    nn.check(o && o.nav === undefined, "a plain push has no id: " + JSON.stringify(o));
  } },
];
