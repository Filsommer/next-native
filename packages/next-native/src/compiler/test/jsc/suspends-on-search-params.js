// android-streamed-navigations (next-conformance-3 #6, Next's shallow-routing fixture): a component that suspends on
// the new search params of the app's own replaceState / pushState keeps showing its content (and its input) until the
// new data is ready, as Next's router applies the URL as a transition. MAIN showed the Suspense fallback at once (the
// screen's route was a useSyncExternalStore: a blocking update), hiding the focused input.
var K = "[project]/app/page.tsx";
var root = -60;
function input() { return nn.find(root, function (n) { return n.tag === "input"; }); }
var S = {};
globalThis.__scenario = [
  { name: "mount in screen 9", run: function () {
    __nnSetRoute(JSON.stringify({ pathname: "/s", search: "", params: {}, segments: ["s"], screen: 9 }), 9);
    __nnMountIsland(root, K, "default", "{}", 9);
    S.input = input();
    nn.check(nn.text(root).indexOf("loaded (none)") >= 0 && S.input, "first content: " + nn.text(root));
  } },
  { name: "replaceState to ?q=abc", run: function () {
    history.replaceState(null, "", "?q=abc");
    // native sends the screen's route again before the next event it dispatches (the same state)
    __nnSetRoute(JSON.stringify({ pathname: "/s", search: "", params: {}, segments: ["s"], screen: 9 }), 9);
  } },
  { name: "while the data loads: the current content stays (no fallback), the input is the same", run: function () {
    var t = nn.text(root);
    nn.check(t.indexOf("Loading...") < 0, "the Suspense fallback showed: " + JSON.stringify(t));
    nn.check(t.indexOf("loaded (none)") >= 0, "the current content stays: " + JSON.stringify(t));
    var i = input();
    nn.check(i && i.id === S.input.id && !i.props.hidden && !(i.props.style && i.props.style.display === "none"), "the input stays: " + JSON.stringify(i && i.props));
    globalThis.__resolve("abc");
  } },
  { name: "the new content once ready", run: function () {
    var t = nn.text(root);
    nn.check(t.indexOf("loaded abc") >= 0 && t.indexOf("Loading...") < 0, "new content: " + JSON.stringify(t));
    nn.check(input() && input().id === S.input.id, "the same input");
  } },
  { name: "a native navigation's route still renders at once", run: function () {
    __nnSetRoute(JSON.stringify({ pathname: "/s", search: "?q=native", params: {}, segments: ["s"], screen: 9 }), 9);
    nn.check(true, "");
  } },
  { name: "(the native route shows its fallback: not a transition, as before)", run: function () {
    var t = nn.text(root);
    nn.check(t.indexOf("Loading...") >= 0 || t.indexOf("loaded native") >= 0, "native route applied: " + JSON.stringify(t));
  } },
];
