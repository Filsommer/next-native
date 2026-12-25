// unknown-event-prop-warning: the islands bundle's event-prop warnings (dev/event-props.js) — dev prints React DOM's and
// next-native's, release none. The test loads a file setting `__nnExpectDev` (true: a dev bundle) before this one.
var K = "[project]/app/gallery.tsx";
var root = -31;
var logged = [];
var dev = globalThis.__nnExpectDev === true;
globalThis.__scenario = [
  { name: "mount (console captured)", run: function () {
    var error = console.error, warn = console.warn;
    console.error = function () { logged.push("E " + Array.prototype.join.call(arguments, " ")); };
    console.warn = function () { logged.push("W " + Array.prototype.join.call(arguments, " ")); };
    try { __nnMountIsland(root, K, "default", "{}"); } finally { console.error = error; console.warn = warn; }
  } },
  { name: dev ? "dev: React DOM's warning and the never-fired one, each once" : "release: no warning, no check", run: function () {
    var mine = logged.filter(function (l) { return /event handler property|never runs natively/.test(l); });
    if (dev) {
      nn.check(mine.length === 3, "warnings: " + JSON.stringify(mine));
      nn.check(mine[0] === "E Unknown event handler property `onSwipe`. It will be ignored.\n    at div\n    at Gallery", mine[0]);
      nn.check(mine[1] === "E Invalid event handler property `onclick`. Did you mean `onClick`?\n    at div\n    at Gallery", mine[1]);
      nn.check(/^W next-native: `onDragStart` on <div> in Gallery never runs natively: HTML drag and drop/.test(mine[2]), mine[2]);
    } else {
      nn.check(mine.length === 0, "release warned: " + JSON.stringify(mine));
      nn.check(typeof globalThis.__nnCheckEventProps === "undefined", "release installed the check");
    }
    nn.check(nn.text(root).indexOf("photos") >= 0, "the island rendered: " + JSON.stringify(nn.text(root)));
  } },
];
