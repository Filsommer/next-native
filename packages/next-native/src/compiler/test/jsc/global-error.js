// next-conformance-3: an island's error no error.tsx takes shows global-error.js in place of the page, as Next's root
// error boundary does (Next's global-error fixtures stayed blank on both platforms): islands.js asks native with
// `global` (not for native's own gaps: a DOM use, a module the bundle lacks), global-error.js gets the value the island
// threw (null too), and without one Next's default ("This page couldn’t load") renders from the islands runtime.
var K = "[project]/app/page.tsx";
globalThis.__scenario = [
  { name: "an island's error asks native for global-error.js; native's own gaps do not; the thrown value reaches it", run: function () {
    var asked = [], error = console.error, warn = console.warn, had = __nn.islandError;
    console.error = function () {}; console.warn = function () {};
    __nn.islandError = function (at, message, digest, root, global) { asked.push(at + " " + message + " " + global); return false; };
    try {
      var islands = [["AppDocument", -46], ["AppReference", -47], ["Plain", -40], ["ThrowNull", -41], ["Dom", -42]].map(function (x) { return __nnMountIsland(x[1], K, x[0], "{}"); });
      islands.push(__nnMountIsland(-43, "[project]/app/missing.tsx", "default", "{}"));
    } finally { console.error = error; console.warn = warn; __nn.islandError = had; }
    // (AppDocument, AppReference first: global-error.js below gets the value thrown last, ThrowNull's)
    var own = asked.splice(0, 2);
    nn.check(asked[0] === "-40 plain true" && asked[1] === "-41 null true", "app errors ask for global-error.js: " + asked.join(" | "));
    nn.check(asked.length === 4 && / false$/.test(asked[2]) && / false$/.test(asked[3]), "a DOM use and a module the bundle lacks do not: " + asked.join(" | "));
    // exact-rules: by the error's source, not DOM words in its message
    nn.check(/^-46 document is not ready .* true$/.test(own[0]) && own[1] === "-47 Can't find variable: ResizeObserver true",
      "an app's own errors that mention the DOM ask for global-error.js: " + own.join(" | "));
    // native renders global-error.js with the marker (NNTreeRenderer.errorProps, `thrown`): the value thrown last
    var g = __nnMountIsland(-44, K, "GlobalError", JSON.stringify({ error: { $nnError: { message: "null", thrown: true } } }));
    nn.check(nn.text(-44) === "Global error: null", "global-error.js gets the thrown value: " + nn.text(-44));
    islands.concat([g]).forEach(__nnUnmountIsland);
  } },
  { name: "Next's default global error from the islands runtime", run: function () {
    var d = __nnMountIsland(-45, "next-native/global-error", "default", JSON.stringify({ error: { $nnError: { message: "boom" } } }));
    var t = nn.text(-45);
    nn.check(t.indexOf("This page couldn’t load") >= 0 && t.indexOf("Reload to try again, or go back.") >= 0 && t.indexOf("Back") >= 0,
      "Next 16.4's default: " + t);
    __nnUnmountIsland(d);
  } },
];
