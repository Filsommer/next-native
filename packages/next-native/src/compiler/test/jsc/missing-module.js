// dev-first-visit: a route's first visit needs a client module the loaded dev islands lack (a package's component
// next dev just compiled). islands.js asks native (__nn.missingModule, by registry key): "" holds the screen (its
// React root suspends: nothing commits, no error), a reason shows the module error with it; release shells (no
// missingModule) keep the plain message.
var K = "[project]/app/page.tsx", MISSING = "[project]/node_modules/pkg/link.js";
globalThis.__scenario = [
  { name: "before a screen mounts: __nnHolds asks native about its missing modules, true when one is held", run: function () {
    var asked = [];
    __nn.missingModule = function (key) { asked.push(key); return ""; };
    nn.check(__nnHolds(JSON.stringify([K])) === false && asked.length === 0, "all present: no hold, nothing asked");
    nn.check(__nnHolds(JSON.stringify([K, MISSING + " [app-client] (ecmascript)"])) === true, "a missing module holds the screen");
    nn.check(asked.length === 1 && asked[0] === MISSING, "native is asked by registry key: " + asked.join(" | "));
    __nn.missingModule = function () { return "it did not come"; };
    nn.check(__nnHolds(JSON.stringify([K, MISSING])) === false, "a reason: no hold (the island shows the error)");
    delete __nn.missingModule;
    nn.check(__nnHolds(JSON.stringify([MISSING])) === false, "release shells: never");
  } },
  { name: "a held module met while rendering suspends its screen without an error; other screens mount", run: function () {
    var asked = [], errors = [], error = console.error, hadError = __nn.islandError;
    console.error = function () { errors.push([].slice.call(arguments).join(" ")); };
    __nn.islandError = function (at, message) { errors.push(at + " " + message); return false; };
    __nn.missingModule = function (key) { asked.push(key); return ""; };
    try {
      var b = __nnMountIsland(-41, MISSING + " [app-client] (ecmascript)", "default", "{}", 7);
      var a = __nnMountIsland(-40, K, "Hello", "{}", 7);
      var c = __nnMountIsland(-50, K, "Hello", "{}", 8);
      // a held module's export passed as a value suspends the screen when it renders
      var d = __nnMountIsland(-51, K, "Render", JSON.stringify({ as: { $nnRef: { module: MISSING, export: "default" } } }), 9);
    } finally { console.error = error; __nn.islandError = hadError; }
    nn.check(asked.length >= 1 && asked.every(function (k) { return k === MISSING; }), "native is asked by registry key: " + asked.join(" | "));
    nn.check(errors.length === 0, "no error: " + errors.join(" | "));
    nn.check(nn.text(-40) === "" && nn.text(-41) === "", "the held screen commits nothing: '" + nn.text(-40) + "'");
    nn.check(nn.text(-50) === "hello", "another screen mounts: '" + nn.text(-50) + "'");
    nn.check(nn.text(-51) === "", "a held $nnRef holds its screen: '" + nn.text(-51) + "'");
    [a, b, c, d].forEach(__nnUnmountIsland);
    delete __nn.missingModule;
  } },
  { name: "a reason (the rebuild failed or did not bring it) shows the module error", run: function () {
    var messages = [], error = console.error, hadError = __nn.islandError;
    console.error = function () {};
    __nn.islandError = function (at, message, digest, root, global) { messages.push(at + " " + message + " " + global); return false; };
    __nn.missingModule = function () { return "the islands build failed: x.tsx: Unexpected token"; };
    try { var h = __nnMountIsland(-42, MISSING, "default", "{}", 9); } finally { console.error = error; __nn.islandError = hadError; }
    nn.check(messages.length === 1 && messages[0] === "-42 next-native: unknown client module " + MISSING + ": the islands build failed: x.tsx: Unexpected token false",
      "the reason, not global-error.js: " + messages.join(" | "));
    __nnUnmountIsland(h);
    delete __nn.missingModule;
  } },
];
