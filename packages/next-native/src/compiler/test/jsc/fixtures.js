// Runtime features the demo does not exercise, on src/compiler/test-fixtures/app/*.tsx.
var K = function (name) { return "[project]/app/" + name + ".tsx"; };
var state = {};

globalThis.__scenario = [
  {
    name: "registry",
    run: function () {
      var modules = JSON.parse(__nnRuntimeInfo()).modules;
      nn.check(modules.join() === [K("counter"), K("nav"), K("orientation"), K("revisit"), K("segments"), K("theme"), K("ticker"), K("transitions")].join(), "only 'use client' modules are registered: " + modules.join());
    },
  },
  {
    name: "counter: state, conditional child, named id",
    run: function () {
      state.counter = __nnMountIsland(-1, K("counter") + " [app-client] (ecmascript)", "default", JSON.stringify({ label: "Taps" }));
      var button = nn.byText(-1, "Taps");
      nn.check(nn.text(-1) === "Taps: 0", "dev named id resolves; initial text");
      __test.mutations();
      nn.tap(button);
      var muts = __test.mutations();
      nn.check(muts.some(function (m) { return /^props #\d+ \{"className":"bg-zinc-200 text-black"\}$/.test(m); }), "className change is one props op");
      nn.check(!muts.some(function (m) { return m.indexOf("$events") >= 0; }), "a new inline handler identity does not resend $events");
      nn.tap(button); nn.tap(button);
      nn.check(nn.text(-1) === "Taps: 3that is a lot of taps", "conditional child appended");
      __nnUpdateIsland(state.counter, JSON.stringify({ label: "Clicks" }));
      nn.check(nn.text(-1).indexOf("Clicks: 3") === 0, "__nnUpdateIsland re-renders with new props, state kept");
    },
  },
  {
    name: "events: one target and one defaultPrevented for the whole bubbling",
    run: function () {
      var handle = __nnMountIsland(-5, K("counter"), "Backdrop", "{}");
      var panel = nn.find(-5, function (n) { return n.tag === "p"; });
      var backdrop = nn.find(-5, function (n) { return n.tag === "div"; });
      // what NNDocument.click sends for a tap on the panel: the panel, then (bubbling) the backdrop
      nn.check(__nnDispatch(panel.id, "onClick", JSON.stringify({ $nnTarget: panel.id })) === (1 | 4), "the panel prevents the default");
      __nnDispatch(backdrop.id, "onClick", JSON.stringify({ $nnTarget: panel.id, $nnPrevented: true }));
      __nnDispatch(backdrop.id, "onClick", JSON.stringify({ $nnTarget: backdrop.id }));
      nn.check(nn.text(-5) === "panelinside prevented;backdrop;", "target, currentTarget, defaultPrevented: " + nn.text(-5));
      __nnUnmountIsland(handle);
    },
  },
  {
    name: "prop markers: $nnDate, $undefined, $nnEl",
    run: function () {
      __nnMountIsland(-3, K("counter"), "Stamp", JSON.stringify({ at: { $nnDate: "2026-10-06T12:00:00.000Z" }, missing: "$undefined" }));
      nn.check(nn.text(-3) === "2026-10-06T12:00:00.000Z undefined", "Date and undefined revived: " + nn.text(-3));
      var props = { children: { $nnEl: { module: K("theme"), export: "ThemedLabel", props: { text: "direct" } } } };
      __nnMountIsland(-4, K("theme"), "ThemeProvider", JSON.stringify(props));
      nn.check(nn.text(-4).indexOf("direct [light]") >= 0, "client element passed as a prop renders inside the provider");
      __nnMountIsland(-6, K("theme"), "Relabel", JSON.stringify({ render: { $nnEl: { module: K("theme"), export: "ThemedLabel", props: { text: "original" } } } }));
      nn.check(nn.text(-6) === "relabeled [light]", "a client element passed as a prop can be cloned with more props: " + nn.text(-6));
    },
  },
  {
    name: "screen root: context flows provider -> server slot -> nested island",
    run: function () {
      var props = { children: { $nnSlot: -11, islands: [{ at: -12, module: K("theme"), export: "ThemedLabel", props: { text: "label" } }] } };
      __nnMountIsland(-10, K("theme"), "ThemeProvider", JSON.stringify(props), -1000);
      nn.check(nn.find(-10, function (n) { return n.tag === "nn-slot" && n.props.slot === -11; }), "server children become <nn-slot slot=-11>");
      nn.check(nn.text(-12) === "label [light]", "nested island rendered into its own placeholder");
      nn.tap(nn.byText(-10, "toggle theme"));
      nn.check(nn.text(-12) === "label [dark]", "context crossed the server gap");
      __test.mutations();
      state.second = __nnMountIsland(-13, K("counter"), "default", "{}", -1000);
      nn.check(!__test.mutations().some(function (m) { return /^remove|nn-slot/.test(m); }), "adding an island to the screen does not re-create the first");
    },
  },
  {
    name: "next/link, next/image, next/navigation",
    run: function () {
      __nnSetRoute(JSON.stringify({ pathname: "/start", search: "?tab=2", params: {} }));
      __nnMountIsland(-20, K("nav"), "default", "{}");
      nn.check(nn.text(-20).indexOf("at /start tab=2") >= 0, "usePathname/useSearchParams read the native route");
      var img = nn.find(-20, function (n) { return n.tag === "img"; });
      // Next's getImageProps: an SVG is unoptimized (no srcSet), `priority` is not lazy, the width attribute kept
      nn.check(img && img.props.src === "/next.svg" && !img.props.srcSet && img.props.loading === undefined && img.props.width === 100,
        "next/image -> <img src=/next.svg width=100> as Next's getImageProps writes it");
      nn.check(nn.find(-20, function (n) { return n.tag === "a" && n.props.href === "/docs?q=native"; }), "UrlObject href formatted");
      nn.tap(nn.byText(-20, "About"));
      nn.tap(nn.byText(-20, "External"));
      nn.tap(nn.byText(-20, "push"));
      nn.check(__test.navigations().join() === "/about,open https://nextjs.org,/pushed", "navigations: " + __test.navigations().join());
      __nnSetRoute(JSON.stringify({ pathname: "/about", search: "", params: {} }));
    },
  },
  {
    // the re-render is a microtask: JSC drains it before the native __nnSetRoute call returns
    name: "after __nnSetRoute",
    run: function () {
      nn.check(nn.text(-20).indexOf("at /about tab=About") >= 0, "route change re-renders subscribers");
      __nnSetRoute(JSON.stringify({ pathname: "/odd", search: "?tab=50%&x=%E0%A4%A", params: {} }));
    },
  },
  {
    name: "useSearchParams with malformed percent-encoding",
    run: function () { nn.check(nn.text(-20).indexOf("at /odd tab=50%") >= 0, "a stray % is kept, as URLSearchParams does: " + nn.text(-20)); },
  },
  {
    name: "per-screen routes, segment depth, error.tsx props",
    run: function () {
      __nnSetRoute(JSON.stringify({ pathname: "/docs/a/b", search: "", params: { path: ["a", "b"] }, segments: ["docs", "a/b"] }), -2000);
      __nnMountIsland(-50, K("segments"), "default", JSON.stringify({ $nnDepth: 1 }), -2000);
      nn.check(nn.text(-50).indexOf('/docs/a/b {"path":["a","b"]} a/b ["a/b"]') === 0, "hooks below the docs layout (depth 1): " + nn.text(-50));
      __nnSetRoute(JSON.stringify({ pathname: "/blog/x", search: "", params: { slug: "x" }, segments: ["blog", "x"] }), -3000);
      __nnMountIsland(-51, K("segments"), "default", JSON.stringify({ $nnDepth: 0 }), -3000);
      nn.check(nn.text(-51).indexOf('/blog/x {"slug":"x"} blog ["blog","x"]') === 0, "root layout (depth 0) of another screen: " + nn.text(-51));
      nn.check(nn.text(-50).indexOf("/docs/a/b") === 0, "the screen below keeps its route");
      var props = { error: { $nnError: { message: "boom", digest: "42" } }, retry: { $nnCall: "refresh" }, $nnDepth: 2 };
      __nnMountIsland(-52, K("segments"), "ErrorView", JSON.stringify(props), -2000);
      nn.check(nn.text(-52).indexOf("Error boom 42") === 0, "error revived as an Error with its digest: " + nn.text(-52));
      nn.tap(nn.byText(-52, "retry"));
      nn.tap(nn.byText(-50, "replace"));
      nn.check(__test.navigations().slice(-2).join() === "refresh,replace /replaced", "retry() refreshes, router.replace replaces: " + __test.navigations().join());
      // antigravity-security M15: only native's own markers become functions ($nnCall refresh / reset), and an own
      // "__proto__" key of the props' JSON stays an own property, as React's Flight client keeps it (MAIN: a function
      // calling __nn.openURL(), and the object's prototype)
      __nnMountIsland(-53, K("segments"), "PropsProbe", '{"retry":{"$nnCall":"openURL"},"p":{"__proto__":{"polluted":1}},"$nnDepth":2}', -2000);
      nn.check(nn.text(-53).indexOf("object undefined true") === 0, "revive: no $nnCall but refresh / reset, an own __proto__: " + nn.text(-53));
      __nnUnmountScreen(-2000);
      __nnUnmountScreen(-3000);
    },
  },
  {
    name: "useSelectedLayoutSegment(s) of a parallel slot (native slotSegments, asked once per route state)",
    run: function () {
      __test.formOps();
      __nnSetRoute(JSON.stringify({ pathname: "/photos/3", search: "", params: { id: "3" }, segments: [], screen: -7000 }), -7000);
      __nnMountIsland(-70, K("segments"), "SlotSegments", JSON.stringify({ slot: "modal", $nnDepth: 0 }), -7000);
      __nnMountIsland(-71, K("segments"), "SlotSegments", JSON.stringify({ slot: "auth", $nnDepth: 0 }), -7000);
      __nnMountIsland(-72, K("segments"), "SlotSegments", JSON.stringify({ slot: "team", $nnDepth: 1 }), -7000);
      __nnMountIsland(-73, K("segments"), "default", JSON.stringify({ $nnDepth: 0 }), -7000);
      nn.check(nn.text(-70).indexOf('3 ["(__SLOT__)","(.)photos","3"]') === 0, "a modal route's slot: its last segment: " + nn.text(-70));
      nn.check(nn.text(-71).indexOf('null ["__DEFAULT__"]') === 0, "the slot's default: null, as Next: " + nn.text(-71));
      nn.check(nn.text(-72).indexOf("null []") === 0, "no such slot: " + nn.text(-72));
      nn.check(nn.text(-73).indexOf("/photos/3 ") === 0 && nn.text(-73).indexOf(' null []') > 0, "children under the modal: the route state's (the page under): " + nn.text(-73));
      var asked = __test.formOps().filter(function (o) { return o.indexOf("slotSegments") === 0; });
      nn.check(asked.join() === "slotSegments #-7000,slotSegments #-7000,slotSegments #-7000", "one native call per slot, by the island's screen: " + asked.join());
      __nnUnmountScreen(-7000);
    },
  },
  {
    name: "useSelectedLayoutSegment(s)() of an island in a parallel slot's subtree: the slot's chain ($nnInSlot)",
    run: function () {
      // a modal over a deep page: the page under's segments are not the modal page's (Chrome: null [])
      __nnSetRoute(JSON.stringify({ pathname: "/photos/3", search: "", params: { id: "3" }, segments: ["dash", "deep", "a", "b", "c"], screen: -7100 }), -7100);
      __nnMountIsland(-74, K("segments"), "default", JSON.stringify({ $nnDepth: 4, $nnInSlot: ["modal", 1] }), -7100);
      nn.check(nn.text(-74).indexOf("/photos/3 ") === 0 && nn.text(-74).indexOf(" null []") > 0, "the modal's page (depth 4 in @modal): " + nn.text(-74));
      // the slot's own layout (its boundary's segment, depth 1): the slot's chain below it
      __nnMountIsland(-75, K("segments"), "default", JSON.stringify({ $nnDepth: 1, $nnInSlot: ["modal", 1] }), -7100);
      nn.check(nn.text(-75).indexOf(' (.)photos ["(.)photos","3"]') > 0, "the slot's layout: " + nn.text(-75));
      // outside the slot: the route state's, as before
      __nnMountIsland(-76, K("segments"), "default", JSON.stringify({ $nnDepth: 3 }), -7100);
      nn.check(nn.text(-76).indexOf(' b ["b","c"]') > 0, "the page under's chain: " + nn.text(-76));
      __nnUnmountScreen(-7100);
    },
  },
  {
    name: "parked pages keep their route (__nnFreezeRoute), top-level and nested in server children",
    run: function () {
      __nnSetRoute(JSON.stringify({ pathname: "/a", search: "", params: {}, segments: [] }), -5000);
      var top = __nnMountIsland(-60, K("segments"), "default", JSON.stringify({ $nnDepth: 1 }), -5000);
      var props = { children: { $nnSlot: -62, islands: [{ at: -63, module: K("segments"), export: "default", props: { $nnDepth: 1 } }] } };
      __nnMountIsland(-61, K("theme"), "ThemeProvider", JSON.stringify(props), -5000);
      var counter = __nnMountIsland(-64, K("counter"), "default", "{}", -5000);
      nn.tap(nn.byText(-64, "Count: 0"));
      nn.check(nn.text(-64).indexOf("Count: 1") === 0, "counter tapped: " + nn.text(-64));
      __test.mutations();
      var route = JSON.stringify({ pathname: "/a", search: "", params: {}, segments: [] });
      __nnFreezeRoute([top, "n-63", counter], route);
      nn.check(nn.text(-64).indexOf("Count: 1") === 0, "freezing keeps the island's state: " + nn.text(-64));
      nn.check(__test.mutations().length === 0, "freezing on the route the islands see changes nothing: " + __test.mutations().join());
      __nnSetRoute(JSON.stringify({ pathname: "/b", search: "", params: {}, segments: [] }), -5000);
      nn.check(nn.text(-60).indexOf("/a ") === 0, "a frozen top-level island keeps its route: " + nn.text(-60));
      nn.check(nn.text(-63).indexOf("/a ") === 0, "a frozen nested island keeps its route: " + nn.text(-63));
      nn.check(nn.text(-64).indexOf("Count: 1") === 0, "a frozen island keeps its state across route changes: " + nn.text(-64));
      __nnFreezeRoute(JSON.stringify([top, "n-63", counter]), null); // (Android passes the keys as JSON)
      nn.check(nn.text(-64).indexOf("Count: 1") === 0, "unfreezing keeps the state: " + nn.text(-64));
      nn.check(nn.text(-60).indexOf("/b ") === 0, "unfrozen, it follows the screen's route: " + nn.text(-60));
      nn.check(nn.text(-63).indexOf("/b ") === 0, "unfrozen nested island follows too: " + nn.text(-63));
      __nnUnmountScreen(-5000);
    },
  },
  {
    name: "a page the user left: its effects clean up, and run again with its state kept when it is shown again (Next's hidden <Activity>; Chrome 158's log)",
    run: function () {
      var R = K("revisit");
      var log = function () { var l = globalThis.__fx.join(", "); globalThis.__fx.length = 0; return l; };
      var route = function (p) { return JSON.stringify({ pathname: p, search: "", params: {}, segments: [] }); };
      // dev: StrictMode runs a shown page's effects twice too (Chrome under next dev alike)
      var shown = function (on, off) { return globalThis.__nnStrictDev ? on + ", " + off + ", " + on : on; };
      globalThis.__fx = globalThis.__fx || [];
      __nnSetRoute(route("/"), -7200);
      var home = __nnMountIsland(-80, R, "default", JSON.stringify({ $nnDepth: 1, name: "home", children: { $nnSlot: -82, islands: [{ at: -83, module: R, export: "default", props: { $nnDepth: 1, name: "in" } }] } }), -7200);
      var layout = __nnMountIsland(-81, R, "default", JSON.stringify({ $nnDepth: 0, name: "layout" }), -7200);
      var first = log();
      nn.check(first.indexOf("in L+, home L+, in E+0, home E+0") === 0, "mounted: " + first);
      nn.tap(nn.byText(-80, "add"));
      nn.tap(nn.byText(-80, "tab")); // the app's own hidden <Activity>
      var inner = nn.find(-80, function (n) { return n.tag === "i"; });
      __test.mutations();
      // a push from / to /a: native parks the page it takes out, then mounts the next one's islands
      __nnFreezeRoute([home], route("/"));
      nn.check(log() === "", "the route freezes first (it may still show: a push waiting for its answer)");
      __nnParkIslands([home]);
      nn.check(log() === "home L-, in L-, home E-, in E-", "left: every effect cleaned up, nested islands' too, the layout's not");
      nn.check(__test.mutations().length === 0, "its views are not touched (they slide out)");
      nn.check(nn.text(-80).indexOf("home 1") === 0, "its content stays");
      // back: shown again
      __nnSetRoute(route("/"), -7200);
      __nnFreezeRoute([home], null);
      nn.check(log() === shown("in L+, home L+, in E+0, home E+1", "home L-, in L-, home E-, in E-"), "shown again: the effects run again, refs attached, state kept");
      var m = __test.mutations();
      nn.check(m.filter(function (x) { return x.indexOf("hidden") === 0; }).length === 0, "no view shown or hidden: " + m.join());
      nn.tap(nn.byText(-80, "tab"));
      nn.check(__test.mutations().indexOf("hidden #" + inner.id + " 0") >= 0, "the app's own <Activity> still shows its content");
      // an update while parked is rendered, no effect runs
      __nnParkIslands(JSON.stringify([home])); // (Android passes the keys as JSON)
      log();
      __nnUpdateIsland(home, JSON.stringify({ $nnDepth: 1, name: "home2" }));
      nn.check(log() === "", "re-rendered while parked: no effect");
      __nnFreezeRoute(JSON.stringify([home]), null);
      var back = log();
      nn.check(back.indexOf("home2 L+") >= 0 && back.indexOf("home2 E+1") > 0, "the parked render shows with the page: " + back);
      // a back swipe: nothing changes until it ends; a cancelled one runs nothing
      __nnHoldRoute(true);
      __nnParkIslands([home]);
      __nnFreezeRoute([home], null);
      nn.check(log() === "", "held by the swipe");
      __nnHoldRoute(false);
      nn.check(log() === "", "cancelled: no effect ran");
      __nnHoldRoute(true);
      __nnParkIslands([home]);
      nn.check(log() === "", "held by the swipe");
      __nnHoldRoute(false);
      nn.check(log() === "home2 L-, home2 E-", "the swipe ended in a back");
      __nnFreezeRoute([home], null);
      log();
      // a screen covered by another (Android's full pages): the segments the two do not share
      __nnParkScreen(-7200, 1);
      nn.check(log() === "home2 L-, home2 E-", "covered: the page's islands, not the shared layout's");
      __nnParkScreen(-7200, null);
      nn.check(log() === shown("home2 L+, home2 E+1", "home2 L-, home2 E-"), "uncovered");
      __nnParkScreen(-7200, 1);
      log();
      var late = __nnMountIsland(-84, R, "default", JSON.stringify({ $nnDepth: 2, name: "late" }), -7200);
      nn.check(log().indexOf("late E") < 0, "an island that arrives while covered runs no effect");
      __nnUnmountScreen(-7200);
      nn.check(log().indexOf("home2") < 0, "unmounted while covered: no cleanup twice");
    },
  },
  {
    name: "a frozen page's portals: into its own elements they stay shown (recharts 3's layers, seen while the page slides out), into another island's they hide, also when that island's page leaves later",
    run: function () {
      var R = K("revisit");
      var route = function (p) { return JSON.stringify({ pathname: p, search: "", params: {}, segments: [] }); };
      var shownOf = function (rootId, tag) { return nn.find(rootId, function (n) { return n.tag === tag; }); };
      __nnSetRoute(route("/"), -7400);
      var layout = __nnMountIsland(-96, R, "Slot", "{}", -7400);
      var page = __nnMountIsland(-95, R, "Layers", JSON.stringify({ $nnDepth: 1 }), -7400);
      var own = shownOf(-95, "text"), other = shownOf(-96, "b");
      nn.check(own && other && !own.hidden && !other.hidden, "both portals render: " + nn.text(-95) + " / " + nn.text(-96));
      // a push or a back swipe: native freezes the page it takes out (its views slide out), then parks it
      __nnFreezeRoute([page], route("/"));
      nn.check(!shownOf(-95, "text").hidden, "frozen: the portal into its own svg stays shown");
      nn.check(shownOf(-96, "b").hidden, "frozen: the portal into the layout's slot (which stays) hides");
      __nnParkIslands([page]);
      nn.check(!shownOf(-95, "text").hidden, "parked: still shown (its views leave with the page)");
      __nnFreezeRoute([layout], route("/"));
      nn.check(shownOf(-96, "b").hidden, "the layout's page leaves later: the slot's portal stays hidden (not seen there since its page left)");
      __nnFreezeRoute([layout], null);
      nn.check(shownOf(-96, "b").hidden, "the layout shown again: still hidden");
      __nnFreezeRoute([page], null);
      nn.check(!shownOf(-95, "text").hidden && !shownOf(-96, "b").hidden, "the page shown again: both shown");
      __nnUnmountScreen(-7400);
    },
  },
  {
    name: "a tab made before its first visit (Android NNNavigator.prepareTab): renders on its own route, no effect runs, and nothing else hears of the route",
    run: function () {
      var R = K("revisit"), a = state.ahead = {};
      globalThis.__fx = globalThis.__fx || [];
      globalThis.__fx.length = 0;
      var route = function (p, id) { return JSON.stringify({ pathname: p, search: "", params: {}, segments: [], screen: id }); };
      __nnSetRoute(route("/", -7300), -7300);
      a.where = location.pathname;
      __nnParkScreen(-7301, 0);
      __nnSetRoute(route("/ahead", -7301), -7301, false, true);
      nn.check(location.pathname === a.where, "location stays the shown page's: " + location.pathname);
      __test.mutations();
      a.handle = __nnMountIsland(-90, R, "default", JSON.stringify({ $nnDepth: 1, name: "ahead" }), -7301);
    },
  },
  {
    name: "a tab made ahead: shown",
    run: function () {
      var a = state.ahead;
      var m = __test.mutations();
      nn.check(nn.text(-90) === "ahead 0addtabinner" && m.some(function (x) { return /^append #-90 <- /.test(x); }), "its views are made: " + nn.text(-90));
      nn.check(m.filter(function (x) { return x.indexOf("hidden") === 0; }).length === 0, "none is hidden: they are laid out ahead: " + m.join());
      nn.check(globalThis.__fx.length === 0, "no effect ran: " + globalThis.__fx.join());
      __nnSetRoute(JSON.stringify({ pathname: "/ahead", search: "", params: {}, segments: [], screen: -7301 }), -7301);
      __nnParkScreen(-7301, null);
      nn.check(globalThis.__fx.join().indexOf("ahead L+,ahead E+0") === 0, "its effects run on the visit: " + globalThis.__fx.join());
      nn.check(__test.mutations().every(function (x) { return x.indexOf("updateText") === 0; }), "and its views stay");
      nn.check(location.pathname === "/ahead", "its visit: " + location.pathname);
      __nnUnmountIsland(a.handle);
    },
  },
  {
    // the native tree is compared: what React believes it committed (textContent) looked right while a stray view showed
    name: "a page left while a transition of it is pending (a Link's navigation, the app's own), after an update removed elements: its views stay the ones of a page never parked",
    run: function () {
      var R = K("revisit"), p = state.pending = { twins: [] };
      var navigate = __nn.navigate;
      globalThis.__later = new Promise(function (resolve) { p.resolve = resolve; });
      p.navs = [];
      __nn.navigate = function (href, json) { p.navs.push(JSON.parse(json).nav); return navigate.apply(this, arguments); };
      p.restore = function () { __nn.navigate = navigate; };
      p.tree = function (root) {
        var plain = function (n) { return n.tag === "#text" ? n.text : [n.tag, (n.children || []).map(plain)]; };
        return JSON.stringify(plain(nn.tree(root)));
      };
      p.same = function (what) {
        p.twins.forEach(function (t) { nn.check(p.tree(t.left) === p.tree(t.kept), what + ", " + t.tap + ": " + nn.text(t.left) + " | " + nn.text(t.kept)); });
      };
      p.tap = function (label) { p.twins.forEach(function (t) { nn.tap(nn.byText(t.left, label)); nn.tap(nn.byText(t.kept, label)); }); };
      ["card", "later"].forEach(function (tap, i) {
        var t = { tap: tap, left: -8500 - i * 10, kept: -8501 - i * 10 };
        [t.left, t.kept].forEach(function (root) { __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {}, screen: root - 100 }), root - 100); });
        t.handle = __nnMountIsland(t.left, R, "Inbox", "{}", t.left - 100);
        __nnMountIsland(t.kept, R, "Inbox", "{}", t.kept - 100);
        p.twins.push(t);
      });
    },
  },
  {
    name: "pending: the update commits, the transition suspends",
    run: function () { state.pending.twins.forEach(function (t) { nn.tap(nn.byText(t.left, t.tap)); nn.tap(nn.byText(t.kept, t.tap)); }); },
  },
  {
    name: "pending: the page leaves, the navigation commits",
    run: function () {
      var p = state.pending;
      nn.check(p.navs.length === 2, "the two Links navigate");
      p.same("before");
      p.twins.forEach(function (t) {
        __nnFreezeRoute([t.handle], JSON.stringify({ pathname: "/", search: "", params: {} }));
        __nnParkIslands([t.handle]);
      });
      p.navs.forEach(function (nav) { __nnNavigationDone(nav); });
    },
  },
  {
    name: "pending: shown again",
    run: function () {
      var p = state.pending;
      p.twins.forEach(function (t) { __nnFreezeRoute([t.handle], null); });
      p.same("shown again");
      p.tap("inc");
      p.same("an update");
      nn.check(nn.text(-8500).indexOf("Inboxclicks 1row 0 n 1row 1 n 1") === 0, "no stray view: " + nn.text(-8500));
      p.resolve("done");
    },
  },
  {
    name: "pending: the app's own transition ends",
    run: function () {
      var p = state.pending;
      p.same("ended");
      p.tap("inc");
      p.same("a later update");
      nn.check(/done$/.test(nn.text(-8510)), "its content shows: " + nn.text(-8510));
      p.twins.forEach(function (t) { __nnUnmountScreen(t.left - 100); __nnUnmountScreen(t.kept - 100); });
      p.restore();
    },
  },
  { name: "ticker: useEffect + timers (drained by the run loop)", run: function () { __nnMountIsland(-30, K("ticker"), "default", "{}"); } },
  {
    name: "React 19.3: <ViewTransition>, <Fragment ref>, <Activity>",
    run: function () {
      state.transitions = __nnMountIsland(-40, K("transitions"), "default", "{}");
      nn.check(nn.text(-40) === "toggleopendetailsfragment ref", "mounted, fragment ref attached: " + nn.text(-40));
      __test.mutations();
      nn.tap(nn.byText(-40, "toggle")); // a transition: committed later by the scheduler, through startViewTransition
    },
  },
  {
    name: "after the view transition",
    run: function () {
      var details = nn.find(-40, function (n) { return n.tag === "span" && nn.text(n) === "details"; });
      nn.check(nn.text(-40).indexOf("toggleclosed") === 0, "transition committed: " + nn.text(-40));
      nn.check(__test.mutations().indexOf("hidden #" + details.id + " 1") >= 0, "hidden <Activity> hides its host instance");
    },
  },
  {
    name: "caught errors: the app's own boundary logs [caught <Boundary>], the island's own [island <module>] (dev shells: banner vs Next's overlay)",
    run: function () {
      var lines = [], error = console.error;
      console.error = function (a) { lines.push(String(a)); };
      try {
        var caught = __nnMountIsland(-70, K("counter"), "Caught", "{}");
        nn.tap(nn.byText(-70, "Throw"));
        nn.check(nn.text(-70) === "recovered", "the app's boundary shows its fallback: " + nn.text(-70));
        var bomb = __nnMountIsland(-71, K("counter"), "Bomb", "{}");
      } finally { console.error = error; }
      nn.check(lines.length === 2, "two console errors: " + lines.join(" | "));
      nn.check(/^\[caught [\w$]+\]$/ /* a minified name may hold $ */.test(lines[0]), "the app's boundary: [caught <Boundary>], not [island ?]: " + lines[0]);
      nn.check(lines[1] === "[island " + K("counter") + "]", "the island's own boundary: [island <module>]: " + lines[1]);
      __nnUnmountIsland(caught);
      __nnUnmountIsland(bomb);
    },
  },
  {
    name: "error.tsx above the island: render and effect errors its boundary caught log [caught error.tsx] (dev shells: banner only, as Chrome's badge); without one, [island <module>]",
    run: function () {
      var lines = [], asked = [], error = console.error, had = __nn.islandError;
      console.error = function (a) { lines.push(String(a)); };
      // native answers synchronously whether an error.tsx is above the island (NNScreenController.errorSegment)
      __nn.islandError = function (at, message, digest, root) { asked.push(at + " " + message); roots.push(root); return at !== -74; };
      var roots = [];
      try {
        var render = __nnMountIsland(-72, K("counter"), "Bomb", JSON.stringify({ what: "render boom" }));
        var effect = __nnMountIsland(-73, K("counter"), "EffectBomb", "{}");
        var bare = __nnMountIsland(-74, K("counter"), "Bomb", "{}");
        // a screen's island: native looks it up in that screen (view ids are per screen; the screen in front can be
        // another one when the error commits)
        var screened = __nnMountIsland(-75, K("counter"), "Bomb", JSON.stringify({ what: "screen boom" }), -1002);
      } finally { console.error = error; __nn.islandError = had; }
      // (strict dev roots run the throwing effect twice: two caught errors, as Chrome under next dev: strict-dev.js)
      var twice = globalThis.__nnStrictDev ? 1 : 0;
      nn.check(asked.join(",") === "-72 render boom,-73 effect boom," + (twice ? "-73 effect boom," : "") + "-74 boom,-75 screen boom", "native asked once per caught error, with the island: " + asked.join(","));
      nn.check(roots.join(",") === "-72,-73," + (twice ? "-73," : "") + "-74,-1002", "with the island's React root (its screen when it has one): " + roots.join(","));
      nn.check(lines.length === 4 + twice, "four console errors (+1 strict): " + lines.join(" | "));
      nn.check(lines[0] === "[caught error.tsx]" && lines[1] === "[caught error.tsx]", "render and effect errors under an error.tsx: " + lines.slice(0, 2).join(" | "));
      nn.check(lines[2 + twice] === "[island " + K("counter") + "]", "no error.tsx above: the island's own boundary, [island <module>]: " + lines[2 + twice]);
      [render, effect, bare, screened].forEach(__nnUnmountIsland);
      __nnUnmountScreen(-1002);
    },
  },
  {
    name: "a Server Action redirect native followed, rethrown in render (useActionState): the island re-mounts and nothing is logged (dev shells: no error overlay)",
    run: function () {
      var lines = [], error = console.error;
      console.error = function (a) { lines.push(String(a)); };
      try {
        var r = __nnMountIsland(-76, K("counter"), "ActionRedirect", "{}");
        nn.tap(nn.byText(-76, "Send"));
      } finally { console.error = error; }
      nn.check(lines.length === 0, "nothing logged (MAIN: [island <module>], Next's overlay in the dev shells): " + lines.join(" | "));
      nn.check(nn.text(-76) === "Send", "re-mounted with fresh state: " + nn.text(-76));
      __nnUnmountIsland(r);
    },
  },
  {
    name: "unmount",
    run: function () {
      nn.check(nn.text(-30) === "ticks=3", "3 timer-driven updates happened");
      __nnUnmountIsland(state.second);
      nn.check(nn.tree(-13).children.length === 0, "island removed from its screen placeholder");
      __nnUnmountScreen(-1000);
      __nnUnmountIsland(state.counter);
      __nnUnmountIsland(state.transitions);
      nn.check([-1, -10, -40].every(function (id) { return nn.tree(id).children.length === 0; }), "roots empty");
      nn.check(__nnDispatch(999999, "onClick", "{}") === 0, "dispatch to an unknown view returns 0");
    },
  },
];
