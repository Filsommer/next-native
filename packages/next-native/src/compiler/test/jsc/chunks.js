// A split release bundle of the demo (compiler/islands.ts): which chunks load when. islands.js must load only the
// runtime's chunks; a client module, a web API and the Server Actions client load with their first use, once.
var CAMERA = "[project]/apps/demo/app/components/camera-card.tsx";
var BADGE = "[project]/apps/demo/app/components/platform-badge.tsx";
var CHUNKS = "islands/app/components/";
var loaded = function () { return __test.chunkLoads(); };
var has = function (prefix) { return loaded().some(function (p) { return p.indexOf(prefix) === 0; }); };

globalThis.__scenario = [
  {
    name: "islands.js loads the runtime's chunks only",
    run: function () {
      nn.check(loaded().length > 0 && loaded().every(function (p) { return p.indexOf("islands/shared/") === 0; }), "shared chunks only: " + loaded().join(", "));
      nn.check(!has("islands/app/") && !has("islands/next-native/"), "no client module, web API or Server Actions chunk");
      // the startup chunks by name (a hash may follow): a new one costs a script load at every launch, so it is a decision
      // (ui-events, a chunk of its own at launch, folded into events:)
      // Both server forms and lazy client actions construct UnrecognizedActionError.
      // Only their shared error factory can load here. actions.js must still wait.
      var STARTUP = ["action-error", "rolldown-runtime", "web-proxy", "react", "route", "next-navigation", "forms", "events", "dom-element", "window", "dom-errors"];
      var extra = loaded().map(function (p) { return p.slice("islands/shared/".length).replace(/\.js$/, ""); })
        .filter(function (n) { return !STARTUP.some(function (s) { return n === s || n.indexOf(s + "-") === 0 && !/^[a-z]+$/.test(n.slice(s.length + 1)); }); });
      nn.check(extra.length === 0, "only the known startup chunks: " + extra.join(", "));
    },
  },
  {
    name: "preload evaluates a module with the chunks it needs",
    run: function () {
      __nnPreload(JSON.stringify([nn.flightId(CAMERA)]));
      nn.check(has(CHUNKS + "camera-card.tsx.js"), "camera-card chunk loaded by its Flight id");
      nn.check(!has(CHUNKS + "platform-badge.tsx.js"), "other modules stay unloaded");
    },
  },
  {
    name: "mounting an island whose module is not loaded yet loads its chunk",
    run: function () {
      var before = loaded().length;
      __nnSetRoute(JSON.stringify({ pathname: "/", search: "", params: {} }));
      var handle = __nnMountIsland(-1, nn.flightId(BADGE), "default", "{}", 1);
      nn.check(handle > 0 && nn.text(-1) === "Running on the web", "PlatformBadge rendered: " + nn.text(-1));
      nn.check(loaded().slice(before).join() === CHUNKS + "platform-badge.tsx.js", "one new chunk: " + loaded().slice(before).join());
    },
  },
  {
    name: "a web API loads with its first use",
    run: function () {
      nn.check(!has("islands/next-native/web/url.js"), "URL not loaded yet");
      var url = new URL("https://example.com/a?b=1");
      nn.check(url.searchParams.get("b") === "1" && has("islands/next-native/web/url.js"), "URL works from its chunk");
    },
  },
  {
    name: "the Server Actions client loads with the first module that imports an action",
    run: function () {
      nn.check(typeof __nnServerDone === "undefined", "not loaded yet");
      __nnPreload(JSON.stringify(["[project]/apps/demo/app/guestbook/like-button.tsx"]));
      nn.check(typeof __nnServerDone === "function", "loaded with like-button");
    },
  },
  {
    name: "every chunk evaluates once",
    run: function () {
      var all = loaded();
      nn.check(new Set(all).size === all.length, "no chunk loaded twice: " + all.join(", "));
      var info = JSON.parse(__nnRuntimeInfo()).chunks;
      nn.check(info.join() === ["islands.js"].concat(all).join(), "__nnRuntimeInfo lists islands.js and the loaded chunks");
    },
  },
  {
    // islands.test.ts deletes route-info's chunk before this scenario
    name: "a chunk that cannot load fails its island only",
    run: function () {
      var threw = null;
      try { __nnRequire(CHUNKS + "route-info.tsx.js"); } catch (e) { threw = e; }
      nn.check(threw && /cannot read the islands chunk/.test(threw.message), "require throws in JS: " + threw);
      __nnPreload(JSON.stringify(["[project]/apps/demo/app/components/route-info.tsx", "[project]/apps/demo/app/missing.tsx"])); // no throw
      var slot = { $nnSlot: -30, islands: [] };
      var handle = __nnMountIsland(-3, "[project]/apps/demo/app/components/route-info.tsx", "default", JSON.stringify({ children: slot }), 1);
      nn.check(handle > 0 && nn.find(-3, function (n) { return n.tag === "nn-slot" && n.props.slot === -30; }), "the island shows its server children");
      nn.check(__nnMountIsland(-4, BADGE, "default", "{}", 1) > 0 && nn.text(-4) === "Running on the web", "other islands keep working");
    },
  },
];
