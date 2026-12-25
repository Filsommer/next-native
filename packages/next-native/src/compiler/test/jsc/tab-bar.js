// @next-native/core/tab-bar's islands parts (src/tab-bar/parts.native.tsx) in JavaScriptCore: the markup native reads
// (Navigation/NNTabBar.swift) and the current tab from the route state.
var BAR = "[project]/app/bar.tsx [app-client] (ecmascript)";
function byTag(tag, pred) { return nn.find(-1, function (n) { return n.tag === tag && (!pred || pred(n)); }); }
function tab(href) { return nn.find(-1, function (n) { return n.props["data-nn-tab"] === href; }); }

globalThis.__scenario = [
  {
    name: "markup: a nav primitive with tabs and an action",
    run: function () {
      __nnSetRoute(JSON.stringify({ pathname: "/category/audio", search: "", params: {}, segments: [] }));
      __nnMountIsland(-1, BAR, "default", "{}");
      var nav = byTag("nav");
      nn.check(nav && nav.props["data-nn-primitive"] === "tab-bar" && nav.props["aria-label"] === "Tabs" && nav.props.className === "bar",
        "nav: " + JSON.stringify(nav && nav.props));
      nn.check(nav.props["data-nn-navigation-style"] === "app", "navigationStyle");
      var home = tab("/");
      nn.check(home && home.tag === "a" && home.props.$nnLink === true && home.props["data-nn-match"] === "/category" && home.props["data-nn-symbol"] === "house",
        "home tab: " + JSON.stringify(home && home.props));
      nn.check(home.props["aria-current"] === "page" && home.props["data-active"] === "" && home.props.className === "tab on",
        "without a native tab, the pathname decides (match): " + home.props.className);
      var badge = nn.find(tab("/search").id, function (n) { return n.props["data-slot"] === "tab-bar-badge"; });
      nn.check(badge && badge.tag === "span" && nn.text(badge) === "3", "a count badge");
      var cart = nn.find(-1, function (n) { return n.props["data-nn-tab-action"] === ""; });
      nn.check(cart && cart.tag === "button" && cart.props["data-kind"] === "cart" && cart.props["data-nn-symbol"] === "bag" && nn.text(cart) === "Cart",
        "the action, through its render element: " + JSON.stringify(cart && cart.props));
      // the re-render is a microtask, drained when this step returns
      __nnSetRoute(JSON.stringify({ pathname: "/category/audio", search: "", params: {}, segments: [], tab: "/search" }));
    },
  },
  {
    name: "the current tab follows the native route state's `tab` (app mechanics)",
    run: function () {
      nn.check(tab("/search").props["aria-current"] === "page" && tab("/").props["aria-current"] === undefined && tab("/").props.className === "tab",
        "search is current although the path is Home's");
    },
  },
  {
    name: "an action's click runs its handler; its element badge gets the slot",
    run: function () {
      var cart = nn.find(-1, function (n) { return n.props["data-nn-tab-action"] === ""; });
      nn.tap(cart);
      var badge = nn.find(cart.id, function (n) { return n.props["data-slot"] === "tab-bar-badge"; });
      nn.check(badge && badge.tag === "b" && badge.props.className === "count" && nn.text(badge) === "1", "badge element: " + JSON.stringify(badge));
      __nnSetRoute(JSON.stringify({ pathname: "/search/saved", search: "", params: {}, segments: [], tab: null }));
    },
  },
  {
    name: "without a native tab, the most specific tab is current (/search/saved: Saved, not Search)",
    run: function () {
      nn.check(tab("/search/saved").props["aria-current"] === "page" && tab("/search").props["aria-current"] === undefined && tab("/").props["aria-current"] === undefined,
        "saved: " + tab("/search/saved").props["aria-current"] + ", search: " + tab("/search").props["aria-current"]);
      __nnSetRoute(JSON.stringify({ pathname: "/search", search: "?q=x", params: {}, segments: [], tab: null }));
    },
  },
  {
    name: "and the less specific one on its own path",
    run: function () {
      nn.check(tab("/search").props["aria-current"] === "page" && tab("/search/saved").props["aria-current"] === undefined, "search current on /search");
    },
  },
];
