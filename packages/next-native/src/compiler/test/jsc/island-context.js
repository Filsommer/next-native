// React context for web islands (src/runtime/context-bridge.js) and $@ promises (src/runtime/promises.js), on the
// temp project of island-context.test.ts. Each step drains the run loop before the next (layout effects, retries).
var K = function (name) { return "[project]/app/" + name + ".tsx"; };
var ID = function (n) { return "app/providers.tsx:" + n; };
var web = function (rootId, module) { return nn.find(rootId, function (n) { return n.tag === "nn-web" && n.props.module === K(module); }); };
var props = function (rootId, module) { var w = web(rootId, module); return w && JSON.parse(w.props.props); };
var slot = function (holder, at, module, exportName, p) { return { $nnSlot: holder, islands: [{ at: at, module: K(module), export: exportName, props: p }] }; };
var cartHandle = 0;
__nn.webReply = function () {};

var TOGGLE = "$nnCtx.values.app/providers%2Etsx:1.1.toggle"; // by the context's id

globalThis.__scenario = [
  {
    name: "a web island under three providers: their ids are held until its page reads them",
    run: function () {
      // GreetingProvider > ThemeProvider > IntlProvider > Reader, each the server child of the one above (Flight)
      var reader = slot(-15, -16, "reader", "default", {});
      var intl = slot(-13, -14, "providers", "IntlProvider", { locale: "en", children: reader });
      var theme = slot(-11, -12, "providers", "ThemeProvider", { children: intl });
      __nnMountIsland(-10, K("providers"), "GreetingProvider", JSON.stringify({ children: theme }));
      var p = props(-16, "reader");
      nn.check(p, "the reader is a web island");
      nn.check(p && JSON.stringify(p.$nnCtx) === JSON.stringify({ values: [], held: [ID(0), ID(1), ID(2)], wrap: [] }), "held: " + JSON.stringify(p && p.$nnCtx));
      nn.check(p && p.$nnNeeds && p.$nnNeeds.$nnFn === "$nnNeeds", "the page can report reads");
      // a second instance of the module, mounted before its first page reported (base-ui's seven Accordion triggers)
      var reader2 = slot(-45, -46, "reader", "default", {});
      __nnMountIsland(-40, K("providers"), "GreetingProvider", JSON.stringify({ children: slot(-41, -42, "providers", "ThemeProvider", { children: slot(-43, -44, "providers", "IntlProvider", { locale: "en", children: reader2 }) }) }));
      nn.check(props(-46, "reader") && props(-46, "reader").$nnCtx.held.length === 3, "the second reader holds them too");
      __nnDispatch(web(-16, "reader").id, "onWebCall", JSON.stringify({ fn: "$nnNeeds", args: [[ID(0), ID(1), ID(2)]], callId: 1 }));
    },
  },
  {
    name: "the module's other mounted instance renders with them at once, before its own page reports (no round trip each)",
    run: function () {
      var c = props(-46, "reader").$nnCtx;
      nn.check(c && c.held.length === 0 && c.values.length === 2, "second reader before its report: " + JSON.stringify(c));
      nn.check(props(-46, "reader").$nnNeeds === undefined, "nothing left for its page to report");
    },
  },
  {
    name: "another instance's page reports the same reads anyway (its report crossed the re-render): nothing breaks",
    run: function () {
      __nnDispatch(web(-46, "reader").id, "onWebCall", JSON.stringify({ fn: "$nnNeeds", args: [[ID(0), ID(1), ID(2)]], callId: 1 }));
    },
  },
  {
    name: "the second instance's values",
    run: function () {
      var c = props(-46, "reader").$nnCtx;
      nn.check(c.held.length === 0 && c.values.length === 2, "second reader: " + JSON.stringify(c));
    },
  },
  {
    // Racketshop C-095: the mobile menu mounted again after DE → EN (the module had read next-intl's context, which
    // crosses re-created) got its first props without it, neither sent nor held: the island's first render, which has
    // no host fiber to decide how it crosses (`deferred`), left it out until the re-render after the commit. A page
    // that rendered those props first threw "No intl context found" as the app's error ("This page couldn't load").
    name: "an island of a module whose reads are known: every props it sends hold or send each provided context",
    run: function () {
      __test.mutations();
      var reader3 = slot(-55, -56, "reader", "default", {});
      __nnMountIsland(-50, K("providers"), "GreetingProvider", JSON.stringify({ children: slot(-51, -52, "providers", "ThemeProvider", { children: slot(-53, -54, "providers", "IntlProvider", { locale: "en", children: reader3 }) }) }));
      var id = web(-56, "reader").id, sent = [];
      __test.mutations().forEach(function (line) {
        var m = /^create #(\d+) <nn-web> (.*)$/.exec(line) || /^props #(\d+) (.*)$/.exec(line);
        if (m && +m[1] === id) { var p = JSON.parse(m[2]).props; if (p) sent.push(JSON.parse(p).$nnCtx || {}); }
      });
      nn.check(sent.length >= 1, "props sent: " + sent.length);
      sent.forEach(function (c, i) {
        var has = function (n) { return (c.held || []).indexOf(ID(n)) >= 0 || (c.values || []).some(function (v) { return v[0] === ID(n); }); };
        var wrapped = (c.wrap || []).some(function (w) { return w.export === "IntlProvider"; });
        nn.check(has(0) && has(1) && (has(2) || wrapped), "props " + i + " hold or send each context: " + JSON.stringify(c));
      });
    },
  },
  {
    name: "data crosses, stateful functions cross calling native, a stateless provider of functions is re-created",
    run: function () {
      var c = props(-16, "reader").$nnCtx;
      nn.check(JSON.stringify(c.values) === JSON.stringify([[ID(0), "hello from context"], [ID(1), { theme: "light", toggle: { $nnFn: TOGGLE } }]]), "values: " + JSON.stringify(c.values));
      nn.check(JSON.stringify(c.wrap) === JSON.stringify([{ module: K("providers"), export: "IntlProvider", props: { locale: "en" } }]), "wrap: " + JSON.stringify(c.wrap));
      nn.check(c.held.length === 0, "nothing held: " + JSON.stringify(c.held));
      // the page calls the theme's toggle: native's state changes, and the new value crosses
      __nnDispatch(web(-16, "reader").id, "onWebCall", JSON.stringify({ fn: TOGGLE, args: [], callId: 2 }));
    },
  },
  {
    name: "a context's update reaches the page",
    run: function () {
      var c = props(-16, "reader").$nnCtx;
      nn.check(c.values[1][1].theme === "dark", "theme after the page's toggle: " + JSON.stringify(c.values[1]));
      // an island that owns the provider of a value that cannot cross (a Map) and renders the web island itself
      __nnMountIsland(-20, K("owner"), "default", "{}");
      var p = props(-20, "field");
      nn.check(p && JSON.stringify(p.$nnCtx) === JSON.stringify({ values: [], held: [ID(3)], wrap: [] }), "field holds Form: " + JSON.stringify(p && p.$nnCtx));
      nn.check(nn.text(-20).indexOf("owner-native-code") >= 0, "the owner renders natively first");
      __nnDispatch(web(-20, "field").id, "onWebCall", JSON.stringify({ fn: "$nnNeeds", args: [[ID(3)]], callId: 3 }));
    },
  },
  {
    name: "the owner of a provider whose value cannot cross moves into a web island",
    run: function () {
      nn.check(web(-20, "owner") !== null, "the owner is a web island now");
      nn.check(web(-20, "field") === null, "the field's own island is gone (the owner's page renders it)");
      nn.check(nn.text(-20).indexOf("owner-native-code") < 0, "nothing of the owner stays native: " + nn.text(-20));
      cartHandle = __nnMountIsland(-30, K("cart"), "default", JSON.stringify({ cart: { $nnPromise: "9:5", status: "pending" } }));
      nn.check(nn.text(-30) === "loading", "a pending $@ suspends: " + nn.text(-30));
    },
  },
  {
    name: "a $@ promise settles in a later snapshot of the stream: use() resumes",
    run: function () {
      __nnUpdateIsland(cartHandle, JSON.stringify({ cart: { $nnPromise: "9:5", status: "fulfilled", value: { n: 3 } } }));
    },
  },
  {
    name: "resolved",
    run: function () {
      nn.check(nn.text(-30) === "resolved: 3", "after the snapshot: " + nn.text(-30));
      // already resolved in the payload: no suspension
      __nnMountIsland(-31, K("cart"), "default", JSON.stringify({ cart: { $nnPromise: "9:6", status: "fulfilled", value: { n: 4 } } }));
      nn.check(nn.text(-31) === "resolved: 4", "resolved in the payload: " + nn.text(-31));
    },
  },
];
